import { useState, type ReactNode } from "react";
import HourlyChart from "./HourlyChart";
import type { Count, HourCount, Usage } from "./types";
import { useUsage } from "./useUsage";

const HOUR_MS = 3_600_000;
const RANGES = [
  { label: "24 hours", hours: 24 },
  { label: "7 days", hours: 7 * 24 },
];

/** Every hour up to the current one, also those in which nobody opened anything. */
function everyHour(counted: HourCount[], length: number, now: Date): HourCount[] {
  const byStart = new Map(counted.map((hour) => [Date.parse(hour.start), hour]));
  const last = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  return Array.from({ length }, (_, i) => {
    const start = last - (length - 1 - i) * HOUR_MS;
    return byStart.get(start) ?? { start: new Date(start).toISOString(), people: 0, opens: 0 };
  });
}

const Tile = ({ label, count }: { label: string; count: Count }) => (
  <div className="rounded-xl border border-gray-200 bg-white p-4">
    <p className="text-sm text-gray-500">{label}</p>
    <p className="mt-1 text-3xl font-semibold text-gray-900">{count.people.toLocaleString()}</p>
    <p className="text-sm text-gray-500">{count.opens.toLocaleString()} opens</p>
  </div>
);

const CountTable = ({
  heading,
  rows,
}: {
  heading: string;
  rows: ({ label: string } & Count)[];
}) => (
  <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
    <table className="w-full text-sm">
      <thead className="bg-gray-50 text-xs uppercase text-gray-500">
        <tr>
          <th className="px-4 py-2 text-left">{heading}</th>
          <th className="px-4 py-2 text-right">Competitors</th>
          <th className="px-4 py-2 text-right">Opens</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-gray-100">
        {rows.map(({ label, people, opens }) => (
          <tr key={label}>
            <td className="px-4 py-2 text-gray-600">{label}</td>
            <td className="px-4 py-2 text-right tabular-nums text-gray-900">
              {people.toLocaleString()}
            </td>
            <td className="px-4 py-2 text-right tabular-nums text-gray-600">
              {opens.toLocaleString()}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h3 className="mb-2 text-lg font-semibold text-gray-900">{title}</h3>
    {children}
  </section>
);

const Counts = ({ usage, updatedAt }: { usage: Usage; updatedAt: Date }) => {
  const [range, setRange] = useState(RANGES[0]);
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <Tile label="Competitors today" count={usage.today} />
        <Tile
          label={`Competitors since ${new Date(
            Math.floor(updatedAt.getTime() / HOUR_MS) * HOUR_MS,
          ).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
          count={usage.this_hour}
        />
        <Tile label="Competitors in total" count={usage.total} />
      </div>

      <section className="rounded-xl border border-gray-200 bg-white p-4">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-semibold text-gray-900">Competitors by hour</h3>
          <div className="inline-flex rounded-lg border border-gray-300 bg-white p-1 text-sm">
            {RANGES.map((option) => (
              <button
                key={option.label}
                type="button"
                aria-pressed={option === range}
                onClick={() => setRange(option)}
                className={`cursor-pointer rounded px-3 py-1.5 font-medium transition-colors ${
                  option === range
                    ? "bg-blue-100 text-blue-700"
                    : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        <HourlyChart key={range.label} hours={everyHour(usage.hours, range.hours, updatedAt)} />
      </section>

      <div className="grid items-start gap-6 md:grid-cols-2">
        <Section title="By day">
          <CountTable
            heading="Day"
            rows={usage.days.map(({ date, ...count }) => ({
              // Noon, so that the date stays the same in any time zone.
              label: new Date(`${date}T12:00:00`).toLocaleDateString([], {
                weekday: "short",
                day: "numeric",
                month: "short",
                year: "numeric",
              }),
              ...count,
            }))}
          />
        </Section>
        <Section title="By year opened">
          <CountTable
            heading="Year"
            rows={usage.years.map(({ year, ...count }) => ({ label: String(year), ...count }))}
          />
        </Section>
      </div>

      <details>
        <summary className="cursor-pointer text-sm font-medium text-gray-600">
          Every hour of the last 7 days as a table
        </summary>
        <div className="mt-3">
          <CountTable
            heading="Hour"
            rows={[...usage.hours].reverse().map(({ start, ...count }) => ({
              label: new Date(start).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }),
              ...count,
            }))}
          />
        </div>
      </details>
    </div>
  );
};

const WrappedUsagePage = () => {
  const { usage, updatedAt, error } = useUsage();

  return (
    <div className="mx-auto max-w-5xl p-4">
      <h2 className="mb-1 text-2xl font-bold">Wrapped usage</h2>
      <p className="mb-6 text-sm text-gray-500">
        Different competitors whose year was opened. Nobody has to log in to open one, so this is
        not who opened it: somebody looking at five friends counts as five.
        {usage?.since && (
          <>
            {" "}
            Counted since{" "}
            {new Date(usage.since).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}.
          </>
        )}
        {updatedAt && <> Updated at {updatedAt.toLocaleTimeString()}.</>}
      </p>

      {error && (
        <p role="alert" className="mb-6 text-red-500">
          {usage ? `Could not refresh: ${error}` : error}
        </p>
      )}

      {!usage && !error && (
        <div className="my-8 flex justify-center">
          <div className="h-6 w-6 animate-spin rounded-full border-4 border-blue-500 border-t-transparent" />
        </div>
      )}

      {usage && updatedAt && <Counts usage={usage} updatedAt={updatedAt} />}
    </div>
  );
};

export default WrappedUsagePage;
