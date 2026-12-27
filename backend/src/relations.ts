import mysql, { Pool, RowDataPacket } from "mysql2/promise";

interface BFSTree {
  degrees: Record<string, number>;
  parent: Record<string, string | null>;
  frontier: string[];
}

async function getLinkingsBatch(
  pool: Pool,
  wcaIds: string[]
): Promise<Record<string, string[]>> {
  if (wcaIds.length === 0) return {};
  const placeholders = wcaIds.map(() => "?").join(",");
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT wca_id, wca_ids FROM linkings WHERE wca_id IN (${placeholders})`,
    wcaIds
  );
  const result: Record<string, string[]> = {};
  for (const row of rows) {
    result[row.wca_id] = row.wca_ids ? row.wca_ids.split(",") : [];
  }
  return result;
}

function reconstructPath(
  wcaId: string,
  parent: Record<string, string | null>
): string[] {
  const path: string[] = [];
  let current: string | null = wcaId;
  while (current !== null) {
    path.push(current);
    current = parent[current] ?? null;
  }
  return path.reverse();
}

const MAX_DEGREE = 8;

export async function getChain(
  pool: Pool,
  wcaId1: string,
  wcaId2: string
): Promise<string[]> {
  if (wcaId1 === wcaId2) return [wcaId1];

  const left: BFSTree = {
    degrees: { [wcaId1]: 0 },
    parent: { [wcaId1]: null },
    frontier: [wcaId1],
  };
  const right: BFSTree = {
    degrees: { [wcaId2]: 0 },
    parent: { [wcaId2]: null },
    frontier: [wcaId2],
  };

  let expandLeft = true;

  // The graph is undirected. An exhausted side has visited its entire component.
  while (left.frontier.length > 0 && right.frontier.length > 0) {
    const [cur, other] = expandLeft ? [left, right] : [right, left];

    // Stop if we've gone too deep
    const curDegree = cur.degrees[cur.frontier[0]];
    if (curDegree >= MAX_DEGREE) return [];

    const linkings = await getLinkingsBatch(pool, cur.frontier);
    const newFrontier: string[] = [];
    let meeting: string | null = null;

    outer: for (const wcaId of cur.frontier) {
      for (const related of linkings[wcaId] || []) {
        if (cur.degrees.hasOwnProperty(related)) continue;
        cur.degrees[related] = cur.degrees[wcaId] + 1;
        cur.parent[related] = wcaId;
        newFrontier.push(related);
        if (other.degrees.hasOwnProperty(related)) {
          meeting = related;
          break outer;
        }
      }
    }

    cur.frontier = newFrontier;

    if (meeting !== null) {
      const leftPath = reconstructPath(meeting, left.parent);
      const rightPath = reconstructPath(meeting, right.parent);
      return [...leftPath.slice(0, -1), ...rightPath.reverse()];
    }

    expandLeft = !expandLeft;
  }

  return [];
}

export async function competitionsTogether(
  pool: Pool,
  wcaId1: string,
  wcaId2: string
) {
  // Group before attaching names so two ten-round entries do not produce 100 pairs.
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT c.id, c.name, DATE_FORMAT(c.start_date, '%Y-%m-%d') AS start_date
     FROM (
       SELECT competition_id FROM results
       WHERE person_id IN (?, ?)
       GROUP BY competition_id HAVING COUNT(DISTINCT person_id) = 2
     ) shared
     JOIN competitions c ON c.id = shared.competition_id
     ORDER BY c.start_date DESC, c.id`,
    [wcaId1, wcaId2]
  );
  return rows as { id: string; name: string; start_date: string | null }[];
}

export interface PodiumTogether {
  competition_id: string;
  competition_name: string;
  start_date: string | null;
  event_id: string;
  event_name: string;
  pos1: number;
  pos2: number;
}

/**
 * Final-round podiums both competitors stood on together, counting only successful
 * results, as the person page does for its medal counts. A linked final is one podium,
 * over all its rounds (statistics_places.sql).
 */
export async function podiumsTogether(
  pool: Pool,
  wcaId1: string,
  wcaId2: string
): Promise<PodiumTogether[]> {
  // The driver turns a DATE into local midnight, which serializes as the previous day
  // east of UTC, so the date leaves the database as the calendar day it names.
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT r1.competition_id, c.name AS competition_name,
            DATE_FORMAT(c.start_date, '%Y-%m-%d') AS start_date,
            r1.event_id, e.name AS event_name, r1.pos AS pos1, r2.pos AS pos2
     FROM statistics_places r1
     JOIN statistics_places r2 ON r2.competition_id = r1.competition_id
       AND r2.event_id = r1.event_id AND r2.round_type_id = r1.round_type_id
     JOIN competitions c ON c.id = r1.competition_id
     JOIN events e ON e.id = r1.event_id
     WHERE r1.person_id = ? AND r2.person_id = ?
       AND r1.round_type_id IN ('c','f')
       AND r1.best > 0 AND r1.pos <= 3
       AND r2.best > 0 AND r2.pos <= 3
     ORDER BY c.start_date DESC, c.id, e.\`rank\``,
    [wcaId1, wcaId2]
  );
  return rows as PodiumTogether[];
}

export interface CompetitionTogether {
  id: string;
  name: string;
  start_date: string | null;
}

export const STAFF_ASSIGNMENTS = {
  delegated: { table: "competition_delegates", userColumn: "delegate_id" },
  organized: { table: "competition_organizers", userColumn: "organizer_id" },
} as const;

export type StaffRole = keyof typeof STAFF_ASSIGNMENTS;

/**
 * Competitions both people delegated or organized. Assignments exist long before a
 * competition is held, so cancelled ones and those yet to start do not count.
 */
export async function staffedTogether(
  pool: Pool,
  role: StaffRole,
  wcaId1: string,
  wcaId2: string
): Promise<CompetitionTogether[]> {
  const { table, userColumn } = STAFF_ASSIGNMENTS[role];
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT c.id, c.name, DATE_FORMAT(c.start_date, '%Y-%m-%d') AS start_date
     FROM users u1
     JOIN ${table} a1 ON a1.${userColumn} = u1.id
     JOIN ${table} a2 ON a2.competition_id = a1.competition_id
     JOIN users u2 ON u2.id = a2.${userColumn}
     JOIN competitions c ON c.id = a1.competition_id
     WHERE u1.wca_id = ? AND u2.wca_id = ?
       AND c.cancelled_at IS NULL AND c.start_date <= CURDATE()
     ORDER BY c.start_date DESC, c.id`,
    [wcaId1, wcaId2]
  );
  return rows as CompetitionTogether[];
}
