import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { backendRequest } from "../../utils/request";
import { formatResult } from "../../utils/results";
import { getUserInfo } from "../../utils/wcaAuth";
import { StatTile } from "../PersonPage/components";
import type { EventOption, ResultType } from "../QualificationsPage/requirements";
import { cleanInput, parseResult, resultHint, resultToInput } from "./resultInput";

const WCA_ID_RE = /^\d{4}[A-Z]{4}\d{2}$/;
const REGIONS = ["world", "continent", "country"] as const;
type Region = (typeof REGIONS)[number];
type Places = Record<Region, number | null>;

interface WhatPlaceResult {
  event_id: string;
  type: ResultType;
  result: number;
  places: Places;
  person: {
    wca_id: string;
    name: string;
    country_name: string;
    continent_name: string;
  } | null;
  current: { result: number; places: Places } | null;
}

const fieldClass =
  "h-10 rounded border border-gray-300 bg-white px-2 focus:outline-none focus:ring-2 focus:ring-blue-400";

const place = (value: number) => `#${value.toLocaleString("en-US")}`;

function Answer({ answer }: { answer: WhatPlaceResult }) {
  const { person, current, places } = answer;
  const show = (result: number) => formatResult(result, answer.event_id, answer.type);
  const improves = !current || answer.result < current.result;
  const labels: Record<Region, string> = {
    world: "World",
    continent: person?.continent_name ?? "",
    country: person?.country_name ?? "",
  };
  const hint = (region: Region) => {
    if (!current) return undefined;
    const now = current.places[region];
    if (now === null) return "no rank now";
    const gained = now - places[region]!;
    return `now ${place(now)}${improves && gained > 0 ? `, up ${gained.toLocaleString("en-US")}` : ""}`;
  };

  return (
    <div aria-live="polite">
      <p className="mb-3 text-gray-700">
        {person ? (
          <>
            With {answer.type === "single" ? "a single" : "an average"} of{" "}
            <strong>{show(answer.result)}</strong>,{" "}
            <Link to={`/person?wca_id=${person.wca_id}`} className="text-blue-600 hover:underline">
              {person.name}
            </Link>{" "}
            would be:
          </>
        ) : (
          <>
            {answer.type === "single" ? "A single" : "An average"} of{" "}
            <strong>{show(answer.result)}</strong> would be:
          </>
        )}
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        {REGIONS.filter((region) => places[region] !== null).map((region) => (
          <StatTile
            key={region}
            label={labels[region]}
            value={place(places[region]!)}
            hint={hint(region)}
          />
        ))}
      </div>
      {person && (
        <p className="mt-3 text-sm text-gray-500">
          {!current
            ? `They have no ranked ${answer.type} in this event yet.`
            : improves
              ? `Their personal best is ${show(current.result)}.`
              : answer.result === current.result
                ? "This is their current personal best."
                : `This does not beat their personal best of ${show(current.result)}, so their ranks would stay as they are now.`}
        </p>
      )}
    </div>
  );
}

/**
 * The form and its answer. The query lives in the URL, so an answer can be shared. On a
 * profile the competitor is given; elsewhere there is a field for one, which starts as the
 * logged-in competitor and can be left empty for the world place alone.
 */
export default function WhatPlace({ wcaId: fixedId }: { wcaId?: string }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedResult = searchParams.get("result") ?? "";
  const requestedEvent = searchParams.get("event") ?? "333";
  const requestedType: ResultType = searchParams.get("type") === "average" ? "average" : "single";
  const requestedId = fixedId ?? (searchParams.get("wca_id") ?? "").trim().toUpperCase();

  const [events, setEvents] = useState<EventOption[]>([]);
  const [wcaId, setWcaId] = useState("");
  const [eventId, setEventId] = useState(requestedEvent);
  const [type, setType] = useState<ResultType>(requestedType);
  const [input, setInput] = useState("");
  const [answer, setAnswer] = useState<WhatPlaceResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const res = await backendRequest("api/statistics/options");
        if (!res.ok) throw new Error();
        setEvents((await res.json()).events);
      } catch {
        setError("Could not load the events");
      }
    })();
  }, []);

  // The answer follows the URL, so a shared link and the back button both load what they name.
  useEffect(() => {
    setEventId(requestedEvent);
    setType(requestedType);
    setAnswer(null);
    setError(null);
    setIsLoading(false);
    if (!requestedResult) {
      setInput("");
      setWcaId(requestedId || (getUserInfo()?.wcaId ?? ""));
      return;
    }
    setInput(resultToInput(requestedEvent, requestedType, Number(requestedResult)));
    setWcaId(requestedId);

    const request = new AbortController();
    setIsLoading(true);
    (async () => {
      try {
        const params = new URLSearchParams({
          event_id: requestedEvent,
          type: requestedType,
          result: requestedResult,
        });
        if (requestedId) params.set("wca_id", requestedId);
        const res = await backendRequest(
          `api/what-place?${params}`,
          "GET",
          true,
          undefined,
          request.signal,
        );
        const data = await res.json();
        if (request.signal.aborted) return;
        if (res.ok) setAnswer(data);
        else setError(data.error || "Unknown error");
      } catch (err) {
        if (!request.signal.aborted)
          setError(err instanceof Error ? err.message : "Could not work out the place");
      } finally {
        if (!request.signal.aborted) setIsLoading(false);
      }
    })();
    return () => request.abort();
  }, [requestedResult, requestedEvent, requestedType, requestedId]);

  const hasAverage = events.find((event) => event.id === eventId)?.has_average ?? true;

  const changeEvent = (next: string) => {
    setEventId(next);
    if (!events.find((event) => event.id === next)?.has_average) setType("single");
    // A result is typed in the event's own units, so it does not carry over.
    setInput("");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const id = fixedId ?? wcaId.trim().toUpperCase();
    if (id && !WCA_ID_RE.test(id)) {
      setError("Invalid WCA ID format (expected e.g. 2009ZEMD01)");
      return;
    }
    const result = parseResult(eventId, type, input);
    if (result === null) {
      setError(`Enter a valid result, ${resultHint(eventId, type)}.`);
      return;
    }
    setError(null);
    const params = new URLSearchParams(searchParams);
    if (id) params.set("wca_id", id);
    else params.delete("wca_id");
    params.set("event", eventId);
    params.set("type", type);
    params.set("result", String(result));
    setSearchParams(params);
  };

  return (
    <div>
      <form onSubmit={handleSubmit} className="mb-6 flex flex-wrap items-end gap-3">
        {!fixedId && (
          <label className="flex flex-col gap-1 text-sm text-gray-600">
            WCA ID (optional)
            <input
              className={`${fieldClass} w-44 uppercase`}
              placeholder="2009ZEMD01"
              value={wcaId}
              onChange={(e) => setWcaId(e.target.value.toUpperCase())}
              spellCheck={false}
            />
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm text-gray-600">
          Event
          <select
            value={eventId}
            onChange={(e) => changeEvent(e.target.value)}
            disabled={events.length === 0}
            className={fieldClass}
          >
            {events.map((event) => (
              <option key={event.id} value={event.id}>
                {event.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm text-gray-600">
          Type
          <select
            value={type}
            onChange={(e) => {
              setType(e.target.value as ResultType);
              // Fewest Moves counts a single in whole moves and an average in hundredths.
              if (eventId === "333fm") setInput("");
            }}
            className={fieldClass}
          >
            <option value="single">Single</option>
            <option value="average" disabled={!hasAverage}>
              Average
            </option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm text-gray-600">
          Result
          <input
            className={`${fieldClass} w-44`}
            inputMode={eventId === "333mbf" ? "text" : eventId === "333fm" ? "decimal" : "numeric"}
            placeholder={resultHint(eventId, type)}
            value={input}
            onChange={(e) => setInput(cleanInput(eventId, e.target.value))}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <button
          type="submit"
          disabled={isLoading || events.length === 0}
          className="cursor-pointer rounded bg-blue-500 px-4 py-2 text-white hover:bg-blue-600 disabled:cursor-not-allowed disabled:bg-gray-400"
        >
          {isLoading ? "Checking…" : "Show place"}
        </button>
      </form>

      {isLoading && (
        <div className="my-8 flex justify-center">
          <div className="h-6 w-6 animate-spin rounded-full border-4 border-blue-500 border-t-transparent" />
        </div>
      )}
      {error && !isLoading && <p className="mb-4 text-red-500">{error}</p>}
      {answer && !isLoading && !error && <Answer answer={answer} />}
    </div>
  );
}
