const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const { QueueFullError } = require("../dist/database_queue");
const { STATISTICS } = require("../dist/statistics_catalog");
const {
  parseStatisticsFilters,
  buildStatisticsQuery,
  getStatisticsOptions,
  getStatistics,
  createStatisticsService,
  personTablesReady,
  profileTablesReady,
  statisticsPlacesReady,
  statisticsTablesReady,
  chunkFiltersFor,
  storedChunkKey,
} = require("../dist/statistics");
const {
  computeStatisticsDefaults,
} = require("../dist/compute_statistics_defaults");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");
// The fixture builds the derived tables exactly as an import does, so these tests exercise
// the statements that actually ship rather than a restatement of them.
const buildStatisticsEntries = async (target) => {
  for (const name of [
    "statistics_entries.sql",
    "statistics_event_bests.sql",
    "statistics_places.sql",
    "statistics_competitions.sql",
    "statistics_records.sql",
    "statistics_rosters.sql",
  ]) {
    const file = readFileSync(path.join(__dirname, "..", name), "utf8");
    for (const statement of file
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean))
      await target.query(statement);
  }
};
const fixtureOptions = {
  statistics: STATISTICS,
  regions: [
    { id: "World", kind: "world" },
    { id: "China", kind: "country" },
    { id: "Poland", kind: "country" },
    { id: "_Asia", kind: "continent" },
  ],
  events: [
    { id: "222", name: "2x2x2", has_average: true },
    { id: "333", name: "3x3x3", has_average: true },
    { id: "333bf", name: "Blindfolded", has_average: false },
  ],
  years: [2025, 2026],
  export_timestamp: "2026-09-01 00:00:00",
};
test("rejects invalid, repeated and unsupported filters, including SQL injection", () => {
  const parse = (q) => parseStatisticsFilters(q, fixtureOptions);
  assert.deepEqual(
    parse({
      statistic: "most-solves",
      region: "China",
      gender: "f",
      year: "2025",
      events: "222,333,222",
    }).events,
    ["222", "333"],
  );
  for (const q of [
    { statistic: "fake" },
    { region: "China' OR 1=1" },
    { gender: "fake" },
    { year: "2027" },
    { year: "2025abc" },
    { events: "333'); DROP TABLE persons;--" },
    { page: "-1" },
    { page: "1.5" },
    { page_size: "101" },
    { page: ["1", "2"] },
    { region: { id: "China" } },
    { events: "333mbo" },
    { statistic: "sum-of-ranks", year: "2025" },
    { statistic: "most-pos", pos: "3" },
    { statistic: "most-pos", include_dnf: "true" },
    { statistic: "top-100", type: "average", event: "333bf" },
  ])
    assert.throws(() => parse(q));
});
test("the aggregation joins only the tables a filter or an output value reads", () => {
  const build = (query) =>
    buildStatisticsQuery(
      parseStatisticsFilters(query, fixtureOptions),
      fixtureOptions,
    ).sql;
  // Everything between the table a statistic is driven from and its grouping: what each row
  // is joined to. Names are attached after the grouping instead, so they must not be here.
  const scan = (sql) =>
    sql.slice(
      Math.max(
        sql.indexOf("FROM results r"),
        sql.indexOf("FROM statistics_entries e"),
        sql.indexOf("FROM statistics_places r"),
      ),
      sql.indexOf("GROUP BY"),
    );
  const attendance = build({ statistic: "most-competitions" });
  assert.match(attendance, /FROM statistics_entries e/);
  assert.ok(
    !attendance.includes("result_attempts"),
    "a statistic served by the entry table should not read attempts",
  );
  for (const table of ["persons", "countries", "competitions"])
    assert.ok(
      !scan(attendance).includes(`JOIN ${table}`),
      `unfiltered attendance should not join ${table} per entry row`,
    );
  assert.match(attendance, /JOIN persons p ON p\.wca_id=s\.person_id/);
  assert.match(attendance, /JOIN countries pc ON pc\.id=p\.country_id/);
  // Statistics that need a result column the entries do not carry read results, or the
  // slice of it they can use: medals and podiums read only the results placed first to fourth.
  assert.match(build({ statistic: "medal-collection" }), /FROM statistics_places r/);
  assert.match(build({ statistic: "most-pos" }), /FROM statistics_places r/);
  assert.match(build({ statistic: "best-podiums" }), /FROM statistics_places r/);
  for (const table of ["persons", "countries", "competitions"])
    assert.ok(
      !scan(build({ statistic: "medal-collection" })).includes(`JOIN ${table}`),
      `unfiltered medals should not join ${table} per result row`,
    );
  // A filter that needs a table still joins it before the grouping, on either source.
  assert.match(
    scan(build({ statistic: "most-competitions", gender: "f" })),
    /JOIN persons p ON p\.wca_id=e\.person_id/,
  );
  assert.match(
    scan(build({ statistic: "most-competitions", year: "2025" })),
    /JOIN competitions c ON c\.id=e\.competition_id/,
  );
  assert.match(
    scan(build({ statistic: "most-competitions", region: "China" })),
    /JOIN countries rc ON rc\.id=e\.country_id/,
  );
  assert.match(
    scan(build({ statistic: "medal-collection", region: "China" })),
    /JOIN countries pc/,
  );
  assert.match(
    scan(build({ statistic: "most-persons", region: "China" })),
    /JOIN countries cc/,
  );
});

const socket = process.env.TEST_DB_SOCKET;
let admin, pool, options;
const database = `wca_statistics_test_${process.pid}`;
before(async () => {
  if (!socket) return;
  // Require an explicit disposable test socket; never read production DB settings.
  admin = await mysql.createConnection({ socketPath: socket, user: "root" });
  await admin.query(`CREATE DATABASE \`${database}\``);
  pool = mysql.createPool({
    socketPath: socket,
    user: "root",
    database,
    connectionLimit: 4,
    dateStrings: true,
  });
  for (const sql of [
    "CREATE TABLE continents (id VARCHAR(30) PRIMARY KEY,name VARCHAR(40))",
    "CREATE TABLE countries (id VARCHAR(30) PRIMARY KEY,name VARCHAR(40),continent_id VARCHAR(30))",
    "CREATE TABLE events (id VARCHAR(10) PRIMARY KEY,name VARCHAR(50),`rank` INT)",
    "CREATE TABLE persons (wca_id VARCHAR(10),sub_id INT,name VARCHAR(40),country_id VARCHAR(30),gender CHAR(1),PRIMARY KEY(wca_id,sub_id))",
    "CREATE TABLE competitions (id VARCHAR(40) PRIMARY KEY,name VARCHAR(50),country_id VARCHAR(30),start_date DATE,end_date DATE)",
    "CREATE TABLE results (id INT PRIMARY KEY,person_id VARCHAR(10),country_id VARCHAR(30),competition_id VARCHAR(40),event_id VARCHAR(10),round_type_id VARCHAR(2),pos INT,best INT,average INT,regional_single_record VARCHAR(5),regional_average_record VARCHAR(5),round_id INT,format_id CHAR(1),global_pos INT)",
    "CREATE TABLE rounds (id INT PRIMARY KEY,number INT,linked_round_id INT)",
    "INSERT INTO rounds VALUES (1,1,NULL)",
    "CREATE TABLE result_attempts (result_id INT,attempt_number INT,value INT,PRIMARY KEY(result_id,attempt_number))",
    "CREATE TABLE ranks_single (person_id VARCHAR(10),event_id VARCHAR(10),best INT,world_rank INT,continent_rank INT,country_rank INT,PRIMARY KEY(person_id,event_id))",
    "CREATE TABLE ranks_average LIKE ranks_single",
    "CREATE TABLE wca_statistics_metadata (field VARCHAR(100),value VARCHAR(100))",
    "INSERT INTO continents VALUES ('_Asia','Asia'),('_Europe','Europe')",
    "INSERT INTO countries VALUES ('China','China','_Asia'),('Poland','Poland','_Europe')",
    "INSERT INTO events VALUES ('222','2x2x2 Cube',10),('333','3x3x3 Cube',20),('333bf','3x3x3 Blindfolded',30),('333fm','Fewest Moves',40),('333mbf','Multi-Blind',50),('333mbo','Old Multi-Blind',999)",
    "INSERT INTO persons VALUES ('2025AAAA01',1,'Alice','China','f'),('2025BBBB01',1,'Bob','Poland','m'),('2025CCCC01',1,'Cara','China','f'),('2025DDDD01',1,'Dan','China','m'),('2025EEEE01',1,'Eve','China','o'),('2025AAAA01',2,'Old Alice','Poland','f')",
    "INSERT INTO competitions VALUES ('China2025','China Open 2025','China','2025-01-01','2025-01-02'),('Poland2026','Poland Open 2026','Poland','2026-02-01','2026-02-02'),('China2026','China Open 2026','China','2026-03-01','2026-03-02')",
    "INSERT INTO wca_statistics_metadata VALUES ('export_timestamp','2026-09-01 00:00:00')",
  ])
    await pool.query(sql);
  let id = 0;
  // The place over linked rounds must not be read where there are none, so it is never right.
  const add = async (
    person,
    comp,
    event,
    pos,
    values,
    average,
    round = "f",
    sr = "",
    ar = "",
    country,
  ) => {
    const resultId = ++id;
    const [p] = await pool.query(
      "SELECT country_id FROM persons WHERE wca_id=? AND sub_id=1",
      [person],
    );
    const successes = values.filter((v) => v > 0);
    await pool.query("INSERT INTO results VALUES (?,?,?,?,?,?,?,?,?,?,?,1,'a',99)", [
      resultId,
      person,
      country || p[0].country_id,
      comp,
      event,
      round,
      pos,
      successes.length ? Math.min(...successes) : -1,
      average,
      sr,
      ar,
    ]);
    for (let i = 0; i < values.length; i++)
      await pool.query("INSERT INTO result_attempts VALUES (?,?,?)", [
        resultId,
        i + 1,
        values[i],
      ]);
  };
  await add(
    "2025AAAA01",
    "China2025",
    "333",
    1,
    [100, 100, 110, 120, 130],
    110,
    "f",
    "NR",
    "AsR",
  );
  await add(
    "2025BBBB01",
    "China2025",
    "333",
    2,
    [200, 210, 220, -1, -2],
    210,
    "f",
    "WR",
  );
  await add(
    "2025CCCC01",
    "China2025",
    "333",
    3,
    [300, 310, 320, 330, 340],
    320,
  );
  await add("2025DDDD01", "China2025", "333", 4, [-1, -2, 0, 0, 0], -1);
  await add(
    "2025EEEE01",
    "China2025",
    "333",
    2,
    [240, 250, 260, 270, 280],
    260,
    "1",
  );
  await add("2025AAAA01", "China2025", "222", 1, [50, 60, 70, 80, 90], 70);
  await add(
    "2025BBBB01",
    "Poland2026",
    "333",
    1,
    [90, 95, 100, 105, 110],
    100,
    "f",
    "WR",
    "NR",
  );
  await add(
    "2025AAAA01",
    "Poland2026",
    "333",
    2,
    [100, 100, 110, 120, 130],
    110,
  );
  await add("2025AAAA01", "China2026", "333bf", 1, [500, -1, -2], 0);
  await add("2025AAAA01", "China2026", "333fm", 1, [20, 23, 26], 2300);
  await add("2025BBBB01", "China2026", "333fm", 2, [24, -1, 26], -1);
  await add("2025CCCC01", "China2026", "333fm", 3, [26, 27, 28], 2700);
  await add("2025AAAA01", "China2026", "333mbf", 1, [800030001], 0);
  await add("2025BBBB01", "China2026", "333mbf", 2, [810030001], 0);
  await add("2025CCCC01", "China2026", "333mbf", 3, [820030001], 0);
  await add(
    "2025DDDD01",
    "China2026",
    "333",
    4,
    [80, 85, 90, 95, 100],
    90,
    "1",
    "",
    "",
    "Poland",
  );
  await add(
    "2025EEEE01",
    "China2026",
    "333",
    2,
    [75, 85, 95, 105, 115],
    95,
    "1",
  );
  for (const [type, column] of [
    ["single", "best"],
    ["average", "average"],
  ])
    await pool.query(
      `INSERT INTO ranks_${type} SELECT person_id,event_id,best,RANK() OVER(PARTITION BY event_id ORDER BY best),RANK() OVER(PARTITION BY event_id,continent_id ORDER BY best),RANK() OVER(PARTITION BY event_id,country_id ORDER BY best) FROM (SELECT r.person_id,r.event_id,MIN(r.${column}) AS best,p.country_id,c.continent_id FROM results r JOIN persons p ON p.wca_id=r.person_id AND p.sub_id=1 JOIN countries c ON c.id=p.country_id WHERE r.${column}>0 GROUP BY r.person_id,r.event_id,p.country_id,c.continent_id) pb`,
    );
  await buildStatisticsEntries(pool);
  options = await getStatisticsOptions(pool);
});
after(async () => {
  if (pool) await pool.end();
  if (admin) {
    await admin.query(`DROP DATABASE \`${database}\``);
    await admin.end();
  }
});
const integration = (name, fn) => test(name, { skip: !socket }, fn);
integration(
  "entries reproduce the results they summarise, and their absence is reported",
  async () => {
    const [entries] = await pool.query(
      "SELECT competition_id, person_id, event_id, country_id, solves, attempts FROM statistics_entries ORDER BY competition_id, person_id, event_id, country_id",
    );
    const [live] = await pool.query(
      `SELECT r.competition_id, r.person_id, r.event_id, r.country_id,
              SUM(CASE WHEN a.value>0 THEN 1 ELSE 0 END) AS solves,
              SUM(CASE WHEN a.value NOT IN (0,-2) THEN 1 ELSE 0 END) AS attempts
       FROM results r LEFT JOIN result_attempts a ON a.result_id=r.id
       GROUP BY r.competition_id, r.person_id, r.event_id, r.country_id
       ORDER BY r.competition_id, r.person_id, r.event_id, r.country_id`,
    );
    assert.ok(entries.length > 0);
    assert.deepEqual(
      entries.map((e) => ({
        ...e,
        solves: Number(e.solves),
        attempts: Number(e.attempts),
      })),
      live.map((e) => ({
        ...e,
        solves: Number(e.solves),
        attempts: Number(e.attempts),
      })),
    );
    // A result with no attempt rows is still attendance, so it must survive the summary.
    await pool.query(
      "INSERT INTO results VALUES (9001,'2025AAAA01','China','China2026','222','f',1,100,-1,'','',1,'a',1)",
    );
    try {
      await buildStatisticsEntries(pool);
      const [[attendance]] = await pool.query(
        "SELECT solves, attempts FROM statistics_entries WHERE competition_id='China2026' AND person_id='2025AAAA01' AND event_id='222'",
      );
      assert.deepEqual(
        {
          solves: Number(attendance.solves),
          attempts: Number(attendance.attempts),
        },
        { solves: 0, attempts: 0 },
      );
    } finally {
      await pool.query("DELETE FROM results WHERE id=9001");
      await buildStatisticsEntries(pool);
    }
    assert.equal(await personTablesReady(pool), true);
    await pool.query(
      "RENAME TABLE statistics_entries TO statistics_entries_absent",
    );
    try {
      assert.equal(await personTablesReady(pool), false);
      assert.equal(await statisticsPlacesReady(pool), true);
    } finally {
      await pool.query(
        "RENAME TABLE statistics_entries_absent TO statistics_entries",
      );
    }
    // The event bests come from the same script and are reported the same way, but only to
    // the statistics. Profiles have their own competition totals.
    assert.equal(await statisticsTablesReady(pool), true);
    await pool.query(
      "RENAME TABLE statistics_event_bests TO statistics_event_bests_absent",
    );
    try {
      assert.equal(await statisticsTablesReady(pool), false);
      assert.equal(await personTablesReady(pool), true);
    } finally {
      await pool.query(
        "RENAME TABLE statistics_event_bests_absent TO statistics_event_bests",
      );
    }
    await pool.query(
      "RENAME TABLE statistics_places TO statistics_places_absent",
    );
    try {
      assert.equal(await statisticsTablesReady(pool), false);
      assert.equal(await personTablesReady(pool), false);
      assert.equal(await statisticsPlacesReady(pool), false);
    } finally {
      await pool.query(
        "RENAME TABLE statistics_places_absent TO statistics_places",
      );
    }
    assert.equal(await statisticsTablesReady(pool), true);
  },
);
integration("profiles and record lists check their own derived tables", async () => {
  assert.equal(await profileTablesReady(pool), true);
  await pool.query("RENAME TABLE statistics_competitions TO saved_totals");
  try {
    assert.equal(await profileTablesReady(pool), false);
    assert.equal(await personTablesReady(pool), true);
  } finally {
    await pool.query("RENAME TABLE saved_totals TO statistics_competitions");
  }

  const [records] = await pool.query("SELECT * FROM statistics_records ORDER BY id");
  const [expected] = await pool.query(
    `SELECT id, person_id, competition_id, event_id, country_id,
            regional_single_record, regional_average_record
     FROM results WHERE regional_single_record <> '' OR regional_average_record <> '' ORDER BY id`,
  );
  assert.ok(records.length > 0);
  assert.deepEqual(records, expected);
  await pool.query("RENAME TABLE statistics_records TO saved_records");
  try {
    for (const statistic of ["records-person", "records-competition"]) {
      assert.equal(await statisticsTablesReady(pool, statistic), false);
    }
    assert.equal(await statisticsTablesReady(pool, "most-persons"), true);
    await pool.query("CREATE TABLE statistics_records LIKE saved_records");
    assert.equal(await statisticsTablesReady(pool, "records-person"), true);
    assert.equal((await run({ statistic: "records-person" })).total, 0);
  } finally {
    await pool.query("DROP TABLE IF EXISTS statistics_records");
    await pool.query("RENAME TABLE saved_records TO statistics_records");
  }
});

integration(
  "years are offered only where a competition has results",
  async () => {
    // 2024 has only a competition without results, 2026 gains one beside those with
    // results, and the far-future one has none yet.
    const extra = [
      ["NoResults2024", "2024-05-01"],
      ["NoResults2026", "2026-01-01"],
      ["Upcoming2099", "2099-01-01"],
    ];
    await pool.query(
      "INSERT INTO competitions (id,name,country_id,start_date,end_date) VALUES ?",
      [extra.map(([id, date]) => [id, id, "Poland", date, date])],
    );
    try {
      assert.deepEqual((await getStatisticsOptions(pool)).years, [2026, 2025]);
    } finally {
      await pool.query("DELETE FROM competitions WHERE id IN (?)", [
        extra.map(([id]) => id),
      ]);
    }
  },
);
const run = (q) =>
  getStatistics(pool, parseStatisticsFilters(q, options), options);
integration(
  "all statistics execute with supported filters, continents, gender, empty results and pagination",
  async () => {
    for (const stat of STATISTICS)
      for (const variant of [
        {},
        {
          region: "China",
          gender: "f",
          year: "2026",
          events: "222,333",
          event: "333",
          type: "average",
          pos: "4",
          include_dnf: "1",
        },
        {
          region: "_Europe",
          gender: "o",
          year: "2025",
          events: "333",
          event: "333",
          type: "single",
          pos: "2",
          include_dnf: "0",
        },
      ]) {
        const filters = Object.fromEntries(
          Object.entries(variant).filter(([key]) => stat.filters.includes(key)),
        );
        const result = await run({
          statistic: stat.id,
          ...filters,
          page_size: "1",
        });
        assert.ok(Array.isArray(result.rows), stat.id);
        assert.ok(result.total >= result.rows.length, stat.id);
        const empty = await run({
          statistic: stat.id,
          ...filters,
          page: "999",
        });
        assert.equal(empty.rows.length, 0, stat.id);
        assert.equal(empty.total, result.total, stat.id);
      }
  },
);
test("the last pair is reachable even past a million pages of ties", async () => {
  const statistic = "most-competitions-together";
  const ids = Array.from({ length: 1500 }, (_, i) =>
    "2025AAA" + String.fromCharCode(65 + Math.floor(i / 99)) +
    String((i % 99) + 1).padStart(2, "0"),
  );
  const total = (ids.length * (ids.length - 1)) / 2;
  const roster = ids.map((id) => `${id}001m00000001`).join("");
  const responses = [[{ roster }], []];
  const pool = { query: async () => [responses.shift()] };
  const parse = (page) => parseStatisticsFilters(
    { statistic, page_size: "1", page: String(page) },
    fixtureOptions,
  );
  assert.throws(() => parse(Number.MAX_SAFE_INTEGER + 1), /Invalid page/);
  const result = await getStatistics(pool, parse(total), fixtureOptions);
  assert.equal(result.total, total);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].rank, 1);
  assert.equal(result.rows[0].person_id, ids.at(-2));
  assert.equal(result.rows[0].partner_id, ids.at(-1));
});

test("a truncated roster fails without blocking the next shared competition ranking", async () => {
  const filters = parseStatisticsFilters(
    { statistic: "most-competitions-together" },
    fixtureOptions,
  );
  const responses = [
    [{ roster: "2025AAAA01001m000000012025BB" }],
    [{ roster: "2025AAAA01001m000000012025BBBB01001m00000001" }],
    [],
  ];
  const pool = { query: async () => [responses.shift()] };
  await assert.rejects(
    getStatistics(pool, filters, fixtureOptions),
    /Incomplete competition roster/,
  );
  const { rows, total } = await getStatistics(pool, filters, fixtureOptions);
  assert.equal(total, 1);
  assert.equal(rows[0].count, 1);
});

integration(
  "shared competitions count each unordered pair once per competition and keep tied pages stable",
  async () => {
    const statistic = "most-competitions-together";
    const { rows, total } = await run({ statistic });
    assert.equal(total, 10);
    assert.equal(
      new Set(rows.map((r) => [r.person_id, r.partner_id].join())).size,
      total,
    );
    assert.ok(rows.every((r) => r.person_id < r.partner_id));
    assert.deepEqual(
      rows.map((r) => r.count),
      [3, ...Array(9).fill(2)],
    );
    assert.deepEqual(
      rows.map((r) => r.rank),
      [1, ...Array(9).fill(2)],
    );
    assert.deepEqual(rows[0], {
      person_id: "2025AAAA01",
      person_name: "Alice",
      country_name: "China",
      partner_id: "2025BBBB01",
      partner_name: "Bob",
      partner_country_name: "Poland",
      count: 3,
      rank: 1,
    });
    const page = await run({ statistic, page: "3", page_size: "4" });
    assert.deepEqual(page.rows, rows.slice(8));
    assert.equal(page.total, total);
  },
);
test("somebody with two nationalities at one competition is one person in its pairs", async () => {
  const entry = (id, country) => `${id}${country}m00000001`;
  const roster =
    entry("2025AAAA01", "001") + entry("2025AAAA01", "002") + entry("2025BBBB01", "002");
  const pairs = async (query, prepared) => {
    const responses = [...prepared, [{ roster }], []];
    const pool = { query: async () => [responses.shift()] };
    const { rows } = await getStatistics(
      pool,
      parseStatisticsFilters(
        { statistic: "most-competitions-together", ...query },
        fixtureOptions,
      ),
      fixtureOptions,
    );
    return rows.map((r) => [r.person_id, r.partner_id, r.count]);
  };
  const pair = [["2025AAAA01", "2025BBBB01", 1]];
  assert.deepEqual(await pairs({}, []), pair);
  const country = (number) => [[{ source: "countries", number }]];
  assert.deepEqual(await pairs({ region: "Poland" }, country(2)), pair);
  assert.deepEqual(await pairs({ region: "China" }, country(1)), []);
});

integration("shared competitions report a missing roster table", async () => {
  const statistic = "most-competitions-together";
  assert.equal(await statisticsTablesReady(pool, statistic), true);
  await pool.query("RENAME TABLE statistics_rosters TO saved_rosters");
  try {
    assert.equal(await statisticsTablesReady(pool, statistic), false);
    assert.equal(await statisticsTablesReady(pool, "most-persons"), true);
  } finally {
    await pool.query("RENAME TABLE saved_rosters TO statistics_rosters");
  }
});

integration(
  "both people must match the attendance filters at each shared competition",
  async () => {
    const statistic = "most-competitions-together";
    const pairs = async (filters) => {
      const { rows } = await run({ statistic, ...filters });
      return rows
        .map((r) => [r.person_name, r.partner_name, r.count, r.rank])
        .sort();
    };
    // Dan competed for Poland in 2026 despite currently representing China.
    // His only 2025 result was unsuccessful but still counts as attendance.
    assert.deepEqual(await pairs({ region: "China" }), [
      ["Alice", "Cara", 2, 1],
      ["Alice", "Dan", 1, 4],
      ["Alice", "Eve", 2, 1],
      ["Cara", "Dan", 1, 4],
      ["Cara", "Eve", 2, 1],
      ["Dan", "Eve", 1, 4],
    ]);
    assert.deepEqual(
      await pairs({ region: "_Europe", gender: "m", year: "2026" }),
      [["Bob", "Dan", 1, 1]],
    );
    assert.deepEqual(
      await pairs({ gender: "f", events: "333", year: "2026" }),
      [],
    );
    assert.deepEqual(
      await pairs({
        region: "_Asia",
        gender: "f",
        events: "333bf,333fm",
        year: "2026",
      }),
      [["Alice", "Cara", 1, 1]],
    );
    // Eve has only 333, Cara only 333fm among the two selected events.
    assert.deepEqual(
      await pairs({ region: "China", events: "333,333fm", year: "2026" }),
      [
        ["Alice", "Cara", 1, 1],
        ["Alice", "Eve", 1, 1],
        ["Cara", "Eve", 1, 1],
      ],
    );
  },
);
integration(
  "region uses historical nationality for attendance and location for competition counts",
  async () => {
    const attendance = await run({
      statistic: "most-competitions",
      region: "China",
    });
    assert.equal(
      Number(attendance.rows.find((r) => r.person_id === "2025AAAA01").count),
      3,
    );
    assert.equal(
      Number(attendance.rows.find((r) => r.person_id === "2025DDDD01").count),
      1,
    );
    const persons = await run({
      statistic: "most-persons",
      region: "China",
      gender: "f",
    });
    assert.deepEqual(
      persons.rows.map((r) => [r.competition_id, Number(r.count)]),
      [
        ["China2025", 2],
        ["China2026", 2],
      ],
    );
  },
);
integration(
  "solves count positive attempts; a DNF counts as an attempt, a DNS and zero slots do not",
  async () => {
    const r = await run({
      statistic: "most-solves",
      events: "333",
      year: "2025",
    });
    const bob = r.rows.find((r) => r.person_id === "2025BBBB01"),
      dan = r.rows.find((r) => r.person_id === "2025DDDD01");
    assert.equal(Number(bob.solves), 3);
    assert.equal(Number(bob.attempts), 4);
    assert.equal(Number(dan.solves), 0);
    assert.equal(Number(dan.attempts), 1);
    const best = await run({ statistic: "most-solves-person-competition" });
    assert.equal(
      best.rows.filter((r) => r.person_id === "2025AAAA01").length,
      1,
    );
  },
);
integration(
  "average solves divide by the competitions with a started attempt, from 20 of them up",
  async () => {
    const people = ["2020AVGA01", "2020AVGB01", "2020AVGC01", "2020AVGD01"];
    const [exact, longer, close, short] = people;
    const entries = [];
    const add = (person, competition, event, solves, attempts, country = "Poland") =>
      entries.push([`Average${competition}`, person, event, country, solves, attempts]);
    for (let i = 1; i <= 21; i++) {
      // 100 solves in 20 competitions over two events, and a 21st with nothing but DNS.
      if (i <= 20) {
        add(exact, i, "333", 3, 5);
        add(exact, i, "222", 2, 5);
      } else add(exact, i, "333", 0, 0);
      // The same average over 21, one of them under two nationalities.
      add(longer, i, "333", i === 1 ? 3 : 5, 5);
      if (i === 1) add(longer, i, "222", 2, 5, "China");
      // A competition of DNFs still counts: 99 solves in 20.
      if (i <= 20) add(close, i, "333", i === 1 ? 0 : i <= 5 ? 6 : 5, 6);
      // 19 competitions and a DNS are not enough.
      if (i <= 20) add(short, i, "333", i === 20 ? 0 : 5, i === 20 ? 0 : 5);
    }
    await pool.query("INSERT INTO persons VALUES ?", [
      people.map((id) => [id, 1, id, "Poland", "m"]),
    ]);
    await pool.query("INSERT INTO statistics_entries VALUES ?", [entries]);
    try {
      const statistic = "average-solves-per-competition";
      const rows = async (filters) =>
        (await run({ statistic, ...filters })).rows.map((r) => [
          r.rank, r.person_id, r.average, Number(r.solves), r.competitions,
        ]);
      const all = [
        [1, exact, "5.00", 100, 20],
        [1, longer, "5.00", 105, 21],
        [3, close, "4.95", 99, 20],
      ];
      assert.deepEqual(await rows({}), all);
      assert.deepEqual(await rows({ region: "Poland", gender: "m" }), all);
      assert.deepEqual(await rows({ region: "China" }), []);
      assert.deepEqual(await rows({ events: "222" }), [[1, exact, "2.00", 40, 20]]);
    } finally {
      await pool.query("DELETE FROM statistics_entries WHERE person_id IN (?)", [people]);
      await pool.query("DELETE FROM persons WHERE wca_id IN (?)", [people]);
    }
    // Without the counts in the index, every entry is a lookup of its own.
    const [index] = await pool.query(
      "SELECT column_name AS name FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='statistics_entries' AND index_name='by_person' ORDER BY seq_in_index",
    );
    assert.deepEqual(index.map((c) => c.name), ["person_id", "competition_id", "solves", "attempts"]);
  },
);
integration(
  "medals use successful finals and actual placements; ties survive page boundaries",
  async () => {
    const r = await run({
      statistic: "medal-collection",
      events: "333",
      year: "2025",
      gender: "f",
    });
    assert.equal(
      Number(r.rows.find((r) => r.person_id === "2025AAAA01").gold),
      1,
    );
    assert.equal(
      Number(r.rows.find((r) => r.person_id === "2025CCCC01").bronze),
      1,
    );
    assert.ok(!r.rows.some((r) => r.person_id === "2025EEEE01"));
    const a = await run({
        statistic: "most-solves",
        events: "333",
        year: "2025",
        page_size: "1",
      }),
      b = await run({
        statistic: "most-solves",
        events: "333",
        year: "2025",
        page_size: "1",
        page: "2",
      });
    assert.equal(a.rows[0].rank, 1);
    assert.equal(b.rows[0].rank, 1);
  },
);
integration(
  "rank sums preserve regional ranks after gender filtering and penalize missing events",
  async () => {
    const r = await run({
      statistic: "sum-of-ranks",
      region: "China",
      events: "222,333",
      gender: "f",
    });
    const alice = r.rows.find((r) => r.person_id === "2025AAAA01"),
      cara = r.rows.find((r) => r.person_id === "2025CCCC01");
    assert.equal(Number(alice["222"]), 1);
    assert.equal(Number(alice["333"]), 3);
    assert.equal(Number(alice.sum), 4);
    assert.equal(Number(cara["222"]), 2);
    assert.equal(Number(cara.sum), Number(cara["222"]) + Number(cara["333"]));
    const countries = await run({
      statistic: "sum-of-country-ranks",
      events: "222,333",
    });
    assert.equal(
      Number(countries.rows.find((r) => r.country_id === "Poland")["222"]),
      2,
    );
  },
);
integration(
  "top 100 counts individual attempts and includes all ties at the cutoff",
  async () => {
    for (let i = 6; i <= 106; i++)
      await pool.query("INSERT INTO result_attempts VALUES (1,?,100)", [i]);
    try {
      const r = await run({
        statistic: "top-100",
        event: "333",
        year: "2025",
        page_size: "100",
      });
      assert.equal(r.total, 103);
      assert.equal(r.rows.length, 100);
      const next = await run({
        statistic: "top-100",
        event: "333",
        year: "2025",
        page_size: "100",
        page: "2",
      });
      assert.equal(next.rows.length, 3);
      assert.ok(next.rows.every((r) => r.rank === 1));
      const appearances = await run({
        statistic: "top-100-appearances",
        event: "333",
        year: "2025",
      });
      assert.equal(Number(appearances.rows[0].count), 103);
    } finally {
      await pool.query(
        "DELETE FROM result_attempts WHERE result_id=1 AND attempt_number>5",
      );
    }
  },
);
integration(
  "a linked final is one final, placed over all its rounds by the better result",
  async () => {
    await pool.query(
      "INSERT INTO competitions VALUES ('Linked2026','Linked Open 2026','Poland','2026-04-01','2026-04-01')",
    );
    await pool.query("INSERT INTO rounds VALUES (11,1,7),(12,2,7)");
    // Bob wins it in the first round and skips the second, whose winner is second overall.
    // Cara solves nothing in the second round, so only her first one counts.
    const linked = [
      ["2025BBBB01", 11, 1, 55, 60, 1],
      ["2025AAAA01", 11, 2, 50, 65, 2],
      ["2025CCCC01", 11, 3, 65, 70, 4],
      ["2025DDDD01", 11, 4, 75, 80, 5],
      ["2025EEEE01", 11, 5, 85, 90, 3],
      ["2025AAAA01", 12, 1, 58, 62, 2],
      ["2025EEEE01", 12, 2, 59, 64, 3],
      ["2025CCCC01", 12, 3, -1, -1, 4],
    ].map(([person, round, pos, best, average, overall], index) => [
      9100 + index, person, "China", "Linked2026", "222", round === 11 ? "1" : "f",
      pos, best, average, "", "", round, "a", overall,
    ]);
    await pool.query("INSERT INTO results VALUES ?", [linked]);
    try {
      await buildStatisticsEntries(pool);
      const [places] = await pool.query(
        "SELECT person_id, round_type_id, pos, best, average FROM statistics_places WHERE competition_id='Linked2026' ORDER BY pos",
      );
      assert.deepEqual(places.map((row) => Object.values(row)), [
        ["2025BBBB01", "f", 1, 55, 60],
        ["2025AAAA01", "f", 2, 58, 62],
        ["2025EEEE01", "f", 3, 59, 64],
        ["2025CCCC01", "f", 4, 65, 70],
      ]);

      const filters = { events: "222", year: "2026" };
      const medals = await run({ statistic: "medal-collection", ...filters });
      assert.deepEqual(
        medals.rows.map((r) => [r.person_id, Number(r.gold), Number(r.silver), Number(r.bronze)]).sort(),
        [
          ["2025AAAA01", 0, 1, 0],
          ["2025BBBB01", 1, 0, 0],
          ["2025EEEE01", 0, 0, 1],
        ],
      );
      const seconds = await run({ statistic: "most-pos", pos: "2", ...filters });
      assert.deepEqual(
        seconds.rows.map((r) => [r.person_id, Number(r.count)]),
        [["2025AAAA01", 1]],
      );
      const [podium] = (await run({ statistic: "best-podiums", event: "222" })).rows;
      assert.equal(Number(podium.value), 60 + 62 + 64);

      const listed = async (statistic) =>
        (await run({ statistic, event: "222" })).rows.map((r) => r.person_id).sort();
      assert.deepEqual(await listed("uncrowned-kings"), ["2025CCCC01", "2025DDDD01", "2025EEEE01"]);
      assert.deepEqual(await listed("podium-missers"), ["2025CCCC01", "2025DDDD01"]);
    } finally {
      await pool.query("DELETE FROM results WHERE competition_id='Linked2026'");
      await pool.query("DELETE FROM competitions WHERE id='Linked2026'");
      await pool.query("DELETE FROM rounds WHERE linked_round_id=7");
      await buildStatisticsEntries(pool);
    }
  },
);
integration(
  "missers exclude lifetime regional achievements and use the event preferred format",
  async () => {
    const kings = await run({
      statistic: "uncrowned-kings",
      event: "333",
      region: "China",
    });
    assert.equal(kings.result_type, "average");
    assert.equal(kings.rows[0].person_id, "2025EEEE01");
    assert.ok(!kings.rows.some((r) => r.person_id === "2025AAAA01"));
    const podium = await run({
      statistic: "podium-missers",
      event: "333",
      region: "China",
    });
    assert.ok(!podium.rows.some((r) => r.person_id === "2025CCCC01"));
    const records = await run({
      statistic: "record-missers",
      event: "333",
      type: "single",
    });
    assert.ok(!records.rows.some((r) => r.person_id === "2025BBBB01"));
  },
);
integration("record flags use WR/CR/NR weighted scores", async () => {
  const r = await run({ statistic: "records-person", year: "2025" });
  assert.equal(
    Number(r.rows.find((r) => r.person_id === "2025AAAA01").score),
    6,
  );
  assert.equal(
    Number(r.rows.find((r) => r.person_id === "2025BBBB01").score),
    10,
  );
});
integration(
  "completion requires every current single and available average, then measures elapsed days",
  async () => {
    const r = await run({ statistic: "all-events-achiever" });
    assert.equal(r.rows.length, 1);
    assert.equal(r.rows[0].person_id, "2025AAAA01");
    assert.equal(r.rows[0].finish_date, "2026-03-02");
    assert.equal(Number(r.rows[0].competitions), 3);
    assert.equal(Number(r.rows[0].days), 426);
  },
);
integration(
  "podiums include competitors, FMC successful-attempt means and Multi-Blind points",
  async () => {
    const standard = await run({
      statistic: "best-podiums",
      event: "333",
      region: "China",
    });
    assert.equal(standard.rows.length, 1);
    assert.equal(Number(standard.rows[0].value), 640);
    assert.equal(standard.rows[0].podium.length, 3);
    const fm = await run({ statistic: "best-podiums", event: "333fm" });
    assert.equal(Math.round(Number(fm.rows[0].value)), 7500);
    const multi = await run({ statistic: "best-podiums", event: "333mbf" });
    assert.equal(Number(multi.rows[0].value), 54);
    assert.equal(multi.rows[0].mean, 18);
  },
);
integration(
  "nth place counts every round and optionally includes unsuccessful results",
  async () => {
    const a = await run({ statistic: "most-pos", pos: "4" }),
      b = await run({ statistic: "most-pos", pos: "4", include_dnf: "1" });
    assert.equal(
      Number(a.rows.find((r) => r.person_id === "2025DDDD01").count),
      1,
    );
    assert.equal(
      Number(b.rows.find((r) => r.person_id === "2025DDDD01").count),
      2,
    );
  },
);
integration(
  "service deduplicates simultaneous expensive requests and caches completed results",
  async () => {
    const service = createStatisticsService(pool),
      [a, b] = await Promise.all([
        service.get({ statistic: "most-persons" }),
        service.get({ statistic: "most-persons" }),
      ]);
    assert.strictEqual(a, b);
    assert.strictEqual(a, await service.get({ statistic: "most-persons" }));
  },
);

integration(
  "standing records use the first matching result and age at the export date",
  async () => {
    const result = await run({
      statistic: "oldest-standing-records",
      region: "World",
      events: "222",
      type: "single",
    });
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].person_id, "2025AAAA01");
    assert.equal(result.rows[0].date, "2025-01-01");
    assert.equal(Number(result.rows[0].days), 608);
    const averages = await run({
      statistic: "oldest-standing-records",
      events: "222",
      type: "average",
    });
    assert.equal(Number(averages.rows[0].value), 70);
  },
);

integration(
  "top-100 averages include ordered individual attempts, including DNF and DNS",
  async () => {
    const result = await run({
      statistic: "top-100",
      event: "333",
      type: "average",
      year: "2025",
    });
    assert.equal(result.rows.length, 4);
    assert.equal(result.rows[0].value, 110);
    assert.deepEqual(
      result.rows.find((row) => row.person_id === "2025BBBB01").attempts_detail,
      [200, 210, 220, -1, -2],
    );
  },
);

function fakeStatisticsPool() {
  const state = {
    exportTimestamp: "2026-09-01 00:00:00",
    statements: [],
    seed: 0,
  };
  const pool = {
    async query(sql, params = []) {
      state.statements.push({ sql, params });
      if (sql.includes("FROM statistics_defaults")) {
        if (state.storedError) throw state.storedError;
        const value = state.stored?.[params[0]];
        return [value === undefined ? [] : [{ value }]];
      }
      if (sql.includes("WHERE field='export_timestamp'"))
        return [[{ value: state.exportTimestamp }]];
      if (sql.includes("SELECT id, name FROM countries"))
        return [[{ id: "China", name: "China" }]];
      if (sql.includes("SELECT id, name FROM continents"))
        return [[{ id: "_Asia", name: "Asia" }]];
      if (sql.includes("SELECT e.id, e.name, EXISTS"))
        return [
          [
            { id: "222", name: "2x2x2", has_average: 1 },
            { id: "333", name: "3x3x3", has_average: 1 },
          ],
        ];
      if (sql.includes("SELECT DISTINCT YEAR")) return [[{ year: 2025 }]];
      if (sql.endsWith("SELECT COUNT(*) AS total FROM standings"))
        return [[{ total: 25 }]];
      const limit = params.at(-2),
        offset = params.at(-1);
      return [
        Array.from({ length: 25 }, (_, index) => ({
          person_id: `person-${index}`,
          person_name: `Person ${index}`,
          country_name: "China",
          count: state.seed + 25 - index,
          rank: index + 1,
          total: 25,
        })).slice(offset, offset + limit),
      ];
    },
  };
  return {
    pool,
    state,
    computations: () =>
      state.statements.filter((s) => s.sql.includes("RANK() OVER")).length,
  };
}

test("the pair queue shares chunks, rejects overflow and frees slots after failure and success", {
  timeout: 5000,
}, async () => {
  const { pool } = fakeStatisticsPool();
  const query = pool.query;
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  let loads = 0;
  pool.query = async (sql, params) => {
    if (!sql.includes("FROM statistics_rosters")) return query(sql, params);
    if (++loads === 1) {
      await blocked;
      throw new Error("Roster read failed");
    }
    return [[]];
  };
  const service = createStatisticsService(pool);
  await service.options();
  const page = (page) => service.get({ statistic: "most-competitions-together", page: String(page) });
  const failed = assert.rejects(page(1), /Roster read failed/);
  const queued = [page(11), page(12), page(21)];
  await assert.rejects(page(31), QueueFullError);
  assert.equal(loads, 1);
  release();
  await failed;
  await Promise.all(queued);
  assert.equal(loads, 3);
  await Promise.all([page(1), page(31), page(41)]);
  assert.equal(loads, 6);
});

test("a full pool during the stored lookup does not trigger a live computation", async () => {
  const { pool, state, computations } = fakeStatisticsPool();
  const service = createStatisticsService(pool);
  state.storedError = Object.assign(new Error("Queue limit reached."), { code: "POOL_ENQUEUELIMIT" });
  await assert.rejects(service.get({}), state.storedError);
  assert.equal(computations(), 0);
  state.storedError = undefined;
  await service.get({});
  assert.equal(computations(), 1);
});

test("adjacent pages share one computation, concurrent requests share chunks, and chunk boundaries preserve ranks", async () => {
  const { pool, computations } = fakeStatisticsPool();
  const service = createStatisticsService(pool);
  const [first, second] = await Promise.all([
    service.get({ page_size: "2" }),
    service.get({ page_size: "2", page: "2" }),
  ]);
  assert.equal(computations(), 1);
  assert.deepEqual(
    first.rows.map((r) => r.rank),
    [1, 2],
  );
  assert.deepEqual(
    second.rows.map((r) => r.rank),
    [3, 4],
  );
  assert.equal(second.page, 2);
  assert.equal(second.page_size, 2);
  assert.equal(second.total, 25);
  const boundary = await service.get({ page_size: "2", page: "11" });
  assert.equal(computations(), 2);
  assert.deepEqual(
    boundary.rows.map((r) => r.rank),
    [21, 22],
  );
  const last = await service.get({ page_size: "2", page: "13" });
  assert.equal(computations(), 2);
  assert.deepEqual(
    last.rows.map((r) => r.rank),
    [25],
  );
  const empty = await service.get({ page_size: "2", page: "999" });
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.total, 25);
});

test("a stored default view answers without running the statistic, keyed on export, filters and statement", async () => {
  const { pool, state, computations } = fakeStatisticsPool();
  const service = createStatisticsService(pool);
  const metadata = await service.options();
  const chunk = chunkFiltersFor(parseStatisticsFilters({}, metadata));
  const key = storedChunkKey(chunk, metadata);
  const storedRows = [{ person_id: "stored", rank: 1, count: 7 }];
  state.stored = {
    [key]: JSON.stringify({ rows: storedRows, total: 1, filters: chunk }),
  };
  const page = await service.get({});
  assert.equal(computations(), 0);
  assert.deepEqual(page.rows, storedRows);
  assert.equal(page.page, 1);
  // Another export, other filters or another statement never share a key.
  assert.notEqual(
    storedChunkKey(chunk, { ...metadata, export_timestamp: "2026-10-01 00:00:00" }),
    key,
  );
  assert.notEqual(
    storedChunkKey(
      chunkFiltersFor(parseStatisticsFilters({ gender: "f" }, metadata)),
      metadata,
    ),
    key,
  );
  assert.notEqual(
    storedChunkKey(
      chunkFiltersFor(
        parseStatisticsFilters({ statistic: "most-persons" }, metadata),
      ),
      metadata,
    ),
    key,
  );
});

test("without a stored view, or when reading one fails, the statistic runs as before", async () => {
  const missing = fakeStatisticsPool();
  const first = await createStatisticsService(missing.pool).get({});
  assert.equal(missing.computations(), 1);
  assert.equal(first.rows.length, 25);
  const failing = fakeStatisticsPool();
  failing.state.storedError = Object.assign(new Error("no such table"), {
    code: "ER_NO_SUCH_TABLE",
  });
  const second = await createStatisticsService(failing.pool).get({});
  assert.equal(failing.computations(), 1);
  assert.deepEqual(second.rows, first.rows);
});

test("equivalent event selections reuse the same cached query", async () => {
  const { pool, computations } = fakeStatisticsPool();
  const service = createStatisticsService(pool);
  const a = await service.get({ events: "333,222,333" }),
    b = await service.get({ events: "222,333" });
  assert.strictEqual(a, b);
  assert.equal(computations(), 1);
  assert.deepEqual(a.filters.events, ["222", "333"]);
});

test("metadata refresh checks only the timestamp and an updated export invalidates cached pages", async (t) => {
  let clock = 1000;
  t.mock.method(Date, "now", () => clock);
  const { pool, state, computations } = fakeStatisticsPool();
  const service = createStatisticsService(pool);
  const initial = await service.get({});
  const calls = state.statements.length;
  clock += 60001;
  await service.options();
  assert.equal(state.statements.length, calls + 1);
  assert.ok(
    state.statements.at(-1).sql.includes("WHERE field='export_timestamp'"),
  );
  assert.strictEqual(await service.get({}), initial);
  state.exportTimestamp = "2026-09-02 00:00:00";
  state.seed = 100;
  clock += 60001;
  const refreshed = await service.get({});
  assert.equal(computations(), 2);
  assert.notStrictEqual(initial, refreshed);
  assert.equal(refreshed.export_timestamp, state.exportTimestamp);
  assert.equal(refreshed.rows[0].count, 125);
});

test("cached rows stay bounded and an evicted chunk is recomputed correctly", async () => {
  const { pool, state, computations } = fakeStatisticsPool();
  const base = pool.query.bind(pool);
  pool.query = async (sql, params) => {
    const result = await base(sql, params);
    if (sql.includes("RANK() OVER")) {
      const limit = params.at(-2),
        offset = params.at(-1);
      return [
        Array.from({ length: limit }, (_, index) => ({
          person_id: `person-${offset + index}`,
          person_name: `Person ${offset + index}`,
          country_name: "China",
          count: 20000 - offset - index,
          rank: offset + index + 1,
          total: 20000,
        })),
      ];
    }
    return result;
  };
  const service = createStatisticsService(pool);
  for (let chunk = 0; chunk < 11; chunk++)
    await service.get({ page_size: "100", page: String(chunk * 10 + 1) });
  assert.equal(computations(), 11);
  // Page 2 has not been individually cached; its first chunk was evicted by the row budget.
  const page = await service.get({ page_size: "100", page: "2" });
  assert.equal(computations(), 12);
  assert.equal(page.rows[0].rank, 101);
  assert.ok(state.statements.length > 11);
});

integration(
  "top-100 candidate reduction matches a full-attempt ranking with more than 100 rounds",
  async () => {
    const results = [],
      attempts = [];
    for (let index = 0; index < 220; index++) {
      const id = 10000 + index;
      const best = 500 + index;
      results.push([
        id,
        "2025AAAA01",
        "China",
        "China2025",
        "333",
        "1",
        1,
        best,
        best + 200,
        "",
        "",
        1,
        "a",
        99,
      ]);
      for (let slot = 1; slot <= 5; slot++)
        attempts.push([id, slot, best + (slot - 1) * 100]);
    }
    await pool.query("INSERT INTO results VALUES ?", [results]);
    await pool.query("INSERT INTO result_attempts VALUES ?", [attempts]);
    try {
      const optimized = await run({
        statistic: "top-100",
        event: "333",
        type: "single",
        page_size: "100",
      });
      const [expected] = await pool.query(`WITH all_attempts AS (
      SELECT r.id AS result_id,r.person_id,p.name AS person_name,a.attempt_number,a.value,
        RANK() OVER (ORDER BY a.value) AS rank
      FROM results r JOIN result_attempts a ON a.result_id=r.id
      JOIN persons p ON p.wca_id=r.person_id AND p.sub_id=1
      WHERE r.event_id='333' AND a.value>0
    ) SELECT * FROM all_attempts WHERE rank<=100 ORDER BY value,person_name,person_id,result_id,attempt_number`);
      assert.equal(optimized.total, expected.length);
      const shape = (row) => [
        row.result_id,
        row.attempt_number,
        row.value,
        row.rank,
      ];
      assert.deepEqual(
        optimized.rows.map(shape),
        expected.slice(0, 100).map(shape),
      );
      const remaining = await run({
        statistic: "top-100",
        event: "333",
        type: "single",
        page_size: "100",
        page: "2",
      });
      assert.deepEqual(
        remaining.rows.map(shape),
        expected.slice(100).map(shape),
      );
    } finally {
      await pool.query("DELETE FROM result_attempts WHERE result_id>=10000");
      await pool.query("DELETE FROM results WHERE id>=10000");
    }
  },
);

integration(
  "the top-100 cutoff follows the filters, for singles and averages",
  async () => {
    const results = [],
      attempts = [];
    for (let index = 0; index < 220; index++) {
      const id = 10000 + index;
      const best = 500 + index;
      // Averages run opposite to singles, so a cutoff read off the wrong column shows.
      results.push([
        id,
        "2025AAAA01",
        "China",
        "China2025",
        "333",
        "1",
        1,
        best,
        2000 - index,
        "",
        "",
        1,
        "a",
        99,
      ]);
      attempts.push([id, 1, best]);
    }
    await pool.query("INSERT INTO results VALUES ?", [results]);
    await pool.query("INSERT INTO result_attempts VALUES ?", [attempts]);
    try {
      // What the filters leave out is faster than these, so a cutoff ignoring them is too low.
      const filters = { region: "_Asia", gender: "f", year: "2025" };
      const where =
        "r.event_id='333' AND rc.continent_id='_Asia' AND p.gender='f' AND YEAR(c.start_date)=2025";
      const joins =
        "JOIN persons p ON p.wca_id=r.person_id AND p.sub_id=1 JOIN countries rc ON rc.id=r.country_id JOIN competitions c ON c.id=r.competition_id";
      for (const [type, candidates] of [
        [
          "single",
          `SELECT r.id AS result_id,a.value FROM results r JOIN result_attempts a ON a.result_id=r.id ${joins} WHERE ${where} AND a.value>0`,
        ],
        [
          "average",
          `SELECT r.id AS result_id,r.average AS value FROM results r ${joins} WHERE ${where} AND r.average>0`,
        ],
      ]) {
        const [expected] = await pool.query(
          `SELECT * FROM (SELECT v.*,RANK() OVER (ORDER BY value) AS \`rank\` FROM (${candidates}) v) ranked WHERE \`rank\`<=100 ORDER BY value,result_id`,
        );
        assert.ok(expected.length >= 100, type);
        const query = { event: "333", type, page_size: "100", ...filters };
        const top = await run({ statistic: "top-100", ...query });
        const shape = (row) => [row.result_id, row.value, row.rank];
        const inOrder = (rows) =>
          rows.map(shape).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
        assert.equal(top.total, expected.length, type);
        assert.deepEqual(
          inOrder(top.rows),
          inOrder(expected.slice(0, 100)),
          type,
        );
        const appearances = await run({
          statistic: "top-100-appearances",
          ...query,
        });
        assert.equal(
          appearances.rows.reduce((sum, row) => sum + Number(row.count), 0),
          expected.length,
          type,
        );
      }
      const none = await run({
        statistic: "top-100",
        event: "333",
        region: "Poland",
        gender: "f",
      });
      assert.deepEqual([none.total, none.rows], [0, []]);
    } finally {
      await pool.query("DELETE FROM result_attempts WHERE result_id>=10000");
      await pool.query("DELETE FROM results WHERE id>=10000");
    }
  },
);

test("the top-100 cutoff is read first and reaches the ranking as a parameter", async () => {
  // As a subquery its value is unknown while MariaDB plans, and the ranking reads every
  // result in the export instead of a range of the index.
  for (const statistic of ["top-100", "top-100-appearances"])
    for (const type of ["single", "average"]) {
      const statements = [];
      const pool = {
        async query(sql, params) {
          statements.push({ sql, params });
          return [statements.length === 1 ? [{ value: 1234 }] : []];
        },
      };
      await getStatistics(
        pool,
        parseStatisticsFilters(
          { statistic, type, event: "333" },
          fixtureOptions,
        ),
        fixtureOptions,
      );
      const [cutoff, ranking] = statements;
      const column = type === "single" ? "r.best" : "r.average";
      assert.match(cutoff.sql, /ORDER BY round_value LIMIT 100/);
      assert.ok(!cutoff.params.includes(1234));
      assert.ok(ranking.sql.includes(`${column}<=?`), `${statistic} ${type}`);
      assert.doesNotMatch(ranking.sql, /LIMIT 100\)/);
      assert.equal(
        ranking.params.filter((value) => value === 1234).length,
        type === "single" ? 2 : 1,
      );
    }
});

test("a stored view is keyed on the statement that prepares it as well", () => {
  const filters = chunkFiltersFor(
    parseStatisticsFilters({ statistic: "top-100" }, fixtureOptions),
  );
  const { sql, params, preparation } = buildStatisticsQuery(
    filters,
    fixtureOptions,
  );
  const hash = (...parts) =>
    createHash("sha1")
      .update(
        JSON.stringify([fixtureOptions.export_timestamp, filters, ...parts]),
      )
      .digest("hex");
  const key = storedChunkKey(filters, fixtureOptions);
  assert.equal(key, hash(sql, params, preparation));
  assert.notEqual(key, hash(sql, params));
});

test("statistics run with split materialization off, so MariaDB 10.5 groups the export once", async () => {
  const { pool, state } = fakeStatisticsPool();
  const service = createStatisticsService(pool);
  await service.get({ statistic: "most-competitions" });
  const computation = state.statements.find((s) => s.sql.includes("RANK() OVER"));
  assert.match(
    computation.sql,
    /^SET STATEMENT [^]*optimizer_switch='split_materialized=off' FOR /,
  );
});

integration(
  "stored default views match the live statistics, and a rerun recomputes only what changed",
  async () => {
    const quiet = console.log;
    console.log = () => {};
    try {
      await computeStatisticsDefaults(pool);
      const [stored] = await pool.query(
        "SELECT statistic, chunk_key FROM statistics_defaults ORDER BY statistic",
      );
      assert.deepEqual(
        stored.map((row) => row.statistic),
        STATISTICS.map((s) => s.id).sort(),
      );
      const service = createStatisticsService(pool);
      for (const statistic of STATISTICS) {
        const live = await getStatistics(
          pool,
          parseStatisticsFilters({ statistic: statistic.id }, options),
          options,
        );
        const served = await service.get({ statistic: statistic.id });
        assert.deepEqual(
          JSON.parse(JSON.stringify(served.rows)),
          JSON.parse(JSON.stringify(live.rows)),
          statistic.id,
        );
        assert.equal(served.total, live.total, statistic.id);
      }
      // Nothing changed: the rerun finds every key and stores nothing new.
      await computeStatisticsDefaults(pool);
      const [again] = await pool.query(
        "SELECT chunk_key FROM statistics_defaults ORDER BY statistic",
      );
      assert.deepEqual(again, stored.map(({ chunk_key }) => ({ chunk_key })));
      // A new export replaces every key and removes the previous ones.
      await pool.query(
        "UPDATE wca_statistics_metadata SET value='2026-09-02 00:00:00' WHERE field='export_timestamp'",
      );
      try {
        await computeStatisticsDefaults(pool);
        const [replaced] = await pool.query(
          "SELECT chunk_key FROM statistics_defaults",
        );
        assert.equal(replaced.length, STATISTICS.length);
        const previous = new Set(stored.map((row) => row.chunk_key));
        assert.ok(replaced.every((row) => !previous.has(row.chunk_key)));
      } finally {
        await pool.query(
          "UPDATE wca_statistics_metadata SET value='2026-09-01 00:00:00' WHERE field='export_timestamp'",
        );
      }
    } finally {
      console.log = quiet;
      await pool.query("DROP TABLE IF EXISTS statistics_defaults");
    }
  },
);
