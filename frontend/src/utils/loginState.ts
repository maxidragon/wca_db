export const LOGIN_PATH = "/auth/login";
const PENDING_LOGIN = "wcaPendingLogin";

// Keep the shared link in this tab. Only the random state travels through WCA.
export function startLogin(storage: Storage, page: URL, remember = false): string {
  const state = crypto.randomUUID();
  const returnPath = page.pathname === LOGIN_PATH ? "/" : page.pathname + page.search + page.hash;
  storage.setItem(PENDING_LOGIN, JSON.stringify({ state, returnPath, remember }));
  return state;
}

export function consumeLogin(storage: Storage, callback: URL) {
  if (callback.pathname !== LOGIN_PATH) return null;
  const states = callback.searchParams.getAll("state");
  const saved = storage.getItem(PENDING_LOGIN);
  if (!saved || states.length !== 1 || !states[0]) return null;

  const pending = JSON.parse(saved);
  // An old callback must not consume a newer attempt in the same tab.
  if (states[0] !== pending?.state) return null;
  storage.removeItem(PENDING_LOGIN);
  const codes = callback.searchParams.getAll("code");
  if (callback.searchParams.has("error") || codes.length !== 1 || !codes[0]) return null;
  const returnPath: unknown = pending.returnPath;
  if (typeof returnPath !== "string" || !/^\/(?![/\\])/.test(returnPath)) return null;
  return { code: codes[0], returnPath, remember: pending.remember === true };
}
