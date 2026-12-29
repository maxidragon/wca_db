const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const express = require("express");
const jwt = require("jsonwebtoken");

// Read once when the login module loads, so it has to be set before the require.
process.env.JWT_SECRET = "test-jwt-secret";
process.env.SERVICE_TOKEN = "test-service-token";
const { createWrappedApp } = require("../dist/wrapped/endpoint");
const { ensureAuthenticated } = require("../dist/wca_oauth");
const {
  countOpens,
  ensureUsageViewer,
  getUsage,
  openedYear,
  openUsageStore,
  usageStoreFromEnv,
} = require("../dist/wrapped_usage");
const { openInLogLine } = require("../dist/import_wrapped_usage");

const ADA = { personId: "2025ADAA01", year: 2026 };
const BEN = { personId: "2025BENB01", year: 2026 };
const at = (time) => Date.parse(time);

let directory, file, store;

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "wrapped-usage-"));
  file = path.join(directory, "usage.sqlite");
  store = openUsageStore(file, { live: true, now: at("2026-12-25T18:30:00.500Z") });
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true });
});

test("only a year that was really opened counts", () => {
  const url = "/api/wrapped/2025ADAA01/2026";
  assert.deepEqual(openedYear("GET", url, 200), ADA);
  assert.deepEqual(openedYear("GET", "/server/api/wrapped/2025adaa01/2026?x=1", 304), ADA);
  for (const [method, path, status] of [
    ["OPTIONS", url, 200],
    ["HEAD", url, 200],
    ["GET", url, 404],
    ["GET", url, 429],
    ["GET", "/api/wrapped/2025ADAA01/1999", 200],
    ["GET", "/api/wrapped/ADA/2026", 200],
    ["GET", "/api/wrapped-usage", 200],
    ["POST", "/api/wrapped/login", 200],
  ]) {
    assert.equal(openedYear(method, path, status), null, `${method} ${path} ${status}`);
  }
});

test("somebody opened many times is one person", async () => {
  const now = at("2026-12-25T20:10:00Z");
  store.record(ADA, at("2026-12-25T19:05:00Z"));
  store.record(ADA, at("2026-12-25T19:50:00Z"));
  store.record({ ...ADA, year: 2025 }, at("2026-12-25T20:01:00Z"));
  store.record(BEN, at("2026-12-25T20:02:00Z"));
  assert.deepEqual(await store.summary("UTC", now), {
    since: "2026-12-25T19:00:00.000Z",
    total: { people: 2, opens: 4 },
    today: { people: 2, opens: 4 },
    this_hour: { people: 2, opens: 2 },
    hours: [
      { start: "2026-12-25T19:00:00.000Z", people: 1, opens: 2 },
      { start: "2026-12-25T20:00:00.000Z", people: 2, opens: 2 },
    ],
    days: [{ date: "2026-12-25", people: 2, opens: 4 }],
    years: [
      { year: 2026, people: 2, opens: 3 },
      { year: 2025, people: 1, opens: 1 },
    ],
  });
});

test("a day begins at midnight where the reader is", async () => {
  const now = at("2026-12-25T23:30:00Z");
  store.record(ADA, at("2026-12-25T22:30:00Z"));
  store.record(BEN, at("2026-12-25T23:10:00Z"));
  assert.deepEqual((await store.summary("UTC", now)).today, { people: 2, opens: 2 });
  const warsaw = await store.summary("Europe/Warsaw", now);
  assert.deepEqual(warsaw.today, { people: 1, opens: 1 });
  assert.deepEqual(
    warsaw.days.map(({ date }) => date),
    ["2026-12-26", "2026-12-25"],
  );
});

test("a file without opens has an empty summary", async () => {
  const summary = await store.summary("UTC");
  assert.equal(summary.since, null);
  assert.deepEqual(summary.total, { people: 0, opens: 0 });
  assert.deepEqual(summary.today, { people: 0, opens: 0 });
  assert.deepEqual(summary.hours, []);
});

test("the hours go back seven days, the total to the beginning", async () => {
  store.record(ADA, at("2026-12-01T12:00:00Z"));
  store.record(BEN, at("2026-12-25T12:00:00Z"));
  const summary = await store.summary("UTC", at("2026-12-25T13:00:00Z"));
  assert.equal(summary.hours.length, 1);
  assert.equal(summary.total.people, 2);
});

test("the days go back thirty, and none is listed in part", async () => {
  store.record(ADA, at("2026-11-25T20:00:00Z"));
  store.record(ADA, at("2026-11-26T08:00:00Z"));
  store.record(ADA, at("2026-12-25T08:00:00Z"));
  assert.deepEqual(
    (await store.summary("UTC", at("2026-12-25T13:00:00Z"))).days.map(({ date }) => date),
    ["2026-12-25", "2026-11-26"],
  );
});

test("an import adds only what came before the counter, however often it runs", async () => {
  const opens = [
    { ...ADA, at: at("2026-12-25T18:10:00Z") },
    { ...ADA, at: at("2026-12-25T18:20:00Z") },
    // Counted live already, in part in the very second the counter started.
    { ...BEN, at: at("2026-12-25T18:30:00Z") },
    { ...BEN, at: at("2026-12-25T18:40:00Z") },
  ];
  store.record(BEN, at("2026-12-25T18:40:00Z"));
  assert.equal(store.importOpens(opens), 2);
  assert.equal(store.importOpens(opens), 2);
  // By then the older log is gone.
  assert.equal(store.importOpens(opens.slice(1)), 1);
  assert.deepEqual((await store.summary("UTC", at("2026-12-25T19:00:00Z"))).total, { people: 2, opens: 3 });
});

test("a restart keeps the opens and the time the counter started", async () => {
  store.record(ADA);
  store.close();
  store = openUsageStore(file, { live: true });
  assert.equal(store.liveSince(), at("2026-12-25T18:30:00.500Z"));
  assert.equal((await store.summary("UTC")).total.opens, 1);
});

const line = (time, request, status) =>
  `203.0.113.5 - - [${time}] "${request} HTTP/1.1" ${status} 900 "https://wrapped.example/" "Browser"`;

test("a log line gives the open and its time, whatever zone the server is in", () => {
  const open = "GET /server/api/wrapped/2025ADAA01/2026";
  assert.deepEqual(openInLogLine(line("25/Dec/2026:10:00:01 +0100", open, 200)), {
    ...ADA,
    at: at("2026-12-25T09:00:01Z"),
  });
  assert.equal(openInLogLine(line("25/Dec/2026:10:00:01 +0100", open, 404)), null);
  assert.equal(openInLogLine(line("25/Dec/2026:10:00:01 +0100", "GET /", 200)), null);
  assert.equal(openInLogLine("not a log line"), null);
});

function runImport(input, database) {
  return spawnSync(process.execPath, [path.join(__dirname, "../dist/import_wrapped_usage.js")], {
    input,
    encoding: "utf8",
    env: { ...process.env, WRAPPED_USAGE_DB: database },
  });
}

test("the import script reads logs from its input", async () => {
  const log = line("25/Dec/2026:10:00:01 +0100", "GET /server/api/wrapped/2025ADAA01/2026", 200);
  const run = runImport(`${log}\n`, file);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /1 opens in the logs, 1 of them/);
  assert.equal((await store.summary("UTC")).total.people, 1);
});

test("the import script fails on logs without opens, and before the backend has run", () => {
  assert.equal(runImport("nothing here\n", file).status, 1);
  const log = line("25/Dec/2026:10:00:01 +0100", "GET /server/api/wrapped/2025ADAA01/2026", 200);
  const early = runImport(`${log}\n`, path.join(directory, "other.sqlite"));
  assert.equal(early.status, 1);
  assert.match(early.stderr, /Start it first/);
});

async function withServer(counting, run) {
  const pool = {
    query: async (sql, values) => {
      if (sql.includes("FROM wrapped WHERE")) {
        return [values[0] === ADA.personId ? [{ data: "{}" }] : []];
      }
      return [sql.includes("SELECT 1 FROM wrapped") ? [{ 1: 1 }] : []];
    },
  };
  const app = express();
  app.use("/api/wrapped", countOpens(counting), createWrappedApp(pool));
  app.get("/api/wrapped-usage", ensureAuthenticated, ensureUsageViewer, getUsage(counting));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run((url, token, headers) =>
      fetch(base + url, {
        headers: { ...headers, ...(token && { Authorization: `Bearer ${token}` }) },
      }),
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const session = (wcaId, options) => jwt.sign({ wcaUserId: 7, wcaId }, "test-jwt-secret", options);

test("the endpoint counts the years it answers with, cached ones too", () =>
  withServer(store, async (get) => {
    const first = await get("/api/wrapped/2025adaa01/2026");
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "private, max-age=600");
    await first.text();
    const headers = { "If-None-Match": first.headers.get("etag"), "Cache-Control": "max-age=0" };
    assert.equal((await get("/api/wrapped/2025ADAA01/2026", null, headers)).status, 304);
    assert.equal((await get("/api/wrapped/2025BENB01/2026")).status, 404);
    assert.deepEqual((await store.summary("UTC")).total, { people: 1, opens: 2 });
  }));

test("a year opens even when it cannot be counted", async () => {
  await withServer(null, async (get) => {
    assert.equal((await get("/api/wrapped/2025ADAA01/2026")).status, 200);
  });
  const broken = {
    record() {
      throw new Error("database is locked");
    },
  };
  const logged = console.error;
  console.error = () => {};
  try {
    await withServer(broken, async (get) => {
      assert.equal((await get("/api/wrapped/2025ADAA01/2026")).status, 200);
      assert.equal((await get("/api/wrapped/2025ADAA01/2026")).status, 200);
    });
    process.env.WRAPPED_USAGE_DB = path.join(directory, "missing", "usage.sqlite");
    assert.equal(usageStoreFromEnv(), null);
  } finally {
    console.error = logged;
    delete process.env.WRAPPED_USAGE_DB;
  }
});

test("only the account in the settings sees the counts", () =>
  withServer(store, async (get) => {
    const status = async (token) => {
      const response = await get("/api/wrapped-usage", token);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      return response.status;
    };
    delete process.env.WRAPPED_USAGE_WCA_ID;
    assert.equal(await status(session(ADA.personId)), 403);
    assert.equal(await status(session(undefined)), 403);
    process.env.WRAPPED_USAGE_WCA_ID = ADA.personId;
    try {
      assert.equal(await status(session(ADA.personId)), 200);
      assert.equal(await status(session(BEN.personId)), 403);
      assert.equal(await status(session(null)), 403);
      assert.equal(await status("test-service-token"), 403);
      assert.equal(await status(undefined), 401);
      // A session from the wrapped page, which is another site.
      assert.equal(await status(session(ADA.personId, { audience: "wrapped" })), 401);
      const token = session(ADA.personId);
      assert.equal((await get("/api/wrapped-usage?time_zone=Mars/Base", token)).status, 400);
      assert.equal((await get("/api/wrapped-usage?time_zone=Europe/Warsaw", token)).status, 200);
    } finally {
      delete process.env.WRAPPED_USAGE_WCA_ID;
    }
  }));

test("without a file the counts are unavailable", () =>
  withServer(null, async (get) => {
    process.env.WRAPPED_USAGE_WCA_ID = ADA.personId;
    try {
      const response = await get("/api/wrapped-usage", session(ADA.personId));
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
    } finally {
      delete process.env.WRAPPED_USAGE_WCA_ID;
    }
  }));

test("the reader sees live and imported opens for one person in one hour", async () => {
  const now = at("2026-12-25T18:55:00Z");
  store.record(ADA, now);
  store.importOpens([{ ...ADA, at: now - 40 * 60_000 }]);
  const summary = await store.summary("UTC", now);
  assert.deepEqual(summary.total, { people: 1, opens: 2 });
  assert.deepEqual(summary.this_hour, summary.total);
  assert.deepEqual(summary.years, [{ year: 2026, ...summary.total }]);
});

test("overlapping polls share one report and later polls read fresh counts", async () => {
  let reads = 0;
  const handler = getUsage({ summary: zone => { reads++; return store.summary(zone); } });
  const poll = async (time_zone) => {
    let result;
    await handler({ query: { time_zone } }, { json(value) { result = value; } });
    return result;
  };
  const [first, second, other] = await Promise.all([poll("UTC"), poll("UTC"), poll("Europe/Warsaw")]);
  assert.equal(first, second);
  assert.deepEqual(first, other);
  assert.equal(reads, 2);
  store.record(ADA);
  assert.equal((await poll("UTC")).total.people, 1);
  assert.equal(reads, 3);
});
