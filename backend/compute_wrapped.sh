#!/bin/bash
set -euo pipefail

# Builds the wrapped table. update_database.sh builds it as part of an import; run this by
# hand to rebuild it for an existing database. Needs `npm run build` first. The new table is
# swapped in only once it is complete, so the endpoint keeps working meanwhile.
#
# --if-missing builds it only when it is absent or lacks one of the years on offer, which is what a deploy wants.
#
# Usage: ./compute_wrapped.sh [--if-missing] [database]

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

if [ "$IF_MISSING" = "1" ]; then
  YEARS="$(node -p 'require(process.argv[1]).WRAPPED_YEARS.join(" ")' "$SCRIPT_DIR/dist/wrapped/years.js")"
  MISSING=0
  for YEAR in $YEARS; do
    # Absent errors, which counts as missing just like a year without rows.
    EXISTING="$(mariadb --user="$DB_USER" --password="$DB_PASS" "$DB_NAME" \
      -Nse "SELECT EXISTS (SELECT 1 FROM wrapped WHERE year = $YEAR)" 2>/dev/null || echo 0)"
    [ "${EXISTING:-0}" = "1" ] || MISSING=1
  done
  if [ "$MISSING" = "0" ]; then
    echo "Wrapped already present in $DB_NAME, skipping."
    exit 0
  fi
fi

echo "Computing wrapped in $DB_NAME (this takes about a minute)..."
cd "$SCRIPT_DIR"
# Half a gigabyte in all is enough for a whole export; without a limit Node takes twice that.
node --max-old-space-size=512 --max-semi-space-size=8 dist/compute_wrapped.js "$DB_NAME"
