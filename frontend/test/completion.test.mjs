import assert from "node:assert/strict";
import test from "node:test";
import { complete } from "../src/pages/QueryPage/completion.ts";

const table = (columns) => ({
  columns: columns.split(" ").map((name) => ({ name, type: name.endsWith("id") ? "varchar" : "int" })),
});
const schema = {
  archive: table("id body"),
  competitions: table("id name country_id start_date"),
  countries: table("id iso2 name"),
  events: table("id name format rank"),
  persons: table("id wca_id name country_id"),
  results: table("id person_id competition_id event_id best average"),
  ranks_single: table("person_id event_id best world_rank"),
  odd: table("condition plain"),
};

/** Completes at the `|`. */
function at(sql, kind) {
  const offset = sql.indexOf("|");
  const { items, ...range } = complete(sql.replace("|", ""), offset, schema);
  const picked = kind ? items.filter((item) => item.kind === kind) : items;
  return { range, items: picked, labels: picked.map((item) => item.label) };
}
const columns = (sql) => at(sql, "column").labels;
const RESULTS = ["id", "person_id", "competition_id", "event_id", "best", "average"];

test("columns come only from the tables of the query, wherever the cursor is", () => {
  for (const sql of [
    "SELECT | FROM results",
    "SELECT be| FROM results",
    "SELECT best, | FROM results",
    "SELECT COUNT(|) FROM results",
    "SELECT COUNT(| FROM results",
    "SELECT * FROM results WHERE |",
    "SELECT * FROM results WHERE best > 0 AND |",
    "select * from results where best = |",
    "SELECT * FROM results ORDER BY |",
    "SELECT * FROM results GROUP BY event_id, |",
    "SELECT 1 FROM persons; SELECT | FROM results; SELECT 1 FROM events",
    "SELECT name FROM persons UNION SELECT | FROM results",
    "SELECT | FROM results -- JOIN persons",
    "SELECT | FROM RESULTS",
  ]) assert.deepEqual(columns(sql), RESULTS, sql);
});

test("before a FROM every column is listed once", () => {
  const { items } = at("SELECT |", "column");
  assert.equal(items.filter((item) => item.label === "name").length, 1);
  assert.equal(items.find((item) => item.label === "name").detail, "4 tables");
  assert.equal(items.find((item) => item.label === "wca_id").detail, "persons");
});

test("a dot lists that table's columns and nothing else", () => {
  for (const sql of [
    "SELECT r.| FROM results r JOIN persons p ON p.wca_id = r.person_id",
    "SELECT r.be| FROM results AS r",
    "SELECT R.| FROM results r",
    "SELECT r.|\nFROM results r",
    "SELECT results.|",
    "SELECT * FROM persons p JOIN results r ON r.|",
    "SELECT * FROM persons p WHERE EXISTS (SELECT 1 FROM results r WHERE r.| = p.wca_id)",
  ]) assert.deepEqual(at(sql).labels, RESULTS, sql);
  assert.deepEqual(at("SELECT x.| FROM results r").labels, []);
  assert.deepEqual(at("SELECT 1.| FROM results r").labels, []);
});

test("a column two tables share is written with its table", () => {
  const { items } = at("SELECT | FROM results r JOIN persons p ON p.wca_id = r.person_id", "column");
  const inserts = items.map((item) => item.insertText);
  assert.ok(inserts.includes("r.id") && inserts.includes("p.id") && !inserts.includes("id"));
  assert.ok(inserts.includes("wca_id") && inserts.includes("best"));
});

test("table names stay available while one is typed", () => {
  for (const sql of ["SELECT * FROM |", "SELECT * FROM res|", "SELECT * FROM results, |", "DESCRIBE |"]) {
    const { labels } = at(sql, "table");
    assert.equal(labels.length, Object.keys(schema).length, sql);
    assert.equal(labels[0], "results", sql);
  }
  assert.deepEqual(columns("SELECT * FROM |"), []);
});

test("a join puts related tables first and writes the condition", () => {
  const { labels } = at("SELECT * FROM persons p JOIN |", "table");
  assert.ok(labels.indexOf("countries") < labels.indexOf("events"));
  assert.ok(labels.indexOf("results") < labels.indexOf("archive"));
  assert.deepEqual(at("SELECT * FROM results r JOIN persons p ON |", "join").labels, ["p.wca_id = r.person_id"]);
  assert.deepEqual(
    at("SELECT * FROM results JOIN competitions c ON c.id = results.competition_id JOIN countries ON | WHERE best > 0", "join").labels,
    ["countries.id = c.country_id"]
  );
  assert.deepEqual(
    at("SELECT * FROM results r JOIN ranks_single s ON |", "join").labels,
    ["s.person_id = r.person_id", "s.event_id = r.event_id"]
  );
  assert.deepEqual(columns("SELECT * FROM results JOIN ranks_single USING (|)"), ["person_id", "event_id", "best"]);
});

test("subqueries and CTEs offer the columns they select", () => {
  assert.deepEqual(
    at("SELECT t.| FROM (SELECT person_id, MIN(r.best) AS pb, COUNT(*) solves, r.event_id FROM results r) t").labels,
    ["person_id", "pb", "solves", "event_id"]
  );
  assert.deepEqual(columns("WITH a AS (SELECT * FROM events), b AS (SELECT a.*, 1 AS one FROM a) SELECT | FROM b"),
    ["id", "name", "format", "rank", "one"]);
  assert.deepEqual(columns("WITH a (x, y) AS (SELECT id, name FROM events) SELECT | FROM a"), ["x", "y"]);
  assert.deepEqual(columns("WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n) SELECT | FROM n"), ["i"]);
  assert.deepEqual(columns("WITH RECURSIVE n AS (SELECT * FROM n) SELECT | FROM n"), []);
  assert.equal(at("WITH a AS (SELECT 1 AS x) SELECT * FROM |", "table").labels[0], "a");
  assert.deepEqual(columns("WITH a AS (SELECT | FROM results) SELECT * FROM a"), RESULTS);
  assert.deepEqual(columns("SELECT * FROM persons WHERE wca_id IN (SELECT | FROM results"), RESULTS);
});

test("only a subquery in an expression sees the outer tables", () => {
  assert.ok(at("SELECT * FROM persons p WHERE EXISTS (SELECT 1 FROM results WHERE |)", "alias").labels.includes("p"));
  assert.deepEqual(at("SELECT * FROM persons p JOIN (SELECT 1 FROM results WHERE |) x", "alias").labels, []);
});

test("SELECT aliases are offered where they can be used", () => {
  const list = "SELECT event_id, COUNT(*) AS total FROM results GROUP BY event_id ";
  assert.deepEqual(at(list + "ORDER BY |", "alias").labels, ["total"]);
  assert.deepEqual(at(list + "HAVING |", "alias").labels, ["total"]);
  assert.deepEqual(at("SELECT COUNT(*) AS total FROM results WHERE |", "alias").labels, []);
});

test("keywords fit their place", () => {
  const starts = (sql, expected) => {
    const { items } = at(sql);
    assert.ok(items.length && items.every((item) => item.kind === "keyword"), sql);
    assert.ok(items.some((item) => item.label === expected), sql);
  };
  starts("|", "SELECT");
  starts("SELECT * |", "FROM");
  starts("SELECT * FROM results |", "WHERE");
  starts("SELECT * FROM results WH|", "WHERE");
  starts("SELECT * FROM results r JOIN persons p |", "ON");
  starts("SELECT * FROM results WHERE best > 0 |", "AND");
  starts("SELECT * FROM results GROUP |", "BY");
  starts("SELECT * FROM results ORDER BY best |", "DESC");
  starts("SELECT * FROM results WHERE best IS |", "NULL");
  starts("WITH a AS (SELECT 1) |", "SELECT");
});

test("nothing is offered in strings, comments, parameters, new names and limits", () => {
  for (const sql of [
    "SELECT * FROM results WHERE event_id = '|'",
    "SELECT * FROM results WHERE event_id = '33|",
    "SELECT * FROM results WHERE event_id = 'it''s |'",
    "SELECT * -- |",
    "SELECT /* | */ 1 FROM results",
    "SELECT * FROM results WHERE person_id = :wca|",
    "SELECT best AS | FROM results",
    "SELECT * FROM results LIMIT |",
    "SELECT * FROM results WHERE best > 10|",
  ]) assert.deepEqual(at(sql).labels, [], sql);
});

test("names that need backticks get them, and typed ones are replaced", () => {
  assert.deepEqual(at("SELECT | FROM odd", "column").items.map((i) => i.insertText), ["`condition`", "plain"]);
  const { range, items } = at("SELECT `pl|` FROM odd");
  assert.deepEqual(range, { start: 7, end: 11 });
  assert.deepEqual(items.map((i) => i.insertText), ["`condition`", "`plain`"]);
});

test("event, round type and format IDs are offered where they are compared", () => {
  const lookups = {
    ...schema,
    results: table("id person_id event_id round_type_id best"),
    events: { ...schema.events, values: [{ id: "333", name: "3x3x3 Cube" }, { id: "333bf", name: "3x3x3 Blindfolded" }] },
    round_types: { ...table("id name"), values: [{ id: "f", name: "Final" }] },
  };
  const values = (sql) => {
    const offset = sql.indexOf("|");
    const text = sql.replace("|", "");
    const { start, end, items } = complete(text, offset, lookups);
    const picked = items.filter((item) => item.kind === "value");
    return { items, applied: picked.map((item) => text.slice(0, start) + item.insertText + text.slice(end)) };
  };
  const from = "SELECT * FROM results r WHERE ";
  for (const [typed, expected] of [
    ["event_id = '|'", "event_id = '333'"],
    ["event_id = '33|'", "event_id = '333'"],
    ["event_id = '3|33bf'", "event_id = '333'"],
    ["event_id = '|", "event_id = '333'"],
    ["event_id = '|\nORDER BY best", "event_id = '333'\nORDER BY best"],
    ['r.event_id != "|"', 'r.event_id != "333"'],
    ["event_id = |", "event_id = '333'"],
    ["event_id = 33|", "event_id = '333'"],
    ["event_id = 333b|", "event_id = '333'"],
    ["event_id IN ('|')", "event_id IN ('333')"],
    ["event_id NOT IN ('222', '|')", "event_id NOT IN ('222', '333')"],
    ["event_id IN ('222', |)", "event_id IN ('222', '333')"],
    ["round_type_id = '|'", "round_type_id = 'f'"],
  ]) assert.equal(values(from + typed).applied[0], from + expected, typed);
  assert.equal(values("SELECT * FROM events e WHERE e.id = '|'").applied.length, 2);
  assert.equal(values("SELECT * FROM events WHERE id = '|'").applied.length, 2);
  assert.equal(values(from + "event_id = 'blind|'").items[1].filterText, "333bf 3x3x3 Blindfolded");
  // A join condition wants a column first.
  assert.equal(values("SELECT * FROM events e JOIN results r ON e.id = |").items[0].kind, "column");

  for (const sql of [
    from + "person_id = '|'",
    from + "id = '|'",
    from + "best = 33|",
    from + "event_id = '333'|",
    from + "event_id = :event|",
    from + "event_id = 'a;|'",
    from + "r.best IN (event_id, '|')",
    "SELECT '|'",
    "'|'",
    "DESCRIBE '|'",
    "SELECT 1 -- event_id = '|'",
  ]) assert.deepEqual(values(sql).items, [], sql);
});

test("any cursor position in unfinished SQL is handled", () => {
  const sql = "WITH a (x) AS (SELECT r.`best` FROM results r, (SELECT 1) t) SELECT a.*, CASE WHEN x IN (1, 2) THEN 'b' END /* c */ FROM a LEFT JOIN persons p ON (p.id = a.x) UNION SELECT 1 ORDER BY 1 LIMIT 5; DESC events";
  for (let end = 0; end <= sql.length; end++) {
    for (let start = 0; start <= end; start += 7) complete(sql.slice(start, end), end - start, schema);
    complete(sql, end, schema);
  }
});
