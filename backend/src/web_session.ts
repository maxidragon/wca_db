import { CookieOptions, Request, Response } from "express"

export const SESSION_SECONDS = 7 * 24 * 60 * 60

export function webSessionSettings(development: boolean, configuredOrigin?: string) {
  const origin = configuredOrigin || (development ? "http://localhost:5173" : undefined)
  const frontend = origin && URL.canParse(origin) ? new URL(origin) : undefined
  // Only the local dev server runs without HTTPS and the /server reverse proxy.
  const local = development && frontend !== undefined
    && ["localhost", "127.0.0.1", "[::1]"].includes(frontend.hostname)
  const secure = !local || frontend.protocol !== "http:"
  const name = local ? "wca_db_dev_session" : "__Secure-wca_db_session"
  const options: CookieOptions = {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: local ? "/" : "/server",
  }
  // Without a configured frontend the reverse-proxied site needs no cross-origin access.
  const frontendOrigin = frontend && (!secure || frontend.protocol === "https:") ? frontend.origin : false
  return { name, options, frontendOrigin }
}

const { frontendOrigin, name, options } = webSessionSettings(
  process.env.NODE_ENV === "development", process.env.FRONTEND_ORIGIN
)
export { frontendOrigin }

export function setSession(res: Response, token: string, remember: unknown) {
  res.cookie(name, token, remember === true ? { ...options, maxAge: SESSION_SECONDS * 1000 } : options)
}

export function clearSession(res: Response) {
  res.clearCookie(name, options)
}

export function sessionCookie(req: Request): string | undefined {
  const prefix = name + "="
  // A signed JWT consists entirely of cookie-safe characters.
  return req.headers.cookie?.split(";").map(part => part.trim())
    .find(part => part.startsWith(prefix))?.slice(prefix.length)
}

export function trustedBrowserRequest(req: Request): boolean {
  // HTML forms cannot send this header. A cross-origin script first has to pass our CORS check.
  if (req.headers["x-wca-db"] !== "browser") return false
  const origin = req.headers.origin
  if (!origin) return req.method === "GET" || req.method === "HEAD"
  if (frontendOrigin) return origin === frontendOrigin
  return origin.startsWith("https://") && req.headers["sec-fetch-site"] === "same-origin"
}
