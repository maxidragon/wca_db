const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  barrierBroken,
  bestAttemptBias,
  bestRollingAverage,
  longestRun,
  sampleIndices,
  solvesUnderBarrier,
  timeTaken,
  weekNumber,
} = require("../dist/wrapped/stats");
const { totalsOf } = require("../dist/wrapped/solves");

test("the time an attempt took is read out of a Multi-Blind result", () => {
  assert.equal(timeTaken("333", 1234), 1234);
  assert.equal(timeTaken("333mbf", 890327202), 327200, "10/12 in 54:32");
  assert.equal(timeTaken("333mbf", 970360000), 360000, "2/2 in an hour");
  assert.equal(timeTaken("333mbf", 979999900), null, "2/2 in an unknown time");
  assert.equal(timeTaken("333fm", 25), null);
});

test("the time spent solving adds up solves and Multi-Blind attempts", () => {
  const input = { events: ["333", "333mbf", "333fm"], results: {} };
  const solves = new Map([
    [0, [{ value: 1000 }, { value: -1 }]],
    [1, [{ value: 890327202 }, { value: 979999900 }, { value: -1 }]],
    [2, [{ value: 25 }]],
  ]);
  const totals = totalsOf(input, { rows: [], solves });
  assert.deepEqual([totals.solves, totals.dnfs, totals.time], [6, 2, 328200]);
});

test("a barrier is broken by the first time under a round number", () => {
  assert.equal(barrierBroken(1003, 998), 1000);
  assert.equal(barrierBroken(1050, 1000), null, "10.00 is not under 10");
  assert.equal(barrierBroken(998, 950), null, "was under 10 already");
  assert.equal(barrierBroken(6100, 5950), 6000);
  assert.equal(barrierBroken(2083, 2000), null, "was under 21 already");
  assert.equal(barrierBroken(6590, 6000), null, "above a minute only every 10 s counts");
  assert.equal(barrierBroken(null, 950), null, "nothing to break in a first result");
});

test("an average of 12 drops the best and the worst, and holds one DNF at most", () => {
  const ten = Array(10).fill(1000);
  assert.deepEqual(bestRollingAverage([500, ...ten, -1], 12), { value: 1000, start: 0 });
  assert.equal(bestRollingAverage([-1, ...ten, -1], 12), null);
  assert.equal(bestRollingAverage(ten, 12), null, "too few solves");
  assert.deepEqual(bestRollingAverage([2000, 2000, 2000, ...ten, 900, 900], 12), {
    value: 990,
    start: 3,
  });
});

test("solves under a barrier need five of them and count DNFs in the total", () => {
  assert.equal(solvesUnderBarrier([900, 900, 900, 900, -1], []), null);
  assert.deepEqual(solvesUnderBarrier([900, 910, 920, 930, 999, 1000, -1], [950, 1200]), {
    limit: 1000,
    count: 5,
    of: 7,
    last_year_count: 1,
    last_year_of: 2,
  });
});

test("a favourite attempt is only reported when chance does not explain it", () => {
  assert.equal(bestAttemptBias([9, 0, 0, 0, 0]), null, "too few rounds");
  assert.equal(bestAttemptBias([5, 4, 6, 5, 5]), null);
  assert.deepEqual(bestAttemptBias([15, 3, 4, 4, 4]), [15, 3, 4, 4, 4]);
});

test("the longest run is the first of the longest ones", () => {
  assert.deepEqual(longestRun([1, 0, 2, 1, 0, 1, 3]), { first: 2, last: 3 });
  assert.equal(longestRun([0, 0]), null);
});

test("a sample keeps the required indices and the limit", () => {
  assert.deepEqual(sampleIndices(3, 5, [1]), [0, 1, 2]);
  const sample = sampleIndices(1000, 200, [777, 999]);
  assert.ok(sample.length <= 200);
  assert.ok(sample.includes(777) && sample.includes(999));
  assert.deepEqual(sample, [...sample].sort((a, b) => a - b));
});

test("weeks run from Monday to Sunday", () => {
  assert.equal(weekNumber("2026-01-05"), weekNumber("2026-01-11"));
  assert.notEqual(weekNumber("2026-01-11"), weekNumber("2026-01-12"));
});
