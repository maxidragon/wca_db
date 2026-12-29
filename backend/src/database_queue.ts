// Allow two more batches of work to wait through a burst. mysql2 counts
// connection requests, so a page and its simultaneous count use two slots.
export function poolLimits(connectionLimit: number) {
  return { connectionLimit, queueLimit: 2 * connectionLimit };
}

export class QueueFullError extends Error {}

export function isQueueFull(error: unknown): boolean {
  // mysql2 rejects both query() and getConnection() with a plain Error, no code.
  // Leave SQL errors with a server error code to the usual diagnostics.
  return (
    error instanceof QueueFullError ||
    (error instanceof Error && !("code" in error) && error.message === "Queue limit reached.")
  );
}
