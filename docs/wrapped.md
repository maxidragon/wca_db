# Wrapped

One competitor's year as one JSON document, for a separate app that shows it. The only page here is the one that says [how much it is used](#usage).

`GET /api/wrapped/:personId/:year` needs no login: everything in it comes from the public results export. Both routes here answer any site, so they are an Express app of their own, mounted before the global CORS in `index.ts`.

| Status | When |
|---|---|
| 200 | `{ "exported_at": …, "wrapped": … }`. The document's format is [`backend/src/wrapped/format.ts`](../backend/src/wrapped/format.ts), with a comment on every field that needs one. |
| 400 | Not a WCA ID, or not one of the years on offer. |
| 404 | No results and nothing delegated or organized that year. `person` names the competitor and their last competition, or is null when nobody has that WCA ID. |
| 429 | More than 60 requests in a minute from one address, or from one /64 network with IPv6. Counted in memory. |
| 503 | The table is missing or empty, the database cannot be read, or all eight waiting slots for the four dedicated connections are taken. Retry later. |

## The login

`POST /api/wrapped/login` takes `{ "code", "redirectUri" }` from the WCA login and answers `{ "token", "userInfo" }`. It sets no cookie and only tells the app who is reading, so that it can open their year. Every route that needs a login refuses the Wrapped token because the app is served from another site. The app uses the same WCA OAuth application, so its address has to be one of the redirect addresses of that application. The main site's `/auth/wca/login` only accepts the site's own origin with the exact path `/auth/login` and returns the user profile with an HttpOnly session cookie.

## Usage

`/wrapped-usage` shows how many different competitors had their year opened: today, this hour, in total, by hour, by day and by the year opened. It reads `GET /api/wrapped-usage?time_zone=Europe/Warsaw` again every 15 seconds while the page is visible. Days begin at midnight in the time zone asked for, UTC without one.

The protected usage report and its errors carry `Cache-Control: private, no-store`. Public year responses keep their ten-minute browser cache.

| Setting | |
|---|---|
| `WRAPPED_USAGE_DB` | The SQLite file with the counts, created when it is missing. The deploy puts it beside the releases. Unset or unusable, years still open, nothing is counted and the endpoint answers 503. |
| `WRAPPED_USAGE_WCA_ID` | The one account that may see the counts. Everybody else gets a 403, the service token too, and so does everybody while it is unset. The page is not in the navbar, because the frontend does not know whose it is. |

- **An open** is a `GET` of a year answered with 200 or 304. A browser keeps a year for ten minutes, so opening it again within them is not seen.
- **Only the hour, the WCA ID and the year** are stored, with the number of opens. No address or anything else about the visitor is. The number of competitors is therefore not the number of visitors: somebody looking at five friends counts as five. Anybody can also open years with a script, up to the limit per address.
- **A file of its own**, because an import replaces every table of the main database, and the Query Tool lets everybody who is logged in read that one.
- **The counter stands before the wrapped app** (`backend/src/wrapped_usage.ts`), not under `wrapped/`, where any change makes the next deploy compute every year again.
- **The backup** runs outside this repository. The deploy only writes its settings to `backup.env` beside `.env`, from the `R2_*`, `BACKUP_AGE_RECIPIENT` and `BACKUP_HEALTHCHECK_URL` secrets, and skips it with a warning while `R2_BUCKET` is unset. Copy the file with `VACUUM INTO`, never with `cp`: the latest opens are in the `-wal` file beside it.
- It needs Node 22.13 or newer, for `node:sqlite`.

### Report performance

Each report runs in a short-lived worker with a read-only SQLite connection. One transaction gives all counters the same snapshot while the main thread continues recording opens. Overlapping polls for one time zone share the running report. Different zones run in sequence. A later poll reads fresh counts.

With 101,000 synthetic rows, five local reports took a median 1.10 s each in a worker versus 0.98 s inline. A 10 ms timer on the main thread kept firing during the reads (longest observed gap 97 ms). A covering index on year, person and opens reduced the inline read to 0.67 s, but increased the file from 523 to 1,021 pages and median insert/update times from 16/16 to 22/30 microseconds over 1,000 writes each. The counter keeps its original indexes so that reporting does not add work to every open.

### Opens from before the counter

`import_wrapped_usage.js` adds them from the web server's access logs in the "combined" format, read on standard input. Run it as the user the backend runs as, or the backend may not be able to write to the file afterwards, and only once the backend has started with `WRAPPED_USAGE_DB` set. It takes only opens from before that start, so nothing is counted twice, and it can be repeated.

```sh
sudo sh -c 'zcat -f /var/log/nginx/access.log*' |
  sudo -u <service user> sh -c 'set -a; . <app dir>/.env; node <app dir>/current/backend/dist/import_wrapped_usage.js'
```

## Changing the format

The app validates what it gets. Adding a field is safe; renaming or removing one breaks the app until it is updated too.

## The table

`wrapped` has one row per person and year: `person_id`, `year` and the document in `data`. `compute_wrapped.sh` builds it, as part of every import, and on a deploy that finds it missing or built by other code. The table's comment holds the version of the code that built it: a hash of the compiled `wrapped/`, `compute_wrapped.js` and `relations.js` (`wrapped/code_version.ts`). It is built as `wrapped_new` and swapped in once complete.

The years are listed in `WRAPPED_YEARS` in `wrapped/years.ts`: 2026, 2025 and 2024. A new one is never added on its own: put it there, and once it has been computed, in the list of the app. Every year has 61,000 to 64,000 people, about 400 MB of documents and one and a half to three minutes of work. All three take 1.8 GB on disk, as much again while a new table is being built, and about half a gigabyte of memory, because they are computed one after another.

The export is read once into typed arrays and everybody's document is worked out from those, because pairs of people who met run into tens of millions.

## Rules

- **Years** go by the competition's start date.
- **A solve** is an attempt that was started, so a DNF is one and a DNS is not. The time spent solving leaves out DNFs, Fewest Moves and Multi-Blind attempts of unknown time: the export has no time for them.
- **Records:** equalling a personal record is a record too, as on the WCA site, and so is a first result.
- **The best solve** is the fastest one in the timed event with the most solves. Its scramble is given for every scramble group, since the export does not say which one a competitor was in. The times of everybody else on it are given only when there was a single group.
- **Meeting** somebody means having results at the same competition. Competitions held in several places at once, told apart as in [relations](relations.md), do not count: they have no place on the map either.
- **People met most often** need three competitions in common; the hardest opponents need eight rounds in common and more than half of them lost, and go by the share lost. Up to five of each are listed. Head-to-head rounds do not count towards who finished ahead.
- **A new place** is a city the person had not competed in before (`wrapped/places.ts`). Two competitions were in the same place when they are up to 1 km apart, up to 50 km apart with the same city name, or up to 10 km apart with names that are spellings of one another: the export writes one city in several ways.
- **A miss** is a round decided by averages that the competitor did not advance from, or fourth place in a final. After a tie for second the podium ends at 2. Linked rounds are left out, because their advancement is shared.
- **Places in a final** decide podiums and fourth places. In a linked final it is the place over both rounds (`global_pos`), so somebody who skipped the second round can still be on the podium. `pos` is the place within one round only, and decides every other final: in a head-to-head one `global_pos` follows the times, not the matches.
- **An earlier year** is worked out as it stood when it ended: later results count for nothing in it.
- **Ranks** compare bests at the end of the previous year with those at the end of the year, or now while it goes on, in the world and in the country the person competes for now.
- **Own records** are the person's national, continental and world records, as the export marks them. A world record of theirs is not among the ones they witnessed.
- **The most solves** at a competition are only given with at most two others who did as many, because at a small one half of the people do every round. The place by solves in a country goes up to the tenth, in the upper half of at least five people.
- **Podiums at nationals** are among citizens of the country only, as on the WCA site, so somebody can be third there and fifth in the final. Which country somebody was a citizen of goes by the result, not by today. Linked finals go by the place over both rounds. Championships of a continent or of several countries do not count.
- **Fastest of the week** in a country needs at least five people from it with a result in that event that week. Weeks run from Monday to Sunday; one that crosses into another year is left out.
- **The shared podium** is the best one with the person met most often: the lowest sum of both places, and the latest of those.
- **Delegates and organizers** get a page for a year in which they only delegated or organized. Only competitions with results count.
