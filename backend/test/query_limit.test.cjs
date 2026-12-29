const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { Readable } = require("node:stream");
const http = require("node:http");
const express = require("express");
const mysql = require("mysql2/promise");
const jwt = require("jsonwebtoken");

// Hold individual streams until the test finishes their SQL. No timer or live database.
function queryPool() {
  const started = new EventEmitter();
  const statements = [];
  return {
    statements,
    started,
    async query() { return [[]]; }, // Schema lookups use the promise pool.
    pool: {
      getConnection(callback) {
        const connection = new EventEmitter();
        connection.release = connection.destroy = () => {};
        connection.query = (sql) => {
          const query = new EventEmitter();
          query.stream = () => {
            const stream = new Readable({ objectMode: true, read() {} });
            statements.push({ sql, stream });
            started.emit("statement");
            return stream;
          };
          return query;
        };
        callback(null, connection);
      },
    },
  };
}

test("queries and exports share two slots across sessions until all SQL finishes", { timeout: 10000 }, async (t) => {
  // Isolate this test process from any local .env and run the real HTTP handlers on loopback.
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { NODE_ENV: "development", JWT_SECRET: "fixture-secret", QUERY_DB_USER: "test_reader" };
  t.mock.method(require("dotenv"), "config", () => ({}));
  const fixture = queryPool();
  t.mock.method(mysql, "createPool", (config) => config.user === "test_reader" ? fixture : {});
  const server = http.createServer();
  t.mock.method(express.application, "listen", function () {
    return server.on("request", this).listen(0, "127.0.0.1");
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  require("../dist/index");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  let session = 0;
  function auth(id) {
    const token = jwt.sign({ wcaUserId: id, username: "User" }, process.env.JWT_SECRET, { jwtid: String(++session) });
    return { authorization: `Bearer ${token}` };
  }
  function post(path, id, query, signal) {
    return fetch(base + path, {
      method: "POST",
      headers: { ...auth(id), "content-type": "application/json" },
      body: JSON.stringify({ query, wcaUserId: 99 }),
      signal,
    });
  }
  const query = "/api/query";
  const csv = "/api/query/export";
  const waitFor = async (count) => {
    while (fixture.statements.length < count) await once(fixture.started, "statement");
  };
  const rejected = async (path) => {
    const response = await post(path, 1, "SELECT 1");
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("Retry-After"), "1");
    assert.match((await response.json()).error, /two queries or exports/);
  };

  assert.equal((await post(query, undefined, "SELECT 1")).status, 401);
  const page = post(query, 1, "SELECT 1");
  await waitFor(2);
  const controller = new AbortController();
  const download = post(csv, 1, "SELECT 2", controller.signal);
  await waitFor(3);
  assert.match(fixture.statements[1].sql, /COUNT/);
  await rejected(query);
  await rejected(csv);
  assert.equal(fixture.statements.length, 3);

  const schema = await fetch(base + "/api/schema", { headers: auth(1) });
  assert.equal(schema.status, 200);
  const other = post(query, 2, "SELECT 1 LIMIT 1");
  await waitFor(4);
  fixture.statements[3].stream.push(null);
  assert.equal((await other).status, 200);

  controller.abort();
  await assert.rejects(download, { name: "AbortError" });
  fixture.statements[0].stream.destroy(new Error("Page failed"));
  const failure = await page;
  assert.equal(failure.status, 400);
  assert.equal((await failure.json()).error, "Page failed");
  // The download is still running, and the page's count has yet to finish.
  await rejected(query);
  fixture.statements[1].stream.push(null);

  const retry = post(csv, 1, "SELECT 3");
  await waitFor(5);
  await rejected(query);
  fixture.statements[2].stream.push(null);
  const next = post(query, 1, "SELECT 4 LIMIT 1");
  await waitFor(6);
  fixture.statements[4].stream.push(null);
  fixture.statements[5].stream.push(null);
  assert.equal((await retry).status, 200);
  assert.equal((await next).status, 200);
});
