# What Place Would I Be

The **What Place Would I Be** navigation tab (`/what-place`) answers "what place would I be if I got this result?": pick an event, single or average, and type a result, and it shows the place that result would take in the current official rankings. With a WCA ID, prefilled with the logged-in competitor's, it shows the world, continental and national place next to the competitor's current ranks. Without one it shows the world place only. The same form is the **What if** tab of a [Person](person.md) profile, for that competitor.

Times are typed as on WCA Live: digits only, read from the right, so `950` is 9.50. Fewest Moves takes moves, and Multi-Blind the whole result, `10/12 54:32`. The query is kept in the URL (`wca_id`, `event`, `type`, `result`), so an answer can be shared.

## Rules

- An equal result shares the place, as in the official rankings.
- The place is that of the best-ranked competitor the result is at least as good as. A result worse than everybody's comes after them all.
- A result that does not beat the competitor's personal best would not change their ranks, and the page says so. The places shown are then those of the result itself.
- Regions follow the competitor's current nationality.
- National and continental places are read from the official ranks rather than counted, so typing a personal best gives exactly its official ranks. They can be slightly too low where somebody who has since changed country set a result just behind the typed one: their result still counts in the official ranks, but the export does not say for which region.

## API

A full [database queue](statistics.md#api) returns 503 and asks the caller to try again later.

`GET /api/what-place?event_id=333&type=single|average&result=950&wca_id=…` (authenticated; `wca_id` is optional) returns `places` (`world`, `continent`, `country`), `person`, and `current`, the competitor's personal best with its ranks. `result` is a WCA attempt result: centiseconds, moves (times 100 for an average) or an encoded multi-blind result. Without a competitor the regional places, `person` and `current` are null; a regional rank the competitor does not hold is null too. Malformed input returns 400, and an unknown WCA ID or an event nobody is ranked in 404.

## Performance

There is no index on the result, but results and world ranks grow together, so the world place is found by halving over `rank_indexes.sql`'s index: under twenty single-row reads. A regional place first reads the 5,000 competitors from that place on, which settles it when at least 25 of them are from the region. Otherwise the region is small or the result is near the bottom, and everybody ranked in the region is read, starting from `persons` by country. The first way costs tens of milliseconds, the second up to several seconds for a large region with a cold cache, which only a result near the very bottom of a big event asks for.

Country and continent share the same 5,000-row window and joins. The threshold of 25 is checked independently for each, ignoring missing regional ranks. Only a region below the threshold needs the second query.
