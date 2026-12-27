import { memo, useEffect, useState } from "react";
import { HiChevronRight, HiExternalLink } from "react-icons/hi";
import { backendRequest } from "../../utils/request";
import { formatDate, formatResult, ROUND_NAMES } from "../../utils/results";
import { EmptyMessage, WCA_ORIGIN } from "../PersonPage/components";
import { comparisonQuery, leaders } from "./comparison";
import PersonHeadings from "./PersonHeadings";
import type { ComparedCompetition, ComparedRound, Comparison } from "./types";

function RoundTable({ rounds, comparison }: { rounds: ComparedRound[]; comparison: Comparison }) {
  const { persons, events } = comparison;
  if (!rounds.length) return <EmptyMessage>No rounds match these filters.</EmptyMessage>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm tabular-nums">
        <thead className="bg-gray-50 text-xs text-gray-500">
          <tr>
            <th scope="col" className="sticky left-0 bg-gray-50 px-2 py-2 text-left font-medium sm:px-4">
              Event / round
            </th>
            <PersonHeadings persons={persons} compact />
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rounds.map(({ round_id, event_id, round_type_id, linked, results }) => {
            const cells = persons.map(({ wca_id }) => results.find((r) => r.wca_id === wca_id));
            const places = cells.map((r) => r?.place ?? null);
            const contested = new Set(places.filter((place) => place !== null)).size > 1;
            const leading = leaders(places, true);
            return (
              <tr key={round_id}>
                <th scope="row" className="sticky left-0 bg-white px-2 py-2 text-left font-medium sm:px-4">
                  {events.find(({ id }) => id === event_id)?.name ?? event_id}
                  <span className="block text-xs font-normal text-gray-500">
                    {ROUND_NAMES[round_type_id] ?? round_type_id}
                    {linked && " · Linked"}
                  </span>
                </th>
                {cells.map((result, index) => (
                  <td
                    key={persons[index].wca_id}
                    className={`px-2 py-2 text-right whitespace-nowrap sm:px-3 ${
                      contested && leading[index] ? "bg-green-50 font-semibold text-green-800" : "text-gray-700"
                    }`}
                  >
                    {!result ? "—" : result.place === null ? "DNS" : (
                      <>
                        #{result.place}{linked && " overall"}
                        <span className="block text-xs font-normal">
                          Best {formatResult(result.best, event_id, "single")}
                          {result.average !== 0 && (
                            <span className="block sm:inline">
                              <span className="hidden sm:inline"> · </span>
                              Avg {formatResult(result.average, event_id, "average")}
                            </span>
                          )}
                        </span>
                      </>
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Competition({
  competition,
  comparison,
  query,
}: {
  competition: ComparedCompetition;
  comparison: Comparison;
  query: string;
}) {
  const [open, setOpen] = useState(false);
  const [rounds, setRounds] = useState<ComparedRound[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { id, name, start_date } = competition;

  useEffect(() => {
    if (!open || rounds) return;
    const request = new AbortController();
    setError(null);
    async function load() {
      try {
        const res = await backendRequest(
          `api/compare/rounds?${query}&competition_id=${encodeURIComponent(id)}`,
          "GET",
          true,
          undefined,
          request.signal,
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not load the rounds");
        if (!request.signal.aborted) setRounds(data.rounds);
      } catch (err) {
        if (!request.signal.aborted)
          setError(err instanceof Error ? err.message : "Could not load the rounds");
      }
    }
    void load();
    return () => request.abort();
  }, [open, rounds, query, id]);

  return (
    <div>
      <div className="flex items-center">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-4 py-3 text-left text-sm hover:bg-gray-50 focus-visible:outline-blue-500 focus-visible:-outline-offset-2"
        >
          <HiChevronRight aria-hidden className={`shrink-0 text-lg text-gray-500 ${open ? "rotate-90" : ""}`} />
          <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
            <span className="shrink-0 text-xs text-gray-500 sm:w-24">{formatDate(start_date)}</span>
            <span className="flex-1 font-medium text-gray-900">{name}</span>
          </span>
        </button>
        <a
          href={`${WCA_ORIGIN}/competitions/${id}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open ${name} on the WCA website`}
          className="p-3 text-blue-600 hover:bg-gray-50"
        >
          <HiExternalLink aria-hidden />
        </a>
      </div>
      {open && rounds && <RoundTable rounds={rounds} comparison={comparison} />}
      {open && error && (
        <p role="alert" className="px-4 pb-3 text-sm text-red-600">
          {error} Reopen to retry.
        </p>
      )}
      {open && !rounds && !error && (
        <p role="status" className="px-4 pb-3 text-sm text-gray-500">Loading rounds…</p>
      )}
    </div>
  );
}

// Editing a WCA ID in the form leaves the displayed comparison unchanged.
export default memo(function CompetitionHistory({ comparison }: { comparison: Comparison }) {
  const { persons, competitions } = comparison;
  const query = comparisonQuery(persons.map(({ wca_id }) => wca_id).join(","), comparison);

  return (
    <section aria-label="Shared competitions" className="rounded-lg border border-gray-200 bg-white">
      {competitions.length === 0 ? (
        <EmptyMessage>No shared competitions match these filters.</EmptyMessage>
      ) : (
        <div className="divide-y divide-gray-100" key={query}>
          {competitions.map((competition) => (
            <Competition
              key={competition.id}
              competition={competition}
              comparison={comparison}
              query={query}
            />
          ))}
        </div>
      )}
    </section>
  );
});
