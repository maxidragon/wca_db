import type { UpcomingCompetitionsResult } from "./types";

// Filters the backend reads; the view is the page's own and is not sent.
const FILTER_KEYS = [
  "q",
  "region",
  "from",
  "to",
  "events",
  "championships",
  "min_limit",
  "max_limit",
  "registration",
  "new_countries",
  "near",
  "radius_km",
  "sort",
  "duration",
  "weekend",
  "registered",
];

// A point picked on the map is public. Device coordinates never enter the URL.
export function filterQueryFor(params: URLSearchParams, usingDevice: boolean): string {
  const query = new URLSearchParams([...params].filter(([key]) => FILTER_KEYS.includes(key)));
  if (usingDevice) {
    query.delete("near");
    query.delete("radius_km");
    query.delete("sort");
  }
  return query.toString();
}

export interface DeviceDistance {
  near: string;
  radius_km: string;
  sort: string;
}

// About 100 m: enough to measure distances, and a shared link does not pinpoint anyone's home.
const roundCoordinate = (value: number) => Math.round(value * 1000) / 1000;
export function centre(latitude: number, longitude: number): string {
  return `${roundCoordinate(latitude)},${roundCoordinate(longitude)}`;
}

export function validRadius(value: string) {
  return !value || (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 20038);
}

// Match the API's haversine and whole-kilometre rounding even when the map is never loaded.
const radians = (degrees: number) => (degrees * Math.PI) / 180;
function distanceKm(lat: number, lon: number, latitude: number, longitude: number): number {
  const h =
    Math.sin(radians(latitude - lat) / 2) ** 2 +
    Math.cos(radians(lat)) * Math.cos(radians(latitude)) * Math.sin(radians(longitude - lon) / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h))));
}

export function withDeviceDistances(
  result: UpcomingCompetitionsResult,
  { near, radius_km, sort }: DeviceDistance,
): UpcomingCompetitionsResult {
  const [lat, lon] = near.split(",").map(Number);
  const radius = Number(radius_km);
  const competitions = result.competitions
    .map((c) => ({
      ...c,
      distance_km:
        c.latitude === null || c.longitude === null ? null : distanceKm(lat, lon, c.latitude, c.longitude),
    }))
    .filter((c) => !radius || (c.distance_km !== null && c.distance_km <= radius));
  if (sort === "distance") {
    // The API returns date order. Keep that order for ties and put unknown venues last.
    competitions.sort((a, b) => (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity));
  }
  return { ...result, competitions, total: competitions.length };
}
