import { Pool, RowDataPacket } from "mysql2/promise";
import {
  countPersonalRecords,
  getPersonalBests,
  getStaffedCompetitions,
  longestPersonalRecordStreak,
  type StaffedCompetition,
} from "./person";
import { championshipName, isMultiCountryRegion, isValidDate } from "./upcoming_competitions";

export const MIN_COMPARED = 2;
/** As many columns as the page's table fits on a laptop screen. */
export const MAX_COMPARED = 6;

const WCA_ID_RE = /^\d{4}[A-Z]{4}\d{2}$/;
const EVENT_ID_RE = /^[a-z0-9]{1,10}$/;

export class CompareInputError extends Error {}

export interface CompareInput {
  ids: string[];
  /** Both ends are inclusive and compared with the day a competition started. */
  from: string | null;
  to: string | null;
  event: string | null;
}

/** Ranks are today's, so a best within a timeframe or an event nobody ranks has none. */
export interface ComparedBest {
  result: number;
  world_rank: number | null;
  continent_rank: number | null;
  country_rank: number | null;
}

export type TitleScope = "world" | "continental" | "national" | "other";

export interface ComparedTitle {
  competition_id: string;
  competition_name: string;
  start_date: string;
  event_id: string;
  event_name: string;
  scope: TitleScope;
  /** "World", a continent, a country, or a group of countries such as "Greater China". */
  championship: string;
}

export interface ComparedPerson {
  wca_id: string;
  name: string;
  country_name: string;
  totals: {
    competitions: number;
    countries: number;
    events: number;
    solves: number;
    attempts: number;
    gold: number;
    silver: number;
    bronze: number;
    rounds: number;
    rounds_won: number;
    world_records: number;
    continental_records: number;
    national_records: number;
    personal_records: number;
    longest_personal_record_streak: number;
    championship_podiums: number;
    delegated: number;
    organized: number;
  };
  bests: { event_id: string; single: ComparedBest | null; average: ComparedBest | null }[];
  titles: ComparedTitle[];
}

export interface Meetings {
  rounds: number;
  /** Rounds the first of the pair placed higher in, and the second. The rest were tied. */
  wins1: number;
  wins2: number;
}

export interface HeadToHead extends Meetings {
  wca_id1: string;
  wca_id2: string;
  /** Competitions both have results from, whether or not they met in a round there. */
  competitions: number;
  events: ({ event_id: string } & Meetings)[];
}

export interface Comparison {
  from: string | null;
  to: string | null;
  event: string | null;
  /** Every event any of them ever competed in, whatever the filters, in the official order. */
  events: { id: string; name: string }[];
  persons: ComparedPerson[];
  head_to_head: HeadToHead[];
  competitions: { id: string; name: string; start_date: string }[];
  podiums: {
    competition_id: string;
    competition_name: string;
    start_date: string;
    event_id: string;
    event_name: string;
    /** Overall places in the order of persons. */
    places: number[];
  }[];
  delegated: StaffedCompetition[];
  organized: StaffedCompetition[];
}

function scalar(query: Record<string, unknown>, key: string): string {
  const value = query[key];
  if (value === undefined) return "";
  if (typeof value !== "string") throw new CompareInputError(`Malformed ${key}`);
  return value.trim();
}

export function parseCompareQuery(query: Record<string, unknown>): CompareInput {
  const ids = [
    ...new Set(
      scalar(query, "ids")
        .toUpperCase()
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
  if (ids.some((id) => !WCA_ID_RE.test(id))) {
    throw new CompareInputError("Invalid WCA ID format (expected e.g. 2009ZEMD01)");
  }
  if (ids.length < MIN_COMPARED || ids.length > MAX_COMPARED) {
    throw new CompareInputError(
      `ids must name ${MIN_COMPARED} to ${MAX_COMPARED} different competitors`,
    );
  }

  const from = scalar(query, "from") || null;
  const to = scalar(query, "to") || null;
  for (const [key, value] of [["from", from], ["to", to]] as const) {
    if (value !== null && !isValidDate(value)) {
      throw new CompareInputError(`${key} must be a date (YYYY-MM-DD)`);
    }
  }
  if (from && to && from > to) throw new CompareInputError("from must not be after to");

  const event = scalar(query, "event") || null;
  if (event && !EVENT_ID_RE.test(event)) throw new CompareInputError("Unknown event");
  return { ids, from, to, event };
}

export function parseCompareRoundsQuery(query: Record<string, unknown>) {
  const input = parseCompareQuery(query);
  const competitionId = scalar(query, "competition_id");
  if (!/^[a-zA-Z0-9]{1,32}$/.test(competitionId)) {
    throw new CompareInputError("A valid competition_id is required");
  }
  return { ...input, competitionId };
}

interface ResultRow extends RowDataPacket {
  person_id: string;
  competition_id: string;
  event_id: string;
  round_id: number;
  pos: number;
  global_pos: number;
  best: number;
  average: number;
  single_record: string | null;
  average_record: string | null;
}

interface EntryRow extends RowDataPacket {
  person_id: string;
  competition_id: string;
  event_id: string;
  solves: number;
  attempts: number;
}

interface PlaceRow extends RowDataPacket {
  person_id: string;
  competition_id: string;
  event_id: string;
  pos: number;
  round_type_id: string;
}

interface CompetitionInfo extends RowDataPacket {
  id: string;
  name: string;
  start_date: string;
  country_id: string;
}

interface ChampionshipPlace {
  person_id: string;
  competition_id: string;
  event_id: string;
  place: number;
  scope: TitleScope;
  championship: string;
}

/**
 * The podiums the competitors took at championships among `competitionIds`. As on the WCA
 * site a place counts only those the championship is for, by the country each result was set
 * for: fourth at a national championship behind a guest is third. The World Championship is
 * for everybody. A final linked to other rounds is ranked over all of them.
 */
async function getChampionshipPodiums(
  pool: Pool,
  ids: string[],
  competitionIds: string[],
): Promise<ChampionshipPlace[]> {
  if (competitionIds.length === 0) return [];
  // Read first and apart, so that the ranking below only names the few championships.
  const [championships] = await pool.query<RowDataPacket[]>(
    `SELECT ch.competition_id, ch.championship_type AS type,
            ct.name AS continent_name, cn.name AS country_name
     FROM championships ch
     LEFT JOIN continents ct ON ct.id = ch.championship_type
     LEFT JOIN countries cn ON cn.iso2 = ch.championship_type
     WHERE ch.competition_id IN (?)`,
    [competitionIds],
  );
  if (championships.length === 0) return [];
  const heldIds = [...new Set(championships.map((row) => row.competition_id as string))];

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT * FROM (
       SELECT r.person_id, r.competition_id, r.event_id, ch.championship_type AS type,
              RANK() OVER (
                PARTITION BY r.competition_id, ch.championship_type, r.event_id
                ORDER BY MIN(IF(rd.linked_round_id IS NULL, r.pos, r.global_pos))
              ) AS place
       FROM championships ch
       JOIN results r ON r.competition_id = ch.competition_id
       JOIN countries co ON co.id = r.country_id
       JOIN rounds rd ON rd.id = r.round_id
       WHERE ch.competition_id IN (?)
         AND (ch.championship_type IN ('world', co.continent_id, co.iso2)
              OR EXISTS (
                SELECT 1 FROM eligible_country_iso2s_for_championship eligible
                WHERE eligible.championship_type = ch.championship_type
                  AND eligible.eligible_country_iso2 = co.iso2
              ))
         AND (r.round_type_id IN ('c', 'f')
              OR rd.linked_round_id IN (
                SELECT linked.linked_round_id
                FROM results final JOIN rounds linked ON linked.id = final.round_id
                WHERE final.competition_id IN (?) AND final.round_type_id IN ('c', 'f')
                  AND linked.linked_round_id IS NOT NULL
              ))
       GROUP BY r.competition_id, ch.championship_type, r.event_id, r.person_id
       HAVING MAX(r.best) > 0
     ) places
     WHERE place <= 3 AND person_id IN (?)`,
    [heldIds, heldIds, ids],
  );

  const kinds = new Map<string, { scope: TitleScope; championship: string }>(
    championships.map((row) => [
      row.type,
      {
        scope:
          row.type === "world"
            ? "world"
            : row.continent_name
              ? "continental"
              : row.country_name
                ? "national"
                : "other",
        championship: championshipName(row),
      },
    ]),
  );
  return rows.map((row) => ({
    person_id: row.person_id,
    competition_id: row.competition_id,
    event_id: row.event_id,
    place: Number(row.place),
    ...kinds.get(row.type)!,
  }));
}

/** The best valid single and average of each event, from results rather than the rankings. */
function bestsOf(results: ResultRow[]): ComparedPerson["bests"] {
  const bests = new Map<string, { single: number; average: number }>();
  for (const { event_id, best, average } of results) {
    const event = bests.get(event_id) ?? { single: Infinity, average: Infinity };
    if (best > 0) event.single = Math.min(event.single, best);
    if (average > 0) event.average = Math.min(event.average, average);
    bests.set(event_id, event);
  }
  const unranked = (result: number): ComparedBest | null =>
    result === Infinity
      ? null
      : { result, world_rank: null, continent_rank: null, country_rank: null };
  return [...bests]
    .map(([event_id, { single, average }]) => ({
      event_id,
      single: unranked(single),
      average: unranked(average),
    }))
    .filter(({ single, average }) => single || average);
}

/**
 * The place each competitor took in every round they started. Linked rounds are one round,
 * with the place over all of them, as everywhere else medals and places are counted.
 */
function placesByRound(
  results: ResultRow[],
  linkedRounds: Map<number, number>,
): Map<string, { event_id: string; place: number }> {
  const places = new Map<string, { event_id: string; place: number }>();
  for (const { event_id, round_id, pos, global_pos, best } of results) {
    // Never started: there was nobody to beat.
    if (best === -2) continue;
    const linked = linkedRounds.get(round_id);
    if (linked === undefined) places.set(`round ${round_id}`, { event_id, place: pos });
    else places.set(`linked ${linked}`, { event_id, place: global_pos });
  }
  return places;
}

type Places = ReturnType<typeof placesByRound>;

function meet(
  first: { id: string; places: Places; competitions: Set<string> },
  second: { id: string; places: Places; competitions: Set<string> },
  eventRank: Map<string, number>,
): HeadToHead {
  const total: Meetings = { rounds: 0, wins1: 0, wins2: 0 };
  const events = new Map<string, Meetings>();
  for (const [round, { event_id, place }] of first.places) {
    const other = second.places.get(round);
    if (!other) continue;
    const event = events.get(event_id) ?? { rounds: 0, wins1: 0, wins2: 0 };
    events.set(event_id, event);
    for (const count of [total, event]) {
      count.rounds++;
      if (place < other.place) count.wins1++;
      if (place > other.place) count.wins2++;
    }
  }
  return {
    wca_id1: first.id,
    wca_id2: second.id,
    competitions: [...first.competitions].filter((id) => second.competitions.has(id)).length,
    ...total,
    events: [...events]
      .map(([event_id, meetings]) => ({ event_id, ...meetings }))
      .sort((a, b) => eventRank.get(a.event_id)! - eventRank.get(b.event_id)!),
  };
}

async function lookupCompetitors(pool: Pool, ids: string[]) {
  const [persons] = await pool.query<RowDataPacket[]>(
    `SELECT p.wca_id, p.name, co.name AS country_name
     FROM persons p JOIN countries co ON co.id = p.country_id
     WHERE p.wca_id IN (?) AND p.sub_id = 1`,
    [ids],
  );
  const missing = ids.filter((id) => !persons.some((person) => person.wca_id === id));
  return { persons, missing };
}

interface ComparedRound {
  round_id: number;
  event_id: string;
  round_type_id: string;
  linked: boolean;
  results: { wca_id: string; place: number | null; best: number; average: number }[];
}

/** Only the expanded competition. Keep each linked result visible with its overall place. */
export async function getComparisonRounds(
  pool: Pool,
  { ids, competitionId, event, from, to }: ReturnType<typeof parseCompareRoundsQuery>,
) {
  const { missing } = await lookupCompetitors(pool, ids);
  if (missing.length) return { missing };
  const [[competition]] = await pool.query<RowDataPacket[]>(
    "SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date FROM competitions WHERE id = ?",
    [competitionId],
  );
  if (!competition) return null;
  if ((from && competition.start_date < from) || (to && competition.start_date > to)) {
    return { rounds: [] };
  }

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT r.round_id, r.event_id, r.round_type_id, r.person_id, r.best, r.average,
            rd.linked_round_id IS NOT NULL AS linked,
            IF(rd.linked_round_id IS NULL, r.pos, r.global_pos) AS place
     FROM results r
     JOIN rounds rd ON rd.id = r.round_id
     JOIN events e ON e.id = r.event_id
     WHERE r.competition_id = ? AND r.person_id IN (?)${event ? " AND r.event_id = ?" : ""}
     ORDER BY e.\`rank\`, r.event_id, rd.number, r.round_id`,
    event ? [competitionId, ids, event] : [competitionId, ids],
  );
  const rounds = new Map<number, ComparedRound>();
  for (const row of rows) {
    let round = rounds.get(row.round_id);
    if (!round) {
      round = {
        round_id: row.round_id,
        event_id: row.event_id,
        round_type_id: row.round_type_id,
        linked: Boolean(row.linked),
        results: [],
      };
      rounds.set(row.round_id, round);
    }
    round.results.push({
      wca_id: row.person_id,
      place: row.best === -2 ? null : row.place,
      best: row.best,
      average: row.average,
    });
  }
  return { rounds: [...rounds.values()] };
}

/**
 * The competitors side by side, in the order asked for, over the competitions that started
 * within the timeframe. Names the WCA IDs nobody holds instead, if there are any.
 *
 * Every query is keyed by competitor or by ID. The timeframe and the event are applied here
 * rather than in SQL: personal records need the results before the timeframe anyway.
 */
export async function getComparison(
  pool: Pool,
  { ids, from, to, event }: CompareInput,
): Promise<Comparison | { missing: string[] }> {
  const { persons, missing } = await lookupCompetitors(pool, ids);
  if (missing.length > 0) return { missing };

  const allTime = !from && !to;
  const [[results], [entries], [places], [linked], [eventRows], ranked, delegated, organized] =
    await Promise.all([
      pool.query<ResultRow[]>(
        `SELECT person_id, competition_id, event_id, round_id, pos, global_pos, best, average,
                regional_single_record AS single_record,
                regional_average_record AS average_record
         FROM results WHERE person_id IN (?)`,
        [ids],
      ),
      pool.query<EntryRow[]>(
        `SELECT person_id, competition_id, event_id, solves, attempts
         FROM statistics_entries WHERE person_id IN (?)`,
        [ids],
      ),
      // Linked rounds are one round there, with the place over all of them.
      pool.query<PlaceRow[]>(
        `SELECT person_id, competition_id, event_id, pos, round_type_id
         FROM statistics_places
         WHERE person_id IN (?) AND best > 0 AND pos <= 3`,
        [ids],
      ),
      pool.query<RowDataPacket[]>(
        "SELECT id, linked_round_id FROM rounds WHERE linked_round_id IS NOT NULL",
      ),
      pool.query<RowDataPacket[]>("SELECT id, name, `rank` FROM events ORDER BY `rank`"),
      allTime ? Promise.all(ids.map((id) => getPersonalBests(pool, id))) : null,
      Promise.all(ids.map((id) => getStaffedCompetitions(pool, "delegated", id))),
      Promise.all(ids.map((id) => getStaffedCompetitions(pool, "organized", id))),
    ]);

  const competitionIds = [...new Set(results.map((row) => row.competition_id))];
  const [competitionRows] =
    competitionIds.length === 0
      ? [[] as CompetitionInfo[]]
      : await pool.query<CompetitionInfo[]>(
          `SELECT id, name, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date, country_id
           FROM competitions WHERE id IN (?)`,
          [competitionIds],
        );
  const competitions = new Map(competitionRows.map((row) => [row.id, row]));
  const inTimeframe = (date: string) => (!from || date >= from) && (!to || date <= to);
  const heldInTimeframe = new Set(
    competitionRows.filter((row) => inTimeframe(row.start_date)).map((row) => row.id),
  );
  const ofEvent = (row: { event_id: string }) => !event || row.event_id === event;
  const counts = (row: { competition_id: string; event_id: string }) =>
    heldInTimeframe.has(row.competition_id) && ofEvent(row);

  const podiums = (
    await getChampionshipPodiums(pool, ids, [...heldInTimeframe])
  ).filter(ofEvent);
  const eventRank = new Map<string, number>(eventRows.map((row) => [row.id, Number(row.rank)]));
  const eventName = new Map<string, string>(eventRows.map((row) => [row.id, row.name]));
  const linkedRounds = new Map<number, number>(
    linked.map((row) => [Number(row.id), Number(row.linked_round_id)]),
  );

  // Staff assignments need no result and belong to the whole competition.
  const withinDates = (row: StaffedCompetition) => inTimeframe(row.start_date);
  const sharedStaff = (lists: StaffedCompetition[][]) => {
    const others = lists.slice(1).map((list) => new Set(list.map(({ id }) => id)));
    const shared = lists[0].filter((row) => withinDates(row) && others.every((set) => set.has(row.id)));
    return shared.map((row, index) => ({ ...row, number: shared.length - index }));
  };

  const compared = ids.map((id, index) => {
    const own = <T extends { person_id: string }>(rows: T[]) =>
      rows.filter((row) => row.person_id === id);
    const career = own(results).filter(ofEvent);
    const mine = career.filter(counts);
    const visited = new Set(mine.map((row) => row.competition_id));
    const roundPlaces = placesByRound(mine, linkedRounds);
    const topThree = own(places).filter(counts);
    const medals = topThree.filter(({ round_type_id }) => round_type_id === "f" || round_type_id === "c");
    const finals = new Map(medals.map((row) => [
      `${row.competition_id}:${row.event_id}:${row.round_type_id}`, row,
    ]));
    const solved = own(entries).filter(counts);
    const markers = mine.flatMap((row) => [row.single_record, row.average_record]);
    const myPodiums = own(podiums);

    // Oldest first, and by ID within a day, as the person page walks them. The whole career
    // is walked, so a record within the timeframe also beat everything before it.
    const chronological = [...new Set(career.map((row) => row.competition_id))].sort(
      (a, b) =>
        competitions.get(a)!.start_date.localeCompare(competitions.get(b)!.start_date) ||
        a.localeCompare(b),
    );
    const records = countPersonalRecords(chronological, career);
    const recordsInTimeframe = chronological
      .filter((competition) => visited.has(competition))
      .map((competition) => ({ personal_records: records.get(competition) ?? 0 }));

    const person = persons.find((row) => row.wca_id === id)!;
    const comparedPerson: ComparedPerson = {
      wca_id: id,
      name: person.name,
      country_name: person.country_name,
      totals: {
        competitions: visited.size,
        countries: new Set(
          [...visited]
            .map((competition) => competitions.get(competition)!.country_id)
            // A multi-location competition's region is not a country.
            .filter((country) => !isMultiCountryRegion(country)),
        ).size,
        events: new Set(mine.map((row) => row.event_id)).size,
        solves: solved.reduce((sum, row) => sum + Number(row.solves), 0),
        attempts: solved.reduce((sum, row) => sum + Number(row.attempts), 0),
        gold: medals.filter((row) => Number(row.pos) === 1).length,
        silver: medals.filter((row) => Number(row.pos) === 2).length,
        bronze: medals.filter((row) => Number(row.pos) === 3).length,
        rounds: roundPlaces.size,
        rounds_won: topThree.filter((row) => Number(row.pos) === 1).length,
        world_records: markers.filter((marker) => marker === "WR").length,
        continental_records: markers.filter(
          (marker) => marker && marker !== "WR" && marker !== "NR",
        ).length,
        national_records: markers.filter((marker) => marker === "NR").length,
        personal_records: recordsInTimeframe.reduce((sum, row) => sum + row.personal_records, 0),
        longest_personal_record_streak: longestPersonalRecordStreak(recordsInTimeframe),
        championship_podiums: myPodiums.length,
        delegated: delegated[index].filter(withinDates).length,
        organized: organized[index].filter(withinDates).length,
      },
      bests: ranked
        ? ranked[index]
            .filter(ofEvent)
            .map(({ event_id, single, average }) => ({ event_id, single, average }))
        : bestsOf(mine),
      titles: myPodiums
        .filter((podium) => podium.place === 1)
        .map(({ competition_id, event_id, scope, championship }) => ({
          competition_id,
          competition_name: competitions.get(competition_id)!.name,
          start_date: competitions.get(competition_id)!.start_date,
          event_id,
          event_name: eventName.get(event_id)!,
          scope,
          championship,
        }))
        .sort(
          (a, b) =>
            b.start_date.localeCompare(a.start_date) ||
            a.competition_id.localeCompare(b.competition_id) ||
            eventRank.get(a.event_id)! - eventRank.get(b.event_id)!,
        ),
    };
    return { person: comparedPerson, id, places: roundPlaces, competitions: visited, finals };
  });

  const sharedPodiums: Comparison["podiums"] = [];
  for (const [key, { competition_id, event_id }] of compared[0].finals) {
    if (!compared.every(({ finals }) => finals.has(key))) continue;
    const competition = competitions.get(competition_id)!;
    sharedPodiums.push({
      competition_id,
      competition_name: competition.name,
      start_date: competition.start_date,
      event_id,
      event_name: eventName.get(event_id)!,
      places: compared.map(({ finals }) => Number(finals.get(key)!.pos)),
    });
  }

  const competedIn = new Set(results.map((row) => row.event_id));
  return {
    from,
    to,
    event,
    events: eventRows
      .filter((row) => competedIn.has(row.id))
      .map((row) => ({ id: row.id, name: row.name })),
    persons: compared.map(({ person }) => person),
    competitions: competitionRows
      .filter(({ id }) => compared.every((entry) => entry.competitions.has(id)))
      .map(({ id, name, start_date }) => ({ id, name, start_date }))
      .sort((a, b) => b.start_date.localeCompare(a.start_date) || a.id.localeCompare(b.id)),
    podiums: sharedPodiums.sort(
      (a, b) =>
        b.start_date.localeCompare(a.start_date) ||
        a.competition_id.localeCompare(b.competition_id) ||
        eventRank.get(a.event_id)! - eventRank.get(b.event_id)!,
    ),
    delegated: sharedStaff(delegated),
    organized: sharedStaff(organized),
    head_to_head: compared.flatMap((first, index) =>
      compared.slice(index + 1).map((second) => meet(first, second, eventRank)),
    ),
  };
}
