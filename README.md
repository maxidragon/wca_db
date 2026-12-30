# WCA DB

Tools for querying and exploring the WCA developer database export: a SQL console, statistics, and pages about competitors and competitions. Every tool requires logging in with a WCA account. The database is reimported every night, so results follow the latest export.

## Features

**Query Tool** (`/`): run read-only SQL against the whole export. `SELECT`, `WITH` and `DESCRIBE` are allowed. Table and column names are autocompleted from the schema. Results are paginated, an explicit `LIMIT` can be at most 100, and a query that runs longer than the time limit is cancelled. Queries can use `:parameters`, be saved in the browser, and be shared as a link. [Details](docs/query-tool.md)

**Statistics** (`/statistics`): 21 rankings across the whole export, including sum of ranks, medal collections, top 100 results, best podiums, records, oldest standing records, most competitions individually and together, personal solves, average solves per competition, uncrowned kings, record missers and all-events achievers. Each can be filtered by region, gender, year and events. Filters are stored in the URL, so a view can be shared. [Details](docs/statistics.md)

### Competitors

**Person** (`/person`): one competitor at a glance. It shows personal bests with world, continental and national ranks, every result they have, grouped by event or by competition, every competition they have results from, every competition they have delegated or organized, who they compete with most, where they compete, and counts of competitions, solves, medals, records and their longest PR streak. [Details](docs/person.md)

**Compare speedcubers** (`/compare`) shows results for two to six competitors side by side, including head-to-head scores, medals, titles, records and personal bests. Separate tabs list competitions and podiums they shared and competitions they delegated or organized together. [Details](docs/compare.md)

**Nemeses** (`/nemeses`): everyone who ranks better than a competitor in every event they hold a rank in. This is the definition [Nemesizer](https://www.nemesizer.com/) uses. The list can be narrowed to the competitor's continent or country. [Details](docs/nemeses.md)

**Relations** (`/relations`): the shortest chain of competitors linking two people, where each step is two people who competed at the same competition. Each link lists the competitions the pair shared. Competitions held across several locations at once do not link people, because their competitors never met. This covers multi-location Fewest Moves competitions and those under a multi-country region. [Details](docs/relations.md)

**Best Ever Ranks** (`/best-ever-ranks`): the best world, continental and national rank a competitor ever held in each event, single and average, with the result and the competition that set it. These are not their current ranks: a rank held years ago and since lost still counts. The table is computed after each import. [Details](docs/best-ever-ranks.md)

**What Place Would I Be** (`/what-place`): the world, continental and national place a result would take in the current rankings, next to the competitor's current ranks. It is also a tab of the Person page. [Details](docs/what-place.md)

**Wrapped** (no page for it here): one competitor's year as one JSON document at `GET /api/wrapped/:personId/:year`, for a separate app that shows it. It needs no login. The table behind it is computed after each import. `/wrapped-usage` shows the site's owner how many competitors had their year opened. [Details](docs/wrapped.md)

### Competitions

**Upcoming Competitions** (`/upcoming-competitions`): every announced competition that has not ended yet, as a list or on an OpenStreetMap map. Besides region, dates, events and a name search, it filters by championships (include, exclude or only), competitor limit and registration status, and for a logged-in competitor, by countries they have not competed in. [Details](docs/upcoming-competitions.md)

**Achievements** (`/achievements`): milestones reached at a competition. These are competitors reaching their 100th, 150th, … competition, Delegates reaching their 100th, … delegated competition, competitors crossing successful-attempt milestones, and pairs reaching 100, 150 or 200 competitions together. For a competition that has not finished yet, it uses accepted registrations to show who is likely to reach a milestone. [Details](docs/achievements.md)

**Qualifications** (`/qualifications`): for a competition with qualification requirements, everyone who meets them, checked the way the WCA checks them at registration. There is one list per event and one list of unique competitors. Custom mode takes requirements you set yourself. Lists can be filtered by region and by who has competed recently, and saved as views. [Details](docs/qualifications.md)

## Getting started

The frontend (`frontend/`) is React with Vite; the backend (`backend/`) is Express on MariaDB.

```sh
cd backend
npm ci
cp .env.example .env        # API credentials and a WCA OAuth application
npm run build
# Set up the publisher and staging credentials as in docs/database-accounts.md.
./update_database.sh
# For a disposable local MariaDB with passwordless root:
ADMIN_DB_USER=root ./create_query_user.sh
npm run dev

cd ../frontend
npm ci
npm run dev
```

The API and Query Tool each need their own read-only MariaDB account in production.
Imports and rebuilds read their credentials from the job environment. See
[database accounts](docs/database-accounts.md) for setup, deployment and rollback.

The backend signs login sessions with `JWT_SECRET`. Set it to a private random value for
`npm start` and deployment. To generate one locally, run `openssl rand -hex 32`.
With the setting empty or left at the old example value, `npm run dev` generates a temporary
key. Logins then survive automatic reloads and expire when you restart `npm run dev`.

The site uses a session cookie by default. Select **Keep me signed in for 7 days on this device**
when logging in to keep the cookie across browser sessions. Logging out removes it.
For local HTTP development, use `npm run dev` with the same loopback hostname for the frontend
and backend. Production serves the API over HTTPS under `/server`. Set `FRONTEND_ORIGIN` to the
site's HTTPS origin or leave it empty for same-origin requests behind that proxy.

## Tests

```sh
cd backend
npm test                                          # unit tests; integration tests are skipped
TEST_DB_SOCKET=/path/to/test-mariadb.sock npm test  # also runs the MariaDB integration tests
```

The integration tests create and drop their own fixture database on the server you name, and never read `.env`. In `frontend/`, run `npm test` with Node 22.13 or newer, then `npm run lint` and `npm run build`. CI runs all of these on every pull request.

Notes for contributors, human or agent, are in [AGENTS.md](AGENTS.md).
