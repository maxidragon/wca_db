/** Whether somebody had competed in a city before. */
import { distanceKm, Point } from "./stats";

export interface Place {
  city: string;
  point: Point;
}

/** One venue can be filed under two names, such as those of a suburb and of its city. */
const SAME_VENUE_KM = 1;
/** Further apart than this, names that are only alike can be of two towns. */
const SAME_SPELLING_KM = 10;
/** Venues of a large city are further apart than that, and further still is a namesake. */
const SAME_CITY_KM = 50;

export function isNewPlace(place: Place, earlier: Place[]): boolean {
  return !earlier.some((other) => isSamePlace(place, other));
}

/** Neighbouring towns can be 3 km apart, so being near is not enough without a common name. */
function isSamePlace(a: Place, b: Place): boolean {
  const km = distanceKm(a.point, b.point);
  if (km <= SAME_VENUE_KM) return true;
  if (km > SAME_CITY_KM) return false;
  return a.city === b.city || (km <= SAME_SPELLING_KM && isSpellingOf(a.city, b.city));
}

/** The export has "Bogota" and "Bogotá D.C.", "Ha Noi" and "Hanoi", and names with a typo. */
function isSpellingOf(a: string, b: string): boolean {
  const [shorter, longer] = [wordsOf(a), wordsOf(b)].sort((x, y) => x.length - y.length);
  return (
    shorter.every((word) => longer.includes(word)) ||
    isWithinOneLetter(shorter.join(""), longer.join(""))
  );
}

/** Whether one letter added, left out or changed is all there is between the two. */
function isWithinOneLetter(a: string, b: string): boolean {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (longer.length - shorter.length > 1) return false;
  let same = 0;
  while (same < shorter.length && shorter[same] === longer[same]) same++;
  const rest = longer.slice(same + 1);
  return rest === shorter.slice(same) || rest === shorter.slice(same + 1);
}

function wordsOf(city: string): string[] {
  const plain = city.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return plain.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
}
