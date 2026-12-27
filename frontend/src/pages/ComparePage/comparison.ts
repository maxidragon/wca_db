import type { Comparison } from "./types";

export function comparisonQuery(ids: string, { from, to, event }: Pick<Comparison, "from" | "to" | "event">) {
  const params = new URLSearchParams({ ids });
  for (const [key, value] of Object.entries({ from, to, event }))
    if (value) params.set(key, value);
  return params.toString();
}

/** Which values are the best of the row. None when everybody has the same. */
export function leaders(values: (number | null)[], lowest = false): boolean[] {
  const known = values.filter((value) => value !== null);
  if (known.length === 0) return values.map(() => false);
  const best = lowest ? Math.min(...known) : Math.max(...known);
  if (values.every((value) => value === best)) return values.map(() => false);
  return values.map((value) => value === best);
}
