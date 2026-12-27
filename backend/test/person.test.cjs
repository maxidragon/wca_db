const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { getPersonProfile, getPersonResults } = require("../dist/person");

// The derived tables are built from the statements that ship, so the profile is read from
// the same tables an import produces rather than from a restatement of them.
const buildStatisticsTables = async (target) => {
  for (const name of ["statistics_entries.sql", "statistics_places.sql", "statistics_competitions.sql"]) {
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

const socket = process.env.TEST_DB_SOCKET;
let admin, pool;
const database = `wca_person_test_${process.pid}`;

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
    "CREATE TABLE persons (wca_id VARCHAR(10),sub_id INT,name VARCHAR(40),country_id VARCHAR(30),PRIMARY KEY(wca_id,sub_id))",
    "CREATE TABLE competitions (id VARCHAR(40) PRIMARY KEY,name VARCHAR(50),country_id VARCHAR(30),city_name VARCHAR(50),venue VARCHAR(240),start_date DATE,end_date DATE,cancelled_at DATETIME)",
    "CREATE TABLE users (id INT PRIMARY KEY,wca_id VARCHAR(10))",
    "CREATE TABLE competition_delegates (competition_id VARCHAR(40),delegate_id INT)",
    "CREATE TABLE competition_organizers (competition_id VARCHAR(40),organizer_id INT)",
    "CREATE TABLE results (id INT PRIMARY KEY,person_id VARCHAR(10),country_id VARCHAR(30),competition_id VARCHAR(40),event_id VARCHAR(10),round_type_id VARCHAR(2),pos INT,best INT,average INT,regional_single_record VARCHAR(5),regional_average_record VARCHAR(5),round_id INT,format_id CHAR(1),global_pos INT)",
    "CREATE TABLE rounds (id INT PRIMARY KEY,number INT,linked_round_id INT)",
    // Rounds 2 and 3, and 4 and 5, are linked finals.
    "INSERT INTO rounds VALUES (1,1,NULL),(2,1,2),(3,2,2),(4,1,4),(5,2,4)",
    "CREATE TABLE result_attempts (result_id INT,attempt_number INT,value INT,PRIMARY KEY(result_id,attempt_number))",
    "CREATE TABLE ranks_single (person_id VARCHAR(10),event_id VARCHAR(10),best INT,world_rank INT,continent_rank INT,country_rank INT,PRIMARY KEY(person_id,event_id))",
    "CREATE TABLE ranks_average LIKE ranks_single",
    "INSERT INTO continents VALUES ('_Asia','Asia'),('_Europe','Europe')",
    "INSERT INTO countries VALUES ('China','China','_Asia'),('Poland','Poland','_Europe'),('XE','Multiple Countries (Europe)','_Europe')",
    "INSERT INTO events VALUES ('222','2x2x2 Cube',10),('333','3x3x3 Cube',20),('333bf','3x3x3 Blindfolded',30)",
    // Alice's second sub id carries the name and country she competed under before: the
    // profile must report the current ones.
    "INSERT INTO persons VALUES ('2025AAAA01',1,'Alice','Poland'),('2025AAAA01',2,'Old Alice','China'),('2025BBBB01',1,'Bob','Poland'),('2025CCCC01',1,'Cara','Poland'),('2025DDDD01',1,'Dan','China'),('2025EEEE01',1,'Eve','Poland'),('2025FFFF01',1,'Fred','Poland'),('2025GGGG01',1,'Gina','Poland')",
    `INSERT INTO competitions VALUES
       ('Warsaw2025','Warsaw Open 2025','Poland','Warsaw','[Cube Hall](https://example.test/hall)','2025-01-10','2025-01-10',NULL),
       ('Warsaw2026','Warsaw Open 2026','Poland','Warsaw','[Cube Hall](https://example.test/hall)','2026-02-10','2026-02-10',NULL),
       ('Krakow2026','Krakow Open 2026','Poland','Krakow','Sports Hall','2026-03-10','2026-03-10',NULL),
       ('Beijing2026','Beijing Open 2026','China','Beijing','Beijing Gym','2026-04-10','2026-04-10',NULL),
       ('Gdansk2025','Gdansk Open 2025','Poland','Gdansk','Port Hall','2025-05-10','2025-05-10',NULL),
       ('Gdansk2026','Gdansk Open 2026','Poland','Gdansk','Port Hall','2026-05-10','2026-05-10',NULL),
       ('Poznan2026','Poznan Open 2026','Poland','Poznan','Fair Hall','2026-06-10','2026-06-10',NULL),
       ('Lodz2026','Lodz Open 2026','Poland','Lodz','City Hall','2026-07-10','2026-07-10',NULL),
       ('Linked2026','Linked Open 2026','Poland','Radom','Arena','2026-07-20','2026-07-20',NULL),
       ('EuroFmc2026','European FMC 2026','XE','Multiple Cities','Many Venues','2026-08-10','2026-08-10',NULL)`,
    // Upcoming and cancelled competitions Cara is assigned to: neither has been delegated.
    `INSERT INTO competitions VALUES
       ('Lublin2099','Lublin Open 2099','Poland','Lublin','Arena','2099-01-10','2099-01-10',NULL),
       ('Opole2025','Opole Open 2025','Poland','Opole','Arena','2025-03-10','2025-03-10','2025-02-01 00:00:00')`,
    // Cara delegates three held competitions but competed only at Warsaw2025; Bob has an
    // account and no assignments; an account without a WCA ID co-delegates Krakow2026.
    "INSERT INTO users VALUES (1,'2025CCCC01'),(2,'2025BBBB01'),(3,NULL)",
    `INSERT INTO competition_delegates VALUES
       ('Warsaw2025',1),('Beijing2026',1),('Krakow2026',1),('Krakow2026',3),
       ('Lublin2099',1),('Opole2025',1)`,
    // Bob organizes two competitions on the same day, plus an upcoming one, and Cara one.
    `INSERT INTO competitions VALUES
       ('Torun2025','Torun Open 2025','Poland','Torun','Arena','2025-09-10','2025-09-10',NULL),
       ('Bydgoszcz2025','Bydgoszcz Open 2025','Poland','Bydgoszcz','Arena','2025-09-10','2025-09-10',NULL)`,
    `INSERT INTO competition_organizers VALUES
       ('Torun2025',2),('Bydgoszcz2025',2),('Lublin2099',2),('Warsaw2025',1)`,
    "INSERT INTO ranks_single VALUES ('2025AAAA01','333',500,10,5,1),('2025AAAA01','333bf',3000,20,9,2)",
    "INSERT INTO ranks_average VALUES ('2025AAAA01','333',700,12,6,2)",
  ])
    await pool.query(sql);

  let id = 0;
  const add = async (person, competition, event, options = {}) => {
    const {
      round = "f",
      pos = 1,
      values = [500, 600, 700, 800, -1],
      average = 700,
      single_record = "",
      average_record = "",
      country = "Poland",
      round_id = 1,
      // Only linked rounds have a place of their own over all of them, so elsewhere it is wrong.
      global_pos = 99,
    } = options;
    const resultId = ++id;
    const successes = values.filter((value) => value > 0);
    await pool.query("INSERT INTO results VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'a',?)", [
      resultId,
      person,
      country,
      competition,
      event,
      round,
      pos,
      successes.length ? Math.min(...successes) : -1,
      average,
      single_record,
      average_record,
      round_id,
      global_pos,
    ]);
    for (let i = 0; i < values.length; i++)
      await pool.query("INSERT INTO result_attempts VALUES (?,?,?)", [
        resultId,
        i + 1,
        values[i],
      ]);
  };

  // Alice: four competitions, two of them in the same venue, one abroad.
  await add("2025AAAA01", "Warsaw2025", "333", {
    pos: 1,
    single_record: "WR",
    average_record: "NR",
  });
  await add("2025AAAA01", "Warsaw2025", "333bf", { pos: 4 });
  // A first round she also won: only finals carry medals.
  await add("2025AAAA01", "Warsaw2026", "333", { round: "1", pos: 1 });
  await add("2025AAAA01", "Warsaw2026", "333", { pos: 2, single_record: "ER" });
  await add("2025AAAA01", "Krakow2026", "333", { pos: 3 });
  // A final nobody solved: a win on paper only, so it is not a medal.
  await add("2025AAAA01", "Beijing2026", "333", {
    pos: 1,
    values: [-1, -1, -1, -1, -1],
    average: -1,
    country: "China",
  });

  // Bob shares three competitions with Alice, Cara and Dan one each.
  for (const competition of ["Warsaw2025", "Warsaw2026", "Krakow2026"])
    await add("2025BBBB01", competition, "333", { pos: 5 });
  // Rounds and events Alice did not enter still count toward competition totals.
  await add("2025BBBB01", "Warsaw2026", "333", { round: "2", pos: 5 });
  await add("2025BBBB01", "Warsaw2026", "222", { round: "1", pos: 5 });
  await add("2025BBBB01", "Warsaw2026", "222", { pos: 5 });
  await add("2025CCCC01", "Warsaw2025", "333", { pos: 6 });
  await add("2025DDDD01", "Beijing2026", "222", { pos: 7, country: "China" });
  // Dan also sits a competition held across Europe at once, under a region, not a country.
  await add("2025DDDD01", "EuroFmc2026", "333", { pos: 1, country: "China" });

  // Eve competes alone, so her personal records leave Alice's profile untouched. Her first
  // results are records, the final improving on them in the same competition included.
  await add("2025EEEE01", "Gdansk2025", "333", {
    round: "1",
    values: [900, 1000, 1100, 1200, 1300],
    average: 1100,
  });
  await add("2025EEEE01", "Gdansk2025", "333", {
    values: [800, 1000, 1100, 1200, 1300],
    average: 1000,
  });
  // A better single, an average no better than before.
  await add("2025EEEE01", "Gdansk2026", "333", {
    values: [700, 1000, 1100, 1200, 1300],
    average: 1000,
  });
  // Nothing solved: no record, and the streak breaks.
  await add("2025EEEE01", "Poznan2026", "333", {
    values: [-1, -1, -1, -1, -1],
    average: -1,
  });
  await add("2025EEEE01", "Lodz2026", "333", {
    values: [600, 700, 800, 900, 1000],
    average: 800,
  });

  // Fred wins one linked final in its first round and skips the second. In the other he is
  // second overall, though he won its second round.
  await add("2025FFFF01", "Linked2026", "333", { round: "1", pos: 1, round_id: 2, global_pos: 1 });
  await add("2025GGGG01", "Linked2026", "333", { pos: 1, round_id: 3, global_pos: 2 });
  await add("2025FFFF01", "Linked2026", "222", { round: "1", pos: 2, round_id: 4, global_pos: 2 });
  await add("2025FFFF01", "Linked2026", "222", { pos: 1, round_id: 5, global_pos: 2 });

  await buildStatisticsTables(pool);
});

after(async () => {
  if (pool) await pool.end();
  if (admin) {
    await admin.query(`DROP DATABASE \`${database}\``);
    await admin.end();
  }
});

const integration = (name, fn) => test(name, { skip: !socket }, fn);

integration("an unknown WCA ID has no profile", async () => {
  assert.equal(await getPersonProfile(pool, "2025ZZZZ99"), null);
});

integration("the profile reports the competitor's current name and region", async () => {
  const { person } = await getPersonProfile(pool, "2025AAAA01");
  assert.deepEqual(person, {
    wca_id: "2025AAAA01",
    name: "Alice",
    country_id: "Poland",
    country_name: "Poland",
    continent_name: "Europe",
  });
});

integration("personal bests carry every rank, and absent ones are null", async () => {
  const { personal_bests } = await getPersonProfile(pool, "2025AAAA01");
  assert.deepEqual(
    personal_bests.map((best) => best.event_id),
    ["333", "333bf"],
    "events without a rank are left out, and the rest keep the official order",
  );
  assert.deepEqual(personal_bests[0], {
    event_id: "333",
    event_name: "3x3x3 Cube",
    single: { result: 500, world_rank: 10, continent_rank: 5, country_rank: 1 },
    average: { result: 700, world_rank: 12, continent_rank: 6, country_rank: 2 },
  });
  assert.equal(personal_bests[1].average, null);
});

integration(
  "competitions are listed newest first, with their venue name and solves",
  async () => {
    const { competitions } = await getPersonProfile(pool, "2025AAAA01");
    assert.deepEqual(
      competitions.map((competition) => competition.id),
      ["Beijing2026", "Krakow2026", "Warsaw2026", "Warsaw2025"],
    );
    assert.deepEqual(
      competitions.map((competition) => competition.number),
      [4, 3, 2, 1],
      "each is numbered from the first competition",
    );
    const [, , warsaw2026, warsaw2025] = competitions;
    assert.equal(warsaw2025.venue, "Cube Hall", "the markdown link is not the name");
    assert.equal(warsaw2025.city_name, "Warsaw");
    assert.equal(warsaw2025.country_name, "Poland");
    assert.equal(warsaw2025.events, 2);
    assert.equal(warsaw2025.solves, 8);
    assert.equal(warsaw2025.attempts, 10);
    // Two rounds of one event are one event attended, not two.
    assert.equal(warsaw2026.events, 1);
    assert.equal(warsaw2026.solves, 8);
  },
);

integration("totals count attendance, solves, medals and records", async () => {
  const { totals } = await getPersonProfile(pool, "2025AAAA01");
  assert.deepEqual(totals, {
    competitions: 4,
    countries: 2,
    events: 2,
    solves: 20,
    attempts: 30,
    first_competition_date: "2025-01-10",
    last_competition_date: "2026-04-10",
    // The first round she won and the final nobody solved are not medals.
    gold: 1,
    silver: 1,
    bronze: 1,
    world_records: 1,
    continental_records: 1,
    national_records: 1,
    longest_personal_record_streak: 1,
  });
});

integration("a linked final gives one medal, for the place over both rounds", async () => {
  const { totals } = await getPersonProfile(pool, "2025FFFF01");
  assert.deepEqual([totals.gold, totals.silver, totals.bronze], [1, 1, 0]);
});

integration(
  "personal records count per competition, and the streak runs over consecutive ones",
  async () => {
    const { competitions, totals } = await getPersonProfile(pool, "2025EEEE01");
    assert.deepEqual(
      competitions.map(({ id, personal_records }) => ({ id, personal_records })),
      [
        { id: "Lodz2026", personal_records: 2 },
        { id: "Poznan2026", personal_records: 0 },
        { id: "Gdansk2026", personal_records: 1 },
        { id: "Gdansk2025", personal_records: 2 },
      ],
    );
    assert.equal(totals.longest_personal_record_streak, 2);
  },
);

integration("each competition counts everyone who competed there once", async () => {
  const { competitions } = await getPersonProfile(pool, "2025AAAA01");
  assert.deepEqual(
    competitions.map(({ id, competitors }) => ({ id, competitors })),
    [
      { id: "Beijing2026", competitors: 2 },
      { id: "Krakow2026", competitors: 2 },
      // Bob's several rounds and events make him one competitor, not four.
      { id: "Warsaw2026", competitors: 2 },
      { id: "Warsaw2025", competitors: 3 },
    ],
  );
});

integration("events and rounds distinguish personal participation from competition totals", async () => {
  const { competitions } = await getPersonProfile(pool, "2025AAAA01");
  assert.deepEqual(
    competitions.map(({ id, events, total_events, rounds, total_rounds }) => ({
      id, events, total_events, rounds, total_rounds,
    })),
    [
      // An all-DNF round still counts as participation; different events' finals
      // are separate rounds even though they share the same round type.
      { id: "Beijing2026", events: 1, total_events: 2, rounds: 1, total_rounds: 2 },
      { id: "Krakow2026", events: 1, total_events: 1, rounds: 1, total_rounds: 1 },
      { id: "Warsaw2026", events: 1, total_events: 2, rounds: 2, total_rounds: 5 },
      { id: "Warsaw2025", events: 2, total_events: 2, rounds: 2, total_rounds: 2 },
    ],
  );
});

integration(
  "the competitors are those met most often, counted by competition",
  async () => {
    const { competitors } = await getPersonProfile(pool, "2025AAAA01");
    assert.deepEqual(competitors, [
      { wca_id: "2025BBBB01", name: "Bob", competitions: 3 },
      { wca_id: "2025CCCC01", name: "Cara", competitions: 1 },
      { wca_id: "2025DDDD01", name: "Dan", competitions: 1 },
    ]);
  },
);

integration("venues, cities, countries and years are ranked by attendance", async () => {
  const profile = await getPersonProfile(pool, "2025AAAA01");
  assert.deepEqual(profile.venues[0], {
    venue: "Cube Hall",
    city_name: "Warsaw",
    country_name: "Poland",
    competitions: 2,
  });
  assert.deepEqual(profile.cities[0], {
    city_name: "Warsaw",
    country_name: "Poland",
    competitions: 2,
  });
  assert.deepEqual(profile.countries, [
    { country_id: "Poland", country_name: "Poland", competitions: 3 },
    { country_id: "China", country_name: "China", competitions: 1 },
  ]);
  assert.deepEqual(profile.years, [
    { year: 2026, competitions: 3 },
    { year: 2025, competitions: 1 },
  ]);
});

integration("a multi-country region does not count as a country competed in", async () => {
  const { countries, totals } = await getPersonProfile(pool, "2025DDDD01");
  assert.equal(totals.competitions, 2);
  assert.equal(totals.countries, 1);
  assert.deepEqual(countries, [
    { country_id: "China", country_name: "China", competitions: 1 },
  ]);
});

integration(
  "delegated competitions come from assignments, newest first, held ones only",
  async () => {
    const cara = await getPersonProfile(pool, "2025CCCC01");
    assert.deepEqual(cara.delegated, [
      {
        id: "Beijing2026",
        name: "Beijing Open 2026",
        start_date: "2026-04-10",
        city_name: "Beijing",
        country_id: "China",
        country_name: "China",
        number: 3,
      },
      {
        id: "Krakow2026",
        name: "Krakow Open 2026",
        start_date: "2026-03-10",
        city_name: "Krakow",
        country_id: "Poland",
        country_name: "Poland",
        number: 2,
      },
      {
        id: "Warsaw2025",
        name: "Warsaw Open 2025",
        start_date: "2025-01-10",
        city_name: "Warsaw",
        country_id: "Poland",
        country_name: "Poland",
        number: 1,
      },
    ]);
    assert.deepEqual(
      cara.competitions.map((competition) => competition.id),
      ["Warsaw2025"],
      "delegating is not competing",
    );
    assert.deepEqual((await getPersonProfile(pool, "2025BBBB01")).delegated, []);
    assert.deepEqual((await getPersonProfile(pool, "2025AAAA01")).delegated, []);
  },
);

integration(
  "organized competitions are numbered oldest first, by ID within a day",
  async () => {
    const bob = await getPersonProfile(pool, "2025BBBB01");
    assert.deepEqual(
      bob.organized.map(({ id, number }) => ({ id, number })),
      [
        { id: "Torun2025", number: 2 },
        { id: "Bydgoszcz2025", number: 1 },
      ],
      "the upcoming competition is not counted",
    );
    assert.deepEqual(
      (await getPersonProfile(pool, "2025CCCC01")).organized.map(({ id }) => id),
      ["Warsaw2025"],
    );
    assert.deepEqual((await getPersonProfile(pool, "2025AAAA01")).organized, []);
  },
);

integration("an unknown WCA ID has no results", async () => {
  assert.equal(await getPersonResults(pool, "2025ZZZZ99"), null);
});

integration(
  "results run newest competition first, by event, the final before earlier rounds",
  async () => {
    const results = await getPersonResults(pool, "2025AAAA01");
    assert.deepEqual(
      results.map(({ competition_id, event_id, round_type_id }) =>
        [competition_id, event_id, round_type_id].join(" "),
      ),
      [
        "Beijing2026 333 f",
        "Krakow2026 333 f",
        "Warsaw2026 333 f",
        "Warsaw2026 333 1",
        "Warsaw2025 333 f",
        "Warsaw2025 333bf f",
      ],
    );
    const [, , warsawFinal] = results;
    assert.deepEqual(warsawFinal, {
      competition_id: "Warsaw2026",
      competition_name: "Warsaw Open 2026",
      start_date: "2026-02-10",
      country_name: "Poland",
      event_id: "333",
      event_name: "3x3x3 Cube",
      event_rank: 20,
      round_type_id: "f",
      round_order: 5,
      pos: 2,
      best: 500,
      average: 700,
      attempts: [500, 600, 700, 800, -1],
      single_record: "ER",
      average_record: "",
      single_pr: false,
      average_pr: false,
    });
  },
);

integration(
  "a result is a personal record when it beats every earlier one, rounds included",
  async () => {
    const results = await getPersonResults(pool, "2025EEEE01");
    assert.deepEqual(
      results.map(({ competition_id, round_type_id, single_pr, average_pr }) => ({
        round: `${competition_id} ${round_type_id}`,
        single_pr,
        average_pr,
      })),
      [
        { round: "Lodz2026 f", single_pr: true, average_pr: true },
        // Nothing solved is never a record.
        { round: "Poznan2026 f", single_pr: false, average_pr: false },
        // An average equal to the best so far does not beat it.
        { round: "Gdansk2026 f", single_pr: true, average_pr: false },
        { round: "Gdansk2025 f", single_pr: true, average_pr: true },
        // The first valid results are records of their own.
        { round: "Gdansk2025 1", single_pr: true, average_pr: true },
      ],
    );
  },
);

integration("a competitor without results has an empty profile", async () => {
  await pool.query(
    "INSERT INTO persons VALUES ('2026EEEE01',1,'Eve','Poland')",
  );
  const profile = await getPersonProfile(pool, "2026EEEE01");
  assert.deepEqual(profile.competitions, []);
  assert.deepEqual(profile.competitors, []);
  assert.deepEqual(profile.delegated, []);
  assert.deepEqual(profile.organized, []);
  assert.equal(profile.totals.competitions, 0);
  assert.equal(profile.totals.solves, 0);
  assert.equal(profile.totals.first_competition_date, null);
  assert.deepEqual(await getPersonResults(pool, "2026EEEE01"), []);
});
