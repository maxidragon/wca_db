/** Podiums at national championships, over whole careers. */
import { Connection } from "mysql2";
import { Competition, query } from "./data";
import { Nationals } from "./format";

export interface NationalPodium {
  /** Index into the competitions, or into the events, like everywhere else. */
  competition: number;
  event: number;
  place: number;
}

/**
 * The podiums of every national championship among `competitions`, by person and in the order of
 * a career. As on the WCA site only citizens count: somebody fourth behind a guest was third.
 * Citizens are told by the country the result was set for, not the one competed for now.
 *
 * A final that is linked to other rounds is ranked over all of them, see `finalPlace` in data.ts.
 */
export async function loadNationalPodiums(
  connection: Connection,
  competitions: Competition[],
  personIndex: Map<string, number>,
  eventIndex: Map<string, number>
): Promise<Map<number, NationalPodium[]>> {
  const competitionIndex = new Map(competitions.map(({ id }, index) => [id, index]));
  const rows = await query(
    connection,
    `SELECT * FROM (
       SELECT r.person_id, r.competition_id, r.event_id,
              RANK() OVER (
                PARTITION BY r.competition_id, ch.championship_type, r.event_id
                ORDER BY MIN(IF(rd.linked_round_id IS NULL, r.pos, r.global_pos))
              ) AS place
       FROM championships ch
       JOIN countries co ON co.iso2 = ch.championship_type
       JOIN results r ON r.competition_id = ch.competition_id AND r.country_id = co.id
       JOIN rounds rd ON rd.id = r.round_id
       WHERE r.round_type_id IN ('c', 'f')
          OR rd.linked_round_id IN (
            SELECT linked.linked_round_id
            FROM rounds linked JOIN results final ON final.round_id = linked.id
            WHERE linked.linked_round_id IS NOT NULL AND final.round_type_id IN ('c', 'f')
          )
       GROUP BY r.competition_id, ch.championship_type, r.event_id, r.person_id
       HAVING MAX(r.best) > 0
     ) citizens
     WHERE place <= 3`
  );
  const podiums = new Map<number, NationalPodium[]>();
  for (const row of rows) {
    const person = personIndex.get(row.person_id);
    const competition = competitionIndex.get(row.competition_id);
    const event = eventIndex.get(row.event_id);
    if (person === undefined || competition === undefined || event === undefined) continue;
    const list = podiums.get(person) ?? [];
    podiums.set(person, list);
    list.push({ competition, event, place: Number(row.place) });
  }
  for (const list of podiums.values()) {
    list.sort((a, b) => a.competition - b.competition || a.place - b.place || a.event - b.event);
  }
  return podiums;
}

/** The podiums at the competitions in `visited`, and how many there were before those. */
export function nationalsOf(
  podiums: NationalPodium[],
  visited: number[],
  events: string[]
): Nationals | null {
  const ofYear = podiums.filter(({ competition }) => visited.includes(competition));
  if (ofYear.length === 0) return null;
  return {
    podiums: ofYear.map(({ competition, event, place }) => ({
      competition: visited.indexOf(competition),
      event: events[event],
      place,
    })),
    earlier: podiums.length - ofYear.length,
  };
}
