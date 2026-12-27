import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { BUSY_TIMEOUT_MS, dayIn, HOUR_MS, type Count, type UsageSummary } from "./wrapped_usage";

/** What the hourly chart can show. */
const HOURS_LISTED = 7 * 24;
const DAYS_LISTED = 30;

const startOf = (hour: number) => new Date(hour * HOUR_MS).toISOString();

const withoutDate = (count: Count | undefined): Count => ({
  people: count?.people ?? 0,
  opens: count?.opens ?? 0,
});

function summary(db: DatabaseSync, timeZone: string, now: number): UsageSummary {
  const countBetween = db.prepare(
    `SELECT COUNT(DISTINCT person_id) AS people, COALESCE(SUM(opens), 0) AS opens
     FROM opens WHERE hour >= ? AND hour < ?`
  );
  const byHour = db.prepare(
    `SELECT hour, COUNT(DISTINCT person_id) AS people, SUM(opens) AS opens
     FROM opens WHERE hour >= ? GROUP BY hour ORDER BY hour`
  );
  const byYear = db.prepare(
    `SELECT year, COUNT(DISTINCT person_id) AS people, SUM(opens) AS opens
     FROM opens GROUP BY year ORDER BY year DESC`
  );
  const hoursSince = db.prepare("SELECT DISTINCT hour FROM opens WHERE hour >= ? ORDER BY hour");
  const firstHour = db.prepare("SELECT MIN(hour) AS hour FROM opens");
  const between = (from: number, to: number) => {
    const { people, opens } = countBetween.get(from, to) as unknown as Count;
    return { people, opens };
  };

  const dayOf = dayIn(timeZone);
  const hour = Math.floor(now / HOUR_MS);
  const today = dayOf(now);
  const first = (firstHour.get() as { hour: number | null }).hour;

  // The hours of a day follow one another, so its first and last one say where it is.
  const days = new Map<string, { from: number; to: number }>();
  const oldest = hour - DAYS_LISTED * 24;
  const partialDay = dayOf(oldest * HOUR_MS);
  for (const { hour } of hoursSince.all(oldest) as { hour: number }[]) {
    const date = dayOf(hour * HOUR_MS);
    // Reached only in part.
    if (date === partialDay) continue;
    const day = days.get(date);
    if (day) day.to = hour + 1;
    else days.set(date, { from: hour, to: hour + 1 });
  }
  const counted = [...days]
    .map(([date, { from, to }]) => ({ date, ...between(from, to) }))
    .reverse();

  return {
    since: first === null ? null : startOf(first),
    total: between(0, Number.MAX_SAFE_INTEGER),
    today: withoutDate(counted.find(({ date }) => date === today)),
    this_hour: between(hour, hour + 1),
    hours: (byHour.all(hour - HOURS_LISTED + 1) as unknown as ({ hour: number } & Count)[]).map(
      ({ hour, people, opens }) => ({ start: startOf(hour), people, opens })
    ),
    days: counted,
    years: (byYear.all() as unknown as ({ year: number } & Count)[]).map(
      ({ year, people, opens }) => ({ year, people, opens })
    ),
  };
}

// All counts see one WAL snapshot, even if an open or a log import commits mid-report.
const { file, timeZone, now } = workerData;
const db = new DatabaseSync(file, { readOnly: true });
try {
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; BEGIN`);
  const result = summary(db, timeZone, now);
  db.exec("COMMIT");
  parentPort!.postMessage(result);
} finally {
  db.close();
}
