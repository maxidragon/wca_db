#!/bin/bash
set -euo pipefail

# Backfill the tables used by Statistics and Person on an existing import.
# Deploys use --if-missing to build only absent or empty tables. A database
# with no record markers can have an empty statistics_records table.
#
# Usage: ./compute_statistics_entries.sh [--if-missing] [database]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "$SCRIPT_DIR/.env" ]; then
  set -a
  . "$SCRIPT_DIR/.env"
  set +a
fi

IF_MISSING=0
if [ "${1:-}" = "--if-missing" ]; then
  IF_MISSING=1
  shift
fi

DB_USER="${DB_USER:-root}"
DB_PASS="${DB_PASS:-}"
DB_NAME="${1:-${DB_NAME:-wca}}"

build() {
  local table="$1" file="$2" what="$3"
  if [ "$IF_MISSING" = "1" ]; then
    local existing
    if existing="$(mariadb --user="$DB_USER" --password="$DB_PASS" "$DB_NAME" \
      -Nse "SELECT 1 FROM $table LIMIT 1" 2>/dev/null)" &&
      [[ -n "$existing" || "$table" = "statistics_records" ]]; then
      echo "$what already present in $DB_NAME, skipping."
      return
    fi
  fi
  echo "Computing $what in $DB_NAME (this takes a few minutes)..."
  mariadb --user="$DB_USER" --password="$DB_PASS" "$DB_NAME" < "$SCRIPT_DIR/$file"
  local count
  count=$(mariadb --user="$DB_USER" --password="$DB_PASS" "$DB_NAME" -Nse "SELECT COUNT(*) FROM $table")
  echo "Done! Computed $count rows of $what."
}

# A table built before by_person covered the solve counts keeps its rows and only gets the
# wider index. Without it the personal solve statistics look up every row separately.
widen_entries_index() {
  local covered
  covered="$(mariadb --user="$DB_USER" --password="$DB_PASS" "$DB_NAME" -Nse \
    "SELECT COUNT(*) FROM information_schema.statistics
     WHERE table_schema = DATABASE() AND table_name = 'statistics_entries'
       AND index_name = 'by_person' AND column_name IN ('solves', 'attempts')")"
  if [ "$covered" = "2" ]; then return; fi
  echo "Widening the by_person index of statistics_entries in $DB_NAME..."
  mariadb --user="$DB_USER" --password="$DB_PASS" "$DB_NAME" -e \
    "ALTER TABLE statistics_entries DROP INDEX IF EXISTS by_person,
       ADD INDEX by_person (person_id, competition_id, solves, attempts)"
}

build statistics_entries statistics_entries.sql "statistics entries"
widen_entries_index
build statistics_event_bests statistics_event_bests.sql "statistics event bests"
build statistics_places statistics_places.sql "statistics places"
build statistics_competitions statistics_competitions.sql "competition totals"
build statistics_records statistics_records.sql "record results"
build statistics_rosters statistics_rosters.sql "competition rosters"
