const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const jwt = require("jsonwebtoken");

const SECRET = "test-jwt-secret";
const authorization = `Bearer ${jwt.sign({ wcaUserId: 1, username: "Ada" }, SECRET)}`;
let server, base, directory;

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer().on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// The whole app with a stub database, started from an empty directory so that it finds no .env.
before(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "wca-http-test-"));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const stub = path.resolve(__dirname, "failing_database.cjs");
  server = spawn(process.execPath, ["--require", stub, path.resolve(__dirname, "../dist/index.js")], {
    cwd: directory,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: {
      PORT: String(port),
      JWT_SECRET: SECRET,
      DB_HOST: "db.invalid",
      DB_USER: "api_reader",
      DB_PASS: "fixture-password",
      QUERY_DB_USER: "test_reader",
    },
  });
  await new Promise((resolve, reject) => {
    let stderr = "";
    server.stderr.on("data", (chunk) => (stderr += chunk));
    server.stdout.on("data", (chunk) => String(chunk).includes("listening") && resolve());
    server.once("error", reject);
    server.once("exit", (code) => reject(new Error(`The backend exited with ${code}: ${stderr}`)));
  });
}, { timeout: 20_000 });

after(() => {
  server?.kill();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

test("without FRONTEND_ORIGIN only same-origin HTTPS can change the session", async () => {
  const headers = { "X-WCA-DB": "browser", Origin: "https://main.example" };
  for (const [site, origin, status] of [
    ["same-origin", headers.Origin, 204],
    ["same-site", headers.Origin, 403],
    ["cross-site", headers.Origin, 403],
    ["same-origin", "http://localhost:5173", 403],
  ]) {
    const response = await fetch(base + "/auth/logout", {
      method: "POST",
      headers: { ...headers, Origin: origin, "Sec-Fetch-Site": site },
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.equal(response.headers.has("set-cookie"), status === 204);
  }
});

test("internal database failures return only the public error for each operation", async () => {
  const pair = "wca_id1=2025AAAA01&wca_id2=2025BBBB01";
  for (const [route, error] of [
    ["/api/metadata", "Could not load export metadata"],
    ["/api/schema", "Could not load the database schema"],
    [`/api/relations?${pair}`, "Could not load the relation"],
    [`/api/competitions-together?${pair}`, "Could not load shared competitions"],
    ["/api/best-ever-ranks?wca_id=2025AAAA01", "Could not load the best ever ranks"],
    ["/api/person?wca_id=2025AAAA01", "Could not load the competitor profile"],
    ["/api/person/results?wca_id=2025AAAA01", "Could not load the competitor results"],
    ["/api/competitions/search?q=Open", "Could not search competitions"],
    ["/api/achievements?competition_id=TestOpen2025", "Could not load achievements"],
  ]) {
    const headers = route === "/api/metadata" ? {} : { authorization };
    const response = await fetch(base + route, { headers });
    assert.equal(response.status, 500, route);
    assert.deepEqual(await response.json(), { error }, route);
  }
});

test("a query without a JSON body is malformed, not a server error", async () => {
  const requests = [
    {},
    { headers: { "Content-Type": "application/json" }, body: "" },
    { headers: { "Content-Type": "application/json" }, body: "{}" },
    { headers: { "Content-Type": "text/plain" }, body: "SELECT 1" },
  ];
  for (const route of ["/api/query", "/api/query/export"]) {
    for (const { headers, body } of requests) {
      const response = await fetch(base + route, {
        method: "POST",
        headers: { ...headers, authorization },
        body,
      });
      assert.equal(response.status, 400, `${route} ${JSON.stringify(body)}`);
      assert.match((await response.json()).error, /^Only SELECT/);
    }
  }
});

test("a repeated or nested query parameter leaves the backend running", async () => {
  for (const query of ["wca_id=a&wca_id=b", "wca_id[]=a", "wca_id[x]=a"]) {
    const response = await fetch(`${base}/api/person?${query}`, { headers: { authorization } });
    assert.ok(response.status >= 400, query);
  }
  const response = await fetch(`${base}/api/person?wca_id=bad`, { headers: { authorization } });
  assert.equal(response.status, 400);
});

test("comparing competitors rejects malformed input before any query runs", async () => {
  for (const query of ["", "ids=2025AAAA01", "ids=2025AAAA01&ids=2025BBBB01", "ids=2025AAAA01,2025BBBB01&from=x"]) {
    const response = await fetch(`${base}/api/compare?${query}`, { headers: { authorization } });
    assert.equal(response.status, 400, query);
  }
  assert.equal((await fetch(`${base}/api/compare?ids=2025AAAA01,2025BBBB01`)).status, 401);
});

test("full database queues give a retryable 503, including table checks and SQL exports", {
  timeout: 10_000,
}, async () => {
  const setBusy = (busy) => new Promise((resolve) => {
    server.once("message", resolve);
    server.send(busy);
  });
  const sql = {
    method: "POST",
    headers: { authorization, "Content-Type": "application/json" },
    body: JSON.stringify({ query: "SELECT 1" }),
  };

  await setBusy(true);
  try {
    for (const route of [
      "/api/metadata",
      "/api/schema",
      "/api/statistics",
      "/api/statistics/options",
      "/api/relations?wca_id1=2025AAAA01&wca_id2=2025BBBB01",
      "/api/person?wca_id=2025AAAA01",
      "/api/best-ever-ranks?wca_id=2025AAAA01",
      "/api/compare?ids=2025AAAA01,2025BBBB01",
      "/api/query",
      "/api/query/export",
      "/api/wrapped/2025AAAA01/2025",
    ]) {
      const options = route.startsWith("/api/query") ? sql : { headers: { authorization } };
      const response = await fetch(base + route, options);
      assert.equal(response.status, 503, route);
      assert.deepEqual(await response.json(), {
        error: route.startsWith("/api/wrapped/")
          ? "Wrapped is unavailable. Please try again later."
          : "The server is busy. Please try again later.",
      }, route);
    }
  } finally {
    await setBusy(false);
  }

  const response = await fetch(base + "/api/query", sql);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Invalid query" });
});
