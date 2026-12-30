import { useLayoutEffect, useRef, useState } from "react";
import { HiCheck, HiChevronDown, HiOutlineSearch, HiX } from "react-icons/hi";
import { statisticGroups, type Choice } from "./choices";

export function StatisticPicker({
  statistics,
  selected,
  onChange,
}: {
  statistics: Choice[];
  selected?: Choice;
  onChange: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  // Only picking an option changes the form. A null query closes the popup.
  const [query, setQuery] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string>();
  const open = query !== null;
  const matches = open ? statisticGroups(statistics, query) : [];
  const options = matches.flatMap((group) => group.items);
  const current = highlight ?? (query ? undefined : selected?.id);
  const activeIndex = Math.max(
    0,
    options.findIndex((item) => item.id === current),
  );
  const active = options[activeIndex];
  const activeRow = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    activeRow.current?.scrollIntoView({ block: "nearest" });
    if (!open && document.activeElement === input.current)
      input.current?.select();
  }, [open, active?.id, query]);

  function search(text: string | null) {
    setQuery(text);
    setHighlight(undefined);
  }
  function choose(key: string) {
    onChange(key);
    search(null);
  }
  return (
    <div
      className="relative text-sm text-gray-700"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) search(null);
      }}
    >
      <label htmlFor="statistic" className="block font-medium">
        Statistic
      </label>
      <div className="relative mt-1">
        <HiOutlineSearch
          aria-hidden
          className="absolute top-1/2 -translate-y-1/2 left-3 text-gray-500 pointer-events-none"
          size={18}
        />
        <input
          id="statistic"
          ref={input}
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? "statistics-list" : undefined}
          aria-activedescendant={
            open && active ? "statistic-" + active.id : undefined
          }
          className="w-full rounded-lg border border-gray-500 bg-white pl-10 pr-10 py-2 max-sm:min-h-11 font-medium focus:outline-none focus:ring-2 focus:ring-blue-400"
          value={query ?? selected?.name ?? "Unknown statistic"}
          placeholder="Search statistics"
          onFocus={() => {
            if (!open) search("");
          }}
          onClick={() => {
            if (!open) search("");
          }}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape" && open) {
              e.preventDefault();
              search(null);
            }
            if (e.key === "Enter" && open) {
              e.preventDefault();
              if (active) choose(active.id);
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!open) {
                search("");
                return;
              }
              const index = activeIndex + (e.key === "ArrowDown" ? 1 : -1);
              setHighlight(
                options[Math.min(options.length - 1, Math.max(0, index))]?.id,
              );
            }
          }}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={
            query
              ? "Clear search"
              : open
                ? "Close list"
                : "Show statistics list"
          }
          className="absolute inset-y-0 right-0 grid w-10 cursor-pointer place-items-center text-gray-600 hover:text-blue-700"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            input.current?.focus();
            search(open && !query ? null : "");
          }}
        >
          {query ? (
            <HiX size={18} />
          ) : (
            <HiChevronDown className={open ? "rotate-180" : ""} size={19} />
          )}
        </button>
      </div>
      {open && (
        <div className="absolute z-20 mt-1 left-0 right-0 rounded-lg bg-white border border-gray-300 shadow-lg max-h-[min(25.375rem,51dvh)] overflow-y-auto overscroll-contain">
          <div
            role="status"
            className={options.length ? "sr-only" : "p-4 text-gray-600"}
          >
            {options.length
              ? options.length +
                (options.length === 1 ? " statistic" : " statistics")
              : "No matches. Try a different name or category."}
          </div>
          <div
            role="listbox"
            aria-label="Statistics"
            id="statistics-list"
            onMouseDown={(e) => e.preventDefault()}
          >
            {matches.map(({ title, items }) => (
              <div key={title} role="group" aria-label={title}>
                <div
                  aria-hidden
                  className="bg-gray-100 text-gray-700 text-xs font-semibold px-3 py-2"
                >
                  {title}
                </div>
                {items.map((item) => (
                  <div
                    key={item.id}
                    id={"statistic-" + item.id}
                    ref={active?.id === item.id ? activeRow : undefined}
                    role="option"
                    aria-selected={selected?.id === item.id}
                    aria-label={item.name}
                    className={
                      "scroll-mt-8 flex gap-2 min-h-11 items-center justify-between cursor-pointer px-3 py-2 hover:bg-blue-50 active:bg-blue-100 " +
                      (active?.id === item.id
                        ? "bg-blue-100 text-blue-900 "
                        : "") +
                      (selected?.id === item.id
                        ? "font-semibold text-blue-700"
                        : "")
                    }
                    onClick={() => {
                      choose(item.id);
                      input.current?.blur();
                    }}
                  >
                    <span className="flex items-center gap-2">
                      {item.name}
                      {selected?.id === item.id && (
                        <HiCheck size={17} aria-hidden className="shrink-0" />
                      )}
                    </span>
                    <span className="hidden md:block text-right text-gray-600 text-[13px] font-normal">
                      {item.question}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
