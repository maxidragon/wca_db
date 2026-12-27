import { Pool, RowDataPacket } from "mysql2/promise";

export const RESULT_TYPES = ["single", "average"] as const;
export type ResultType = (typeof RESULT_TYPES)[number];

const TIMEOUT_SECONDS = 30;

/** How many competitors past the result the first, cheap look for a regional rank reads. */
const NEARBY_COMPETITORS = 5000;
/** How many of them have to be from the region for their ranks to be trusted. */
const ENOUGH_FROM_REGION = 25;

const TABLES = {
  single: { ranks: "ranks_single", index: "index_ranks_single_on_event_rank" },
  average: { ranks: "ranks_average", index: "index_ranks_average_on_event_rank" },
} as const;

export interface Places {
  world: number;
  /** Null without a competitor, whose nationality names the region. */
  continent: number | null;
  country: number | null;
}

export interface WhatPlaceResult {
  event_id: string;
  type: ResultType;
  result: number;
  places: Places;
  person: {
    wca_id: string;
    name: string;
    country_name: string;
    continent_name: string;
  } | null;
  /** The competitor's personal best and its official ranks. A regional rank can be null. */
  current: { result: number; places: Places } | null;
}

interface PersonRow extends RowDataPacket {
  wca_id: string;
  name: string;
  country_id: string;
  country_name: string;
  continent_id: string;
  continent_name: string;
}

interface RankRow extends RowDataPacket {
  best: number;
  world_rank: number;
  continent_rank: number | null;
  country_rank: number | null;
}

type Region = { kind: "continent" | "country"; id: string };

function withTimeout(sql: string): string {
  return `SET STATEMENT max_statement_time=${TIMEOUT_SECONDS} FOR ${sql}`;
}

/**
 * The world rank a result would take: that of the best competitor it is at least as good as,
 * since equal results share a rank. Results and ranks grow together, so the rank index is
 * searched by halves; there is no index on the result itself. Null when nobody is ranked.
 */
async function worldPlace(
  pool: Pool,
  type: ResultType,
  eventId: string,
  result: number,
): Promise<number | null> {
  const { ranks, index } = TABLES[type];
  const [[last]] = await pool.query<RankRow[]>(
    `SELECT best, world_rank FROM ${ranks} FORCE INDEX (${index})
     WHERE event_id = ? ORDER BY world_rank DESC LIMIT 1`,
    [eventId],
  );
  if (!last) return null;
  if (last.best < result) {
    const [[tied]] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS count FROM ${ranks} WHERE event_id = ? AND world_rank = ?`,
      [eventId, last.world_rank],
    );
    return last.world_rank + Number(tied.count);
  }

  // The answer is a rank somebody holds, in [low, high].
  let low = 1;
  let high = last.world_rank;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    // Ties leave gaps between ranks, so read the first rank held at or after the middle.
    const [[row]] = await pool.query<RankRow[]>(
      `SELECT best, world_rank FROM ${ranks} FORCE INDEX (${index})
       WHERE event_id = ? AND world_rank >= ? ORDER BY world_rank LIMIT 1`,
      [eventId, middle],
    );
    if (row.best < result) low = row.world_rank + 1;
    else high = middle;
  }
  const [[row]] = await pool.query<RankRow[]>(
    `SELECT world_rank FROM ${ranks} FORCE INDEX (${index})
     WHERE event_id = ? AND world_rank >= ? ORDER BY world_rank LIMIT 1`,
    [eventId, low],
  );
  return row.world_rank;
}

/**
 * The regional rank a result would take, read from the official ranks of the region's
 * competitors it is at least as good as: the best rank among them. Reading it, rather than
 * counting who is faster, keeps it in line with the official ranks, which also count results
 * of people who have since changed country. Somebody who did change can hold a regional rank
 * far behind their world one, or none (stored as 0), hence the best of several.
 */
async function regionalPlaces(
  pool: Pool,
  type: ResultType,
  eventId: string,
  result: number,
  world: number,
  person: PersonRow,
): Promise<[number, number]> {
  const { ranks, index } = TABLES[type];
  // Both regions start from the same world place. Count valid ranks independently.
  const [[nearby]] = await pool.query<RowDataPacket[]>(
    withTimeout(
      `SELECT COUNT(local_rank) AS country_count, MIN(local_rank) AS country_place,
              COUNT(regional_rank) AS continent_count, MIN(regional_rank) AS continent_place
       FROM (
         SELECT IF(p.country_id = ? AND r.country_rank > 0, r.country_rank, NULL) AS local_rank,
                IF(country.continent_id = ? AND r.continent_rank > 0, r.continent_rank, NULL) AS regional_rank
         FROM (SELECT person_id, country_rank, continent_rank FROM ${ranks} FORCE INDEX (${index})
               WHERE event_id = ? AND world_rank >= ?
               ORDER BY world_rank LIMIT ${NEARBY_COMPETITORS}) r
         JOIN persons p ON p.wca_id = r.person_id AND p.sub_id = 1
         JOIN countries country ON country.id = p.country_id
       ) candidates`,
    ),
    [person.country_id, person.continent_id, eventId, world],
  );
  const place = (kind: Region["kind"], id: string) =>
    Number(nearby[`${kind}_count`]) >= ENOUGH_FROM_REGION
      ? Number(nearby[`${kind}_place`])
      : fullRegionalPlace(pool, type, eventId, result, { kind, id });
  return Promise.all([place("continent", person.continent_id), place("country", person.country_id)]);
}

async function fullRegionalPlace(
  pool: Pool,
  type: ResultType,
  eventId: string,
  result: number,
  region: Region,
): Promise<number> {
  const { ranks } = TABLES[type];
  const rank = `${region.kind}_rank`;
  const inRegion = region.kind === "country" ? "p.country_id = ?" : "country.continent_id = ?";
  // Few of the region are near: it is a small one, or the result is close to last.
  const [[all]] = await pool.query<RowDataPacket[]>(
    withTimeout(
      `SELECT MIN(CASE WHEN r.best >= ? THEN r.${rank} END) AS place, COUNT(*) AS ranked
       FROM countries country
       JOIN persons p ON p.country_id = country.id AND p.sub_id = 1
       JOIN ${ranks} r ON r.person_id = p.wca_id AND r.event_id = ?
       WHERE ${inRegion} AND r.${rank} > 0`,
    ),
    [result, eventId, region.id],
  );
  // Worse than everybody ranked in the region: one place after them all.
  return all.place === null ? Number(all.ranked) + 1 : Number(all.place);
}

/**
 * The place a result would take in the current official rankings. With a competitor it also
 * covers their continent and country. Null for an unknown competitor or an event nobody is
 * ranked in, named by `missing`.
 */
export async function getWhatPlace(
  pool: Pool,
  eventId: string,
  type: ResultType,
  result: number,
  wcaId: string | null,
): Promise<WhatPlaceResult | { missing: "person" | "event" }> {
  let person: PersonRow | null = null;
  let current: RankRow | null = null;
  if (wcaId) {
    const [[[personRow]], [[rankRow]]] = await Promise.all([
      pool.query<PersonRow[]>(
        `SELECT p.wca_id, p.name, p.country_id, country.name AS country_name,
                country.continent_id, continent.name AS continent_name
         FROM persons p
         JOIN countries country ON country.id = p.country_id
         JOIN continents continent ON continent.id = country.continent_id
         WHERE p.wca_id = ? AND p.sub_id = 1`,
        [wcaId],
      ),
      pool.query<RankRow[]>(
        `SELECT best, world_rank, continent_rank, country_rank
         FROM ${TABLES[type].ranks} WHERE person_id = ? AND event_id = ?`,
        [wcaId, eventId],
      ),
    ]);
    if (!personRow) return { missing: "person" };
    person = personRow;
    current = rankRow ?? null;
  }

  const world = await worldPlace(pool, type, eventId, result);
  if (world === null) return { missing: "event" };
  const [continent, country] = person
    ? await regionalPlaces(pool, type, eventId, result, world, person)
    : [null, null];

  return {
    event_id: eventId,
    type,
    result,
    places: { world, continent, country },
    person: person && {
      wca_id: person.wca_id,
      name: person.name,
      country_name: person.country_name,
      continent_name: person.continent_name,
    },
    current: current && {
      result: current.best,
      places: {
        world: current.world_rank,
        continent: current.continent_rank || null,
        country: current.country_rank || null,
      },
    },
  };
}
