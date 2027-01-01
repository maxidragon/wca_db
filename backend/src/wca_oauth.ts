import { Request, Response, NextFunction, Router } from "express"
import jwt from "jsonwebtoken"
import { timingSafeEqual } from "node:crypto"
import { clearSession, sessionCookie, setSession, SESSION_SECONDS, trustedBrowserRequest } from "./web_session"
import { jwtSecret } from "./jwt_secret"

const WCA_ORIGIN = process.env.WCA_ORIGIN || "https://www.worldcubeassociation.org"
const WCA_CLIENT_ID = process.env.WCA_CLIENT_ID as string
const WCA_CLIENT_SECRET = process.env.WCA_CLIENT_SECRET as string
const JWT_SECRET = jwtSecret(process.env.JWT_SECRET)

interface TokenResponse {
  access_token?: string
  error?: string
  [key: string]: any
}

interface WcaUserInfo {
  me?: {
    id: number
    name: string
    wca_id?: string | null
    avatar?: {
      thumb_url?: string
    }
    delegate_status?: string | null
  }
}

/**
 * The audience of a session started on the wrapped page. That page is served from another site,
 * next to pages that are not ours, so a session from there opens nothing here: it only tells that
 * page who is reading.
 */
const WRAPPED_AUDIENCE = "wrapped"

export const webAuth = Router()
webAuth.use((req, res, next) => {
  res.set("Cache-Control", "private, no-store")
  if (!trustedBrowserRequest(req)) return res.status(403).json({ error: "Forbidden" })
  next()
})

webAuth.post("/wca/login", (req, res) => {
  // Wrapped uses the same WCA application, with its own redirect address.
  if (req.body?.redirectUri !== req.headers.origin + "/auth/login") {
    return res.status(400).json({ message: "Not a redirect address of this site" })
  }
  return logIn(req, res, {})
})

webAuth.get("/session", (req, res) => {
  const user = siteUser(sessionCookie(req))
  if (!user) return res.status(401).json({ error: "Unauthorized" })
  const { wcaUserId, wcaId, username, avatarUrl, roles } = user
  res.json({ userInfo: { wcaUserId, wcaId, username, avatarUrl, roles } })
})

webAuth.post("/logout", (_req, res) => {
  clearSession(res)
  res.sendStatus(204)
})

export async function loginToWrapped(req: Request, res: Response) {
  res.set("Cache-Control", "private, no-store")
  return logIn(req, res, { audience: WRAPPED_AUDIENCE })
}

async function logIn(req: Request, res: Response, session: { audience?: string }) {
  try {
    const { code, redirectUri } = req.body ?? {}
    if (typeof code !== "string" || !code || !redirectUri) {
      return res.status(400).json({ message: "Missing code or redirectUri" })
    }

    const tokenResponse = await fetch(`${WCA_ORIGIN}/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        code,
        redirect_uri: redirectUri,
        client_id: WCA_CLIENT_ID,
        client_secret: WCA_CLIENT_SECRET,
        grant_type: "authorization_code",
      }),
    })

    const tokenData = (await tokenResponse.json()) as TokenResponse
    if (!tokenResponse.ok || !tokenData.access_token) {
      return res.status(500).json({ message: "Error logging in with WCA" })
    }

    const userInfoResponse = await fetch(`${WCA_ORIGIN}/api/v0/me`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    })
    const userInfo = (await userInfoResponse.json()) as WcaUserInfo

    if (!userInfoResponse.ok || !userInfo.me) {
      return res.status(500).json({ message: "Failed to fetch WCA user info" })
    }

    const payload = {
      wcaUserId: userInfo.me.id,
      // Null for an account without results yet; pages that point out the viewer read it.
      wcaId: userInfo.me.wca_id ?? null,
      username: userInfo.me.name,
      avatarUrl: userInfo.me.avatar?.thumb_url,
      roles: [] as string[],
    }

    const token = jwt.sign(payload, JWT_SECRET, { ...session, expiresIn: SESSION_SECONDS })

    if (session.audience === WRAPPED_AUDIENCE) return res.json({ token, userInfo: payload })
    setSession(res, token, req.body.remember)
    return res.json({ userInfo: payload })
  } catch {
    res.status(500).json({ message: "Unexpected error during WCA login" })
  }
}

declare global {
  namespace Express {
    interface Request {
      /** Set by `ensureAuthenticated`: the session's claims, or `SERVICE_USER`. */
      user?: unknown
    }
  }
}

/** Set as `req.user` for a service-token request; it carries no WCA account. */
export const SERVICE_USER = Object.freeze({ service: true as const })

/**
 * Whether the bearer token is SERVICE_TOKEN, compared in constant time. Read per request, so
 * an unset or empty SERVICE_TOKEN disables it and no token can match an empty secret.
 */
function isServiceToken(token: string): boolean {
  const secret = process.env.SERVICE_TOKEN
  if (!secret) return false
  const expected = Buffer.from(secret)
  const given = Buffer.from(token)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

function siteUser(token?: string) {
  if (!token) return null
  try {
    const decoded = jwt.verify(token, JWT_SECRET)
    // A session with an audience is for another site.
    if (typeof decoded === "string" || decoded.aud !== undefined) return null
    return decoded
  } catch {
    return null
  }
}

export function ensureAuthenticated(req: Request, res: Response, next: NextFunction) {
  res.set("Cache-Control", "private, no-store")
  const authHeader = req.headers.authorization
  // Explicit credentials take precedence. A service request must never inherit a user's rights.
  let token: string | undefined
  if (authHeader !== undefined) {
    token = /^Bearer (\S+)$/i.exec(authHeader)?.[1]
    if (token && isServiceToken(token)) {
      if (req.method !== "GET") return res.status(403).json({ error: "Forbidden" })
      req.user = SERVICE_USER
      return next()
    }
  } else {
    token = sessionCookie(req)
    if (!token) return res.status(401).json({ error: "Unauthorized" })
    if (!trustedBrowserRequest(req)) return res.status(403).json({ error: "Forbidden" })
  }
  const user = siteUser(token)
  if (!user) return res.status(401).json({ error: "Invalid token" })
  req.user = user
  return next()
}
