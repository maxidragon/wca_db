import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { DatabaseSync } from "node:sqlite";
import { WRAPPED_YEARS } from "./wrapped/years";

const HOUR_MS = 3_600_000;
/** How long another process may hold the file before a write gives up: it blocks every request. */
const BUSY_TIMEOUT_MS = 500;
/** What the hourly chart can show. */
const HOURS_LISTED = 7 * 24;
const DAYS_LISTED = 30;

const OPEN_PATH_RE = /\/api\/wrapped\/(\d{4}[A-Z]{4}\d{2})\/(\d{4})\/?(?:\?.*)?$/i;

export interface Open {
  personId: string;
  year: number;
}

/**
 * The year somebody opened with a request, or null when it opened none. The live counter and the
 * import from the web server's logs both ask this, so that they count the same thing.
 */
export function openedYear(method: string, url: string, status: number): Open | null {
  if (method !== "GET" || (status !== 200 && status !== 304)) return null;
  const match = OPEN_PATH_RE.exec(url);
  if (!match || !WRAPPED_YEARS.includes(Number(match[2]))) return null;
  return { personId: match[1].toUpperCase(), year: Number(match[2]) };
}

interface Count {
  /** Different WCA IDs whose year was opened. */
  people: number;
  opens: number;
}

export interface UsageSummary {
  /** The first hour with an open in it, or null before there is one. */
  since: string | null;
  total: Count;
  today: Count;
  this_hour: Count;
  /** The last seven days, oldest first, without the hours nobody opened anything in. */
  hours: ({ start: string } & Count)[];
  /** The last thirty days with an open in them, newest first, in the time zone asked for. */
  days: ({ date: string } & Count)[];
  /** By the year that was opened, newest first. */
  years: ({ year: number } & Count)[];
}

export interface UsageStore {
  record(open: Open, at?: number): void;
  /** Adds what the logs hold from before the counter started. Safe to repeat. */
  importOpens(opens: Iterable<Open & { at: number }>): number;
  summary(timeZone: string, now?: number): UsageSummary;
  /** When the counter started, or null when the backend has not run with this file yet. */
  liveSince(): number | null;
  close(): void;
}

/**
 * The opens, in an SQLite file of their own: the import replaces every table of the main database
 * each night, and the Query Tool lets anybody who is logged in read that one.
 *
 * `live` is for the backend itself, and notes when it started to count.
 */
export function openUsageStore(file: string, { live = false, now = Date.now() } = {}): UsageStore {
  // Loaded here, not above: Node before 22.13 does not have it, and only the counter needs it.
  const sqlite = require("node:sqlite") as typeof import("node:sqlite");
  const db: DatabaseSync = new sqlite.DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS opens (
      hour INTEGER NOT NULL,
      person_id TEXT NOT NULL,
      year INTEGER NOT NULL,
      imported INTEGER NOT NULL,
      opens INTEGER NOT NULL,
      PRIMARY KEY (hour, person_id, year, imported)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS live_since (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      at INTEGER NOT NULL
    );
  `);
  if (live) db.prepare("INSERT OR IGNORE INTO live_since VALUES (1, ?)").run(now);

  const addLive = db.prepare(
    `INSERT INTO opens (hour, person_id, year, imported, opens) VALUES (?, ?, ?, 0, 1)
     ON CONFLICT DO UPDATE SET opens = opens + 1`
  );
  // The larger count stays, so neither a repeated import nor one of logs that have since been
  // rotated away in part changes what an earlier one found.
  const addImported = db.prepare(
    `INSERT INTO opens (hour, person_id, year, imported, opens) VALUES (?, ?, ?, 1, ?)
     ON CONFLICT DO UPDATE SET opens = MAX(opens, excluded.opens)`
  );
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
  const startOfLive = db.prepare("SELECT at FROM live_since");

  const between = (from: number, to: number) => {
    const { people, opens } = countBetween.get(from, to) as unknown as Count;
    return { people, opens };
  };
  const liveSince = () => (startOfLive.get() as { at: number } | undefined)?.at ?? null;

  return {
    record({ personId, year }, at = Date.now()) {
      addLive.run(Math.floor(at / HOUR_MS), personId, year);
    },

    importOpens(opens) {
      const start = liveSince();
      if (start === null) {
        throw new Error("The backend has not counted anything into this file yet. Start it first.");
      }
      // The logs give whole seconds, so the second the counter started in is left out.
      const end = Math.floor(start / 1000) * 1000;
      const counts = new Map<string, { hour: number; open: Open; opens: number }>();
      let imported = 0;
      for (const { at, personId, year } of opens) {
        if (at >= end) continue;
        const hour = Math.floor(at / HOUR_MS);
        const key = `${hour} ${personId} ${year}`;
        const count = counts.get(key);
        if (count) count.opens++;
        else counts.set(key, { hour, open: { personId, year }, opens: 1 });
        imported++;
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const { hour, open, opens } of counts.values()) {
          addImported.run(hour, open.personId, open.year, opens);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return imported;
    },

    summary(timeZone, now = Date.now()) {
      const dayOf = dayIn(timeZone);
      const hour = Math.floor(now / HOUR_MS);
      const today = dayOf(now);
      const first = (firstHour.get() as { hour: number | null }).hour;

      // The hours of a day follow one another, so its first and last one say where it is.
      const days = new Map<string, { from: number; to: number }>();
      const oldest = hour - DAYS_LISTED * 24;
      for (const { hour } of hoursSince.all(oldest) as { hour: number }[]) {
        const date = dayOf(hour * HOUR_MS);
        // Reached only in part.
        if (date === dayOf(oldest * HOUR_MS)) continue;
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
    },

    liveSince,
    close: () => db.close(),
  };
}

const startOf = (hour: number) => new Date(hour * HOUR_MS).toISOString();

const withoutDate = (count: Count | undefined): Count => ({
  people: count?.people ?? 0,
  opens: count?.opens ?? 0,
});

/** The date of a moment in a time zone, as 2026-12-31. Throws a RangeError on an unknown zone. */
function dayIn(timeZone: string): (at: number) => string {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (at) => {
    const parts = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
}

/** The store named in the settings, or null: without one, years open as ever and nobody counts. */
export function usageStoreFromEnv(): UsageStore | null {
  const file = process.env.WRAPPED_USAGE_DB;
  if (!file) return null;
  try {
    return openUsageStore(file, { live: true });
  } catch (error) {
    console.error("Opens of wrapped are not counted: the file cannot be used", error);
    return null;
  }
}

/**
 * Counts the years opened through whatever comes after it. It stands before the wrapped app
 * rather than in it: a change under `wrapped/` makes the next deploy compute every year again.
 */
export function countOpens(store: UsageStore | null): RequestHandler {
  return (req, res, next) => {
    if (store) {
      res.on("finish", () => {
        const open = openedYear(req.method, req.originalUrl, res.statusCode);
        if (!open) return;
        try {
          store.record(open);
        } catch (error) {
          console.error("An open of wrapped was not counted", error);
        }
      });
    }
    next();
  };
}

/**
 * Lets in the one account named by WRAPPED_USAGE_WCA_ID, after `ensureAuthenticated`. Unset, it
 * lets in nobody. The service token has no WCA ID, so it does not get in either.
 */
export function ensureUsageViewer(req: Request, res: Response, next: NextFunction) {
  const viewer = process.env.WRAPPED_USAGE_WCA_ID?.trim().toUpperCase();
  if (!viewer || (req as any).user?.wcaId !== viewer) {
    return res.status(403).json({ error: "This page is only for the owner of this site." });
  }
  next();
}

export function getUsage(store: UsageStore | null): RequestHandler {
  return (req, res) => {
    if (!store) return res.status(503).json({ error: "Opens of Wrapped are not being counted." });
    const timeZone = req.query.time_zone ?? "UTC";
    if (typeof timeZone !== "string" || !isTimeZone(timeZone)) {
      return res.status(400).json({ error: "Expected a time zone, such as Europe/Warsaw." });
    }
    try {
      res.set("Cache-Control", "no-store").json(store.summary(timeZone));
    } catch (error) {
      console.error("Reading the opens of wrapped failed", error);
      res.status(503).json({ error: "The usage of Wrapped is unavailable. Please try again later." });
    }
  };
}

function isTimeZone(timeZone: string): boolean {
  try {
    dayIn(timeZone);
    return true;
  } catch {
    return false;
  }
}
