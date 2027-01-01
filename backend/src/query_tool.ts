import { poolLimits } from "./database_queue";
import type { PoolConnection } from "mysql2";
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

export class QueryLimitError extends Error {}

const activeQueries = new Map<number, number>();

// Queries and exports share two slots per WCA account in this backend process.
// Count an operation once even when fetching a page and its count in parallel.
async function runStatements(
  wcaUserId: number,
  statement: string,
  log: (sql: string) => void,
  start: () => (Promise<void> | undefined)[]
) {
  const active = activeQueries.get(wcaUserId) ?? 0;
  if (active >= 2) {
    throw new QueryLimitError("You already have two queries or exports running. Wait for one to finish and try again.");
  }
  log(statement);
  const statements = start();
  activeQueries.set(wcaUserId, active + 1);
  // Report the first error promptly, but hold the slot until the other statement
  // has also finished. Closing the HTTP connection does not stop the SQL.
  void Promise.allSettled(statements).then(() => {
    const remaining = activeQueries.get(wcaUserId)! - 1;
    if (remaining) activeQueries.set(wcaUserId, remaining);
    else activeQueries.delete(wcaUserId);
  });
  await Promise.all(statements);
}

export type QueryPoolConfig =
  | { ok: true; options: mysql.PoolOptions }
  | { ok: false; reason: string };

/**
 * Connection settings for the pool user-written SQL runs on. The first word of a query is no
 * security boundary, so that pool connects as its own user, which create_query_user.sh grants
 * SELECT on the app database and nothing else. Without that user the Query Tool stays off
 * rather than falling back to the app's own account.
 */
export function queryPoolConfig(env: NodeJS.ProcessEnv = process.env): QueryPoolConfig {
  const user = (env.QUERY_DB_USER || "").trim();
  const appUser = env.DB_USER?.trim();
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
      ...poolLimits(10),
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

// The promise pool exposes the same read-only connections through its streaming API.
// Own the connection until the last row: a rejected result may still have rows in flight.
async function readRows(
  pool: mysql.Pool,
  sql: string,
  onRow: (row: RowDataPacket) => void,
  onColumns?: (columns: string[]) => void
): Promise<void> {
  const connection = await new Promise<PoolConnection>((resolve, reject) => {
    pool.pool.getConnection((err, conn) => (err ? reject(err) : resolve(conn)));
  });
  try {
    const query = connection.query(`SET STATEMENT max_statement_time=${QUERY_TIMEOUT_SECONDS} FOR ${sql}`);
    const stream = query.stream({ highWaterMark: 1 });
    // Network failures are emitted on the connection. Keep a handler on the command
    // too, since mysql2 detaches the stream's listeners when we stop reading early.
    const fail = (error: Error) => stream.destroy(error);
    connection.once("error", fail);
    query.on("error", fail);
    stream.on("fields", (fields: mysql.FieldPacket[]) => {
      try {
        const columns = fields.map((field) => field.name);
        if (new Set(columns).size !== columns.length) {
          throw new QueryInputError("Query cannot have two identical column names. Please use AS to alias them.");
        }
        onColumns?.(columns);
      } catch (error) {
        stream.destroy(error as Error);
      }
    });
    for await (const row of stream) onRow(row);
    connection.off("error", fail);
    connection.release();
  } catch (error) {
    connection.destroy();
    throw error;
  }
}

export const MAX_PAGE_SIZE = 100;
export const MAX_PAGE_BYTES = 5 * 1024 * 1024;
export const EXPORT_MAX_ROWS = 100_000;
export const EXPORT_MAX_BYTES = 32 * 1024 * 1024;

// Skip serialization of a row already too large in its raw form. In particular,
// JSON.stringify would expand binary cells into arrays of individual numbers.
// This is a lower bound. The encoded sizes below are the final checks.
function checkRawSize(values: unknown[], remaining: number, message: string) {
  for (const value of values) {
    if (typeof value === "string" || Buffer.isBuffer(value)) remaining -= value.length;
    if (remaining < 0) throw new QueryInputError(message);
  }
}

export interface UserQueryResult {
  rows: RowDataPacket[];
  page: number;
  pageSize: number;
  total: number;
}

// Strings, quoted names and plain comments, skipped the way MariaDB reads them: `--` opens a
// comment only before a space or a control character, and /*! and /*M! hold SQL that runs.
const SQL_LITERALS_AND_COMMENTS =
  /'(?:[^'\\]|\\[\s\S]|'')*'|"(?:[^"\\]|\\[\s\S]|"")*"|`(?:[^`]|``)*`|--(?=[\x00-\x20\x7f]|$)[^\n]*|#[^\n]*|\/\*(?!M?!)[\s\S]*?\*\//g;

/** Whether a query names a variable (`@name`, `@@name`) or has a comment MariaDB would run. */
function usesVariables(sql: string): boolean {
  return /@|\/\*M?!/.test(sql.replace(SQL_LITERALS_AND_COMMENTS, " "));
}

/**
 * Checks a Query Tool query and sorts it by how it may run: DESC as written, a SELECT with its
 * own LIMIT as written (at most 100 rows), any other SELECT with a LIMIT the server appends.
 */
function prepareUserQuery(q: string) {
  if (!validateQuery(q)) {
    throw new QueryInputError(
      "Only SELECT (with optional WITH) and DESC/DESCRIBE statements allowed"
    );
  }

  if (usesVariables(q)) {
    throw new QueryInputError(
      "Variables (@name) and executable comments (/*! */) are not supported. Use a window function such as ROW_NUMBER() for running values, and quote text that contains @."
    );
  }

  const sql = q.trim().replace(/;$/, "");
  if (/^DESC(?:RIBE)?(?:\s|$)/i.test(sql)) return { sql, describe: true, ownLimit: true };

  const limitMatch = sql.match(/LIMIT\s+(\d+)/i);
  if (!limitMatch) return { sql, ownLimit: false };
  if (parseInt(limitMatch[1], 10) > MAX_PAGE_SIZE) {
    throw new QueryInputError("LIMIT cannot exceed 100");
  }
  return { sql, ownLimit: true };
}

/**
 * Runs one Query Tool query on `pool`, which must be the read-only query pool. A query without
 * its own LIMIT is paginated; every statement it sends runs under the same time limit.
 */
export async function runUserQuery(
  wcaUserId: number,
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
  const { sql, ownLimit, describe } = prepareUserQuery(q);
  const statement = ownLimit ? sql : `${sql} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;

  // The text check in prepareUserQuery only selects the pagination strategy. Bound
  // the rows actually returned too. DESC always lists all columns of the table.
  const rows: RowDataPacket[] = [];
  let rowBytes = 0;
  let total = 0;
  const tooLarge = "The result page exceeds 5 MiB. Select fewer columns or smaller values.";
  await runStatements(wcaUserId, statement, log, () => [
    readRows(pool, statement, (row) => {
      if (!describe && rows.length >= (ownLimit ? MAX_PAGE_SIZE : pageSize)) {
        throw new QueryInputError("Too many rows for one page. Reduce the result or remove the LIMIT.");
      }
      checkRawSize(Object.values(row), MAX_PAGE_BYTES - rowBytes, tooLarge);
      rowBytes += Buffer.byteLength(JSON.stringify(row)) + (rows.length ? 1 : 0);
      if (rowBytes > MAX_PAGE_BYTES) throw new QueryInputError(tooLarge);
      rows.push(row);
    }),
    // Run the count alongside its page, under the same statement timeout.
    ownLimit ? undefined : readRows(pool, `SELECT COUNT(*) as count FROM (${sql}) as sub`, (row) => {
      total = Number(row.count);
    }),
  ]);

  const metadata = ownLimit
    ? { page: 1, pageSize: rows.length, total: rows.length }
    : { page, pageSize, total };
  // Include the JSON envelope, brackets and pagination fields in the response budget.
  if (rowBytes + Buffer.byteLength(JSON.stringify({ rows: [], ...metadata })) > MAX_PAGE_BYTES) {
    throw new QueryInputError(tooLarge);
  }
  return { rows, ...metadata };
}

function csvField(value: unknown): string {
  if (value == null) return "";
  // A Date as the results table shows it, which is its JSON form.
  const text = value instanceof Date ? value.toISOString() : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Keep only the encoded CSV until it is safe to send the entire attachment. */
export async function exportUserQuery(
  wcaUserId: number,
  pool: mysql.Pool,
  q: string,
  log: (sql: string) => void = () => {}
): Promise<Buffer> {
  const { sql, ownLimit } = prepareUserQuery(q);
  // One extra row distinguishes a complete file at the cap from an incomplete one.
  const statement = ownLimit ? sql : `${sql} LIMIT ${EXPORT_MAX_ROWS + 1}`;

  // Grow one buffer as needed, so sending a large export requires no second copy.
  let csv = Buffer.allocUnsafe(8192);
  let bytes = csv.write("\uFEFF");
  let columns: string[] = [];
  let count = 0;
  function append(values: unknown[]) {
    const tooLarge = "The CSV exceeds 32 MiB. Select fewer rows or columns.";
    checkRawSize(values, EXPORT_MAX_BYTES - bytes, tooLarge);
    const line = values.map(csvField).join(",") + "\r\n";
    const required = bytes + Buffer.byteLength(line);
    if (required > EXPORT_MAX_BYTES) throw new QueryInputError(tooLarge);
    if (required > csv.length) {
      const capacity = Math.min(EXPORT_MAX_BYTES, Math.max(csv.length * 2, required));
      const next = Buffer.allocUnsafe(capacity);
      csv.copy(next, 0, 0, bytes);
      csv = next;
    }
    bytes += csv.write(line, bytes);
  }

  await runStatements(wcaUserId, statement, log, () => [
    readRows(
      pool,
      statement,
      (row) => {
        if (++count > EXPORT_MAX_ROWS) {
          throw new QueryInputError(
            `The result has more than ${EXPORT_MAX_ROWS.toLocaleString("en")} rows, too many to export. Narrow it down with a WHERE clause.`
          );
        }
        append(columns.map((name) => row[name]));
      },
      (names) => {
        // Field order also supplies the header of an empty result.
        columns = names;
        append(columns);
      }
    ),
  ]);
  return csv.subarray(0, bytes);
}

export interface SchemaTable {
  columns: { name: string; type: string }[];
  /** The rows of a small lookup table, so the editor can complete its IDs. */
  values?: { id: string; name: string }[];
}

// Short lists that change with the export: the WCA adds and retires events.
const LOOKUP_TABLES = ["events", "round_types", "formats"];

/** Tables and columns of the database `pool` connects to, as far as its user can see them. */
export async function getSchema(pool: mysql.Pool): Promise<Record<string, SchemaTable>> {
  const [tables] = await pool.query<RowDataPacket[]>(
    `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE()`
  );
  const [columns] = await pool.query<RowDataPacket[]>(
    `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
     ORDER BY TABLE_NAME, ORDINAL_POSITION`
  );

  const schema: Record<string, SchemaTable> = {};
  for (const t of tables) schema[t.TABLE_NAME] = { columns: [] };
  for (const c of columns) {
    schema[c.TABLE_NAME]?.columns.push({ name: c.COLUMN_NAME, type: c.DATA_TYPE });
  }
  for (const table of LOOKUP_TABLES) {
    const names = new Set(schema[table]?.columns.map((c) => c.name));
    if (!names.has("id") || !names.has("name")) continue;
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, name FROM ${table} ORDER BY ${names.has("rank") ? "`rank`, " : ""}id LIMIT 100`
    );
    schema[table].values = rows.map(({ id, name }) => ({ id: String(id), name: String(name) }));
  }
  return schema;
}
