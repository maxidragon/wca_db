#!/usr/bin/env bash
# Writes the backend's .env to the path given as the only argument, from the settings in this
# script's environment. The service manager reads it as the backend's environment, and the import
# and derived-table scripts source it. How it is written is in write_env.sh.
#
# JWT_SECRET falls back to a default written in the source, which would let anyone sign a login
# token, so the script fails without it. Every other setting may be unset, which keeps the code's
# default; an unset SERVICE_TOKEN leaves the service token disabled, an unset
# IMPORT_HEALTHCHECK_URL sends the import no pings, and an unset WRAPPED_USAGE_WCA_ID shows the
# usage of Wrapped to nobody.
set -euo pipefail

SETTINGS=(
  PORT FRONTEND_ORIGIN SERVICE_TOKEN
  DB_HOST DB_USER DB_PASS DB_NAME QUERY_DB_USER QUERY_DB_PASS
  WCA_CLIENT_ID WCA_CLIENT_SECRET STATISTICS_MEMORY_MB
  IMPORT_HEALTHCHECK_URL WRAPPED_USAGE_DB WRAPPED_USAGE_WCA_ID
)

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: $0 <path to .env>" >&2
  exit 2
fi

exec "$(dirname "$0")/write_env.sh" "$1" JWT_SECRET -- "${SETTINGS[@]}"
