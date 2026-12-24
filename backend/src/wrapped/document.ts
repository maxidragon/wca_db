/** Puts one person's year together from the loaded results. */
import { StaffRole } from "../relations";
import { Grouped } from "./data";
import { indexByPerson, LoadedYear, WrappedInput } from "./input";
import { Improvement, Records, Season, Staffed, Stop, WrappedDocument } from "./format";
import { nationalsOf } from "./nationals";
import { createMisses } from "./rounds";
import { attendeesOf, createPeople } from "./people";
import { createRanks } from "./ranks";
import { createSolveCounts } from "./solve_counts";
import {
  bestSolveOf,
  describeBestSolve,
  eventTotalsOf,
  mainEventOf,
  odditiesOf,
  PersonYear,
  readPersonYear,
  scrambleKey,
  totalsOf,
} from "./solves";
import { barrierBroken, dayNumber, distanceKm, isTimed, longestRun, Point } from "./stats";

const FEWEST_COMPETITIONS_IN_RUN = 3;
/** The export spells one city in several ways, so a new place is told by distance. */
const NEW_PLACE_KM = 10;
const SHORTEST_BREAK_DAYS = 28;

export interface WrappedBuilder {
  /** Everybody with a page: who competed, delegated or organized. */
  people: number[];
  /** The event last year's solves are compared in, by person, -1 without one. */
  mainEvents: Int32Array;
  /** Round and attempt of every best solve, see `scrambleKey`. */
  scramblesNeeded: Set<string>;
  build(
    person: number,
    scrambles: Map<string, string[]>,
    lastYear: Map<number, number[]>
  ): WrappedDocument;
}

export function createWrappedBuilder(
  loaded: LoadedYear,
  staff: Record<StaffRole, Map<number, number[]>>
): WrappedBuilder {
  const input = indexByPerson(loaded);
  const { people, competitions, results } = input;
  const missesOf = createMisses(input);
  const attendees = attendeesOf(input);
  const peopleOf = createPeople(input, attendees);
  const ranksOf = createRanks(input);
  const solveCountsOf = createSolveCounts(input);
  const delegatedOf = createStaffed(input, staff.delegated);
  const organizedOf = createStaffed(input, staff.organized);

  const pages = people
    .map((_, person) => person)
    .filter(
      (person) => input.rowsOf(person).length > 0 || delegatedOf(person) || organizedOf(person)
    );
  const mainEvents = new Int32Array(people.length).fill(-1);
  const scramblesNeeded = new Set<string>();
  for (const person of pages) {
    const year = readPersonYear(input, person, visitedBy(input, person));
    mainEvents[person] = mainEventOf(input, year);
    const best = bestSolveOf(input, year);
    if (!best) continue;
    const round = results.rounds[results.round[year.rows[best.row]]];
    // Head-to-head rounds have many attempts a set, which the scrambles do not number alike.
    if (round.format !== "h") scramblesNeeded.add(scrambleKey(round.id, best.attempt));
  }

  return {
    people: pages,
    mainEvents,
    scramblesNeeded,
    build(person, scrambles, lastYear) {
      const visited = visitedBy(input, person);
      const year = readPersonYear(input, person, visited);
      const earlier = earlierOf(input, person);
      const { records, perCompetition } = recordsOf(input, year, visited.length);
      const { id, name, country } = people[person];
      return {
        person: {
          id,
          name,
          country: input.countries[country].name,
          iso2: input.countries[country].iso2,
        },
        year: input.year,
        first_year: visited.length > 0 && earlier.length === 0,
        competitions: stopsOf(input, year, { visited, earlier, records: perCompetition, attendees }),
        totals: totalsOf(input, year),
        events: eventTotalsOf(input, year),
        records,
        best: describeBestSolve(input, year, scrambles, lastYear.get(person) ?? []),
        people: peopleOf(person, visited, year.rows),
        misses: missesOf(year.rows, year.references),
        ranks: ranksOf(person, visited, year.rows, year.eventOrder),
        oddities: odditiesOf(input, year),
        solves: solveCountsOf(person, visited),
        nationals: nationalsOf(input.nationalPodiums.get(person) ?? [], visited, input.events),
        season: seasonOf(visited.map((index) => competitions[index])),
        delegated: delegatedOf(person),
        organized: organizedOf(person),
      };
    },
  };
}

/** The person's competitions of the year, each once, in date order. */
function visitedBy({ results, rowsOf }: WrappedInput, person: number): number[] {
  const visited: number[] = [];
  for (const row of rowsOf(person)) {
    const { competition } = results.rounds[results.round[row]];
    if (visited[visited.length - 1] !== competition) visited.push(competition);
  }
  return visited;
}

function earlierOf({ careers }: WrappedInput, person: number): Int32Array {
  const { start, items } = careers.earlierCompetitions;
  return items.subarray(start[person], start[person + 1]);
}

/**
 * Walks through the person's results in the order they were set. As on the WCA site, equalling
 * a record is a record too, and so is a first result.
 */
function recordsOf(
  input: WrappedInput,
  year: PersonYear,
  competitionCount: number
): { records: Records; perCompetition: number[] } {
  const { results, events, careers } = input;
  const perCompetition = new Array<number>(competitionCount).fill(0);
  const improvementIn = (event: number, type: "single" | "average"): Improvement | null => {
    const before = careers.before[type][event][year.person] || null;
    const values = type === "single" ? results.best : results.average;
    let improvement: Improvement | null = null;
    year.rows.forEach((row, i) => {
      if (results.rounds[results.round[row]].event !== event || values[row] <= 0) return;
      const record = improvement?.now ?? before;
      if (record !== null && values[row] > record) return;
      const { competition } = year.references[i];
      improvement = {
        before,
        now: values[row],
        count: (improvement?.count ?? 0) + 1,
        competition,
        barrier: isTimed(events[event]) ? barrierBroken(before, values[row]) : null,
      };
      perCompetition[competition]++;
    });
    return improvement;
  };
  const improved = year.eventOrder
    .map((event) => ({
      event: events[event],
      single: improvementIn(event, "single"),
      average: improvementIn(event, "average"),
    }))
    .filter(({ single, average }) => single || average);
  const run = longestRun(perCompetition);
  return {
    records: {
      count: perCompetition.reduce((sum, count) => sum + count, 0),
      events: improved,
      run: run && run.last - run.first + 1 >= FEWEST_COMPETITIONS_IN_RUN ? run : null,
    },
    perCompetition,
  };
}

interface StopContext {
  visited: number[];
  earlier: Int32Array;
  /** Personal records at each of `visited`. */
  records: number[];
  attendees: Grouped;
}

function stopsOf(
  input: WrappedInput,
  year: PersonYear,
  { visited, earlier, records, attendees }: StopContext
): Stop[] {
  const { competitions, results, events } = input;
  const places: Point[] = [];
  const countries = new Set<string>();
  const remember = (index: number) => {
    const { point, countryId } = competitions[index];
    if (!point) return;
    places.push(point);
    countries.add(countryId);
  };
  earlier.forEach(remember);

  const finals = visited.map((): { event: number; place: number } | null => null);
  year.rows.forEach((row, i) => {
    const place = results.finalPlace[row];
    if (place <= 0) return;
    const { event } = results.rounds[results.round[row]];
    const { competition } = year.references[i];
    const best = finals[competition];
    if (!best || place < best.place) finals[competition] = { event, place };
  });

  return visited.map((index, i) => {
    const { point, countryId, ...competition } = competitions[index];
    const isNewPlace = !!point && places.every((place) => distanceKm(place, point) > NEW_PLACE_KM);
    const isNewCountry = !!point && !countries.has(countryId);
    remember(index);
    const final = finals[i];
    return {
      id: competition.id,
      name: competition.name,
      city: competition.city,
      country: competition.countryName,
      iso2: competition.iso2,
      start: competition.start,
      end: competition.end,
      lat: point?.lat ?? null,
      lon: point?.lon ?? null,
      new_place: isNewPlace,
      new_country: isNewCountry,
      competitors: attendees.start[index + 1] - attendees.start[index],
      records: records[i],
      final: final && { event: events[final.event], place: final.place },
    };
  });
}

function seasonOf(stops: { start: string; end: string; point: Point | null }[]): Season {
  const placed = stops.flatMap(({ point }) => (point ? [point] : []));
  const km = placed.slice(1).reduce((sum, point, i) => sum + distanceKm(placed[i], point), 0);
  let longest: { days: number; before: number } | null = null;
  for (let i = 1; i < stops.length; i++) {
    const days = dayNumber(stops[i].start) - dayNumber(stops[i - 1].end);
    if (days >= SHORTEST_BREAK_DAYS && (!longest || days > longest.days)) {
      longest = { days, before: i };
    }
  }
  return {
    km: Math.round(km),
    longest_break: longest && {
      weeks: Math.floor(longest.days / 7),
      after: longest.before - 1,
      before: longest.before,
    },
  };
}

/** What each person did in one role, given who had it at each competition. */
function createStaffed(
  { people, competitions }: WrappedInput,
  staff: Map<number, number[]>
): (person: number) => Staffed | null {
  const staffedBy = new Map<number, number[]>();
  for (const competition of [...staff.keys()].sort((a, b) => a - b)) {
    for (const person of staff.get(competition)!) {
      const list = staffedBy.get(person);
      if (list) list.push(competition);
      else staffedBy.set(person, [competition]);
    }
  }

  return (person) => {
    const staffed = staffedBy.get(person);
    if (!staffed) return null;
    const shared = new Map<number, { count: number; last: number }>();
    const list = staffed.map((index) => {
      const others = staff.get(index)!.filter((other) => other !== person);
      for (const other of others) {
        shared.set(other, { count: (shared.get(other)?.count ?? 0) + 1, last: index });
      }
      const { id, name, city, countryName, iso2, start } = competitions[index];
      return {
        id,
        name,
        city,
        country: countryName,
        iso2,
        start,
        with: others.map((other) => people[other].name),
      };
    });
    return {
      competitions: list,
      with: [...shared]
        .sort(([a, x], [b, y]) => y.count - x.count || y.last - x.last || a - b)
        .map(([other, { count }]) => ({
          id: people[other].id,
          name: people[other].name,
          competitions: count,
        })),
    };
  };
}
