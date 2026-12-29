-- One row per competition with everybody who has a result there, for "Most competitions
-- together". Counting pairs needs every roster the filters leave, and reading those from
-- statistics_entries costs most of that table on disk for each combination of filters.
--
-- A roster is a string of 22-character entries ordered by WCA ID:
--   10  WCA ID
--    3  country represented there, as a hexadecimal position in `countries` ordered by id
--    1  gender, '-' when the export has none
--    8  events entered, as a hexadecimal mask of positions in `events` ordered by id
-- The query numbers countries and events the same way, over the same import's tables.
-- Somebody who represented two countries at one competition has an entry for each.
--
-- Built into `statistics_rosters_new` and swapped in with a single RENAME, so readers
-- never see a half-built table.

SET SESSION tmp_table_size = 536870912;
SET SESSION max_heap_table_size = 536870912;
SET SESSION group_concat_max_len = 67108864;

DROP TABLE IF EXISTS statistics_rosters_new, statistics_rosters_old;

CREATE TABLE statistics_rosters_new (
  roster LONGTEXT CHARACTER SET ascii COLLATE ascii_bin NOT NULL
) ENGINE=InnoDB AS
SELECT a.competition_id,
       GROUP_CONCAT(a.person_id, LPAD(HEX(COALESCE(cn.number, 0)), 3, '0'),
                    COALESCE(NULLIF(LEFT(p.gender, 1), ''), '-'), LPAD(HEX(a.events), 8, '0')
                    ORDER BY a.person_id, a.country_id SEPARATOR '') AS roster
FROM (
  SELECT e.competition_id, e.person_id, e.country_id,
         BIT_OR(COALESCE(1 << (en.number - 1), 0)) AS events
  FROM statistics_entries e
  LEFT JOIN (SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS number FROM events) en
    ON en.id = e.event_id
  GROUP BY e.competition_id, e.person_id, e.country_id
) a
LEFT JOIN (SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS number FROM countries) cn
  ON cn.id = a.country_id
LEFT JOIN persons p ON p.wca_id = a.person_id AND p.sub_id = 1
GROUP BY a.competition_id;

ALTER TABLE statistics_rosters_new ADD PRIMARY KEY (competition_id);

CREATE TABLE IF NOT EXISTS statistics_rosters LIKE statistics_rosters_new;
RENAME TABLE statistics_rosters TO statistics_rosters_old,
             statistics_rosters_new TO statistics_rosters;
DROP TABLE statistics_rosters_old;
