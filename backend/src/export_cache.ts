import { Pool, RowDataPacket } from "mysql2/promise";

/**
 * Keeps the results of expensive computations for the current export. A key is the export
 * timestamp plus the caller's identity, so a new import invalidates every entry; the `size`
 * most recently used are kept. Concurrent requests for one key share the running computation,
 * including a client retrying a request it gave up on. A failed computation is not kept.
 */
export function createExportCache<T>(pool: Pool, size: number, { includeRanks = false } = {}) {
  const cache = new Map<string, T>();
  const pending = new Map<string, Promise<T>>();

  return async (identity: unknown[], compute: () => Promise<T>): Promise<T> => {
    const [rows] = await pool.query<RowDataPacket[]>(
      includeRanks
        ? `SELECT value, (SELECT value FROM wca_statistics_metadata
                          WHERE field = 'ranks_export_timestamp' LIMIT 1) AS ranks
           FROM wca_statistics_metadata WHERE field = 'export_timestamp' LIMIT 1`
        : "SELECT value FROM wca_statistics_metadata WHERE field = 'export_timestamp' LIMIT 1",
    ).catch((error: { code?: string }) => {
      // Nemeses can still run against a dump without export metadata.
      if (includeRanks && error.code === "ER_NO_SUCH_TABLE") return [[]] as const;
      throw error;
    });
    const metadata = rows[0];
    const key = JSON.stringify([metadata?.value, metadata?.ranks, ...identity]);
    if (cache.has(key)) {
      const hit = cache.get(key)!;
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    let work = pending.get(key);
    if (!work) {
      work = compute()
        .then((value) => {
          // Without an export timestamp nothing says when the data changes, so keep nothing.
          if (metadata?.value && (!includeRanks || metadata.ranks)) {
            cache.set(key, value);
            while (cache.size > size) cache.delete(cache.keys().next().value!);
          }
          return value;
        })
        .finally(() => pending.delete(key));
      pending.set(key, work);
    }
    return work;
  };
}
