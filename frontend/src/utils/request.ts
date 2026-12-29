/** Dispatched when the API no longer accepts the browser session. */
export const SESSION_EXPIRED_EVENT = "wca-db:session-expired";

const BACKEND_ORIGIN = import.meta.env.PROD
  ? "/server"
  : (import.meta.env.VITE_BACKEND_ORIGIN ?? "http://localhost:3001");

export const backendRequest = async (
  path: string,
  method: "GET" | "POST" = "GET",
  auth = true,
  body?: unknown,
  signal?: AbortSignal,
): Promise<Response> => {
  const response = await fetch(`${BACKEND_ORIGIN}/${path}`, {
    method,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-WCA-DB": "browser",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  if (auth && response.status === 401) {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  }
  return response;
};
