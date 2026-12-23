import { Request, Response, NextFunction } from "express"
import jwt from "jsonwebtoken"
import { timingSafeEqual } from "node:crypto"

const WCA_ORIGIN = process.env.WCA_ORIGIN || "https://www.worldcubeassociation.org"
const WCA_CLIENT_ID = process.env.WCA_CLIENT_ID as string
const WCA_CLIENT_SECRET = process.env.WCA_CLIENT_SECRET as string
const JWT_SECRET = process.env.JWT_SECRET || "supersecretjwt"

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
 * next to pages that are not ours, so a session from there opens the wrapped data and nothing else.
 */
const WRAPPED_AUDIENCE = "wrapped"

/** Where the WCA sends people back to on this site, whatever its origin: see `App.tsx`. */
const SITE_LOGIN_PATH = "/auth/login"

/**
 * Takes only codes issued for the login page of this site. The wrapped page uses the same WCA
 * application, so without this a code read from its address would buy a session for everything.
 */
export async function loginWithWca(req: Request, res: Response, _next: NextFunction) {
  const redirectUri = req.body?.redirectUri
  if (redirectUri && !isSiteLogin(redirectUri)) {
    return res.status(400).json({ message: "Not a redirect address of this site" })
  }
  return logIn(req, res, {})
}

export async function loginToWrapped(req: Request, res: Response) {
  return logIn(req, res, { audience: WRAPPED_AUDIENCE })
}

function isSiteLogin(redirectUri: unknown): boolean {
  if (typeof redirectUri !== "string" || !URL.canParse(redirectUri)) return false
  return new URL(redirectUri).pathname === SITE_LOGIN_PATH
}

async function logIn(req: Request, res: Response, session: { audience?: string }) {
  try {
    const { code, redirectUri } = req.body ?? {}
    if (!code || !redirectUri) {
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
      return res.status(500).json({ message: "Error logging in with WCA", details: tokenData })
    }

    const userInfoResponse = await fetch(`${WCA_ORIGIN}/api/v0/me`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    })
    const userInfo = (await userInfoResponse.json()) as WcaUserInfo

    if (!userInfo.me) {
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

    const token = jwt.sign(payload, JWT_SECRET, { ...session, expiresIn: "7d" })

    return res.status(200).json({
      token,
      userInfo: payload,
    })
  } catch (err) {
    console.error(err)
    res.status(500).json({ message: "Unexpected error during WCA login" })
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

export function ensureAuthenticated(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization
  if (!authHeader) return res.status(401).json({ error: "Unauthorized" })
  const token = authHeader.split(" ")[1] ?? ""
  if (isServiceToken(token)) {
    // The service token is read-only and has no WCA user behind it.
    if (req.method !== "GET") return res.status(403).json({ error: "Forbidden" })
    ;(req as any).user = SERVICE_USER
    return next()
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET)
    // A session with an audience is good only where that audience is asked for.
    if (typeof decoded === "string" || decoded.aud !== undefined) {
      return res.status(401).json({ error: "Invalid token" })
    }
    ;(req as any).user = decoded
    next()
  } catch (err) {
    return res.status(401).json({ error: "Invalid token" })
  }
}

/** Lets in a session from `loginToWrapped`, and no other. */
export function ensureWrappedSession(req: Request, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.split(" ")[1] ?? ""
  try {
    jwt.verify(token, JWT_SECRET, { audience: WRAPPED_AUDIENCE })
  } catch {
    return res.status(401).json({ error: "Log in with your WCA account." })
  }
  next()
}
