const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const { isQueueFull, poolLimits } = require("../dist/database_queue");
const { Readable } = require("node:stream");
const { EventEmitter } = require("node:events");
const { randomBytes } = require("node:crypto");
const { existsSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Read once when the module loads, so it has to be set before the require.
process.env.QUERY_TIMEOUT_SECONDS = "1";
const {
  EXPORT_MAX_BYTES,
  EXPORT_MAX_ROWS,
  exportUserQuery: exportForAccount,
  getSchema,
  isQueryTimeout,
  MAX_PAGE_BYTES,
  MAX_PAGE_SIZE,
  queryPoolConfig,
  runUserQuery: runForAccount,
} = require("../dist/query_tool");

const runUserQuery = runForAccount.bind(null, 1);
const exportUserQuery = exportForAccount.bind(null, 1);

const socket = process.env.TEST_DB_SOCKET;
let admin, queryPool;
const database = `wca_query_test_${process.pid}`;
const queryUser = `wca_query_test_${process.pid}`;
const queryPassword = randomBytes(12).toString("hex");
const outsideFile = path.join(os.tmpdir(), `wca_query_test_${process.pid}.txt`);

// MariaDB error numbers the read-only user's attempts end in.
const ER_DBACCESS_DENIED = 1044;
const ER_TABLEACCESS_DENIED = 1142;
// A missing FILE privilege. MariaDB 12 reports it by name; 10.11, which the CI runner
// installs, reports the same errno as a failed login, so withQueryConnection rules that out.
const ER_ACCESS_DENIED = 1045;
const ER_SPECIFIC_ACCESS_DENIED = 1227;

before(async () => {
  if (!socket) return;
  // Require an explicit disposable test socket; never read production DB settings.
  admin = await mysql.createConnection({
    socketPath: socket,
    user: "root",
    multipleStatements: true,
  });
  await admin.query(`CREATE DATABASE \`${database}\``);
  await admin.query(`
    USE \`${database}\`;
    CREATE TABLE persons (wca_id VARCHAR(10) PRIMARY KEY, name VARCHAR(40), country_id VARCHAR(30));
    CREATE VIEW person_names AS SELECT wca_id, name FROM persons;
    INSERT INTO persons VALUES
      ('2020ADAA01','Ada','Poland'),('2020BENB01','Ben','Germany'),('2020CAOC01','Cao','China');
  `);
  // The user is created by the same file production runs, so these tests check its grant.
  await admin.query(
    `SET @query_user = ?, @query_host = 'localhost', @query_password = ?, @query_database = ?;\n` +
      readFileSync(path.join(__dirname, "..", "query_user.sql"), "utf8"),
    [queryUser, queryPassword, database],
  );
  queryPool = mysql.createPool({
    socketPath: socket,
    user: queryUser,
    password: queryPassword,
    database,
    connectionLimit: 4,
  });
  // A file the server process can read, standing in for a secret on the database host.
  writeFileSync(outsideFile, "not for query users\n", { mode: 0o644 });
});

after(async () => {
  rmSync(outsideFile, { force: true });
  if (!socket) return;
  await queryPool?.end();
  await admin.query(`DROP USER IF EXISTS ?@'localhost'`, [queryUser]);
  await admin.query(`DROP DATABASE IF EXISTS \`${database}\``);
  await admin.end();
});

/**
 * Runs `use` on one pool connection after a plain SELECT on it has succeeded as the query
 * user, so an access-denied error inside is about the statement, never the login.
 */
async function withQueryConnection(use) {
  const connection = await queryPool.getConnection();
  try {
    const [[{ account, persons }]] = await connection.query(
      "SELECT CURRENT_USER() AS account, COUNT(*) AS persons FROM persons",
    );
    assert.equal(account, `${queryUser}@localhost`);
    assert.equal(persons, 3);
    await use(connection);
  } finally {
    connection.release();
  }
}

async function rejectsWith(promise, errnos) {
  await assert.rejects(promise, (err) => {
    assert.ok(errnos.includes(err.errno), `expected errno ${errnos}, got ${err.errno}: ${err.message}`);
    return true;
  });
}

test("the Query Tool stays off without a query user of its own", () => {
  const app = { DB_USER: "wca_app", DB_PASS: "app-secret", DB_NAME: "wca" };
  assert.equal(queryPoolConfig({ ...app }).ok, false);
  assert.equal(queryPoolConfig({ ...app, QUERY_DB_USER: "  " }).ok, false);
  // Pointing it at the app's own account, or at root, is no read-only user either.
  assert.equal(queryPoolConfig({ ...app, QUERY_DB_USER: "wca_app" }).ok, false);
  assert.equal(queryPoolConfig({ ...app, QUERY_DB_USER: "root" }).ok, false);
  assert.equal(queryPoolConfig({ QUERY_DB_USER: "root" }).ok, false);

  const config = queryPoolConfig({ ...app, QUERY_DB_USER: "wca_query", QUERY_DB_PASS: "query-secret" });
  assert.equal(config.ok, true);
  assert.equal(config.options.user, "wca_query");
  assert.equal(config.options.password, "query-secret");
  assert.equal(config.options.database, "wca");
  assert.equal(config.options.dateStrings, true);
  assert.equal(config.options.connectionLimit, 10);
  assert.equal(config.options.queueLimit, 20);
});

// A lazy source so that the tests can observe exactly when reading stops.
function streamingPool(rows = [{ id: 1 }], names = ["id"]) {
  const sent = [];
  const connection = new EventEmitter();
  connection.release = () => { connection.released = true; };
  connection.destroy = () => { connection.destroyed = true; };
  connection.query = (sql) => {
    sent.push(sql);
    const query = new EventEmitter();
    query.stream = (options) => {
      const count = sql.includes("COUNT(*)");
      const stream = Readable.from(count ? [{ count: 3 }] : rows, options);
      queueMicrotask(() => stream.emit("fields", (count ? ["count"] : names).map((name) => ({ name }))));
      return stream;
    };
    return query;
  };
  return { sent, connection, pool: { getConnection: (callback) => callback(null, connection) } };
}

test("every statement a user query sends runs under the time limit, DESC included", async () => {
  const fakePool = streamingPool();
  const { sent } = fakePool;
  await runUserQuery(fakePool, "DESC persons", 1, 50);
  await runUserQuery(fakePool, "DESCRIBE persons;", 1, 50);
  await runUserQuery(fakePool, "SELECT id FROM persons LIMIT 5", 1, 50);
  await runUserQuery(fakePool, "WITH p AS (SELECT id FROM persons) SELECT id FROM p", 2, 10);
  assert.equal(sent.length, 5);
  for (const sql of sent) assert.match(sql, /^SET STATEMENT max_statement_time=1 FOR /);
});

test("the Query Tool refuses statements other than SELECT and DESC", async () => {
  const fakePool = { query: async () => assert.fail("nothing should reach the database") };
  for (const sql of ["UPDATE persons SET name = 'x'", "SHOW GRANTS", "", "WITH x AS (DELETE)"]) {
    await assert.rejects(runUserQuery(fakePool, sql, 1, 50), /Only SELECT/);
  }
  await assert.rejects(runUserQuery(fakePool, "SELECT 1 LIMIT 101", 1, 50), /LIMIT cannot exceed 100/);
});

test("the Query Tool refuses variables and executable comments", async () => {
  const fakePool = { query: async () => assert.fail("nothing should reach the database") };
  for (const sql of [
    "SELECT @n := 1",
    "SELECT @`n`",
    "SELECT @@version",
    "SELECT 1 INTO @n",
    "WITH x AS (SELECT @n) SELECT * FROM x",
    "DESC persons @n",
    "SELECT /*! 1 */",
    "SELECT /*M!100100 1 */",
    // Quotes inside a comment open no string, and a string ends where MariaDB ends it.
    "SELECT 1 /* ' */, @n /* ' */",
    "SELECT 1 -- '\n, @n -- '",
    "SELECT 1 # '\n, @n # '",
    "SELECT 'it''s', @n",
    "SELECT '\\\\', @n, ''",
    "SELECT 1--'1', @n, '1'",
    "SELECT 1 --\u00a0@n",
    "SELECT '@n",
  ]) {
    await assert.rejects(runUserQuery(fakePool, sql, 1, 50), /Variables .* are not supported/, sql);
    await assert.rejects(exportUserQuery(fakePool, sql), /Variables .* are not supported/, sql);
  }
});

test("the Query Tool accepts @ in text, quoted names and comments", async () => {
  for (const sql of [
    "SELECT id FROM persons WHERE name LIKE '%@%'",
    `SELECT id AS "a@b" FROM persons`,
    "SELECT id AS `a@b` FROM persons",
    "SELECT 'it''s @', '\\'@' FROM persons",
    "SELECT id /* @ */ FROM persons -- @\n# @",
  ]) {
    const fakePool = streamingPool();
    await exportUserQuery(fakePool, sql);
    assert.equal(fakePool.sent.length, 1, sql);
  }
});

test("an export runs one statement under the time limit, capped one row past the export limit", async () => {
  const fakePool = streamingPool();
  const { sent } = fakePool;
  await exportUserQuery(fakePool, "SELECT id FROM persons;");
  await exportUserQuery(fakePool, "SELECT id FROM persons LIMIT 5");
  await exportUserQuery(fakePool, "DESC persons");
  assert.deepEqual(
    sent.map((sql) => sql.replace(/^SET STATEMENT max_statement_time=1 FOR /, "")),
    [`SELECT id FROM persons LIMIT ${EXPORT_MAX_ROWS + 1}`, "SELECT id FROM persons LIMIT 5", "DESC persons"],
  );
});

test("an export is refused, not cut short, past the export limit", async () => {
  function* rows() {
    for (let id = 0; id <= EXPORT_MAX_ROWS; id++) yield { id };
  }
  const fakePool = streamingPool(rows());
  await assert.rejects(exportUserQuery(fakePool, "SELECT id FROM persons"), /more than 100,000 rows/);
});

test("an export is refused for the queries the Query Tool refuses", async () => {
  const fakePool = { query: async () => assert.fail("nothing should reach the database") };
  await assert.rejects(exportUserQuery(fakePool, "DELETE FROM persons"), /Only SELECT/);
  await assert.rejects(exportUserQuery(fakePool, "SELECT 1 LIMIT 101"), /LIMIT cannot exceed 100/);
  const duplicates = streamingPool([], ["id", "id"]);
  await assert.rejects(exportUserQuery(duplicates, "SELECT 1 AS id, 2 AS id"), /identical column names/);
});

test("CSV includes the BOM, quotes what needs quoting and leaves NULL empty", async () => {
  const pool = streamingPool([
    { name: "Ada", note: 'said "hi", left', best: 742, at: new Date("2020-01-02T03:04:05Z") },
    { name: "Ben", note: "two\nlines", best: null, at: undefined },
  ], ["name", "note", "best", "at"]);
  const csv = await exportUserQuery(pool, "SELECT * FROM persons");
  assert.equal(
    csv.toString(),
    '\uFEFFname,note,best,at\r\n' +
      'Ada,"said ""hi"", left",742,2020-01-02T03:04:05.000Z\r\n' +
      'Ben,"two\nlines",,\r\n',
  );
  assert.equal(pool.connection.released, true);
});

test("page limits apply to the actual rows, even with an explicit LIMIT, while DESC lists all columns", async () => {
  const rows = Array.from({ length: MAX_PAGE_SIZE + 1 }, (_, id) => ({ id }));
  for (const sql of ["SELECT id FROM persons LIMIT 10", "SELECT id FROM persons"]) {
    const pool = streamingPool(rows);
    await assert.rejects(runUserQuery(pool, sql, 1, 10), /Too many rows/);
    assert.equal(pool.connection.destroyed, true);
  }
  const described = await runUserQuery(streamingPool(rows), "DESC persons", 1, 10);
  assert.equal(described.rows.length, rows.length);
});

test("5 MiB includes UTF-8 bytes, JSON escaping, separators and pagination metadata", async () => {
  assert.equal(MAX_PAGE_BYTES, 5 * 1024 * 1024);
  const rows = [{ id: 'ą"\n' }, { id: "" }];
  const envelope = { rows, page: 1, pageSize: 2, total: 3 };
  rows[1].id = "a".repeat(MAX_PAGE_BYTES - Buffer.byteLength(JSON.stringify(envelope)));
  const page = await runUserQuery(streamingPool(rows), "SELECT id FROM persons", 1, 2);
  assert.equal(Buffer.byteLength(JSON.stringify(page)), MAX_PAGE_BYTES);
  rows[1].id += "a";
  await assert.rejects(runUserQuery(streamingPool(rows), "SELECT id FROM persons", 1, 2), /5 MiB/);
});

test("a large page stops the reader early and discards its unfinished connection", async () => {
  let read = 0;
  function* rows() {
    const id = "a".repeat(1024 * 1024);
    while (read < MAX_PAGE_SIZE) {
      read++;
      yield { id };
    }
  }
  const pool = streamingPool(rows());
  await assert.rejects(runUserQuery(pool, "SELECT id FROM persons LIMIT 100", 1, 20), /5 MiB/);
  assert.ok(read < MAX_PAGE_SIZE);
  assert.equal(pool.connection.destroyed, true);
  assert.equal(pool.connection.released, undefined);
});

test("32 MiB includes the CSV BOM, header, escaping, UTF-8 and line endings", async () => {
  assert.equal(EXPORT_MAX_BYTES, 32 * 1024 * 1024);
  const row = { id: "x".repeat(1024 * 1024 - 2) };
  const last = { id: 'ą"' };
  const rows = [...Array(31).fill(row), last];
  const overhead = Buffer.byteLength('\uFEFFid\r\n"ą"""\r\n');
  last.id += "a".repeat(1024 * 1024 - overhead);
  const sql = "SELECT id FROM persons";
  assert.equal((await exportUserQuery(streamingPool(rows), sql)).length, EXPORT_MAX_BYTES);
  last.id += "a";
  const pool = streamingPool(rows);
  await assert.rejects(exportUserQuery(pool, sql), /32 MiB/);
  assert.equal(pool.connection.destroyed, true);
});

test("a page larger than the cap, or a malformed page, is refused before the database", async () => {
  const fakePool = { query: async () => assert.fail("nothing should reach the database") };
  for (const pageSize of [MAX_PAGE_SIZE + 1, 1_000_000, 0, -5, 2.5, NaN]) {
    await assert.rejects(runUserQuery(fakePool, "SELECT id FROM persons", 1, pageSize), /pageSize must be/, `${pageSize}`);
  }
  for (const page of [0, -1, 1.5, NaN]) {
    await assert.rejects(runUserQuery(fakePool, "SELECT id FROM persons", page, 20), /page must be/, `${page}`);
  }
  const counting = streamingPool();
  const { sent } = counting;
  await runUserQuery(counting, "SELECT id FROM persons", 1, MAX_PAGE_SIZE);
  assert.match(sent[0], new RegExp(`LIMIT ${MAX_PAGE_SIZE} OFFSET 0$`));
});

test("mysql2 rejects excess queries and serves queued work once a connection frees up", {
  skip: !socket, timeout: 5000,
}, async () => {
  const limited = mysql.createPool({
    socketPath: socket,
    user: queryUser,
    password: queryPassword,
    database,
    ...poolLimits(1),
  });
  try {
    const held = await limited.getConnection();
    const waiting = [limited.query("SELECT 1"), limited.query("SELECT 2")];
    try {
      await assert.rejects(limited.query("SELECT 3"), isQueueFull);
      await assert.rejects(exportUserQuery(limited, "SELECT 4"), isQueueFull);
    } finally {
      held.release();
      await Promise.all(waiting);
    }
    const result = await runUserQuery(limited, "SELECT 5 AS n LIMIT 1", 1, 1);
    assert.deepEqual(result.rows, [{ n: 5 }]);
  } finally {
    await limited.end();
  }
});

test("the query user reads the app database, paginated", { skip: !socket }, async () => {
  const page = await runUserQuery(queryPool, "SELECT wca_id FROM persons ORDER BY wca_id", 2, 2);
  assert.deepEqual(
    { ...page, rows: page.rows.map((r) => r.wca_id) },
    { rows: ["2020CAOC01"], page: 2, pageSize: 2, total: 3 },
  );
  const limited = await runUserQuery(queryPool, "SELECT name FROM persons ORDER BY name LIMIT 1", 3, 50);
  assert.deepEqual(limited.rows.map((r) => r.name), ["Ada"]);
  // SELECT alone describes tables and views, so the user needs no SHOW VIEW.
  for (const sql of ["DESC persons", "DESCRIBE person_names"]) {
    const described = await runUserQuery(queryPool, sql, 1, 50);
    assert.ok(described.rows.some((r) => r.Field === "name"), sql);
  }
  const exported = await exportUserQuery(queryPool, "SELECT wca_id, name FROM persons WHERE name <> 'Ben' ORDER BY wca_id");
  assert.equal(exported.toString(), "\uFEFFwca_id,name\r\n2020ADAA01,Ada\r\n2020CAOC01,Cao\r\n");
  const empty = await exportUserQuery(queryPool, "SELECT wca_id FROM persons WHERE 0");
  assert.equal(empty.toString(), "\uFEFFwca_id\r\n");
  assert.deepEqual(Object.keys(await getSchema(queryPool)).sort(), ["person_names", "persons"]);
  assert.deepEqual(
    (await getSchema(queryPool)).persons.columns.map((c) => c.name),
    ["wca_id", "name", "country_id"],
  );
});

test("the schema carries the IDs of lookup tables in rank order", { skip: !socket }, async () => {
  assert.equal((await getSchema(queryPool)).persons.values, undefined);
  await admin.query(`CREATE TABLE ${database}.events (id VARCHAR(6) PRIMARY KEY, name VARCHAR(54), \`rank\` INT)`);
  await admin.query(`CREATE TABLE ${database}.formats (id CHAR(1) PRIMARY KEY, name VARCHAR(50))`);
  await admin.query(`CREATE TABLE ${database}.round_types (id CHAR(1) PRIMARY KEY)`);
  try {
    await admin.query(`INSERT INTO ${database}.events VALUES ('aaa', 'Second', 20), ('bbb', 'First', 10)`);
    await admin.query(`INSERT INTO ${database}.formats VALUES ('z', 'Last'), ('a', 'Front')`);
    const schema = await getSchema(queryPool);
    assert.deepEqual(schema.events.values, [{ id: "bbb", name: "First" }, { id: "aaa", name: "Second" }]);
    assert.deepEqual(schema.formats.values, [{ id: "a", name: "Front" }, { id: "z", name: "Last" }]);
    // Without a name there is nothing to show, so the table is left as it is.
    assert.equal(schema.round_types.values, undefined);
  } finally {
    await admin.query(`DROP TABLE ${database}.events, ${database}.formats, ${database}.round_types`);
  }
});

test("rejecting duplicate columns on an empty result leaves the query pool usable", { skip: !socket }, async () => {
  const sql = "SELECT name, name FROM persons WHERE 0";
  await assert.rejects(runUserQuery(queryPool, sql + " LIMIT 1", 1, 1), /identical column names/);
  await assert.rejects(exportUserQuery(queryPool, sql), /identical column names/);
  assert.equal((await runUserQuery(queryPool, "SELECT name FROM persons LIMIT 1", 1, 1)).rows.length, 1);
});

test("the read-only pool can serve a new query after a page exceeds the byte limit", { skip: !socket }, async () => {
  const pool = mysql.createPool({
    socketPath: socket, user: queryUser, password: queryPassword, database, connectionLimit: 1,
  });
  try {
    await admin.query("CREATE TABLE notes (note MEDIUMTEXT)");
    const note = "a".repeat(1024 * 1024);
    for (let i = 0; i < 6; i++) await admin.query("INSERT INTO notes VALUES (?)", [note]);
    await assert.rejects(runUserQuery(pool, "SELECT note FROM notes LIMIT 6", 1, 6), /5 MiB/);
    const { rows } = await runUserQuery(pool, "SELECT name FROM persons LIMIT 1", 1, 1);
    assert.equal(rows.length, 1);
  } finally {
    await pool.end();
    await admin.query("DROP TABLE IF EXISTS notes");
  }
});

test("dates and times come back as stored, whatever the backend's time zone", { skip: !socket }, async () => {
  const pool = mysql.createPool({
    ...queryPoolConfig({ QUERY_DB_USER: queryUser, QUERY_DB_PASS: queryPassword, DB_NAME: database }).options,
    host: undefined,
    socketPath: socket,
  });
  try {
    const { rows } = await runUserQuery(
      pool,
      "SELECT CAST('2020-01-02' AS DATE) AS day, CAST('2020-01-02 03:04:05' AS DATETIME) AS moment LIMIT 1",
      1,
      50,
    );
    assert.deepEqual({ ...rows[0] }, { day: "2020-01-02", moment: "2020-01-02 03:04:05" });
  } finally {
    await pool.end();
  }
});

test("the query user holds SELECT on the app database and nothing else", { skip: !socket }, async () => {
  const [grants] = await queryPool.query("SHOW GRANTS FOR CURRENT_USER()");
  const lines = grants.map((row) => Object.values(row)[0]);
  assert.equal(lines.length, 2, lines.join("\n"));
  assert.match(lines[0], /^GRANT USAGE ON \*\.\* TO /);
  assert.match(lines[1], new RegExp(`^GRANT SELECT ON \`${database.replace(/_/g, "\\\\_")}\`\\.\\* TO `));
});

test("the query user cannot write or read files on the database host", { skip: !socket }, async (t) => {
  const target = path.join(os.tmpdir(), `wca_query_test_${process.pid}_out.txt`);
  // With their own LIMIT, these reach the database exactly as written.
  for (const into of ["OUTFILE", "DUMPFILE"]) {
    await withQueryConnection(async (connection) => {
      const sameConnection = { pool: { getConnection: (callback) => callback(null, connection.connection) } };
      await rejectsWith(
        runUserQuery(sameConnection, `SELECT name FROM persons LIMIT 1 INTO ${into} '${target}'`, 1, 50),
        [ER_ACCESS_DENIED, ER_SPECIFIC_ACCESS_DENIED],
      );
    });
    assert.equal(existsSync(target), false);
  }

  const read = `SELECT LOAD_FILE('${outsideFile}') AS content LIMIT 1`;
  const [{ content }] = (await runUserQuery(queryPool, read, 1, 50)).rows;
  assert.equal(content, null);
  // The same read as root shows the server could read the file, so the NULL above is the
  // missing privilege rather than the file being out of the server's reach.
  const [[{ content: asRoot }]] = await admin.query(read);
  if (asRoot === null) return t.skip("this server cannot read files outside secure_file_priv");
  assert.equal(String(asRoot), "not for query users\n");
});

test("the query user cannot change data, schema or other databases", { skip: !socket }, async () => {
  for (const sql of [
    "INSERT INTO persons VALUES ('2020DANI01','Dan','Poland')",
    "UPDATE persons SET name = 'x'",
    "DELETE FROM persons",
    "CREATE TABLE stolen (id INT)",
    "DROP TABLE persons",
    "ALTER TABLE persons ADD COLUMN x INT",
    "CREATE DATABASE wca_query_test_other",
    "SELECT * FROM mysql.user",
  ]) {
    await withQueryConnection((connection) =>
      rejectsWith(connection.query(sql), [ER_TABLEACCESS_DENIED, ER_DBACCESS_DENIED]),
    );
  }
  const [[{ count }]] = await admin.query(`SELECT COUNT(*) AS count FROM \`${database}\`.persons`);
  assert.equal(count, 3);
});

test("a query over the time limit is cancelled by the database", { skip: !socket }, async () => {
  await assert.rejects(runUserQuery(queryPool, "SELECT SLEEP(3) AS slept LIMIT 1", 1, 50), (err) =>
    isQueryTimeout(err),
  );
});
