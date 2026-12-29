const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { jwtSecret } = require("../dist/jwt_secret");

const invalid = [undefined, "", "  ", "supersecretjwt", " replace-with-a-long-random-string "];

test("the login module refuses missing and public keys even in a development environment", () => {
  for (const secret of invalid) {
    const result = spawnSync(process.execPath, ["-e", 'require("./dist/wca_oauth")'], {
      cwd: path.join(__dirname, ".."),
      env: { JWT_SECRET: secret, NODE_ENV: "development" },
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Set JWT_SECRET/);
  }
});

test("dev generates a fresh key when needed and preserves a configured key exactly", () => {
  for (const value of invalid) {
    const key = jwtSecret(value, { development: true });
    assert.match(key, /^[a-f0-9]{64}$/);
    assert.notEqual(jwtSecret(value, { development: true }), key);
  }
  const secret = " a private test key ";
  assert.equal(jwtSecret(secret, { development: true }), secret);
  assert.equal(jwtSecret(secret), secret);
});

test("the deploy rejects bad keys before replacing the environment file", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "wca-env-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "backend.env");
  const script = path.resolve(__dirname, "../../.github/scripts/write_backend_env.sh");
  const write = (secret) => spawnSync(script, [file], {
    env: { PATH: process.env.PATH, JWT_SECRET: secret },
    encoding: "utf8",
  });
  writeFileSync(file, "previous");
  for (const secret of invalid) {
    const result = write(secret);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Set JWT_SECRET/);
    assert.equal(readFileSync(file, "utf8"), "previous");
  }
  // With a valid key the deploy continues to the separate database checks.
  assert.match(write("test-key").stderr, /Set DB_USER/);
});
