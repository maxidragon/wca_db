import * as dotenv from "dotenv";
dotenv.config();
import mysql, { Connection } from "mysql2";
import { targetDatabase } from "./compute_best_ever_ranks";
import {
  loadAttemptsOfMainEvent,
  loadCareers,
  loadCompetitions,
  loadCountries,
  loadEvents,
  loadPeople,
  loadScrambles,
  loadStaff,
  loadYearResults,
  query,
} from "./wrapped/data";
import { wrappedCodeVersion } from "./wrapped/code_version";
import { createWrappedBuilder } from "./wrapped/document";
import { loadNationalPodiums } from "./wrapped/nationals";
import { WRAPPED_YEARS } from "./wrapped/years";

/**
 * Wrapped: one row per competitor and year with everything a public page about their year
 * shows, as one JSON document (its format is in wrapped/format.ts).
 *
 * The page answers questions no query can answer while somebody waits: who they met at the
 * most competitions, how their world rank moved, which round got away by the least. All of it
 * comes from the same few passes over the export, so it is computed for everybody at once.
 */

const TABLE = "wrapped";
const BUILD_TABLE = "wrapped_new";
const OLD_TABLE = "wrapped_old";

const INSERT_CHUNK = 500;

export async function computeWrapped(
  connection: Connection,
  years: readonly number[] = WRAPPED_YEARS
): Promise<number> {
  const started = Date.now();
  const log = (message: string) =>
    console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${message}`);

  await query(connection, `DROP TABLE IF EXISTS ${BUILD_TABLE}`);
  await query(
    connection,
    `CREATE TABLE ${BUILD_TABLE} (
       person_id VARCHAR(10) NOT NULL,
       year SMALLINT NOT NULL,
       data MEDIUMTEXT NOT NULL,
       PRIMARY KEY (person_id, year)
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
       COMMENT='${wrappedCodeVersion()}'`
  );
  let written = 0;
  for (const year of years) written += await writeYear(connection, year, log);

  // Swap the finished table in, so the API keeps serving the previous one until now.
  await query(connection, `DROP TABLE IF EXISTS ${OLD_TABLE}`);
  const existing = await query(connection, `SHOW TABLES LIKE '${TABLE}'`);
  await query(
    connection,
    existing.length > 0
      ? `RENAME TABLE ${TABLE} TO ${OLD_TABLE}, ${BUILD_TABLE} TO ${TABLE}`
      : `RENAME TABLE ${BUILD_TABLE} TO ${TABLE}`
  );
  await query(connection, `DROP TABLE IF EXISTS ${OLD_TABLE}`);
  log(`Done, ${written} years stored in ${TABLE}.`);
  return written;
}

async function writeYear(
  connection: Connection,
  year: number,
  log: (message: string) => void
): Promise<number> {
  const competitions = await loadCompetitions(connection, `${year + 1}-01-01`);
  const firstFrom = (date: string) => {
    const index = competitions.findIndex(({ start }) => start >= date);
    return index < 0 ? competitions.length : index;
  };
  const firstOfYear = firstFrom(`${year}-01-01`);
  const countries = await loadCountries(connection);
  const people = await loadPeople(connection, countries);
  const events = await loadEvents(connection);
  const personIndex = new Map(people.map(({ id }, index) => [id, index]));
  const eventIndex = new Map(events.map((id, index) => [id, index]));

  const results = await loadYearResults(
    connection,
    competitions,
    firstOfYear,
    personIndex,
    eventIndex
  );
  log(`${year}: ${results.person.length} results in ${results.rounds.length} rounds`);

  const inYear = new Uint8Array(people.length);
  for (const person of results.person) inYear[person] = 1;
  const careers = await loadCareers(
    connection,
    competitions,
    firstOfYear,
    personIndex,
    eventIndex,
    inYear
  );
  const nationalPodiums = await loadNationalPodiums(
    connection,
    competitions,
    personIndex,
    eventIndex
  );
  log(`${year}: read everybody's career`);

  const withResults = new Map(
    results.rounds.map(({ competition }) => [competitions[competition].id, competition])
  );
  const staff = {
    delegated: await loadStaff(connection, "delegated", withResults, personIndex),
    organized: await loadStaff(connection, "organized", withResults, personIndex),
  };
  const builder = createWrappedBuilder(
    { year, countries, people, events, competitions, results, careers, nationalPodiums },
    staff
  );
  const scrambles = await loadScrambles(connection, builder.scramblesNeeded);
  const lastYear = await loadAttemptsOfMainEvent(
    connection,
    competitions.slice(0, firstOfYear),
    firstFrom(`${year - 1}-01-01`),
    personIndex,
    eventIndex,
    builder.mainEvents
  );
  log(`${year}: read scrambles and last year's solves`);

  for (let first = 0; first < builder.people.length; first += INSERT_CHUNK) {
    const rows = builder.people
      .slice(first, first + INSERT_CHUNK)
      .map((person) => [
        people[person].id,
        year,
        JSON.stringify(builder.build(person, scrambles, lastYear)),
      ]);
    await query(connection, `INSERT INTO ${BUILD_TABLE} VALUES ?`, [rows]);
  }
  log(`${year}: ${builder.people.length} people`);
  return builder.people.length;
}

async function main(): Promise<void> {
  const connection = mysql.createConnection({
    host: process.env.DB_HOST || "localhost",
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASS || "",
    database: targetDatabase(process.argv, process.env),
    dateStrings: true,
  });
  try {
    await computeWrapped(connection);
  } finally {
    connection.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
