import { backendRequest, SESSION_EXPIRED_EVENT } from "./request";

export interface WcaUserInfo {
  wcaUserId: number;
  wcaId: string | null;
  username: string;
  avatarUrl?: string;
  roles: string[];
}

// Migrate without reading the old bearer token or sending it back to the server.
try {
  localStorage.removeItem("wca_db_token");
  localStorage.removeItem("wca_db_user");
} catch {
  // Browser storage can be disabled.
}

// Keep the profile in memory for account-scoped lists and defaults. Tabs send only a
// notification and always ask the backend which account owns the current cookie.
let profile: WcaUserInfo | null | undefined;
export const getUserInfo = () => profile;
const channel = new BroadcastChannel("wca-db:session");
const changed = new EventTarget();
let pending: AbortController | undefined;

function setProfile(user: typeof profile) {
  pending?.abort();
  profile = user;
  changed.dispatchEvent(new Event("change"));
}

async function restore() {
  setProfile(undefined);
  const controller = new AbortController();
  pending = controller;
  try {
    const response = await backendRequest("auth/session", "GET", false, undefined, controller.signal);
    const user = response.ok ? (await response.json()).userInfo : null;
    if (!controller.signal.aborted) setProfile(user);
  } catch {
    if (!controller.signal.aborted) setProfile(null);
  }
}

export function subscribeSession(onChange: () => void) {
  const onShow = (event: PageTransitionEvent) => {
    if (event.persisted) void restore();
  };
  const expire = () => setProfile(null);
  changed.addEventListener("change", onChange);
  channel.addEventListener("message", restore);
  window.addEventListener("pageshow", onShow);
  window.addEventListener(SESSION_EXPIRED_EVENT, expire);
  if (profile === undefined) void restore();
  return () => {
    pending?.abort();
    changed.removeEventListener("change", onChange);
    channel.removeEventListener("message", restore);
    window.removeEventListener("pageshow", onShow);
    window.removeEventListener(SESSION_EXPIRED_EVENT, expire);
  };
}

export async function loginWithWca(code: string, redirectUri: string, remember: boolean) {
  const response = await backendRequest("auth/wca/login", "POST", false, {
    code,
    redirectUri,
    remember,
  });
  const data = await response.json();
  if (!response.ok || !data.userInfo) throw new Error("Login failed");
  setProfile(data.userInfo);
  channel.postMessage(null);
}

export async function logout() {
  const response = await backendRequest("auth/logout", "POST", false);
  if (!response.ok) throw new Error("Logout failed");
  setProfile(null);
  channel.postMessage(null);
}
