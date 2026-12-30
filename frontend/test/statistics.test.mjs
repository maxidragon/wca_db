import assert from "node:assert/strict";
import test from "node:test";
import { STATISTICS } from "../../backend/src/statistics_catalog.ts";
import {
  eventSummary,
  matchingEvents,
  statisticGroups,
} from "../src/pages/StatisticsPage/choices.ts";

const ids = (groups) =>
  groups.flatMap((group) => group.items.map((item) => item.id));

test("each catalog entry has a topic and question, sorted by category and name", () => {
  const groups = statisticGroups(STATISTICS, "");
  assert.deepEqual(ids(groups).sort(), STATISTICS.map((s) => s.id).sort());
  assert.deepEqual(
    groups.map((g) => g.title),
    [
      "Attendance",
      "Milestones",
      "Podiums & places",
      "Rankings",
      "Records",
      "Solves",
    ],
  );
  for (const { items } of groups) {
    assert.ok(items.every((item) => item.question));
    const names = items.map((item) => item.name);
    assert.deepEqual(
      names,
      names.toSorted((a, b) => a.localeCompare(b, "en")),
    );
  }
});

test("statistic search combines category, title and question words in any order", () => {
  assert.deepEqual(
    ids(statisticGroups(STATISTICS, "  PAIR   together attendance ")),
    ["most-competitions-together"],
  );
  assert.deepEqual(ids(statisticGroups(STATISTICS, "no such statistic")), []);
  const future = [{ id: "new-statistic", name: "New statistic" }];
  assert.deepEqual(ids(statisticGroups(future, "new")), ["new-statistic"]);
  assert.deepEqual(ids(statisticGroups(future, "podium")), []);
});

const events = [
  { id: "333", name: "3×3×3 Cube" },
  { id: "333bf", name: "3×3×3 Blindfolded" },
  { id: "clock", name: "Clock" },
];
test("event search accepts event IDs and both ways to type the multiplication sign", () => {
  assert.deepEqual(matchingEvents(events, "3 x 3"), events.slice(0, 2));
  assert.deepEqual(matchingEvents(events, "3×3×3 BLIND"), [events[1]]);
  assert.deepEqual(matchingEvents(events, "333BF"), [events[1]]);
  assert.deepEqual(matchingEvents(events, "missing"), []);
});
test("event summary distinguishes all events, compact names and long selections", () => {
  assert.equal(eventSummary(events, []), "All events");
  assert.equal(eventSummary(events, ["333bf"]), "3×3×3 Blindfolded");
  assert.equal(eventSummary(events, ["333", "clock"]), "3×3, Clock");
  assert.equal(
    eventSummary(events, ["333", "clock", "333bf"]),
    "3 events selected",
  );
});
