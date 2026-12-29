#!/usr/bin/env bash
# Writes the backend's .env to the path given as the only argument, from the settings in this
# script's environment. Only the service reads it. Verify the API grants and both logins
# before replacing the running release's environment. Maintenance secrets stay in this step.
# An unset SERVICE_TOKEN disables service access, an unset
# IMPORT_HEALTHCHECK_URL sends no pings and an unset WRAPPED_USAGE_WCA_ID hides usage.
set -euo pipefail

export NODE_ENV=production
SETTINGS=(
  NODE_ENV PORT FRONTEND_ORIGIN SERVICE_TOKEN
  DB_HOST DB_NAME QUERY_DB_USER QUERY_DB_PASS
  WCA_CLIENT_ID WCA_CLIENT_SECRET STATISTICS_MEMORY_MB
  IMPORT_HEALTHCHECK_URL WRAPPED_USAGE_DB WRAPPED_USAGE_WCA_ID
)

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: $0 <path to .env>" >&2
  exit 2
fi

node "$(dirname "$0")/../../backend/src/jwt_secret.js"
node "$(dirname "$0")/../../backend/src/database_accounts.js"
exec "$(dirname "$0")/write_env.sh" "$1" JWT_SECRET DB_USER DB_PASS -- "${SETTINGS[@]}"
