const keys = { query: "localQueries", params: "savedQualificationViews" };
type Field = keyof typeof keys;
type Item<F extends Field> = { name: string } & Record<F, string>;

function parse<F extends Field>(raw: string | null, field: F): Item<F>[] {
  const values = JSON.parse(raw ?? "[]");
  if (!Array.isArray(values) || !values.every(
    (item) => typeof item?.name === "string" && typeof item[field] === "string",
  )) throw new Error("Invalid saved list");
  return values;
}

/** A snapshot belongs to the account that opened it, even if another tab changes login. */
export function readSavedList<F extends Field>(storage: Storage, field: F, userId: unknown) {
  if (typeof userId !== "number" || !Number.isSafeInteger(userId) || userId <= 0) return null;
  try {
    const legacyKey = keys[field];
    const key = `${legacyKey}:${userId}`;
    const raw = storage.getItem(key);
    const legacy = storage.getItem(legacyKey);
    return {
      field, userId, key, legacyKey, raw,
      items: parse(raw, field),
      hasLegacy: Boolean(legacy && legacy !== "[]"),
    };
  } catch {
    // Don't overwrite unreadable or damaged data with an empty list.
    return null;
  }
}

type SavedList<F extends Field> = NonNullable<ReturnType<typeof readSavedList<F>>>;

export function writeSavedList<F extends Field>(
  storage: Storage,
  list: SavedList<F>,
  activeId: unknown,
  change: Item<F>[] | "import",
): SavedList<F> {
  if (activeId !== list.userId || storage.getItem(list.key) !== list.raw) {
    throw new Error("The account or saved list changed in another tab. Reload before saving.");
  }
  const importing = change === "import";
  const items = importing
    ? [...list.items, ...parse(storage.getItem(list.legacyKey), list.field)]
    : change;
  const raw = JSON.stringify(items);
  storage.setItem(list.key, raw);
  // A full storage quota must leave the originals intact.
  if (importing) storage.removeItem(list.legacyKey);
  return { ...list, items, raw, hasLegacy: list.hasLegacy && !importing };
}
