# Query Tool

The **Query Tool** (`/`, the home page) runs your own SQL against the imported WCA database. Every table of the export and of this project's derived tables can be read.

## Using the page

Write a query in the editor and click **Execute**. The editor completes what fits at the cursor (see [Autocomplete](#autocomplete)); the **Autocomplete** switch replaces the editor with a plain text box and is remembered in the browser. Results show 20 rows a page with **Previous** and **Next**, and the page counts the query's total rows. **Export CSV** downloads every row of the last executed query, not just the page on screen, as a CSV file named after the saved query; editing the query afterwards does not change what it exports until you execute again. **Clear** empties the editor and the results.

The browser loads Monaco from this site only when the Query Tool opens with autocomplete enabled or you turn it on. If the editor fails to load, the plain text box keeps the current SQL. **Ctrl+Enter** (**Cmd+Enter** on macOS) runs the query in either mode.

A word starting with a colon, such as `:wca_id`, is a parameter: the page shows an input for each one and replaces every occurrence with its value, as typed, before sending the query. The value is pasted in unquoted, so a string needs its quotes in the query (`WHERE wca_id = ':wca_id'`).

Saved queries belong to the WCA account that saved them in this browser. Switching accounts resets the editor in open tabs. **Import older queries from this browser** moves queries saved before accounts had separate lists into the current list after confirmation. Only import them if they are yours. Anyone with access to browser storage can still read the data.

The **Sandbox** tab is a scratch query. **+** adds a saved query, kept in the browser's local storage, which saves every edit as you type; saved queries can be renamed and removed. **Share** copies a link with the query in its `query` parameter. Opening the link puts that SQL in the Sandbox without running it and leaves saved queries alone. Parameter values are left out of the link on purpose, since they can be personal; when a query has parameters, the Share message says so. A logged-out visitor keeps the link through the WCA login: the page they started from is kept in `sessionStorage` and restored once the login completes, which also holds for links to the other pages.

When you start a WCA login, the tab saves the return link with a fresh random OAuth `state`. Only the state travels to WCA. At `/auth/login` the site checks that state against the tab's latest login and consumes it before exchanging the code. If you open the callback in another tab without that state or reload a used callback, start a new login.

The tab keeps your **Keep me signed in for 7 days on this device** choice with that login attempt. The default is off. The site removes old login tokens and profiles from local storage, so users of the previous login need to sign in again. Saved queries and qualification views stay in place.

### Browser sessions

`POST /auth/wca/login` takes `code`, the exact site `redirectUri` ending in `/auth/login`, and an optional boolean `remember`. It returns `{ userInfo }` and sets a host-only, HttpOnly cookie with SameSite=Lax. In production the cookie is Secure with path `/server`. Only `remember: true` sets a persistent cookie for seven days. The signed session expires after seven days in either case. Refreshing a page reads the profile from `GET /auth/session` without extending the session. `POST /auth/logout` clears the cookie. A previously copied token remains valid until expiry.

The browser sends credentials and `X-WCA-DB: browser` with API requests. Cookie requests require this custom header, and writes also require a trusted Origin. Tabs notify each other when the login changes and fetch the current profile from the backend. The API still accepts existing WCA bearer tokens and GET-only service tokens.

Protected API routes set `Cache-Control: private, no-store` before checking credentials. This covers cookie sessions, bearer tokens and authentication errors. The backend still reuses cached computations for the current export.

### Autocomplete

`frontend/src/pages/QueryPage/completion.ts` reads the query around the cursor and decides what to offer. It handles unfinished SQL, and `npm test` in `frontend/` covers it without a browser.

- Columns come from the tables of the SELECT the cursor is in, including tables named after the cursor, aliases, subqueries and CTEs. A subquery in an expression also sees the outer tables, by alias. Before there is a `FROM`, every column in the database is listed once.
- After `alias.` or `table.` only that table's columns are listed. A column that several joined tables share is inserted with its table, since the bare name would be ambiguous.
- After `JOIN`, tables that can be joined to the ones already there come first. After `ON`, whole conditions are offered. These are guesses from the column names (`event_id` to `events.id`, `person_id` to `persons.wca_id`), not foreign keys.
- `GROUP BY`, `HAVING` and `ORDER BY` also offer the names given in the SELECT list.
- Event, round type and format IDs are offered with their names after `=`, `!=`, `<>` and in an `IN` list, inside quotes or before them, for `event_id`, `round_type_id`, `format_id` and the `id` of those tables. Typing part of the name finds the ID too.
- Nothing is offered inside other strings, comments, parameters or `LIMIT`, or where you name an alias. A space opens the list only where a table, a column or a join condition is due, so Enter after a finished expression still starts a new line.

## What a query may do

A query must start with `SELECT`, `WITH` (followed somewhere by `SELECT`), `DESC` or `DESCRIBE`. Checking the first word is a convenience, not the security boundary; the database is.

`POST /api/query` and `GET /api/schema` use a pool of their own that connects as a dedicated read-only user, `QUERY_DB_USER` / `QUERY_DB_PASS`, which holds `SELECT` on `DB_NAME` and nothing else: no `FILE`, so a query can neither read nor write files on the database host, no write or schema rights, and no other database. `SELECT` alone covers `DESC` on tables and views and their `INFORMATION_SCHEMA` rows, so the user needs no `SHOW VIEW`.

- A query without a `LIMIT` is paginated by the server, which appends `LIMIT … OFFSET …` and counts the total by wrapping the query in `SELECT COUNT(*)`.
- A query with its own `LIMIT` is run as written and returned as one page. The limit may be at most 100. The server also counts the rows it receives. A page of results over its row limit or 5 MiB is refused. `DESC` and `DESCRIBE` can list more than 100 columns within the same byte limit.
- Variables (`@name`, `@@name`) and executable comments (`/*! … */`, `/*M! … */`) are refused, on pages and exports alike. A page and its count run on separate connections, so a value kept in a variable would not carry over anyway; use a window function for running values. An `@` inside a string, a quoted name or a plain comment is fine.
- Dates and times come back exactly as stored (`2020-01-02`, `2020-01-02 03:04:05`), never converted through the backend's time zone.
- Two result columns with the same name are rejected, because the rows are returned as objects keyed by column name; alias one of them with `AS`.

## The read-only user

Create the user once per server with `backend/create_query_user.sh`, which reads `.env`, connects with `ADMIN_DB_USER` and optional `ADMIN_DB_PASS` supplied to that command alone (see [database accounts](database-accounts.md)), and runs `backend/query_user.sql`. Re-running it updates the password and strips any privilege granted to the user by hand. `QUERY_DB_USER_HOST` sets the host part of the account when the database server does not see the backend as `localhost`. Deploys do not run it, because creating users takes an account that can grant.

The tool fails closed: until `QUERY_DB_USER` is set, or if it names `DB_USER` or `root`, both endpoints return 503 and the backend logs why at startup. It never falls back to the app's own connection.

## API

Each WCA account can run two Query Tool operations at once across tabs and sessions. `POST /api/query` and `POST /api/query/export` share this limit. A third operation gets HTTP 429 with `Retry-After: 1` and a message to wait for one to finish. It does not enter the database queue. Schema lookups, Statistics and other pages have no account limit from the Query Tool.

The backend tracks active operations in memory per process. A page and its simultaneous count use one operation slot, even though they may use two database connections. Closing a tab or receiving an error for one statement leaves the slot occupied until all statements in the operation finish.

`POST /api/query` (authenticated) takes a JSON body `{ "query": "…", "page": 1, "pageSize": 50 }` and returns `{ rows, page, pageSize, total }`. `page` defaults to 1 and `pageSize` to 50; `pageSize` may be at most 100, and a `page` or `pageSize` that is not a whole number in range returns 400 before anything runs. Without a configured read-only user both endpoints return 503. A query that fails the first-word check, uses a variable or an executable comment, has a `LIMIT` above 100, has duplicate column names or fails in the database returns 400 with the database's error message. A query cancelled for running too long returns 400 with `code: "QUERY_TIMEOUT"`. The 5 MiB page limit includes the entire UTF-8 JSON response, including pagination fields. An oversized page returns 400. Every query is logged with the WCA user who ran it.

`POST /api/query/export` (authenticated) takes `{ "query": "…" }` and answers with the whole result as a CSV attachment: UTF-8 with a byte order mark (so Excel reads names outside ASCII correctly), a header row, CRLF line endings, fields quoted only when they hold a comma, a quote or a line break, and NULL as an empty field. It applies the same checks and errors as `POST /api/query`. An export over 100,000 data rows or 32 MiB returns 400 before the download starts. The byte limit includes the byte order mark, header, quoting and line endings.

`GET /api/schema` (authenticated) returns every table of the database with its columns and their types, for autocompletion. `events`, `round_types` and `formats` also carry `values`, their rows as `{ id, name }` in rank order, read from the database so a new event shows up with the next import.

`GET /api/metadata` (not authenticated) returns the developer export's `export_timestamp`, or 404 before the first import.

If the schema or metadata lookup fails after acquiring a connection, the API returns 500 with a short message and logs the database error on the server. Queries and exports still show the author any errors in their own SQL.

## Editor assets and browser test

Vite bundles the Monaco core, SQL syntax, styles, icons and worker from the locked npm package. The editor adds about 4 MB to the deployed files, loaded separately from the main application. The React loader receives the local module before the editor mounts, so it never needs to request scripts from a CDN.

The optional browser test uses a local Vite preview and mock API responses. It blocks external requests and checks suggestions, keyboard execution, the worker and recovery from a missing editor chunk. From `frontend/` after `npm ci`, run:

```sh
npm run build
npm install --no-save --package-lock=false playwright
npx playwright install chromium
node --test test/queryEditor.browser.mjs
```

## Performance

The Query Tool has ten read-only connections and room for twenty waiting connection requests per backend process. Queries, exports and schema reads share that pool. Metadata uses the main API pool, which has the same limits. A full queue returns HTTP 503 with a message asking the caller to try again later. This includes exports, before the download starts.

The limits allow two more batches to wait during a burst. A page and its simultaneous count each need a slot. If one fails to get a slot, work already accepted can still finish. The database timeout starts when the statement runs and does not cover queue time.

Every statement, `DESC` included, runs under `SET STATEMENT max_statement_time=…`, so MariaDB itself kills it after `QUERY_TIMEOUT_SECONDS` (default 60) and the pool connection is freed, rather than leaving the query running after the browser gave up. The user also carries a 60 second `MAX_STATEMENT_TIME` of its own as a backstop; the per-statement limit wins, so `QUERY_TIMEOUT_SECONDS` still applies. A paginated query runs its page and its count side by side, each under the same limit: a slow query costs one limit rather than two, but both must finish, so a query whose total cannot be counted in time is cancelled even if its first page was cheap.

An export runs as one statement under the same time limit, with no count: a query without its own `LIMIT` gets `LIMIT 100001` appended, and the extra row only tells a result at the cap from one over it.

The Query Tool reads rows from the dedicated pool as a stream and discards a connection if it stops reading early. It keeps the rows for one page or builds one CSV buffer as the rows arrive. It only starts sending a response after checking the full result, so a limit error never leaves a partial download. These are per-response byte limits. The driver still decodes individual rows, and encoding, growing the buffer and serving concurrent requests take additional memory.
