const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const mysql = require("mysql2/promise");
const { apiDatabase, maintenanceDatabase, deploymentAccounts, checkApiGrants } = require("../dist/database_accounts");

const env = {
  DB_USER: "api_reader", DB_PASS: "api-only",
  QUERY_DB_USER: "query_reader", QUERY_DB_PASS: "query-only",
  MAINTENANCE_DB_USER: "builder", MAINTENANCE_DB_PASS: "builder-only",
  DB_HOST: "fixture.invalid", DB_NAME: "fixture",
};

function tempDirectory(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "accounts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("only development may default to root and builders never fall back to API credentials", () => {
  assert.equal(apiDatabase({ NODE_ENV: "development" }).user, "root");
  assert.equal(apiDatabase(env).user, env.DB_USER);
  assert.throws(() => apiDatabase({}), /DB_USER/);
  assert.throws(() => maintenanceDatabase({ DB_USER: "reader" }), /MAINTENANCE_DB_USER/);
  assert.deepEqual(maintenanceDatabase(env), {
    host: "fixture.invalid", user: "builder", password: "builder-only", database: "fixture",
  });
});

test("the API refuses admin and maintenance secrets before connecting", (t) => {
  const cwd = tempDirectory(t);
  for (const key of ["MAINTENANCE_DB_PASS", "ADMIN_DB_USER", "IMPORT_DB_PASS"]) {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, "../dist/index.js")], {
      cwd, env: { JWT_SECRET: "test-key", DB_HOST: "fixture.invalid", [key]: "private" }, encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /out of the API environment/);
  }
});

test("incomplete or shared deploy credentials leave the previous environment intact", (t) => {
  const file = path.join(tempDirectory(t), ".env");
  writeFileSync(file, "previous");
  for (const invalid of [
    { DB_USER: "root" }, { DB_USER: "  " }, { DB_PASS: "" }, { MAINTENANCE_DB_PASS: "" },
    { MAINTENANCE_DB_USER: "" }, { MAINTENANCE_DB_USER: "root" }, { MAINTENANCE_DB_USER: env.DB_USER },
    { MAINTENANCE_DB_USER: env.QUERY_DB_USER }, { MAINTENANCE_DB_PASS: env.DB_PASS },
    { MAINTENANCE_DB_PASS: env.QUERY_DB_PASS }, { QUERY_DB_USER: env.DB_USER },
  ]) {
    const settings = { ...env, ...invalid, NODE_ENV: "development" };
    assert.throws(() => deploymentAccounts(settings));
    const result = writeEnvironment(file, settings);
    assert.equal(result.status, 1);
    assert.equal(readFileSync(file, "utf8"), "previous");
  }
});

function writeEnvironment(file, settings) {
  return spawnSync(path.resolve(__dirname, "../../.github/scripts/write_backend_env.sh"), [file], {
    env: { PATH: process.env.PATH, JWT_SECRET: "test-key", ...settings },
    encoding: "utf8",
  });
}

test("rebuild scripts use only job settings and never expose the password in arguments", (t) => {
  const dir = tempDirectory(t);
  for (const file of ["compute_linkings.sh", "compute_statistics_entries.sh", "maintenance_db.sh"]) {
    copyFileSync(path.resolve(__dirname, "..", file), path.join(dir, file));
  }
  writeFileSync(path.join(dir, ".env"), "exit 34\n");
  writeFileSync(path.join(dir, "mariadb"), `#!/bin/bash
[[ "$MYSQL_PWD" = "builder-only" && "$*" = "--host=fixture.invalid --user=builder staging "* ]] || exit 35
echo 1
`, { mode: 0o700 });
  const run = (settings, script = "./compute_linkings.sh") => spawnSync(script, ["--if-missing", "staging"], {
    cwd: dir, env: { ...settings, PATH: dir + ":" + process.env.PATH }, encoding: "utf8",
  });
  assert.match(run(env).stdout, /already present in staging/);
  assert.match(run({ DB_USER: "root" }).stderr, /MAINTENANCE_DB_USER/);
  // The stub reports a narrow index, so this also covers the statements that widen it.
  const entries = run(env, "./compute_statistics_entries.sh");
  assert.equal(entries.status, 0, entries.stderr);
  assert.match(entries.stdout, /Widening the by_person index/);
});

const socket = process.env.TEST_DB_SOCKET;
test("deploy checks both logins and API grants before writing only runtime credentials", { skip: !socket }, async (t) => {
  const dir = tempDirectory(t);
  const file = path.join(dir, ".env");
  const database = `wca_accounts_${process.pid}`;
  const api = `api_${process.pid}`, builder = `builder_${process.pid}`;
  const admin = await mysql.createConnection({ socketPath: socket, user: "root" });
  t.after(async () => {
    await admin.query("DROP USER IF EXISTS ?@localhost, ?@localhost", [api, builder]);
    await admin.query("DROP DATABASE IF EXISTS ??", [database]);
    await admin.end();
  });
  await admin.query("CREATE DATABASE ??", [database]);
  const apiPass = randomBytes(16).toString("hex"), builderPass = randomBytes(16).toString("hex");
  await admin.query("CREATE USER ?@localhost IDENTIFIED BY ?", [api, apiPass]);
  await admin.query("CREATE USER ?@localhost IDENTIFIED BY ?", [builder, builderPass]);
  const grantDb = database.replaceAll("_", "\\_");
  await admin.query("GRANT SELECT ON ??.* TO ?@localhost", [grantDb, api]);
  await admin.query("GRANT CREATE, SELECT ON ??.* TO ?@localhost", [grantDb, builder]);

  // Force the real deploy script to use the disposable socket, even for failed logins.
  const preload = path.join(dir, "socket.cjs");
  writeFileSync(preload, `const mysql = require(${JSON.stringify(require.resolve("mysql2/promise"))});
const connect = mysql.createConnection;
mysql.createConnection = options => connect({ ...options, socketPath: ${JSON.stringify(socket)} });
`);
  const settings = {
    ...env, NODE_OPTIONS: "--require=" + preload, DB_NAME: database,
    DB_USER: api, DB_PASS: apiPass, MAINTENANCE_DB_USER: builder, MAINTENANCE_DB_PASS: builderPass,
  };
  writeFileSync(file, "previous");
  assert.equal(writeEnvironment(file, { ...settings, MAINTENANCE_DB_PASS: "wrong" }).status, 1);
  assert.equal(readFileSync(file, "utf8"), "previous");
  const result = writeEnvironment(file, settings);
  assert.equal(result.status, 0, result.stderr);
  const written = readFileSync(file, "utf8");
  assert.ok(written.includes("DB_USER='" + api + "'") && written.includes(apiPass));
  assert.ok(written.includes("JWT_SECRET='test-key'") && written.includes("QUERY_DB_USER='query_reader'"));
  assert.ok(!written.includes("MAINTENANCE") && !written.includes(builderPass));
  assert.match(written, /NODE_ENV='production'/);

  const reader = await mysql.createConnection({ ...apiDatabase(settings), socketPath: socket });
  t.after(() => reader.end());
  const writer = await mysql.createConnection({ ...maintenanceDatabase(settings), socketPath: socket });
  t.after(() => writer.end());
  await writer.query("CREATE TABLE example (id INT)");
  await reader.query("SELECT id FROM example");
  await assert.rejects(reader.query("CREATE TABLE other (id INT)"), { errno: 1142 });
  await admin.query("GRANT CREATE ON ??.* TO ?@localhost", [grantDb, api]);
  await assert.rejects(checkApiGrants(reader, database), /only SELECT/);
  assert.equal(writeEnvironment(file, settings).status, 1);
  assert.equal(readFileSync(file, "utf8"), written);
});
