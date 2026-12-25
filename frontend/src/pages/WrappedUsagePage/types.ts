export interface Count {
  /** Different WCA IDs whose year was opened. */
  people: number;
  opens: number;
}

export type HourCount = { start: string } & Count;

export interface Usage {
  since: string | null;
  total: Count;
  today: Count;
  this_hour: Count;
  hours: HourCount[];
  days: ({ date: string } & Count)[];
  years: ({ year: number } & Count)[];
}
