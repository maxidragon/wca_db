# Competitions Together

[Compare speedcubers](compare.md) now includes all four lists. Old `/competitions-together` links redirect to `/compare`, converting `wca_id1` and `wca_id2` to `ids` and preserving the selected tab. Without a tab they open Competitions. The original two-person API remains available.

A podium together is a final round of one event where both placed in the top three with a successful single, the same rule the Person page uses for medals. Linked rounds that make up a final are one podium, by the place over all of them. A top-three place without a successful result is not a podium.

Delegated and organized together come from the competition's assignments, not its results, so two people can share these lists without ever competing together. Both must hold the same role: one delegating and the other organizing is not a match. Cancelled competitions and those that have not started yet do not count.

Unlike Relations, every competition counts here, including those held in several places at once.

## API

A full [database queue](statistics.md#api) returns 503 and asks the caller to try again later.

`GET /api/competitions-together?wca_id1=…&wca_id2=…` (authenticated) returns `person1` and `person2` with their names, `competitions` (`id`, `name`, `start_date`), and `podiums` (`competition_id`, `competition_name`, `start_date`, `event_id`, `event_name`, and each one's place as `pos1` and `pos2`), and `delegated` and `organized` (`id`, `name`, `start_date`). A missing or malformed WCA ID returns 400, an unknown one 404. Podiums come from `statistics_places`, so until that table exists the endpoint returns 503 naming the script to run.

If the lookup fails after the table check, the API returns 500 with a short message. Database details stay in the server logs.

Dates leave the database already formatted as `YYYY-MM-DD`. The driver would otherwise turn a `DATE` into local midnight, which serialises as the previous day east of UTC.

The shared competition list groups both competitors' results by competition before looking up names and dates. This avoids pairing every round with every other round. With two competitors each entering ten rounds at 200 competitions, a synthetic query took 2.3 ms instead of 8 ms.
