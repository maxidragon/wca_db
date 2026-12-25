export interface Timeframe {
  from: string;
  to: string;
}

export type TimeframePreset = "all" | "this-year" | "last-year" | "12-months";

/** The presets on the day given, both ends included and empty where the timeframe is open. */
export function timeframePresets(
  today: Date,
): { value: TimeframePreset; label: string; timeframe: Timeframe }[] {
  const year = today.getFullYear();
  const monthDay = `${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  // There is a 29 February to go back to only in leap years.
  const yearAgo = `${year - 1}-${monthDay === "02-29" ? "02-28" : monthDay}`;
  return [
    { value: "all", label: "All time", timeframe: { from: "", to: "" } },
    { value: "this-year", label: "This year", timeframe: { from: `${year}-01-01`, to: "" } },
    {
      value: "last-year",
      label: "Last year",
      timeframe: { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` },
    },
    { value: "12-months", label: "Last 12 months", timeframe: { from: yearAgo, to: "" } },
  ];
}
