# Statistics

The **Statistics** navigation tab (`/statistics`) provides 19 views for exploring this project’s imported WCA database. WCA login is required, as with the other tools.

| Statistics | Filters |
| --- | --- |
| Sum of ranks | Region, gender, events, single/average |
| Sum of country ranks | Gender, events, single/average |
| Medal collection | Region, gender, year, events |
| Top 100 results and appearances | Region, gender, year, event, single/average |
| Best podiums | Competition region, year, event |
| Records by competitor and competition | Region, gender, year, events |
| Oldest standing records | Region, gender, events, single/average |
| Most competitions and most persons | Region, gender, year, events |
| Personal solves, personal solves in one competition, competition solves | Region, gender, year, events |
| Uncrowned kings and podium missers | Region, gender, event |
| Record missers | Region, gender, event, single/average |
| All events achiever | Region, gender |
| Most nth place | Region, gender, year, events, 2nd/4th, include DNF/DNS |

## Using the page

Selecting one event provides the per-event medal and placement variants; selecting a year provides yearly personal-solve standings. The **2×2 to 5×5** preset provides the corresponding rank-sum variants. Selected filters and pagination are stored in the URL. Opening the page, including a filtered URL, restores the filters without querying statistics. Click **Show statistics** to load results. After submission, pagination and browser history load the selected results; **Reset filters** clears results and returns to the idle state.

## How results are counted

Region supports the world, all continents, and all countries in the export. Competition statistics use the competition location. Competitor statistics use current nationality for rank sums, medals, solves, and all-events completion, and nationality at the time of the result for attendance, placements, top-100 results, records set, and missers. Year filters use competition start dates. Gender selects competitors while retaining official placements and regional event ranks.

Top-100 singles count individual attempts rather than round bests and include all ties at the cutoff. Average results show their individual attempts. Solve statistics distinguish successful attempts from DNF/DNS attempts and unused zero slots. Medal counts use successful finals; nth-place counts include all rounds. Linked rounds are ranked by the WCA as one round, over everybody's better result, so they count as one here too: a linked final gives one set of medals, by the place over all its rounds, and somebody who skipped its last round can still have won it. Missing events in rank sums receive the last regional/world rank plus one. All-events completion requires successful singles and every available average in current events, and measures days from the first competition to completion.

Best podiums use official WCA finals, with each competitor's better result in a linked one, including successful-attempt means for Fewest Moves and points for Multi-Blind. Combined dual Fewest Moves results require competition metadata outside the WCA export and are not reconstructed. Standing-record age is measured at the developer export date.

## API

The API exposes authenticated `GET /api/statistics/options` and `GET /api/statistics`. The latter accepts a `statistic` ID, its supported filters, `page` (default 1), and `page_size` (default 50, maximum 100). Multiple events use a comma-separated `events` value. Unsupported or invalid filters return 400.

## Performance

Queries use MariaDB’s database-enforced statement timeout (`QUERY_TIMEOUT_SECONDS`, default 60 seconds, capped at 300 for statistics), and raise the temporary-table ceiling for the statement only (`STATISTICS_MEMORY_MB`, default 64, clamped to 16–1024). A statistic groups the whole export into a temporary table, which spills to disk at MariaDB’s 16 MB default and costs three to four times the runtime; 32 MB already recovers nearly all of it. The ceiling is charged per statement against a pool of ten, so budget for ten times the value. Sort and join buffers stay at 2 MB and 4 MB whatever it is set to, because Linux allocates a sort buffer per sort and a larger one measures slower rather than faster. Raising the ceiling to 256 MB is worth roughly four times on “most personal solves in one competition”, whose intermediate is the one large enough to need it; every other statistic is at full speed by 64 MB.

The filter options load from small tables, except the list of years, which offers a year once any competition started in it has results. It is found year by year, stopping at the first competition with results, so it costs a few dozen lookups into `results`; checking every competition for results instead cost one lookup each, about twenty thousand random reads from disk, and kept the filters loading for several seconds after each restart.

Results are cached in chunks of ten adjacent pages, so pagination reuses the same computation. Chunk storage is limited to 100 entries and 10,000 rows, with at most 100 individual page responses retained. Cache keys use the export timestamp and canonical event selections; results stay valid for that export until evicted. The export timestamp is checked once per minute, and unchanged exports reuse the existing filter metadata. An updated export clears cached chunks and pages; without an export timestamp, chunks expire after five minutes. Concurrent requests for pages in the same chunk share a computation.

The first chunk of every statistic's default view (World, every filter at its default) is also stored in the database, in `statistics_defaults`, so the view a visitor lands on is answered from one primary-key lookup in a few milliseconds instead of running the statistic: up to two minutes for sum of ranks without the buffer pool to hold the ranks, and still tens of seconds for the competitor-ranking statistics. The in-memory cache above is empty after every import, deploy or restart, so without the stored views the first visitor after each of those waits for the full computation. `compute_statistics_defaults.sh` fills the table: the import runs it on the staging database before the swap, about five to ten minutes for all nineteen, and every deploy runs it on the live one. A stored chunk is keyed on a hash of the export timestamp, the filters and the statement with its parameters, so a release that changes a statistic's query no longer finds the previous answer: the deploy computes the new one, and until it does the statistic runs live. The script only computes keys that are missing and removes the ones that no longer match, so a deploy that changes no statistic costs a few queries. Reading the table is only ever a shortcut: if it is missing, the row is missing or the read fails, the statistic runs as it would without it. A statistic that fails or times out while being stored is skipped and runs live. The script runs every statistic with the 300-second ceiling rather than the visitor's timeout, since nobody waits on it and the slowest statistics are the ones worth storing.

Attendance and solve statistics read `statistics_entries`, one row per competitor, competition and event carrying that entry's successful and attempted solves, with nationality at the time in the key. Aggregating five million entries replaces joining seven million results to thirty-two million attempts, and the key orders competition-first so a year or competition-region filter becomes a prefix range; a second index orders it competitor-first and covers the attendance count outright. `update_database.sh` builds the table into the staging database before the swap, so it always matches the export it was computed from. Deploys do not import, so they run `compute_statistics_entries.sh --if-missing`, which builds the table for a database last imported before it existed and costs one query once it does. Run `backend/compute_statistics_entries.sh [database]` by hand to rebuild it outright. Until the table exists `GET /api/statistics` returns 503 saying which script to run.

Uncrowned kings, podium missers and record missers read `statistics_event_bests`, one row per competitor, event and nationality at the time, holding the best single and average there and whether the competitor ever set a regional single or average record. Each statistic ranks the competitors of one event by their best and excludes those with the disqualifying result: a flagged record, or a final won or podium made in `statistics_places` below. Both sides are one range of an index that starts with the event, instead of two passes over every result of the event. The same script and import step as `statistics_entries` build it (`compute_statistics_entries.sh`, which `--if-missing` treats table by table), and the statistics answer 503 naming that script until all three tables exist.

Medal collection, most podium places, best podiums, uncrowned kings and podium missers read `statistics_places`, the results placed first to fourth with the columns those statistics read from `results`: a seventh of the rows, so the same conditions and joins run over a seventh of the data. No other result can count towards any of them. Linked rounds have one row per competitor there, their better result with the place over all the rounds (`global_pos`), marked with the last round's type so that a linked final counts as a final. Every other result keeps its place in its round. The person and competitions together pages read their medals and podiums from it as well. Indexes on event and on competition keep an event or year filter a range, as on `results`, and one on the competitor serves the pages. The same script and import step build it.

Sum of ranks counts a competitor missing an event one past the event's last regional rank. Those penalties are read by a statement of their own first, one grouped pass over the rank table, and reach the sums as parameters. Computed inside the same statement, MariaDB read the rank set once for them and once more for the sums, and joined every rank back to them, which was most of the statistic's time.

Every statistic runs with `optimizer_switch='split_materialized=off'`. With split materialization on, MariaDB may compute a grouped derived table once per joined row, restricted to that row's key (`LATERAL DERIVED` in `EXPLAIN`), instead of once for the whole export. MariaDB 10.5, which production runs, chooses this plan for “most competitions”: it runs an aggregation per competitor and does not finish within five minutes, while the grouping on its own takes about eight seconds. Newer versions do not choose it for these queries, but no statistic benefits from it.

Queries join `persons`, `countries` and `competitions` only where a filter or an output value reads them, and attach names after grouping rather than carrying them through it, so an unfiltered statistic aggregates rows from one table alone. Server memory is the remaining limit: the export is around 15 GB against MariaDB’s default 128 MB `innodb_buffer_pool_size`, so every statistic reads from disk. Raising the buffer pool to a few GB is the largest single improvement available and needs no change here.
