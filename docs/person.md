# Person

The **Person** navigation tab (`/person`) takes a WCA ID and shows what one competitor’s results say about them: their personal bests with world, continental and national ranks; every result they have, by event or by competition; every competition they have results from; every competition they have delegated or organized; the competitors they have shared the most competitions with; their most visited venues and cities; every country they have competed in; and their competitions per year. Alongside those it counts competitions, countries, events, successful and attempted solves, finals medals, records by scope, and their longest streak of competitions with a personal record.

A competition held in several places at once is listed under a multi-country region (`XA`, `XE`, …) such as Multiple Countries (Europe). It still counts as a competition, but not as a country: the country count and the countries list leave it out, as the upcoming competitions filter for countries not competed in does.

## How results are counted

Medals count official finals whose single was successful, so a final nobody solved is not a podium; a round won before the final is not a medal either. A final held as linked rounds is one final, decided by the place over all of them, so skipping its last round does not lose a medal won in the first. Records count the world, continental and national markers on both the single and the average of a result. Venue names are the labels of the links the export stores, so the same hall groups together whatever the link says. Competitions are those with results — an upcoming registration is not one. The competition table shows events and rounds as competed in / total at the competition, counting recorded results (including DNF/DNS). Each distinct event and round-type pair counts as one round, regardless of how many people entered it. Attendance shared with another competitor counts competitions, not results. Each competition also counts the personal records it set: an event's single or average counts when its best there beats every earlier competition, a competitor's first valid result included, and at most once per competition however many rounds improved it. The longest PR streak is the most consecutive competitions that each set at least one.

Attempts are those that were started: a DNF counts, a DNS does not, as on the Statistics page.

## Layout

The counts sit above six tabs, the open one kept in the URL as `tab=…` and left out for the first:

- **Overview**: personal bests, then the competitors met most, competitions per year, the most visited venues and cities, and the countries competed in.
- **Results** (`tab=results`): every result, grouped by event (the default) or by competition (`by=competition`), optionally narrowed to one event (`event=333`). Each row shows the round, place, single, average and every attempt. A single or average is bold when it was a personal record when set: it beat every earlier one, an earlier round of the same competition included, and a competitor's first valid result counts. Official record markers appear beside the result. The list is loaded the first time the tab opens, not with the profile.
- **Competitions**, **Delegated** and **Organized** (`tab=competitions`, `tab=delegated`, `tab=organized`): the three competition lists, each with its count.
- **What if** (`tab=what-if`): the place a result would give the competitor, the same form as [What Place Would I Be](what-place.md).

## Competition lists

Every row in the Competitions, Delegated and Organized tabs carries its number in that list, counted oldest first and by ID within a day, the order the Achievements page counts milestones in. Delegated and organized competitions come from the assignments of the WCA account linked to the WCA ID, not from results, so someone who never competed there still has them listed. Cancelled competitions and those that have not started yet do not count, as on [Compare speedcubers](compare.md).

## API

A full [database queue](statistics.md#api) returns 503 and asks the caller to try again later.

The API exposes an authenticated `GET /api/person?wca_id=…`, which answers everything but the Results tab in one response: an unknown ID returns 404, a malformed one 400. Each of `competitions` carries its `number`, and `delegated` and `organized` list `id`, `name`, `start_date`, `city_name`, `country_id`, `country_name` and `number`, newest first.

`GET /api/person/results?wca_id=…` answers the Results tab as `{ results }`, with the same 400 and 404. Results run newest competition first, then in the official event order, the final before the rounds leading to it. Each result carries its competition (`competition_id`, `competition_name`, `start_date`, `country_name`), its event (`event_id`, `event_name`, `event_rank`), `round_type_id`, `round_order` (qualification 0 to final 5), `pos`, `best`, `average`, `attempts`, `single_record`, `average_record`, `single_pr` and `average_pr`.

If the profile or results lookup fails, the API returns 500 with a message naming the failed operation. Database details stay in the server logs.

## Performance

The profile reads `statistics_entries` for attendance and solves, `statistics_places` for medals and `statistics_competitions` for the total events, rounds and competitors at each competition. Until all three exist it returns 503 naming `compute_statistics_entries.sh`. A round is a distinct event and round type, including for linked rounds. Only the competitor's own rounds are counted on request. The shared-competition count reads entries competition-first, in primary key order.

In a local MariaDB benchmark with 200 synthetic competitions of 100 people and ten results each, building the totals took 0.70 s and 16 KiB of InnoDB data. For someone at all 200 competitions, the median time over five reads of competition and personal round counts fell from 895 ms to 2.5 ms. This measures the aggregation alone.

The results endpoint skips these table checks. It reads the competitor's results and their attempts by person, then fetches the names of their competitions by ID and attaches them in Node. Joining competitions, countries and events onto every result took around a second for a competitor with thousands of results, even with the cache warm; reading them apart takes tens of milliseconds. A competitor nobody has opened since the server started still pays for reading their results from disk, but the profile reads the same rows first, so the Results tab usually finds them cached.
