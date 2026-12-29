import { parentPort, workerData } from "node:worker_threads";

interface Roster {
  ids: string;
  size: number;
}
interface Pair {
  person_id: string;
  partner_id: string;
  count: number;
  rank: number;
}

// A self-join would materialize millions of pairs before even the first page
// could be ranked. Keep only the rosters and one person's counters at a time.
function rankPairs(rosters: Roster[], offset: number, limit: number) {
  const index = new Map<string, number>();
  const entries: Uint32Array[][] = [];
  for (const roster of rosters) {
    const people = roster.ids.split(",");
    if (
      people.length !== Number(roster.size) ||
      people.some((id) => id.length !== 10)
    )
      throw new Error("Incomplete competition roster");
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
    visit: (first: number, second: number, count: number) => void,
  ) {
    for (let person = 0; person < entries.length; person++) {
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
  forEachPair((_first, _second, count) => starts[count]++);
  let total = 0;
  for (let count = rosters.length; count > 0; count--) {
    const frequency = starts[count];
    starts[count] = total;
    total += frequency;
  }

  // Fill just this page. Pairs with the same score have consecutive positions
  // but share the rank of the first pair, even across a page boundary.
  const rows: Pair[] = [];
  if (offset >= total) return { rows, total };
  const next = starts.slice();
  forEachPair((first, second, count) => {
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
  rankPairs(workerData.rosters, workerData.offset, workerData.limit),
);
