# Qualifications

The **Qualifications** navigation tab (`/qualifications`) takes a competition with qualification requirements and lists everyone who meets them: one list per event, and one list of unique competitors who meet at least one requirement, ordered by how many they meet. The search only offers competitions that have requirements. A region filter limits every list and count to competitors currently from a continent or country; a competitor the persons table does not have yet is only listed for the world. A competed filter keeps only those with a result at a competition that ended on or after a date: this year, the last 12 or 24 months, or a date of your choice. The presets stay relative to today, so a view saved with "this year" means the current year whenever it is opened. Both filters are shown before any list has loaded, so they can be set while choosing a competition or writing a custom set, and they carry over to the next competition or set shown.

## How requirements are checked

Requirements come from the developer dump's `competition_events.qualification`, and are checked the way the WCA checks them at registration: only results from competitions that ended on or before the requirement's deadline count. "Any result" asks for a successful single or average, and a time, move or points limit asks for a result strictly better than it, so a result equal to the limit does not qualify. Each event lists the competitor's best result by the deadline and the competition where they first achieved it. A top N requirement is shown but not listed, and does not count towards the unique list: it admits the N best registered competitors by single or average, so who meets it depends on who registers. A malformed requirement is left out.

## Custom requirements

The **Custom** mode answers the same question for requirements you set yourself: pick events, and for each a single or an average under a limit, or any successful result, with one optional deadline for all of them. Events decided by averages start on the average, and blindfolded events on the single. Times are typed the way WCA Live takes them, digits only and read from the right, so `750` is 7.50 and `12345` is 1:23.45; Fewest Moves takes moves and Multi-Blind the fewest points that qualify. The lists, the unique list and the region filter work as for a competition, and the requirements are kept in the URL, so a set can be shared. Top N cannot be set, since who meets it depends on who registers.

A competition's requirements can be edited the same way: **Edit requirements** opens the form filled with them, and showing the edited set switches to Custom. A top N requirement is left out. The form takes one deadline; when the competition's events have different ones, it starts with the latest. A Multi-Blind limit that also has a time, as the WCA's do, starts at the next whole point.

## Your own row and saved views

A logged-in competitor with a WCA ID sees their own row pinned above every list, highlighted, with the place they hold in the list as filtered, whichever page is open; on a list they are not in, the row says so, so the table keeps its height between lists. The WCA ID comes from the login, or for a session from before it was stored there, from the dump's users table.

Either mode, with its filters, can be saved as a view, the way the Query Tool saves queries: views are kept in the browser, shown as chips to open, rename or remove, and named after what they show until renamed.

Each WCA account has its own list in this browser. If you have older views saved before the lists were separated, **Import older views from this browser** adds them to the current account after confirmation. Only import them if they are yours. Anyone with access to browser storage can still read the data.

## API

A full [database queue](statistics.md#api) returns 503 and asks the caller to try again later.

The API exposes an authenticated `GET /api/qualifications?competition_id=…&list=unique|<event id>&region=…&page=…`, returning 100 competitors a page with every requirement and its count. `region` takes the same ids as the statistics, `World` by default, a continent or a country, and `competed_since=YYYY-MM-DD` keeps competitors with a result at a competition that ended on or after that date. An unknown competition returns 404; a malformed page, an unknown region, or a list that is not a checked event at the competition, returns 400. `GET /api/qualifications/custom?requirements=…&deadline=YYYY-MM-DD&list=…&region=…&page=…` does the same for a custom set: `requirements` is comma-separated `event:single|average:limit`, where the limit is the attempt result a qualifying result must be strictly better than, or `any`; at most one per event and twenty in all. Without `deadline` every result counts. Both return the logged-in competitor's WCA ID and name as `viewer_wca_id` and `viewer_name`, and as `viewer` their row and place in the filtered list, or null when they are not in it. A malformed set, an unknown event, or a malformed deadline returns 400. `GET /api/competitions/search` takes `with_qualifications=1` to limit the search to competitions with requirements.

If [competition search](achievements.md#api) fails, the API returns 500 with a short message. Database details stay in the server logs.

## Performance

A lenient requirement in a popular event is met by over a hundred thousand competitors, so a competition or custom set is computed once per export, a few events at a time, and its pages are served from memory for the five most recently viewed; a region filters the cached lists, which costs milliseconds. Who competed since a date is one indexed read of the competitions since then and their results, about a second for a year, kept per export for the four most recent dates. A national championship with a dozen requirements takes a few seconds the first time and milliseconds after that. The lists read `qualification_indexes.sql`, which orders results by event and single or average and covers the competition and person, so no table row is read. The import builds those indexes and every deploy runs the file; until they exist the endpoint returns 503 naming the file.

For up to 1,000 distinct qualifiers across the checked events, the name and nationality query reads just their IDs. Larger sets keep a single scan of current competitors to avoid a large IN list. Both paths preserve competitors absent from the persons table in world lists.
