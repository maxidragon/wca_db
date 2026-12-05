#!/bin/bash
set -euo pipefail

# Builds the statistics' derived tables, statistics_entries, statistics_event_bests and
# statistics_placings, for an existing database. update_database.sh builds them as part of an import, so a database that
# has been imported since the tables existed never needs this; run it by hand for one that
# has not.
#
# --if-missing builds each only when it is absent or empty, which is what a deploy wants: the
# first deploy of a table backfills it, every later one costs a query per table.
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
    # Counts as missing when the table is absent, which errors, or present but empty.
    local existing
    existing="$(mariadb --user="$DB_USER" --password="$DB_PASS" "$DB_NAME" \
      -Nse "SELECT COUNT(*) FROM $table" 2>/dev/null || echo 0)"
    if [ "${existing:-0}" -gt 0 ]; then
      echo "$what already present in $DB_NAME ($existing rows), skipping."
      return
    fi
  fi
  echo "Computing $what in $DB_NAME (this takes a few minutes)..."
  mariadb --user="$DB_USER" --password="$DB_PASS" "$DB_NAME" < "$SCRIPT_DIR/$file"
  local count
  count=$(mariadb --user="$DB_USER" --password="$DB_PASS" "$DB_NAME" -Nse "SELECT COUNT(*) FROM $table")
  echo "Done! Computed $count rows of $what."
}

build statistics_entries statistics_entries.sql "statistics entries"
build statistics_event_bests statistics_event_bests.sql "statistics event bests"
build statistics_placings statistics_placings.sql "statistics placings"
