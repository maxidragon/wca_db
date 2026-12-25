# Compare

The **Compare** navigation tab (`/compare`) takes two to six WCA IDs and puts the competitors side by side: who placed higher in the rounds they met in, their medals, rounds won, championship titles, records and personal bests. Everything can be limited to a timeframe and to one event.

The competitors, the timeframe and the event are stored in the URL (`ids`, `from`, `to`, `event`), so a comparison can be shared. The best value of each row is highlighted, unless everybody has the same.

## Timeframe and event

A competition belongs to a timeframe by the day it started; both ends are included, and either can be left open. The page offers all time, this year, last year and the last 12 months, or any two dates.

Without a timeframe, personal bests are the official ones with their current national, continental and world ranks. Within one they are the best results set in it, and carry no ranks, because the ranks known are today's. A personal record in a timeframe still has to beat everything before it, results from before the timeframe included.

With an event selected every count covers that event alone, and the delegated and organized counts, which belong to no event, are not shown.

## How results are counted

- **Head to head** compares places in every round both started, DNFs included. Equal places are ties, and a round somebody did not start is not counted. For two competitors the page adds the score by event; for more it shows every pair, each score linking to the comparison of those two alone.
- **Medals, records, solves, countries, personal records and the longest PR streak** follow the rules of the [Person](person.md) page. Attempts that were not started do not count as attempts.
- **Rounds won** are first places with a successful result in any round, finals included. The share is of all the rounds started.
- **Linked rounds** are one round everywhere, with the place over all of them.
- **Championship titles** are wins at the World Championship, a continental or a national championship, or one for a group of countries such as Greater China. As on the WCA site, places are counted among those the championship is for, by the country the result was set for, so the best citizen in the final is the national champion behind a guest. Championship podiums are the first three places counted the same way. A competition that is several championships at once can give several titles for one win.

## API

`GET /api/compare?ids=…` (authenticated) takes `ids` (two to six different WCA IDs, comma-separated), and optionally `from` and `to` (`YYYY-MM-DD`) and `event` (an event ID). Malformed input returns 400, and unknown WCA IDs a 404 naming them.

It returns the filters, `events` (every event any of them ever competed in, whatever the filters), `persons` in the order asked for and `head_to_head` with one entry per pair. Each person has `totals`, `bests` (`event_id`, `single` and `average`, each a `result` with `world_rank`, `continent_rank` and `country_rank`, null within a timeframe) and `titles` (competition, event, `scope` of `world`, `continental`, `national` or `other`, and the `championship` it was). Each pair has `wca_id1`, `wca_id2`, the `competitions` both have results from, `rounds`, `wins1` and `wins2`, and the same three by event.

## Performance

Solves come from `statistics_entries` and medals and rounds won from `statistics_places`, so the endpoint returns 503 naming the script to run until both exist. Every query is keyed by competitor or by ID, and the timeframe and event are applied in Node, where personal records need the whole career anyway. Championships are looked up first, so only the finals of the few championships they competed at are ranked.
