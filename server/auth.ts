import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

export const SESSION_COOKIE_NAME = 'watchhouse_session'
export const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost'])

export type LoopbackValidationOptions = {
  serverPort: number
  allowedOrigins?: ReadonlySet<string>
}

export function isLoopbackBindHost(host: string): boolean {
  return host === '127.0.0.1'
}

export function buildDefaultAllowedOrigins(
  serverPort: number,
  devPort = 5173,
): Set<string> {
  return new Set([
    `http://127.0.0.1:${serverPort}`,
    `http://localhost:${serverPort}`,
    `http://127.0.0.1:${devPort}`,
    `http://localhost:${devPort}`,
  ])
}

function getSingleHeader(
  req: IncomingMessage,
  name: string,
): string | null | undefined {
  const raw = req.headers[name]
  if (raw === undefined) return undefined
  if (Array.isArray(raw)) {
    return raw.length === 1 ? raw[0] : null
  }
  return raw
}

/**
 * Validates `Host` (must match loopback + server port, or localhost/127.0.0.1
 * with exact port) and `Origin` (if present, must be an exact allowlisted
 * loopback origin — no wildcard CORS, no spoofing).
 */
export function validateLoopbackRequest(
  req: IncomingMessage,
  options: LoopbackValidationOptions,
): boolean {
  const allowedOrigins =
    options.allowedOrigins ?? buildDefaultAllowedOrigins(options.serverPort)

  const host = getSingleHeader(req, 'host')
  if (!host) return false

  const expectedHosts = new Set([
    `127.0.0.1:${options.serverPort}`,
    `localhost:${options.serverPort}`,
  ])
  for (const allowedOrigin of allowedOrigins) {
    try {
      const parsed = new URL(allowedOrigin)
      if (LOOPBACK_HOSTNAMES.has(parsed.hostname)) {
        expectedHosts.add(parsed.host.toLowerCase())
      }
    } catch {
      // Ignore invalid origin entries in allowlist.
    }
  }
  if (!expectedHosts.has(host.toLowerCase())) {
    return false
  }

  const origin = getSingleHeader(req, 'origin')
  if (origin === null) return false
  if (origin !== undefined) {
    let parsed: URL
    try {
      parsed = new URL(origin)
    } catch {
      return false
    }
    if (
      parsed.protocol !== 'http:' ||
      !LOOPBACK_HOSTNAMES.has(parsed.hostname) ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== '' ||
      parsed.username !== '' ||
      parsed.password !== ''
    ) {
      return false
    }
    if (!allowedOrigins.has(parsed.origin)) {
      return false
    }
  }

  return true
}

export function parseCookies(header: string | undefined): Map<string, string> {
  const map = new Map<string, string>()
  if (!header) return map
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    const key = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (key.length > 0 && !map.has(key)) {
      map.set(key, value)
    }
  }
  return map
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    // Still run timingSafeEqual against same-length buffer to keep timing flat.
    timingSafeEqual(bufA, Buffer.alloc(bufA.length))
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

export type SessionRecord = {
  ownerId: string
  expiresAtMs: number
}

export type SessionManager = {
  verifyBootstrapBearer(req: IncomingMessage): boolean
  issueSessionCookie(ownerId?: string): { token: string; cookie: string }
  authenticateRequest(req: IncomingMessage): SessionRecord | null
  revokeAll(): void
}

export type SessionManagerOptions = {
  bootstrapSecret: string
  ownerId?: string
  ttlMs?: number
  clock?: () => number
}

export function createSessionManager(
  options: SessionManagerOptions,
): SessionManager {
  const {
    bootstrapSecret,
    ownerId = 'local-owner',
    ttlMs = DEFAULT_SESSION_TTL_MS,
    clock = Date.now,
  } = options

  if (!bootstrapSecret || bootstrapSecret.length < 16) {
    throw new Error('bootstrapSecret must be at least 16 characters')
  }

  const sessions = new Map<string, SessionRecord>()
  const ttlSeconds = Math.max(1, Math.floor(ttlMs / 1000))

  function pruneExpired(nowMs: number): void {
    for (const [token, record] of sessions) {
      if (record.expiresAtMs <= nowMs) {
        sessions.delete(token)
      }
    }
  }

  return {
    verifyBootstrapBearer(req: IncomingMessage): boolean {
      // Never accept credentials in URL query strings.
      const url = req.url ?? ''
      if (url.includes('?')) {
        const query = url.slice(url.indexOf('?') + 1)
        if (/(^|&)(token|secret|auth|session)=/i.test(query)) {
          return false
        }
      }
      const authHeader = getSingleHeader(req, 'authorization')
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return false
      }
      const provided = authHeader.slice('Bearer '.length)
      if (!provided) return false
      return constantTimeEquals(provided, bootstrapSecret)
    },

    issueSessionCookie(sessionOwnerId = ownerId) {
      const nowMs = clock()
      pruneExpired(nowMs)
      const token = randomBytes(32).toString('base64url')
      sessions.set(token, {
        ownerId: sessionOwnerId,
        expiresAtMs: nowMs + ttlMs,
      })
      const cookie = `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ttlSeconds}`
      return { token, cookie }
    },

    authenticateRequest(req: IncomingMessage): SessionRecord | null {
      const rawCookie = getSingleHeader(req, 'cookie')
      if (!rawCookie) return null
      const cookies = parseCookies(rawCookie)
      const token = cookies.get(SESSION_COOKIE_NAME)
      if (!token) return null
      const record = sessions.get(token)
      if (!record) return null
      if (record.expiresAtMs <= clock()) {
        sessions.delete(token)
        return null
      }
      return record
    },

    revokeAll(): void {
      sessions.clear()
    },
  }
}
