const { test } = require("node:test");
const assert = require("node:assert/strict");
const { attendeesOf, createPeople } = require("../dist/wrapped/people");

const EVENTS = ["333", "222", "444"];

/**
 * Three competitions with a final in each of three events, where `orders[event]` lists the people
 * from first to last. Person 0 is the one whose year is looked at.
 */
function inputOf(orders) {
  const rounds = [];
  const round = [];
  const person = [];
  const pos = [];
  for (const competition of [0, 1, 2]) {
    orders.forEach((order, event) => {
      const start = person.length;
      order.forEach((who, index) => {
        round.push(rounds.length);
        person.push(who);
        pos.push(index + 1);
      });
      rounds.push({ competition, event, format: "a", isFinal: true, start, end: person.length });
    });
  }
  const people = orders[0].map((_, index) => ({ id: `2026TEST0${index}`, name: `P${index}` }));
  return {
    events: EVENTS,
    people,
    competitions: [0, 1, 2].map(() => ({ point: { lat: 50, lon: 20 } })),
    careers: {
      earlierCompetitions: { start: new Int32Array(people.length + 1), items: new Int32Array(0) },
    },
    results: { rounds, round, person, pos, finalPlace: pos },
  };
}

function peopleOf(orders) {
  const input = inputOf(orders);
  const rows = input.results.person.flatMap((who, row) => (who === 0 ? [row] : []));
  return createPeople(input, attendeesOf(input))(0, [0, 1, 2], Int32Array.from(rows));
}

test("five people at most, of those met most often and of those who are the hardest", () => {
  // Behind everybody in two events of three, and behind 1 and 2 in the third one too.
  const { together, hardest, rivals } = peopleOf([
    [1, 2, 3, 4, 5, 6, 7, 0],
    [1, 2, 3, 4, 5, 6, 7, 0],
    [1, 2, 0, 3, 4, 5, 6, 7],
  ]);
  assert.deepEqual(together.map(({ name }) => name), ["P1", "P2", "P3", "P4", "P5"]);
  assert.deepEqual(
    rivals.map(({ name, rounds, behind }) => [name, rounds, behind]),
    [["P1", 9, 9], ["P2", 9, 9], ["P3", 9, 6], ["P4", 9, 6], ["P5", 9, 6]],
  );
  assert.deepEqual(hardest, rivals[0]);
});

test("the podium shared with the person met most often is the best one, and the latest of those", () => {
  const { together, podium } = peopleOf([
    [2, 1, 0],
    [2, 0, 1],
    [0, 1, 2],
  ]);
  assert.equal(together[0].podiums, 9);
  assert.deepEqual(podium, {
    competition: 2,
    event: "444",
    places: [
      { id: "2026TEST00", name: "P0", place: 1 },
      { id: "2026TEST01", name: "P1", place: 2 },
      { id: "2026TEST02", name: "P2", place: 3 },
    ],
  });
});
