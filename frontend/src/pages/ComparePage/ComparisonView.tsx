import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { formatDate, formatResult } from "../../utils/results";
import { Card, CompetitionLink, EmptyMessage } from "../PersonPage/components";
import type {
  ComparedBest,
  ComparedPerson,
  ComparedTotals,
  Comparison,
  HeadToHead,
  TitleScope,
} from "./types";

const headClass = "bg-gray-50 text-xs uppercase text-gray-500";
const labelClass = "sticky left-0 bg-white px-4 py-2 text-left font-normal text-gray-700";
const leadClass = "bg-green-50 font-semibold text-green-800";

/** Which values are the best of the row. None when everybody has the same. */
function leaders(values: (number | null)[], lowest = false): boolean[] {
  const known = values.filter((value) => value !== null);
  if (known.length === 0) return values.map(() => false);
  const best = lowest ? Math.min(...known) : Math.max(...known);
  if (values.every((value) => value === best)) return values.map(() => false);
  return values.map((value) => value === best);
}

function PersonHeadings({ persons }: { persons: ComparedPerson[] }) {
  return persons.map((person) => (
    <th key={person.wca_id} scope="col" className="px-3 py-2 text-right normal-case">
      <Link
        to={`/person?wca_id=${person.wca_id}`}
        className="text-sm font-semibold text-blue-600 hover:underline"
      >
        {person.name}
      </Link>
      <span className="block font-normal whitespace-nowrap">
        {person.wca_id} · {person.country_name}
      </span>
    </th>
  ));
}

function Row({
  label,
  values,
  cells,
  lowest,
}: {
  label: ReactNode;
  values: (number | null)[];
  /** What to show for each value, when not the number itself. */
  cells?: ReactNode[];
  lowest?: boolean;
}) {
  const leading = leaders(values, lowest);
  return (
    <tr>
      <th scope="row" className={labelClass}>
        {label}
      </th>
      {values.map((value, index) => (
        <td
          key={index}
          className={`px-3 py-2 text-right whitespace-nowrap ${leading[index] ? leadClass : "text-gray-700"}`}
        >
          {cells ? cells[index] : value?.toLocaleString("en-US")}
        </td>
      ))}
    </tr>
  );
}

function GroupRow({ label, columns }: { label: string; columns: number }) {
  return (
    <tr className={headClass}>
      <th scope="rowgroup" colSpan={columns + 1} className="px-4 py-1.5 text-left font-medium">
        {label}
      </th>
    </tr>
  );
}

const TITLE_LABELS: Record<TitleScope, string> = {
  world: "World titles",
  continental: "Continental titles",
  national: "National titles",
  other: "Other championship titles",
};

function Totals({ persons, event }: { persons: ComparedPerson[]; event: string | null }) {
  const totals = (value: (totals: ComparedTotals) => number) =>
    persons.map((person) => value(person.totals));
  const titles = (scope: TitleScope) =>
    persons.map((person) => person.titles.filter((title) => title.scope === scope).length);
  const share = (part: keyof ComparedTotals, whole: keyof ComparedTotals) =>
    persons.map(({ totals }) => (totals[whole] === 0 ? null : totals[part] / totals[whole]));
  const percent = (values: (number | null)[]) =>
    values.map((value) => (value === null ? "—" : `${(value * 100).toFixed(1)}%`));
  const roundShare = share("rounds_won", "rounds");
  const solveShare = share("solves", "attempts");
  const columns = persons.length;

  return (
    <Card title="Totals">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className={headClass}>
            <tr>
              <td />
              <PersonHeadings persons={persons} />
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            <GroupRow label="Medals and wins" columns={columns} />
            <Row label="Gold" values={totals((t) => t.gold)} />
            <Row label="Silver" values={totals((t) => t.silver)} />
            <Row label="Bronze" values={totals((t) => t.bronze)} />
            <Row label="All medals" values={totals((t) => t.gold + t.silver + t.bronze)} />
            <Row label="Rounds won" values={totals((t) => t.rounds_won)} />
            <Row label="Share of rounds won" values={roundShare} cells={percent(roundShare)} />

            <GroupRow label="Championships" columns={columns} />
            {(Object.keys(TITLE_LABELS) as TitleScope[])
              .filter((scope) => scope !== "other" || titles(scope).some((count) => count > 0))
              .map((scope) => (
                <Row key={scope} label={TITLE_LABELS[scope]} values={titles(scope)} />
              ))}
            <Row label="Championship podiums" values={totals((t) => t.championship_podiums)} />

            <GroupRow label="Records" columns={columns} />
            <Row label="World records" values={totals((t) => t.world_records)} />
            <Row label="Continental records" values={totals((t) => t.continental_records)} />
            <Row label="National records" values={totals((t) => t.national_records)} />
            <Row label="Personal records" values={totals((t) => t.personal_records)} />
            <Row
              label="Longest PR streak"
              values={totals((t) => t.longest_personal_record_streak)}
            />

            <GroupRow label="Competing" columns={columns} />
            <Row label="Competitions" values={totals((t) => t.competitions)} />
            <Row label="Countries" values={totals((t) => t.countries)} />
            {!event && <Row label="Events" values={totals((t) => t.events)} />}
            <Row label="Rounds" values={totals((t) => t.rounds)} />
            <Row label="Solves" values={totals((t) => t.solves)} />
            <Row label="Successful attempts" values={solveShare} cells={percent(solveShare)} />
            {/* Staffing a competition is not about one event. */}
            {!event && (
              <>
                <Row label="Delegated" values={totals((t) => t.delegated)} />
                <Row label="Organized" values={totals((t) => t.organized)} />
              </>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function bestCell(best: ComparedBest | null, eventId: string, kind: "single" | "average") {
  if (!best) return "";
  return (
    <>
      {formatResult(best.result, eventId, kind)}
      {best.world_rank !== null && (
        <span className="block text-xs font-normal text-gray-500">
          NR {best.country_rank} · CR {best.continent_rank} · WR {best.world_rank}
        </span>
      )}
    </>
  );
}

function PersonalBests({ comparison }: { comparison: Comparison }) {
  const { persons, events } = comparison;
  const rows = events
    .map(({ id, name }) => ({
      id,
      name,
      bests: persons.map((person) => person.bests.find((best) => best.event_id === id)),
    }))
    .filter(({ bests }) => bests.some(Boolean));
  const ranked = !comparison.from && !comparison.to;

  return (
    <Card title={ranked ? "Personal bests" : "Best results in the timeframe"}>
      {rows.length === 0 ? (
        <EmptyMessage>Nobody has a successful result here.</EmptyMessage>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className={headClass}>
              <tr>
                <td />
                <PersonHeadings persons={persons} />
              </tr>
            </thead>
            {(["single", "average"] as const).map((kind) => {
              const kindRows = rows
                .map(({ id, name, bests }) => ({
                  id,
                  name,
                  bests: bests.map((best) => best?.[kind] ?? null),
                }))
                .filter(({ bests }) => bests.some(Boolean));
              if (kindRows.length === 0) return null;
              const leading = kindRows.map(({ bests }) =>
                leaders(bests.map((best) => best?.result ?? null), true),
              );
              return (
                <tbody key={kind} className="divide-y divide-gray-100">
                  <GroupRow
                    label={kind === "single" ? "Single" : "Average"}
                    columns={persons.length}
                  />
                  {kindRows.map(({ id, name, bests }) => (
                    <Row
                      key={id}
                      lowest
                      label={name}
                      values={bests.map((best) => best?.result ?? null)}
                      cells={bests.map((best) => bestCell(best, id, kind))}
                    />
                  ))}
                  {kindRows.length > 1 && (
                    <Row
                      label={<span className="font-semibold">Events ahead in</span>}
                      values={persons.map((_, index) => leading.filter((row) => row[index]).length)}
                    />
                  )}
                </tbody>
              );
            })}
          </table>
        </div>
      )}
    </Card>
  );
}

/** Two competitors: the score of the rounds they met in, then the same by event. */
function Duel({ pair, comparison }: { pair: HeadToHead; comparison: Comparison }) {
  const [first, second] = comparison.persons;
  const names = new Map(comparison.events.map(({ id, name }) => [id, name]));
  const ties = pair.rounds - pair.wins1 - pair.wins2;
  return (
    <>
      <div className="px-4 py-4">
        <div className="flex items-end justify-between gap-4">
          <div>
            <p className="text-sm text-gray-600">{first.name}</p>
            <p className="text-3xl font-bold text-blue-600">{pair.wins1}</p>
          </div>
          <p className="pb-1 text-center text-sm text-gray-500">
            {pair.rounds} rounds, {ties} tied
          </p>
          <div className="text-right">
            <p className="text-sm text-gray-600">{second.name}</p>
            <p className="text-3xl font-bold text-amber-600">{pair.wins2}</p>
          </div>
        </div>
        <div className="mt-3 flex h-2 gap-0.5 overflow-hidden rounded bg-gray-100" aria-hidden>
          <span className="bg-blue-500" style={{ flexGrow: pair.wins1 }} />
          <span className="bg-gray-300" style={{ flexGrow: ties }} />
          <span className="bg-amber-500" style={{ flexGrow: pair.wins2 }} />
        </div>
      </div>
      {pair.events.length > 1 && (
        <div className="overflow-x-auto border-t border-gray-100">
          <table className="w-full text-sm">
            <thead className={headClass}>
              <tr>
                <th scope="col" className="px-4 py-2 text-left">Event</th>
                <th scope="col" className="px-3 py-2 text-right normal-case">{first.name}</th>
                <th scope="col" className="px-3 py-2 text-right normal-case">{second.name}</th>
                <th scope="col" className="px-3 py-2 text-right">Tied</th>
                <th scope="col" className="px-3 py-2 text-right">Rounds</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {pair.events.map(({ event_id, rounds, wins1, wins2 }) => (
                <tr key={event_id}>
                  <th scope="row" className={labelClass}>{names.get(event_id)}</th>
                  <td className={`px-3 py-2 text-right ${wins1 > wins2 ? leadClass : ""}`}>{wins1}</td>
                  <td className={`px-3 py-2 text-right ${wins2 > wins1 ? leadClass : ""}`}>{wins2}</td>
                  <td className="px-3 py-2 text-right text-gray-500">{rounds - wins1 - wins2}</td>
                  <td className="px-3 py-2 text-right text-gray-500">{rounds}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** Three or more: the score of every row against every column, linking to the two alone. */
function DuelMatrix({ comparison }: { comparison: Comparison }) {
  const { persons, head_to_head } = comparison;
  const [searchParams] = useSearchParams();
  const linkTo = (row: string, column: string) => {
    const params = new URLSearchParams(searchParams);
    params.set("ids", `${row},${column}`);
    return `/compare?${params}`;
  };
  const score = (row: string, column: string) => {
    for (const pair of head_to_head) {
      if (pair.wca_id1 === row && pair.wca_id2 === column)
        return { rounds: pair.rounds, won: pair.wins1, lost: pair.wins2 };
      if (pair.wca_id1 === column && pair.wca_id2 === row)
        return { rounds: pair.rounds, won: pair.wins2, lost: pair.wins1 };
    }
    return null;
  };
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className={headClass}>
            <tr>
              <td />
              {persons.map((person) => (
                <th key={person.wca_id} scope="col" className="px-3 py-2 text-right normal-case">
                  vs {person.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {persons.map((row) => (
              <tr key={row.wca_id}>
                <th scope="row" className={labelClass}>{row.name}</th>
                {persons.map((column) => {
                  const result = score(row.wca_id, column.wca_id);
                  return (
                    <td
                      key={column.wca_id}
                      className={`px-3 py-2 text-right whitespace-nowrap ${
                        result && result.won > result.lost ? leadClass : "text-gray-700"
                      }`}
                    >
                      {!result || result.rounds === 0 ? (
                        <span className="text-gray-400">—</span>
                      ) : (
                        <Link
                          to={linkTo(row.wca_id, column.wca_id)}
                          title={`Compare only ${row.name} and ${column.name}`}
                          className="hover:underline"
                        >
                          {result.won}–{result.lost}
                        </Link>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-gray-100 px-4 py-2 text-xs text-gray-500">
        Rounds the competitor on the left placed higher in, then lower. Tied rounds are left out.
        Click a score to compare the two alone.
      </p>
    </>
  );
}

function HeadToHeadCard({ comparison }: { comparison: Comparison }) {
  const { persons, head_to_head } = comparison;
  return (
    <Card title="Head to head">
      {head_to_head.every((pair) => pair.rounds === 0) ? (
        <EmptyMessage>No two of them were in the same round here.</EmptyMessage>
      ) : persons.length === 2 ? (
        <Duel pair={head_to_head[0]} comparison={comparison} />
      ) : (
        <DuelMatrix comparison={comparison} />
      )}
      {persons.length === 2 && head_to_head[0].competitions > 0 && (
        <p className="border-t border-gray-100 px-4 py-2 text-xs text-gray-500">
          Both competed at {head_to_head[0].competitions}{" "}
          {head_to_head[0].competitions === 1 ? "competition" : "competitions"}.
        </p>
      )}
    </Card>
  );
}

function Titles({ persons }: { persons: ComparedPerson[] }) {
  const titles = persons
    .flatMap((person) => person.titles.map((title) => ({ ...title, person })))
    .sort((a, b) => b.start_date.localeCompare(a.start_date));
  if (titles.length === 0) return null;
  return (
    <Card title="Championship titles">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className={headClass}>
            <tr>
              {["Date", "Champion", "Title", "Event", "Competition"].map((label) => (
                <th key={label} scope="col" className="px-4 py-2 text-left">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {titles.map((title) => (
              <tr
                key={`${title.competition_id}-${title.event_id}-${title.championship}-${title.person.wca_id}`}
              >
                <td className="px-4 py-2 whitespace-nowrap text-gray-500">
                  {formatDate(title.start_date)}
                </td>
                <td className="px-4 py-2 whitespace-nowrap text-gray-700">{title.person.name}</td>
                <td className="px-4 py-2 whitespace-nowrap text-gray-700">{title.championship}</td>
                <td className="px-4 py-2 whitespace-nowrap text-gray-700">{title.event_name}</td>
                <td className="px-4 py-2">
                  <CompetitionLink id={title.competition_id} name={title.competition_name} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export default function ComparisonView({ comparison }: { comparison: Comparison }) {
  return (
    <div className="space-y-6">
      <HeadToHeadCard comparison={comparison} />
      <Totals persons={comparison.persons} event={comparison.event} />
      <PersonalBests comparison={comparison} />
      <Titles persons={comparison.persons} />
    </div>
  );
}
