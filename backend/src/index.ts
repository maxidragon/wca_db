import * as dotenv from "dotenv";
dotenv.config();
import { apiDatabase, checkApiGrants } from "./database_accounts";
import express, { Request, Response } from "express";
import cors from "cors";
import morgan from "morgan";
import mysql, { RowDataPacket } from "mysql2/promise";
import { webAuth, ensureAuthenticated } from "./wca_oauth";
import { isQueueFull, poolLimits } from "./database_queue";
import { frontendOrigin } from "./web_session";
import { getChain, competitionsTogether, podiumsTogether, staffedTogether } from "./relations";
import { createAchievementsService, searchCompetitions } from "./achievements";
import { bestEverRanksReady, getBestEverRanks } from "./best_ever_ranks";
import { getPersonProfile, getPersonResults } from "./person";
import {
  CompareInputError,
  getComparison,
  getComparisonRounds,
  parseCompareQuery,
  parseCompareRoundsQuery,
} from "./compare";
import { createNemesesService, NEMESIS_REGIONS, type NemesisRegion } from "./nemeses";
import { getWhatPlace, RESULT_TYPES, type ResultType } from "./what_place";
import {
  exportUserQuery,
  getSchema,
  isQueryTimeout,
  QueryLimitError,
  QUERY_TIMEOUT_SECONDS,
  queryPoolConfig,
  runUserQuery,
} from "./query_tool";
import {
  createQualificationsService,
  QualificationInputError,
  qualificationIndexesReady,
  UNIQUE_LIST,
  WORLD,
} from "./qualifications";
import {
  createStatisticsService,
  StatisticsInputError,
  personTablesReady,
  profileTablesReady,
  statisticsPlacesReady,
  statisticsTablesReady,
} from "./statistics";
import { createWrappedApp } from "./wrapped/endpoint";
import { countOpens, ensureUsageViewer, getUsage, usageStoreFromEnv } from "./wrapped_usage";
import {
  createUpcomingCompetitionsService,
  UpcomingCompetitionsInputError,
} from "./upcoming_competitions";

const PORT = process.env.PORT || 3001;

const app = express();

if (process.env.MAINTENANCE_DB_USER || process.env.MAINTENANCE_DB_PASS ||
    process.env.IMPORT_DB_USER || process.env.IMPORT_DB_PASS ||
    process.env.ADMIN_DB_USER || process.env.ADMIN_DB_PASS) {
  throw new Error("Keep maintenance and admin credentials out of the API environment.");
}

const database = {
  ...apiDatabase(process.env),
  waitForConnections: true,
};
const pool = mysql.createPool({ ...database, ...poolLimits(10) });
// Of its own, so that long statistics queries and public visitors never wait for each other.
const wrappedPool = mysql.createPool({ ...database, ...poolLimits(4) });

const usageStore = usageStoreFromEnv();
// Before the CORS below, which lets in only the frontend.
app.use("/api/wrapped", countOpens(usageStore), createWrappedApp(wrappedPool));

app.use(
  cors({
    origin: frontendOrigin,
    credentials: true,
  })
);
app.use(morgan("combined"));
app.use(express.json());

// The Query Tool runs SQL its users write, so it gets a pool of its own that connects as a
// read-only user. Unconfigured, the tool is off: it never falls back to the pool above.
const queryPoolSettings = queryPoolConfig();
const queryPool = queryPoolSettings.ok ? mysql.createPool(queryPoolSettings.options) : null;
if (!queryPoolSettings.ok) {
  console.warn(
    `Query Tool disabled: ${queryPoolSettings.reason}. Create its user with backend/create_query_user.sh.`
  );
}
const QUERY_TOOL_UNAVAILABLE = "The Query Tool is temporarily unavailable.";

const statisticsService = createStatisticsService(pool);
const qualificationsService = createQualificationsService(pool);
const getNemeses = createNemesesService(pool);
const achievementsService = createAchievementsService(pool);
const upcomingCompetitionsService = createUpcomingCompetitionsService(pool);

function sendBusy(res: Response) {
  return res.status(503).json({ error: "The server is busy. Please try again later." });
}

function sendInternalError(res: Response, message: string, err: unknown) {
  if (isQueueFull(err)) return sendBusy(res);
  console.error(message, err);
  res.status(500).json({ error: message });
}

app.get("/api/statistics/options", ensureAuthenticated, async (_req: Request, res: Response) => {
  try {
    res.json(await statisticsService.options());
  } catch (err) {
    if (isQueueFull(err)) return sendBusy(res);
    res.status(503).json({ error: "Statistics data is unavailable. Please try again later." });
  }
});

app.get("/api/statistics", ensureAuthenticated, async (req: Request, res: Response) => {
  try {
    if (!(await statisticsTablesReady(pool, req.query.statistic))) {
      return res.status(503).json({
        error: "Statistics entries not yet computed. Run backend/compute_statistics_entries.sh.",
      });
    }
    res.json(await statisticsService.get(req.query));
  } catch (err: unknown) {
    if (err instanceof StatisticsInputError) return res.status(400).json({ error: err.message });
    if (isQueryTimeout(err)) return res.status(408).json({ error: "Statistics took too long to compute. Narrow the filters and try again." });
    if (isQueueFull(err)) return sendBusy(res);
    console.error("Statistics query failed", err);
    res.status(503).json({ error: "Statistics data is unavailable. Please try again later." });
  }
});

app.get("/api/metadata", async (req: Request, res: Response) => {
  try {
    const [rows] = await pool.query(
      "SELECT field, value FROM wca_statistics_metadata WHERE field = 'export_timestamp' LIMIT 1"
    );
    if (Array.isArray(rows) && rows.length > 0) {
      res.json({ export_timestamp: (rows[0] as any).value });
    } else {
      res.status(404).json({ error: "No export metadata found" });
    }
  } catch (err) {
    sendInternalError(res, "Could not load export metadata", err);
  }
});

app.get(
  "/api/schema",
  ensureAuthenticated,
  async (req: Request, res: Response) => {
    if (!queryPool) return res.status(503).json({ error: QUERY_TOOL_UNAVAILABLE });
    try {
      res.json(await getSchema(queryPool));
    } catch (err) {
      sendInternalError(res, "Could not load the database schema", err);
    }
  }
);

const WCA_ID_RE = /^\d{4}[A-Z]{4}\d{2}$/;

app.get("/api/relations", ensureAuthenticated, async (req: Request, res: Response) => {
  const wca_id1 = ((req.query.wca_id1 as string) || "").trim().toUpperCase();
  const wca_id2 = ((req.query.wca_id2 as string) || "").trim().toUpperCase();

  if (!wca_id1 || !wca_id2) {
    return res.status(400).json({ error: "Both wca_id1 and wca_id2 are required" });
  }
  if (!WCA_ID_RE.test(wca_id1) || !WCA_ID_RE.test(wca_id2)) {
    return res.status(400).json({ error: "Invalid WCA ID format (expected e.g. 2009ZEMD01)" });
  }

  try {
    const [[first]] = await pool.query<RowDataPacket[]>(
      "SELECT 1 FROM linkings LIMIT 1"
    );
    if (!first) {
      return res.status(503).json({
        error: "Linkings not yet computed. Please try again later.",
      });
    }
  } catch (err) {
    if (isQueueFull(err)) return sendBusy(res);
    return res.status(503).json({
      error: "Linkings table missing. Please try again later.",
    });
  }

  try {
    const [persons] = await pool.query<RowDataPacket[]>(
      "SELECT wca_id, name FROM persons WHERE wca_id IN (?, ?) AND sub_id = 1",
      [wca_id1, wca_id2]
    );
    if ((persons as RowDataPacket[]).length !== 2) {
      return res.status(404).json({ error: "One or both WCA IDs not found" });
    }

    const chain = await getChain(pool, wca_id1, wca_id2);

    if (chain.length === 0) {
      return res.json({ chain: [], connections: [] });
    }

    const placeholders = chain.map(() => "?").join(",");
    const [chainPersons] = await pool.query<RowDataPacket[]>(
      `SELECT wca_id, name FROM persons WHERE wca_id IN (${placeholders}) AND sub_id = 1`,
      chain
    );
    const nameMap: Record<string, string> = {};
    for (const p of chainPersons as RowDataPacket[]) {
      nameMap[p.wca_id] = p.name;
    }

    const chainData = chain.map((wca_id) => ({
      wca_id,
      name: nameMap[wca_id] || wca_id,
    }));

    const connections: { id: string; name: string }[][] = [];
    for (let i = 0; i < chain.length - 1; i++) {
      const shared = await competitionsTogether(pool, chain[i], chain[i + 1]);
      connections.push(shared.map(({ id, name }) => ({ id, name })));
    }

    res.json({ chain: chainData, connections });
  } catch (err) {
    sendInternalError(res, "Could not load the relation", err);
  }
});

app.get("/api/competitions-together", ensureAuthenticated, async (req: Request, res: Response) => {
  const wca_id1 = ((req.query.wca_id1 as string) || "").trim().toUpperCase();
  const wca_id2 = ((req.query.wca_id2 as string) || "").trim().toUpperCase();

  if (!wca_id1 || !wca_id2) {
    return res.status(400).json({ error: "Both wca_id1 and wca_id2 are required" });
  }
  if (!WCA_ID_RE.test(wca_id1) || !WCA_ID_RE.test(wca_id2)) {
    return res.status(400).json({ error: "Invalid WCA ID format (expected e.g. 2009ZEMD01)" });
  }

  try {
    if (!(await statisticsPlacesReady(pool))) {
      return res.status(503).json({
        error: "Statistics places not yet computed. Run backend/compute_statistics_entries.sh.",
      });
    }

    const [persons] = await pool.query<RowDataPacket[]>(
      "SELECT wca_id, name FROM persons WHERE wca_id IN (?, ?) AND sub_id = 1",
      [wca_id1, wca_id2]
    );
    if ((persons as RowDataPacket[]).length < 2) {
      return res.status(404).json({ error: "One or both WCA IDs not found" });
    }

    const competitions = await competitionsTogether(pool, wca_id1, wca_id2);
    const podiums = await podiumsTogether(pool, wca_id1, wca_id2);
    const delegated = await staffedTogether(pool, "delegated", wca_id1, wca_id2);
    const organized = await staffedTogether(pool, "organized", wca_id1, wca_id2);

    const personMap: Record<string, string> = {};
    for (const p of persons as RowDataPacket[]) {
      personMap[p.wca_id] = p.name;
    }

    res.json({
      person1: { wca_id: wca_id1, name: personMap[wca_id1] },
      person2: { wca_id: wca_id2, name: personMap[wca_id2] },
      competitions,
      podiums,
      delegated,
      organized,
    });
  } catch (err) {
    sendInternalError(res, "Could not load shared competitions", err);
  }
});

app.get("/api/best-ever-ranks", ensureAuthenticated, async (req: Request, res: Response) => {
  const wca_id = ((req.query.wca_id as string) || "").trim().toUpperCase();

  if (!wca_id) {
    return res.status(400).json({ error: "wca_id is required" });
  }
  if (!WCA_ID_RE.test(wca_id)) {
    return res.status(400).json({ error: "Invalid WCA ID format (expected e.g. 2009ZEMD01)" });
  }

  try {
    if (!(await bestEverRanksReady(pool))) {
      return res.status(503).json({
        error: "Best ever ranks not yet computed. Please try again later.",
      });
    }

    const ranks = await getBestEverRanks(pool, wca_id);
    if (!ranks) {
      return res.status(404).json({ error: "WCA ID not found" });
    }
    res.json(ranks);
  } catch (err) {
    sendInternalError(res, "Could not load the best ever ranks", err);
  }
});

app.get("/api/person", ensureAuthenticated, async (req: Request, res: Response) => {
  const wca_id = ((req.query.wca_id as string) || "").trim().toUpperCase();

  if (!wca_id) {
    return res.status(400).json({ error: "wca_id is required" });
  }
  if (!WCA_ID_RE.test(wca_id)) {
    return res.status(400).json({ error: "Invalid WCA ID format (expected e.g. 2009ZEMD01)" });
  }

  try {
    if (!(await profileTablesReady(pool))) {
      return res.status(503).json({
        error: "Statistics tables not yet computed. Run backend/compute_statistics_entries.sh.",
      });
    }

    const profile = await getPersonProfile(pool, wca_id);
    if (!profile) {
      return res.status(404).json({ error: "WCA ID not found" });
    }
    res.json(profile);
  } catch (err) {
    sendInternalError(res, "Could not load the competitor profile", err);
  }
});

app.get("/api/person/results", ensureAuthenticated, async (req: Request, res: Response) => {
  const wca_id = ((req.query.wca_id as string) || "").trim().toUpperCase();

  if (!wca_id) {
    return res.status(400).json({ error: "wca_id is required" });
  }
  if (!WCA_ID_RE.test(wca_id)) {
    return res.status(400).json({ error: "Invalid WCA ID format (expected e.g. 2009ZEMD01)" });
  }

  try {
    const results = await getPersonResults(pool, wca_id);
    if (!results) {
      return res.status(404).json({ error: "WCA ID not found" });
    }
    res.json({ results });
  } catch (err) {
    sendInternalError(res, "Could not load the competitor results", err);
  }
});

app.get("/api/compare", ensureAuthenticated, async (req: Request, res: Response) => {
  try {
    const input = parseCompareQuery(req.query as Record<string, unknown>);
    if (!(await personTablesReady(pool))) {
      return res.status(503).json({
        error: "Statistics tables not yet computed. Run backend/compute_statistics_entries.sh.",
      });
    }
    const comparison = await getComparison(pool, input);
    if ("missing" in comparison) {
      return res.status(404).json({ error: `WCA ID not found: ${comparison.missing.join(", ")}` });
    }
    res.json(comparison);
  } catch (err: unknown) {
    if (err instanceof CompareInputError) return res.status(400).json({ error: err.message });
    sendInternalError(res, "Could not compare the competitors", err);
  }
});

app.get("/api/compare/rounds", ensureAuthenticated, async (req: Request, res: Response) => {
  try {
    const input = parseCompareRoundsQuery(req.query as Record<string, unknown>);
    const result = await getComparisonRounds(pool, input);
    if (!result) return res.status(404).json({ error: "Competition not found" });
    if (result.missing) {
      return res.status(404).json({ error: `WCA ID not found: ${result.missing.join(", ")}` });
    }
    res.json(result);
  } catch (err: unknown) {
    if (err instanceof CompareInputError) return res.status(400).json({ error: err.message });
    sendInternalError(res, "Could not load the rounds", err);
  }
});

app.get("/api/nemeses", ensureAuthenticated, async (req: Request, res: Response) => {
  const wca_id = ((req.query.wca_id as string) || "").trim().toUpperCase();
  const region = (req.query.region as string) || "world";
  const page = req.query.page === undefined ? 1 : Number(req.query.page);

  if (!wca_id) {
    return res.status(400).json({ error: "wca_id is required" });
  }
  if (!WCA_ID_RE.test(wca_id)) {
    return res.status(400).json({ error: "Invalid WCA ID format (expected e.g. 2009ZEMD01)" });
  }
  if (!NEMESIS_REGIONS.includes(region as NemesisRegion)) {
    return res.status(400).json({ error: "region must be one of world, continent, country" });
  }
  if (!Number.isInteger(page) || page < 1) {
    return res.status(400).json({ error: "page must be a positive integer" });
  }

  try {
    const nemeses = await getNemeses(wca_id, region as NemesisRegion, page);
    if (!nemeses) {
      return res.status(404).json({ error: "WCA ID not found" });
    }
    res.json(nemeses);
  } catch (err: unknown) {
    if (isQueryTimeout(err)) {
      return res.status(408).json({ error: "Nemeses took too long to compute. Please try again later." });
    }
    sendInternalError(res, "Could not load the nemeses", err);
  }
});

app.get("/api/what-place", ensureAuthenticated, async (req: Request, res: Response) => {
  const event_id = ((req.query.event_id as string) || "").trim();
  const type = (req.query.type as string) || "single";
  const result = (req.query.result as string) || "";
  const wca_id = ((req.query.wca_id as string) || "").trim().toUpperCase();

  if (!/^[a-z0-9]{1,10}$/.test(event_id)) {
    return res.status(400).json({ error: "A valid event_id is required" });
  }
  if (!RESULT_TYPES.includes(type as ResultType)) {
    return res.status(400).json({ error: "type must be single or average" });
  }
  // A WCA attempt result: centiseconds, moves or an encoded multi-blind result.
  if (!/^[1-9]\d{0,9}$/.test(result)) {
    return res.status(400).json({ error: "result must be a positive integer" });
  }
  if (wca_id && !WCA_ID_RE.test(wca_id)) {
    return res.status(400).json({ error: "Invalid WCA ID format (expected e.g. 2009ZEMD01)" });
  }

  try {
    const answer = await getWhatPlace(pool, event_id, type as ResultType, Number(result), wca_id || null);
    if ("missing" in answer) {
      return res.status(404).json({
        error: answer.missing === "person" ? "WCA ID not found" : `Nobody is ranked in this event's ${type}`,
      });
    }
    res.json(answer);
  } catch (err: unknown) {
    if (isQueryTimeout(err)) {
      return res.status(408).json({ error: "The place took too long to compute. Please try again later." });
    }
    sendInternalError(res, "Could not work out the place", err);
  }
});

app.get("/api/competitions/search", ensureAuthenticated, async (req: Request, res: Response) => {
  const query = ((req.query.q as string) || "").trim();
  if (query.length < 2 || query.length > 100) {
    return res.status(400).json({ error: "Search must be between 2 and 100 characters" });
  }
  try {
    const withQualifications = req.query.with_qualifications === "1";
    res.json({ competitions: await searchCompetitions(pool, query, withQualifications) });
  } catch (err) {
    sendInternalError(res, "Could not search competitions", err);
  }
});

/**
 * The logged-in competitor's WCA ID. Tokens from a login carry it; older tokens only carry the
 * WCA account, which the dump's users table maps to it. Null for an account without one.
 */
async function viewerWcaId(req: Request): Promise<string | null> {
  const user = (req as any).user ?? {};
  if ("wcaId" in user) return user.wcaId || null;
  if (!user.wcaUserId) return null;
  const [[row]] = await pool.query<RowDataPacket[]>(
    "SELECT wca_id FROM users WHERE id = ? LIMIT 1",
    [user.wcaUserId]
  );
  return row?.wca_id || null;
}

function qualificationQuery(req: Request) {
  return {
    list: ((req.query.list as string) || UNIQUE_LIST).trim(),
    filters: {
      region: ((req.query.region as string) || WORLD).trim(),
      competed_since: ((req.query.competed_since as string) || "").trim() || null,
    },
    page: req.query.page === undefined ? 1 : Number(req.query.page),
  };
}

async function sendQualifications(res: Response, load: () => Promise<unknown | null>) {
  try {
    if (!(await qualificationIndexesReady(pool))) {
      return res.status(503).json({
        error: "Qualification indexes not yet built. Run backend/qualification_indexes.sql.",
      });
    }
    const qualifications = await load();
    if (!qualifications) {
      return res.status(404).json({ error: "Competition not found" });
    }
    res.json(qualifications);
  } catch (err: unknown) {
    if (err instanceof QualificationInputError) return res.status(400).json({ error: err.message });
    if (isQueryTimeout(err)) {
      return res.status(408).json({ error: "Qualifications took too long to compute. Please try again later." });
    }
    sendInternalError(res, "Could not load the qualifications", err);
  }
}

app.get("/api/qualifications", ensureAuthenticated, async (req: Request, res: Response) => {
  const competitionId = ((req.query.competition_id as string) || "").trim();
  const { list, filters, page } = qualificationQuery(req);

  if (!competitionId || competitionId.length > 32) {
    return res.status(400).json({ error: "A valid competition_id is required" });
  }
  if (!Number.isInteger(page) || page < 1) {
    return res.status(400).json({ error: "page must be a positive integer" });
  }
  await sendQualifications(res, async () =>
    qualificationsService.get(competitionId, list, page, {
      ...filters,
      viewer: await viewerWcaId(req),
    })
  );
});

app.get("/api/qualifications/custom", ensureAuthenticated, async (req: Request, res: Response) => {
  const requirements = ((req.query.requirements as string) || "").trim();
  const deadline = ((req.query.deadline as string) || "").trim() || null;
  const { list, filters, page } = qualificationQuery(req);

  if (!requirements || requirements.length > 1000) {
    return res.status(400).json({ error: "requirements are required" });
  }
  if (!Number.isInteger(page) || page < 1) {
    return res.status(400).json({ error: "page must be a positive integer" });
  }
  await sendQualifications(res, async () =>
    qualificationsService.getCustom(requirements, deadline, list, page, {
      ...filters,
      viewer: await viewerWcaId(req),
    })
  );
});

app.get("/api/achievements", ensureAuthenticated, async (req: Request, res: Response) => {
  const competitionId = ((req.query.competition_id as string) || "").trim();
  if (!competitionId || competitionId.length > 32) {
    return res.status(400).json({ error: "A valid competition_id is required" });
  }
  try {
    const achievements = await achievementsService.get(competitionId);
    if (!achievements) {
      return res.status(404).json({ error: "Competition not found" });
    }
    res.json(achievements);
  } catch (err) {
    sendInternalError(res, "Could not load achievements", err);
  }
});

app.get(
  "/api/upcoming-competitions/options",
  ensureAuthenticated,
  async (_req: Request, res: Response) => {
    try {
      res.json(await upcomingCompetitionsService.options());
    } catch (err: unknown) {
      sendInternalError(res, "Could not load the filters", err);
    }
  }
);

app.get("/api/upcoming-competitions", ensureAuthenticated, async (req: Request, res: Response) => {
  try {
    res.json(
      await upcomingCompetitionsService.get(req.query as Record<string, unknown>, {
        wcaId: await viewerWcaId(req),
        // The service token has no WCA account behind it.
        userId: Number.isInteger((req as any).user?.wcaUserId) ? (req as any).user.wcaUserId : null,
      })
    );
  } catch (err: unknown) {
    if (err instanceof UpcomingCompetitionsInputError) {
      return res.status(400).json({ error: err.message });
    }
    sendInternalError(res, "Could not load the upcoming competitions", err);
  }
});

app.use("/auth", webAuth);

function queryRequester(req: Request) {
  const { wcaUserId, username } = req.user as { wcaUserId: number; username: string };
  if (!Number.isSafeInteger(wcaUserId) || wcaUserId < 1) return null;
  return { wcaUserId, requestedBy: `user ${wcaUserId} (${username})` };
}

/** `what` names the work that ran out of time, for the message: "running it", "exporting it". */
function sendQueryError(res: Response, err: any, requestedBy: string, what: string) {
  if (isQueueFull(err)) return sendBusy(res);
  if (isQueryTimeout(err)) {
    console.log(`Query cancelled after ${QUERY_TIMEOUT_SECONDS}s, requested by ${requestedBy}`);
    return res.status(400).json({
      code: "QUERY_TIMEOUT",
      error: `Query cancelled: ${what} took longer than the ${QUERY_TIMEOUT_SECONDS} second limit. Narrow it down (a WHERE clause, fewer joins, a LIMIT) and try again.`,
    });
  }
  if (err instanceof QueryLimitError) {
    return res.status(429).set("Retry-After", "1").json({ error: err.message });
  }
  res.status(400).json({ error: err.message });
}

app.post(
  "/api/query",
  ensureAuthenticated,
  async (req: Request, res: Response) => {
    if (!queryPool) return res.status(503).json({ error: QUERY_TOOL_UNAVAILABLE });

    // Without a JSON body Express leaves req.body undefined.
    const body = req.body ?? {};
    const q = body.query as string;
    // Left out, they default; given, they must be valid, which runUserQuery checks.
    const page = body.page === undefined ? 1 : Number(body.page);
    const pageSize = body.pageSize === undefined ? 50 : Number(body.pageSize);
    const requester = queryRequester(req);
    if (!requester) return res.status(401).json({ error: "Invalid account" });
    const { wcaUserId, requestedBy } = requester;

    try {
      res.json(
        await runUserQuery(wcaUserId, queryPool, q, page, pageSize, (sql) =>
          console.log(`Executing user-provided query: ${sql}, requested by ${requestedBy}`)
        )
      );
    } catch (err: any) {
      sendQueryError(res, err, requestedBy, "running it (including counting its total rows)");
    }
  }
);

app.post(
  "/api/query/export",
  ensureAuthenticated,
  async (req: Request, res: Response) => {
    if (!queryPool) return res.status(503).json({ error: QUERY_TOOL_UNAVAILABLE });

    const q = (req.body && req.body.query) as string;
    const requester = queryRequester(req);
    if (!requester) return res.status(401).json({ error: "Invalid account" });
    const { wcaUserId, requestedBy } = requester;

    try {
      const csv = await exportUserQuery(wcaUserId, queryPool, q, (sql) =>
        console.log(`Exporting user-provided query: ${sql}, requested by ${requestedBy}`)
      );
      // The byte order mark makes Excel read the file as UTF-8, so names outside ASCII survive.
      res
        .type("text/csv; charset=utf-8")
        .attachment("query-results.csv")
        .send(csv);
    } catch (err: any) {
      sendQueryError(res, err, requestedBy, "exporting it");
    }
  }
);

app.get("/api/wrapped-usage", ensureAuthenticated, ensureUsageViewer, getUsage(usageStore));

async function start() {
  if (process.env.NODE_ENV !== "development") await checkApiGrants(pool, database.database);
  app.listen(PORT, () => {
    console.log(`Backend listening on port ${PORT}`);
  });
}

start().catch((error) => {
  console.error("API database check failed:", error.code || error.message);
  process.exit(1);
});
