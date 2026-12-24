/** Who advanced from each round and by how much: the misses, the narrow wins and the climbs. */
import { WrappedInput } from "./input";
import { Misses, Miss, NarrowAdvance, NarrowWin, RoundReference } from "./format";

/** Formats whose places are decided by the average, so a gap between averages means something. */
const RANKED_BY_AVERAGE = new Set(["a", "m"]);
const HEAD_TO_HEAD = "h";
const PODIUM = 3;
const SMALLEST_CLIMB = 5;
const ROWS_AROUND_CUT = 3;

interface Cut {
  /** The worst place that made it. */
  place: number;
  /** Row of the last person who made it. Later rows of the round did not. */
  row: number;
}

interface Close {
  gap: number;
  average: number;
}

const byShareOfAverage = (a: Close, b: Close) => a.gap / a.average - b.gap / b.average;

export function createMisses(input: WrappedInput) {
  const { results, people } = input;
  const cuts = results.rounds.map((_, round) => findCut(input, round));

  /** How far `better` finished ahead of `worse`, or null when the results do not tell. */
  function gapBetween(better: number, worse: number): number | null {
    const { best, average } = results;
    if (average[better] <= 0 || average[worse] <= 0) return null;
    const gap = average[worse] - average[better];
    if (gap < 0 || (gap === 0 && best[better] >= best[worse])) return null;
    return gap;
  }

  function missOf(row: number, reference: RoundReference): Miss | null {
    const cut = cuts[results.round[row]];
    if (!cut || results.pos[row] <= cut.place) return null;
    const round = results.rounds[results.round[row]];
    // In a final the first place off the podium is the one that hurts.
    if (round.isFinal && results.pos[row] !== PODIUM + 1) return null;
    const gap = gapBetween(cut.row, row);
    if (gap === null) return null;
    const first = Math.max(round.start, cut.row - ROWS_AROUND_CUT + 1);
    const second = Math.max(cut.row + 1, row - ROWS_AROUND_CUT + 1);
    const rows = [...range(first, cut.row + 1), ...range(second, row + 1)];
    return {
      ...reference,
      average: results.average[row],
      place: results.pos[row],
      cut: cut.place,
      cut_average: results.average[cut.row],
      gap,
      rows: rows.map((other) => ({
        id: people[results.person[other]].id,
        name: people[results.person[other]].name,
        gender: people[results.person[other]].gender,
        place: results.pos[other],
        average: results.average[other],
      })),
    };
  }

  function winOf(row: number, reference: RoundReference): NarrowWin | null {
    const round = results.rounds[results.round[row]];
    const next = row + 1;
    if (!round.isFinal || round.linkedId !== null) return null;
    if (!RANKED_BY_AVERAGE.has(round.format)) return null;
    if (results.pos[row] !== 1 || next >= round.end || results.pos[next] === 1) return null;
    const gap = gapBetween(row, next);
    if (gap === null) return null;
    return {
      ...reference,
      average: results.average[row],
      gap,
      other: people[results.person[next]].name,
    };
  }

  function advanceOf(row: number, reference: RoundReference): NarrowAdvance | null {
    const round = results.rounds[results.round[row]];
    const cut = cuts[results.round[row]];
    if (!cut || round.isFinal || results.pos[row] > cut.place) return null;
    if (!isIn(input, results.round[row] + 1, results.person[row])) return null;
    const next = cut.row + 1;
    if (next >= round.end) return null;
    const gap = gapBetween(row, next);
    if (gap === null) return null;
    return {
      ...reference,
      average: results.average[row],
      place: results.pos[row],
      cut: cut.place,
      gap,
      other: people[results.person[next]].name,
      other_place: results.pos[next],
    };
  }

  /** `rows` are one person's results in order, with `references` naming their rounds. */
  return (rows: Int32Array, references: RoundReference[]): Misses => {
    const misses: Miss[] = [];
    const wins: NarrowWin[] = [];
    const advances: NarrowAdvance[] = [];
    let climb: Misses["climb"] = null;
    let fourthPlaces = 0;
    let firstRound = -1;
    rows.forEach((row, i) => {
      const round = results.rounds[results.round[row]];
      const miss = missOf(row, references[i]);
      const win = winOf(row, references[i]);
      const advance = advanceOf(row, references[i]);
      if (miss) misses.push(miss);
      if (win) wins.push(win);
      if (advance) advances.push(advance);
      if (results.finalPlace[row] === PODIUM + 1) fourthPlaces++;
      if (round.number === 1) firstRound = row;
      if (!round.isFinal || round.number === 1 || round.format === HEAD_TO_HEAD) return;
      const start = firstRound < 0 ? null : results.rounds[results.round[firstRound]];
      if (!start || start.competition !== round.competition || start.event !== round.event) return;
      if (start.linkedId !== null || round.linkedId !== null) return;
      if (start.format === HEAD_TO_HEAD) return;
      const places = results.pos[firstRound] - results.pos[row];
      if (places >= SMALLEST_CLIMB && (!climb || places > climb.from - climb.to)) {
        climb = {
          competition: references[i].competition,
          event: references[i].event,
          from: results.pos[firstRound],
          to: results.pos[row],
        };
      }
    });
    const events = new Set<string>();
    return {
      closest: misses
        .sort(byShareOfAverage)
        .filter(({ event }) => !events.has(event) && events.add(event)),
      fourth_places: fourthPlaces,
      win: wins.sort(byShareOfAverage)[0] ?? null,
      advance: advances.sort(byShareOfAverage)[0] ?? null,
      climb,
    };
  };
}

function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
}

function isIn({ results }: WrappedInput, round: number, person: number): boolean {
  const { start, end } = results.rounds[round];
  return results.person.subarray(start, end).includes(person);
}

/**
 * Where the round was cut: at the podium in a final, otherwise at the worst-placed person who
 * appears in the next round. Rounds that share their advancement with another are left out.
 */
function findCut({ results }: WrappedInput, index: number): Cut | null {
  const round = results.rounds[index];
  if (round.linkedId !== null || !RANKED_BY_AVERAGE.has(round.format)) return null;
  let place = PODIUM;
  if (!round.isFinal) {
    const next = results.rounds[index + 1];
    const follows =
      next &&
      next.competition === round.competition &&
      next.event === round.event &&
      next.number === round.number + 1;
    if (!follows) return null;
    const advanced = new Set(results.person.subarray(next.start, next.end));
    place = 0;
    for (let row = round.start; row < round.end; row++) {
      if (advanced.has(results.person[row])) place = Math.max(place, results.pos[row]);
    }
  }
  let last = -1;
  for (let row = round.start; row < round.end && results.pos[row] <= place; row++) last = row;
  if (last < 0) return null;
  // A tie for second leaves no third place, so the podium ends at 2.
  return { place: results.pos[last], row: last };
}
