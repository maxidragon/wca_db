import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { HiX } from "react-icons/hi";
import { backendRequest } from "../../utils/request";
import { StaffedTable } from "../PersonPage/CompetitionTables";
import { Card, SegmentedControl, WCA_ORIGIN } from "../PersonPage/components";
import { comparisonQuery } from "./comparison";
import SharedPodiums from "./SharedPodiums";
import ComparisonView from "./ComparisonView";
import CompetitionHistory from "./CompetitionHistory";
import { timeframePresets, type TimeframePreset } from "./timeframe";
import type { Comparison } from "./types";

const tabs = [
  { value: "overview", label: "Overview" },
  { value: "competitions", label: "Competitions" },
  { value: "podiums", label: "Podiums" },
  { value: "delegated", label: "Delegated" },
  { value: "organized", label: "Organized" },
] as const;

const WCA_ID_RE = /^\d{4}[A-Z]{4}\d{2}$/;
const MIN_COMPARED = 2;
const MAX_COMPARED = 6;
// The first WCA competition was in 1982. A year still being typed starts as 0002.
const FIRST_DATE = "1982-01-01";

const fieldClass =
  "rounded border border-gray-300 bg-white px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-400";

/** The IDs of the URL as form fields, with empty ones up to the fewest that compare. */
const toFields = (ids: string): string[] => {
  const fields = ids.split(",").filter(Boolean).slice(0, MAX_COMPARED);
  while (fields.length < MIN_COMPARED) fields.push("");
  return fields;
};

/** A date that reaches the URL only once it is complete, not while its year is typed. */
function DateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
      {label}
      <input
        type="date"
        min={FIRST_DATE}
        value={draft}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(next);
          if (next === "" ? e.target.validity.valid : next >= FIRST_DATE) onChange(next);
        }}
        className={fieldClass}
      />
    </label>
  );
}

const ComparePage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const ids = (searchParams.get("ids") || "").replace(/\s/g, "").toUpperCase();
  const from = searchParams.get("from") || "";
  const to = searchParams.get("to") || "";
  const event = searchParams.get("event") || "";
  const tab = tabs.find(({ value }) => value === searchParams.get("tab"))?.value ?? "overview";
  const staffTab = tab === "delegated" || tab === "organized";
  const [fields, setFields] = useState(() => toFields(ids));
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => setFields(toFields(ids)), [ids]);

  // The comparison follows the URL, so a shared link loads what it names and changing a
  // filter needs no submit. The previous one stays, dimmed, until the next arrives.
  useEffect(() => {
    if (!ids) {
      setComparison(null);
      setError(null);
      return;
    }
    const request = new AbortController();
    setError(null);
    setIsLoading(true);
    (async () => {
      try {
        const query = comparisonQuery(ids, { from, to, event });
        const res = await backendRequest(
          `api/compare?${query}`,
          "GET",
          true,
          undefined,
          request.signal,
        );
        const data = await res.json();
        setComparison(res.ok ? data : null);
        if (!res.ok) setError(data.error || "Unknown error");
      } catch (err) {
        if (!request.signal.aborted) {
          setComparison(null);
          setError(err instanceof Error ? err.message : "Could not compare the competitors");
        }
      } finally {
        if (!request.signal.aborted) setIsLoading(false);
      }
    })();
    return () => {
      request.abort();
      setIsLoading(false);
    };
  }, [ids, from, to, event]);

  const updateParams = (changes: Record<string, string>, replace = true) => {
    const params = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(changes)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    setSearchParams(params, { replace });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const entered = [...new Set(fields.map((id) => id.trim()).filter(Boolean))];
    if (entered.some((id) => !WCA_ID_RE.test(id))) {
      setError("Invalid WCA ID format (expected e.g. 2009ZEMD01)");
      return;
    }
    if (entered.length < MIN_COMPARED) {
      setError("Enter at least two different WCA IDs");
      return;
    }
    setError(null);
    setFields(toFields(entered.join(",")));
    updateParams({ ids: entered.join(",") }, false);
  };

  const presets = timeframePresets(new Date());
  const preset = presets.find(
    ({ timeframe }) => timeframe.from === from && timeframe.to === to,
  )?.value;

  return (
    <div className="mx-auto max-w-6xl p-4">
      <h2 className="mb-1 text-2xl font-bold">Compare speedcubers</h2>
      <p className="mb-6 text-sm text-gray-500">
        Compare results for two to six speedcubers. See where they competed, shared a podium,
        delegated or organized together.
      </p>

      <form onSubmit={handleSubmit} className="mb-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {fields.map((id, index) => (
            <div key={index} className="relative">
              <input
                className="w-full rounded border border-gray-300 p-2 pr-9 uppercase focus:outline-none focus:ring-2 focus:ring-blue-400"
                aria-label={`WCA ID ${index + 1}`}
                placeholder="WCA ID (e.g. 2009ZEMD01)"
                value={id}
                onChange={(e) =>
                  setFields(
                    fields.map((field, i) => (i === index ? e.target.value.toUpperCase() : field)),
                  )
                }
                spellCheck={false}
              />
              {fields.length > MIN_COMPARED && (
                <button
                  type="button"
                  aria-label={`Remove competitor ${index + 1}`}
                  onClick={() => setFields(fields.filter((_, i) => i !== index))}
                  className="absolute inset-y-0 right-0 cursor-pointer px-2.5 text-gray-400 hover:text-gray-700"
                >
                  <HiX />
                </button>
              )}
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-3">
          <button
            type="submit"
            className="cursor-pointer rounded bg-blue-500 px-4 py-2 text-white hover:bg-blue-600"
          >
            Compare
          </button>
          {fields.length < MAX_COMPARED && (
            <button
              type="button"
              onClick={() => setFields([...fields, ""])}
              className="cursor-pointer rounded px-3 py-2 text-sm font-medium text-blue-600 hover:bg-blue-50"
            >
              + Add competitor
            </button>
          )}
        </div>
      </form>

      <div className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-3">
        <SegmentedControl<TimeframePreset | "custom">
          label="Timeframe"
          options={presets}
          value={preset ?? "custom"}
          onChange={(value) =>
            updateParams({ ...presets.find((option) => option.value === value)!.timeframe })
          }
        />
        <DateField label="From" value={from} onChange={(value) => updateParams({ from: value })} />
        <DateField label="To" value={to} onChange={(value) => updateParams({ to: value })} />
        {comparison && (
          <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
            Event
            <select
              disabled={staffTab}
              value={event}
              onChange={(e) => updateParams({ event: e.target.value })}
              className={`${fieldClass} disabled:text-gray-400`}
            >
              <option value="">All events</option>
              {comparison.events.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {error && <p className="mb-6 text-red-500">{error}</p>}

      {isLoading && !comparison && (
        <div className="my-8 flex justify-center">
          <div className="h-6 w-6 animate-spin rounded-full border-4 border-blue-500 border-t-transparent" />
        </div>
      )}

      {comparison && (
        <div
          aria-busy={isLoading}
          className={`transition-opacity ${isLoading ? "opacity-50" : ""}`}
        >
          <div className="mb-4 border-b border-gray-200 pb-2">
            <SegmentedControl
              role="tablist"
              label="Comparison sections"
              options={tabs.map(({ value, label }) => ({
                value,
                label,
                count: value === "overview" ? undefined : comparison[value].length,
              }))}
              value={tab}
              onChange={(value) => updateParams({ tab: value === "overview" ? "" : value })}
            />
          </div>
          {(tab === "competitions" || staffTab) && (
            <p className="mb-3 text-sm text-gray-500">
              {comparison.persons.map(({ wca_id, name }, index) => (
                <span key={wca_id}>
                  {index > 0 && " · "}
                  <a
                    href={`${WCA_ORIGIN}/persons/${wca_id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-blue-600 hover:underline"
                  >
                    {name}
                  </a>
                </span>
              ))}
            </p>
          )}
          <div role="tabpanel" aria-label="Overview" hidden={tab !== "overview"}>
            <ComparisonView comparison={comparison} />
          </div>
          <div role="tabpanel" aria-label="Competitions" hidden={tab !== "competitions"}>
            <CompetitionHistory comparison={comparison} />
          </div>
          {tab === "podiums" && (
            <div role="tabpanel" aria-label="Podiums">
              <SharedPodiums comparison={comparison} />
            </div>
          )}
          {staffTab && (
            <div role="tabpanel" aria-label={tab === "delegated" ? "Delegated" : "Organized"}>
              <Card title={tab === "delegated" ? "Delegated together" : "Organized together"}>
                <p className="px-4 py-2 text-sm text-gray-500">
                  Assignments cover the whole competition. Only the date filters apply.
                </p>
                <StaffedTable
                  competitions={comparison[tab]}
                  emptyMessage={`No competitions ${tab} together in this timeframe.`}
                />
              </Card>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ComparePage;
