const { test } = require("node:test");
const assert = require("node:assert/strict");
const { isNewPlace } = require("../dist/wrapped/places");

const place = (city, lat, lon) => ({ city, point: { lat, lon } });
const krakow = place("Krakow", 50, 20);

test("a place is new when nothing before was near it", () => {
  assert.equal(isNewPlace(krakow, []), true);
  assert.equal(isNewPlace(place("Berlin", 52.5, 13.4), [krakow]), true);
});

test("another venue of the same city is not a new place, however far across it", () => {
  assert.equal(isNewPlace(place("Krakow", 50.2, 20), [krakow]), false);
});

test("a town next to a city is a new place", () => {
  assert.equal(isNewPlace(place("Wieliczka", 50.2, 20), [krakow]), true);
});

test("another spelling of a city is not a new place", () => {
  assert.equal(isNewPlace(place("Cracow", 50.02, 20), [krakow]), false);
});

test("a city of the same name somewhere else is a new place", () => {
  const springfield = place("Springfield", 39.8, -89.65);
  assert.equal(isNewPlace(place("Springfield", 37.2, -93.3), [springfield]), true);
});
