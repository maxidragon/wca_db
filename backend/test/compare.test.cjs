const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const {
  CompareInputError, getComparison, getComparisonRounds, parseCompareQuery, parseCompareRoundsQuery,
} = require("../dist/compare");

const socket = process.env.TEST_DB_SOCKET;
const database = `wca_compare_test_${process.pid}`;
const ALICE = "2025AAAA01";
const BOB = "2025BBBB01";
const CARA = "2025CCCC01";
let admin, pool;

const buildStatisticsTables = async () => {
  for (const name of ["statistics_entries.sql", "statistics_places.sql"]) {
    const file = readFileSync(path.join(__dirname, "..", name), "utf8");
    for (const statement of file
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean))
      await pool.query(statement);
  }
};

before(async () => {
  if (!socket) return;
  // Require an explicit disposable test socket; never read production DB settings.
  admin = await mysql.createConnection({ socketPath: socket, user: "root" });
  await admin.query(`CREATE DATABASE \`${database}\``);
  // One connection, so that statistics_entries.sql's session settings stay on it.
  pool = mysql.createPool({ socketPath: socket, user: "root", database, connectionLimit: 1 });
  for (const sql of [
    "CREATE TABLE continents (id VARCHAR(50) PRIMARY KEY,name VARCHAR(50))",
    "CREATE TABLE countries (id VARCHAR(50) PRIMARY KEY,name VARCHAR(50),continent_id VARCHAR(50),iso2 VARCHAR(2))",
    "CREATE TABLE events (id VARCHAR(6) PRIMARY KEY,name VARCHAR(50),`rank` INT)",
    "CREATE TABLE persons (wca_id VARCHAR(10),sub_id INT,name VARCHAR(80),country_id VARCHAR(50),PRIMARY KEY(wca_id,sub_id))",
    "CREATE TABLE competitions (id VARCHAR(32) PRIMARY KEY,name VARCHAR(50),country_id VARCHAR(50),city_name VARCHAR(50),start_date DATE,cancelled_at DATETIME)",
    "CREATE TABLE championships (id INT AUTO_INCREMENT PRIMARY KEY,competition_id VARCHAR(32),championship_type VARCHAR(50))",
    "CREATE TABLE eligible_country_iso2s_for_championship (championship_type VARCHAR(50),eligible_country_iso2 VARCHAR(2))",
    "CREATE TABLE users (id INT PRIMARY KEY,wca_id VARCHAR(10))",
    "CREATE TABLE competition_delegates (competition_id VARCHAR(32),delegate_id INT)",
    "CREATE TABLE competition_organizers (competition_id VARCHAR(32),organizer_id INT)",
    "CREATE TABLE rounds (id INT PRIMARY KEY,number INT,linked_round_id INT)",
    "CREATE TABLE results (id INT PRIMARY KEY,person_id VARCHAR(10),country_id VARCHAR(50),competition_id VARCHAR(32),event_id VARCHAR(6),round_id INT,round_type_id VARCHAR(1),format_id VARCHAR(1),pos INT,global_pos INT,best INT,average INT,regional_single_record VARCHAR(3),regional_average_record VARCHAR(3))",
    "CREATE TABLE result_attempts (result_id INT,attempt_number INT,value INT,PRIMARY KEY(result_id,attempt_number))",
    "CREATE TABLE ranks_single (person_id VARCHAR(10),event_id VARCHAR(6),best INT,world_rank INT,continent_rank INT,country_rank INT,PRIMARY KEY(person_id,event_id))",
    "CREATE TABLE ranks_average LIKE ranks_single",
    "INSERT INTO continents VALUES ('_Asia','Asia'),('_Europe','Europe')",
    "INSERT INTO countries VALUES ('China','China','_Asia','CN'),('Poland','Poland','_Europe','PL'),('Germany','Germany','_Europe','DE'),('XE','Multiple Countries (Europe)','_Europe','XE')",
    "INSERT INTO events VALUES ('333','3x3x3 Cube',10),('222','2x2x2 Cube',20),('444','4x4x4 Cube',30)",
    // Alice competed for China before, under a second sub id the page must not show.
    `INSERT INTO persons VALUES ('${ALICE}',1,'Alice','Poland'),('${ALICE}',2,'Old Alice','China'),('${BOB}',1,'Bob','Poland'),('${CARA}',1,'Cara','Germany'),('2025DDDD01',1,'Dan','China')`,
    `INSERT INTO competitions VALUES
       ('Local2024','Local Open 2024','Poland','Warsaw','2024-05-01',NULL),
       ('Nationals2025','Polish Nationals 2025','Poland','Krakow','2025-06-01',NULL),
       ('Euro2025','European Championship 2025','Germany','Berlin','2025-08-01',NULL),
       ('Worlds2026','World Championship 2026','China','Beijing','2026-07-01',NULL),
       ('Linked2026','Linked Open 2026','XE','Multiple Cities','2026-09-01',NULL)`,
    `INSERT INTO championships (competition_id,championship_type) VALUES
       ('Nationals2025','PL'),('Euro2025','_Europe'),('Worlds2026','world'),('Worlds2026','greater_china')`,
    "INSERT INTO eligible_country_iso2s_for_championship VALUES ('greater_china','CN')",
    `INSERT INTO users VALUES (1,'${BOB}'),(2,'${CARA}')`,
    "INSERT INTO competition_delegates VALUES ('Local2024',1),('Euro2025',1),('Euro2025',2)",
    "INSERT INTO competition_organizers VALUES ('Worlds2026',1),('Worlds2026',2),('Local2024',2)",
    // Rounds 60 and 61 are a linked final.
    `INSERT INTO rounds VALUES (10,1,NULL),(11,2,NULL),(20,1,NULL),(30,1,NULL),(31,1,NULL),
       (40,1,NULL),(50,1,NULL),(60,1,600),(61,2,600)`,
    `INSERT INTO ranks_single VALUES ('${ALICE}','333',800,30,9,2),('${BOB}','333',700,20,5,1),('${BOB}','222',200,40,8,3)`,
    `INSERT INTO ranks_average VALUES ('${ALICE}','333',900,35,8,2)`,
  ])
    await pool.query(sql);

  let id = 0;
  const add = async (person, country, competition, event, round, type, pos, best, average, options = {}) => {
    id++;
    await pool.query("INSERT INTO results VALUES (?,?,?,?,?,?,?,'a',?,?,?,?,?,?)", [
      id, person, country, competition, event, round, type, pos,
      // Only linked rounds use it, so elsewhere it is wrong on purpose.
      options.global ?? 99,
      best, average, options.single_record ?? null, options.average_record ?? null,
    ]);
    // Two solves, a DNF, a DNS and an unused slot: three of them are attempts.
    if (best > 0)
      for (const [index, value] of [best, best + 10, -1, -2, 0].entries())
        await pool.query("INSERT INTO result_attempts VALUES (?,?,?)", [id, index + 1, value]);
  };

  // 2024: Alice wins the first round, Bob the final.
  await add(ALICE, "Poland", "Local2024", "333", 10, "1", 1, 1000, 1100);
  await add(BOB, "Poland", "Local2024", "333", 10, "1", 2, 1050, 1200);
  await add(ALICE, "Poland", "Local2024", "333", 11, "f", 2, 950, 1050);
  await add(BOB, "Poland", "Local2024", "333", 11, "f", 1, 900, 1000);
  // Nationals: a guest wins, so Alice in second is the champion and Bob in fourth is second.
  await add(CARA, "Germany", "Nationals2025", "333", 20, "f", 1, 750, 850);
  await add(ALICE, "Poland", "Nationals2025", "333", 20, "f", 2, 850, 950, { single_record: "NR", average_record: "ER" });
  await add("2025DDDD01", "China", "Nationals2025", "333", 20, "f", 3, 870, 970);
  await add(BOB, "Poland", "Nationals2025", "333", 20, "f", 4, 880, 980);
  // Euros: Bob wins 2x2, and nobody solves the 4x4 final, which makes no champion.
  await add(BOB, "Poland", "Euro2025", "222", 30, "f", 1, 200, 300);
  await add(ALICE, "Poland", "Euro2025", "444", 31, "f", 1, -1, -1);
  await add(BOB, "Poland", "Euro2025", "444", 31, "f", 1, -1, -1);
  // Worlds: Bob is the champion; Dan is second there and wins Greater China.
  await add(BOB, "Poland", "Worlds2026", "333", 40, "f", 1, 700, 850, { single_record: "WR" });
  await add("2025DDDD01", "China", "Worlds2026", "333", 40, "f", 2, 720, 900);
  // Alice was entered in 2x2 and never started, so she did not lose that round.
  await add(BOB, "Poland", "Worlds2026", "222", 50, "f", 1, 250, 350);
  await add(ALICE, "Poland", "Worlds2026", "222", 50, "f", 2, -2, -2);
  // A linked final: Bob wins its second round, but Alice is first over both.
  await add(ALICE, "Poland", "Linked2026", "333", 60, "1", 1, 800, 900, { global: 1 });
  await add(BOB, "Poland", "Linked2026", "333", 60, "1", 2, 950, 1100, { global: 2 });
  await add(ALICE, "Poland", "Linked2026", "333", 61, "f", 2, 990, 1150, { global: 1 });
  await add(BOB, "Poland", "Linked2026", "333", 61, "f", 1, 900, 1000, { global: 2 });
  await buildStatisticsTables();
}, { timeout: 60_000 });

after(async () => {
  if (pool) await pool.end();
  if (admin) {
    await admin.query(`DROP DATABASE \`${database}\``);
    await admin.end();
  }
});

const integration = (name, fn) => test(name, { skip: !socket }, fn);
const compare = (query = {}) =>
  getComparison(pool, parseCompareQuery({ ids: `${ALICE},${BOB}`, ...query }));
const roundsAt = (competition_id, query = {}) =>
  getComparisonRounds(pool, parseCompareRoundsQuery({ ids: `${ALICE},${BOB}`, competition_id, ...query }));
const pick = (object, keys) => Object.fromEntries(keys.map((key) => [key, object[key]]));

test("the query is normalised and its filters are optional", () => {
  assert.deepEqual(parseCompareQuery({ ids: ` 2025aaaa01, ${BOB},${ALICE},` }), {
    ids: [ALICE, BOB],
    from: null,
    to: null,
    event: null,
  });
});

test("malformed input is rejected before any query runs", () => {
  const seven = Array.from({ length: 7 }, (_, i) => `2025AAAA0${i}`).join(",");
  for (const query of [
    {},
    { ids: ALICE },
    { ids: `${ALICE},${ALICE}` },
    { ids: seven },
    { ids: `${ALICE},nobody` },
    { ids: [ALICE, BOB] },
    { ids: `${ALICE},${BOB}`, from: "2025-02-30" },
    { ids: `${ALICE},${BOB}`, to: "yesterday" },
    { ids: `${ALICE},${BOB}`, from: "2026-01-01", to: "2025-01-01" },
    { ids: `${ALICE},${BOB}`, event: "333'" },
  ])
    assert.throws(() => parseCompareQuery(query), CompareInputError, JSON.stringify(query));
});

test("rounds require a competition and valid comparison filters", () => {
  const ids = `${ALICE},${BOB}`;
  for (const competition_id of [undefined, "", ["Local2024"], "a".repeat(33), "x/y"]) {
    assert.throws(() => parseCompareRoundsQuery({ ids, competition_id }), CompareInputError);
  }
  assert.throws(
    () => parseCompareRoundsQuery({ ids, competition_id: "Local2024", event: "!" }),
    CompareInputError,
  );
});

integration("shared podiums count successful finals once and keep the requested order", async () => {
  const { podiums } = await compare({ ids: `${BOB},${ALICE}` });
  assert.deepEqual(podiums.map(({ competition_id, event_id, places }) => [competition_id, event_id, places]), [
    ["Linked2026", "333", [2, 1]],
    ["Local2024", "333", [1, 2]],
  ]);
  assert.deepEqual((await compare({ event: "222" })).podiums, []);
  assert.deepEqual((await compare({ from: "2025-01-01", to: "2025-12-31" })).podiums, []);
  const three = await compare({ ids: `${ALICE},${CARA},2025DDDD01` });
  assert.deepEqual(three.podiums.map((row) => row.places), [[2, 1, 3]]);
  assert.deepEqual((await compare({ ids: `${ALICE},${CARA},${BOB}` })).podiums, []);
});

integration("shared roles require everyone in the same role, even without results", async () => {
  const ids = `${BOB},${CARA}`;
  const result = await compare({ ids, event: "444" });
  assert.deepEqual(result.competitions, []);
  assert.deepEqual(result.delegated.map(({ id, number }) => [id, number]), [["Euro2025", 1]]);
  assert.deepEqual(result.organized.map(({ id }) => id), ["Worlds2026"]);
  const filtered = await compare({ ids, to: "2025-08-01" });
  assert.equal(filtered.delegated.length, 1);
  assert.deepEqual(filtered.organized, []);
  const three = await compare({ ids: `${ids},${ALICE}` });
  assert.deepEqual(three.delegated, []);
  assert.deepEqual(three.organized, []);
});

integration("history lists only competitions shared by everyone, newest first, without round data", async () => {
  const { competitions } = await compare();
  assert.deepEqual(competitions.map((row) => row.id), [
    "Linked2026", "Worlds2026", "Euro2025", "Nationals2025", "Local2024",
  ]);
  assert.deepEqual(competitions[4], {
    id: "Local2024", name: "Local Open 2024", start_date: "2024-05-01",
  });
  const three = await compare({ ids: `${CARA},${ALICE},${BOB}` });
  assert.deepEqual(three.competitions.map((row) => row.id), ["Nationals2025"]);
  const filtered = await compare({ from: "2025-08-01", to: "2025-08-01", event: "222" });
  assert.deepEqual(filtered.competitions, []);
  const shared = await compare({ from: "2025-08-01", to: "2025-08-01", event: "444" });
  assert.deepEqual(shared.competitions.map((row) => row.id), ["Euro2025"]);
});

integration("expanded results cover just that competition, in event and round order", async () => {
  const { rounds } = await roundsAt("Local2024");
  assert.deepEqual(rounds.map((row) => row.round_type_id), ["1", "f"]);
  assert.deepEqual(rounds[0].results.find((r) => r.wca_id === ALICE), {
    wca_id: ALICE, place: 1, best: 1000, average: 1100,
  });
  const worlds = await roundsAt("Worlds2026");
  assert.deepEqual(worlds.rounds.map((r) => r.event_id), ["333", "222"]);
  assert.deepEqual(worlds.rounds[0].results.map((r) => r.wca_id), [BOB]);
  assert.deepEqual(worlds.rounds[1].results.find((r) => r.wca_id === ALICE), {
    wca_id: ALICE, place: null, best: -2, average: -2,
  });
  const euro = await roundsAt("Euro2025", { event: "444" });
  assert.deepEqual(euro.rounds.map((r) => r.event_id), ["444"]);
  assert.ok(euro.rounds[0].results.every((r) => r.place === 1 && r.best === -1));
  assert.deepEqual(await roundsAt("Euro2025", { to: "2025-07-31" }), { rounds: [] });
  assert.deepEqual(await roundsAt("Unknown2025"), null);
  assert.deepEqual(await roundsAt("Local2024", { ids: `${BOB},2025ZZZZ99` }), { missing: ["2025ZZZZ99"] });
});

integration("linked rounds show each result with the overall place", async () => {
  const { rounds } = await roundsAt("Linked2026");
  assert.deepEqual(rounds.map((row) => {
    const result = row.results.find((r) => r.wca_id === ALICE);
    return [row.linked, result.place, result.best];
  }), [[true, 1, 800], [true, 1, 990]]);
});

integration("unknown WCA IDs are named", async () => {
  assert.deepEqual(await compare({ ids: `${ALICE},2025ZZZZ99` }), { missing: ["2025ZZZZ99"] });
});

integration("competitors come in the order asked for, under their current name", async () => {
  const { persons } = await compare({ ids: `${BOB},${ALICE}` });
  assert.deepEqual(
    persons.map(({ wca_id, name, country_name }) => ({ wca_id, name, country_name })),
    [
      { wca_id: BOB, name: "Bob", country_name: "Poland" },
      { wca_id: ALICE, name: "Alice", country_name: "Poland" },
    ],
  );
});

integration("totals count whole careers without a timeframe", async () => {
  const { persons: [alice, bob] } = await compare();
  assert.deepEqual(alice.totals, {
    competitions: 5,
    // Poland, Germany and China; the multi-country region is none.
    countries: 3,
    events: 3,
    solves: 10,
    attempts: 15,
    // The linked final. The unsolved 4x4 final is no medal and no round won.
    gold: 1,
    silver: 2,
    bronze: 0,
    // Two at Local, one at Nationals, one at Euros and the linked rounds as one.
    rounds: 5,
    rounds_won: 2,
    world_records: 0,
    continental_records: 1,
    national_records: 1,
    // Single and average at each of Local, Nationals and Linked.
    personal_records: 6,
    longest_personal_record_streak: 2,
    championship_podiums: 1,
    delegated: 0,
    organized: 0,
  });
  assert.deepEqual(
    pick(bob.totals, ["gold", "silver", "bronze", "rounds_won", "world_records", "championship_podiums", "delegated", "organized"]),
    { gold: 4, silver: 1, bronze: 0, rounds_won: 4, world_records: 1, championship_podiums: 4, delegated: 2, organized: 1 },
  );
});

integration("titles go to the best eligible competitor", async () => {
  const { persons } = await compare({ ids: `${ALICE},${BOB},${CARA},2025DDDD01` });
  const titles = persons.map((person) =>
    person.titles.map(({ competition_id, event_id, scope, championship }) => [
      competition_id, event_id, scope, championship,
    ]),
  );
  assert.deepEqual(titles, [
    [["Nationals2025", "333", "national", "Poland"]],
    [
      ["Worlds2026", "333", "world", "World"],
      ["Worlds2026", "222", "world", "World"],
      ["Euro2025", "222", "continental", "Europe"],
    ],
    // A guest who won the final holds no title.
    [],
    [["Worlds2026", "333", "other", "Greater China"]],
  ]);
});

integration("all-time bests come from the rankings, with their ranks", async () => {
  const { persons: [alice] } = await compare();
  assert.deepEqual(alice.bests, [
    {
      event_id: "333",
      single: { result: 800, world_rank: 30, continent_rank: 9, country_rank: 2 },
      average: { result: 900, world_rank: 35, continent_rank: 8, country_rank: 2 },
    },
  ]);
});

integration("a timeframe limits everything to competitions that started in it", async () => {
  const { persons: [alice, bob], head_to_head } = await compare({
    from: "2025-06-01",
    to: "2025-08-01",
  });
  assert.deepEqual(
    pick(alice.totals, ["competitions", "gold", "silver", "rounds_won", "solves", "national_records", "personal_records"]),
    { competitions: 2, gold: 0, silver: 1, rounds_won: 0, solves: 2, national_records: 1, personal_records: 2 },
  );
  assert.equal(bob.totals.delegated, 1);
  assert.equal(bob.totals.organized, 0);
  // The 4x4 she competed in without a success is no best.
  assert.deepEqual(alice.bests, [
    {
      event_id: "333",
      single: { result: 850, world_rank: null, continent_rank: null, country_rank: null },
      average: { result: 950, world_rank: null, continent_rank: null, country_rank: null },
    },
  ]);
  assert.deepEqual(bob.titles.map((title) => title.competition_id), ["Euro2025"]);
  assert.deepEqual(pick(head_to_head[0], ["competitions", "rounds", "wins1", "wins2"]), {
    competitions: 2, rounds: 2, wins1: 1, wins2: 0,
  });
});

integration("a personal record in a timeframe also beat everything before it", async () => {
  // Bob's 900 and 1000 at Linked2026 are his best that month but not in his career.
  const { persons: [, bob] } = await compare({ from: "2026-09-01" });
  assert.equal(bob.totals.competitions, 1);
  assert.equal(bob.totals.personal_records, 0);
});

integration("an event limits the counts but not the events on offer", async () => {
  const { persons: [, bob], events, head_to_head } = await compare({ event: "222" });
  assert.deepEqual(pick(bob.totals, ["competitions", "events", "gold", "personal_records"]), {
    competitions: 2, events: 1, gold: 2, personal_records: 2,
  });
  assert.deepEqual(bob.bests.map((best) => best.event_id), ["222"]);
  assert.deepEqual(events.map(({ id }) => id), ["333", "222", "444"]);
  // Alice never started the one 2x2 round both were in.
  assert.equal(head_to_head[0].rounds, 0);
});

integration("head to head compares places round by round, linked rounds as one", async () => {
  const { head_to_head } = await compare();
  assert.deepEqual(head_to_head, [
    {
      wca_id1: ALICE,
      wca_id2: BOB,
      competitions: 5,
      rounds: 5,
      wins1: 3,
      wins2: 1,
      events: [
        { event_id: "333", rounds: 4, wins1: 3, wins2: 1 },
        // Nobody solved it, so they share the place.
        { event_id: "444", rounds: 1, wins1: 0, wins2: 0 },
      ],
    },
  ]);
});

integration("every pair of three competitors meets once", async () => {
  const { head_to_head } = await compare({ ids: `${ALICE},${BOB},${CARA}` });
  assert.deepEqual(
    head_to_head.map(({ wca_id1, wca_id2, rounds, wins1, wins2 }) => [wca_id1, wca_id2, rounds, wins1, wins2]),
    [
      [ALICE, BOB, 5, 3, 1],
      [ALICE, CARA, 1, 0, 1],
      [BOB, CARA, 1, 0, 1],
    ],
  );
});

integration("a competitor without results compares as zeros", async () => {
  await pool.query("INSERT INTO persons VALUES ('2025NEWW01',1,'New','Poland')");
  const { persons: [newcomer] } = await compare({ ids: `2025NEWW01,${BOB}` });
  assert.ok(Object.values(newcomer.totals).every((value) => value === 0));
  assert.deepEqual(newcomer.bests, []);
});
