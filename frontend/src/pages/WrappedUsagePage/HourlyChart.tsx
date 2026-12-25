import { useState, type KeyboardEvent, type PointerEvent } from "react";
import type { HourCount } from "./types";

/** At most this many steps on the axis. */
const MAX_STEPS = 4;

const hourOf = (date: Date) =>
  date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const dayOf = (date: Date) =>
  date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });

/** The values on the axis from the top down, in round steps that just cover the highest bar. */
function axisValues(highest: number): number[] {
  const least = Math.max(1, highest / MAX_STEPS);
  const magnitude = 10 ** Math.floor(Math.log10(least));
  const step = ([1, 2, 5].find((factor) => factor * magnitude >= least) ?? 10) * magnitude;
  const steps = Math.max(1, Math.ceil(highest / step));
  return Array.from({ length: steps + 1 }, (_, i) => (steps - i) * step);
}

/** One bar an hour, the last one for the hour that is still going on. */
const HourlyChart = ({ hours }: { hours: HourCount[] }) => {
  const [active, setActive] = useState<number | null>(null);
  const axis = axisValues(Math.max(...hours.map(({ people }) => people)));
  const top = axis[0];
  const shown = active === null ? null : hours[active];
  // Labels every few hours of a single day, or every midnight of several.
  const several = hours.length > 48;

  const labelOf = (start: string) => {
    const date = new Date(start);
    if (several) return date.getHours() === 0 ? dayOf(date) : null;
    return date.getHours() % 6 === 0 ? hourOf(date) : null;
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const index = Math.floor(((event.clientX - left) / width) * hours.length);
    setActive(Math.min(hours.length - 1, Math.max(0, index)));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = hours.length - 1;
    const from = active ?? last;
    const to = {
      ArrowLeft: Math.max(0, from - 1),
      ArrowRight: Math.min(last, from + 1),
      Home: 0,
      End: last,
      Escape: null,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setActive(to);
  };

  const describe = ({ start, people, opens }: HourCount) =>
    `${dayOf(new Date(start))}, ${hourOf(new Date(start))}: ${people} competitors, ${opens} opens`;

  return (
    <div className="flex gap-2 text-xs text-gray-500">
      <div className="flex h-56 flex-col justify-between text-right tabular-nums" aria-hidden="true">
        {axis.map((value) => (
          <span key={value} className="h-0 leading-none -translate-y-1.5">
            {value.toLocaleString()}
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div
          role="slider"
          tabIndex={0}
          aria-label="Competitors by hour"
          aria-valuemin={0}
          aria-valuemax={hours.length - 1}
          aria-valuenow={active ?? hours.length - 1}
          aria-valuetext={describe(shown ?? hours[hours.length - 1])}
          className="relative h-56 touch-pan-y rounded-sm outline-offset-4 focus-visible:outline-2 focus-visible:outline-blue-500"
          onPointerMove={onPointerMove}
          onPointerDown={onPointerMove}
          onPointerLeave={(event) => {
            // Lifting a finger is leaving too; there the hour stays until a tap elsewhere.
            if (event.pointerType !== "touch") setActive(null);
          }}
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible")) setActive(hours.length - 1);
          }}
          onBlur={() => setActive(null)}
          onKeyDown={onKeyDown}
        >
          <div className="absolute inset-0 flex flex-col justify-between" aria-hidden="true">
            {axis.map((value) => (
              <div key={value} className="h-px bg-gray-200" />
            ))}
          </div>
          <div className="absolute inset-0 flex items-end">
            {hours.map(({ start, people }, index) => (
              <div key={start} className="flex h-full min-w-0 flex-1 items-end justify-center">
                <div
                  className={`w-4/5 max-w-6 rounded-t-sm ${
                    index === active
                      ? "bg-blue-700"
                      : index === hours.length - 1
                        ? "bg-blue-300"
                        : "bg-blue-500"
                  }`}
                  // Even one competitor in a busy week leaves a mark.
                  style={{ height: `${(people / top) * 100}%`, minHeight: people > 0 ? 2 : 0 }}
                />
              </div>
            ))}
          </div>
          {shown && active !== null && (
            <div
              className="pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-lg border border-gray-200 bg-white px-3 py-2 shadow-lg"
              style={
                active < hours.length / 2
                  ? { left: `calc(${((active + 1) / hours.length) * 100}% + 4px)` }
                  : { right: `calc(${((hours.length - active) / hours.length) * 100}% + 4px)` }
              }
            >
              <p className="text-sm font-semibold text-gray-900">
                {shown.people.toLocaleString()} competitors
              </p>
              <p>{shown.opens.toLocaleString()} opens</p>
              <p>
                {dayOf(new Date(shown.start))}, {hourOf(new Date(shown.start))}
                {active === hours.length - 1 && " (so far)"}
              </p>
            </div>
          )}
        </div>
        <div className="relative mt-2 h-4" aria-hidden="true">
          {hours.map(({ start }, index) => {
            const label = labelOf(start);
            // One at the very edge would stick out of the card.
            if (!label || index > hours.length * 0.95) return null;
            return (
              <span
                key={start}
                className={`absolute whitespace-nowrap ${several ? "max-sm:nth-[even]:hidden" : ""}`}
                style={{ left: `${(index / hours.length) * 100}%` }}
              >
                {label}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default HourlyChart;
