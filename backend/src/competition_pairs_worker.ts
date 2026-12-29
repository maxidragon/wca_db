import { parentPort, workerData } from "node:worker_threads";

// Positions as numbered by statistics_rosters.sql; null keeps everybody.
export interface RosterFilters {
  countries: number[] | null;
  events: number[] | null;
  gender: string | null;
}
interface Pair {
  person_id: string;
  partner_id: string;
  count: number;
  rank: number;
}

// The entry layout of statistics_rosters.sql.
const ID_LENGTH = 10;
const COUNTRY_END = 13;
const GENDER_END = 14;
const ENTRY_LENGTH = 22;

// A self-join would materialize millions of pairs before even the first page
// could be ranked. Keep only the rosters and one person's counters at a time.
function rankPairs(
  rosters: string[],
  filters: RosterFilters,
  offset: number,
  limit: number,
) {
  const countries = filters.countries && new Set(filters.countries);
  const events = filters.events?.reduce((mask, n) => mask | (1 << (n - 1)), 0);
  const index = new Map<string, number>();
  const entries: Uint32Array[][] = [];
  for (const roster of rosters) {
    if (roster.length % ENTRY_LENGTH)
      throw new Error("Incomplete competition roster");
    const people: string[] = [];
    for (let at = 0; at < roster.length; at += ENTRY_LENGTH) {
      if (filters.gender && roster[at + COUNTRY_END] !== filters.gender)
        continue;
      if (
        countries &&
        !countries.has(parseInt(roster.slice(at + ID_LENGTH, at + COUNTRY_END), 16))
      )
        continue;
      if (
        events !== undefined &&
        !(parseInt(roster.slice(at + GENDER_END, at + ENTRY_LENGTH), 16) & events)
      )
        continue;
      const id = roster.slice(at, at + ID_LENGTH);
      // Two nationalities at one competition are two adjacent entries.
      if (people[people.length - 1] !== id) people.push(id);
    }
    if (people.length < 2) continue;
    const group = new Uint32Array(people.length);
    for (const [i, id] of people.entries()) {
      let person = index.get(id);
      if (person === undefined) {
        person = index.size;
        index.set(id, person);
        entries.push([]);
      }
      group[i] = person;
      entries[person].push(group);
    }
  }

  const ids = [...index.keys()];
  const counts = new Uint32Array(ids.length);
  const partners = new Uint32Array(ids.length);
  function forEachPair(
    minimum: number,
    visit: (first: number, second: number, count: number) => void,
  ) {
    for (let person = 0; person < entries.length; person++) {
      // Nobody shares more competitions than they attended.
      if (entries[person].length < minimum) continue;
      let length = 0;
      for (const group of entries[person]) {
        // Every roster has the same WCA ID ordering. Stop at this person
        // so each unordered pair is counted exactly once per competition.
        for (const partner of group) {
          if (partner === person) break;
          if (counts[partner]++ === 0) partners[length++] = partner;
        }
      }
      for (let i = 0; i < length; i++) {
        const partner = partners[i];
        visit(partner, person, counts[partner]);
        counts[partner] = 0;
      }
    }
  }

  // Count pairs at each score to find the start of every tied group.
  const starts = new Float64Array(rosters.length + 1);
  forEachPair(1, (_first, _second, count) => starts[count]++);
  let total = 0;
  let lowest = 1; // The score of the last pair on this page.
  for (let count = rosters.length; count > 0; count--) {
    const frequency = starts[count];
    starts[count] = total;
    if (total < offset + limit && frequency) lowest = count;
    total += frequency;
  }

  // Fill just this page. Pairs with the same score have consecutive positions
  // but share the rank of the first pair, even across a page boundary. Scores below
  // the page's lowest come after it, so the people who cannot reach it are skipped.
  const rows: Pair[] = [];
  if (offset >= total) return { rows, total };
  const next = starts.slice();
  forEachPair(lowest, (first, second, count) => {
    const position = next[count]++ - offset;
    if (position >= 0 && position < limit)
      rows[position] = {
        person_id: ids[first],
        partner_id: ids[second],
        count,
        rank: starts[count] + 1,
      };
  });
  return { rows, total };
}

export type PairPage = ReturnType<typeof rankPairs>;
parentPort!.postMessage(
  rankPairs(
    workerData.rosters,
    workerData.filters,
    workerData.offset,
    workerData.limit,
  ),
);
