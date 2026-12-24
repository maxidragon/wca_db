/** Who was at the same competitions, and who finished ahead in the rounds they shared. */
import { WrappedInput } from "./input";
import { Companion, People, Rival, SharedPodium } from "./format";
import { Grouped, groupBy } from "./data";
import { isPodium } from "./solves";

const FEWEST_COMPETITIONS_TOGETHER = 3;
const FEWEST_ROUNDS_AGAINST_HARDEST = 8;
const HEAD_TO_HEAD = "h";
const SHOWN = 5;

/**
 * Pairs are never stored: there are tens of millions of them. The counters below cover one
 * person at a time against everybody and are cleared through the list of people they met.
 */
export function createPeople(input: WrappedInput, attendees: Grouped) {
  const { results, people, careers, competitions } = input;
  const total = people.length;
  const earlierVisitors = invert(careers.earlierCompetitions, competitions.length);

  const podiumsByRound = podiumsOf(input);

  const together = new Int32Array(total);
  const shared = new Int32Array(total);
  const ahead = new Int32Array(total);
  const behind = new Int32Array(total);
  const podiums = new Int32Array(total);
  /** The last person who had met them in an earlier year, offset by one. */
  const metBefore = new Int32Array(total);

  /** Competitors at a competition in several places at once never met. */
  const isInOnePlace = (competition: number) => competitions[competition].point !== null;

  return (person: number, visited: number[], rows: Int32Array): People | null => {
    const met: number[] = [];
    for (const competition of visited) {
      if (!isInOnePlace(competition)) continue;
      for (const other of slice(attendees, competition)) {
        if (other === person) continue;
        if (together[other]++ === 0) met.push(other);
      }
    }
    for (const row of rows) {
      const round = results.rounds[results.round[row]];
      if (!isInOnePlace(round.competition)) continue;
      if (isPodium(input, row)) {
        for (const other of podiumsByRound.get(finalOf(input, row))!) {
          if (other !== row) podiums[results.person[other]]++;
        }
      }
      if (round.format === HEAD_TO_HEAD) continue;
      for (let other = round.start; other < round.end; other++) {
        if (other === row) continue;
        const rival = results.person[other];
        shared[rival]++;
        if (results.pos[row] < results.pos[other]) ahead[rival]++;
        else if (results.pos[row] > results.pos[other]) behind[rival]++;
      }
    }
    for (const competition of slice(careers.earlierCompetitions, person)) {
      if (!isInOnePlace(competition)) continue;
      for (const other of slice(earlierVisitors, competition)) metBefore[other] = person + 1;
    }

    const answer = summarize(person, met, visited, rows);
    for (const other of met) {
      together[other] = shared[other] = ahead[other] = behind[other] = podiums[other] = 0;
    }
    return answer;
  };

  function summarize(
    person: number,
    met: number[],
    visited: number[],
    rows: Int32Array
  ): People | null {
    if (met.length === 0) return null;
    const closest = met
      .filter((other) => together[other] >= FEWEST_COMPETITIONS_TOGETHER)
      .sort((a, b) => together[b] - together[a] || shared[b] - shared[a] || a - b)
      .slice(0, SHOWN);
    const rivals = met
      .filter(
        (other) =>
          shared[other] >= FEWEST_ROUNDS_AGAINST_HARDEST && behind[other] * 2 > shared[other]
      )
      .sort(
        (a, b) =>
          behind[b] / shared[b] - behind[a] / shared[a] || shared[b] - shared[a] || a - b
      )
      .slice(0, SHOWN)
      .map(rivalOf);
    return {
      met: met.length,
      new: met.filter((other) => metBefore[other] !== person + 1).length,
      together: closest.map(companionOf),
      podium: closest.length > 0 ? bestPodiumWith(closest[0], visited, rows) : null,
      hardest: rivals[0] ?? null,
      rivals,
    };
  }

  /** The podium with the lowest sum of both places. `rows` are in order of date. */
  function bestPodiumWith(
    other: number,
    visited: number[],
    rows: Int32Array
  ): SharedPodium | null {
    let best: { row: number; onPodium: number[]; sum: number } | null = null;
    for (const row of rows) {
      const { competition } = results.rounds[results.round[row]];
      if (!isPodium(input, row) || !isInOnePlace(competition)) continue;
      const onPodium = podiumsByRound.get(finalOf(input, row))!;
      const theirs = onPodium.find((candidate) => results.person[candidate] === other);
      if (theirs === undefined) continue;
      const sum = results.finalPlace[row] + results.finalPlace[theirs];
      if (!best || sum <= best.sum) best = { row, onPodium, sum };
    }
    if (!best) return null;
    const { competition, event } = results.rounds[results.round[best.row]];
    return {
      competition: visited.indexOf(competition),
      event: input.events[event],
      places: best.onPodium
        .map((row) => ({
          id: people[results.person[row]].id,
          name: people[results.person[row]].name,
          place: results.finalPlace[row],
        }))
        .sort((a, b) => a.place - b.place),
    };
  }

  function rivalOf(other: number): Rival {
    return {
      id: people[other].id,
      name: people[other].name,
      gender: people[other].gender,
      rounds: shared[other],
      behind: behind[other],
    };
  }

  function companionOf(other: number): Companion {
    return {
      id: people[other].id,
      name: people[other].name,
      gender: people[other].gender,
      competitions: together[other],
      rounds: shared[other],
      ahead: ahead[other],
      behind: behind[other],
      podiums: podiums[other],
    };
  }
}

function slice({ start, items }: Grouped, key: number): Int32Array {
  return items.subarray(start[key], start[key + 1]);
}

/** The final a row counts towards: its own round, or the later one that round is linked to. */
function finalOf({ results }: WrappedInput, row: number): number {
  let round = results.round[row];
  while (!results.rounds[round].isFinal) round++;
  return round;
}

/** The rows on the podium of each final. */
function podiumsOf(input: WrappedInput): Map<number, number[]> {
  const podiums = new Map<number, number[]>();
  for (let row = 0; row < input.results.person.length; row++) {
    if (!isPodium(input, row)) continue;
    const final = finalOf(input, row);
    podiums.set(final, [...(podiums.get(final) ?? []), row]);
  }
  return podiums;
}

/** Everybody with a result at each competition of the year, once. */
export function attendeesOf({ results, competitions, people }: WrappedInput): Grouped {
  const seenAt = new Int32Array(people.length).fill(-1);
  const keys: number[] = [];
  const items: number[] = [];
  for (const round of results.rounds) {
    for (let row = round.start; row < round.end; row++) {
      const person = results.person[row];
      // Rounds of a competition follow each other, so the last one seen is enough.
      if (seenAt[person] === round.competition) continue;
      seenAt[person] = round.competition;
      keys.push(round.competition);
      items.push(person);
    }
  }
  return groupBy(Int32Array.from(keys), Int32Array.from(items), competitions.length);
}

function invert(grouped: Grouped, itemCount: number): Grouped {
  const keys = new Int32Array(grouped.items.length);
  for (let key = 0; key + 1 < grouped.start.length; key++) {
    keys.fill(key, grouped.start[key], grouped.start[key + 1]);
  }
  return groupBy(grouped.items, keys, itemCount);
}
