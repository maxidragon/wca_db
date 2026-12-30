# Sourced by the import, rebuilds and deploy. Take settings only from the job
# environment so no child script reloads the API's .env over the job's settings.
: "${MAINTENANCE_DB_USER:?Set MAINTENANCE_DB_USER for database maintenance}"
if [[ "$MAINTENANCE_DB_USER" = "${DB_USER:-}" || "$MAINTENANCE_DB_USER" = "${QUERY_DB_USER:-}" ]]; then
  echo "Use a separate MAINTENANCE_DB_USER for database maintenance." >&2
  exit 1
fi

# Keep the password out of the command line.
maintenance_db() {
  MYSQL_PWD="${MAINTENANCE_DB_PASS:-}" mariadb --host="${DB_HOST:-localhost}" --user="$MAINTENANCE_DB_USER" "$@"
}
