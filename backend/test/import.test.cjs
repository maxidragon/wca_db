const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const mysql = require("mysql2/promise");
const { checkImportGrants, ranksMetadata, renamePairs } = require("../dist/import_validation");

const rights = "SELECT, INSERT, DELETE, CREATE, DROP, INDEX, ALTER, LOCK TABLES";

test("the loader needs a literal staging grant and no other privileges", () => {
  const grant = "GRANT " + rights + " ON `fixture\\_new`.* TO `loader`@`localhost`";
  const check = (line) => checkImportGrants("GRANT USAGE ON *.* TO loader@localhost\n" + line, "fixture_new");
  check(grant);
  for (const invalid of [
    grant.replace("\\_", "_"), grant.replace("INDEX", "FILE"), grant + " WITH GRANT OPTION",
    grant + "\nGRANT SELECT ON *.* TO PUBLIC", grant + "\nGRANT helper TO loader@localhost",
  ]) assert.throws(() => check(invalid), /staging/);
});

const metadata = { export_date: "2025-01-02T03:04:05.001Z", export_format_version: "v2.0.1" };
test("only typed dates and version numbers reach the metadata insert", () => {
  const parse = (overrides) => ranksMetadata(JSON.stringify({ ...metadata, ...overrides }));
  assert.deepEqual(parse({}), Object.values(metadata));
  assert.deepEqual(parse({ export_date: "2025-01-02", export_format_version: "2.0" }), ["2025-01-02", "2.0"]);
  for (const invalid of ["2025-02-31", "2025-01-02'", 3, undefined]) {
    assert.throws(() => parse({ export_date: invalid }));
  }
  for (const invalid of ["v2.1'", "3.0", "v2.", 2]) {
    assert.throws(() => parse({ export_format_version: invalid }));
  }
  assert.throws(() => ranksMetadata(JSON.stringify(metadata).padEnd(65537)), /too large/);
  assert.throws(() => ranksMetadata("bad JSON"));
});

test("the publisher accepts only simple InnoDB and MyISAM tables", () => {
  const pairs = (name, type = "BASE TABLE", engine = "InnoDB") =>
    renamePairs([Buffer.from(name).toString("hex"), type, engine].join("\t"), "fixture_new", "fixture");
  assert.equal(pairs("people"), "`fixture_new`.`people` TO `fixture`.`people`");
  for (const name of ["bad\nname", "bad`name", "bad.name"]) assert.throws(() => pairs(name));
  assert.throws(() => pairs("people", "VIEW"));
  assert.equal(pairs("people", "BASE TABLE", "MyISAM"), pairs("people"));
  assert.throws(() => pairs("people", "BASE TABLE", "FEDERATED"));
});

const socket = process.env.TEST_DB_SOCKET;
test("isolated import verifies both exports before publishing a single swap", { skip: !socket }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "import-"));
  const scratch = path.join(dir, "scratch");
  const database = "fixture_" + process.pid;
  const staging = database + "_new";
  const lock = database + ".import.lock";
  const loader = "loader_" + process.pid;
  const publisher = "publisher_" + process.pid;
  const loaderPass = randomBytes(16).toString("hex");
  const publisherPass = randomBytes(16).toString("hex");
  const admin = await mysql.createConnection({ socketPath: socket, user: "root" });
  t.after(async () => {
    rmSync(dir, { recursive: true, force: true });
    await admin.query("DROP USER IF EXISTS ?@localhost, ?@localhost", [loader, publisher]);
    for (const schema of [database, staging, database + "_old"]) await admin.query("DROP DATABASE IF EXISTS ??", [schema]);
    await admin.end();
  });
  const sql = (statement, values) => admin.query(statement, values).then(([rows]) => rows);
  const grant = (user, schema) => sql("GRANT " + rights + " ON ??.* TO ?@localhost", [schema.replaceAll("_", "\\_"), user]);
  await sql("CREATE USER ?@localhost IDENTIFIED BY ?", [loader, loaderPass]);
  await sql("CREATE USER ?@localhost IDENTIFIED BY ?", [publisher, publisherPass]);
  for (const name of [database, staging, database + "_old"]) await grant(publisher, name);
  await grant(loader, staging);
  await sql("CREATE DATABASE ??", [database]);
  await sql("CREATE TABLE ??.marker (id INT) ENGINE=InnoDB", [database]);
  await sql("INSERT INTO ??.marker VALUES (7)", [database]);

  // Run the real pipeline on tiny archives and a disposable socket. Stand in
  // for the feature-specific compute jobs which have their own integration tests.
  const write = (file, contents) => writeFileSync(path.join(dir, file), contents, { mode: 0o700 });
  const copy = (file) => copyFileSync(path.join(__dirname, "..", file), path.join(dir, file));
  for (const folder of [scratch, path.join(dir, "dist")]) mkdirSync(folder);
  write("scratch/keep.sql", "keep");
  for (const file of ["update_database.sh", "maintenance_db.sh", "defer_indexes.awk", "dist/import_validation.js",
    "rank_indexes.sql", "qualification_indexes.sql"]) copy(file);
  for (const feature of ["linkings", "best_ever_ranks", "wrapped", "statistics_defaults"]) {
    write("compute_" + feature + ".sh", '#!/bin/bash\n[[ "$MAINTENANCE_DB_USER" = "$EXPECTED_LOADER" ]]\n');
    write("dist/compute_" + feature + ".js", "");
  }
  for (const feature of ["entries", "event_bests", "places", "competitions", "records", "rosters"]) {
    write("statistics_" + feature + ".sql", "CREATE TABLE statistics_" + feature + " ENGINE=InnoDB AS SELECT * FROM results;");
  }
  const client = execFileSync("which", ["mariadb"], { encoding: "utf8" }).trim();
  write("mariadb", `#!/bin/bash
[[ -z "$MAINTENANCE_DB_PASS" && -z "$IMPORT_DB_PASS" ]] || exit 32
if [[ "$1" == --no-defaults ]]; then shift; fi
exec "${client}" --no-defaults --socket="$TEST_DB_SOCKET" --protocol=SOCKET "$@"
`);
  write("curl", `#!/bin/bash
set -eu
while [[ $# -gt 1 ]]; do
  case "$1" in
    -o) shift; out="$1" ;;
    -D) shift; echo "Last-Modified: Sun, 02 Feb 2025 09:00:00 GMT" > "$1" ;;
  esac
  shift
done
case "$1" in
  */tsv) cp results.zip "$out" ;;
  *) cp developer.zip "$out" ;;
esac
`);
  const dump = [
    "/*M!999999\\- enable the sandbox mode */",
    "CREATE TABLE `results` (",
    "  `event_id` VARCHAR(12), `best` INT, `average` INT, `competition_id` INT, `person_id` INT,",
    "  KEY `deferred_key` (`best`)",
    ") ENGINE=InnoDB;",
    "INSERT INTO results VALUES ('333', 10, 12, 1, 1);",
    "CREATE TABLE ranks_single (best INT, person_id VARCHAR(10), event_id VARCHAR(12), world_rank INT, continent_rank INT, country_rank INT) ENGINE=InnoDB;",
    "CREATE TABLE ranks_average LIKE ranks_single;",
    "CREATE TABLE legacy (id INT) ENGINE=MyISAM;",
    ...["persons", "competitions", "result_attempts", "events", "countries", "continents", "users", "rounds",
        "competition_events", "registrations", "linkings", "best_ever_ranks", "wrapped"].map((name) => "CREATE TABLE " + name + " ENGINE=InnoDB AS SELECT * FROM results;"),
  ].join("\n");
  const ranks = "best\tperson_id\tevent_id\tworld_rank\tcontinent_rank\tcountry_rank\n15\t2001TEST01\t333\t1\t0\t0\n";
  const zip = (file, contents) => {
    rmSync(path.join(dir, file), { force: true });
    for (const [name, value] of Object.entries(contents)) write(name, value);
    execFileSync("zip", ["-q", file, ...Object.keys(contents)], { cwd: dir });
  };
  const env = {
    PATH: dir + ":" + process.env.PATH, HOME: "/dev/null/hidden", IMPORT_TMP_DIR: scratch, TEST_DB_SOCKET: socket,
    DB_NAME: database, IMPORT_DB_USER: loader, IMPORT_DB_PASS: loaderPass, EXPECTED_LOADER: loader,
    MAINTENANCE_DB_USER: publisher, MAINTENANCE_DB_PASS: publisherPass,
  };
  const run = (...prefix) => {
    const [command, ...args] = [...prefix, "./update_database.sh"];
    const result = spawnSync(command, args, { env, cwd: dir, encoding: "utf8", timeout: 20000 });
    assert.ifError(result.error);
    assert.deepEqual(readdirSync(scratch).sort(), [lock, "keep.sql"].sort());
    return result;
  };
  const blocked = async (result) => {
    assert.notEqual(result.status, 0);
    assert.deepEqual(await sql("SELECT * FROM ??.marker", [database]), [{ id: 7 }]);
  };
  const results = (data) => zip("results.zip", { "metadata.json": JSON.stringify(metadata),
    "WCA_export_ranks_single.tsv": data, "WCA_export_ranks_average.tsv": ranks });
  results(ranks);
  zip("developer.zip", { "dump.sql": dump });
  await grant(loader, database);
  const tooBroad = run();
  assert.match(tooBroad.stderr, /staging grant|direct import grant/);
  await blocked(tooBroad);
  await sql("REVOKE ALL PRIVILEGES ON ??.* FROM ?@localhost", [database.replaceAll("_", "\\_"), loader]);
  const locked = run("flock", path.join(scratch, lock));
  assert.match(locked.stderr, /already running/);
  await blocked(locked);
  const loading = await mysql.createConnection({ socketPath: socket, user: loader, password: loaderPass });
  await assert.rejects(loading.query("SELECT * FROM ??.marker", [database]), { errno: 1142 });
  await loading.end();
  results(ranks.replace("world_rank", "wrong"));
  await blocked(run());
  results(ranks.replace("2001TEST01", "bad field"));
  await blocked(run());
  results(ranks.replace("\t1\t0\t0", "\t0\t1\t1"));
  await blocked(run());
  results(ranks.replace("333", "a".repeat(33)));
  await blocked(run());
  results(ranks.replace("333", "333bf").replaceAll("\n", "\r\n"));
  zip("developer.zip", { "a.sql": dump, "b.sql": dump });
  await blocked(run());
  zip("developer.zip", { "dump.sql": dump + "\nDELETE FROM persons;\n" });
  const incomplete = run();
  assert.match(incomplete.stderr, /Incomplete or inconsistent/, incomplete.stdout + incomplete.stderr);
  await blocked(incomplete);
  zip("developer.zip", { "dump.sql": dump + "\nCREATE TABLE `bad-name` (id INT) ENGINE=InnoDB;\n" });
  const invalid = run();
  assert.match(invalid.stderr, /InnoDB or MyISAM tables/);
  await blocked(invalid);
  zip("developer.zip", { "dump.sql": dump });
  const valid = run();
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);
  assert.deepEqual(await sql("SELECT best FROM ??.ranks_single", [database]), [{ best: 15 }]);
  assert.equal((await sql("SHOW INDEX FROM ??.results WHERE Key_name = 'deferred_key'", [database])).length, 1);
  assert.deepEqual(await sql("SHOW TABLES FROM ?? LIKE 'marker'", [database]), []);
});
