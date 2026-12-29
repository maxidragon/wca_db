#!/usr/bin/env bash
# Writes the backend's .env to the path given as the only argument, from the settings in this
# script's environment. The service manager reads it as the backend's environment, and the import
# and derived-table scripts source it. How it is written is in write_env.sh.
#
# Check JWT_SECRET before replacing the environment of the running release. The other
# settings are optional. An unset SERVICE_TOKEN disables service access, an unset
# IMPORT_HEALTHCHECK_URL sends no pings and an unset WRAPPED_USAGE_WCA_ID hides usage.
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

node "$(dirname "$0")/../../backend/src/jwt_secret.js"
exec "$(dirname "$0")/write_env.sh" "$1" JWT_SECRET -- "${SETTINGS[@]}"
