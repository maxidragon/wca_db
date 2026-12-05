-- The results that finished first to fourth: about one in seven. Medal collection counts
-- final podiums and most podium places counts second, third or fourth places in any round,
-- so neither can use any other result, yet both scanned all of them. The rows keep the
-- columns and names those statistics read from results, so they read this table in its
-- place with the same conditions and joins.
--
-- Built into `statistics_placings_new` and swapped in with a single RENAME, so readers
-- never see a half-built table.

DROP TABLE IF EXISTS statistics_placings_new;
DROP TABLE IF EXISTS statistics_placings_old;

-- Columns copied from `results`, so they keep its exact types and collation; see
-- statistics_entries.sql for why that matters.
CREATE TABLE statistics_placings_new ENGINE=InnoDB AS
SELECT r.id, r.person_id, r.country_id, r.competition_id, r.event_id, r.round_type_id,
       r.pos, r.best
FROM results r WHERE 1 = 0;

ALTER TABLE statistics_placings_new ADD PRIMARY KEY (id);

-- Places 1 to 4 cover both statistics: most podium places accepts 2 to 4.
INSERT INTO statistics_placings_new
  (id, person_id, country_id, competition_id, event_id, round_type_id, pos, best)
SELECT r.id, r.person_id, r.country_id, r.competition_id, r.event_id, r.round_type_id,
       r.pos, r.best
FROM results r
WHERE r.pos BETWEEN 1 AND 4;

-- An event filter becomes a range rather than a scan of the table, and so does a year,
-- which reaches the rows through the competitions held in it, as it does on results.
ALTER TABLE statistics_placings_new
  ADD INDEX by_event (event_id, pos),
  ADD INDEX by_competition (competition_id);

CREATE TABLE IF NOT EXISTS statistics_placings LIKE statistics_placings_new;
RENAME TABLE statistics_placings TO statistics_placings_old,
             statistics_placings_new TO statistics_placings;
DROP TABLE statistics_placings_old;
