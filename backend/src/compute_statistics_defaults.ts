import * as dotenv from "dotenv";
dotenv.config();
import mysql, { Pool, RowDataPacket } from "mysql2/promise";
import { STATISTICS } from "./statistics_catalog";
import {
  chunkFiltersFor,
  getStatistics,
  getStatisticsOptions,
  parseStatisticsFilters,
  storedChunkKey,
} from "./statistics";

/**
 * Stores the first chunk (pages 1 to 10) of every statistic's default view in
 * `statistics_defaults`, so the page a visitor lands on never waits for a statistic to run.
 *
 * Incremental: a chunk whose key is already stored is skipped, and rows whose key no longer
 * matches any statistic are deleted at the end. Keys hash the export, the filters and the
 * statement, so after an import every chunk is new, and after a deploy only the statistics
 * whose query changed are recomputed. That makes the same run right for both, and safe to
 * repeat.
 *
 * Runs against the database named on the command line, so update_database.sh can fill the
 * staging database before the swap while the environment still names the live one.
 */
export async function computeStatisticsDefaults(pool: Pool): Promise<void> {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS statistics_defaults (
      chunk_key CHAR(40) NOT NULL PRIMARY KEY,
      statistic VARCHAR(64) NOT NULL,
      value LONGTEXT NOT NULL,
      computed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
  );
  const options = await getStatisticsOptions(pool);
  if (!options.export_timestamp) {
    // Stored answers are looked up by export, so without one they could never be used.
    console.log("No export timestamp in this database, nothing to store.");
    return;
  }
  const [existing] = await pool.query<RowDataPacket[]>(
    "SELECT chunk_key FROM statistics_defaults",
  );
  const stored = new Set(existing.map((row) => String(row.chunk_key)));
  const current = new Set<string>();
  let computed = 0;
  let failed = 0;
  for (const statistic of STATISTICS) {
    const filters = chunkFiltersFor(
      parseStatisticsFilters({ statistic: statistic.id }, options),
    );
    const key = storedChunkKey(filters, options);
    current.add(key);
    if (stored.has(key)) continue;
    const started = Date.now();
    try {
      const value = await getStatistics(pool, filters, options);
      await pool.query(
        "REPLACE INTO statistics_defaults (chunk_key, statistic, value) VALUES (?, ?, ?)",
        [key, statistic.id, JSON.stringify(value)],
      );
      computed++;
      console.log(`${statistic.id}: ${Date.now() - started} ms`);
    } catch (error) {
      // One statistic timing out must not cost the others theirs; it runs live instead.
      failed++;
      console.error(`${statistic.id}: not stored (${(error as Error).message})`);
    }
  }
  const outdated = [...stored].filter((key) => !current.has(key));
  if (outdated.length)
    await pool.query("DELETE FROM statistics_defaults WHERE chunk_key IN (?)", [
      outdated,
    ]);
  console.log(
    `Default statistics: ${computed} computed, ${current.size - computed - failed} already stored, ${failed} failed, ${outdated.length} outdated removed.`,
  );
}

async function main(): Promise<void> {
  // Nobody is waiting on this run, so every statistic gets the statements' ceiling rather
  // than the timeout sized for a visitor: under the default a minute, the slowest
  // statistics on a small buffer pool failed to be stored, and those are the ones a
  // visitor would otherwise wait for.
  process.env.QUERY_TIMEOUT_SECONDS = "300";
  const pool = mysql.createPool({
    host: process.env.DB_HOST || "localhost",
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASS || "",
    database: process.argv[2] || process.env.DB_NAME || "wca",
    connectionLimit: 1,
  });
  try {
    await computeStatisticsDefaults(pool);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
