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
| Nightly import, load and compute | `IMPORT_DB_USER`, `IMPORT_DB_PASS` in `$APP_DIR/import.env` | One direct grant on the staging schema only |
| Nightly import, publish | The maintenance pair, in `$APP_DIR/import.env` | Publish verified tables across the live, new and old schemas |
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

## Nightly import

The deploy writes the two import settings to `$APP_DIR/import.env` from the
**production environment** secrets of the same names, and fails without them.
Nothing else gets them. Use a separate password for each account. For local setup, create a password-protected loader in your
disposable MariaDB and grant it the following, adjusting the schema and host.
Escape each literal underscore, including the one before `new`.

```sql
GRANT SELECT, INSERT, DELETE, CREATE, DROP, INDEX, ALTER, LOCK TABLES
  ON `wca\_new`.* TO 'stage_loader'@'localhost';
```

Export both pairs of job credentials before running `backend/update_database.sh`.
Use a current MariaDB server and client with `SHOW GRANTS FOR PUBLIC` and
`--sandbox` support. The importer refuses missing or extra loader privileges,
roles, grants on wildcard schemas and extra PUBLIC privileges. It ignores MariaDB
option files when loading and publishing. Use the same database host, default
port and socket for the command-line client and compiled builders. Use a simple
`DB_NAME` starting with a letter, up to 60 ASCII letters, digits and underscores.

Schedule only one host and OS user for a database. The importer takes a
nonblocking `flock` on `$DB_NAME.import.lock` in `IMPORT_TMP_DIR`, or in
`$HOME/.cache/wca-db` when that is unset. The lock is local to this host.
Use a private scratch parent that outlives releases, with room for both
downloads and both rankings. Each run removes only its own temporary directory.

- HTTPS downloads are limited to 8 GiB each. Read exactly one top-level SQL
  member and one copy of each required results file. Check the ranks metadata
  (up to 64 KiB), header, fields, row counts and load warnings. Only the two
  fixed TSV statements can use local infile. Each TSV is limited to 2 GiB.
- The loader streams up to 32 GiB of expanded SQL through the existing index
  deferral pass. The awk process has a 1 GiB memory and index file ceiling.
  TSV checks run during extraction. There is no second pass
  over the SQL archive. The loader also builds the indexes and derived data.
- Accept simple InnoDB and MyISAM base tables, check essential datasets and reject
  cross-schema references before the publisher runs one atomic `RENAME TABLE`.
  The publisher never runs SQL from the archives. These checks do not prove
  the authenticity or completeness of the export. A staging job still shares
  MariaDB CPU, disk space and memory with the application.

### Switching an existing scheduled import

1. After separating the API and maintenance accounts, pause the scheduler and
   let any running job finish. Keep the previous release and job configuration
   available. Confirm that the publisher can still rename tables across the
   three schemas. Create the staging account and grant above.
2. Before deploying this change, set the `IMPORT_DB_USER` and `IMPORT_DB_PASS`
   secrets. Confirm the lock path, scratch space, `flock`, `curl`,
   `unzip`, MariaDB client flags and compiled `dist/import_validation.js` in the
   candidate release. Rehearse on an isolated database using representative
   archives before enabling the schedule. The integration test uses synthetic
   ZIP files and substitutes small jobs for the feature-specific computations.
3. After deployment point the scheduler at the new release and resume it.
   Confirm the first successful swap, both export timestamps and normal reads.
   On a failed validation leave the current database in place and investigate
   before retrying. The next run recreates staging.
4. To roll back, pause the scheduler and wait for any active run to finish.
   Keep serving the last successful import. Keep the isolated loader when
   rolling back the API. Earlier import scripts execute downloaded SQL with
   publishing rights, so keep the schedule paused if the loader is unavailable.
   A code rollback cannot restore a previous export after a successful swap.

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
   `DB_NAME_new` and `DB_NAME_old` schemas. Give the separate loader the exact
   grant above for the new schema alone.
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
