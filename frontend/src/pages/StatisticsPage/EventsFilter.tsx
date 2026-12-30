import { useRef, useState } from "react";
import { useMediaQuery } from "@uidotdev/usehooks";
import { HiChevronDown, HiOutlineSearch } from "react-icons/hi";
import { eventSummary, matchingEvents, type Choice } from "./choices";

export function EventsFilter({
  events,
  selected,
  onChange,
}: {
  events: Choice[];
  selected: string[];
  onChange: (value: string) => void;
}) {
  // Match the form's Tailwind sm breakpoint. Both layouts edit the same draft.
  const mobile = useMediaQuery("(width < 40rem)");
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const visible = mobile ? matchingEvents(events, query) : events;
  const checkboxes = visible.map((event) => (
    <label
      key={event.id}
      className={
        "flex items-center gap-2 text-sm text-gray-600" +
        (mobile
          ? " min-h-11 px-3 has-checked:bg-blue-50 has-checked:text-blue-800"
          : "")
      }
    >
      <input
        type="checkbox"
        className={mobile ? "size-4 accent-blue-600" : undefined}
        checked={selected.includes(event.id)}
        onChange={(e) =>
          onChange(
            (e.target.checked
              ? [...selected, event.id]
              : selected.filter((id) => id !== event.id)
            ).join(","),
          )
        }
      />
      {event.name}
    </label>
  ));
  const presets = [
    { label: "All events", value: "" },
    { label: "2×2 to 5×5", value: "222,333,444,555" },
  ].map(({ label, value }) => (
    <button
      type="button"
      className="text-blue-600 hover:underline cursor-pointer"
      key={label}
      onClick={() => {
        onChange(value);
        setQuery("");
      }}
    >
      {label}
    </button>
  ));

  if (!mobile)
    return (
      <fieldset className="mt-4">
        <legend className="text-sm font-medium text-gray-700">
          Events{" "}
          <span className="font-normal text-gray-500">
            (none selected = all events)
          </span>
        </legend>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">{checkboxes}</div>
        <div className="mt-3 flex gap-4 text-sm">{presets}</div>
      </fieldset>
    );

  return (
    <div className="mt-4 text-sm font-medium text-gray-700">
      <span id="events-label">Events</span>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-labelledby="events-label events-summary"
        className="mt-1 flex min-h-11 items-center gap-2 w-full rounded-lg border border-gray-500 bg-white px-3 py-2 text-left focus-visible:outline-blue-600"
        onClick={() => {
          setQuery("");
          dialog.current?.showModal();
        }}
      >
        <span className="grow" id="events-summary">
          {eventSummary(events, selected)}
        </span>
        <HiChevronDown aria-hidden className="shrink-0" size={18} />
      </button>
      <dialog
        ref={dialog}
        aria-label="Events"
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
        className="m-auto w-[min(22rem,calc(100%_-_2rem))] rounded-xl bg-white text-gray-700 shadow-lg backdrop:bg-gray-900/25"
      >
        <div className="flex flex-col max-h-[85dvh] font-normal">
          <div className="px-3 pt-3 border-b border-gray-200">
            <div className="flex items-center justify-between gap-2 mb-2">
              <h2 className="font-semibold" tabIndex={-1}>
                Events
              </h2>
              <span role="status" className="text-gray-600">
                {selected.length
                  ? selected.length + " of " + events.length + " selected"
                  : "All " + events.length + " events"}
              </span>
            </div>
            <div className="relative">
              <HiOutlineSearch
                aria-hidden
                className="absolute left-3 top-3 text-gray-500 pointer-events-none"
                size={18}
              />
              <input
                type="search"
                aria-label="Search events"
                placeholder="Search events"
                className="w-full rounded-lg border border-gray-500 py-2 pl-10 pr-2 h-11 focus-visible:outline-blue-600"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
              />
            </div>
            <div className="flex min-h-11 justify-between gap-3">{presets}</div>
          </div>
          <div className="overflow-y-auto overscroll-contain max-h-[16.5rem]">
            {checkboxes}
            {!visible.length && (
              <p role="status" className="p-3">
                No matching events.{" "}
                <button
                  type="button"
                  className="text-blue-700 underline"
                  onClick={() => setQuery("")}
                >
                  Clear search
                </button>
              </p>
            )}
          </div>
          <div className="border-t border-gray-200 p-2 text-right">
            <button
              type="button"
              className="min-h-11 rounded-lg bg-blue-600 px-4 font-medium text-white hover:bg-blue-700"
              onClick={() => dialog.current?.close()}
            >
              Done
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
