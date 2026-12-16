import { Pool, RowDataPacket } from "mysql2/promise";

/**
 * Keeps the results of expensive computations for the current export. A key is the export
 * timestamp plus the caller's identity, so a new import invalidates every entry; the `size`
 * most recently used are kept. Concurrent requests for one key share the running computation,
 * including a client retrying a request it gave up on. A failed computation is not kept.
 */
export function createExportCache<T>(pool: Pool, size: number) {
  const cache = new Map<string, T>();
  const pending = new Map<string, Promise<T>>();

  return async (identity: unknown[], compute: () => Promise<T>): Promise<T> => {
    const [[metadata]] = await pool.query<RowDataPacket[]>(
      "SELECT value FROM wca_statistics_metadata WHERE field = 'export_timestamp' LIMIT 1",
    );
    const key = JSON.stringify([metadata?.value ?? null, ...identity]);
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
          if (metadata?.value) {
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
