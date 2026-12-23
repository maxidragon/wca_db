#!/bin/bash
set -euo pipefail

# Builds the wrapped table. update_database.sh builds it as part of an import; run this by
# hand to rebuild it for an existing database. Needs `npm run build` first. The new table is
# swapped in only once it is complete, so the endpoint keeps working meanwhile.
#
# --if-outdated builds it only when it is absent or was built by other code than this, which
# is what a deploy wants. The table's comment holds the version of the code that built it.
#
# Usage: ./compute_wrapped.sh [--if-outdated] [database]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "$SCRIPT_DIR/.env" ]; then
  set -a
  . "$SCRIPT_DIR/.env"
  set +a
fi

IF_OUTDATED=0
if [ "${1:-}" = "--if-outdated" ]; then
  IF_OUTDATED=1
  shift
fi

DB_USER="${DB_USER:-root}"
DB_PASS="${DB_PASS:-}"
DB_NAME="${1:-${DB_NAME:-wca}}"

if [ "$IF_OUTDATED" = "1" ]; then
  VERSION="$(node -p 'require(process.argv[1]).wrappedCodeVersion()' "$SCRIPT_DIR/dist/wrapped/code_version.js")"
  BUILT_BY="$(mariadb --user="$DB_USER" --password="$DB_PASS" "$DB_NAME" -Nse \
    "SELECT table_comment FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_name = 'wrapped'")"
  if [ "$BUILT_BY" = "$VERSION" ]; then
    echo "Wrapped in $DB_NAME is up to date, skipping."
    exit 0
  fi
fi

echo "Computing wrapped in $DB_NAME (this takes about a minute)..."
cd "$SCRIPT_DIR"
# Half a gigabyte in all is enough for a whole export; without a limit Node takes twice that.
node --max-old-space-size=512 --max-semi-space-size=8 dist/compute_wrapped.js "$DB_NAME"
