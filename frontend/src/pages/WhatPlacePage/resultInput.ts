import { formatResult } from "../../utils/results";
import {
  isTimed,
  parseLimit,
  reformatTimeInput,
  type ResultType,
} from "../QualificationsPage/requirements";

const MULTI_BLIND_RE = /^(\d{1,2})\s*\/\s*(\d{1,2})\s+([\d:]+)$/;

/** Multi-blind is typed as its result reads, "10/12 54:32", and stored as 0DDTTTTTMM. */
function parseMultiBlind(input: string): number | null {
  const match = MULTI_BLIND_RE.exec(input.trim());
  const time = match && parseLimit("333", "single", match[3]);
  if (!match || !time) return null;
  const solved = Number(match[1]);
  const attempted = Number(match[2]);
  const missed = attempted - solved;
  const seconds = time / 100;
  // Under two cubes solved, or fewer solved than missed, is a DNF.
  if (missed < 0 || solved < 2 || solved < missed || seconds > 3600) return null;
  return (99 - (solved - missed)) * 10000000 + seconds * 100 + missed;
}

export function parseResult(eventId: string, type: ResultType, input: string): number | null {
  return eventId === "333mbf" ? parseMultiBlind(input) : parseLimit(eventId, type, input);
}

/** Writes a result back the way it is typed, so a shared link fills the form again. */
export function resultToInput(eventId: string, type: ResultType, result: number): string {
  const text = formatResult(result, eventId, type);
  return eventId === "333mbf" ? text.replace(/\.00$/, "") : text;
}

export function cleanInput(eventId: string, input: string): string {
  return isTimed(eventId) ? reformatTimeInput(input) : input;
}

export function resultHint(eventId: string, type: ResultType): string {
  if (eventId === "333mbf") return "e.g. 10/12 54:32";
  if (eventId === "333fm") return type === "single" ? "moves, e.g. 30" : "moves, e.g. 32.67";
  return "e.g. 950 for 9.50";
}
