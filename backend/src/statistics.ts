import { Worker } from "node:worker_threads";
import type { PairPage, RosterFilters } from "./competition_pairs_worker";
import { createHash } from "node:crypto";
import { Pool, RowDataPacket } from "mysql2/promise";
import { QueueFullError, isQueueFull } from "./database_queue";
import { STATISTICS } from "./statistics_catalog";

export class StatisticsInputError extends Error {}
function statementTimeout() {
  return Math.max(
    1,
    Math.min(300, Number(process.env.QUERY_TIMEOUT_SECONDS) || 60),
  );
}
// A statistic groups the whole export into a temporary table, and at MariaDB's 16MB default
// that table spills to disk part way through and the query slows by three to four times.
// Raising it for the statement rather than the server keeps the cost with the queries that
// need it, but it is charged per statement against a pool of ten, so the default is sized
// for a host with a gigabyte or two to spare rather than for the best number here: 32MB
// already recovers most of the speed and 64MB all of it, for every statistic except the
// best-competition-per-competitor one, whose intermediate needs nearer 256MB to stay in
// memory. That one is worth about fifteen seconds unaided, and is cached per export.
const MEGABYTE = 1048576;
function temporaryTableBytes() {
  return (
    Math.max(
      16,
      Math.min(1024, Number(process.env.STATISTICS_MEMORY_MB) || 64),
    ) * MEGABYTE
  );
}
// Fixed, and deliberately small. Sorting is not what these queries spill on, and a sort
// buffer above a couple of megabytes is slower rather than faster — Linux allocates it per
// sort and crosses a threshold that outweighs the larger buffer. Measured here, 2MB beat
// 64MB on every statistic; on a small host the larger buffer only invites swapping.
const SORT_BUFFER = 2 * MEGABYTE;
const JOIN_BUFFER = 4 * MEGABYTE;
// Split materialization ("LATERAL DERIVED") recomputes a grouped derived table once per row
// of the table it is joined to, restricted to that row's key. These derived tables group the
// whole export and are then joined to every competitor or competition for their names, so the
// split runs one aggregation per competitor. MariaDB 10.5 picks that plan for most
// competitions, which then runs past five minutes although the grouping alone takes about
// eight seconds. Later versions happen not to choose it, but nothing here wants it, so it is
// off for every statistic.
const OPTIMIZER_SWITCH = "split_materialized=off";
function statisticsStatement(sql: string) {
  const temporaryTable = temporaryTableBytes();
  return `SET STATEMENT max_statement_time=${statementTimeout()}, tmp_table_size=${temporaryTable}, max_heap_table_size=${temporaryTable}, sort_buffer_size=${SORT_BUFFER}, join_buffer_size=${JOIN_BUFFER}, optimizer_switch='${OPTIMIZER_SWITCH}' FOR ${sql}`;
}
export interface StatisticsOptions {
  statistics: typeof STATISTICS;
  regions: { id: string; name: string; kind: string }[];
  events: { id: string; name: string; has_average: boolean }[];
  years: number[];
  export_timestamp: string | null;
}
export interface Column {
  key: string;
  label: string;
  format?: "person" | "competition" | "result" | "date" | "podium" | "attempts";
}
export interface StatisticsFilters {
  statistic: string;
  region: string;
  gender: string;
  year: number | null;
  events: string[];
  type: "single" | "average";
  pos: number;
  include_dnf: boolean;
  page: number;
  page_size: number;
}

// The derived tables are built by the import, so a database imported before one existed
// lacks it, and whatever reads it would fail with a bare SQL error instead. They all come
// from compute_statistics_entries.sh, which the 503 names.
async function tablesReady(pool: Pool, tables: string[]): Promise<boolean> {
  try {
    const checks = tables.map((table) => {
      const first = `(SELECT 1 FROM ${table} LIMIT 1)`;
      // A small export can legitimately have no record markers.
      return table === "statistics_records" ? `COALESCE(${first}, 1)` : first;
    });
    const [[row]] = await pool.query<RowDataPacket[]>(
      `SELECT ${checks.join(" AND ")} AS ok`,
    );
    return Boolean(row?.ok);
  } catch (error) {
    if (isQueueFull(error)) throw error;
    return false;
  }
}
export function statisticsPlacesReady(pool: Pool): Promise<boolean> {
  return tablesReady(pool, ["statistics_places"]);
}
export function personTablesReady(pool: Pool): Promise<boolean> {
  return tablesReady(pool, ["statistics_entries", "statistics_places"]);
}
export function profileTablesReady(pool: Pool): Promise<boolean> {
  return tablesReady(pool, ["statistics_entries", "statistics_places", "statistics_competitions"]);
}
export function statisticsTablesReady(pool: Pool, statistic?: unknown): Promise<boolean> {
  return tablesReady(pool, [
    "statistics_entries",
    "statistics_event_bests",
    "statistics_places",
    ...(statistic === "records-person" || statistic === "records-competition" ? ["statistics_records"] : []),
    ...(statistic === "most-competitions-together" ? ["statistics_rosters"] : []),
  ]);
}

export async function getStatisticsOptions(
  pool: Pool,
): Promise<StatisticsOptions> {
  const queries = [
    "SELECT id, name FROM countries ORDER BY name",
    "SELECT id, name FROM continents ORDER BY name",
    "SELECT e.id, e.name, EXISTS(SELECT 1 FROM ranks_average ra WHERE ra.event_id=e.id LIMIT 1) AS has_average FROM events e WHERE e.`rank` < 900 ORDER BY e.`rank`",
    // A year is offered once any competition in it has results. Probing year by year stops
    // at the first such competition, a few dozen lookups into results, where asking every
    // competition took one lookup each. Competitions yet to start have no results to find.
    "SELECT y.year FROM (SELECT DISTINCT YEAR(start_date) AS year FROM competitions WHERE start_date<=CURDATE()) y WHERE (SELECT 1 FROM competitions c STRAIGHT_JOIN results r ON r.competition_id=c.id WHERE YEAR(c.start_date)=y.year AND c.start_date<=CURDATE() LIMIT 1) IS NOT NULL ORDER BY y.year DESC",
    "SELECT value FROM wca_statistics_metadata WHERE field='export_timestamp' LIMIT 1",
  ];
  const results = await Promise.all(
    queries.map((sql) =>
      pool.query<RowDataPacket[]>(
        `SET STATEMENT max_statement_time=${statementTimeout()} FOR ${sql}`,
      ),
    ),
  );
  return {
    statistics: STATISTICS,
    regions: [
      { id: "World", name: "World", kind: "world" },
      ...results[1][0].map((r) => ({
        id: r.id,
        name: r.name,
        kind: "continent",
      })),
      ...results[0][0].map((r) => ({
        id: r.id,
        name: r.name,
        kind: "country",
      })),
    ],
    events: results[2][0].map((r) => ({
      id: r.id,
      name: r.name,
      has_average: Boolean(r.has_average),
    })),
    years: results[3][0].map((r) => Number(r.year)),
    export_timestamp: results[4][0][0]?.value ?? null,
  };
}

export function parseStatisticsFilters(
  query: Record<string, unknown>,
  options: StatisticsOptions,
): StatisticsFilters {
  const scalar = (key: string, fallback: string) => {
    const value = query[key];
    if (value === undefined) return fallback;
    if (typeof value !== "string")
      throw new StatisticsInputError(`Invalid ${key}`);
    return value;
  };
  const integer = (key: string, fallback: number, min: number, max: number) => {
    const value = scalar(key, String(fallback));
    if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max)
      throw new StatisticsInputError(`Invalid ${key}`);
    return Number(value);
  };
  const statistic = scalar("statistic", "most-competitions");
  const definition = STATISTICS.find((s) => s.id === statistic);
  if (!definition) throw new StatisticsInputError("Unknown statistic");
  const allowed: string[] = [
    "statistic",
    "page",
    "page_size",
    ...definition.filters,
  ];
  for (const key of Object.keys(query))
    if (!allowed.includes(key))
      throw new StatisticsInputError(
        `Filter ${key} is not supported for this statistic`,
      );
  const region = scalar("region", "World");
  if (!options.regions.some((r) => r.id === region))
    throw new StatisticsInputError("Unknown region");
  const gender = scalar("gender", "all");
  if (!["all", "m", "f", "o"].includes(gender))
    throw new StatisticsInputError("Invalid gender");
  const yearValue = scalar("year", "all");
  const year = yearValue === "all" ? null : Number(yearValue);
  if (
    year !== null &&
    (!/^\d{4}$/.test(yearValue) || !options.years.includes(year))
  )
    throw new StatisticsInputError("Unknown year");
  const type = scalar("type", "single");
  if (type !== "single" && type !== "average")
    throw new StatisticsInputError("Invalid result type");
  const eventValue = scalar("event", "333");
  const eventsValue = scalar("events", "");
  const supportedFilters: string[] = definition.filters;
  const requestedEvents = supportedFilters.includes("event")
    ? [eventValue]
    : [...new Set(eventsValue.split(",").filter(Boolean))];
  if (requestedEvents.some((id) => !options.events.some((e) => e.id === id)))
    throw new StatisticsInputError("Unknown event");
  const events = options.events
    .filter((event) => requestedEvents.includes(event.id))
    .map((event) => event.id);
  if (
    supportedFilters.includes("type") &&
    type === "average" &&
    events.some((id) => !options.events.find((e) => e.id === id)?.has_average)
  )
    throw new StatisticsInputError("Selected event has no average rankings");
  const pos = integer("pos", 2, 2, 4);
  if (![2, 4].includes(pos))
    throw new StatisticsInputError("Position must be 2 or 4");
  const includeDnf = scalar("include_dnf", "0");
  if (!["0", "1"].includes(includeDnf))
    throw new StatisticsInputError("Invalid include_dnf");
  // Even a single large competition can produce over a million pairs.
  // Pair offsets are calculated in the worker and must stay exact.
  const pageSize = integer("page_size", 50, 1, 100);
  const maxPage = statistic === "most-competitions-together"
    ? Math.floor(Number.MAX_SAFE_INTEGER / pageSize)
    : 1000000;
  return {
    statistic,
    region,
    gender,
    year,
    events,
    type,
    pos,
    include_dnf: includeDnf === "1",
    page: integer("page", 1, 1, maxPage),
    page_size: pageSize,
  };
}

// An average over a handful of competitions says little, so it takes this many to be ranked.
const MIN_AVERAGE_COMPETITIONS = 20;
const personColumn: Column = {
  key: "person_name",
  label: "Person",
  format: "person",
};
const competitionColumn: Column = {
  key: "competition_name",
  label: "Competition",
  format: "competition",
};
const countryColumn: Column = { key: "country_name", label: "Region" };
const resultColumn: Column = {
  key: "value",
  label: "Result",
  format: "result",
};
const countColumn: Column = { key: "count", label: "Count" };
const dateColumn: Column = { key: "date", label: "Date", format: "date" };
const finalCondition = (alias = "r") =>
  `${alias}.round_type_id IN ('c','f') AND ${alias}.best>0`;
const personJoin = (alias: string) =>
  `JOIN persons p ON p.wca_id=${alias}.person_id AND p.sub_id=1`;
const currentJoins = `${personJoin("r")} JOIN countries pc ON pc.id=p.country_id`;
const preferredType = (event: string): "single" | "average" =>
  ["333bf", "444bf", "555bf", "333mbf"].includes(event) ? "single" : "average";

export function buildStatisticsQuery(
  f: StatisticsFilters,
  options: StatisticsOptions,
  prepared: RowDataPacket[] = [],
) {
  const params: (string | number | null)[] = [];
  // A statement whose rows the statistic needs as parameters: getStatistics runs it first
  // and passes them back in as `prepared`. Without them, as for the cache key, the statement
  // is the same with NULL in their place.
  let preparation:
    | { sql: string; params: (string | number | null)[] }
    | undefined;
  // Region means the competitor's country when the result was set for these statistics,
  // and the competition's country for those; every other statistic means the competitor's
  // country today, which is a property of the person rather than of the result.
  const historicalRegion = [
    "most-competitions",
    "most-pos",
    "top-100",
    "top-100-appearances",
    "records-person",
    "uncrowned-kings",
    "podium-missers",
    "record-missers",
  ].includes(f.statistic);
  const competitionRegion = [
    "most-persons",
    "best-podiums",
    "records-competition",
    "most-solves-competition",
  ].includes(f.statistic);
  // These aggregate every result in the export rather than a slice of it, so they read the
  // precomputed entries instead: one row per competitor, competition and event, carrying
  // the solve counts, which is a fifth of the rows and none of the attempt table.
  const fromEntries = [
    "most-competitions",
    "most-persons",
    "most-solves",
    "most-solves-person-competition",
    "average-solves-per-competition",
    "most-solves-competition",
  ].includes(f.statistic);
  const source = fromEntries ? "statistics_entries e" : "results r";
  const row = fromEntries ? "e" : "r";
  const regionInfo = options.regions.find((r) => r.id === f.region)!;
  const world = regionInfo.kind === "world";
  const regionAlias = historicalRegion ? "rc" : competitionRegion ? "cc" : "pc";
  const regionCondition = (countryAlias: string) => {
    if (world) return "1=1";
    params.push(f.region);
    return `${countryAlias}.${regionInfo.kind === "continent" ? "continent_id" : "id"}=?`;
  };
  // A gender or region filter earns the join it needs: it is selective, so applying it
  // before the GROUP BY is what makes the rest of the query small. A name earns nothing —
  // it changes no row — so the joins that only supply names are left to `withPersonNames`
  // and `withCompetitionNames`, which run once the rows have been grouped. Carrying names
  // through the aggregation instead turns a covering index scan over the seven million
  // result rows into one random lookup per row, per joined table.
  const filtersCurrentCountry = !world && regionAlias === "pc";
  const joinsPerson = f.gender !== "all" || filtersCurrentCountry;
  const rowJoins = ({
    person = false,
    historicalCountry = false,
    competition = false,
  }: {
    person?: boolean;
    historicalCountry?: boolean;
    competition?: boolean;
  } = {}) =>
    [
      person || joinsPerson ? personJoin(row) : null,
      filtersCurrentCountry ? "JOIN countries pc ON pc.id=p.country_id" : null,
      historicalCountry || (!world && regionAlias === "rc")
        ? `JOIN countries rc ON rc.id=${row}.country_id`
        : null,
      competition || f.year !== null || (!world && regionAlias === "cc")
        ? `JOIN competitions c ON c.id=${row}.competition_id`
        : null,
      !world && regionAlias === "cc"
        ? "JOIN countries cc ON cc.id=c.country_id"
        : null,
    ]
      .filter(Boolean)
      .join(" ");
  const rowConditions = ({
    extras = [],
    year = true,
    events = true,
  }: { extras?: string[]; year?: boolean; events?: boolean } = {}) => {
    const parts = [regionCondition(regionAlias), ...extras];
    if (f.gender !== "all") {
      parts.push("p.gender=?");
      params.push(f.gender);
    }
    if (year && f.year !== null) {
      parts.push("c.start_date>=? AND c.start_date<?");
      params.push(`${f.year}-01-01`, `${f.year + 1}-01-01`);
    }
    if (events && f.events.length) {
      parts.push(`${row}.event_id IN (${f.events.map(() => "?").join(",")})`);
      params.push(...f.events);
    }
    return parts.join(" AND ");
  };
  const withPersonNames = (standings: string) =>
    `SELECT s.*, p.name AS person_name, pc.name AS country_name FROM (${standings}) s JOIN persons p ON p.wca_id=s.person_id AND p.sub_id=1 JOIN countries pc ON pc.id=p.country_id`;
  const withCompetitionNames = (
    standings: string,
    { date = true }: { date?: boolean } = {},
  ) =>
    `SELECT s.*, c.name AS competition_name${date ? ", c.start_date AS date" : ""} FROM (${standings}) s JOIN competitions c ON c.id=s.competition_id`;
  let sql = "";
  let order = "count DESC";
  let columns: Column[] = [personColumn, countryColumn, countColumn];
  let resultType = f.type;
  const eventIds = f.events.length
    ? f.events
    : options.events
        .filter((e) => f.type === "single" || e.has_average)
        .map((e) => e.id);
  const rankField = world
    ? "world_rank"
    : regionInfo.kind === "continent"
      ? "continent_rank"
      : "country_rank";

  switch (f.statistic) {
    case "sum-of-ranks":
    case "sum-of-country-ranks": {
      const country = f.statistic === "sum-of-country-ranks";
      const field = country ? "world_rank" : rankField;
      const regionalJoins = !country && !world ? currentJoins : "";
      const ids = eventIds.map(() => "?").join(",");
      // The rank set the sums are taken over, and the parameters its WHERE reads, in order.
      const regionalWhere = () => {
        const regionParams: string[] = [];
        let condition = "1=1";
        if (!country && !world) {
          condition = `pc.${regionInfo.kind === "continent" ? "continent_id" : "id"}=?`;
          regionParams.push(f.region);
        }
        return {
          where: `${condition} AND r.event_id IN (${ids}) AND r.${field}>0`,
          params: [...regionParams, ...eventIds],
        };
      };
      // A competitor missing an event is counted one past its last regional rank. Those
      // penalties are read by their own statement first and come in here as parameters.
      // Worked out inside this statement they cost two more passes over the rank set and a
      // join of every rank back to them, which was most of the statistic's time.
      const penalties = new Map(
        prepared.map((row) => [String(row.event_id), Number(row.penalty)]),
      );
      const penalty = (id: string) => penalties.get(id) ?? null;
      const penaltyTotal = eventIds.reduce(
        (total, id) => total + (penalty(id) ?? 0),
        0,
      );
      const rankSet = regionalWhere();
      preparation = {
        sql: `SELECT r.event_id, MAX(r.${field})+1 AS penalty FROM ranks_${f.type} r ${regionalJoins} WHERE ${rankSet.where} GROUP BY r.event_id`,
        params: rankSet.params,
      };
      const genderCondition = f.gender === "all" ? "1=1" : "p.gender=?";
      params.push(...rankSet.params);
      if (country && f.gender !== "all") params.push(f.gender);
      const entries = country
        ? `SELECT p.country_id AS entity_id,r.event_id,MIN(r.world_rank) AS event_rank
           FROM ranks_${f.type} r JOIN persons p ON p.wca_id=r.person_id AND p.sub_id=1
           WHERE ${rankSet.where} AND ${genderCondition}${f.gender === "all" ? " AND r.country_rank=1" : ""}
           GROUP BY p.country_id,r.event_id`
        : `SELECT r.person_id AS entity_id,r.event_id,r.${field} AS event_rank FROM ranks_${f.type} r ${regionalJoins} WHERE ${rankSet.where}`;
      params.push(penaltyTotal);
      for (const id of eventIds) params.push(id, penalty(id));
      for (const id of eventIds) params.push(penalty(id));
      if (!country && f.gender !== "all") params.push(f.gender);
      const perEvent = eventIds.map(
        (id) =>
          `MAX(CASE WHEN event_id='${id}' THEN event_rank END) AS \`${id}\``,
      );
      sql = `WITH entries AS (
        ${entries}
      ), sums AS (
        SELECT entity_id AS ${country ? "country_id" : "person_id"},
          ?+SUM(event_rank-CASE event_id ${eventIds.map(() => "WHEN ? THEN ?").join(" ")} END) AS sum,${perEvent.join(",")},
          ${eventIds.map((id) => `? AS penalty_${id}`).join(",")}
        FROM entries GROUP BY entity_id
      ) SELECT r.*,${country ? "pc.name AS country_name FROM sums r JOIN countries pc ON pc.id=r.country_id" : `p.name AS person_name,pc.name AS country_name FROM sums r ${currentJoins} WHERE ${genderCondition}`}`;
      columns = [
        ...(country ? [countryColumn] : [personColumn, countryColumn]),
        { key: "sum", label: "Sum" },
        ...eventIds.map((id) => ({
          key: id,
          label: options.events.find((e) => e.id === id)!.name,
        })),
      ];
      order = "sum ASC";
      break;
    }
    case "most-competitions": {
      const attended = `SELECT e.person_id, COUNT(DISTINCT e.competition_id) AS count FROM ${source} ${rowJoins()} WHERE ${rowConditions()} GROUP BY e.person_id`;
      sql = withPersonNames(attended);
      break;
    }
    case "most-competitions-together": {
      // One row per competition. The worker applies the other filters to the entries inside
      // each roster, by the numbers statistics_rosters.sql gave the countries and events.
      const byYear = f.year !== null;
      sql = `SELECT s.roster FROM statistics_rosters s${byYear ? " JOIN competitions c ON c.id=s.competition_id WHERE c.start_date>=? AND c.start_date<?" : ""} ORDER BY s.competition_id`;
      if (byYear) params.push(`${f.year}-01-01`, `${f.year! + 1}-01-01`);
      const lookups: string[] = [];
      const lookupParams: string[] = [];
      const lookup = (table: string, condition: string) =>
        `SELECT '${table}' AS source, n.number FROM (SELECT t.*, ROW_NUMBER() OVER (ORDER BY t.id) AS number FROM ${table} t) n WHERE ${condition}`;
      if (!world) {
        lookups.push(
          lookup(
            "countries",
            `n.${regionInfo.kind === "continent" ? "continent_id" : "id"}=?`,
          ),
        );
        lookupParams.push(f.region);
      }
      if (f.events.length) {
        lookups.push(
          lookup("events", `n.id IN (${f.events.map(() => "?").join(",")})`),
        );
        lookupParams.push(...f.events);
      }
      if (lookups.length)
        preparation = { sql: lookups.join(" UNION ALL "), params: lookupParams };
      const numbers = (table: string) =>
        prepared
          .filter((row) => row.source === table)
          .map((row) => Number(row.number));
      const pairs: RosterFilters = {
        countries: world ? null : numbers("countries"),
        events: f.events.length ? numbers("events") : null,
        gender: f.gender === "all" ? null : f.gender,
      };
      columns = [
        { ...personColumn, label: "Person 1" },
        { ...countryColumn, label: "Current region 1" },
        { ...personColumn, key: "partner_name", label: "Person 2" },
        { ...countryColumn, key: "partner_country_name", label: "Current region 2" },
        { ...countColumn, label: "Competitions" },
      ];
      return { sql, params, columns, resultType, preparation, pairs };
    }
    case "most-persons": {
      const competitors = `SELECT e.competition_id, COUNT(DISTINCT e.person_id) AS count FROM ${source} ${rowJoins()} WHERE ${rowConditions()} GROUP BY e.competition_id`;
      sql = withCompetitionNames(competitors);
      columns = [competitionColumn, dateColumn, countColumn];
      break;
    }
    case "most-solves":
    case "most-solves-person-competition":
    case "most-solves-competition": {
      const competition = f.statistic === "most-solves-competition";
      const personalCompetition =
        f.statistic === "most-solves-person-competition";
      // Each grouping follows an index of the entries: the primary key is competition-first,
      // and `by_person` is competitor-first and covers the counts, so a competitor's total
      // comes out of one ordered scan without summing each competition on the way.
      const key = competition
        ? "e.competition_id"
        : personalCompetition
          ? "e.competition_id, e.person_id"
          : "e.person_id";
      let counts = `SELECT ${key}, SUM(e.solves) AS solves, SUM(e.attempts) AS attempts FROM ${source} ${rowJoins()} WHERE ${rowConditions()} GROUP BY ${key}`;
      if (personalCompetition) {
        // Pick each competitor's best competition before attaching names: which competition
        // wins does not depend on who the competitor is, and the ranking sorts every
        // person-and-competition pair in the export.
        counts = `SELECT * FROM (SELECT counts.*, ROW_NUMBER() OVER (PARTITION BY person_id ORDER BY solves DESC, attempts ASC, competition_id) AS personal_rank FROM (${counts}) counts) best WHERE personal_rank=1`;
      }
      sql = competition
        ? withCompetitionNames(counts)
        : withPersonNames(counts);
      if (personalCompetition) sql = withCompetitionNames(sql, { date: false });
      columns = [
        competition ? competitionColumn : personColumn,
        ...(competition ? [] : [countryColumn]),
        { key: "solves", label: "Solves" },
        { key: "attempts", label: "Attempts" },
        ...(personalCompetition ? [competitionColumn] : []),
      ];
      order = "solves DESC, attempts ASC";
      break;
    }
    case "average-solves-per-competition": {
      // One ordered scan of `by_person`, like the personal solves above.
      const averages = `SELECT e.person_id, SUM(e.solves) AS solves, COUNT(DISTINCT e.competition_id) AS competitions FROM ${source} ${rowJoins()} WHERE ${rowConditions({ extras: ["e.attempts>0"] })} GROUP BY e.person_id HAVING competitions>=${MIN_AVERAGE_COMPETITIONS}`;
      sql = `SELECT a.*, ROUND(a.solves/a.competitions, 2) AS average FROM (${withPersonNames(averages)}) a`;
      columns = [
        personColumn,
        countryColumn,
        { key: "average", label: "Average" },
        { key: "solves", label: "Solves" },
        { key: "competitions", label: "Competitions" },
      ];
      // By the exact average, so only equal averages tie and not those that round alike.
      order = "solves*1e0/competitions DESC";
      break;
    }
    case "medal-collection": {
      // statistics_places holds only the results placed first to fourth, with linked rounds
      // as the one round they are ranked as (statistics_places.sql).
      const medals = `SELECT r.person_id, SUM(r.pos=1) AS gold, SUM(r.pos=2) AS silver, SUM(r.pos=3) AS bronze, COUNT(*) AS count FROM statistics_places r ${rowJoins()} WHERE ${rowConditions({ extras: [finalCondition(), "r.pos<=3"] })} GROUP BY r.person_id`;
      sql = withPersonNames(medals);
      columns = [
        personColumn,
        countryColumn,
        ...["gold", "silver", "bronze"].map((key) => ({
          key,
          label: key[0].toUpperCase() + key.slice(1),
        })),
        { key: "count", label: "Total" },
      ];
      order = "gold DESC, silver DESC, bronze DESC";
      break;
    }
    case "most-pos": {
      // Places 2 to 4, all in statistics_places; see medal-collection.
      const places = `SELECT r.person_id, COUNT(*) AS count FROM statistics_places r ${rowJoins()} WHERE ${rowConditions({ extras: [`r.pos=${f.pos}`, ...(f.include_dnf ? [] : ["r.best>0"])] })} GROUP BY r.person_id`;
      sql = withPersonNames(places);
      break;
    }
    case "top-100":
    case "top-100-appearances": {
      const roundValue = f.type === "single" ? "r.best" : "r.average";
      const eligibility = () => rowConditions({ extras: [`${roundValue}>0`] });
      // Every successful round supplies at least one attempt equal to its best, so the
      // 100th round best is a safe upper bound on the 100th attempt. Reading that bound off
      // the event's result index first leaves the rest of the query the few hundred rows
      // that can still qualify, rather than every successful round in the export. It has to
      // be a statement of its own: as a subquery the bound is unknown while MariaDB plans,
      // so it read every result in the export instead of that range of the index.
      const cutoffQuery = `SELECT MAX(round_value) AS value FROM (SELECT ${roundValue} AS round_value FROM results r ${rowJoins()} WHERE ${eligibility()} ORDER BY round_value LIMIT 100) fastest_rounds`;
      preparation = { sql: cutoffQuery, params: params.splice(0) };
      const cutoff: number | null = prepared[0]?.value ?? null;
      // The competitor, their nationality at the time and the competition are names on at
      // most a few hundred qualifying rows. Reading them inside the scan instead lets
      // MariaDB drive the plan from all of countries and visit every result of each.
      const rounds = `SELECT r.id AS result_id, r.person_id, r.country_id, r.competition_id, r.event_id, ${roundValue} AS round_value FROM results r ${rowJoins()} WHERE ${eligibility()} AND ${roundValue}<=?`;
      params.push(cutoff);
      if (f.type === "single") params.push(cutoff);
      const named = `SELECT s.result_id, s.person_id, p.name AS person_name, rc.name AS country_name, s.competition_id, c.name AS competition_name, s.event_id, s.round_value, s.value${f.type === "single" ? ", s.attempt_number" : ""}, s.result_rank FROM (SELECT eligible.*, RANK() OVER (ORDER BY value) AS result_rank FROM eligible) s JOIN persons p ON p.wca_id=s.person_id AND p.sub_id=1 JOIN countries rc ON rc.id=s.country_id JOIN competitions c ON c.id=s.competition_id WHERE s.result_rank<=100`;
      sql = `WITH eligible_rounds AS (${rounds}), eligible AS (
        SELECT er.*, ${f.type === "single" ? "a.value, a.attempt_number" : "er.round_value AS value"}
        FROM eligible_rounds er${f.type === "single" ? " JOIN result_attempts a ON a.result_id=er.result_id WHERE a.value>0 AND a.value<=?" : ""}
      ) ${named}`;
      if (f.statistic === "top-100-appearances") {
        sql = `WITH top_results AS (${sql}) SELECT person_id, MAX(person_name) AS person_name, MAX(country_name) AS country_name, COUNT(*) AS count FROM top_results GROUP BY person_id`;
      } else {
        if (f.type === "average") {
          sql = `WITH top_results AS (${sql}) SELECT top_results.*, (SELECT JSON_ARRAYAGG(a.value ORDER BY a.attempt_number) FROM result_attempts a WHERE a.result_id=top_results.result_id) AS attempts_detail FROM top_results`;
        }
        columns = [
          personColumn,
          countryColumn,
          resultColumn,
          competitionColumn,
          ...(f.type === "average"
            ? [
                {
                  key: "attempts_detail",
                  label: "Attempts",
                  format: "attempts" as const,
                },
              ]
            : []),
        ];
        order = "value ASC";
      }
      break;
    }
    case "uncrowned-kings":
    case "podium-missers":
    case "record-missers": {
      resultType =
        f.statistic === "record-missers" ? f.type : preferredType(f.events[0]);
      const value = resultType === "single" ? "best" : "average";
      // statistics_event_bests holds each competitor's best per event and nationality at the
      // time, with the records flagged, and statistics_places the finishes, so both sides
      // read one index range of the event rather than all its results.
      const disqualifying =
        f.statistic === "record-missers"
          ? { table: "statistics_event_bests", condition: `x.${resultType}_record=1` }
          : {
              table: "statistics_places",
              condition: `${finalCondition("x")} AND x.pos<=${f.statistic === "uncrowned-kings" ? 1 : 3}`,
            };
      const where = rowConditions({ extras: [`r.${value}>0`], year: false });
      // Collect the competitors to exclude in one pass over the event. As a correlated
      // NOT EXISTS this ran once per candidate instead.
      params.push(f.events[0]);
      const disqualifiedRegion = world ? "" : ` AND ${regionCondition("xc")}`;
      const disqualified = `SELECT x.person_id FROM ${disqualifying.table} x${world ? "" : " JOIN countries xc ON xc.id=x.country_id"} WHERE x.event_id=? AND ${disqualifying.condition}${disqualifiedRegion}`;
      const bests = `SELECT r.person_id, MAX(r.event_id) AS event_id, MIN(r.${value}) AS value FROM statistics_event_bests r ${rowJoins()} WHERE ${where} AND r.person_id NOT IN (${disqualified}) GROUP BY r.person_id`;
      sql = withPersonNames(bests);
      columns = [personColumn, countryColumn, resultColumn];
      order = "value ASC";
      break;
    }
    case "records-person":
    case "records-competition": {
      const competition = f.statistic === "records-competition";
      const key = competition ? "r.competition_id" : "r.person_id";
      const recordSum = (condition: string) =>
        ["single", "average"]
          .map(
            (type) =>
              `SUM(CASE WHEN COALESCE(r.regional_${type}_record,'') ${condition} THEN 1 ELSE 0 END)`,
          )
          .join("+");
      const counts = `SELECT ${key}, ${recordSum("='WR'")} AS wr, ${recordSum("NOT IN ('','WR','NR')")} AS cr, ${recordSum("='NR'")} AS nr FROM statistics_records r ${rowJoins()} WHERE ${rowConditions()} GROUP BY ${key}`;
      const scored = `SELECT records.*, wr*10+cr*5+nr AS score FROM (${counts}) records WHERE wr+cr+nr>0`;
      sql = competition
        ? withCompetitionNames(scored)
        : withPersonNames(scored);
      columns = [
        competition ? competitionColumn : personColumn,
        ...["score", "wr", "cr", "nr"].map((key) => ({
          key,
          label: key.toUpperCase(),
        })),
      ];
      order = "score DESC, wr DESC, cr DESC, nr DESC";
      break;
    }
    case "oldest-standing-records": {
      const value = f.type === "single" ? "best" : "average";
      const regional = regionCondition("pc");
      const ids = eventIds.map(() => "?").join(",");
      params.push(...eventIds);
      const achievedIn = world ? "" : ` AND ${regionCondition("rc")}`;
      // Start from the ranks table: `rank=1` leaves a couple of dozen rows to look results
      // up for. Left to choose, MariaDB starts from competitions and reaches the rank
      // condition only after joining every result in the export to it.
      const recordResults = `SELECT STRAIGHT_JOIN r.person_id, p.name AS person_name, pc.name AS country_name, r.event_id, r.best AS value, rs.competition_id, c.name AS competition_name, c.start_date AS date, ROW_NUMBER() OVER (PARTITION BY r.person_id,r.event_id ORDER BY c.start_date, c.id, rs.id) AS first_achievement FROM ranks_${f.type} r ${currentJoins} JOIN results rs ON rs.person_id=r.person_id AND rs.event_id=r.event_id AND rs.${value}=r.best JOIN competitions c ON c.id=rs.competition_id${world ? "" : " JOIN countries rc ON rc.id=rs.country_id"} WHERE ${regional} AND r.${rankField}=1 AND r.event_id IN (${ids})${achievedIn}${f.gender === "all" ? "" : " AND p.gender=?"}`;
      if (f.gender !== "all") params.push(f.gender);
      params.push(
        options.export_timestamp?.slice(0, 10) ||
          new Date().toISOString().slice(0, 10),
      );
      sql = `WITH achievements AS (${recordResults}) SELECT achievements.*, DATEDIFF(?,date) AS days FROM achievements WHERE first_achievement=1`;
      columns = [
        personColumn,
        countryColumn,
        { key: "event_name", label: "Event" },
        resultColumn,
        { key: "days", label: "Days" },
        { key: "date", label: "Set", format: "date" },
        competitionColumn,
      ];
      order = "date ASC";
      break;
    }
    case "all-events-achiever": {
      const personFilters = [regionCondition("pc")];
      if (f.gender !== "all") {
        personFilters.push("p.gender=?");
        params.push(f.gender);
      }
      sql = `WITH requirements AS (
        SELECT e.id AS event_id, 'single' AS type FROM events e WHERE e.\`rank\`<900
        UNION ALL SELECT e.id,'average' FROM events e WHERE e.\`rank\`<900 AND e.id IN (${
          options.events
            .filter((e) => e.has_average)
            .map((e) => `'${e.id}'`)
            .join(",") || "NULL"
        })
      ), single_counts AS (
        SELECT r.person_id,COUNT(DISTINCT r.event_id) AS singles FROM ranks_single r
        JOIN events e ON e.id=r.event_id WHERE e.\`rank\`<900 GROUP BY r.person_id
      ), average_counts AS (
        SELECT r.person_id,COUNT(DISTINCT r.event_id) AS averages FROM ranks_average r
        JOIN events e ON e.id=r.event_id WHERE e.\`rank\`<900 GROUP BY r.person_id
      ), candidates AS (
        SELECT r.person_id FROM single_counts r ${currentJoins}
        LEFT JOIN average_counts a ON a.person_id=r.person_id WHERE ${personFilters.join(" AND ")}
        AND r.singles=${options.events.length} AND COALESCE(a.averages,0)=${options.events.filter((e) => e.has_average).length}
      ), first_results AS (
        SELECT STRAIGHT_JOIN r.person_id,r.event_id,q.type,MIN(c.end_date) AS date FROM candidates t
        JOIN results r ON r.person_id=t.person_id JOIN competitions c ON c.id=r.competition_id
        JOIN requirements q ON q.event_id=r.event_id AND ((q.type='single' AND r.best>0) OR (q.type='average' AND r.average>0))
        GROUP BY r.person_id,r.event_id,q.type
      ), completed AS (
        SELECT person_id,MAX(date) AS finish_date FROM first_results GROUP BY person_id
      ) SELECT STRAIGHT_JOIN t.person_id,MAX(p.name) AS person_name,MAX(pc.name) AS country_name,
        MIN(c.start_date) AS start_date,t.finish_date,DATEDIFF(t.finish_date,MIN(c.start_date))+1 AS days,
        COUNT(DISTINCT CASE WHEN c.end_date<=t.finish_date THEN c.id END) AS competitions
        FROM completed t JOIN results r ON r.person_id=t.person_id ${currentJoins} JOIN competitions c ON c.id=r.competition_id GROUP BY t.person_id,t.finish_date`;
      columns = [
        personColumn,
        countryColumn,
        { key: "days", label: "Days" },
        { key: "start_date", label: "First competition", format: "date" },
        { key: "finish_date", label: "Completed", format: "date" },
        { key: "competitions", label: "Competitions" },
      ];
      order = "days ASC";
      break;
    }
    case "best-podiums": {
      const event = f.events[0];
      resultType = preferredType(event);
      const fm = event === "333fm";
      const multi = event === "333mbf";
      if (fm) resultType = "average";
      const value = fm
        ? "COALESCE(a.moves/a.solves*100,r.best*100)"
        : resultType === "single"
          ? "r.best"
          : "r.average";
      const where = rowConditions({
        extras: [finalCondition(), "r.pos<=3", ...(fm ? [] : [`${value}>0`])],
      });
      sql = `WITH podium AS (SELECT r.competition_id,c.name AS competition_name,c.start_date AS date,r.person_id,p.name AS person_name,r.event_id,r.pos,${value} AS value${fm ? ", COALESCE(a.moves,r.best) AS moves, COALESCE(a.solves,1) AS solves" : ""} FROM statistics_places r ${rowJoins({ person: true, competition: true })} ${fm ? "LEFT JOIN (SELECT a.result_id,SUM(CASE WHEN a.value>0 THEN a.value ELSE 0 END) AS moves,SUM(a.value>0) AS solves FROM result_attempts a JOIN statistics_places fm ON fm.id=a.result_id WHERE fm.event_id='333fm' AND fm.round_type_id IN ('c','f') AND fm.pos<=3 GROUP BY a.result_id HAVING solves>0) a ON a.result_id=r.id" : ""} WHERE ${where}) SELECT competition_id,MAX(competition_name) AS competition_name,MAX(date) AS date,MAX(event_id) AS event_id, ${fm ? "CASE WHEN COUNT(*)>3 THEN SUM(DISTINCT value)/3 ELSE SUM(moves)*100/SUM(solves) END" : "CASE WHEN COUNT(*)>3 THEN SUM(DISTINCT value) ELSE SUM(value) END"} AS score, ${multi ? "SUM(99-FLOOR(value/10000000))" : fm ? "CASE WHEN COUNT(*)>3 THEN SUM(DISTINCT value) ELSE SUM(moves)*300/SUM(solves) END" : "CASE WHEN COUNT(*)>3 THEN SUM(DISTINCT value) ELSE SUM(value) END"} AS value,JSON_ARRAYAGG(JSON_OBJECT('person_id',person_id,'person_name',person_name,'pos',pos,'value',value)) AS podium FROM podium GROUP BY competition_id HAVING COUNT(*)>=3 AND COUNT(DISTINCT pos)<=3`;
      columns = [
        competitionColumn,
        dateColumn,
        {
          key: "value",
          label: multi ? "Total points" : "Sum",
          ...(multi ? {} : { format: "result" as const }),
        },
        {
          key: "mean",
          label: multi ? "Mean points" : "Mean",
          ...(multi ? {} : { format: "result" as const }),
        },
        { key: "podium", label: "Podium", format: "podium" },
      ];
      order = "score ASC";
      break;
    }
    default:
      throw new StatisticsInputError("Unknown statistic");
  }
  // Rank before pagination so ties, including ties across page boundaries, stay correct.
  const stableOrder =
    f.statistic === "sum-of-country-ranks"
      ? "country_name, country_id"
      : "person_name, person_id";
  const fallbackOrder =
    columns.some((c) => c.format === "competition") &&
    !columns.some((c) => c.format === "person")
      ? "competition_id"
      : stableOrder;
  const rowOrder =
    f.statistic === "top-100"
      ? `${fallbackOrder}, result_id${f.type === "single" ? ", attempt_number" : ""}`
      : f.statistic === "oldest-standing-records"
        ? `${fallbackOrder}, event_id`
        : fallbackOrder;
  const ranked = `WITH standings AS (${sql}) SELECT standings.*, RANK() OVER (ORDER BY ${order}) AS rank, COUNT(*) OVER () AS total FROM standings`;
  return {
    sql: `${ranked} ORDER BY ${order}, ${rowOrder} LIMIT ? OFFSET ?`,
    params: [...params, f.page_size, (f.page - 1) * f.page_size],
    columns,
    resultType,
    countSql: `WITH standings AS (${sql}) SELECT COUNT(*) AS total FROM standings`,
    countParams: params,
    preparation,
  };
}

// Keep at most one export's worth of rosters in flight per process. Requests
// for the same chunk are already coalesced by createStatisticsService.
const MAX_PAIR_JOBS = 3; // One running and two waiting, before loading rosters.
let pairJobs = 0;
let pairQueue = Promise.resolve();
function releasePairJob() {
  pairJobs--;
}

async function competitionPairs(
  pool: Pool,
  sql: string,
  params: (string | number | null)[],
  rosterFilters: RosterFilters,
  { page, page_size }: StatisticsFilters,
) {
  const [rosterRows] = await pool.query<RowDataPacket[]>(
    statisticsStatement(sql),
    params,
  );
  const { rows, total } = await new Promise<PairPage>((resolve, reject) => {
    const worker = new Worker(require.resolve("./competition_pairs_worker"), {
      workerData: {
        rosters: rosterRows.map((row) => row.roster),
        filters: rosterFilters,
        offset: (page - 1) * page_size,
        limit: page_size,
      },
    });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code !== 0)
        reject(new Error(`Competition pairs worker exited with code ${code}`));
    });
  });
  if (!rows.length) return { rows: [], total };
  const ids = new Set(rows.flatMap((r) => [r.person_id, r.partner_id]));
  const [people] = await pool.query<RowDataPacket[]>(
    statisticsStatement(`SELECT p.wca_id, p.name, pc.name AS country_name
          FROM persons p JOIN countries pc ON pc.id=p.country_id
          WHERE p.sub_id=1 AND p.wca_id IN (?)`),
    [[...ids]],
  );
  const names = new Map(people.map((p) => [p.wca_id, p]));
  return {
    total,
    rows: rows.map((row) => {
      const first = names.get(row.person_id);
      const second = names.get(row.partner_id);
      return {
        ...row,
        person_name: first?.name ?? row.person_id,
        country_name: first?.country_name ?? null,
        partner_name: second?.name ?? row.partner_id,
        partner_country_name: second?.country_name ?? null,
      };
    }),
  };
}

export async function getStatistics(
  pool: Pool,
  filters: StatisticsFilters,
  options: StatisticsOptions,
) {
  let query = buildStatisticsQuery(filters, options);
  if (query.preparation) {
    const [prepared] = await pool.query<RowDataPacket[]>(
      statisticsStatement(query.preparation.sql),
      query.preparation.params,
    );
    query = buildStatisticsQuery(filters, options, prepared);
  }
  const response = {
    filters,
    columns: query.columns,
    page: filters.page,
    page_size: filters.page_size,
    result_type: query.resultType,
    export_timestamp: options.export_timestamp,
  };
  if (query.pairs) {
    if (pairJobs >= MAX_PAIR_JOBS) throw new QueueFullError();
    pairJobs++;
    const { pairs } = query;
    const task = pairQueue.then(() =>
      competitionPairs(pool, query.sql, query.params, pairs, filters),
    );
    pairQueue = task.then(releasePairJob, releasePairJob);
    return { ...response, ...(await task) };
  }
  const [rows] = await pool.query<RowDataPacket[]>(
    statisticsStatement(query.sql),
    query.params,
  );
  let total = Number(rows[0]?.total || 0);
  if (!rows.length && filters.page > 1) {
    const [[count]] = await pool.query<RowDataPacket[]>(
      statisticsStatement(query.countSql),
      query.countParams,
    );
    total = Number(count.total);
  }
  return {
    ...response,
    rows: rows.map((row) => {
      const result: Record<string, unknown> = { ...row };
      delete result.total;
      if (row.event_id)
        result.event_name =
          options.events.find((e) => e.id === row.event_id)?.name ||
          row.event_id;
      if (row.podium) {
        result.podium =
          typeof row.podium === "string" ? JSON.parse(row.podium) : row.podium;
        result.mean = Number(row.value) / 3;
      }
      if (row.attempts_detail)
        result.attempts_detail =
          typeof row.attempts_detail === "string"
            ? JSON.parse(row.attempts_detail)
            : row.attempts_detail;
      for (const id of Object.keys(row).filter((k) =>
        k.startsWith("penalty_"),
      )) {
        const event = id.slice(8);
        if (row[event] === null) result[event] = row[id];
        delete result[id];
      }
      return result;
    }),
    total,
  };
}

// Pages are computed ten at a time: the chunk holding a page is what gets cached, stored
// and looked up.
export function chunkFiltersFor(filters: StatisticsFilters): StatisticsFilters {
  return {
    ...filters,
    page: Math.floor((filters.page - 1) / 10) + 1,
    page_size: filters.page_size * 10,
  };
}

// The first chunk of every statistic's default view is computed after each import and
// stored in `statistics_defaults` (compute_statistics_defaults.sh), so the view a visitor
// lands on is answered without running the statistic, even right after an import or a
// restart has emptied the in-memory cache. The key hashes the statement itself, and the one
// it is prepared by, as well as the export and the filters, so after a deploy that changes a
// statistic's query the stored answer from the previous code no longer matches and the
// statistic runs live instead.
export function storedChunkKey(
  chunkFilters: StatisticsFilters,
  options: StatisticsOptions,
): string {
  const query = buildStatisticsQuery(chunkFilters, options);
  return createHash("sha1")
    .update(
      JSON.stringify([
        options.export_timestamp,
        chunkFilters,
        query.sql,
        query.params,
        ...(query.preparation ? [query.preparation] : []),
      ]),
    )
    .digest("hex");
}

// Only ever a shortcut: a missing table, a missing row or any error means the statistic
// runs as it would without the stored answers.
export async function readStoredChunk(
  pool: Pool,
  key: string,
): Promise<Awaited<ReturnType<typeof getStatistics>> | undefined> {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SET STATEMENT max_statement_time=${statementTimeout()} FOR SELECT value FROM statistics_defaults WHERE chunk_key=?`,
      [key],
    );
    const value = rows[0]?.value;
    return typeof value === "string" ? JSON.parse(value) : undefined;
  } catch (error) {
    if (isQueueFull(error)) throw error;
    return undefined;
  }
}

// Results are immutable within a WCA export. Cache ten adjacent pages per query,
// bounded by row count, and share their computation across concurrent requests.
export function createStatisticsService(pool: Pool) {
  type Result = Awaited<ReturnType<typeof getStatistics>>;
  let optionsCache: { value: StatisticsOptions; expires: number } | undefined;
  let pendingOptions: Promise<StatisticsOptions> | undefined;
  const cache = new Map<string, Result>();
  const pending = new Map<string, Promise<Result>>();
  const chunks = new Map<string, { value: Result; expires: number }>();
  const pendingChunks = new Map<string, Promise<Result>>();
  let cachedRows = 0;
  const options = async () => {
    if (optionsCache && optionsCache.expires > Date.now())
      return optionsCache.value;
    if (!pendingOptions) {
      pendingOptions = (async () => {
        if (optionsCache?.value.export_timestamp) {
          const [[row]] = await pool.query<RowDataPacket[]>(
            `SET STATEMENT max_statement_time=${statementTimeout()} FOR SELECT value FROM wca_statistics_metadata WHERE field='export_timestamp' LIMIT 1`,
          );
          if (row?.value === optionsCache.value.export_timestamp) {
            optionsCache.expires = Date.now() + 60000;
            return optionsCache.value;
          }
        }
        const value = await getStatisticsOptions(pool);
        // Drop references to previous exports instead of waiting for eviction.
        cache.clear();
        chunks.clear();
        cachedRows = 0;
        optionsCache = { value, expires: Date.now() + 60000 };
        return value;
      })().finally(() => {
        pendingOptions = undefined;
      });
    }
    return pendingOptions;
  };
  const getChunk = async (
    filters: StatisticsFilters,
    metadata: StatisticsOptions,
  ) => {
    const chunkFilters = chunkFiltersFor(filters);
    const key = JSON.stringify([metadata.export_timestamp, chunkFilters]);
    const hit = chunks.get(key);
    if (hit && hit.expires > Date.now()) {
      chunks.delete(key);
      chunks.set(key, hit);
      return hit.value;
    }
    if (hit) {
      chunks.delete(key);
      cachedRows -= hit.value.rows.length;
    }
    if (pendingChunks.has(key)) return pendingChunks.get(key)!;
    // Stored answers are keyed on the export, so without its timestamp there is none.
    const stored = metadata.export_timestamp
      ? readStoredChunk(pool, storedChunkKey(chunkFilters, metadata))
      : Promise.resolve(undefined);
    const task = stored
      .then((hit) => hit ?? getStatistics(pool, chunkFilters, metadata))
      .then((value) => {
        // An older in-flight export must not repopulate the cache after a refresh.
        if (optionsCache?.value !== metadata) return value;
        while (
          chunks.size &&
          (chunks.size >= 100 || cachedRows + value.rows.length > 10000)
        ) {
          const oldest = chunks.keys().next().value!;
          cachedRows -= chunks.get(oldest)!.value.rows.length;
          chunks.delete(oldest);
        }
        chunks.set(key, {
          value,
          expires: metadata.export_timestamp ? Infinity : Date.now() + 300000,
        });
        cachedRows += value.rows.length;
        return value;
      })
      .finally(() => {
        pendingChunks.delete(key);
      });
    pendingChunks.set(key, task);
    return task;
  };
  return {
    options,
    async get(query: Record<string, unknown>) {
      const metadata = await options();
      const filters = parseStatisticsFilters(query, metadata);
      const key = JSON.stringify([metadata.export_timestamp, filters]);
      // Without export metadata, use the finite chunk lifetime rather than page caching.
      if (metadata.export_timestamp && cache.has(key)) return cache.get(key)!;
      if (pending.has(key)) return pending.get(key)!;
      const task = getChunk(filters, metadata)
        .then((chunk) => {
          const offset = ((filters.page - 1) % 10) * filters.page_size;
          const value = {
            ...chunk,
            filters,
            page: filters.page,
            page_size: filters.page_size,
            rows: chunk.rows.slice(offset, offset + filters.page_size),
          };
          if (optionsCache?.value === metadata && metadata.export_timestamp) {
            if (cache.size >= 100) cache.delete(cache.keys().next().value!);
            cache.set(key, value);
          }
          return value;
        })
        .finally(() => {
          pending.delete(key);
        });
      pending.set(key, task);
      return task;
    },
  };
}
