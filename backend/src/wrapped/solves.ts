/** The solves of one person's year: the event with most of them, the best one and the odd ones. */
import { WrappedInput } from "./input";
import {
  BestSolve,
  EventTotal,
  FieldTime,
  Oddities,
  Rolling,
  RoundReference,
  SolveList,
  Totals,
} from "./format";
import {
  bestAttemptBias,
  bestRollingAverage,
  DNF,
  isTimed,
  sampleIndices,
  solvesUnderBarrier,
  timeTaken,
} from "./stats";

const LONGEST_LIST = 200;
const FEWEST_REPEATS = 3;
const AVERAGE_OF_FIVE = "a";
const ROLLING_SIZES = [12, 50, 100];

/** A solve is an attempt that was started: a DNF is one, a DNS is not. */
interface Solve {
  /** Index into the person's rows. */
  row: number;
  attempt: number;
  value: number;
}

export interface PersonYear {
  person: number;
  rows: Int32Array;
  references: RoundReference[];
  /** Indices of the person's events, the one with the most solves first. */
  eventOrder: number[];
  solves: Map<number, Solve[]>;
}

export function attemptsOf({ results }: WrappedInput, row: number): number[] {
  return [...results.attempts.subarray(results.attemptStart[row], results.attemptStart[row + 1])];
}

export function readPersonYear(
  input: WrappedInput,
  person: number,
  visited: number[]
): PersonYear {
  const { results, events } = input;
  const rows = input.rowsOf(person);
  const solves = new Map<number, Solve[]>();
  const references: RoundReference[] = [];
  rows.forEach((row, i) => {
    const round = results.rounds[results.round[row]];
    references.push({
      competition: visited.indexOf(round.competition),
      event: events[round.event],
      round: round.number,
      final: round.isFinal,
    });
    const list = solves.get(round.event) ?? [];
    solves.set(round.event, list);
    attemptsOf(input, row).forEach((value, attempt) => {
      if (value === DNF || value > 0) list.push({ row: i, attempt, value });
    });
  });
  const count = (event: number) => solves.get(event)!.length;
  const eventOrder = [...solves.keys()].sort((a, b) => count(b) - count(a) || a - b);
  return { person, rows, references, eventOrder, solves };
}

/** The timed event with the most solves, or -1. */
export function mainEventOf({ events }: WrappedInput, { eventOrder }: PersonYear): number {
  return eventOrder.find((event) => isTimed(events[event])) ?? -1;
}

/** The fastest solve in the main event, the earliest one when equalled. */
export function bestSolveOf(input: WrappedInput, year: PersonYear): Solve | null {
  const solves = year.solves.get(mainEventOf(input, year)) ?? [];
  return solves.reduce<Solve | null>(
    (best, solve) => (solve.value > 0 && (!best || solve.value < best.value) ? solve : best),
    null
  );
}

export function scrambleKey(roundId: number, attempt: number): string {
  return `${roundId}:${attempt + 1}`;
}

export function totalsOf(input: WrappedInput, year: PersonYear): Totals {
  const { results, events } = input;
  const totals: Totals = { rounds: year.rows.length, solves: 0, dnfs: 0, finals: 0, podiums: 0, time: 0 };
  for (const [event, solves] of year.solves) {
    totals.solves += solves.length;
    for (const { value } of solves) {
      if (value === DNF) totals.dnfs++;
      else totals.time += timeTaken(events[event], value) ?? 0;
    }
  }
  for (const row of year.rows) {
    if (results.finalPlace[row] === 0) continue;
    totals.finals++;
    if (isPodium(input, row)) totals.podiums++;
  }
  return totals;
}

export function isPodium({ results }: WrappedInput, row: number): boolean {
  return results.finalPlace[row] >= 1 && results.finalPlace[row] <= 3;
}

export function eventTotalsOf(input: WrappedInput, year: PersonYear): EventTotal[] {
  const { results, events } = input;
  return year.eventOrder.map((event) => {
    const podiums: EventTotal["podiums"] = [0, 0, 0];
    for (const row of year.rows) {
      if (results.rounds[results.round[row]].event !== event || !isPodium(input, row)) continue;
      podiums[results.finalPlace[row] - 1]++;
    }
    return { event: events[event], solves: year.solves.get(event)!.length, podiums };
  });
}

function listOf(solves: Solve[], marked: Solve[]): SolveList {
  const positions = marked.map((solve) => solves.indexOf(solve));
  const shown = sampleIndices(solves.length, LONGEST_LIST, positions);
  return {
    total: solves.length,
    values: shown.map((index) => solves[index].value),
    marked: shown.flatMap((index, i) => (positions.includes(index) ? [i] : [])),
  };
}

export function describeBestSolve(
  input: WrappedInput,
  year: PersonYear,
  scrambles: Map<string, string[]>,
  lastYear: number[]
): BestSolve | null {
  const best = bestSolveOf(input, year);
  if (!best) return null;
  const { results } = input;
  const row = year.rows[best.row];
  const round = results.rounds[results.round[row]];
  const solves = year.solves.get(round.event)!;
  const values = solves.map(({ value }) => value);
  const groups = scrambles.get(scrambleKey(round.id, best.attempt)) ?? [];
  const competitionOf = (index: number) => year.references[solves[index].row].competition;
  const rolling = ROLLING_SIZES.flatMap((size): Rolling[] => {
    const now = bestRollingAverage(values, size);
    if (!now) return [];
    return [
      {
        size,
        value: now.value,
        first: competitionOf(now.start),
        last: competitionOf(now.start + size - 1),
        last_year: bestRollingAverage(lastYear, size)?.value ?? null,
      },
    ];
  });
  return {
    ...year.references[best.row],
    value: best.value,
    attempt: best.attempt + 1,
    attempts: attemptsOf(input, row),
    average: results.average[row],
    place: results.pos[row],
    of: round.end - round.start,
    scrambles: groups,
    field: groups.length === 1 ? fieldOn(input, row, best.attempt) : null,
    solves: listOf(solves, [best]),
    under: solvesUnderBarrier(values, lastYear),
    rolling,
  };
}

/** Everybody's time on the attempt `row` made: the first three, the neighbours and the last. */
function fieldOn(input: WrappedInput, row: number, attempt: number): BestSolve["field"] {
  const { results, people } = input;
  const round = results.rounds[results.round[row]];
  const times: { row: number; value: number }[] = [];
  for (let other = round.start; other < round.end; other++) {
    const value = results.attempts[results.attemptStart[other] + attempt];
    const exists = results.attemptStart[other] + attempt < results.attemptStart[other + 1];
    if (exists && value > 0) times.push({ row: other, value });
  }
  times.sort((a, b) => a.value - b.value || Number(b.row === row) - Number(a.row === row));
  const own = times.findIndex((time) => time.row === row);
  const shown = new Set([0, 1, 2, own - 1, own, own + 1, times.length - 1]);
  const placeOf = (value: number) => times.findIndex((time) => time.value === value) + 1;
  return {
    place: placeOf(times[own].value),
    of: times.length,
    times: times.flatMap(({ row: other, value }, i): FieldTime[] => {
      const { id, name } = people[results.person[other]];
      return shown.has(i) ? [{ id, name, place: placeOf(value), value }] : [];
    }),
  };
}

export function odditiesOf(input: WrappedInput, year: PersonYear): Oddities {
  const { results } = input;
  const mainEvent = mainEventOf(input, year);
  const firsts = [0, 0, 0, 0, 0];
  let tightest: { i: number; share: number } | null = null;
  let counting: { i: number; value: number } | null = null;
  year.rows.forEach((row, i) => {
    const round = results.rounds[results.round[row]];
    if (round.format !== AVERAGE_OF_FIVE || !isTimed(input.events[round.event])) return;
    const attempts = attemptsOf(input, row);
    if (attempts.length !== 5) return;
    if (results.best[row] > 0) firsts[attempts.indexOf(results.best[row])]++;
    if (results.average[row] <= 0) return;
    const times = attempts.filter((value) => value > 0).sort((a, b) => a - b);
    if (times.length === 5) {
      const share = (times[4] - times[0]) / results.average[row];
      if (!tightest || share < tightest.share) tightest = { i, share };
    }
    if (round.event === mainEvent && (!counting || times[1] < counting.value)) {
      counting = { i, value: times[1] };
    }
  });
  return {
    repeated: repeatedTimeOf(input, year),
    tightest: describeTightest(input, year, tightest),
    counting: describeCounting(year, counting),
    best_attempts: bestAttemptBias(firsts),
  };
}

function describeTightest(
  input: WrappedInput,
  year: PersonYear,
  found: { i: number } | null
): Oddities["tightest"] {
  if (!found) return null;
  const row = year.rows[found.i];
  return {
    ...year.references[found.i],
    attempts: attemptsOf(input, row),
    average: input.results.average[row],
  };
}

function describeCounting(
  year: PersonYear,
  found: { i: number; value: number } | null
): Oddities["counting"] {
  return found && { ...year.references[found.i], value: found.value };
}

function repeatedTimeOf({ events }: WrappedInput, year: PersonYear): Oddities["repeated"] {
  let most: { event: number; same: Solve[] } | null = null;
  for (const event of year.eventOrder) {
    if (!isTimed(events[event])) continue;
    const byValue = new Map<number, Solve[]>();
    for (const solve of year.solves.get(event)!) {
      if (solve.value <= 0) continue;
      const same = byValue.get(solve.value);
      if (same) same.push(solve);
      else byValue.set(solve.value, [solve]);
    }
    for (const same of byValue.values()) {
      const isMore =
        !most ||
        same.length > most.same.length ||
        (same.length === most.same.length && same[0].value < most.same[0].value);
      if (isMore) most = { event, same };
    }
  }
  if (!most || most.same.length < FEWEST_REPEATS) return null;
  const { event, same } = most;
  return {
    event: events[event],
    value: same[0].value,
    count: same.length,
    competitions: [...new Set(same.map(({ row }) => year.references[row].competition))],
    solves: listOf(year.solves.get(event)!, same),
  };
}
