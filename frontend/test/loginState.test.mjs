import assert from "node:assert/strict";
import test from "node:test";
import { consumeLogin, startLogin } from "../src/utils/loginState.ts";

function tab() {
  const data = new Map();
  return {
    setItem: (key, value) => data.set(key, value),
    getItem: (key) => data.get(key) ?? null,
    removeItem: (key) => data.delete(key),
  };
}

const page = new URL("https://example.test/?query=SELECT%201");
const callback = (params) => new URL("/auth/login?" + params, page);

test("the originating tab can redeem the callback once and return to the shared query", () => {
  const storage = tab();
  const state = startLogin(storage, page);
  assert.ok(state);
  const url = callback(`code=ok&state=${state}`);
  assert.equal(consumeLogin(tab(), url), null);
  assert.deepEqual(consumeLogin(storage, url), { code: "ok", returnPath: "/?query=SELECT%201", remember: false });
  assert.equal(consumeLogin(storage, url), null);
});

test("only the exact callback path and a single matching state are accepted", () => {
  const storage = tab();
  const state = startLogin(storage, page);
  for (const path of ["/", "/auth/login/", "/auth/login/extra", "/person"]) {
    assert.equal(consumeLogin(storage, new URL(`${path}?state=${state}&code=ok`, page)), null);
  }
  for (const params of ["code=ok", "code=ok&state=", "code=ok&state=wrong", `code=ok&state=${state}&state=x`]) {
    assert.equal(consumeLogin(storage, callback(params)), null);
  }
});

test("a new login supersedes both the old state and its return path", () => {
  const storage = tab();
  const old = startLogin(storage, page);
  const fresh = startLogin(storage, new URL("/compare?tab=events", page));
  assert.notEqual(fresh, old);
  assert.equal(consumeLogin(storage, callback(`code=ok&state=${old}`)), null);
  assert.equal(consumeLogin(storage, callback(`code=ok&state=${fresh}`)).returnPath, "/compare?tab=events");
});

test("a cancelled or malformed response consumes its state without returning a code", () => {
  const storage = tab();
  for (const params of ["", "code=", "code=a&code=b", "error=access_denied&code=ok"]) {
    const state = startLogin(storage, page);
    assert.equal(consumeLogin(storage, callback(`state=${state}&${params}`)), null);
    assert.equal(consumeLogin(storage, callback(`state=${state}&code=ok`)), null);
  }
});

test("remembering a device is an explicit choice for just this login attempt", () => {
  const storage = tab();
  for (const remember of [true, undefined, false, "true"]) {
    const state = startLogin(storage, page, remember);
    const login = consumeLogin(storage, callback(`code=ok&state=${state}`));
    assert.equal(login.remember, remember === true);
  }
});
