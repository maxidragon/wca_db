/**
 * Loads what a wrapped year needs from the export into typed arrays.
 *
 * Everything is keyed on dense integers (people, competitions, events) so that the pair
 * statistics, which look at tens of millions of person-meets-person rows, are array lookups
 * and never touch the database.
 */
import { Connection, RowDataPacket } from "mysql2";
import { STAFF_ASSIGNMENTS, StaffRole } from "../relations";
import { Gender } from "./format";
import { Point } from "./stats";

export interface Competition {
  id: string;
  name: string;
  city: string;
  countryId: string;
  countryName: string;
  iso2: string;
  start: string;
  end: string;
  /** Null when it was held in several places at once: it has no place of its own. */
  point: Point | null;
}

export interface Country {
  id: string;
  name: string;
  iso2: string;
}

export interface Person {
  id: string;
  name: string;
  gender: Gender;
  /** The country they compete for now, which is the one the WCA ranks them in. */
  country: number;
}

export interface Round {
  competition: number;
  event: number;
  number: number;
  format: string;
  isFinal: boolean;
  /** Shared by rounds that are ranked together, each competitor by the better of them. */
  linkedId: number | null;
  id: number;
  /** Rows of the round, in order of place: [start, end). */
  start: number;
  end: number;
}

export interface YearResults {
  person: Int32Array;
  round: Int32Array;
  /** The place within the round alone, also when the round is linked to another. */
  pos: Int32Array;
  /**
   * On the row that settles where the person finished in the final: that place, or NO_RESULT.
   * 0 on every other row. In a linked final it is the place over both rounds, and somebody who
   * skipped the second one has it on the row of the first.
   */
  finalPlace: Int32Array;
  best: Int32Array;
  average: Int32Array;
  /** Attempts of row i are attempts[attemptStart[i]] up to attemptStart[i + 1]. */
  attemptStart: Int32Array;
  attempts: Int32Array;
  rounds: Round[];
  regionalRecords: RegionalRecord[];
}

/** A national, continental or world record. */
export interface RegionalRecord {
  row: number;
  type: "single" | "average";
  /** As in the export: "NR", "WR", or the continent's own, such as "ER". */
  mark: string;
}

/** Each person's best results by event, 0 where there is none. */
export interface Bests {
  single: Int32Array[];
  average: Int32Array[];
}

/** Lists of integers per key, stored back to back: those of key k are [start[k], start[k+1]). */
export interface Grouped {
  start: Int32Array;
  items: Int32Array;
}

export interface Careers {
  before: Bests;
  now: Bests;
  /** Earlier competitions of each person who competed in the year, in date order. */
  earlierCompetitions: Grouped;
}

export const NO_RESULT = -1;

const FINAL_ROUND_TYPES = new Set(["c", "f"]);
const COMPETITION_BATCH = 40;

export function query<T extends RowDataPacket[] = RowDataPacket[]>(
  connection: Connection,
  sql: string,
  values: unknown[] = []
): Promise<T> {
  return new Promise((resolve, reject) =>
    connection.query(sql, values, (error, rows) => (error ? reject(error) : resolve(rows as T)))
  );
}

/** An Int32Array that grows, for streams of unknown length. */
class IntList {
  private values = new Int32Array(1 << 16);
  length = 0;

  push(value: number): void {
    if (this.length === this.values.length) {
      const larger = new Int32Array(this.values.length * 2);
      larger.set(this.values);
      this.values = larger;
    }
    this.values[this.length++] = value;
  }

  toArray(): Int32Array {
    return this.values.slice(0, this.length);
  }
}

export function groupBy(keys: Int32Array, items: Int32Array, keyCount: number): Grouped {
  const start = new Int32Array(keyCount + 1);
  for (const key of keys) start[key + 1]++;
  for (let key = 0; key < keyCount; key++) start[key + 1] += start[key];
  const next = start.slice();
  const grouped = new Int32Array(items.length);
  keys.forEach((key, i) => {
    grouped[next[key]++] = items[i];
  });
  return { start, items: grouped };
}

/** Every competition that started before `until`, in the order a career is read in. */
export async function loadCompetitions(
  connection: Connection,
  until: string
): Promise<Competition[]> {
  const rows = await query(
    connection,
    `SELECT c.id, c.name, c.city_name, c.country_id, co.name AS country_name, co.iso2,
            c.start_date, c.end_date, c.latitude, c.longitude
     FROM competitions c JOIN countries co ON co.id = c.country_id
     WHERE c.start_date < ?
     ORDER BY c.start_date, c.end_date, c.id`,
    [until]
  );
  const inSeveralPlaces = await loadCompetitionsInSeveralPlaces(connection);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    // "Springfield, Illinois": the page has room for the city.
    city: String(row.city_name).split(",")[0].trim(),
    countryId: row.country_id,
    countryName: row.country_name,
    iso2: row.iso2,
    start: row.start_date,
    end: row.end_date,
    point: inSeveralPlaces.has(row.id)
      ? null
      : { lat: row.latitude / 1e6, lon: row.longitude / 1e6 },
  }));
}

/**
 * Fewest Moves competitions with several venues and those filed under a multi-country code
 * such as XE, for Europe: the same rule as in linkings.sql.
 */
async function loadCompetitionsInSeveralPlaces(connection: Connection): Promise<Set<string>> {
  const rows = await query(
    connection,
    `SELECT id FROM competitions
     WHERE country_id IN ('XA', 'XE', 'XF', 'XM', 'XN', 'XO', 'XS', 'XW')
     UNION
     SELECT v.competition_id
     FROM competition_venues v
     JOIN (
       SELECT competition_id FROM competition_events
       GROUP BY competition_id
       HAVING COUNT(*) = 1 AND MAX(event_id) = '333fm'
     ) only_fewest_moves ON only_fewest_moves.competition_id = v.competition_id
     GROUP BY v.competition_id
     HAVING COUNT(*) > 1`
  );
  return new Set(rows.map(({ id }) => id));
}

export async function loadCountries(connection: Connection): Promise<Country[]> {
  const rows = await query(connection, "SELECT id, name, iso2 FROM countries ORDER BY id");
  return rows.map(({ id, name, iso2 }) => ({ id, name, iso2 }));
}

/** "Jan Novak (…)": the name in its own script follows in brackets. */
export function romanName(name: string): string {
  return name.replace(/\s*\(.*\)\s*$/, "");
}

export async function loadPeople(
  connection: Connection,
  countries: Country[]
): Promise<Person[]> {
  const countryIndex = new Map(countries.map(({ id }, index) => [id, index]));
  const rows = await query(
    connection,
    "SELECT wca_id, name, gender, country_id FROM persons WHERE sub_id = 1 ORDER BY wca_id"
  );
  return rows.map((row) => {
    const country = countryIndex.get(row.country_id);
    if (country === undefined) throw new Error(`${row.wca_id} is from an unknown country`);
    return {
      id: row.wca_id,
      name: romanName(row.name),
      gender: row.gender === "m" || row.gender === "f" ? row.gender : null,
      country,
    };
  });
}

/** Results and attempts of the given competitions, one competition batch at a time. */
async function* resultBatches(
  connection: Connection,
  competitions: Competition[],
  from: number
): AsyncGenerator<RowDataPacket[]> {
  const position = new Map(competitions.map((competition, index) => [competition.id, index]));
  for (let first = from; first < competitions.length; first += COMPETITION_BATCH) {
    const ids = competitions.slice(first, first + COMPETITION_BATCH).map(({ id }) => id);
    const rows = await query(
      connection,
      `SELECT r.person_id, r.competition_id, r.event_id, r.round_id, r.round_type_id, r.format_id,
              r.pos, r.global_pos, r.best, r.average, r.regional_single_record, r.regional_average_record,
              rd.number, rd.linked_round_id,
              GROUP_CONCAT(a.value ORDER BY a.attempt_number) AS attempts
       FROM results r
       JOIN rounds rd ON rd.id = r.round_id
       LEFT JOIN result_attempts a ON a.result_id = r.id
       WHERE r.competition_id IN (?)
       GROUP BY r.id`,
      [ids]
    );
    for (const row of rows) row.competition = position.get(row.competition_id);
    yield rows;
  }
}

function attemptsOf(row: RowDataPacket): number[] {
  return row.attempts === null ? [] : String(row.attempts).split(",").map(Number);
}

export async function loadYearResults(
  connection: Connection,
  competitions: Competition[],
  firstOfYear: number,
  personIndex: Map<string, number>,
  eventIndex: Map<string, number>
): Promise<YearResults> {
  const person = new IntList();
  const round = new IntList();
  const pos = new IntList();
  const overallPlace = new IntList();
  const best = new IntList();
  const average = new IntList();
  const attemptStart = new IntList();
  const attempts = new IntList();
  const rounds: Round[] = [];
  const regionalRecords: RegionalRecord[] = [];

  for await (const rows of resultBatches(connection, competitions, firstOfYear)) {
    const known = rows.filter(
      (row) => personIndex.has(row.person_id) && eventIndex.has(row.event_id)
    );
    if (known.length < rows.length) {
      console.warn(`Skipped ${rows.length - known.length} results of unknown people or events.`);
    }
    known.sort(
      (a, b) =>
        a.competition - b.competition ||
        eventIndex.get(a.event_id)! - eventIndex.get(b.event_id)! ||
        a.number - b.number ||
        a.pos - b.pos ||
        (a.person_id < b.person_id ? -1 : 1)
    );
    for (const row of known) {
      let current = rounds[rounds.length - 1];
      if (!current || current.id !== row.round_id) {
        current = {
          id: row.round_id,
          competition: row.competition,
          event: eventIndex.get(row.event_id)!,
          number: row.number,
          format: row.format_id,
          isFinal: FINAL_ROUND_TYPES.has(row.round_type_id),
          linkedId: row.linked_round_id,
          start: person.length,
          end: person.length,
        };
        rounds.push(current);
      }
      const marks = { single: row.regional_single_record, average: row.regional_average_record };
      for (const type of ["single", "average"] as const) {
        if (marks[type]) regionalRecords.push({ row: person.length, type, mark: marks[type] });
      }
      person.push(personIndex.get(row.person_id)!);
      round.push(rounds.length - 1);
      pos.push(row.pos);
      // Only linked rounds: in finals decided head to head global_pos follows the times.
      overallPlace.push(row.linked_round_id === null ? row.pos : row.global_pos);
      best.push(row.best);
      average.push(row.average);
      attemptStart.push(attempts.length);
      for (const value of attemptsOf(row)) attempts.push(value);
      current.end = person.length;
    }
  }
  attemptStart.push(attempts.length);
  const people = person.toArray();
  const bests = best.toArray();
  return {
    person: people,
    round: round.toArray(),
    pos: pos.toArray(),
    finalPlace: finalPlacesOf(rounds, people, bests, overallPlace.toArray()),
    best: bests,
    average: average.toArray(),
    attemptStart: attemptStart.toArray(),
    attempts: attempts.toArray(),
    rounds,
    regionalRecords,
  };
}

/** See `YearResults.finalPlace`. `overallPlace` is the place over all linked rounds, or in the one round. */
export function finalPlacesOf(
  rounds: Round[],
  person: Int32Array,
  best: Int32Array,
  overallPlace: Int32Array
): Int32Array {
  const finalPlace = new Int32Array(person.length);
  rounds.forEach((final, index) => {
    if (!final.isFinal) return;
    const settledBy = new Map<number, number>();
    const succeeded = new Set<number>();
    for (const round of [final, ...linkedBefore(rounds, index)]) {
      for (let row = round.start; row < round.end; row++) {
        if (!settledBy.has(person[row])) settledBy.set(person[row], row);
        if (best[row] > 0) succeeded.add(person[row]);
      }
    }
    for (const [who, row] of settledBy) {
      finalPlace[row] = succeeded.has(who) ? overallPlace[row] : NO_RESULT;
    }
  });
  return finalPlace;
}

/** The earlier rounds that are ranked together with this one. */
function linkedBefore(rounds: Round[], index: number): Round[] {
  const { linkedId } = rounds[index];
  if (linkedId === null) return [];
  const linked: Round[] = [];
  for (let i = index - 1; i >= 0 && rounds[i].linkedId === linkedId; i--) linked.push(rounds[i]);
  return linked;
}

function emptyBests(events: number, people: number): Bests {
  const table = () => Array.from({ length: events }, () => new Int32Array(people));
  return { single: table(), average: table() };
}

function keepBest(table: Int32Array, person: number, value: number): void {
  if (value > 0 && (table[person] === 0 || value < table[person])) table[person] = value;
}

/**
 * One pass over every result there is, in the order of the table: each person's bests by the
 * end of last year and by now, and where the year's competitors had been before.
 */
export async function loadCareers(
  connection: Connection,
  competitions: Competition[],
  firstOfYear: number,
  personIndex: Map<string, number>,
  eventIndex: Map<string, number>,
  inYear: Uint8Array
): Promise<Careers> {
  const competitionIndex = new Map(competitions.map(({ id }, index) => [id, index]));
  const people = personIndex.size;
  const before = emptyBests(eventIndex.size, people);
  const now = emptyBests(eventIndex.size, people);
  const visitors = new IntList();
  const visited = new IntList();

  const stream = connection
    .query({
      sql: "SELECT person_id, event_id, competition_id, best, average FROM results",
      rowsAsArray: true,
    })
    .stream({ highWaterMark: 5000 });
  let lastVisitor = -1;
  let lastVisited = -1;
  for await (const [personId, eventId, competitionId, best, average] of stream) {
    const person = personIndex.get(personId);
    const competition = competitionIndex.get(competitionId);
    if (person === undefined || competition === undefined) continue;
    const isEarlier = competition < firstOfYear;
    // A person's rounds at one competition often follow each other; the rest is dropped below.
    if (isEarlier && inYear[person] && (person !== lastVisitor || competition !== lastVisited)) {
      visitors.push(person);
      visited.push(competition);
      lastVisitor = person;
      lastVisited = competition;
    }
    const event = eventIndex.get(eventId);
    if (event === undefined) continue;
    keepBest(now.single[event], person, best);
    keepBest(now.average[event], person, average);
    if (isEarlier) {
      keepBest(before.single[event], person, best);
      keepBest(before.average[event], person, average);
    }
  }
  return {
    before,
    now,
    earlierCompetitions: distinct(groupBy(visitors.toArray(), visited.toArray(), people)),
  };
}

function distinct(grouped: Grouped): Grouped {
  const start = new Int32Array(grouped.start.length);
  const items = new IntList();
  for (let key = 0; key + 1 < grouped.start.length; key++) {
    start[key] = items.length;
    let last = -1;
    for (const item of grouped.items.slice(grouped.start[key], grouped.start[key + 1]).sort()) {
      if (item !== last) items.push(item);
      last = item;
    }
  }
  start[start.length - 1] = items.length;
  return { start, items: items.toArray() };
}

/** Each person's attempts of `mainEvent` in the given competitions, in the order they were made. */
export async function loadAttemptsOfMainEvent(
  connection: Connection,
  competitions: Competition[],
  from: number,
  personIndex: Map<string, number>,
  eventIndex: Map<string, number>,
  mainEvent: Int32Array
): Promise<Map<number, number[]>> {
  const attempts = new Map<number, number[]>();
  for await (const rows of resultBatches(connection, competitions, from)) {
    rows.sort((a, b) => a.competition - b.competition || a.number - b.number);
    for (const row of rows) {
      const person = personIndex.get(row.person_id);
      if (person === undefined || mainEvent[person] !== eventIndex.get(row.event_id)) continue;
      let list = attempts.get(person);
      if (!list) attempts.set(person, (list = []));
      for (const value of attemptsOf(row)) if (value === -1 || value > 0) list.push(value);
    }
  }
  return attempts;
}

/** The scrambles of the `needed` attempts, one per scramble group, see `scrambleKey`. */
export async function loadScrambles(
  connection: Connection,
  needed: Set<string>
): Promise<Map<string, string[]>> {
  const roundIds = [...new Set([...needed].map((key) => Number(key.split(":")[0])))];
  const scrambles = new Map<string, string[]>();
  for (let first = 0; first < roundIds.length; first += 500) {
    const rows = await query(
      connection,
      `SELECT round_id, scramble_num, scramble FROM scrambles
       WHERE round_id IN (?) AND is_extra = 0
       ORDER BY round_id, scramble_num, CHAR_LENGTH(group_id), group_id`,
      [roundIds.slice(first, first + 500)]
    );
    for (const row of rows) {
      const key = `${row.round_id}:${row.scramble_num}`;
      if (!needed.has(key)) continue;
      const groups = scrambles.get(key);
      if (groups) groups.push(row.scramble);
      else scrambles.set(key, [row.scramble]);
    }
  }
  return scrambles;
}

/** People who delegated or organized, by competition, for competitions of the year that have results. */
export async function loadStaff(
  connection: Connection,
  role: StaffRole,
  competitionsWithResults: Map<string, number>,
  personIndex: Map<string, number>
): Promise<Map<number, number[]>> {
  const { table, userColumn } = STAFF_ASSIGNMENTS[role];
  const rows = await query(
    connection,
    `SELECT assignment.competition_id, u.wca_id
     FROM ${table} assignment JOIN users u ON u.id = assignment.${userColumn}
     WHERE u.wca_id IS NOT NULL
     ORDER BY assignment.competition_id, u.wca_id`
  );
  const staff = new Map<number, number[]>();
  for (const row of rows) {
    const competition = competitionsWithResults.get(row.competition_id);
    const person = personIndex.get(row.wca_id);
    if (competition === undefined || person === undefined) continue;
    const list = staff.get(competition);
    if (list) list.push(person);
    else staff.set(competition, [person]);
  }
  return staff;
}

export async function loadEvents(connection: Connection): Promise<string[]> {
  const rows = await query(connection, "SELECT id FROM events ORDER BY `rank`, id");
  return rows.map((row) => row.id);
}
