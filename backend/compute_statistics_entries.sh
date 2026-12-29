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

build statistics_entries statistics_entries.sql "statistics entries"
build statistics_event_bests statistics_event_bests.sql "statistics event bests"
build statistics_places statistics_places.sql "statistics places"
build statistics_competitions statistics_competitions.sql "competition totals"
build statistics_records statistics_records.sql "record results"
build statistics_rosters statistics_rosters.sql "competition rosters"
