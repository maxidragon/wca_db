# Database accounts

Use different MariaDB users and passwords for each job. Give the service and the
deploy runner different OS users. Keep job secrets, the runner workspace, the
scheduler configuration and write access to release code outside the API user's
permissions. A shared OS account can read other processes' environments.

| Consumer | Credentials | Scope |
| --- | --- | --- |
| API and Wrapped | `DB_USER`, `DB_PASS` in the service environment | Direct `SELECT` on exactly `DB_NAME` |
| [Query Tool](query-tool.md#the-read-only-user) | `QUERY_DB_USER`, `QUERY_DB_PASS` | Separate read-only account with its own time limit |
| Deploy and rebuilds | `MAINTENANCE_DB_USER`, `MAINTENANCE_DB_PASS` in the job | Build, replace and index derived tables in the live schema |
| Nightly import | Same setting names in the scheduler, preferably its own account | Also create, populate, swap and drop the two staging schemas |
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
   Only maintenance steps and that check receive the second pair. The workflow
   never writes maintenance credentials to the service file.
4. Stage a private job environment outside the release and the API user's reach.
   Include the import credentials and any host, schema, memory, temporary-directory
   and health-check settings used by the scheduler. Pause the scheduled job for the
   cutover and let any running import finish. Stop sourcing the service's `.env`
   in the scheduler. Point the job at the new release and its private environment.
5. After deploy, confirm the metadata health check and derived-table jobs succeeded.
   Resume the scheduled import on the new scripts. Verify the next import and
   remove obsolete shared credentials from secrets, files and MariaDB once unused.

## Rollback

A failed database preflight leaves the previous service environment and release
in place. Once preflight passes, the previous API can also read the new service
file after a code rollback. Keep its database access read-only. If the code rolls
back, pause the import and use the newer maintenance scripts with their job
environment until the fix ships. Older scripts still expect the shared credentials.
Avoid redeploying an older workflow that writes those credentials to the service file.
