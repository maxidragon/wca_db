#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SCRIPT_DIR/maintenance_db.sh"

DB_NAME="${DB_NAME:-wca}"
if [[ ! "$DB_NAME" =~ ^[a-zA-Z][a-zA-Z0-9_]{0,59}$ ]]; then
  echo "Invalid DB_NAME" >&2
  exit 1
fi
case "${DB_NAME,,}" in
  mysql|information_schema|performance_schema|sys) echo "Invalid DB_NAME" >&2; exit 1 ;;
esac
: "${IMPORT_DB_USER:?Set IMPORT_DB_USER for the staging schema}"
: "${IMPORT_DB_PASS:?Set IMPORT_DB_PASS for the staging schema}"
if [[ "$IMPORT_DB_USER" = "$MAINTENANCE_DB_USER" || "$IMPORT_DB_PASS" = "${MAINTENANCE_DB_PASS:-}" ]]; then
  echo "Use a separate staging account and password" >&2
  exit 1
fi
# Only pass credentials to the children that actually use them.
export -n IMPORT_DB_USER IMPORT_DB_PASS MAINTENANCE_DB_USER MAINTENANCE_DB_PASS
NEW_DB_NAME="${DB_NAME}_new"
OLD_DB_NAME="${DB_NAME}_old"
EXPORT_URL="https://exports.worldcubeassociation.org/developer/wca-developer-database-dump.zip"
RESULTS_EXPORT_URL="https://www.worldcubeassociation.org/export/results/v2/tsv"

# Applied for the import only, then put back to whatever they were. These trade crash
# safety and disk for speed, which is the right trade here: the import is the only writer,
# and if it dies half way we throw the staging database away and start again anyway.
IMPORT_LOG_FILE_SIZE="${IMPORT_LOG_FILE_SIZE:-1073741824}"
# The one knob that costs memory, and measurably the least useful of the three: once the
# indexes are built after the load rather than during it, a 1 GB pool only bought about 5%.
# Left alone by default; set it (e.g. 1073741824) if the box has memory going spare.
IMPORT_BUFFER_POOL_SIZE="${IMPORT_BUFFER_POOL_SIZE:-}"

# Downloads and scratch files, a few GB. IMPORT_TMP_DIR moves them out of the checkout, for
# a host that runs the import from a release directory it later deletes.
umask 077
# The lock has to outlive releases, which the default scratch directory does not. A service
# manager may also hide the home directory, so prefer the directory the scheduler sets.
lock_dir="${IMPORT_TMP_DIR:-${HOME:-}/.cache/wca-db}"
mkdir -p "$lock_dir"
exec 9>>"$lock_dir/$DB_NAME.import.lock"
flock -n 9 || { echo "Import already running for $DB_NAME" >&2; exit 1; }
scratch="${IMPORT_TMP_DIR:-$SCRIPT_DIR/../tmp}"
mkdir -p "$scratch"
TMP_DIR="$(mktemp -d "$scratch/import.XXXXXXXX")"
trap 'rm -rf -- "$TMP_DIR"' EXIT
ZIP_PATH="$TMP_DIR/wca-dump.zip"
HEADER_PATH="$TMP_DIR/wca-dump.headers"
RESULTS_ZIP_PATH="$TMP_DIR/wca-results.tsv.zip"
RANKS_SINGLE_PATH="$TMP_DIR/WCA_export_ranks_single.tsv"
RANKS_AVERAGE_PATH="$TMP_DIR/WCA_export_ranks_average.tsv"
INDEX_PATH="$TMP_DIR/deferred_indexes.sql"

# The best ever ranks, wrapped and the stored default statistics are built into the staging
# database by the compiled backend. Check for it now rather than after an hour of importing.
for compiled in import_validation.js compute_best_ever_ranks.js compute_wrapped.js compute_statistics_defaults.js; do
  if [ ! -f "$SCRIPT_DIR/dist/$compiled" ]; then
    echo "dist/$compiled not found, run npm run build first" >&2
    exit 1
  fi
done

check() { node "$SCRIPT_DIR/dist/import_validation.js" "$@"; }

# Keep both clients on the same host without per-user option files. The
# sandbox and binary batch mode disable shell and file commands. Only fixed
# LOAD DATA statements need local file access, in a fresh staging client.
client=(mariadb --no-defaults --host="${DB_HOST:-localhost}" --batch --binary-mode
        --sandbox --skip-reconnect --skip-print-query-on-error --local-infile=0)
stage_db() { MYSQL_PWD="$IMPORT_DB_PASS" "${client[@]}" --user="$IMPORT_DB_USER" "$@"; }
publish_db() { MYSQL_PWD="${MAINTENANCE_DB_PASS:-}" "${client[@]}" --user="$MAINTENANCE_DB_USER" "$@"; }

stage_db -NBre "SHOW GRANTS FOR CURRENT_USER(); SHOW GRANTS FOR PUBLIC;" |
  check grants "$NEW_DB_NAME"

step() { echo "[$(date -u '+%H:%M:%S')] $*"; }

step "Downloading developer and results exports"
download=(curl -q -fsSL --proto =https --proto-redir =https --max-filesize 8589934592)
download_failed=0
"${download[@]}" -D "$HEADER_PATH" -o "$ZIP_PATH" "$EXPORT_URL" &
developer_download_pid=$!
"${download[@]}" -o "$RESULTS_ZIP_PATH" "$RESULTS_EXPORT_URL" &
results_download_pid=$!
if ! wait "$developer_download_pid"; then
  download_failed=1
fi
if ! wait "$results_download_pid"; then
  download_failed=1
fi
if [ "$download_failed" -ne 0 ]; then
  echo "Failed to download one or more WCA exports" >&2
  exit 1
fi

# Only stream exact members into files we create. Never extract paths or
# symlinks from the archive. Duplicate entries would concatenate under -p.
SQL_ENTRY="$(unzip -Z1 "$ZIP_PATH" '*.sql')"
if [[ ! "$SQL_ENTRY" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.sql$ ]]; then
  echo "Expected exactly one SQL dump" >&2
  exit 1
fi
for entry in metadata.json WCA_export_ranks_single.tsv WCA_export_ranks_average.tsv; do
  member="$(unzip -Z1 "$RESULTS_ZIP_PATH" "$entry")"
  [[ "$member" = "$entry" ]] || { echo "Expected exactly one $entry" >&2; exit 1; }
done

# The export's own timestamp, from the response headers, so we never have to touch the
# 5 GB of SQL on disk just to read a date off it.
EXPORT_TIMESTAMP="$(awk '
  BEGIN {
    split("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec", names, " ")
    for (i = 1; i <= 12; i++) month[names[i]] = sprintf("%02d", i)
  }
  # Last-Modified: Tue, 25 Aug 2026 00:44:22 GMT
  tolower($1) == "last-modified:" { value = sprintf("%s-%s-%02d %s", $5, month[$4], $3, $6) }
  END { print value }
' "$HEADER_PATH")"
if [ -z "$EXPORT_TIMESTAMP" ]; then
  EXPORT_TIMESTAMP="$(date -u '+%Y-%m-%d %H:%M:%S')"
fi

if [[ ! "$EXPORT_TIMESTAMP" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}:[0-9]{2}$ ]] ||
   ! date -u -d "$EXPORT_TIMESTAMP" >/dev/null; then
  echo "Invalid developer export timestamp" >&2
  exit 1
fi

# The ranks export is independent of the developer dump. Limit JSON before
# parsing and accept only the two typed values used by the metadata insert.
metadata="$(unzip -p "$RESULTS_ZIP_PATH" metadata.json | head -c 65537 | check metadata)"
IFS=$'\t' read -r RESULTS_EXPORT_TIMESTAMP RESULTS_EXPORT_VERSION <<< "$metadata"
step "Developer export: $EXPORT_TIMESTAMP; ranks export: $RESULTS_EXPORT_TIMESTAMP ($RESULTS_EXPORT_VERSION)"

step "Extracting official rank tables"
extract_ranks() (
  local file="$1"
  # Normalize CRLF before LOAD DATA so the last number has no stray CR.
  # Bound memory even for a single long line, and each validated file at 2 GiB.
  ulimit -v 1048576
  ulimit -f 2097152
  unzip -p "$RESULTS_ZIP_PATH" "${file##*/}" | LC_ALL=C awk -F '\t' '
    { sub(/\r$/, "") }
    NR == 1 {
      if ($0 != "best\tperson_id\tevent_id\tworld_rank\tcontinent_rank\tcountry_rank") exit 1
      print; next
    }
    NF != 6 || length($2) != 10 || $2 !~ /^[A-Z0-9]+$/ { exit 1 }
    length($3) > 32 || $3 !~ /^[a-zA-Z0-9_-]+$/ { exit 1 }
    {
      for (i = 1; i <= 6; i++) {
        if (i == 2 || i == 3) continue
        # The export has rank 0 where a result has no continental or national rank.
        if (length($i) > 10 || $i !~ /^[0-9]+$/ || (i < 5 && $i < 1) || $i > 2147483647) exit 1
      }
      print
    }
    END { if (NR < 2) exit 1 }
  ' > "$file"
)
extract_ranks "$RANKS_SINGLE_PATH"
extract_ranks "$RANKS_AVERAGE_PATH"
EXPECTED_SINGLE_ROWS="$(($(wc -l < "$RANKS_SINGLE_PATH") - 1))"
EXPECTED_AVERAGE_ROWS="$(($(wc -l < "$RANKS_AVERAGE_PATH") - 1))"

# Which of these can be changed at runtime depends on the server build — innodb_doublewrite
# and innodb_log_file_size are read only on older MariaDB. Anything we cannot set is simply
# skipped: the bulk of the speed-up comes from deferring the index builds, not from these.
RESTORE_SQL=""

tune() {
  local name="$1" value="$2" original
  [[ "$value" =~ ^[0-9]+$ ]] || { echo "Invalid numeric setting for $name" >&2; exit 1; }
  original="$(publish_db -Nse "SELECT @@GLOBAL.$name" 2>/dev/null)" || return 0
  if ! publish_db -e "SET GLOBAL $name = $value;" 2>/dev/null; then
    echo "  $name cannot be set at runtime on this server, leaving it alone"
    return 0
  fi
  case "$original" in
    '' | *[!0-9]*) original="'$original'" ;;
  esac
  RESTORE_SQL="${RESTORE_SQL}SET GLOBAL $name = $original;
"
}

restore_settings() {
  local statement
  while IFS= read -r statement; do
    [ -n "$statement" ] && publish_db -e "$statement" 2>/dev/null || true
  done <<< "$RESTORE_SQL"
}
trap 'restore_settings; rm -rf -- "$TMP_DIR"' EXIT

step "Tuning InnoDB for the import"
tune innodb_doublewrite 0
tune innodb_flush_log_at_trx_commit 2
tune innodb_log_file_size "$IMPORT_LOG_FILE_SIZE"
if [ -n "$IMPORT_BUFFER_POOL_SIZE" ]; then
  tune innodb_buffer_pool_size "$IMPORT_BUFFER_POOL_SIZE"
fi

stage_db -e "DROP DATABASE IF EXISTS $NEW_DB_NAME; CREATE DATABASE $NEW_DB_NAME;"

# Straight from the archive into the client: no 5 GB of SQL on disk, no second 5 GB copy
# of it, and decompression runs alongside the import. The awk pass skips
# only the dump's initial sandbox marker. The client already runs sandboxed.
step "Importing dump"
: > "$INDEX_PATH"
unzip -p "$ZIP_PATH" "$SQL_ENTRY" \
  | (ulimit -f 1048576; ulimit -v 1048576; LC_ALL=C awk -v ALTER_FILE="$INDEX_PATH" -f "$SCRIPT_DIR/defer_indexes.awk") \
  | stage_db "$NEW_DB_NAME" > /dev/null

# The TSV column order is explicit so a harmless column-order difference in the developer
# schema cannot corrupt the import. Load before secondary indexes are built, just like the
# tables from the SQL dump.
step "Importing official rank tables"
warnings="$(
  cd "$TMP_DIR" || exit 1
  stage_db --local-infile=1 -N "$NEW_DB_NAME" <<'EOF'
TRUNCATE TABLE ranks_single;
TRUNCATE TABLE ranks_average;
LOAD DATA LOCAL INFILE 'WCA_export_ranks_single.tsv'
  INTO TABLE ranks_single
  CHARACTER SET utf8mb4
  FIELDS TERMINATED BY '\t'
  LINES TERMINATED BY '\n'
  IGNORE 1 LINES
  (best, person_id, event_id, world_rank, continent_rank, country_rank);
SHOW COUNT(*) WARNINGS;
LOAD DATA LOCAL INFILE 'WCA_export_ranks_average.tsv'
  INTO TABLE ranks_average
  CHARACTER SET utf8mb4
  FIELDS TERMINATED BY '\t'
  LINES TERMINATED BY '\n'
  IGNORE 1 LINES
  (best, person_id, event_id, world_rank, continent_rank, country_rank);
SHOW COUNT(*) WARNINGS;
EOF
)"
if [[ "$warnings" != $'0\n0' ]]; then
  echo "Rank import produced warnings" >&2
  exit 1
fi

read -r IMPORTED_SINGLE_ROWS IMPORTED_AVERAGE_ROWS < <(
  stage_db -Nse "SELECT (SELECT COUNT(*) FROM ranks_single),
                  (SELECT COUNT(*) FROM ranks_average)" "$NEW_DB_NAME"
)
if [ "$IMPORTED_SINGLE_ROWS" -ne "$EXPECTED_SINGLE_ROWS" ] || \
   [ "$IMPORTED_AVERAGE_ROWS" -ne "$EXPECTED_AVERAGE_ROWS" ]; then
  echo "Rank import count mismatch: single $IMPORTED_SINGLE_ROWS/$EXPECTED_SINGLE_ROWS, average $IMPORTED_AVERAGE_ROWS/$EXPECTED_AVERAGE_ROWS" >&2
  exit 1
fi

step "Building indexes"
{ echo "SET FOREIGN_KEY_CHECKS = 0;"; cat "$INDEX_PATH"; } | stage_db "$NEW_DB_NAME"
inventory="SELECT HEX(table_name), table_type, engine FROM information_schema.tables
           WHERE table_schema = DATABASE() ORDER BY table_name"
stage_db "$NEW_DB_NAME" -NBre "$inventory" | check pairs "$NEW_DB_NAME" "$DB_NAME" >/dev/null
stage_db "$NEW_DB_NAME" < "$SCRIPT_DIR/rank_indexes.sql"
stage_db "$NEW_DB_NAME" < "$SCRIPT_DIR/qualification_indexes.sql"

# The metadata table belongs to the application. Refuse an export that
# supplied its own definition instead of reusing it.
stage_db "$NEW_DB_NAME" <<EOF
CREATE TABLE wca_statistics_metadata (
  field VARCHAR(255),
  value VARCHAR(255)
) ENGINE=InnoDB;
INSERT INTO wca_statistics_metadata (field, value) VALUES
  ('export_timestamp', '$EXPORT_TIMESTAMP'),
  ('ranks_export_timestamp', '$RESULTS_EXPORT_TIMESTAMP'),
  ('ranks_export_format_version', '$RESULTS_EXPORT_VERSION');
EOF

# Into the staging database, so it is swapped in with the export it was built from and the
# statistics are never left pointing at entries computed from a previous one.
step "Computing statistics entries"
stage_db "$NEW_DB_NAME" < "$SCRIPT_DIR/statistics_entries.sql"
stage_db "$NEW_DB_NAME" < "$SCRIPT_DIR/statistics_event_bests.sql"
stage_db "$NEW_DB_NAME" < "$SCRIPT_DIR/statistics_places.sql"
stage_db "$NEW_DB_NAME" < "$SCRIPT_DIR/statistics_competitions.sql"
stage_db "$NEW_DB_NAME" < "$SCRIPT_DIR/statistics_records.sql"
stage_db "$NEW_DB_NAME" < "$SCRIPT_DIR/statistics_rosters.sql"

# Same for the derived tables the relations and best ever ranks pages and the wrapped endpoint
# read. Built after the swap they would be missing from the live database until done, about
# half an hour.
# Existing builders expect the maintenance variable names. They need only
# staging privileges here and never inherit the publishing credentials.
(
  export MAINTENANCE_DB_USER="$IMPORT_DB_USER" MAINTENANCE_DB_PASS="$IMPORT_DB_PASS"
  step "Computing linkings"
  "$SCRIPT_DIR/compute_linkings.sh" "$NEW_DB_NAME"
  step "Computing best ever ranks"
  "$SCRIPT_DIR/compute_best_ever_ranks.sh" "$NEW_DB_NAME"
  step "Computing wrapped"
  "$SCRIPT_DIR/compute_wrapped.sh" "$NEW_DB_NAME"
  # Last, from the finished tables: the default view of every statistic, so the first visitor
  # after the swap does not wait for one to run. A statistic that fails here only runs live.
  step "Storing default statistics"
  "$SCRIPT_DIR/compute_statistics_defaults.sh" "$NEW_DB_NAME"
)

step "Verifying staged tables"
# A truncated export can still be valid SQL. Verify essential sources and
# products before the publishing account is allowed to rename anything.
ready="$(stage_db "$NEW_DB_NAME" -Nse "
  SELECT EXISTS (SELECT 1 FROM persons) AND EXISTS (SELECT 1 FROM competitions)
    AND EXISTS (SELECT 1 FROM results) AND EXISTS (SELECT 1 FROM result_attempts)
    AND EXISTS (SELECT 1 FROM events) AND EXISTS (SELECT 1 FROM countries)
    AND EXISTS (SELECT 1 FROM continents) AND EXISTS (SELECT 1 FROM users)
    AND EXISTS (SELECT 1 FROM rounds) AND EXISTS (SELECT 1 FROM competition_events)
    AND EXISTS (SELECT 1 FROM registrations)
    AND EXISTS (SELECT 1 FROM statistics_entries)
    AND EXISTS (SELECT 1 FROM statistics_places) AND EXISTS (SELECT 1 FROM statistics_rosters)
    AND EXISTS (SELECT 1 FROM statistics_competitions) AND EXISTS (SELECT 1 FROM statistics_event_bests)
    AND EXISTS (SELECT 1 FROM linkings) AND EXISTS (SELECT 1 FROM best_ever_ranks)
    AND EXISTS (SELECT 1 FROM wrapped)
    AND EXISTS (SELECT 1 FROM ranks_single) AND EXISTS (SELECT 1 FROM ranks_average)
    AND NOT EXISTS (SELECT 1 FROM information_schema.key_column_usage
      WHERE table_schema = DATABASE() AND referenced_table_schema <> DATABASE())")"
[[ "$ready" = 1 ]] || { echo "Incomplete or inconsistent staging schema" >&2; exit 1; }

NEW_PAIRS="$(stage_db "$NEW_DB_NAME" -NBre "$inventory" | check pairs "$NEW_DB_NAME" "$DB_NAME")"
[[ -n "$NEW_PAIRS" ]] || { echo "No staging tables" >&2; exit 1; }

step "Swapping the new database in"
# CREATE IF NOT EXISTS so a first ever run, with no live database to swap out, works too.
publish_db -e "CREATE DATABASE IF NOT EXISTS $DB_NAME;
       DROP DATABASE IF EXISTS $OLD_DB_NAME;
       CREATE DATABASE $OLD_DB_NAME;"

# A single RENAME moves every live table aside before its replacement moves in.
OLD_PAIRS="$(publish_db "$DB_NAME" -NBre "$inventory" | check pairs "$DB_NAME" "$OLD_DB_NAME")"
publish_db -e "RENAME TABLE ${OLD_PAIRS:+$OLD_PAIRS,}$NEW_PAIRS;"

# The previous copy is only useful until the swap succeeds, and is another ~15 GB.
publish_db -e "DROP DATABASE $NEW_DB_NAME; DROP DATABASE $OLD_DB_NAME;"
step "Database updated successfully and swapped safely."
