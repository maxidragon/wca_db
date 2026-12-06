import mysql, { RowDataPacket } from "mysql2/promise";

// User-written SQL gets a hard execution budget enforced by the database itself: MariaDB kills
// the statement once it has run this long, which frees the pool connection instead of leaving
// a stale query behind after the HTTP request has already timed out on the client side.
export const QUERY_TIMEOUT_SECONDS = Number(process.env.QUERY_TIMEOUT_SECONDS) || 60;

// MariaDB: max_statement_time exceeded. Not in mysql2's error table, so match on errno.
const ER_STATEMENT_TIMEOUT = 1969;
// Raised when the statement was cancelled some other way, e.g. KILL QUERY by an admin.
const ER_QUERY_INTERRUPTED = 1317;

export function isQueryTimeout(err: any): boolean {
  return err?.errno === ER_STATEMENT_TIMEOUT || err?.errno === ER_QUERY_INTERRUPTED;
}

/** A query the Query Tool refuses to run, with a message meant for its author. */
export class QueryInputError extends Error {}

export type QueryPoolConfig =
  | { ok: true; options: mysql.PoolOptions }
  | { ok: false; reason: string };

/**
 * Connection settings for the pool user-written SQL runs on. The first word of a query is no
 * security boundary, so that pool connects as its own user, which create_query_user.sh grants
 * SELECT on the app database and nothing else. Without that user the Query Tool stays off
 * rather than falling back to the app's own account, which may hold FILE or write rights.
 */
export function queryPoolConfig(env: NodeJS.ProcessEnv = process.env): QueryPoolConfig {
  const user = (env.QUERY_DB_USER || "").trim();
  const appUser = env.DB_USER || "root";
  if (!user) return { ok: false, reason: "QUERY_DB_USER is not set" };
  if (user === appUser || user === "root") {
    return {
      ok: false,
      reason: `QUERY_DB_USER must be a read-only user of its own, not ${user}`,
    };
  }
  return {
    ok: true,
    options: {
      host: env.DB_HOST || "localhost",
      user,
      password: env.QUERY_DB_PASS || "",
      database: env.DB_NAME || "wca",
      waitForConnections: true,
      connectionLimit: 10,
      // Dates and times as the database stores them. Parsed into a JS Date they would reach the
      // page as a UTC timestamp, and a DATE would shift to the day before on a server east of UTC.
      dateStrings: true,
    },
  };
}

export function validateQuery(q: string): boolean {
  if (!q || typeof q !== "string") return false;
  const cleaned = q.trim().toUpperCase();

  const firstWord = cleaned.split(/\s+/)[0];
  if (["DESC", "DESCRIBE"].includes(firstWord)) return true;
  if (firstWord === "SELECT") return true;

  if (firstWord === "WITH") {
    return /^\s*WITH[\s\S]+SELECT/i.test(cleaned);
  }

  return false;
}

function queryWithTimeLimit(pool: mysql.Pool, sql: string) {
  return pool.query<RowDataPacket[]>(
    `SET STATEMENT max_statement_time=${QUERY_TIMEOUT_SECONDS} FOR ${sql}`
  );
}

function hasDuplicateColumnNames(fields: mysql.FieldPacket[] | undefined): boolean {
  if (!fields) return false;
  const names = fields.map((f) => f.name);
  return new Set(names).size !== names.length;
}

const DUPLICATE_COLUMNS_ERROR =
  "Query cannot have two identical column names. Please use AS to alias them.";

// The most rows one page may hold: a page is built in memory whole, so its size is bounded like
// every other result the backend serves. The page itself asks for 20.
export const MAX_PAGE_SIZE = 100;

export interface UserQueryResult {
  rows: RowDataPacket[];
  page: number;
  pageSize: number;
  total: number;
}

/**
 * Checks a Query Tool query and sorts it by how it may run: DESC as written, a SELECT with its
 * own LIMIT as written (at most 100 rows), any other SELECT with a LIMIT the server appends.
 */
function prepareUserQuery(q: string): { sql: string; ownLimit: boolean } {
  if (!validateQuery(q)) {
    throw new QueryInputError(
      "Only SELECT (with optional WITH) and DESC/DESCRIBE statements allowed"
    );
  }

  const sql = q.trim().replace(/;$/, "");
  const upper = sql.toUpperCase();
  if (!upper.startsWith("SELECT") && !upper.startsWith("WITH")) return { sql, ownLimit: true };

  const limitMatch = sql.match(/LIMIT\s+(\d+)/i);
  if (!limitMatch) return { sql, ownLimit: false };
  if (parseInt(limitMatch[1], 10) > 100) {
    throw new QueryInputError("LIMIT cannot exceed 100");
  }
  return { sql, ownLimit: true };
}

/**
 * Runs one Query Tool query on `pool`, which must be the read-only query pool. A query without
 * its own LIMIT is paginated; every statement it sends runs under the same time limit.
 */
export async function runUserQuery(
  pool: mysql.Pool,
  q: string,
  page: number,
  pageSize: number,
  log: (sql: string) => void = () => {}
): Promise<UserQueryResult> {
  if (!Number.isInteger(page) || page < 1) {
    throw new QueryInputError("page must be a whole number of at least 1");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new QueryInputError(`pageSize must be a whole number from 1 to ${MAX_PAGE_SIZE}`);
  }
  const { sql: baseQuery, ownLimit } = prepareUserQuery(q);

  if (ownLimit) {
    log(baseQuery);
    const [rows, fields] = await queryWithTimeLimit(pool, baseQuery);
    if (hasDuplicateColumnNames(fields)) throw new QueryInputError(DUPLICATE_COLUMNS_ERROR);
    return { rows, page: 1, pageSize: rows.length, total: rows.length };
  }

  const offset = (page - 1) * pageSize;
  const paginatedQuery = `${baseQuery} LIMIT ${pageSize} OFFSET ${offset}`;
  log(paginatedQuery);
  // The page and its total run side by side, each under the same time limit, so a slow query
  // costs one limit rather than two. Both must finish: a query whose rows are cheap but whose
  // total cannot be counted in time is still too heavy to serve.
  const [[rows, fields], [[countRow]]] = await Promise.all([
    queryWithTimeLimit(pool, paginatedQuery),
    queryWithTimeLimit(pool, `SELECT COUNT(*) as count FROM (${baseQuery}) as sub`),
  ]);
  if (hasDuplicateColumnNames(fields)) throw new QueryInputError(DUPLICATE_COLUMNS_ERROR);
  return { rows, page, pageSize, total: Number(countRow.count) };
}

// An export is held in memory whole before it is sent, so it is bounded like every other
// result the backend builds.
export const EXPORT_MAX_ROWS = 100_000;

export interface UserQueryExport {
  columns: string[];
  rows: RowDataPacket[];
}

/**
 * Runs one Query Tool query on `pool`, the read-only query pool, for a download: every row
 * rather than a page, in one statement under the same time limit. A result longer than
 * EXPORT_MAX_ROWS is refused rather than cut short, so a file never silently misses rows.
 */
export async function exportUserQuery(
  pool: mysql.Pool,
  q: string,
  log: (sql: string) => void = () => {}
): Promise<UserQueryExport> {
  const { sql: baseQuery, ownLimit } = prepareUserQuery(q);
  // One row past the cap tells a result at the cap from one over it.
  const sql = ownLimit ? baseQuery : `${baseQuery} LIMIT ${EXPORT_MAX_ROWS + 1}`;
  log(sql);
  const [rows, fields] = await queryWithTimeLimit(pool, sql);
  if (hasDuplicateColumnNames(fields)) throw new QueryInputError(DUPLICATE_COLUMNS_ERROR);
  if (rows.length > EXPORT_MAX_ROWS) {
    throw new QueryInputError(
      `The result has more than ${EXPORT_MAX_ROWS.toLocaleString("en")} rows, too many to export. Narrow it down with a WHERE clause.`
    );
  }
  // Field order, not the first row's keys: it holds for an empty result too.
  return { columns: (fields ?? []).map((f) => f.name), rows };
}

function csvField(value: unknown): string {
  if (value == null) return "";
  // A Date as the results table shows it, which is its JSON form.
  const text = value instanceof Date ? value.toISOString() : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** RFC 4180 CSV: a header row, then one line per row, CRLF line endings. NULL is an empty field. */
export function toCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const lines = [columns.map(csvField).join(",")];
  for (const row of rows) lines.push(columns.map((c) => csvField(row[c])).join(","));
  return lines.join("\r\n") + "\r\n";
}

/** Tables and columns of the database `pool` connects to, as far as its user can see them. */
export async function getSchema(
  pool: mysql.Pool
): Promise<Record<string, { columns: { name: string; type: string }[] }>> {
  const [tables] = await pool.query<RowDataPacket[]>(
    `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE()`
  );
  const [columns] = await pool.query<RowDataPacket[]>(
    `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
     ORDER BY TABLE_NAME, ORDINAL_POSITION`
  );

  const schema: Record<string, { columns: { name: string; type: string }[] }> = {};
  for (const t of tables) schema[t.TABLE_NAME] = { columns: [] };
  for (const c of columns) {
    schema[c.TABLE_NAME]?.columns.push({ name: c.COLUMN_NAME, type: c.DATA_TYPE });
  }
  return schema;
}
