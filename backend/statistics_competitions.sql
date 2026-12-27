-- Competition totals are the same for every profile. Count event/round-type
-- pairs exactly as the profile does, including separate rounds of linked finals.
DROP TABLE IF EXISTS statistics_competitions_new, statistics_competitions_old;

CREATE TABLE statistics_competitions_new ENGINE=InnoDB AS
SELECT competition_id, COUNT(DISTINCT event_id) AS total_events,
       COUNT(DISTINCT event_id, round_type_id) AS total_rounds,
       COUNT(DISTINCT person_id) AS competitors
FROM results
GROUP BY competition_id;

ALTER TABLE statistics_competitions_new ADD PRIMARY KEY (competition_id);

CREATE TABLE IF NOT EXISTS statistics_competitions LIKE statistics_competitions_new;
RENAME TABLE statistics_competitions TO statistics_competitions_old,
             statistics_competitions_new TO statistics_competitions;
DROP TABLE statistics_competitions_old;
