/** Whether somebody had competed in a city before. */
import { distanceKm, Point } from "./stats";

export interface Place {
  city: string;
  point: Point;
}

/** The export spells one city in several ways, so whatever is this near is the same place. */
const SAME_PLACE_KM = 10;
/** Venues of a large city are further apart than that, and further still is a namesake. */
const SAME_CITY_KM = 50;

export function isNewPlace(place: Place, earlier: Place[]): boolean {
  return earlier.every(({ city, point }) => {
    const reach = city === place.city ? SAME_CITY_KM : SAME_PLACE_KM;
    return distanceKm(point, place.point) > reach;
  });
}
