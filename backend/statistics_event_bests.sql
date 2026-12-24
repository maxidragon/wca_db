-- One row per competitor, event and nationality at the time: their best single and average
-- there, and whether they ever set a regional record of each type. Uncrowned kings, podium
-- missers and record missers rank competitors by their best in one event, read from here as
-- one range of an index over a fraction of the rows in results. They exclude everyone who
-- ever did the disqualifying thing in it: the records are flagged here, and the finals won
-- and podiums made are in statistics_places.
--
-- Nationality at the time is in the key because these statistics filter the region by it,
-- for the competitor and for the disqualifying result alike.
--
-- Built into `statistics_event_bests_new` and swapped in with a single RENAME, so readers
-- never see a half-built table.

SET SESSION tmp_table_size = 536870912;
SET SESSION max_heap_table_size = 536870912;
SET SESSION sort_buffer_size = 134217728;

DROP TABLE IF EXISTS statistics_event_bests_new;
DROP TABLE IF EXISTS statistics_event_bests_old;

-- Key columns copied from `results`, so they keep its exact types and collation; see
-- statistics_entries.sql for why that matters.
CREATE TABLE statistics_event_bests_new ENGINE=InnoDB AS
SELECT r.event_id, r.person_id, r.country_id, r.best, r.average,
       CAST(0 AS UNSIGNED) AS single_record, CAST(0 AS UNSIGNED) AS average_record
FROM results r WHERE 1 = 0;

ALTER TABLE statistics_event_bests_new
  MODIFY single_record TINYINT UNSIGNED NOT NULL,
  MODIFY average_record TINYINT UNSIGNED NOT NULL,
  ADD PRIMARY KEY (event_id, person_id, country_id);

-- best and average hold the best successful value, or 0 when there is none, so the
-- statistics' own `> 0` conditions read the same as they do against results. The flags
-- restate record missers' disqualifying condition exactly.
INSERT INTO statistics_event_bests_new
  (event_id, person_id, country_id, best, average, single_record, average_record)
SELECT r.event_id, r.person_id, r.country_id,
       COALESCE(MIN(CASE WHEN r.best > 0 THEN r.best END), 0),
       COALESCE(MIN(CASE WHEN r.average > 0 THEN r.average END), 0),
       MAX(COALESCE(r.regional_single_record, '') <> ''),
       MAX(COALESCE(r.regional_average_record, '') <> '')
FROM results r
GROUP BY r.event_id, r.person_id, r.country_id;

CREATE TABLE IF NOT EXISTS statistics_event_bests LIKE statistics_event_bests_new;
RENAME TABLE statistics_event_bests TO statistics_event_bests_old,
             statistics_event_bests_new TO statistics_event_bests;
DROP TABLE statistics_event_bests_old;
