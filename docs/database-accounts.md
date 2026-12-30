# Database accounts

Use different MariaDB users and passwords for each job. This keeps an injected
query in the API from writing anything. It does not contain code running as the
API's OS user when the runner or the import share that user: they can read each
other's files and environments. Use separate OS users for that, or at least hide
`import.env` and the runner's directory from the service in its unit.

| Consumer | Credentials | Scope |
| --- | --- | --- |
| API and Wrapped | `DB_USER`, `DB_PASS` in the service environment | Direct `SELECT` on exactly `DB_NAME` |
| [Query Tool](query-tool.md#the-read-only-user) | `QUERY_DB_USER`, `QUERY_DB_PASS` | Separate read-only account with its own time limit |
| Deploy and rebuilds | `MAINTENANCE_DB_USER`, `MAINTENANCE_DB_PASS` in the job | Build, replace and index derived tables in the live schema |
| Nightly import | The same pair, in `$APP_DIR/import.env` | Also create, populate, swap and drop the two staging schemas |
| One-time Query Tool setup | `ADMIN_DB_USER`, optional `ADMIN_DB_PASS` for `create_query_user.sh` | Create the user and grant privileges |

## Local setup

Only `npm run dev` may default the API to local root. For a password-protected
database supply each command with the credentials above. The maintenance scripts,
including the compiled Node commands, take settings from their environment.
They ignore the service's `.env`. Pass `DB_HOST`, `DB_NAME` and
`STATISTICS_MEMORY_MB` to the job if they differ from the defaults. An explicit
database argument still wins, so the import can build tables in staging.
For example, with the job settings already exported, run
`./compute_statistics_entries.sh --if-missing` from `backend/`.

## Production rollout

1. Before merging, provision a fresh API account for the host the database sees.
   Grant only `SELECT` directly on the live database. For example, for the default
   schema and a local account, use
   `GRANT SELECT ON wca.* TO 'api_reader'@'localhost'`.
   Escape any literal underscores and percent signs in database grants.
   The API checks `SHOW GRANTS FOR CURRENT_USER()` once before listening. Extra grants,
   grant options, roles and global privileges fail the check. Keep Query Tool credentials
   separate and retain its existing grants.
2. Provision the deploy account with `SELECT, INSERT, DELETE, CREATE, ALTER, DROP, INDEX`
   on the live schema. For the scheduled import, allow those operations on the live,
   `DB_NAME_new` and `DB_NAME_old` schemas, plus `LOCK TABLES` for dump loading.
   Check the dump and the full swap on a disposable database before switching.
   The import skips global InnoDB settings it cannot change, which can increase
   import time. No global tuning, file or user-management grant is needed for API reads.
3. Set four new GitHub **production environment** secrets, `API_DB_USER`,
   `API_DB_PASS`, `MAINTENANCE_DB_USER`, and `MAINTENANCE_DB_PASS`. The workflow
   maps the first pair to the service's existing `DB_USER` and `DB_PASS` names.
   Before replacing the service file it checks both logins and the API grants.
   The workflow never writes maintenance credentials to the service file.
4. The deploy writes `$APP_DIR/import.env`, mode 600, with the maintenance pair and the
   host, schema, memory and health-check settings. Point the import's scheduler at it
   instead of the service's `.env`, whose account can only read. Do this after the first
   deploy and before the next scheduled import.
5. After deploy, confirm the metadata health check and derived-table jobs succeeded.
   Run or wait for the next import, verify it and
   remove obsolete shared credentials from secrets, files and MariaDB once unused.

## Rollback

A failed database preflight leaves the previous service environment and release
in place. Once preflight passes, the previous API can also read the new service
file after a code rollback. Keep its database access read-only. If the code rolls
back, pause the import until the fix ships. Older scripts still expect the shared credentials.
Avoid redeploying an older workflow that writes those credentials to the service file.
