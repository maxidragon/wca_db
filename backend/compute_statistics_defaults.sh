#!/bin/bash
set -euo pipefail

# Stores every statistic's default view in statistics_defaults, so the page a visitor lands
# on is answered without running the statistic. update_database.sh runs it on the staging
# database as part of an import; the deploy runs it on the live one. Incremental: it only
# computes what is missing for the current export and code, so after a deploy that changes
# no statistic it costs a few queries. Needs `npm run build` first.
#
# Usage: ./compute_statistics_defaults.sh [database]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "$SCRIPT_DIR/.env" ]; then
  set -a
  . "$SCRIPT_DIR/.env"
  set +a
fi

DB_NAME="${1:-${DB_NAME:-wca}}"

echo "Storing default statistics in $DB_NAME..."
cd "$SCRIPT_DIR"
node dist/compute_statistics_defaults.js "$DB_NAME"
