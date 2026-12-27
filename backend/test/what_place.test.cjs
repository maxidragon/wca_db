const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { getWhatPlace } = require("../dist/what_place");

const socket = process.env.TEST_DB_SOCKET;
let admin, pool;
const database = `wca_what_place_test_${process.pid}`;

const ANN = "2020ANNA01";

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
    multipleStatements: true,
  });
  for (const sql of [
    "CREATE TABLE continents (id VARCHAR(30) PRIMARY KEY,name VARCHAR(40))",
    "CREATE TABLE countries (id VARCHAR(30) PRIMARY KEY,name VARCHAR(40),continent_id VARCHAR(30))",
    "CREATE TABLE persons (wca_id VARCHAR(10),sub_id INT,name VARCHAR(40),country_id VARCHAR(30),PRIMARY KEY(wca_id,sub_id),KEY(country_id))",
    "CREATE TABLE ranks_single (person_id VARCHAR(10),event_id VARCHAR(10),best INT,world_rank INT,continent_rank INT,country_rank INT,KEY(person_id))",
    "CREATE TABLE ranks_average LIKE ranks_single",
    "INSERT INTO continents VALUES ('_Asia','Asia'),('_Europe','Europe')",
    "INSERT INTO countries VALUES ('China','China','_Asia'),('Germany','Germany','_Europe'),('Poland','Poland','_Europe')",
    `INSERT INTO persons VALUES
       ('${ANN}',1,'Ann','Poland'),('${ANN}',2,'Ann','China'),
       ('2020CAOC01',1,'Cao','China'),
       ('2020BENB01',1,'Ben','Germany'),
       ('2020DANI01',1,'Dan','Poland'),
       ('2020EVAE01',1,'Eva','Poland'),
       ('2020MOVE01',1,'Moe','Poland'),
       ('2020NEWN01',1,'Neo','Poland')`,
    // Moe moved to Poland and has no result for it: official regional ranks of 0. Ben and
    // Dan tie, so nobody is 4th. The last two of the world tie as well.
    `INSERT INTO ranks_single VALUES
       ('2020CAOC01','333',500,1,1,1),
       ('2020BENB01','333',600,2,1,1),
       ('2020DANI01','333',600,2,1,1),
       ('2020MOVE01','333',700,4,0,0),
       ('${ANN}','333',800,5,3,2),
       ('2020EVAE01','333',900,6,4,3),
       ('2020GONE01','333',900,6,4,2)`,
    `INSERT INTO ranks_average VALUES ('2020CAOC01','333',650,1,1,1)`,
    // Sixty more Germans in another event, enough for the nearby look to settle it.
    `INSERT INTO persons SELECT CONCAT('2021GERM',LPAD(seq,2,'0')),1,'Ger','Germany' FROM seq_1_to_60`,
    `INSERT INTO ranks_single SELECT CONCAT('2021GERM',LPAD(seq,2,'0')),'222',seq*10,seq,seq,seq FROM seq_1_to_60`,
  ])
    await pool.query(sql);
  await pool.query(readFileSync(path.join(__dirname, "..", "rank_indexes.sql"), "utf8"));
});

after(async () => {
  if (!socket) return;
  await pool.end();
  await admin.query(`DROP DATABASE IF EXISTS \`${database}\``);
  await admin.end();
});

const places = async (result, wcaId = ANN, event = "333", type = "single") =>
  (await getWhatPlace(pool, event, type, result, wcaId)).places;

test("a result takes the place after everybody strictly better", { skip: !socket }, async () => {
  assert.deepEqual(await places(450), { world: 1, continent: 1, country: 1 });
  assert.deepEqual(await places(550), { world: 2, continent: 1, country: 1 });
  assert.deepEqual(await places(650), { world: 4, continent: 3, country: 2 });
});

test("an equal result shares the place", { skip: !socket }, async () => {
  assert.equal((await places(500)).world, 1);
  assert.deepEqual(await places(600), { world: 2, continent: 1, country: 1 });
});

test("a personal best takes exactly its official ranks", { skip: !socket }, async () => {
  const answer = await getWhatPlace(pool, "333", "single", 800, ANN);
  assert.deepEqual(answer.places, { world: 5, continent: 3, country: 2 });
  assert.deepEqual(answer.current, { result: 800, places: answer.places });
  assert.deepEqual(answer.person, {
    wca_id: ANN,
    name: "Ann",
    country_name: "Poland",
    continent_name: "Europe",
  });
});

test("a result worse than everybody's comes after them, ties included", { skip: !socket }, async () => {
  // Regionally: Ben, Dan, Ann and Eva in Europe; Dan, Ann and Eva in Poland.
  assert.deepEqual(await places(5000), { world: 8, continent: 5, country: 4 });
});

test("a region with enough competitors nearby gives the same places", { skip: !socket }, async () => {
  for (const [result, place] of [[1, 1], [10, 1], [11, 2], [205, 21], [555, 56], [600, 60], [601, 61]]) {
    assert.deepEqual(
      await places(result, "2020BENB01", "222"),
      { world: place, continent: place, country: place },
      `result ${result}`,
    );
  }
});

test("missing regional ranks and results are null", { skip: !socket }, async () => {
  const moved = await getWhatPlace(pool, "333", "single", 700, "2020MOVE01");
  assert.deepEqual(moved.current.places, { world: 4, continent: null, country: null });
  const unranked = await getWhatPlace(pool, "333", "single", 700, "2020NEWN01");
  assert.equal(unranked.current, null);
});

test("without a competitor only the world place is known", { skip: !socket }, async () => {
  const answer = await getWhatPlace(pool, "333", "average", 650, null);
  assert.deepEqual(answer.places, { world: 1, continent: null, country: null });
  assert.equal(answer.person, null);
  assert.equal(answer.current, null);
});

test("an unknown competitor or an event without ranks is named", { skip: !socket }, async () => {
  assert.deepEqual(await getWhatPlace(pool, "333", "single", 700, "2099NONE01"), { missing: "person" });
  assert.deepEqual(await getWhatPlace(pool, "nope", "single", 700, ANN), { missing: "event" });
});

test("the nearby pass can settle just one region", { skip: !socket }, async () => {
  const fallback = [];
  let nearby = 0;
  const db = { query(sql, params) {
    if (sql.includes("AS ranked")) fallback.push(params.at(-1));
    if (sql.includes("LIMIT 5000")) nearby++;
    return pool.query(sql, params);
  } };
  const lookup = () => getWhatPlace(db, "222", "single", 205, ANN);
  assert.deepEqual((await lookup()).places, { world: 21, continent: 21, country: 1 });
  assert.deepEqual(fallback, ["Poland"]);
  await pool.query("UPDATE persons SET country_id='Poland' WHERE wca_id LIKE '2021GERM%'");
  await pool.query("UPDATE ranks_single SET continent_rank=0 WHERE event_id='222'");
  assert.deepEqual((await lookup()).places, { world: 21, continent: 1, country: 21 });
  assert.deepEqual(fallback, ["Poland", "_Europe"]);
  assert.equal(nearby, 2);
});
