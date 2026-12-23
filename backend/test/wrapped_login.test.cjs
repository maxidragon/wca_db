const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

const SECRET = "test-jwt-secret";
const APP = "https://wrapped.example/app/";
const SITE_LOGIN = "https://main.example/auth/login";
const SITE = { Origin: "https://wrapped.example" };

let wca, server, base, exchanged;

function listen(app) {
  return new Promise((resolve) => {
    const started = app.listen(0, "127.0.0.1", () => resolve(started));
  });
}

const addressOf = (started) => `http://127.0.0.1:${started.address().port}`;

before(async () => {
  // Stands in for the WCA: it knows one code for the app and one for this site.
  const stub = express();
  stub.use(express.json());
  stub.post("/oauth/token", (req, res) => {
    exchanged = req.body;
    const issuedFor = { good: APP, "good-here": SITE_LOGIN }[req.body.code];
    if (issuedFor === undefined || req.body.redirect_uri !== issuedFor) {
      return res.status(400).json({ error: "invalid_grant" });
    }
    res.json({ access_token: "wca-token" });
  });
  stub.get("/api/v0/me", (req, res) => {
    if (req.headers.authorization !== "Bearer wca-token") return res.status(401).json({});
    res.json({ me: { id: 7, name: "Ada", wca_id: "2025ADAA01" } });
  });
  wca = await listen(stub);

  // Read once when the module loads, so these have to be set before the require.
  process.env.JWT_SECRET = SECRET;
  process.env.WCA_ORIGIN = addressOf(wca);
  process.env.SERVICE_TOKEN = "test-service-token";
  const { createWrappedApp } = require("../dist/wrapped/endpoint");
  const { ensureAuthenticated, loginWithWca } = require("../dist/wca_oauth");
  const pool = { query: async () => [[{ data: "{}", value: null }]] };
  const app = express();
  app.use("/api/wrapped", createWrappedApp(pool));
  app.post("/auth/wca/login", express.json(), loginWithWca);
  app.get("/api/other", ensureAuthenticated, (_req, res) => res.json({}));
  server = await listen(app);
  base = addressOf(server);
});

after(() => {
  for (const started of [server, wca]) {
    started.closeAllConnections();
    started.close();
  }
});

function logIn(path, body) {
  return fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...SITE },
    body: JSON.stringify(body),
  });
}

async function statusWith(path, token) {
  const headers = token === undefined ? {} : { Authorization: `Bearer ${token}` };
  return (await fetch(base + path, { headers })).status;
}

const YEAR = "/api/wrapped/2025ADAA01/2026";

test("a login on the wrapped page opens the wrapped data and nothing else", async () => {
  const response = await logIn("/api/wrapped/login", { code: "good", redirectUri: APP });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(exchanged.grant_type, "authorization_code");
  const { token, userInfo } = await response.json();
  assert.equal(userInfo.wcaId, "2025ADAA01");
  const { exp, iat } = jwt.verify(token, SECRET);
  assert.equal(exp - iat, 7 * 24 * 60 * 60);

  assert.equal(await statusWith(YEAR, token), 200);
  assert.equal(await statusWith("/api/other", token), 401);
});

test("a login on this site opens everything but the wrapped data", async () => {
  const response = await logIn("/auth/wca/login", {
    code: "good-here",
    redirectUri: SITE_LOGIN,
  });
  const { token } = await response.json();
  assert.equal(await statusWith("/api/other", token), 200);
  assert.equal(await statusWith(YEAR, token), 401);
});

test("a code issued for the wrapped page buys no session for this site", async () => {
  exchanged = null;
  for (const redirectUri of [APP, `${APP}?next=/auth/login`, "/auth/login", [SITE_LOGIN]]) {
    const response = await logIn("/auth/wca/login", { code: "good", redirectUri });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).token, undefined);
  }
  assert.equal(exchanged, null);
});

test("a year is refused without a session of the wrapped page", async () => {
  const sign = (secret, options) => jwt.sign({ wcaUserId: 7 }, secret, options);
  assert.equal(await statusWith(YEAR, undefined), 401);
  assert.equal(await statusWith(YEAR, "test-service-token"), 401);
  assert.equal(await statusWith(YEAR, sign("another-secret", { audience: "wrapped" })), 401);
  assert.equal(await statusWith(YEAR, sign(SECRET, { audience: "wrapped", expiresIn: -1 })), 401);
});

test("the page can read why it was refused, and may send the header with the session", async () => {
  const refused = await fetch(base + YEAR, { headers: SITE });
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("access-control-allow-origin"), "*");
  const preflight = await fetch(base + YEAR, {
    method: "OPTIONS",
    headers: {
      ...SITE,
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "authorization",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-headers"), "authorization");
});

test("no session comes out of a login the WCA refuses", async () => {
  const wrongCode = await logIn("/api/wrapped/login", { code: "bad", redirectUri: APP });
  assert.equal(wrongCode.status, 500);
  assert.equal((await wrongCode.json()).token, undefined);
  assert.equal((await logIn("/api/wrapped/login", { code: "good" })).status, 400);
});

test("a login without a body is malformed, not a server error", async () => {
  for (const path of ["/api/wrapped/login", "/auth/wca/login"]) {
    const response = await fetch(base + path, { method: "POST", headers: SITE });
    assert.equal(response.status, 400, path);
  }
});
