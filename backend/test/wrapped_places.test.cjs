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

test("a town next to a city is a new place, however near it is", () => {
  assert.equal(isNewPlace(place("Wieliczka", 50.2, 20), [krakow]), true);
  assert.equal(isNewPlace(place("Wieliczka", 50.02, 20), [krakow]), true);
  assert.equal(isNewPlace(place("Sopot", 50.02, 20), [place("Gdynia", 50, 20)]), true);
});

test("another spelling of a city is not a new place", () => {
  const spellings = [
    ["Kraków", "Krakow"],
    ["Bogotá D.C.", "Bogota"],
    ["Bogota", "Bogotá D.C."],
    ["Ha Noi", "Hanoi"],
    ["St. Gallen (SG)", "St.Gallen"],
    ["Capelle aan den IJssel", "Capelle aan de IJssel"],
    ["Milan", "Milano"],
    ["Netanya", "Natanya"],
  ];
  for (const [now, before] of spellings) {
    assert.equal(isNewPlace(place(now, 50.05, 20), [place(before, 50, 20)]), false, now);
  }
});

test("a venue filed under another name is not a new place", () => {
  assert.equal(isNewPlace(place("Cracow", 50.005, 20), [krakow]), false);
});

test("a town with a similar name further away is a new place", () => {
  assert.equal(isNewPlace(place("Nowy Krakow", 50.2, 20), [krakow]), true);
});

test("a city of the same name somewhere else is a new place", () => {
  const springfield = place("Springfield", 39.8, -89.65);
  assert.equal(isNewPlace(place("Springfield", 37.2, -93.3), [springfield]), true);
});
