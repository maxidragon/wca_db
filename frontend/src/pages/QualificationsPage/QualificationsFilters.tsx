import { COMPETED_PRESETS, WORLD, type Region } from "./requirements";

/**
 * The region and competed filters. They are shown before any list has loaded, so a region or
 * date can be set while a custom set is still being written, and they carry over to whatever
 * competition or set is shown next.
 */
export default function QualificationsFilters({
  region,
  competed,
  regions,
  update,
}: {
  region: string;
  /** A competed preset id, a YYYY-MM-DD date, or empty for any time. */
  competed: string;
  regions: Region[];
  update: (changes: Record<string, string | null>) => void;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-2">
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium text-gray-700">
        Region
        <select
          aria-label="Region"
          value={region}
          onChange={(e) =>
            update({ region: e.target.value === WORLD ? null : e.target.value, page: null })
          }
          className="max-w-full rounded border border-gray-300 bg-white px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-400"
        >
          <option value={WORLD}>World</option>
          {(["continent", "country"] as const).map((kind) => (
            <optgroup key={kind} label={kind === "continent" ? "Continents" : "Countries"}>
              {regions
                .filter((r) => r.kind === kind)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <span className="font-normal text-gray-500">by current nationality</span>
      </label>
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium text-gray-700">
        Competed
        <select
          aria-label="Competed"
          value={
            competed === "" || COMPETED_PRESETS.some((preset) => preset.id === competed)
              ? competed
              : "date"
          }
          onChange={(e) => {
            const value = e.target.value;
            // A date starts from a year ago, which the field beside it then changes.
            const since = new Date();
            since.setFullYear(since.getFullYear() - 1);
            update({
              competed:
                value === ""
                  ? null
                  : value === "date"
                    ? since.toISOString().slice(0, 10)
                    : value,
              page: null,
            });
          }}
          className="max-w-full rounded border border-gray-300 bg-white px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-400"
        >
          <option value="">Any time</option>
          {COMPETED_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
          <option value="date">Since a date</option>
        </select>
        {/^\d{4}-\d{2}-\d{2}$/.test(competed) && (
          <input
            type="date"
            aria-label="Competed since"
            value={competed}
            onChange={(e) => e.target.value && update({ competed: e.target.value, page: null })}
            className="max-w-full rounded border border-gray-300 bg-white px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-400"
          />
        )}
      </label>
    </div>
  );
}
