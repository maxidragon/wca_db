import { isIPv6 } from "node:net";
import express, { Express, NextFunction, Request, Response } from "express";
import cors from "cors";
import { Pool, RowDataPacket } from "mysql2/promise";
import { ensureWrappedSession, loginToWrapped } from "../wca_oauth";
import { romanName } from "./data";
import { WRAPPED_YEARS } from "./years";

const WCA_ID_RE = /^\d{4}[A-Z]{4}\d{2}$/;
const YEAR_RE = /^\d{4}$/;

const WINDOW_MS = 60_000;
/** A visitor opens one page, and a few more when comparing with friends. */
const REQUESTS_PER_WINDOW = 60;
/** The data changes with an import, a few times a week. */
const MAX_AGE_SECONDS = 600;

interface Options {
  requestsPerWindow?: number;
  now?: () => number;
}

/**
 * What the wrapped page logs in with and reads, from another site. An app of its own, to be
 * mounted before the global CORS, so neither its open origin nor its proxy setting reaches other
 * routes. Any origin will do: a session travels in a header, which no other site can add, and the
 * WCA hands a login code only to the addresses registered with it.
 */
export function createWrappedApp(pool: Pool, options: Options = {}): Express {
  const app = express();
  // The web server on this machine passes the visitor's address on. Without this everybody
  // would share one limit.
  app.set("trust proxy", "loopback");
  app.use(cors({ origin: "*", methods: ["GET", "POST"] }));
  app.use(limitRequests(options));

  app.post("/login", express.json(), loginToWrapped);

  app.get("/:personId/:year", ensureWrappedSession, async (req: Request<{ personId: string; year: string }>, res: Response) => {
    const personId = req.params.personId.toUpperCase();
    if (!WCA_ID_RE.test(personId) || !YEAR_RE.test(req.params.year)) {
      return res.status(400).json({ error: "Expected a WCA ID and a year." });
    }
    const year = Number(req.params.year);
    if (!WRAPPED_YEARS.includes(year)) {
      return res.status(400).json({ error: `Expected one of the years ${WRAPPED_YEARS.join(", ")}.` });
    }
    try {
      const [[stored]] = await pool.query<RowDataPacket[]>(
        "SELECT data FROM wrapped WHERE person_id = ? AND year = ?",
        [personId, year]
      );
      if (stored) {
        const exportedAt = await exportTimestamp(pool);
        res.set("Cache-Control", `private, max-age=${MAX_AGE_SECONDS}`).type("json");
        // Stored as JSON already; parsing it only to write it again would be wasted work.
        return res.send(`{"exported_at":${JSON.stringify(exportedAt)},"wrapped":${stored.data}}`);
      }
      if (!(await hasRows(pool))) return notReady(res);
      return res.status(404).json({
        error: "No competitions that year.",
        person: await lastSeen(pool, personId),
      });
    } catch (error) {
      if (isMissingTable(error)) return notReady(res);
      console.error("Wrapped query failed", error);
      return res.status(503).json({ error: "Wrapped is unavailable. Please try again later." });
    }
  });
  return app;
}

function notReady(res: Response): Response {
  return res.status(503).json({ error: "Wrapped is not computed yet. Please try again later." });
}

function isMissingTable(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "ER_NO_SUCH_TABLE";
}

async function hasRows(pool: Pool): Promise<boolean> {
  const [rows] = await pool.query<RowDataPacket[]>("SELECT 1 FROM wrapped LIMIT 1");
  return rows.length > 0;
}

async function exportTimestamp(pool: Pool): Promise<string | null> {
  const [[row]] = await pool.query<RowDataPacket[]>(
    "SELECT value FROM wca_statistics_metadata WHERE field = 'export_timestamp' LIMIT 1"
  );
  return row?.value ?? null;
}

interface LastCompetitionRow extends RowDataPacket {
  name: string;
  city: string;
  start: string;
}

interface LastSeen {
  id: string;
  name: string;
  last_competition: Pick<LastCompetitionRow, "name" | "city" | "start"> | null;
}

/** Who asked, for "your last one was …", or null when nobody has that WCA ID. */
async function lastSeen(pool: Pool, personId: string): Promise<LastSeen | null> {
  const [[person]] = await pool.query<RowDataPacket[]>(
    "SELECT name FROM persons WHERE wca_id = ? AND sub_id = 1",
    [personId]
  );
  if (!person) return null;
  const [[competition]] = await pool.query<LastCompetitionRow[]>(
    `SELECT c.name, c.city_name AS city, DATE_FORMAT(c.start_date, '%Y-%m-%d') AS start
     FROM results r JOIN competitions c ON c.id = r.competition_id
     WHERE r.person_id = ?
     ORDER BY c.start_date DESC LIMIT 1`,
    [personId]
  );
  return { id: personId, name: romanName(person.name), last_competition: competition ?? null };
}

/**
 * The part of an address one visitor cannot change at will: all of an IPv4 address, but only
 * the first 64 bits of an IPv6 one, since a single connection is handed all the rest.
 */
export function networkOf(address: string): string {
  if (!isIPv6(address) || address.includes(".")) return address;
  const [head, tail] = address.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(":") : [];
    while (groups.length + rest.length < 8) groups.push("0");
    groups.push(...rest);
  }
  return groups.slice(0, 4).join(":");
}

/** So many requests a minute from one address, counted in memory: there is one process. */
function limitRequests({ requestsPerWindow = REQUESTS_PER_WINDOW, now = Date.now }: Options) {
  let window = -1;
  const counts = new Map<string, number>();
  return (req: Request, res: Response, next: NextFunction) => {
    const current = Math.floor(now() / WINDOW_MS);
    if (current !== window) {
      window = current;
      counts.clear();
    }
    const address = networkOf(req.ip ?? "");
    const count = (counts.get(address) ?? 0) + 1;
    counts.set(address, count);
    if (count <= requestsPerWindow) return next();
    res
      .status(429)
      .set("Retry-After", String(Math.ceil(((window + 1) * WINDOW_MS - now()) / 1000)))
      .json({ error: "Too many requests. Please try again in a minute." });
  };
}
