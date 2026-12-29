import assert from "node:assert/strict";
import { test } from "node:test";
import {
  centre,
  filterQueryFor,
  validRadius,
  withDeviceDistances,
} from "../src/pages/UpcomingCompetitionsPage/distance.ts";

test("device distance controls never go into the API query when other filters change", () => {
  const params = new URLSearchParams({
    view: "map", near: centre(12.34567, -34.56789), radius_km: "15", sort: "distance", region: "Example",
  });
  assert.equal(params.get("near"), "12.346,-34.568");
  assert.equal(filterQueryFor(params, true), "region=Example");
  params.set("q", "spring");
  params.delete("view");
  assert.equal(filterQueryFor(params, true), "region=Example&q=spring");
  assert.equal(filterQueryFor(params, false), params.toString(), "manual links retain their point and filters");
});

const result = {
  viewer_wca_id: null,
  total: 5,
  competitions: [
    { id: "Unknown", latitude: null, longitude: null },
    { id: "Far", latitude: 3, longitude: 179.5 },
    { id: "Across", latitude: 0, longitude: -179.5 },
    { id: "Here", latitude: 0, longitude: 179.5 },
    { id: "North", latitude: 1, longitude: 179.5 },
  ].map((c) => ({ ...c, distance_km: null })),
};
const device = { near: "0,179.5", radius_km: "", sort: "" };

test("device distances follow the API's rounding, date ties and missing venue rules", () => {
  const measured = withDeviceDistances(result, device);
  assert.deepEqual(measured.competitions.map((c) => c.distance_km), [null, 334, 111, 0, 111]);
  const sorted = withDeviceDistances(result, { ...device, sort: "distance" });
  assert.deepEqual(sorted.competitions.map((c) => c.id), ["Here", "Across", "North", "Far", "Unknown"]);
  assert.ok(result.competitions.every((c) => c.distance_km === null), "clearing restores the original result");
});

test("a local radius includes the rounded boundary and updates the list and map count", () => {
  const within = withDeviceDistances(result, { ...device, radius_km: "111" });
  assert.deepEqual(within.competitions.map((c) => c.id), ["Across", "Here", "North"]);
  assert.equal(within.total, 3);
  assert.equal(within.viewer_wca_id, null);
  const none = withDeviceDistances(result, { ...device, near: "40,10", radius_km: "1" });
  assert.equal(none.total, 0);
});

test("the browser accepts the same radius range as the API", () => {
  for (const value of ["", "1", "20038"]) assert.ok(validRadius(value));
  for (const value of ["0", "-1", "1.5", "1e2", "20039"]) assert.equal(validRadius(value), false);
});
