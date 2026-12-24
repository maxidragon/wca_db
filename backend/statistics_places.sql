-- The results that finished first to fourth: about one in seven. Medals, podiums and most
-- podium places can use no other result, so they read this table instead of all of them.
-- The rows keep the columns and names of results.
--
-- Linked rounds are ranked as one round, over everybody's better result: `pos` in results is
-- the place in one of them, `global_pos` the place over all. So linked rounds give each
-- competitor one row here: their better result, with `pos` the place over all the rounds and
-- `round_type_id` that of the last one. Somebody who won a linked final in its first round
-- and skipped the second has a row, and it counts as a final.
--
-- Every other result keeps its own `pos`. `global_pos` is not used for those: in finals
-- decided head to head it follows the times rather than the matches.
--
-- Built into `statistics_places_new` and swapped in with a single RENAME, so readers
-- never see a half-built table.

DROP TABLE IF EXISTS statistics_places_new;
DROP TABLE IF EXISTS statistics_places_old;

-- Columns copied from `results`, so they keep its exact types and collation; see
-- statistics_entries.sql for why that matters.
CREATE TABLE statistics_places_new ENGINE=InnoDB AS
SELECT r.id, r.person_id, r.country_id, r.competition_id, r.event_id, r.round_type_id,
       r.pos, r.best, r.average
FROM results r WHERE 1 = 0;

ALTER TABLE statistics_places_new ADD PRIMARY KEY (id);

-- Places 1 to 4 cover every reader: most podium places accepts 2 to 4.
INSERT INTO statistics_places_new
  (id, person_id, country_id, competition_id, event_id, round_type_id, pos, best, average)
SELECT r.id, r.person_id, r.country_id, r.competition_id, r.event_id, r.round_type_id,
       r.pos, r.best, r.average
FROM results r JOIN rounds rd ON rd.id = r.round_id
WHERE rd.linked_round_id IS NULL AND r.pos BETWEEN 1 AND 4;

-- The better result is the one the place comes from: by average in the formats ranked by
-- average ('a' and 'm'), then by single, with anything successful ahead of a DNF. The last
-- round is the last one with results, so a round that is still to be held changes nothing.
INSERT INTO statistics_places_new
  (id, person_id, country_id, competition_id, event_id, round_type_id, pos, best, average)
SELECT id, person_id, country_id, competition_id, event_id, last_round_type_id,
       global_pos, best, average
FROM (
  SELECT r.id, r.person_id, r.country_id, r.competition_id, r.event_id, r.global_pos,
         r.best, r.average,
         FIRST_VALUE(r.round_type_id) OVER (
           PARTITION BY rd.linked_round_id ORDER BY rd.number DESC
         ) AS last_round_type_id,
         ROW_NUMBER() OVER (
           PARTITION BY rd.linked_round_id, r.person_id
           ORDER BY (r.format_id IN ('a', 'm') AND r.average > 0) DESC,
                    CASE WHEN r.format_id IN ('a', 'm') AND r.average > 0 THEN r.average END,
                    r.best > 0 DESC, r.best, r.id
         ) AS choice
  FROM rounds rd JOIN results r ON r.round_id = rd.id
  WHERE rd.linked_round_id IS NOT NULL
) linked
WHERE choice = 1 AND global_pos BETWEEN 1 AND 4;

-- An event filter becomes a range rather than a scan of the table, and so does a year,
-- which reaches the rows through the competitions held in it, as it does on results. One
-- competitor's places are what the person and competitions together pages read.
ALTER TABLE statistics_places_new
  ADD INDEX by_event (event_id, pos),
  ADD INDEX by_competition (competition_id),
  ADD INDEX by_person (person_id);

CREATE TABLE IF NOT EXISTS statistics_places LIKE statistics_places_new;
RENAME TABLE statistics_places TO statistics_places_old,
             statistics_places_new TO statistics_places;
DROP TABLE statistics_places_old;
