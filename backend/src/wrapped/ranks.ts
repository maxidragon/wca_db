/** World and country ranks by the end of last year and now, the fastest of each week, and records. */
import { WrappedInput } from "./input";
import { RegionalRecord } from "./data";
import { OwnRecord, Rank, Ranks } from "./format";
import { countSmaller, weekNumber } from "./stats";

type ResultType = "single" | "average";
const TYPES: ResultType[] = ["single", "average"];

/** With fewer people than this, being the fastest of a week says little. */
const FEWEST_IN_WEEK = 5;

interface Table {
  world: Int32Array;
  countries: Int32Array[];
}

export function createRanks(input: WrappedInput) {
  const { results, people, events, careers, competitions } = input;
  const countryCount = input.countries.length;
  const tables = (["before", "now"] as const).map((moment) =>
    TYPES.map((type) =>
      careers[moment][type].map((bests) => sortByRegion(bests, input, countryCount))
    )
  );
  const [tablesBefore, tablesNow] = tables;

  function rankOf(event: number, typeIndex: number, person: number): Rank | null {
    const type = TYPES[typeIndex];
    const now = careers.now[type][event][person];
    if (!now) return null;
    const before = careers.before[type][event][person];
    const { country } = people[person];
    const place = (sorted: Int32Array, value: number) =>
      value ? countSmaller(sorted, value) + 1 : null;
    const last = tablesBefore[typeIndex][event];
    const current = tablesNow[typeIndex][event];
    return {
      event: events[event],
      type,
      world: { before: place(last.world, before), now: countSmaller(current.world, now) + 1 },
      country: {
        before: place(last.countries[country], before),
        now: countSmaller(current.countries[country], now) + 1,
      },
    };
  }

  // Only weeks that lie in the year whole: the rest of the others was not loaded.
  const firstWeek = weekNumber(`${input.year - 1}-12-31`) + 1;
  const weeks = weekNumber(`${input.year + 1}-01-01`) - firstWeek;
  const weekOf = competitions.map(({ start }) => weekNumber(start) - firstWeek);
  const slot = (week: number, country: number, event: number) =>
    (week * countryCount + country) * events.length + event;
  const fastest = new Int32Array(weeks * countryCount * events.length);
  const entrants = new Int32Array(fastest.length);

  /** The person's best single in each week and event, as the row it was set in. */
  function weeklyBests(person: number, rows: Int32Array): Map<number, number> {
    const bests = new Map<number, number>();
    for (const row of rows) {
      if (results.best[row] <= 0) continue;
      const round = results.rounds[results.round[row]];
      const week = weekOf[round.competition];
      if (week < 0 || week >= weeks) continue;
      const key = slot(week, people[person].country, round.event);
      const other = bests.get(key);
      if (other === undefined || results.best[row] < results.best[other]) bests.set(key, row);
    }
    return bests;
  }

  input.rowsByPerson.start.forEach((_, person) => {
    if (person === people.length) return;
    for (const [key, row] of weeklyBests(person, input.rowsOf(person))) {
      entrants[key]++;
      if (!fastest[key] || results.best[row] < fastest[key]) fastest[key] = results.best[row];
    }
  });

  function weekOfPerson(person: number, rows: Int32Array): { row: number; of: number } | null {
    let found: { row: number; of: number } | null = null;
    for (const [key, row] of weeklyBests(person, rows)) {
      if (results.best[row] !== fastest[key] || entrants[key] < FEWEST_IN_WEEK) continue;
      if (!found || entrants[key] > found.of) found = { row, of: entrants[key] };
    }
    return found;
  }

  const recordsAt = new Map<number, RegionalRecord[]>();
  for (const record of results.regionalRecords) {
    const { competition } = results.rounds[results.round[record.row]];
    recordsAt.set(competition, [...(recordsAt.get(competition) ?? []), record]);
  }

  function describeRecord({ row, type }: RegionalRecord) {
    return {
      event: events[results.rounds[results.round[row]].event],
      type,
      value: type === "single" ? results.best[row] : results.average[row],
    };
  }

  /** `eventOrder` lists the person's events of the year, `visited` their competitions. */
  return (person: number, visited: number[], rows: Int32Array, eventOrder: number[]): Ranks => {
    const week = weekOfPerson(person, rows);
    const weekRound = week && results.rounds[results.round[week.row]];
    return {
      results: eventOrder.flatMap((event) =>
        TYPES.map((_, type) => rankOf(event, type, person)).filter((rank) => rank !== null)
      ) as Rank[],
      week:
        week && weekRound
          ? {
              competition: visited.indexOf(weekRound.competition),
              event: events[weekRound.event],
              value: results.best[week.row],
              of: week.of,
            }
          : null,
      world_records: visited.flatMap((competition, index) =>
        (recordsAt.get(competition) ?? [])
          .filter(({ row, mark }) => mark === "WR" && results.person[row] !== person)
          .map((record) => ({
            competition: index,
            ...describeRecord(record),
            name: people[results.person[record.row]].name,
          }))
      ),
      own_records: visited.flatMap((competition, index) =>
        (recordsAt.get(competition) ?? [])
          .filter(({ row }) => results.person[row] === person)
          .map((record): OwnRecord => ({
            competition: index,
            ...describeRecord(record),
            mark: record.mark,
          }))
      ),
    };
  };
}

function sortByRegion(bests: Int32Array, { people }: WrappedInput, countryCount: number): Table {
  const byCountry: number[][] = Array.from({ length: countryCount }, () => []);
  bests.forEach((value, person) => {
    if (value) byCountry[people[person].country].push(value);
  });
  return {
    world: bests.filter((value) => value > 0).sort(),
    countries: byCountry.map((values) => Int32Array.from(values).sort()),
  };
}
