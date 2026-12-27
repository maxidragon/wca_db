-- Keep both markers on a result, and nationality at the time for records-person.
-- Copy the source columns so their collations match the dump.
DROP TABLE IF EXISTS statistics_records_new, statistics_records_old;

CREATE TABLE statistics_records_new ENGINE=InnoDB AS
SELECT id, person_id, competition_id, event_id, country_id,
       regional_single_record, regional_average_record
FROM results
WHERE regional_single_record <> '' OR regional_average_record <> '';

ALTER TABLE statistics_records_new
  ADD PRIMARY KEY (id),
  ADD INDEX by_event (event_id),
  ADD INDEX by_competition (competition_id);

CREATE TABLE IF NOT EXISTS statistics_records LIKE statistics_records_new;
RENAME TABLE statistics_records TO statistics_records_old,
             statistics_records_new TO statistics_records;
DROP TABLE statistics_records_old;
