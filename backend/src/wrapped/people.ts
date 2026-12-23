/** Who was at the same competitions, and who finished ahead in the rounds they shared. */
import { WrappedInput } from "./input";
import { Companion, People } from "./format";
import { Grouped, groupBy } from "./data";
import { isPodium } from "./solves";

const FEWEST_COMPETITIONS_TOGETHER = 3;
const FEWEST_ROUNDS_AGAINST_HARDEST = 8;
const HEAD_TO_HEAD = "h";
const SHOWN = 3;

/**
 * Pairs are never stored: there are tens of millions of them. The counters below cover one
 * person at a time against everybody and are cleared through the list of people they met.
 */
export function createPeople(input: WrappedInput) {
  const { results, people, careers, competitions } = input;
  const total = people.length;
  const attendees = attendeesOf(input);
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
        for (const rival of podiumsByRound.get(finalOf(input, row))!) {
          if (rival !== person) podiums[rival]++;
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

    const answer = summarize(person, met);
    for (const other of met) {
      together[other] = shared[other] = ahead[other] = behind[other] = podiums[other] = 0;
    }
    return answer;
  };

  function summarize(person: number, met: number[]): People | null {
    if (met.length === 0) return null;
    const closest = met
      .filter((other) => together[other] >= FEWEST_COMPETITIONS_TOGETHER)
      .sort((a, b) => together[b] - together[a] || shared[b] - shared[a] || a - b)
      .slice(0, SHOWN);
    const hardest = met
      .filter(
        (other) =>
          shared[other] >= FEWEST_ROUNDS_AGAINST_HARDEST && behind[other] * 2 > shared[other]
      )
      .sort(
        (a, b) =>
          behind[b] / shared[b] - behind[a] / shared[a] || shared[b] - shared[a] || a - b
      )[0];
    return {
      met: met.length,
      new: met.filter((other) => metBefore[other] !== person + 1).length,
      together: closest.map(companion),
      hardest:
        hardest === undefined
          ? null
          : {
              id: people[hardest].id,
              name: people[hardest].name,
              rounds: shared[hardest],
              behind: behind[hardest],
            },
    };
  }

  function companion(other: number): Companion {
    return {
      id: people[other].id,
      name: people[other].name,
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

/** Who was on the podium of each final. */
function podiumsOf(input: WrappedInput): Map<number, number[]> {
  const { person } = input.results;
  const podiums = new Map<number, number[]>();
  for (let row = 0; row < person.length; row++) {
    if (!isPodium(input, row)) continue;
    const final = finalOf(input, row);
    podiums.set(final, [...(podiums.get(final) ?? []), person[row]]);
  }
  return podiums;
}

/** Everybody with a result at each competition of the year, once. */
function attendeesOf({ results, competitions, people }: WrappedInput): Grouped {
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
