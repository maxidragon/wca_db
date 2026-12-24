/**
 * The arithmetic behind a wrapped year, free of the database so each rule can be tested on
 * its own. Results are in the export's units: centiseconds, -1 for a DNF, -2 for a DNS.
 */

export const DNF = -1;
export const DNS = -2;

/** Results of these events are encoded or counted in moves, so no time arithmetic applies. */
const NOT_TIMED = new Set(["333fm", "333mbf", "333mbo"]);

export function isTimed(eventId: string): boolean {
  return !NOT_TIMED.has(eventId);
}

/** Stands in a Multi-Blind result for a time nobody wrote down. */
const UNKNOWN_SECONDS = 99_999;

/** Centiseconds a successful attempt took, or null when its result does not tell. */
export function timeTaken(eventId: string, value: number): number | null {
  if (eventId !== "333mbf") return isTimed(eventId) ? value : null;
  // 0DDTTTTTMM: 99 minus the points, the seconds, the cubes missed.
  const seconds = Math.floor(value / 100) % 100_000;
  return seconds === UNKNOWN_SECONDS ? null : seconds * 100;
}

const SLOWEST = Number.MAX_SAFE_INTEGER;

/** A DNF sorts behind every time. */
function sortable(value: number): number {
  return value > 0 ? value : SLOWEST;
}

/**
 * The round number of centiseconds a time is under: whole seconds up to 20 s, then every 5 s
 * to a minute, 10 s to two minutes and 30 s above. 6.00 is not under 6, so it gives 7.
 */
export function barrierAbove(time: number): number {
  const step = time < 2000 ? 100 : time < 6000 ? 500 : time < 12000 ? 1000 : 3000;
  return (Math.floor(time / step) + 1) * step;
}

/** The barrier the new time is the first to be under, or null. */
export function barrierBroken(before: number | null, now: number): number | null {
  if (before === null) return null;
  const barrier = barrierAbove(now);
  return barrier < barrierAbove(before) ? barrier : null;
}

export interface RollingAverage {
  value: number;
  /** Index of the first solve of the window. */
  start: number;
}

/**
 * The best average of `size` attempts in a row. An average of 12 drops the fastest and the
 * slowest, longer ones 5% at each end. A window still holding a DNF has no average.
 */
export function bestRollingAverage(attempts: number[], size: number): RollingAverage | null {
  const trim = size === 12 ? 1 : Math.ceil(size * 0.05);
  let best: RollingAverage | null = null;
  for (let start = 0; start + size <= attempts.length; start++) {
    const counting = attempts
      .slice(start, start + size)
      .map(sortable)
      .sort((a, b) => a - b)
      .slice(trim, size - trim);
    if (counting[counting.length - 1] === SLOWEST) continue;
    const value = Math.round(counting.reduce((sum, time) => sum + time, 0) / counting.length);
    if (!best || value < best.value) best = { value, start };
  }
  return best;
}

export interface UnderBarrier {
  limit: number;
  count: number;
  of: number;
  last_year_count: number;
  last_year_of: number;
}

/** Solves under the lowest barrier beaten at least five times this year, against last year. */
export function solvesUnderBarrier(attempts: number[], lastYear: number[]): UnderBarrier | null {
  const times = attempts.filter((time) => time > 0).sort((a, b) => a - b);
  if (times.length < 5) return null;
  const limit = barrierAbove(times[4]);
  const under = (all: number[]) => all.filter((time) => time > 0 && time < limit).length;
  return {
    limit,
    count: under(attempts),
    of: attempts.length,
    last_year_count: under(lastYear),
    last_year_of: lastYear.length,
  };
}

/**
 * How often each of five attempts was the fastest of its round, or null when there are too few
 * rounds or every share is within two standard deviations of one in five.
 */
export function bestAttemptBias(counts: number[]): number[] | null {
  const rounds = counts.reduce((sum, count) => sum + count, 0);
  if (rounds < 20) return null;
  const limit = 2 * Math.sqrt((0.2 * 0.8) / rounds);
  return counts.some((count) => Math.abs(count / rounds - 0.2) > limit) ? counts : null;
}

/** The longest stretch of consecutive competitions with a record, given each one's count. */
export function longestRun(counts: number[]): { first: number; last: number } | null {
  let best: { first: number; last: number } | null = null;
  let first = 0;
  counts.forEach((count, index) => {
    if (!count) first = index + 1;
    else if (!best || index - first > best.last - best.first) best = { first, last: index };
  });
  return best;
}

/** Up to `limit` indices spread evenly over `length`, always with the `required` ones. */
export function sampleIndices(length: number, limit: number, required: number[]): number[] {
  if (length <= limit) return Array.from({ length }, (_, index) => index);
  const picked = new Set(required.slice(0, limit));
  const spread = limit - picked.size;
  for (let i = 0; i < spread; i++) picked.add(Math.floor((i * length) / spread));
  return [...picked].sort((a, b) => a - b);
}

export interface Point {
  lat: number;
  lon: number;
}

/** Great-circle distance in kilometres. */
export function distanceKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

/** Weeks counted from Monday to Sunday. 1970-01-01, day 0, was a Thursday. */
export function weekNumber(date: string): number {
  return Math.floor((dayNumber(date) + 3) / 7);
}

/** How many of the ascending `values` are smaller than `value`: a rank is one more. */
export function countSmaller(values: Int32Array, value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}
