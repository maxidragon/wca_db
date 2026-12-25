import { createInterface } from "node:readline";
import { openedYear, openUsageStore, type Open } from "./wrapped_usage";

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** The time, request and status of a line in the "combined" log format. Nothing else is read. */
const LINE_RE =
  /\[(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})\] "([A-Z]+) (\S+)[^"]*" (\d{3}) /;

/** The year a line of the web server's log says was opened, and when, or null. */
export function openInLogLine(line: string): (Open & { at: number }) | null {
  const match = LINE_RE.exec(line);
  if (!match) return null;
  const [, day, monthName, year, time, zoneHours, zoneMinutes, method, url, status] = match;
  const open = openedYear(method, url, Number(status));
  if (!open) return null;
  const month = String(MONTHS.indexOf(monthName) + 1).padStart(2, "0");
  const at = Date.parse(`${year}-${month}-${day}T${time}${zoneHours}:${zoneMinutes}`);
  return Number.isNaN(at) ? null : { ...open, at };
}

/**
 * Adds the opens from before the counter existed, read from the web server's access logs on
 * standard input. See docs/wrapped.md.
 */
async function main() {
  const file = process.env.WRAPPED_USAGE_DB;
  if (!file) throw new Error("WRAPPED_USAGE_DB is not set.");
  const opens: (Open & { at: number })[] = [];
  for await (const line of createInterface({ input: process.stdin })) {
    const open = openInLogLine(line);
    if (open) opens.push(open);
  }
  if (opens.length === 0) {
    throw new Error("No opened year in the input. Is it an access log in the combined format?");
  }
  const store = openUsageStore(file);
  try {
    const imported = store.importOpens(opens);
    console.log(
      `${opens.length} opens in the logs, ${imported} of them from before the counter started.`
    );
  } finally {
    store.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
