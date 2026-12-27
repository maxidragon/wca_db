import type { StaffedCompetition } from "../PersonPage/types";

export interface ComparedBest {
  result: number;
  /** Null within a timeframe: the ranks are today's. */
  world_rank: number | null;
  continent_rank: number | null;
  country_rank: number | null;
}

export type TitleScope = "world" | "continental" | "national" | "other";

export interface ComparedTitle {
  competition_id: string;
  competition_name: string;
  start_date: string;
  event_id: string;
  event_name: string;
  scope: TitleScope;
  championship: string;
}

export interface ComparedTotals {
  competitions: number;
  countries: number;
  events: number;
  solves: number;
  attempts: number;
  gold: number;
  silver: number;
  bronze: number;
  rounds: number;
  rounds_won: number;
  world_records: number;
  continental_records: number;
  national_records: number;
  personal_records: number;
  longest_personal_record_streak: number;
  championship_podiums: number;
  delegated: number;
  organized: number;
}

export interface ComparedPerson {
  wca_id: string;
  name: string;
  country_name: string;
  totals: ComparedTotals;
  bests: { event_id: string; single: ComparedBest | null; average: ComparedBest | null }[];
  titles: ComparedTitle[];
}

export interface Meetings {
  rounds: number;
  wins1: number;
  wins2: number;
}

export interface HeadToHead extends Meetings {
  wca_id1: string;
  wca_id2: string;
  competitions: number;
  events: ({ event_id: string } & Meetings)[];
}

export interface ComparedCompetition {
  id: string;
  name: string;
  start_date: string;
}

export interface ComparedRound {
  round_id: number;
  event_id: string;
  round_type_id: string;
  linked: boolean;
  results: { wca_id: string; place: number | null; best: number; average: number }[];
}

export interface Comparison {
  competitions: ComparedCompetition[];
  podiums: {
    competition_id: string;
    competition_name: string;
    start_date: string;
    event_id: string;
    event_name: string;
    places: number[];
  }[];
  delegated: StaffedCompetition[];
  organized: StaffedCompetition[];
  from: string | null;
  to: string | null;
  event: string | null;
  events: { id: string; name: string }[];
  persons: ComparedPerson[];
  head_to_head: HeadToHead[];
}
