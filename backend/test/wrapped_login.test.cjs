const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

const SECRET = "test-jwt-secret";
const APP = "https://wrapped.example/app/";
const SITE_LOGIN = "https://main.example/auth/login";
const WEB = { Origin: "https://main.example", "X-WCA-DB": "browser" };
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
  process.env.FRONTEND_ORIGIN = WEB.Origin;
  process.env.JWT_SECRET = SECRET;
  process.env.WCA_ORIGIN = addressOf(wca);
  process.env.SERVICE_TOKEN = "test-service-token";
  const { createWrappedApp } = require("../dist/wrapped/endpoint");
  const { ensureAuthenticated, webAuth } = require("../dist/wca_oauth");
  const pool = { query: async () => [[{ data: "{}", value: null }]] };
  const app = express();
  app.use("/api/wrapped", createWrappedApp(pool));
  app.use("/auth", express.json(), webAuth);
  app.all("/api/other", ensureAuthenticated, (_req, res) => res.json({}));
  server = await listen(app);
  base = addressOf(server);
});

after(() => {
  for (const started of [server, wca]) {
    started.closeAllConnections();
    started.close();
  }
});

function logIn(path, body, headers = path.startsWith("/auth/") ? WEB : SITE) {
  return fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function statusWith(path, token) {
  const headers = token === undefined ? {} : { Authorization: `Bearer ${token}` };
  return (await fetch(base + path, { headers })).status;
}

const YEAR = "/api/wrapped/2025ADAA01/2026";

test("a login on the wrapped page opens nothing on this site", async () => {
  const response = await logIn("/api/wrapped/login", { code: "good", redirectUri: APP });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(exchanged.grant_type, "authorization_code");
  const { token, userInfo } = await response.json();
  assert.equal(userInfo.wcaId, "2025ADAA01");
  const { exp, iat } = jwt.verify(token, SECRET);
  assert.equal(exp - iat, 7 * 24 * 60 * 60);

  assert.equal(await statusWith("/api/other", token), 401);
});

const login = { code: "good-here", redirectUri: SITE_LOGIN };

function cookieFor(response) {
  return response.headers.get("set-cookie").split(";")[0];
}

test("site login and refresh keep the seven-day JWT out of JSON", async () => {
  const response = await logIn("/auth/wca/login", login);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const header = response.headers.get("set-cookie");
  assert.match(header, /^__Secure-wca_db_session=/);
  for (const attr of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/server"]) {
    assert.ok(header.split("; ").includes(attr), attr);
  }
  assert.doesNotMatch(header, /Domain=|Max-Age=|Expires=/i);
  const cookie = cookieFor(response);
  const { exp, iat } = jwt.verify(cookie.split("=")[1], SECRET);
  assert.equal(exp - iat, 604800);
  const profile = { userInfo: { wcaUserId: 7, wcaId: "2025ADAA01", username: "Ada", roles: [] } };
  assert.deepEqual(await response.json(), profile);
  const headers = { "X-WCA-DB": "browser", Cookie: "other=1; " + cookie };
  const refresh = await fetch(base + "/auth/session", { headers });
  assert.equal(refresh.headers.get("cache-control"), "private, no-store");
  assert.equal(refresh.headers.get("set-cookie"), null);
  assert.deepEqual(await refresh.json(), profile);
  for (const method of ["GET", "POST"]) {
    const api = await fetch(base + "/api/other", { method, headers: { ...headers, ...WEB } });
    assert.equal(api.status, 200);
    assert.equal(api.headers.get("cache-control"), "private, no-store");
  }
});

test("protected responses are private and non-storable even when authentication fails", async () => {
  const user = jwt.sign({ wcaUserId: 7 }, SECRET);
  for (const [method, token, status] of [
    ["GET", user, 200],
    ["POST", user, 200],
    ["GET", process.env.SERVICE_TOKEN, 200],
    ["POST", process.env.SERVICE_TOKEN, 403],
    ["GET", "invalid", 401],
    ["GET", undefined, 401],
  ]) {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const response = await fetch(base + "/api/other", { method, headers });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
});

test("only explicit opt-in persists the site cookie for seven days", async () => {
  for (const remember of [false, null, "true", 1, true]) {
    const response = await logIn("/auth/wca/login", { ...login, remember });
    const header = response.headers.get("set-cookie");
    if (remember === true) {
      assert.match(header, /; Max-Age=604800;/);
      assert.match(header, /; Expires=/);
    } else {
      assert.doesNotMatch(header, /Max-Age=|Expires=/i);
    }
  }
});

test("site login, cookie writes and logout reject untrusted browser requests", async () => {
  const cookie = cookieFor(await logIn("/auth/wca/login", login));
  exchanged = null;
  for (const headers of [{}, { ...WEB, ...SITE }, { ...WEB, Origin: "null" }, { Origin: WEB.Origin }, { "X-WCA-DB": "browser" }]) {
    for (const path of ["/auth/wca/login", "/auth/logout", "/api/other"]) {
      const response = await logIn(path, login, { ...headers, Cookie: cookie });
      assert.equal(response.status, 403, path);
      assert.equal(response.headers.get("set-cookie"), null);
    }
  }
  assert.equal(exchanged, null);
  assert.equal((await fetch(base + "/api/other", { headers: { Cookie: cookie } })).status, 403);
});

test("logout clears even a stale cookie with matching attributes", async () => {
  const response = await logIn("/auth/logout", {}, { ...WEB, Cookie: "__Secure-wca_db_session=expired" });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const header = response.headers.get("set-cookie");
  assert.match(header, /^__Secure-wca_db_session=; Path=\/server; Expires=Thu, 01 Jan 1970/);
  assert.match(header, /; HttpOnly; Secure; SameSite=Lax/);
});

test("a service token, a Wrapped token or an expired session cannot act as a browser session", async () => {
  const expired = jwt.sign({ wcaUserId: 7 }, SECRET, { expiresIn: -1 });
  const wrapped = jwt.sign({ wcaUserId: 7 }, SECRET, { audience: "wrapped" });
  for (const token of ["", expired, wrapped, process.env.SERVICE_TOKEN]) {
    const headers = { ...WEB, Cookie: "__Secure-wca_db_session=" + token };
    for (const path of ["/api/other", "/auth/session"]) {
      assert.equal((await fetch(base + path, { headers })).status, 401);
    }
  }
  const cookie = cookieFor(await logIn("/auth/wca/login", login));
  const service = { ...WEB, Authorization: "Bearer " + process.env.SERVICE_TOKEN };
  assert.equal((await fetch(base + "/auth/session", { headers: service })).status, 401);
  assert.equal((await logIn("/api/other", {}, { ...service, Cookie: cookie })).status, 403);
  assert.equal((await logIn("/api/other", {}, { ...WEB, Authorization: "Bearer invalid", Cookie: cookie })).status, 401);
});

test("only explicit loopback development allows a non-Secure site cookie", () => {
  const { webSessionSettings } = require("../dist/web_session");
  const dev = webSessionSettings(true);
  assert.equal(dev.options.secure, false);
  assert.equal(dev.options.path, "/");
  assert.equal(dev.frontendOrigin, "http://localhost:5173");
  for (const settings of [
    webSessionSettings(false), webSessionSettings(false, "*"),
    webSessionSettings(false, "http://localhost:5173"), webSessionSettings(true, "http://other.example"),
  ]) {
    assert.notEqual(settings.name, dev.name);
    assert.equal(settings.options.secure, true);
    assert.equal(settings.options.path, "/server");
    assert.equal(settings.frontendOrigin, false);
  }
});

test("the site only exchanges codes with its exact origin and callback path", async () => {
  exchanged = null;
  for (const redirectUri of [
    APP, "https://wrapped.example/auth/login", `${APP}?next=/auth/login`, "/auth/login",
    [SITE_LOGIN], SITE_LOGIN + "?next=other", SITE_LOGIN + "#other", SITE_LOGIN + "/",
  ]) {
    const response = await logIn("/auth/wca/login", { ...login, redirectUri });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal((await response.json()).token, undefined);
  }
  assert.equal(exchanged, null);
});

test("a year opens without a login, and whatever token comes with it", async () => {
  assert.equal(await statusWith(YEAR, undefined), 200);
  const expired = jwt.sign({ wcaUserId: 7 }, SECRET, { audience: "wrapped", expiresIn: -1 });
  assert.equal(await statusWith(YEAR, expired), 200);
});

test("a page that still sends a session with the request may do so", async () => {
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
  const siteError = await logIn("/auth/wca/login", { ...login, code: "bad" });
  assert.equal(siteError.status, 500);
  assert.equal(siteError.headers.get("set-cookie"), null);
  assert.deepEqual(await siteError.json(), { message: "Error logging in with WCA" });
  const wrongCode = await logIn("/api/wrapped/login", { code: "bad", redirectUri: APP });
  assert.equal(wrongCode.status, 500);
  assert.equal((await wrongCode.json()).token, undefined);
  assert.equal((await logIn("/api/wrapped/login", { code: "good" })).status, 400);
});

test("a login without a body is malformed, not a server error", async () => {
  for (const path of ["/api/wrapped/login", "/auth/wca/login"]) {
    const response = await fetch(base + path, { method: "POST", headers: path.startsWith("/auth/") ? WEB : SITE });
    assert.equal(response.status, 400, path);
  }
});
