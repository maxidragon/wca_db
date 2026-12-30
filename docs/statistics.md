# Statistics

The **Statistics** navigation tab (`/statistics`) provides 21 views for exploring this project’s imported WCA database. WCA login is required, as with the other tools.

| Statistics | Filters |
| --- | --- |
| Sum of ranks | Region, gender, events, single/average |
| Sum of country ranks | Gender, events, single/average |
| Medal collection | Region, gender, year, events |
| Top 100 results and appearances | Region, gender, year, event, single/average |
| Best podiums | Competition region, year, event |
| Records by competitor and competition | Region, gender, year, events |
| Oldest standing records | Region, gender, events, single/average |
| Most competitions, most competitions together and most persons | Region, gender, year, events |
| Personal solves, personal solves in one competition, average solves per competition, competition solves | Region, gender, year, events |
| Uncrowned kings and podium missers | Region, gender, event |
| Record missers | Region, gender, event, single/average |
| All events achiever | Region, gender |
| Most nth place | Region, gender, year, events, 2nd/4th, include DNF/DNS |

## Using the page

Open **Statistic** to browse the categories or search by name, category or example question. Use the arrow keys and Enter to choose a match. Escape or leaving the field keeps the previous choice. Switching statistics retains only filters supported by the new statistic.

For statistics that accept multiple events, screens narrower than 40rem (normally 640px) show an **Events** button. Search by name or event ID, tick as many events as you want and close with **Done**. The selections take effect in the form immediately. Wider screens show the same checkboxes inline. Resizing keeps your choices. **All events** clears the selection. Statistics that require a single event always show **Event**.

Selecting one event provides the per-event medal and placement variants; selecting a year provides yearly personal-solve standings. The **2×2 to 5×5** preset provides the corresponding rank-sum variants. Selected filters and pagination are stored in the URL. Opening the page, including a filtered URL, restores the filters without querying statistics. Click **Show statistics** to load results. After submission, pagination and browser history load the selected results; **Reset filters** clears results and returns to the idle state.

## How results are counted

Region supports the world, all continents, and all countries in the export. Competition statistics use the competition location. Competitor statistics use current nationality for rank sums, medals, solves, and all-events completion, and nationality at the time of the result for attendance, placements, top-100 results, records set, and missers. Year filters use competition start dates. Gender selects competitors while retaining official placements and regional event ranks.

**Most competitions together** ranks pairs by the number of distinct competitions where both people had results, including unsuccessful results and multi-location competitions. Each pair appears once. Region and gender apply to both people. Region uses the country each represented at that competition, while the table shows their current regions. With events selected, each person must have entered at least one of them. For example, selecting 2×2 and 3×3 counts a competition where one entered only 2×2 and the other only 3×3. Selecting just 3×3 requires both to have entered 3×3.

Top-100 singles count individual attempts rather than round bests and include all ties at the cutoff. Average results show their individual attempts. Solve statistics count successful solves and attempts. An attempt is one that was started, so a DNF is one, and a DNS or an unused zero slot is not. **Average solves per competition** divides those successful solves by the competitions where the competitor started at least one attempt, so a competition with only DNS does not lower it. It ranks competitors with at least 20 such competitions, counted after the filters: with a year or events selected, the 20 have to be in that year or those events. Ranks use the exact average, so two that round to the same value can still rank apart.

Medal counts use successful finals; nth-place counts include all rounds. Linked rounds are ranked by the WCA as one round, over everybody's better result, so they count as one here too: a linked final gives one set of medals, by the place over all its rounds, and somebody who skipped its last round can still have won it. Missing events in rank sums receive the last regional/world rank plus one. All-events completion requires successful singles and every available average in current events, and measures days from the first competition to completion.

Best podiums use official WCA finals, with each competitor's better result in a linked one, including successful-attempt means for Fewest Moves and points for Multi-Blind. Combined dual Fewest Moves results require competition metadata outside the WCA export and are not reconstructed. Standing-record age is measured at the developer export date.

## API

The API exposes authenticated `GET /api/statistics/options` and `GET /api/statistics`. The latter accepts a `statistic` ID, its supported filters, `page` (default 1), and `page_size` (default 50, maximum 100). For `most-competitions-together`, the page number can exceed one million as long as `page × page_size` is a safe integer. Multiple events use a comma-separated `events` value. Unsupported or invalid filters return 400.

The main API pool has ten connections and allows twenty waiting connection requests per process. Statistics shares this pool with other pages such as Person and Compare. A full queue returns 503 and asks the caller to retry later, including when checking for derived tables or reading a stored default.

## Performance

Queries use MariaDB’s database-enforced statement timeout (`QUERY_TIMEOUT_SECONDS`, default 60 seconds, capped at 300 for statistics), and raise the temporary-table ceiling for the statement only (`STATISTICS_MEMORY_MB`, default 64, clamped to 16–1024). A statistic groups the whole export into a temporary table, which spills to disk at MariaDB’s 16 MB default and costs three to four times the runtime; 32 MB already recovers nearly all of it. The ceiling is charged per statement against a pool of ten, so budget for ten times the value. Sort and join buffers stay at 2 MB and 4 MB whatever it is set to, because Linux allocates a sort buffer per sort and a larger one measures slower rather than faster. Raising the ceiling to 256 MB is worth roughly four times on “most personal solves in one competition”, whose intermediate is the one large enough to need it; every other statistic is at full speed by 64 MB.

The filter options load from small tables, except the list of years, which offers a year once any competition started in it has results. It is found year by year, stopping at the first competition with results, so it costs a few dozen lookups into `results`; checking every competition for results instead cost one lookup each, about twenty thousand random reads from disk, and kept the filters loading for several seconds after each restart.

Results are cached in chunks of ten adjacent pages, so pagination reuses the same computation. Chunk storage is limited to 100 entries and 10,000 rows, with at most 100 individual page responses retained. Cache keys use the export timestamp and canonical event selections; results stay valid for that export until evicted. The export timestamp is checked once per minute, and unchanged exports reuse the existing filter metadata. An updated export clears cached chunks and pages; without an export timestamp, chunks expire after five minutes. Concurrent requests for pages in the same chunk share a computation.

The first chunk of every statistic's default view (World, every filter at its default) is also stored in the database, in `statistics_defaults`, so the view a visitor lands on is answered from one primary-key lookup in a few milliseconds instead of running the statistic: up to two minutes for sum of ranks without the buffer pool to hold the ranks, and still tens of seconds for the competitor-ranking statistics. The in-memory cache above is empty after every import, deploy or restart, so without the stored views the first visitor after each of those waits for the full computation. `compute_statistics_defaults.sh` fills the table: the import runs it on the staging database before the swap, and every deploy runs it on the live one. A stored chunk is keyed on a hash of the export timestamp, the filters and the statement with its parameters (and those of the statement that prepares it, for the statistics below that have one), so a release that changes a statistic's query no longer finds the previous answer: the deploy computes the new one, and until it does the statistic runs live. The script only computes keys that are missing and removes the ones that no longer match, so a deploy that changes no statistic costs a few queries. Reading the table is only ever a shortcut: if it is missing, the row is missing or the read fails after acquiring a connection, the statistic runs as it would without it. A statistic that fails or times out while being stored is skipped and runs live. The script runs every statistic with the 300-second ceiling rather than the visitor's timeout, since nobody waits on it and the slowest statistics are the ones worth storing.

Attendance and solve statistics read `statistics_entries`, one row per competitor, competition and event carrying that entry's successful and attempted solves, with nationality at the time in the key. Aggregating five million entries replaces joining seven million results to thirty-two million attempts, and the key orders competition-first so a year or competition-region filter becomes a prefix range; a second index orders it competitor-first and covers the attendance count, the personal solves and the average solves per competition outright. `update_database.sh` builds the table into the staging database before the swap, so it always matches the export it was computed from. Deploys do not import, so they run `compute_statistics_entries.sh --if-missing`, which builds the table for a database last imported before it existed and costs one query once it does. Run `backend/compute_statistics_entries.sh [database]` by hand to rebuild it outright. A deploy leaves an existing table as it is, so a change to how solves or attempts are counted shows after the next import. Until the table exists `GET /api/statistics` returns 503 saying which script to run.

Most personal solves and the average solves per competition read that second index (`by_person`) in competitor order and group it in one pass, with no temporary table for the competitions. Summing each competition first took 5.3 s for the world average against 1.8 s this way, and 6.2 s against 2.5 s for most personal solves; with one event selected, 5.3 s against 1.4 s and 6.1 s against 2.4 s (5.9 million synthetic entries, local MariaDB 13, 128 MB buffer pool, repeated reads). Both depend on `solves` and `attempts` being in the index: without them each entry is a separate lookup, and the world average took 41 s. They add 22 MB to the index. `compute_statistics_entries.sh`, which every deploy runs, widens the index of a table built before it had them.

Shared competitions read `statistics_rosters`, one row per competition holding everybody with a result there as one string: WCA ID, country represented, gender and a mask of the events entered. The format is described in `statistics_rosters.sql`. The same script and import step as `statistics_entries` build it, and only this statistic answers 503 without it. The gender is copied from `persons`, so the table has to be rebuilt with each import, like the others.

A year filter picks competitions in SQL. The other filters are resolved to country and event numbers by a small statement first, then applied by a worker thread, which counts each person’s pairs with the people earlier in the rosters. One pass counts pairs per score for ranks and pagination. A second fills only the requested chunk and skips everybody with fewer competitions than its lowest score, then the API looks up names and current regions for those rows. This keeps memory proportional to attendance plus the number of people, even when a large competition generates millions of pairs. Work still grows quadratically with each competition’s attendance, so only one such computation runs per process at a time. The usual page, chunk and stored default caches apply. Two more distinct computations can wait before loading rosters. Further ones receive 503 until a slot opens. Requests sharing an existing chunk consume no extra worker slot.

The rosters replaced grouping `statistics_entries` for every combination of filters, which read about 360 MB from disk even for one country. The rosters take 35 MB. With 4.7 million entries and the default 128 MB buffer pool, on a local NVMe disk:

| Filters | Before | With rosters |
| --- | ---: | ---: |
| World | 4.99 s | 1.09 s |
| Europe | 2.72 s | 0.32 s |
| Poland | 1.52 s | 0.14 s |
| 2025 | 2.23 s | 0.18 s |
| 3×3 | 3.67 s | 0.89 s |
| Women | 2.38 s | 0.15 s |

Each is a single run in this order after a server restart, so only World read the rosters from disk. What is left is almost entirely counting pairs. Building the table took 14 s.

Uncrowned kings, podium missers and record missers read `statistics_event_bests`, one row per competitor, event and nationality at the time, holding the best single and average there and whether the competitor ever set a regional single or average record. Each statistic ranks the competitors of one event by their best and excludes those with the disqualifying result: a flagged record, or a final won or podium made in `statistics_places` below. Both sides are one range of an index that starts with the event, instead of two passes over every result of the event. The same script and import step as `statistics_entries` build it (`compute_statistics_entries.sh`, which `--if-missing` treats table by table), and the statistics answer 503 naming that script until all three tables exist.

Medal collection, most podium places, best podiums, uncrowned kings and podium missers read `statistics_places`, the results placed first to fourth with the columns those statistics read from `results`: a seventh of the rows, so the same conditions and joins run over a seventh of the data. No other result can count towards any of them. Linked rounds have one row per competitor there, their better result with the place over all the rounds (`global_pos`), marked with the last round's type so that a linked final counts as a final. Every other result keeps its place in its round. The Person and Compare speedcubers pages read their medals and podiums from it as well. Indexes on event and on competition keep an event or year filter a range, as on `results`, and one on the competitor serves the pages. The same script and import step build it.

Records set by competitors and at competitions use `statistics_records`. It keeps each result carrying either marker, including both markers when both were set, plus the IDs needed for filters and grouping. The event and competition indexes support event and date filters. An empty set of records is valid. Only the two record lists require this table and return 503 naming the rebuild script if it is missing.

The import builds this subset and the [profile's competition totals](person.md#performance) in staging before the database swap. Deploys backfill each missing table through `compute_statistics_entries.sh --if-missing`. Manual rebuilds rename each finished table into place atomically.

With 200,000 synthetic results including 2,956 marked rows, building the subset took 0.44 s and used 304 KiB of InnoDB data and indexes. For one event, grouping the record flags by person went from 206 ms to 1.4 ms and by competition from 194 ms to 1.5 ms (local MariaDB, median of five reads). These timings exclude ranking, names and the response cache.

Sum of ranks counts a competitor missing an event one past the event's last regional rank. Those penalties are read by a statement of their own first, one grouped pass over the rank table, and reach the sums as parameters. Computed inside the same statement, MariaDB read the rank set once for them and once more for the sums, and joined every rank back to them, which was most of the statistic's time.

Top 100 results and top 100 appearances first read a cutoff, the hundredth best round, in a statement of its own, and pass it to the ranking as a parameter. No attempt slower than it can place, so the ranking needs only the few hundred rounds at or under it, one range of the event's index on `results`. Written as a subquery, the cutoff has no value yet while MariaDB plans the ranking, and it read every result in the export instead. A year, region or gender filter still makes the cutoff itself read more of the event.

Every statistic runs with `optimizer_switch='split_materialized=off'`. With split materialization on, MariaDB may compute a grouped derived table once per joined row, restricted to that row's key (`LATERAL DERIVED` in `EXPLAIN`), instead of once for the whole export. MariaDB 10.5, which production runs, chooses this plan for “most competitions”: it runs an aggregation per competitor and does not finish within five minutes, while the grouping on its own takes about eight seconds. Newer versions do not choose it for these queries, but no statistic benefits from it.

Queries join `persons`, `countries` and `competitions` only where a filter or an output value reads them, and attach names after grouping rather than carrying them through it, so an unfiltered statistic aggregates rows from one table alone. Server memory is the remaining limit: the export is around 15 GB against MariaDB’s default 128 MB `innodb_buffer_pool_size`, so every statistic reads from disk. Raising the buffer pool to a few GB is the largest single improvement available and needs no change here.

## Testing the filters

Run `npm test` in `frontend/` for the category and event search tests. With Playwright and its Chromium installed, run `npm run build` and then `node --experimental-strip-types --test test/statistics.browser.mjs` there. The browser test serves the build on loopback with fixture responses and changes width while the event picker is open.
