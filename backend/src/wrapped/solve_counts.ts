/** Who did the most solves: at each competition, and in each country over the year. */
import { SolveCounts } from "./format";
import { WrappedInput } from "./input";
import { DNF } from "./stats";

/** Half of a small competition can share its most solves, by doing every round there was. */
const MOST_SHARING = 2;
/** With fewer people than this, doing the most solves of a country says little. */
const FEWEST_IN_COUNTRY = 5;
const LAST_PLACE_IN_COUNTRY = 10;
const LONGEST_TOP = 5;

interface Leaders {
  solves: number;
  people: number;
}

export function createSolveCounts(
  input: WrappedInput
): (person: number, visited: number[]) => SolveCounts {
  const { people, results } = input;
  const totals = new Int32Array(people.length);
  const leadersAt = new Map<number, Leaders>();
  people.forEach((_, person) => {
    for (const [competition, solves] of solvesByCompetition(input, person)) {
      totals[person] += solves;
      const leaders = leadersAt.get(competition);
      if (!leaders || solves > leaders.solves) leadersAt.set(competition, { solves, people: 1 });
      else if (solves === leaders.solves) leaders.people++;
    }
  });

  const compatriots: number[][] = input.countries.map(() => []);
  for (const person of new Set(results.person)) compatriots[people[person].country].push(person);
  for (const list of compatriots) list.sort((a, b) => totals[b] - totals[a] || a - b);

  function inCountry(person: number): SolveCounts["country"] {
    const list = compatriots[people[person].country];
    const first = list.slice(0, LAST_PLACE_IN_COUNTRY);
    const place = first.findIndex((other) => totals[other] === totals[person]) + 1;
    const isHigh = place > 0 && place * 2 <= list.length;
    if (list.length < FEWEST_IN_COUNTRY || !isHigh) return null;
    return {
      place,
      of: list.length,
      top: list.slice(0, LONGEST_TOP).map((other) => ({
        id: people[other].id,
        name: people[other].name,
        solves: totals[other],
      })),
    };
  }

  return (person, visited) => {
    const counts = [...solvesByCompetition(input, person)]
      .map(([competition, solves]) => ({ competition, solves }))
      .sort((a, b) => b.solves - a.solves || a.competition - b.competition);
    const inDocument = ({ competition, solves }: { competition: number; solves: number }) => ({
      competition: visited.indexOf(competition),
      solves,
    });
    return {
      busiest: counts.length > 0 ? inDocument(counts[0]) : null,
      most_at: counts.flatMap((count) => {
        const leaders = leadersAt.get(count.competition)!;
        const sharing = leaders.people - 1;
        if (count.solves < leaders.solves || sharing > MOST_SHARING) return [];
        return [{ ...inDocument(count), sharing }];
      }),
      country: inCountry(person),
    };
  };
}

/** The person's solves at each competition where they did any. A DNF is one, a DNS is not. */
function solvesByCompetition(
  { results, rowsOf }: WrappedInput,
  person: number
): Map<number, number> {
  const counts = new Map<number, number>();
  for (const row of rowsOf(person)) {
    let solves = 0;
    for (let i = results.attemptStart[row]; i < results.attemptStart[row + 1]; i++) {
      if (results.attempts[i] === DNF || results.attempts[i] > 0) solves++;
    }
    if (solves === 0) continue;
    const { competition } = results.rounds[results.round[row]];
    counts.set(competition, (counts.get(competition) ?? 0) + solves);
  }
  return counts;
}
