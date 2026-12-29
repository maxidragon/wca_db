# AGENTS.md

Notes for working on this repository. The user-facing overview is in [README.md](README.md); each page has its rules, API and performance notes in `docs/`:

- [docs/query-tool.md](docs/query-tool.md)
- [docs/statistics.md](docs/statistics.md)
- [docs/person.md](docs/person.md)
- [docs/compare.md](docs/compare.md)
- [docs/nemeses.md](docs/nemeses.md)
- [docs/relations.md](docs/relations.md)
- [docs/competitions-together.md](docs/competitions-together.md)
- [docs/best-ever-ranks.md](docs/best-ever-ranks.md)
- [docs/what-place.md](docs/what-place.md)
- [docs/achievements.md](docs/achievements.md)
- [docs/qualifications.md](docs/qualifications.md)
- [docs/upcoming-competitions.md](docs/upcoming-competitions.md)
- [docs/wrapped.md](docs/wrapped.md)

Read the relevant doc before changing a feature, and update it in the same change when behaviour, an endpoint or a performance trade-off changes. A new page gets its own doc and a short paragraph in the README; the README stays an overview.

## Layout

- `backend/`: Express + TypeScript on MariaDB. `src/index.ts` holds the routes; each feature has its own module (`query_tool.ts`, `statistics.ts`, `person.ts`, `compare.ts`, `nemeses.ts`, `qualifications.ts`, `relations.ts`, `achievements.ts`, `best_ever_ranks.ts`, `what_place.ts`, `upcoming_competitions.ts`, `wrapped/`, `wrapped_usage.ts`). Tests are in `backend/test/*.test.cjs` and run against the compiled `dist/`.
- `frontend/`: React + Vite + Tailwind, with one directory per page in `src/pages/`. `frontend/README.md` is the unmodified Vite template.
- `backend/*.sh` and `backend/*.sql`: import and derived-table scripts, and `create_query_user.sh` / `query_user.sql` for the Query Tool's user. See below.

## Commands

| What | Where | Command |
| --- | --- | --- |
| Install | `backend/`, `frontend/` | `npm ci` |
| Dev server | `backend/`, `frontend/` | `npm run dev` |
| Build | `backend/`, `frontend/` | `npm run build` |
| Lint | `frontend/` | `npm run lint` (the backend has no linter) |
| Tests | `backend/` | `npm test`, or `npm run test:statistics` for the statistics tests alone |
| Integration tests | `backend/` | `TEST_DB_SOCKET=/path/to/test-mariadb.sock npm test` |

`npm test` builds first. Without `TEST_DB_SOCKET`, only the filter-validation and cache-behaviour tests run; the database integration tests are skipped, and the person tests are integration tests throughout. With it, each test file creates a uniquely named fixture database on that socket as the local root user and drops only that database afterwards. The statistics tests exercise every statistic and filter combination, and check calculations and pagination. The tests never load `.env` or use its connection settings. Keep it that way: never point them at a server holding real data.

CI (`.github/workflows/ci.yml`) runs the backend tests against a MariaDB installed on a GitHub-hosted runner, plus the frontend lint and build, on every pull request and every push to `main`. The Deploy workflow also builds on a GitHub-hosted runner. Only its deployment job uses the self-hosted runner on the production host.

## Data and derived tables

`backend/update_database.sh` downloads the developer dump and the results TSV export (for the official `ranks_single` and `ranks_average`), imports them into a staging database, builds the derived tables and indexes, and swaps it in. The two exports are generated independently, so each timestamp is stored as metadata. The ranks export can be newer than the dump.

Derived data the features depend on:

| Data | Built by | Used by | Missing → |
| --- | --- | --- | --- |
| `statistics_entries` | the import, or `compute_statistics_entries.sh [--if-missing] [database]` | Statistics, Person, Compare, Achievements | Achievements falls back to attempts, others return 503 naming the script |
| `statistics_event_bests` | the import, or `compute_statistics_entries.sh [--if-missing] [database]` (the same script) | Statistics: uncrowned kings, podium missers, record missers | 503 naming the script |
| `statistics_places` | the import, or `compute_statistics_entries.sh [--if-missing] [database]` (the same script) | Statistics: medal collection, most podium places, best podiums, uncrowned kings, podium missers; Person; Compare; Competitions Together | 503 naming the script |
| `statistics_competitions` | the import, or `compute_statistics_entries.sh [--if-missing] [database]` | Person competition totals | 503 naming the script |
| `statistics_records` | the import, or `compute_statistics_entries.sh [--if-missing] [database]` | Statistics record lists by person and competition | 503 naming the script |
| `statistics_rosters` | the import, or `compute_statistics_entries.sh [--if-missing] [database]` | Statistics: most competitions together | 503 naming the script |
| `rank_indexes.sql` | the import; deploy reruns it (idempotent) | Nemeses, What Place Would I Be | slow queries |
| `qualification_indexes.sql` | the import; deploy reruns it | Qualifications | 503 naming the file |
| `linkings` | the import, or `compute_linkings.sh [--if-missing] [database]`; deploy runs `--if-missing` | Relations | 503 |
| `best_ever_ranks` | the import (needs `npm run build` first), or `compute_best_ever_ranks.sh [--if-missing] [database]`; deploy runs `--if-missing` | Best Ever Ranks | 503 |
| `wrapped` | the import (needs `npm run build` first), or `compute_wrapped.sh [--if-outdated] [database]`; deploy runs `--if-outdated`, which also rebuilds it after a change to its code | `GET /api/wrapped/:personId/:year` | 503 |
| `statistics_defaults` | the import (needs `npm run build` first), or `compute_statistics_defaults.sh [database]`; deploy runs it too, and it only computes what is missing | Statistics (each statistic's default view) | the statistic runs live |

The opens of Wrapped are the one thing here that no import can bring back. They are in an SQLite file outside the database (`WRAPPED_USAGE_DB`, see [docs/wrapped.md](docs/wrapped.md#usage)), which is backed up every night by a job outside this repository.

Every derived table is built in the staging database before the swap, so it matches the export it was computed from and is never missing from the live database. The swap is a single `RENAME` of every table, and the rebuild scripts build a `_new` table and rename it into place, so a manual rerun never empties a live table either. Keep new derived tables to the same pattern. Deploys do not import. A new derived table or index therefore needs an idempotent step in `.github/workflows/deploy.yml`, so a database imported before it existed still works. Follow the existing `--if-missing` pattern.

## Deploys

A push to `main` deploys to production (`.github/workflows/deploy.yml`), except one that touches only `docs/` or Markdown. The workflow reads where to deploy from the `production` environment's secrets (`APP_DIR`, `SERVICE`, `API_PORT`) and the runner from the `DEPLOY_RUNNER_LABEL_PRODUCTION` repository variable, and refuses to run without them. It installs a new release beside the live one, switches to it, and switches back if the backend does not answer `/api/metadata` within 30 seconds.

The hosted build runs without production secrets and with npm install scripts disabled. The release artifact contains `frontend/dist`, `backend/dist` and runtime `backend/node_modules`. Native Node addons and platform-specific runtime dependencies would require a compatible build target, so the build rejects them. Actions use full commit SHAs with version comments for Dependabot.

The deployment job downloads the exact artifact ID from the same run into a temporary directory, verifies the digest and runs `.github/scripts/check_release.cjs` with the system Node before writing settings. Executable scripts and SQL come from a separate checkout of the same commit. After the artifact expires, rerun the whole workflow to rebuild it.

`backend/update_database.sh` is the import. It is run on a schedule outside this repository, and is safe to rerun: a failed run leaves the live database as it was.

Dependabot opens grouped PRs monthly (`.github/dependabot.yml`). Minors and patches at least a week old merge themselves once CI is green, and the merge dispatches the deploy (`dependabot-auto-merge.yml`); majors wait for a person.

A new setting goes into the deploy's `Write .env` step and into `SETTINGS` in `.github/scripts/write_backend_env.sh`. Secrets belong to the `production` environment, not the repository.

## Query Tool security

User-written SQL runs only as the read-only `QUERY_DB_USER` (SELECT on the app database, no FILE), on its own pool, and the endpoints fail closed with 503 without it. Never route user SQL through the main pool, never fall back to it, and never treat `validateQuery()` as a security check. `backend/test/query_tool.test.cjs` proves the user cannot write, read files or reach other databases; keep it passing. See [docs/query-tool.md](docs/query-tool.md).

## Performance constraints

The export is around 15 GB against MariaDB's default 128 MB buffer pool, so most queries read from disk. Before "simplifying" a query or a setting, read the Performance section of the feature's doc. Settings that look arbitrary are measured:

- `QUERY_TIMEOUT_SECONDS` is enforced by the database per statement, not by Node. Statistics cap it at 300.
- `STATISTICS_MEMORY_MB` raises only the temporary-table ceiling, per statement, against a pool of ten connections. Sort and join buffers are fixed at 2 MB and 4 MB on purpose: larger ones measured slower.
- Caches are keyed on the export timestamp, so a new import invalidates them. Keep new caches keyed the same way and bounded.
- Join `persons`, `countries` and `competitions` only where a filter or an output reads them, and attach names after grouping.

## Conventions

- Commits follow Conventional Commits: `type(scope): description`, with an optional scope such as `person` or `statistics`.
- Branches are named `type/short-description`, e.g. `feat/person-page` or `fix/statistics-memory-budget`.
- Endpoints are authenticated (`ensureAuthenticated`), validate their input, and answer 400 for malformed input, 404 for an unknown ID and 503 when a derived table is missing. Validation happens before any query runs.
- `ensureAuthenticated` accepts the JWT minted at WCA login, or `Bearer <SERVICE_TOKEN>` when that env var is set. The service token works for GET only (anything else is 403) and sets `req.user` to `SERVICE_USER`, which has no WCA account: code reading the user must not assume `wcaUserId` or `wcaId`, and a write endpoint must stay non-GET. A session from the wrapped login opens nothing here: `ensureAuthenticated` refuses it, and `/api/wrapped` is open to anybody.
- Use invented WCA IDs and values in tests and fixtures, never rows copied from the real export.
