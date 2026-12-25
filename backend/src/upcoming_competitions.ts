import { Pool, RowDataPacket } from "mysql2/promise";

export class UpcomingCompetitionsInputError extends Error {}

export const REGISTRATION_STATUSES = ["not_open", "open", "full", "closed"] as const;
export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];

export const DURATIONS = ["any", "single", "multi"] as const;
export type Duration = (typeof DURATIONS)[number];
/** `only`: every day is a Saturday or a Sunday. `includes`: at least one day is. */
export const WEEKEND_MODES = ["any", "only", "includes"] as const;
export type WeekendMode = (typeof WEEKEND_MODES)[number];

export const REGISTERED_MODES = ["all", "only", "hide"] as const;
export type RegisteredMode = (typeof REGISTERED_MODES)[number];

/** Registrations that still hold, or may still get, a place; cancelled and rejected ones do not. */
export const MY_REGISTRATION_STATUSES = ["accepted", "pending", "waiting_list"] as const;
export type MyRegistrationStatus = (typeof MY_REGISTRATION_STATUSES)[number];

export const SORTS = ["date", "distance"] as const;
export type Sort = (typeof SORTS)[number];

export const CHAMPIONSHIP_MODES = ["include", "exclude", "only"] as const;
export type ChampionshipMode = (typeof CHAMPIONSHIP_MODES)[number];

const WORLD = "World";

export interface Championship {
  type: string;
  name: string;
}

/** A competition as read from the export; the registration status depends on the time asked. */
export interface UpcomingCompetition {
  id: string;
  name: string;
  city: string;
  country_id: string;
  country_name: string;
  country_iso2: string | null;
  continent_id: string;
  start_date: string;
  end_date: string;
  latitude: number | null;
  longitude: number | null;
  competitor_limit: number | null;
  accepted_registrations: number;
  registration_open: string | null;
  registration_close: string | null;
  championships: Championship[];
  events: string[];
}

export interface UpcomingCompetitionsOptions {
  regions: { id: string; name: string; kind: "world" | "continent" | "country" }[];
  events: { id: string; name: string }[];
}

export interface UpcomingCompetitionsFilters {
  q: string;
  region: string;
  from: string | null;
  to: string | null;
  events: string[];
  championships: ChampionshipMode;
  min_limit: number | null;
  max_limit: number | null;
  registration: RegistrationStatus[];
  new_countries: boolean;
  near: { latitude: number; longitude: number } | null;
  radius_km: number | null;
  sort: Sort;
  duration: Duration;
  weekend: WeekendMode;
  registered: RegisteredMode;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LIMIT_FILTER = 100000;
// Half the Earth's circumference: every point is within it.
const MAX_RADIUS_KM = 20038;
const DECIMAL_RE = /^-?\d{1,3}(\.\d+)?$/;

export function isValidDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function list(value: unknown): string[] {
  if (value === undefined || value === "") return [];
  if (typeof value !== "string") throw new UpcomingCompetitionsInputError("Malformed filter");
  return [...new Set(value.split(",").map((part) => part.trim()).filter(Boolean))];
}

function scalar(query: Record<string, unknown>, key: string): string {
  const value = query[key];
  if (value === undefined) return "";
  if (typeof value !== "string") throw new UpcomingCompetitionsInputError(`Malformed ${key}`);
  return value.trim();
}

function limitBound(query: Record<string, unknown>, key: string): number | null {
  const value = scalar(query, key);
  if (!value) return null;
  if (!/^\d+$/.test(value) || Number(value) > MAX_LIMIT_FILTER) {
    throw new UpcomingCompetitionsInputError(`${key} must be a whole number of competitors`);
  }
  return Number(value);
}

/** Reads the filters from a query string, rejecting anything the options do not know. */
export function parseUpcomingCompetitionsFilters(
  query: Record<string, unknown>,
  options: UpcomingCompetitionsOptions,
): UpcomingCompetitionsFilters {
  const q = scalar(query, "q");
  if (q.length > 100) throw new UpcomingCompetitionsInputError("Search must be at most 100 characters");

  const region = scalar(query, "region") || WORLD;
  if (!options.regions.some((r) => r.id === region)) {
    throw new UpcomingCompetitionsInputError("Unknown region");
  }

  const from = scalar(query, "from") || null;
  const to = scalar(query, "to") || null;
  for (const [key, value] of [["from", from], ["to", to]] as const) {
    if (value !== null && !isValidDate(value)) {
      throw new UpcomingCompetitionsInputError(`${key} must be a date (YYYY-MM-DD)`);
    }
  }
  if (from && to && from > to) throw new UpcomingCompetitionsInputError("from must not be after to");

  const events = list(query.events);
  if (events.some((id) => !options.events.some((e) => e.id === id))) {
    throw new UpcomingCompetitionsInputError("Unknown event");
  }

  const championships = (scalar(query, "championships") || "include") as ChampionshipMode;
  if (!CHAMPIONSHIP_MODES.includes(championships)) {
    throw new UpcomingCompetitionsInputError("championships must be one of include, exclude, only");
  }

  const min_limit = limitBound(query, "min_limit");
  const max_limit = limitBound(query, "max_limit");
  if (min_limit !== null && max_limit !== null && min_limit > max_limit) {
    throw new UpcomingCompetitionsInputError("min_limit must not be above max_limit");
  }

  const registration = list(query.registration) as RegistrationStatus[];
  if (registration.some((status) => !REGISTRATION_STATUSES.includes(status))) {
    throw new UpcomingCompetitionsInputError(
      `registration must be a list of ${REGISTRATION_STATUSES.join(", ")}`,
    );
  }

  const newCountries = scalar(query, "new_countries");
  if (newCountries !== "" && newCountries !== "0" && newCountries !== "1") {
    throw new UpcomingCompetitionsInputError("new_countries must be 0 or 1");
  }

  const nearValue = scalar(query, "near");
  let near: UpcomingCompetitionsFilters["near"] = null;
  if (nearValue) {
    const parts = nearValue.split(",").map((part) => part.trim());
    const [latitude, longitude] = parts.map(Number);
    if (
      parts.length !== 2 ||
      !parts.every((part) => DECIMAL_RE.test(part)) ||
      Math.abs(latitude) > 90 ||
      Math.abs(longitude) > 180
    ) {
      throw new UpcomingCompetitionsInputError("near must be latitude,longitude in degrees");
    }
    near = { latitude, longitude };
  }

  const radiusValue = scalar(query, "radius_km");
  let radius_km: number | null = null;
  if (radiusValue) {
    if (!/^\d+$/.test(radiusValue) || Number(radiusValue) < 1 || Number(radiusValue) > MAX_RADIUS_KM) {
      throw new UpcomingCompetitionsInputError(`radius_km must be a whole number from 1 to ${MAX_RADIUS_KM}`);
    }
    if (!near) throw new UpcomingCompetitionsInputError("radius_km needs near");
    radius_km = Number(radiusValue);
  }

  const sort = (scalar(query, "sort") || "date") as Sort;
  if (!SORTS.includes(sort)) throw new UpcomingCompetitionsInputError("sort must be date or distance");
  if (sort === "distance" && !near) throw new UpcomingCompetitionsInputError("Sorting by distance needs near");

  const duration = (scalar(query, "duration") || "any") as Duration;
  if (!DURATIONS.includes(duration)) {
    throw new UpcomingCompetitionsInputError("duration must be one of any, single, multi");
  }
  // 0 and 1 are the values of the old checkbox, kept so that shared links still work.
  const weekendParam = scalar(query, "weekend");
  const weekend = (
    weekendParam === "" || weekendParam === "0" ? "any" : weekendParam === "1" ? "only" : weekendParam
  ) as WeekendMode;
  if (!WEEKEND_MODES.includes(weekend)) {
    throw new UpcomingCompetitionsInputError("weekend must be one of any, only, includes");
  }

  const registered = (scalar(query, "registered") || "all") as RegisteredMode;
  if (!REGISTERED_MODES.includes(registered)) {
    throw new UpcomingCompetitionsInputError("registered must be one of all, only, hide");
  }

  return {
    q,
    region,
    from,
    to,
    events,
    championships,
    min_limit,
    max_limit,
    registration,
    new_countries: newCountries === "1",
    near,
    radius_km,
    sort,
    duration,
    weekend,
    registered,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

const isWeekendDay = (day: number) => {
  const weekday = new Date(day * DAY_MS).getUTCDay();
  return weekday === 0 || weekday === 6;
};

/** Whether every day from start to end is a Saturday or a Sunday. */
export function heldOnWeekend(start: string, end: string): boolean {
  for (let day = dayNumber(start); day <= dayNumber(end); day++) {
    if (!isWeekendDay(day)) return false;
  }
  return true;
}

/** Whether at least one day from start to end is a Saturday or a Sunday. */
export function includesWeekend(start: string, end: string): boolean {
  for (let day = dayNumber(start); day <= dayNumber(end); day++) {
    if (isWeekendDay(day)) return true;
  }
  return false;
}

const EARTH_RADIUS_KM = 6371;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance in kilometres (haversine). */
export function distanceKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const dLat = radians(b.latitude - a.latitude);
  const dLon = radians(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The status the WCA website shows, in its order: before opening, after closing, full, open.
 * Full counts accepted registrations only; the export does not say who is waiting to pay.
 */
export function registrationStatus(
  competition: Pick<
    UpcomingCompetition,
    "registration_open" | "registration_close" | "competitor_limit" | "accepted_registrations"
  >,
  now: Date,
): RegistrationStatus {
  if (competition.registration_open && now < new Date(competition.registration_open)) return "not_open";
  if (competition.registration_close && new Date(competition.registration_close) < now) return "closed";
  if (
    competition.competitor_limit !== null &&
    competition.accepted_registrations >= competition.competitor_limit
  ) {
    return "full";
  }
  return "open";
}

// Multi-location competitions have a region instead of a country (XE, XA, …).
export const isMultiCountryRegion = (countryId: string) => countryId.startsWith("X");

export function filterUpcomingCompetitions(
  competitions: UpcomingCompetition[],
  filters: UpcomingCompetitionsFilters,
  context: {
    now: Date;
    regionKind: "world" | "continent" | "country";
    competedCountries: Set<string> | null;
    /** The viewer's registrations by competition; null when the viewer has no WCA account. */
    myRegistrations?: Map<string, MyRegistrationStatus> | null;
  },
) {
  const myRegistrations = context.myRegistrations ?? null;
  const term = filters.q.toLowerCase();
  const { near } = filters;
  const matches = competitions
    .map((competition) => ({
      ...competition,
      registration_status: registrationStatus(competition, context.now),
      my_registration: myRegistrations?.get(competition.id) ?? null,
      distance_km:
        near && competition.latitude !== null && competition.longitude !== null
          ? Math.round(distanceKm(near, { latitude: competition.latitude, longitude: competition.longitude }))
          : null,
    }))
    .filter((c) => {
      if (term && !c.name.toLowerCase().includes(term) && !c.city.toLowerCase().includes(term)) {
        return false;
      }
      if (context.regionKind === "continent" && c.continent_id !== filters.region) return false;
      if (context.regionKind === "country" && c.country_id !== filters.region) return false;
      if (filters.from && c.start_date < filters.from) return false;
      if (filters.duration === "single" && c.end_date !== c.start_date) return false;
      if (filters.duration === "multi" && c.end_date === c.start_date) return false;
      if (filters.weekend === "only" && !heldOnWeekend(c.start_date, c.end_date)) return false;
      if (filters.weekend === "includes" && !includesWeekend(c.start_date, c.end_date)) return false;
      if (filters.to && c.start_date > filters.to) return false;
      if (filters.events.some((id) => !c.events.includes(id))) return false;
      if (filters.championships === "exclude" && c.championships.length > 0) return false;
      if (filters.championships === "only" && c.championships.length === 0) return false;
      // A competition without a limit has no number to compare, so a bound leaves it out.
      if (filters.min_limit !== null || filters.max_limit !== null) {
        if (c.competitor_limit === null) return false;
        if (filters.min_limit !== null && c.competitor_limit < filters.min_limit) return false;
        if (filters.max_limit !== null && c.competitor_limit > filters.max_limit) return false;
      }
      if (filters.registration.length > 0 && !filters.registration.includes(c.registration_status)) {
        return false;
      }
      if (context.competedCountries) {
        if (isMultiCountryRegion(c.country_id)) return false;
        if (context.competedCountries.has(c.country_id)) return false;
      }
      if (filters.registered === "only" && !c.my_registration) return false;
      if (filters.registered === "hide" && c.my_registration) return false;
      // A venue without coordinates has no distance, so a radius leaves it out.
      if (filters.radius_km !== null && (c.distance_km === null || c.distance_km > filters.radius_km)) {
        return false;
      }
      return true;
    });
  if (filters.sort === "distance") {
    // Stable, so equal distances keep date order; competitions without a venue come last.
    matches.sort((a, b) => {
      if (a.distance_km === null || b.distance_km === null) {
        return (a.distance_km === null ? 1 : 0) - (b.distance_km === null ? 1 : 0);
      }
      return a.distance_km - b.distance_km;
    });
  }
  return matches;
}

function isoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// The website stores registration times in UTC; formatting them in SQL keeps the session's
// time zone out of it.
const UTC_TIMESTAMP = "%Y-%m-%dT%H:%i:%sZ";

/**
 * Every announced, not cancelled competition that has not ended by `today`, with what the
 * filters read. Coordinates are stored as millionths of a degree.
 */
export async function loadUpcomingCompetitions(pool: Pool, today: string): Promise<UpcomingCompetition[]> {
  const upcoming = `SELECT id FROM competitions
                    WHERE announced_at IS NOT NULL AND cancelled_at IS NULL AND end_date >= ?`;
  const [[competitions], [events], [registrations], [championships]] = await Promise.all([
    pool.query<RowDataPacket[]>(
      `SELECT c.id, c.name, c.city_name AS city, c.country_id,
              co.name AS country_name, co.iso2 AS country_iso2, co.continent_id,
              DATE_FORMAT(c.start_date, '%Y-%m-%d') AS start_date,
              DATE_FORMAT(c.end_date, '%Y-%m-%d') AS end_date,
              c.latitude, c.longitude, c.competitor_limit_enabled, c.competitor_limit,
              DATE_FORMAT(c.registration_open, '${UTC_TIMESTAMP}') AS registration_open,
              DATE_FORMAT(c.registration_close, '${UTC_TIMESTAMP}') AS registration_close
       FROM competitions c
       JOIN countries co ON co.id = c.country_id
       WHERE c.announced_at IS NOT NULL AND c.cancelled_at IS NULL AND c.end_date >= ?
       ORDER BY c.start_date, c.name`,
      [today],
    ),
    pool.query<RowDataPacket[]>(
      `SELECT ce.competition_id, ce.event_id
       FROM competition_events ce
       JOIN events e ON e.id = ce.event_id
       WHERE ce.competition_id IN (${upcoming})
       ORDER BY e.\`rank\``,
      [today],
    ),
    pool.query<RowDataPacket[]>(
      `SELECT competition_id, COUNT(*) AS accepted
       FROM registrations
       WHERE competing_status = 'accepted' AND is_competing = 1 AND deleted_at IS NULL
         AND competition_id IN (${upcoming})
       GROUP BY competition_id`,
      [today],
    ),
    // A championship type is "world", a continent ID, a country's ISO code, or a group of
    // countries such as "greater_china".
    pool.query<RowDataPacket[]>(
      `SELECT ch.competition_id, ch.championship_type AS type,
              ct.name AS continent_name, cn.name AS country_name
       FROM championships ch
       LEFT JOIN continents ct ON ct.id = ch.championship_type
       LEFT JOIN countries cn ON cn.iso2 = ch.championship_type
       WHERE ch.competition_id IN (${upcoming})
       ORDER BY ch.id`,
      [today],
    ),
  ]);

  const eventsBy = new Map<string, string[]>();
  for (const row of events) {
    const ids = eventsBy.get(row.competition_id) ?? [];
    ids.push(row.event_id);
    eventsBy.set(row.competition_id, ids);
  }
  const acceptedBy = new Map<string, number>(
    registrations.map((row) => [row.competition_id, Number(row.accepted)]),
  );
  const championshipsBy = new Map<string, Championship[]>();
  for (const row of championships) {
    const list = championshipsBy.get(row.competition_id) ?? [];
    list.push({ type: row.type, name: championshipName(row) });
    championshipsBy.set(row.competition_id, list);
  }

  return competitions.map((row) => ({
    id: row.id,
    name: row.name,
    city: row.city ?? "",
    country_id: row.country_id,
    country_name: row.country_name,
    country_iso2: row.country_iso2 ?? null,
    continent_id: row.continent_id,
    start_date: row.start_date,
    end_date: row.end_date,
    latitude: coordinate(row.latitude),
    longitude: coordinate(row.longitude),
    competitor_limit:
      row.competitor_limit_enabled && row.competitor_limit ? Number(row.competitor_limit) : null,
    accepted_registrations: acceptedBy.get(row.id) ?? 0,
    registration_open: row.registration_open ?? null,
    registration_close: row.registration_close ?? null,
    championships: championshipsBy.get(row.id) ?? [],
    events: eventsBy.get(row.id) ?? [],
  }));
}

export function championshipName(row: RowDataPacket): string {
  if (row.type === "world") return "World";
  if (row.continent_name) return row.continent_name;
  if (row.country_name) return row.country_name;
  return String(row.type)
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

// A venue nobody placed is stored as 0, 0; that is in the Gulf of Guinea, not a venue.
function coordinate(value: unknown): number | null {
  if (value === null || value === undefined || Number(value) === 0) return null;
  return Number(value) / 1e6;
}

export async function loadUpcomingCompetitionsOptions(pool: Pool): Promise<UpcomingCompetitionsOptions> {
  const [[continents], [countries], [events]] = await Promise.all([
    pool.query<RowDataPacket[]>("SELECT id, name FROM continents ORDER BY name"),
    pool.query<RowDataPacket[]>(
      "SELECT id, name FROM countries WHERE id NOT LIKE 'X%' ORDER BY name",
    ),
    pool.query<RowDataPacket[]>("SELECT id, name FROM events WHERE `rank` < 900 ORDER BY `rank`"),
  ]);
  return {
    regions: [
      { id: WORLD, name: "World", kind: "world" },
      ...continents.map((r) => ({ id: r.id as string, name: r.name as string, kind: "continent" as const })),
      ...countries.map((r) => ({ id: r.id as string, name: r.name as string, kind: "country" as const })),
    ],
    events: events.map((r) => ({ id: r.id, name: r.name })),
  };
}

/** Countries of every competition the competitor has a result from. */
/**
 * The viewer's own competing registrations that still count, by competition. Read through the
 * index on user_id, so it costs one lookup per request.
 */
export async function myRegistrations(
  pool: Pool,
  userId: number,
  today: string,
): Promise<Map<string, MyRegistrationStatus>> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT reg.competition_id, reg.competing_status
     FROM registrations reg
     JOIN competitions c ON c.id = reg.competition_id
     WHERE reg.user_id = ? AND reg.is_competing = 1 AND reg.deleted_at IS NULL
       AND reg.competing_status IN (?) AND c.end_date >= ?`,
    [userId, MY_REGISTRATION_STATUSES, today],
  );
  return new Map(rows.map((row) => [row.competition_id as string, row.competing_status as MyRegistrationStatus]));
}

export async function competedCountries(pool: Pool, wcaId: string): Promise<Set<string>> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT c.country_id
     FROM results r
     JOIN competitions c ON c.id = r.competition_id
     WHERE r.person_id = ?`,
    [wcaId],
  );
  return new Set(rows.map((row) => row.country_id as string));
}

/**
 * Serves the upcoming competitions. They are a few thousand rows at most, so they are read
 * once per export and day, and every filter is applied in memory.
 */
export function createUpcomingCompetitionsService(pool: Pool) {
  let cached: { key: string; work: Promise<[UpcomingCompetition[], UpcomingCompetitionsOptions]> } | null =
    null;

  const load = async () => {
    const [[metadata]] = await pool.query<RowDataPacket[]>(
      "SELECT value FROM wca_statistics_metadata WHERE field = 'export_timestamp' LIMIT 1",
    );
    const today = isoDate(new Date());
    const key = JSON.stringify([metadata?.value ?? null, today]);
    // Without an export timestamp nothing says when the data changes, so keep nothing.
    if (cached?.key === key && metadata?.value) return cached.work;
    const work = Promise.all([
      loadUpcomingCompetitions(pool, today),
      loadUpcomingCompetitionsOptions(pool),
    ]);
    cached = { key, work };
    work.catch(() => {
      if (cached?.work === work) cached = null;
    });
    return work;
  };

  return {
    async options() {
      return (await load())[1];
    },
    /**
     * `viewer.userId` is the WCA account, which registrations belong to even before the
     * competitor has a WCA ID; `viewer.wcaId` is the competitor, whom results belong to.
     */
    async get(
      query: Record<string, unknown>,
      viewer: { wcaId: string | null; userId: number | null },
    ) {
      const viewerWcaId = viewer.wcaId;
      const [competitions, options] = await load();
      const filters = parseUpcomingCompetitionsFilters(query, options);
      if (filters.registered !== "all" && viewer.userId === null) {
        throw new UpcomingCompetitionsInputError(
          "Filtering by your registrations needs a WCA account",
        );
      }
      if (filters.new_countries && !viewerWcaId) {
        throw new UpcomingCompetitionsInputError(
          "Filtering by countries you have not competed in needs an account with a WCA ID",
        );
      }
      const [competed, registrations] = await Promise.all([
        filters.new_countries ? competedCountries(pool, viewerWcaId!) : null,
        viewer.userId === null ? null : myRegistrations(pool, viewer.userId, isoDate(new Date())),
      ]);
      const regionKind = options.regions.find((r) => r.id === filters.region)!.kind;
      const matches = filterUpcomingCompetitions(competitions, filters, {
        now: new Date(),
        regionKind,
        competedCountries: competed,
        myRegistrations: registrations,
      });
      return {
        competitions: matches,
        total: matches.length,
        viewer_wca_id: viewerWcaId,
        can_filter_registrations: viewer.userId !== null,
        competed_countries: competed
          ? [...competed].filter((id) => !isMultiCountryRegion(id)).length
          : null,
      };
    },
  };
}
