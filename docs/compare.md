# Compare speedcubers

The **Compare speedcubers** navigation item (`/compare`) takes two to six WCA IDs and puts the competitors side by side: who placed higher in the rounds they met in, their medals, rounds won, championship titles, records and personal bests. A timeframe limits every tab. An event limits results only.

The competitors, the timeframe and the event are stored in the URL (`ids`, `from`, `to`, `event`), so a comparison can be shared. The best value of each row is highlighted, unless everybody has the same.

## Timeframe and event

A competition belongs to a timeframe by the day it started; both ends are included, and either can be left open. The page offers all time, this year, last year and the last 12 months, or any two dates.

Without a timeframe, personal bests are the official ones with their current national, continental and world ranks. Within one they are the best results set in it, and carry no ranks, because the ranks known are today's. A personal record in a timeframe still has to beat everything before it, results from before the timeframe included.

With an event selected every count covers that event alone, and the delegated and organized counts, which belong to no event, are not shown.

## How results are counted

- **Head to head** compares places in every round both started, DNFs included. Equal places are ties, and a round somebody did not start is not counted. For two competitors the page adds the score by event; for more it shows every pair, each score linking to the comparison of those two alone.
- **Medals, records, solves, countries, personal records and the longest PR streak** follow the rules of the [Person](person.md) page. Attempts that were not started do not count as attempts.
- **Rounds won** are first places with a successful result in any round, finals included. The share is of all the rounds started.
- **Linked rounds** count as one round in totals and head to head, with the place over all of them.
- **Championship titles** are wins at the World Championship, a continental or a national championship, or one for a group of countries such as Greater China. As on the WCA site, places are counted among those the championship is for, by the country the result was set for, so the best citizen in the final is the national champion behind a guest. Championship podiums are the first three places counted the same way. A competition that is several championships at once can give several titles for one win.

## Shared competitions, podiums and roles

**Overview** is the default tab and shows all the comparison statistics. **Competitions** (`tab=competitions`) lists only competitions where every selected competitor has a result within the current timeframe and event filters, newest first. They can have competed in different rounds. Switching tabs preserves the filters and expanded competitions.

Expand a competition to compare places, best singles and averages side by side in event and round order. A dash means no result. DNS has no place and DNF keeps its place. The best place is highlighted when the selected competitors have at least two different places. Each part of a linked round shows its own results alongside the overall place.

**Podiums** (`tab=podiums`) lists finals where everyone selected earned a medal, with each place in the same order as the WCA IDs. Linked finals count once by overall place. Each link opens the competition’s podiums.

**Delegated** and **Organized** (`tab=delegated`, `tab=organized`) list competitions where everyone held the same role, even without results. The event selector is disabled here and keeps its value for the other tabs. Only competitions that have started and were not cancelled count.

All four lists show counts, including zero, and run newest first. Old [Competitions Together](competitions-together.md) links open the corresponding tab.

## API

A full [database queue](statistics.md#api) returns 503 and asks the caller to try again later.

`GET /api/compare?ids=…` (authenticated) takes `ids` (two to six different WCA IDs, comma-separated), and optionally `from` and `to` (`YYYY-MM-DD`) and `event` (an event ID). Malformed input returns 400, and unknown WCA IDs a 404 naming them.

It returns the filters, `events` (every event any of them ever competed in, whatever the filters), `persons` in the order asked for and `head_to_head` with one entry per pair. Each person has `totals`, `bests` (`event_id`, `single` and `average`, each a `result` with `world_rank`, `continent_rank` and `country_rank`, null within a timeframe) and `titles` (competition, event, `scope` of `world`, `continental`, `national` or `other`, and the `championship` it was). Each pair has `wca_id1`, `wca_id2`, the `competitions` both have results from, `rounds`, `wins1` and `wins2`, and the same three by event.

The response also includes the shared `competitions` with `id`, `name` and `start_date`. Each entry in `podiums` gives the competition ID and name, start date, event ID and name, and `places` in request order. The `delegated` and `organized` lists use the Person page’s competition fields, numbered from the oldest shared assignment in the timeframe.

`GET /api/compare/rounds` (authenticated) takes the same parameters plus `competition_id`. It returns `rounds` for that competition with `round_id`, `event_id`, `round_type_id`, `linked` and `results` (WCA ID, place, best and average). An unknown competition or competitor returns 404. Filters that exclude all results return an empty list.

## Performance

Solves come from `statistics_entries` and medals and rounds won from `statistics_places`, so the endpoint returns 503 naming the script to run until both exist. Every query is keyed by competitor or by ID, and the timeframe and event are applied in Node, where personal records need the whole career anyway. Championships are looked up first, so only the finals of the few championships they competed at are ranked.

The competition list reuses the sets already built for head to head. Shared podiums and roles reuse the medal and assignment rows already fetched for totals. Switching tabs makes no request. The browser requests round details only on expansion, scoped to one competition and the selected competitors. Collapsing cancels a pending request and keeps completed results while the row remains in the list. Changing competitors, event or timeframe resets the rows.
