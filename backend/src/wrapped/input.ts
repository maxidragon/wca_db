import {
  Careers,
  Country,
  Competition,
  Grouped,
  groupBy,
  Person,
  YearResults,
} from "./data";
import { NationalPodium } from "./nationals";

/** Everything loaded for one year. People, events and competitions are referred to by index. */
export interface LoadedYear {
  year: number;
  countries: Country[];
  people: Person[];
  events: string[];
  competitions: Competition[];
  results: YearResults;
  careers: Careers;
  /** By person, over the whole career and in its order. */
  nationalPodiums: Map<number, NationalPodium[]>;
}

export interface WrappedInput extends LoadedYear {
  rowsByPerson: Grouped;
  /** One person's results of the year by competition date, event and round. */
  rowsOf(person: number): Int32Array;
}

export function indexByPerson(loaded: LoadedYear): WrappedInput {
  const { person } = loaded.results;
  const rowsByPerson = groupBy(
    person,
    Int32Array.from({ length: person.length }, (_, row) => row),
    loaded.people.length
  );
  return {
    ...loaded,
    rowsByPerson,
    rowsOf: (index) =>
      rowsByPerson.items.subarray(rowsByPerson.start[index], rowsByPerson.start[index + 1]),
  };
}
