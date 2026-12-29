const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const mysql = require("mysql2");
const mysqlPromise = require("mysql2/promise");

const { computeWrapped } = require("../dist/compute_wrapped");
const { wrappedCodeVersion } = require("../dist/wrapped/code_version");
process.env.JWT_SECRET = "test-jwt-secret";
const { createWrappedApp, networkOf } = require("../dist/wrapped/endpoint");

const socket = process.env.TEST_DB_SOCKET;
const database = `wca_wrapped_test_${process.pid}`;
let admin, builder, pool;

const five = (time) => Array(5).fill(time);

const PEOPLE = [
  ["2010FAYF01", "Fay", "Germany"],
  ["2025ADAA01", "Ada (Ада)", "Poland"],
  ["2025BENB01", "Ben", "Germany"],
  ["2026CYDC01", "Cyd", "Poland"],
  ["2026DEED01", "Dee", "Poland"],
  ["2026EVEE01", "Eve", "Poland"],
  ["2026GUSG01", "Gus", "Germany"],
  ["2026HALH01", "Hal", "Poland"],
  ["2026IVYI01", "Ivy", "Poland"],
  ["2026JONJ01", "Jon", "Poland"],
  ["2024KIMK01", "Kim", "Poland"],
  ["2012LEOL01", "Leo", "Poland"],
];
/** As in the export: another gender is "o", and some have none. */
const GENDERS = { "2025BENB01": "m", "2026CYDC01": "f", "2026EVEE01": "o" };

const COMPETITIONS = [
  ["Old2025", "Krakow, Hall", "Poland", "2025-05-10", 50, 20],
  ["First2026", "Krakow", "Poland", "2026-01-10", 50, 20],
  ["Second2026", "Berlin", "Germany", "2026-02-14", 52.5, 13.4],
  // Fewest Moves in two cities: nobody met anybody.
  ["Cities2026", "Multiple cities", "Poland", "2026-03-14", 51, 19],
  ["Dual2026", "Gdansk", "Poland", "2026-04-18", 54.4, 18.6],
  // Across the city from First2026, so not a new place.
  ["Third2026", "Krakow", "Poland", "2026-06-06", 50.2, 20],
];

const FIRST_ROUND = {
  "2025BENB01": five(900),
  "2026CYDC01": five(1050),
  "2026EVEE01": five(1200),
  "2026GUSG01": five(1210),
};
const FINAL = { "2025BENB01": five(900), "2026CYDC01": five(950), "2026EVEE01": five(990) };

// Ranked by the better of two linked rounds: Dee wins without the second one, whose third place
// is only fourth overall.
const DUAL = {
  linkedId: 1,
  places: { "2026DEED01": 1, "2026JONJ01": 2, "2026IVYI01": 3, "2026HALH01": 4 },
};

// [competition, event, number, round type, format, attempts by person, linked rounds]
const ROUNDS = [
  ["Old2025", "333", 1, "c", "a", { "2025ADAA01": five(1200), "2025BENB01": five(1300), "2024KIMK01": five(1400) }],
  ["First2026", "333", 1, "1", "a", { ...FIRST_ROUND, "2025ADAA01": [1000, 900, 1100, -1, 1000] }],
  // Not linked, so the place over all rounds (wrong here, as in a head-to-head final) is unused.
  [
    "First2026", "333", 2, "f", "a",
    { ...FINAL, "2025ADAA01": [1000, 1010, 990, 1000, 1000] },
    { places: { "2025ADAA01": 1, "2025BENB01": 4 } },
  ],
  ["Second2026", "333", 1, "1", "a", { ...FIRST_ROUND, "2025ADAA01": five(1000) }],
  ["Second2026", "333", 2, "f", "a", { ...FINAL, "2025ADAA01": [800, 1200, 1200, 1200, -2] }],
  [
    "Cities2026", "333fm", 1, "f", "m",
    {
      "2025ADAA01": [30, 31, 32],
      "2026DEED01": [34, 35, 36],
      "2026HALH01": [40, 40, 40],
      "2026IVYI01": [41, 41, 41],
      "2026JONJ01": [42, 42, 42],
    },
  ],
  [
    "Dual2026", "333", 1, "1", "a",
    {
      "2026DEED01": five(2000),
      "2026HALH01": five(2100),
      "2026IVYI01": five(2200),
      "2026JONJ01": five(2300),
    },
    DUAL,
  ],
  [
    "Dual2026", "333", 2, "f", "a",
    { "2026JONJ01": five(2010), "2026IVYI01": five(2050), "2026HALH01": five(2150) },
    DUAL,
  ],
  ["Third2026", "333", 1, "1", "a", { ...FIRST_ROUND, "2025ADAA01": five(1100) }],
  ["Third2026", "333", 2, "f", "a", { ...FINAL, "2025ADAA01": five(880) }],
];

// Single and average record of a result, as the export marks them.
const MARKS = {
  "Second2026 1 2025BENB01": ["WR"],
  "First2026 2 2025ADAA01": [undefined, "NR"],
  "Second2026 2 2025ADAA01": ["ER"],
};

const CHAMPIONSHIPS = [
  [1, "Old2025", "PL"],
  [2, "Dual2026", "PL"],
  [3, "Third2026", "PL"],
  // Not of a country, so not nationals.
  [4, "First2026", "_Europe"],
];

// Kim competed for Germany back then, and for Poland now.
const countryOf = (person) =>
  person === "2024KIMK01" ? "Germany" : PEOPLE.find(([id]) => id === person)[2];

function averageOf(attempts, format) {
  const sorted = attempts.map((value) => (value > 0 ? value : Infinity)).sort((a, b) => a - b);
  const counting = format === "a" ? sorted.slice(1, 4) : sorted;
  const mean = counting.reduce((sum, value) => sum + value, 0) / 3;
  if (mean === Infinity) return -1;
  return Math.round(format === "m" ? mean * 100 : mean);
}

async function insertRound(id, [competition, event, number, type, format, attemptsOf, linked]) {
  await admin.query("INSERT INTO rounds VALUES (?, ?, ?)", [id, number, linked?.linkedId ?? null]);
  const entries = Object.entries(attemptsOf)
    .map(([person, attempts]) => ({ person, attempts, average: averageOf(attempts, format) }))
    .sort((a, b) => a.average - b.average);
  for (const [index, { person, attempts, average }] of entries.entries()) {
    const best = Math.min(...attempts.filter((value) => value > 0));
    const [singleMark = null, averageMark = null] = MARKS[`${competition} ${number} ${person}`] ?? [];
    const [{ insertId }] = await admin.query(
      `INSERT INTO results (person_id, country_id, competition_id, event_id, round_id, round_type_id, format_id,
                            pos, global_pos, best, average, regional_single_record, regional_average_record)
       VALUES (?)`,
      [[person, countryOf(person), competition, event, id, type, format, index + 1, linked?.places[person] ?? index + 1, best, average, singleMark, averageMark]],
    );
    await admin.query("INSERT INTO result_attempts VALUES ?", [
      attempts.map((value, attempt) => [insertId, attempt + 1, value]),
    ]);
  }
  await admin.query("INSERT INTO scrambles VALUES ?", [
    [1, 2, 3, 4, 5].map((attempt) => [id, "A", 0, attempt, `R${id} U${attempt}`]),
  ]);
}

before(async () => {
  if (!socket) return;
  // Require an explicit disposable test socket; never read production DB settings.
  admin = await mysqlPromise.createConnection({ socketPath: socket, user: "root" });
  await admin.query(`CREATE DATABASE \`${database}\` DEFAULT CHARSET utf8mb4`);
  await admin.changeUser({ database });
  for (const sql of [
    "CREATE TABLE countries (id VARCHAR(50) PRIMARY KEY, name VARCHAR(50), iso2 CHAR(2))",
    "INSERT INTO countries VALUES ('Germany','Germany','DE'),('Poland','Poland','PL')",
    "CREATE TABLE events (id VARCHAR(6) PRIMARY KEY, `rank` INT)",
    "INSERT INTO events VALUES ('333',10),('333fm',20)",
    "CREATE TABLE persons (wca_id VARCHAR(10), sub_id INT, name VARCHAR(80), country_id VARCHAR(50), gender VARCHAR(1))",
    `CREATE TABLE competitions (id VARCHAR(32) PRIMARY KEY, name VARCHAR(50), city_name VARCHAR(50),
       country_id VARCHAR(50), start_date DATE, end_date DATE, latitude INT, longitude INT)`,
    "CREATE TABLE competition_venues (competition_id VARCHAR(32))",
    "INSERT INTO competition_venues VALUES ('First2026'),('Cities2026'),('Cities2026')",
    "CREATE TABLE competition_events (competition_id VARCHAR(32), event_id VARCHAR(6))",
    "INSERT INTO competition_events VALUES ('First2026','333'),('Cities2026','333fm')",
    "CREATE TABLE rounds (id INT PRIMARY KEY, number INT, linked_round_id INT)",
    `CREATE TABLE results (id INT AUTO_INCREMENT PRIMARY KEY, person_id VARCHAR(10), country_id VARCHAR(50),
       competition_id VARCHAR(32), event_id VARCHAR(6), round_id INT, round_type_id CHAR(1),
       format_id CHAR(1), pos INT, global_pos INT, best INT, average INT,
       regional_single_record CHAR(3), regional_average_record CHAR(3))`,
    "CREATE TABLE result_attempts (result_id INT, attempt_number INT, value INT, PRIMARY KEY (result_id, attempt_number))",
    "CREATE TABLE scrambles (round_id INT, group_id VARCHAR(3), is_extra INT, scramble_num INT, scramble TEXT)",
    `CREATE TABLE championships (id INT PRIMARY KEY, competition_id VARCHAR(32),
       championship_type VARCHAR(50))`,
    "CREATE TABLE users (id INT PRIMARY KEY, wca_id VARCHAR(10))",
    "INSERT INTO users VALUES (1,'2010FAYF01'),(2,'2025BENB01'),(3,NULL),(4,'2025ADAA01'),(5,'2012LEOL01')",
    "CREATE TABLE competition_delegates (competition_id VARCHAR(32), delegate_id INT)",
    "INSERT INTO competition_delegates VALUES ('First2026',1),('First2026',2),('Second2026',1),('Old2025',2)",
    "CREATE TABLE competition_organizers (competition_id VARCHAR(32), organizer_id INT)",
    "INSERT INTO competition_organizers VALUES ('Old2025',5),('First2026',4),('First2026',5),('First2026',3),('Third2026',5)",
    "CREATE TABLE wca_statistics_metadata (field VARCHAR(50), value VARCHAR(50))",
    "INSERT INTO wca_statistics_metadata VALUES ('export_timestamp','2026-12-01T00:00:00Z')",
  ]) {
    await admin.query(sql);
  }
  await admin.query("INSERT INTO persons VALUES ?", [
    PEOPLE.map(([id, name, country]) => [id, 1, name, country, GENDERS[id] ?? null]),
  ]);
  await admin.query("INSERT INTO competitions VALUES ?", [
    COMPETITIONS.map(([id, city, country, date, lat, lon]) => [
      id, id, city, country, date, date, lat * 1e6, lon * 1e6,
    ]),
  ]);
  await admin.query("INSERT INTO championships VALUES ?", [CHAMPIONSHIPS]);
  for (const [index, round] of ROUNDS.entries()) await insertRound(index + 1, round);
  builder = mysql.createConnection({ socketPath: socket, user: "root", database, dateStrings: true });
  pool = mysqlPromise.createPool({ socketPath: socket, user: "root", database });
});

after(async () => {
  if (!socket) return;
  builder.end();
  await pool.end();
  await admin.query(`DROP DATABASE IF EXISTS \`${database}\``);
  await admin.end();
});

async function withServer(options, run) {
  const app = express();
  app.use("/api/wrapped", createWrappedApp(pool, options));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/wrapped`;
    await run((path, headers) => fetch(base + path, { headers }));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function documentOf(person, year = 2026) {
  const [[row]] = await admin.query("SELECT data FROM wrapped WHERE person_id = ? AND year = ?", [
    person,
    year,
  ]);
  return JSON.parse(row.data);
}

test("the endpoint says it is not ready while the table is missing", { skip: !socket }, () =>
  withServer({}, async (get) => {
    const response = await get("/2025ADAA01/2026");
    assert.equal(response.status, 503);
  }),
);

test("a competitor's year is put together from the export", { skip: !socket }, async () => {
  assert.equal(await computeWrapped(builder, [2026]), 11);
  const ada = await documentOf("2025ADAA01");

  assert.deepEqual(ada.person, { id: "2025ADAA01", name: "Ada", country: "Poland", iso2: "PL" });
  assert.equal(ada.first_year, false);
  assert.deepEqual(
    ada.competitions.map(({ id, lat, new_place, new_country, records, final }) => ({
      id, lat, new_place, new_country, records, final,
    })),
    [
      { id: "First2026", lat: 50, new_place: false, new_country: false, records: 3, final: { event: "333", place: 4 } },
      { id: "Second2026", lat: 52.5, new_place: true, new_country: true, records: 2, final: { event: "333", place: 4 } },
      { id: "Cities2026", lat: null, new_place: false, new_country: false, records: 2, final: { event: "333fm", place: 1 } },
      { id: "Third2026", lat: 50.2, new_place: false, new_country: false, records: 1, final: { event: "333", place: 1 } },
    ],
  );
  assert.deepEqual(ada.totals, { rounds: 7, solves: 32, dnfs: 1, finals: 4, podiums: 2, time: 28300 });
  assert.deepEqual(ada.events, [
    { event: "333", solves: 29, podiums: [1, 0, 0] },
    { event: "333fm", solves: 3, podiums: [1, 0, 0] },
  ]);
  assert.deepEqual(ada.records, {
    count: 8,
    events: [
      {
        event: "333",
        single: { before: 1200, now: 800, count: 2, competition: 1, barrier: 900 },
        // 10.00 was equalled at the second competition, which counts.
        average: { before: 1200, now: 880, count: 4, competition: 3, barrier: 900 },
      },
      {
        event: "333fm",
        single: { before: null, now: 30, count: 1, competition: 2, barrier: null },
        average: { before: null, now: 3100, count: 1, competition: 2, barrier: null },
      },
    ],
    run: { first: 0, last: 3 },
  });

  assert.equal(ada.best.value, 800);
  assert.deepEqual(ada.best.attempts, [800, 1200, 1200, 1200, -2]);
  assert.deepEqual(ada.best.scrambles, ["R5 U1"]);
  assert.deepEqual(ada.best.field, {
    place: 1,
    of: 4,
    times: [
      { id: "2025ADAA01", name: "Ada", place: 1, value: 800 },
      { id: "2025BENB01", name: "Ben", place: 2, value: 900 },
      { id: "2026CYDC01", name: "Cyd", place: 3, value: 950 },
      { id: "2026EVEE01", name: "Eve", place: 4, value: 990 },
    ],
  });
  assert.deepEqual(ada.best.under, {
    limit: 900, count: 6, of: 29, last_year_count: 0, last_year_of: 5,
  });
  assert.deepEqual(ada.best.rolling.map(({ size, last_year }) => [size, last_year]), [[12, null]]);

  // Dee was at the competition held in two cities only, and Ben was met last year already.
  assert.equal(ada.people.met, 4);
  assert.equal(ada.people.new, 3);
  assert.deepEqual(
    ada.people.together.map(({ name, gender }) => [name, gender]),
    [["Ben", "m"], ["Cyd", "f"], ["Eve", null], ["Gus", null]],
  );
  assert.deepEqual(ada.people.together[0], {
    id: "2025BENB01", name: "Ben", gender: "m", competitions: 3, rounds: 6, ahead: 1, behind: 5,
    podiums: 1,
  });
  assert.deepEqual(ada.people.podium, {
    competition: 3,
    event: "333",
    places: [
      { id: "2025ADAA01", name: "Ada", place: 1 },
      { id: "2025BENB01", name: "Ben", place: 2 },
      { id: "2026CYDC01", name: "Cyd", place: 3 },
    ],
  });

  assert.equal(ada.misses.fourth_places, 2);
  assert.equal(ada.misses.closest.length, 1, "one miss an event, the closest");
  const [miss] = ada.misses.closest;
  assert.deepEqual([miss.competition, miss.gap, miss.cut, miss.rows.length], [0, 10, 3, 4]);
  assert.deepEqual(
    miss.rows.map(({ name, gender }) => [name, gender]),
    [["Ben", "m"], ["Cyd", "f"], ["Eve", null], ["Ada", null]],
  );
  assert.deepEqual([ada.misses.win.competition, ada.misses.win.gap, ada.misses.win.other], [3, 20, "Ben"]);
  const { advance } = ada.misses;
  assert.deepEqual(
    [advance.competition, advance.gap, advance.place, advance.cut, advance.other],
    [3, 110, 3, 4, "Gus"],
  );

  assert.deepEqual(ada.ranks.week, { competition: 2, event: "333fm", value: 30, of: 5 });
  assert.deepEqual(ada.ranks.world_records, [
    { competition: 1, event: "333", type: "single", value: 900, name: "Ben" },
  ]);
  assert.deepEqual(ada.ranks.own_records, [
    { competition: 0, event: "333", type: "average", value: 1000, mark: "NR" },
    { competition: 1, event: "333", type: "single", value: 800, mark: "ER" },
  ]);
  assert.deepEqual(ada.season.longest_break, { weeks: 12, after: 2, before: 3 });
  assert.equal(ada.oddities.repeated.value, 1000);
  assert.equal(ada.oddities.repeated.count, 10);
  assert.deepEqual(ada.oddities.repeated.competitions, [0, 1]);
  assert.equal(ada.oddities.counting.value, 880);
  assert.equal(ada.delegated, null);
  assert.deepEqual(ada.organized, {
    competitions: [
      {
        id: "First2026", name: "First2026", city: "Krakow", country: "Poland", iso2: "PL",
        start: "2026-01-10", with: ["Leo"],
      },
    ],
    with: [{ id: "2012LEOL01", name: "Leo", competitions: 1 }],
  });

  const eve = await documentOf("2026EVEE01");
  assert.equal(eve.first_year, true);
  assert.deepEqual(eve.ranks.results[1], {
    event: "333",
    type: "average",
    world: { before: null, now: 4 },
    country: { before: null, now: 3 },
  });
});

test("a linked final is placed over both of its rounds", { skip: !socket }, async () => {
  const outcome = async (person) => {
    const { competitions, totals, misses } = await documentOf(person);
    const { final } = competitions.find(({ id }) => id === "Dual2026");
    return [final.place, totals.podiums, misses.fourth_places, misses.win];
  };
  // Dee, Hal, Ivy and Jon all have one other final, at the competition in several cities.
  assert.deepEqual(await outcome("2026DEED01"), [1, 2, 0, null]);
  assert.deepEqual(await outcome("2026JONJ01"), [2, 1, 0, null], "won the second round only");
  assert.deepEqual(await outcome("2026IVYI01"), [3, 1, 1, null]);
  assert.deepEqual(await outcome("2026HALH01"), [4, 1, 1, null]);
});

test("everybody at a competition is counted once, whatever rounds they did", { skip: !socket }, async () => {
  const { competitions } = await documentOf("2026JONJ01");
  assert.deepEqual(
    competitions.map(({ id, competitors }) => [id, competitors]),
    [["Cities2026", 5], ["Dual2026", 4]],
  );
});

test("solves are counted against those of everybody else", { skip: !socket }, async () => {
  const { solves } = await documentOf("2025ADAA01");
  assert.deepEqual(solves.busiest, { competition: 0, solves: 10 });
  // Everybody did all rounds at First2026 and Third2026. The DNS cost Ada the lead at Second2026.
  assert.deepEqual(solves.most_at, []);
  assert.equal(solves.country.place, 1);
  assert.equal(solves.country.of, 7);
  assert.deepEqual(solves.country.top[0], { id: "2025ADAA01", name: "Ada", solves: 32 });
  assert.equal(solves.country.top.length, 5);

  const eve = await documentOf("2026EVEE01");
  assert.deepEqual([eve.solves.country.place, eve.solves.country.top[1].solves], [2, 30]);
  const dee = await documentOf("2026DEED01");
  assert.equal(dee.solves.country, null, "last of seven");
  assert.deepEqual(dee.solves.busiest, { competition: 1, solves: 5 });
  const ben = await documentOf("2025BENB01");
  assert.equal(ben.solves.country, null, "two people from Germany");
  const jon = await documentOf("2026JONJ01");
  assert.deepEqual(jon.solves.most_at, [{ competition: 1, solves: 10, sharing: 2 }]);
});

test("a national podium is one among citizens, over linked rounds too", { skip: !socket }, async () => {
  const nationalsOf = async (person) => (await documentOf(person)).nationals;
  assert.deepEqual(await nationalsOf("2025ADAA01"), {
    podiums: [{ competition: 3, event: "333", place: 1 }],
    earlier: 1,
  });
  // Ben, from Germany, finished ahead of both.
  assert.deepEqual(await nationalsOf("2026CYDC01"), {
    podiums: [{ competition: 2, event: "333", place: 2 }],
    earlier: 0,
  });
  assert.deepEqual((await nationalsOf("2026EVEE01")).podiums[0].place, 3);
  assert.equal(await nationalsOf("2025BENB01"), null);
  // Dee skipped the second of the linked rounds.
  assert.deepEqual((await nationalsOf("2026DEED01")).podiums, [
    { competition: 1, event: "333", place: 1 },
  ]);
  assert.equal(await nationalsOf("2026HALH01"), null, "fourth over both rounds");
});

test("people met are counted without anybody met three times", { skip: !socket }, async () => {
  const { people } = await documentOf("2026DEED01");
  assert.deepEqual(people, { met: 3, new: 3, together: [], podium: null, hardest: null, rivals: [] });
});

test("somebody who only delegated has a page with that part alone", { skip: !socket }, async () => {
  const fay = await documentOf("2010FAYF01");
  assert.deepEqual(fay.competitions, []);
  assert.equal(fay.best, null);
  assert.equal(fay.people, null);
  assert.deepEqual(
    fay.delegated.competitions.map(({ id, with: others }) => [id, others]),
    [["First2026", ["Ben"]], ["Second2026", []]],
  );
  assert.deepEqual(fay.delegated.with, [{ id: "2025BENB01", name: "Ben", competitions: 1 }]);
  assert.equal(fay.organized, null);
});

test("somebody who only organized has a page with that part alone", { skip: !socket }, async () => {
  const leo = await documentOf("2012LEOL01");
  assert.deepEqual(leo.competitions, []);
  assert.equal(leo.delegated, null);
  assert.deepEqual(
    leo.organized.competitions.map(({ id, with: others }) => [id, others]),
    [["First2026", ["Ada"]], ["Third2026", []]],
  );
});

test("a rebuild swaps the finished table in and leaves nothing behind", { skip: !socket }, async () => {
  await admin.query("UPDATE wrapped SET data = 'old' WHERE person_id = '2025ADAA01'");
  let beforeSwap;
  const query = builder.query.bind(builder);
  builder.query = (sql, ...rest) => {
    if (typeof sql === "string" && sql.startsWith("RENAME TABLE")) {
      admin
        .query("SELECT data FROM wrapped WHERE person_id = '2025ADAA01'")
        .then(([[row]]) => {
          beforeSwap = row.data;
          query(sql, ...rest);
        }, rest.at(-1));
      return;
    }
    return query(sql, ...rest);
  };
  await computeWrapped(builder, [2026]);
  assert.equal(beforeSwap, "old");
  assert.equal((await documentOf("2025ADAA01")).totals.rounds, 7);
  const [leftovers] = await admin.query("SHOW TABLES LIKE 'wrapped\\_%'");
  assert.deepEqual(leftovers, []);
});

test("an earlier year knows nothing of what came after it", { skip: !socket }, async () => {
  assert.equal(await computeWrapped(builder, [2026, 2025]), 15);
  assert.equal((await documentOf("2025ADAA01")).totals.rounds, 7);

  const ada = await documentOf("2025ADAA01", 2025);
  assert.equal(ada.year, 2025);
  assert.deepEqual(ada.competitions.map(({ id }) => id), ["Old2025"]);
  assert.equal(ada.totals.rounds, 1);
  assert.equal(ada.best.value, 1200, "not the 800 of 2026");
  assert.deepEqual(ada.nationals, {
    podiums: [{ competition: 0, event: "333", place: 1 }],
    earlier: 0,
  });
  const leo = await documentOf("2012LEOL01", 2025);
  assert.deepEqual(leo.organized.competitions.map(({ id }) => id), ["Old2025"]);
  await computeWrapped(builder, [2026]);
});

test("the table says which code built it", { skip: !socket }, async () => {
  const [[table]] = await pool.query(
    `SELECT table_comment AS builtBy FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_name = 'wrapped'`
  );
  assert.equal(table.builtBy, wrappedCodeVersion());
});

test("anybody can read a year from any site", { skip: !socket }, () =>
  withServer({}, async (get) => {
    const response = await get("/2025adaa01/2026", { Origin: "https://example.com" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.equal(response.headers.get("access-control-allow-credentials"), null);
    assert.match(response.headers.get("cache-control"), /^private/);
    const body = await response.json();
    assert.equal(body.exported_at, "2026-12-01T00:00:00Z");
    assert.deepEqual(body.wrapped, await documentOf("2025ADAA01"));
  }),
);

test("a year without competitions is a 404 naming the last one", { skip: !socket }, () =>
  withServer({}, async (get) => {
    const past = await get("/2024KIMK01/2026");
    assert.equal(past.status, 404);
    assert.deepEqual((await past.json()).person, {
      id: "2024KIMK01",
      name: "Kim",
      last_competition: { name: "Old2025", city: "Krakow, Hall", start: "2025-05-10" },
    });
    const unknown = await get("/2020NONE01/2026");
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).person, null);
    assert.equal((await get("/not-an-id/2026")).status, 400);
    assert.equal((await get("/2025ADAA01/26")).status, 400);
    assert.equal((await get("/2025ADAA01/2023")).status, 400, "a year that is not on offer");
  }),
);

test("one address gets so many requests a minute", { skip: !socket }, async () => {
  let now = 0;
  await withServer({ requestsPerWindow: 2, now: () => now }, async (get) => {
    const from = (address) => get("/2025ADAA01/2026", { "X-Forwarded-For": address });
    assert.equal((await from("192.0.2.1")).status, 200);
    assert.equal((await from("192.0.2.1")).status, 200);
    const refused = await from("192.0.2.1");
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get("retry-after"), "60");
    assert.equal((await from("192.0.2.2")).status, 200, "another address is not affected");
    now = 60_000;
    assert.equal((await from("192.0.2.1")).status, 200);
  });
});

test("an IPv6 visitor is limited by network, an IPv4 one by address", () => {
  assert.equal(networkOf("192.0.2.1"), "192.0.2.1");
  assert.equal(networkOf("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2");
  assert.equal(networkOf("2001:db8:1:2::9"), "2001:db8:1:2");
  assert.equal(networkOf("2001:db8::9"), "2001:db8:0:0");
  assert.equal(networkOf("::ffff:192.0.2.1"), "::ffff:192.0.2.1");
});
