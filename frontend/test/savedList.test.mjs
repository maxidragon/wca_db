import assert from "node:assert/strict";
import test from "node:test";
import { readSavedList, writeSavedList } from "../src/utils/savedList.ts";

function browser() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

for (const [field, key, value] of [
  ["query", "localQueries", "SELECT 12"],
  ["params", "savedQualificationViews", "mode=custom&region=World"],
]) {
  const mine = { name: "Mine", [field]: value };
  const old = { name: "Older", [field]: value };

  test(`${key} keeps accounts separate and rejects stale writes from another tab`, () => {
    const storage = browser();
    const first = readSavedList(storage, field, 41);
    const second = readSavedList(storage, field, 42);
    const updated = writeSavedList(storage, first, 41, [mine]);
    assert.deepEqual(readSavedList(storage, field, 42).items, []);
    assert.throws(() => writeSavedList(storage, first, 41, []));
    assert.throws(() => writeSavedList(storage, updated, 42, []));
    assert.throws(() => writeSavedList(storage, updated, null, []));
    writeSavedList(storage, second, 42, [old]);
    assert.deepEqual(readSavedList(storage, field, 41).items, [mine]);
    assert.deepEqual(readSavedList(storage, field, 42).items, [old]);
    assert.equal(storage.getItem(key), null);
  });

  test(`${key} appends older items only on explicit import by the same account`, () => {
    const storage = browser();
    storage.setItem(key, JSON.stringify([old]));
    const list = readSavedList(storage, field, 41);
    assert.deepEqual(list.items, []);
    assert.equal(list.hasLegacy, true);
    const saved = writeSavedList(storage, list, 41, [mine]);
    assert.throws(() => writeSavedList(storage, saved, 42, "import"));
    assert.equal(storage.getItem(key), JSON.stringify([old]));
    const imported = writeSavedList(storage, saved, 41, "import");
    assert.deepEqual(imported.items, [mine, old]);
    assert.equal(imported.hasLegacy, false);
    assert.equal(storage.getItem(key), null);
    assert.deepEqual(readSavedList(storage, field, 42).items, []);
    assert.deepEqual(readSavedList(storage, field, 41).items, [mine, old]);
  });

  test(`${key} preserves the original when storage is full or entries are malformed`, () => {
    const storage = browser();
    storage.setItem(key, JSON.stringify([old]));
    const list = readSavedList(storage, field, 41);
    const full = { ...storage, setItem() { throw new Error("Quota exceeded"); } };
    assert.throws(() => writeSavedList(full, list, 41, "import"));
    assert.equal(storage.getItem(key), JSON.stringify([old]));
    for (const raw of ["{", "null", "[{}]"]) {
      storage.setItem(key, raw);
      assert.throws(() => writeSavedList(storage, list, 41, "import"));
      assert.equal(storage.getItem(key), raw);
      assert.equal(storage.getItem(key + ":41"), null);
      storage.setItem(key + ":41", raw);
      assert.equal(readSavedList(storage, field, 41), null);
      storage.removeItem(key + ":41");
    }
  });
}

test("there is no shared fallback for an unknown account", () => {
  const storage = browser();
  for (const id of [null, undefined, "", 0, "41", -1, 1.5, NaN]) {
    assert.equal(readSavedList(storage, "query", id), null);
    assert.equal(readSavedList(storage, "params", id), null);
  }
});
