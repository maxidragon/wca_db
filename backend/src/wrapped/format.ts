/**
 * The JSON document stored for one person and year, which the page is drawn from.
 *
 * Times are in centiseconds, averages of Fewest Moves in hundredths of a move and Multi-Blind
 * in the export's own encoding, as everywhere in the export. An attempt of -1 is a DNF and -2
 * a DNS. `competition` is an index into `competitions`. A part of the page without enough data
 * is null, so the page never has to decide that itself.
 */

export interface WrappedDocument {
  person: { id: string; name: string; country: string; iso2: string };
  year: number;
  /** Nobody can have a new place or a new face in a year when everything is new. */
  first_year: boolean;
  competitions: Stop[];
  totals: Totals;
  /** Events of the year, the one with the most solves first. */
  events: EventTotal[];
  records: Records;
  best: BestSolve | null;
  people: People | null;
  misses: Misses;
  ranks: Ranks;
  oddities: Oddities;
  solves: SolveCounts;
  /** Null in a year without a podium at a national championship. */
  nationals: Nationals | null;
  season: Season;
  delegated: Staffed | null;
  organized: Staffed | null;
}

export interface Stop {
  id: string;
  name: string;
  city: string;
  country: string;
  iso2: string;
  start: string;
  end: string;
  lat: number | null;
  lon: number | null;
  new_place: boolean;
  new_country: boolean;
  /** Everybody with a result there, the person included. */
  competitors: number;
  /** Personal records set there. */
  records: number;
  /** The best place in a final, over both rounds when the final is linked to another round. */
  final: { event: string; place: number } | null;
}

export interface Totals {
  rounds: number;
  solves: number;
  dnfs: number;
  finals: number;
  podiums: number;
  /** Centiseconds of every solve that has a time, Multi-Blind attempts included. */
  time: number;
}

export interface EventTotal {
  event: string;
  solves: number;
  /** First, second and third places in finals. */
  podiums: [number, number, number];
}

export interface Records {
  count: number;
  events: { event: string; single: Improvement | null; average: Improvement | null }[];
  /** The longest run of competitions with a record each. */
  run: { first: number; last: number } | null;
}

export interface Improvement {
  /** Null when there was no result before the year. */
  before: number | null;
  now: number;
  count: number;
  competition: number;
  /** The round time `now` was the first to be under. */
  barrier: number | null;
}

export interface RoundReference {
  competition: number;
  event: string;
  round: number;
  final: boolean;
}

/** The attempts of one event in the order they were made, thinned out when there are many. */
export interface SolveList {
  total: number;
  values: number[];
  /** Indices into `values` of the solves the page is about. */
  marked: number[];
}

export interface BestSolve extends RoundReference {
  value: number;
  /** From 1. */
  attempt: number;
  attempts: number[];
  average: number;
  place: number;
  of: number;
  /**
   * The scramble of this attempt in every group. The export does not say which group a
   * competitor was in, so only a single one is known to be theirs.
   */
  scrambles: string[];
  /** Everybody's time on the scramble, when there was one for all: the first, last and nearest. */
  field: { place: number; of: number; times: FieldTime[] } | null;
  solves: SolveList;
  under: UnderBarrier | null;
  rolling: Rolling[];
}

export interface UnderBarrier {
  limit: number;
  count: number;
  of: number;
  last_year_count: number;
  last_year_of: number;
}

export interface FieldTime {
  id: string;
  name: string;
  place: number;
  value: number;
}

export interface Rolling {
  size: number;
  value: number;
  first: number;
  last: number;
  last_year: number | null;
}

export interface People {
  met: number;
  /** Not met at any competition of an earlier year. */
  new: number;
  /** Up to five people met at three competitions or more, the most often met first; often empty. */
  together: Companion[];
  /** The best podium shared with the first of `together`, the latest one when several are as good. */
  podium: SharedPodium | null;
  /** The first of `rivals`. */
  hardest: Rival | null;
  /** Up to five people who finished ahead in most of the rounds shared, the hardest first. */
  rivals: Rival[];
}

/** Null for any other gender and for an unknown one. */
export type Gender = "m" | "f" | null;

export interface Rival {
  id: string;
  name: string;
  gender: Gender;
  rounds: number;
  behind: number;
}

export interface SharedPodium {
  competition: number;
  event: string;
  /** Everybody on it, in order of place. A shared place is there more than once. */
  places: { id: string; name: string; place: number }[];
}

export interface Companion {
  id: string;
  name: string;
  gender: Gender;
  competitions: number;
  rounds: number;
  /** Rounds the person finished ahead or behind; the rest were shared places. */
  ahead: number;
  behind: number;
  podiums: number;
}

export interface Misses {
  /** The closest one in each event, closest first. */
  closest: Miss[];
  fourth_places: number;
  win: NarrowWin | null;
  advance: NarrowAdvance | null;
  climb: { competition: number; event: string; from: number; to: number } | null;
}

export interface Miss extends RoundReference {
  average: number;
  place: number;
  /** The last place that made it (2 in a final with a tie for second), and its average. A gap of 0 was decided by the best solve. */
  cut: number;
  cut_average: number;
  gap: number;
  /** Results around the cut, in order of place. */
  rows: { id: string; name: string; gender: Gender; place: number; average: number }[];
}

export interface NarrowWin extends RoundReference {
  average: number;
  gap: number;
  other: string;
}

export interface NarrowAdvance extends NarrowWin {
  place: number;
  cut: number;
  other_place: number;
}

export interface Ranks {
  results: Rank[];
  /** An event in which nobody of the country was faster in one week, Monday to Sunday. */
  week: { competition: number; event: string; value: number; of: number } | null;
  world_records: {
    competition: number;
    event: string;
    type: "single" | "average";
    value: number;
    name: string;
  }[];
  /** The person's own national, continental and world records, by competition. */
  own_records: OwnRecord[];
}

export interface OwnRecord {
  competition: number;
  event: string;
  type: "single" | "average";
  value: number;
  /** "NR", "WR", or the mark of the continent: "AfR", "AsR", "ER", "NAR", "OcR" or "SAR". */
  mark: string;
}

/** Counts of solves against those of others. */
export interface SolveCounts {
  /** The competition with the person's most solves, the first one when several had as many. */
  busiest: { competition: number; solves: number } | null;
  /**
   * Competitions where nobody did more solves, most solves first. `sharing` others did as many;
   * with more than two of them it is left out.
   */
  most_at: { competition: number; solves: number; sharing: number }[];
  /**
   * The place among everybody of the country who competed in the year, by solves. Null after the
   * tenth place, in the lower half, or with fewer than five people. `top` has up to five people,
   * the person only when among them.
   */
  country: {
    place: number;
    of: number;
    top: { id: string; name: string; solves: number }[];
  } | null;
}

/** Podiums at championships of the person's country, among its citizens only. */
export interface Nationals {
  /** In date order, the best place first within a competition. */
  podiums: { competition: number; event: string; place: number }[];
  /** Podiums at nationals of earlier years. */
  earlier: number;
}

export interface Rank {
  event: string;
  type: "single" | "average";
  world: { before: number | null; now: number };
  country: { before: number | null; now: number };
}

export interface Oddities {
  repeated: {
    event: string;
    value: number;
    count: number;
    competitions: number[];
    solves: SolveList;
  } | null;
  tightest: (RoundReference & { attempts: number[]; average: number }) | null;
  /** The fastest solve that was not the fastest of its average of five. */
  counting: (RoundReference & { value: number }) | null;
  /** How often each of the five attempts was the best of its round. */
  best_attempts: number[] | null;
}

export interface Season {
  km: number;
  longest_break: { weeks: number; after: number; before: number } | null;
}

/** Competitions somebody delegated or organized, and with whom. */
export interface Staffed {
  competitions: {
    id: string;
    name: string;
    city: string;
    country: string;
    iso2: string;
    start: string;
    with: string[];
  }[];
  with: { id: string; name: string; competitions: number }[];
}
