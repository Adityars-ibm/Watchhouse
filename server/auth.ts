import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { logInfo, logWarn } from './logger.ts'

export const SESSION_COOKIE_NAME = 'watchhouse_session'
export const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000
export const REMEMBER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const MIN_OWNER_SECRET_LENGTH = 16
export const MAX_OWNER_SECRET_LENGTH = 256
const SCRYPT_KEYLEN = 32
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 } as const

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

export type OwnerSecretHashRecord = {
  salt: string
  hash: string
}

export type OwnerSecretStore = {
  get(): OwnerSecretHashRecord | null
  setIfUnset(salt: string, hash: string): boolean
  replace(salt: string, hash: string): void
}

export type OwnerSessionStore = {
  get(tokenHash: string): SessionRecord | null
  set(tokenHash: string, record: SessionRecord, remember: boolean): void
  delete(tokenHash: string): void
  clear(): void
  pruneExpired(nowMs: number): void
}

export function generateOwnerSecret(): string {
  return `wh-${randomBytes(16).toString('hex')}`
}

function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('base64url')
}

export function hashOwnerSecret(secret: string): OwnerSecretHashRecord {
  const salt = randomBytes(16).toString('base64url')
  const derived = scryptSync(secret, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS)
  return {
    salt,
    hash: derived.toString('base64url'),
  }
}

export function verifyOwnerSecretHash(
  secret: string,
  record: OwnerSecretHashRecord,
): boolean {
  try {
    const expected = Buffer.from(record.hash, 'base64url')
    if (expected.length === 0) return false
    const actual = scryptSync(secret, record.salt, expected.length, SCRYPT_OPTIONS)
    return timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

export function createSqliteOwnerSecretStore(
  db: DatabaseSync,
  clock: () => number = Date.now,
): OwnerSecretStore {
  return {
    get(): OwnerSecretHashRecord | null {
      const row = db
        .prepare('SELECT secret_salt, secret_hash FROM owner_auth_settings WHERE id = 1')
        .get() as { secret_salt?: string; secret_hash?: string } | undefined
      if (!row?.secret_salt || !row?.secret_hash) return null
      return { salt: row.secret_salt, hash: row.secret_hash }
    },
    setIfUnset(salt: string, hash: string): boolean {
      const nowIso = new Date(clock()).toISOString()
      const result = db
        .prepare(
          `INSERT OR IGNORE INTO owner_auth_settings (id, secret_salt, secret_hash, updated_at)
           VALUES (1, ?, ?, ?)`,
        )
        .run(salt, hash, nowIso)
      return Number(result.changes) === 1
    },
    replace(salt: string, hash: string): void {
      const nowIso = new Date(clock()).toISOString()
      db.prepare(
        `INSERT INTO owner_auth_settings (id, secret_salt, secret_hash, updated_at)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           secret_salt = excluded.secret_salt,
           secret_hash = excluded.secret_hash,
           updated_at = excluded.updated_at`,
      ).run(salt, hash, nowIso)
    },
  }
}

export function createSqliteOwnerSessionStore(
  db: DatabaseSync,
  clock: () => number = Date.now,
): OwnerSessionStore {
  return {
    get(tokenHash: string): SessionRecord | null {
      const row = db
        .prepare(
          'SELECT owner_id, expires_at_ms FROM owner_sessions WHERE token_hash = ?',
        )
        .get(tokenHash) as { owner_id?: string; expires_at_ms?: number } | undefined
      if (!row?.owner_id || typeof row.expires_at_ms !== 'number') return null
      return {
        ownerId: row.owner_id,
        expiresAtMs: row.expires_at_ms,
      }
    },
    set(tokenHash: string, record: SessionRecord, remember: boolean): void {
      const nowIso = new Date(clock()).toISOString()
      db.prepare(
        `INSERT INTO owner_sessions (token_hash, owner_id, expires_at_ms, remember, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(token_hash) DO UPDATE SET
           owner_id = excluded.owner_id,
           expires_at_ms = excluded.expires_at_ms,
           remember = excluded.remember`,
      ).run(tokenHash, record.ownerId, record.expiresAtMs, remember ? 1 : 0, nowIso)
    },
    delete(tokenHash: string): void {
      db.prepare('DELETE FROM owner_sessions WHERE token_hash = ?').run(tokenHash)
    },
    clear(): void {
      db.prepare('DELETE FROM owner_sessions').run()
    },
    pruneExpired(nowMs: number): void {
      db.prepare('DELETE FROM owner_sessions WHERE expires_at_ms <= ?').run(nowMs)
    },
  }
}

export type AuthMode = 'env' | 'local'

export type AuthStatusPayload = {
  mode: AuthMode
  setupRequired: boolean
  authenticated: boolean
}

export type GenerateSecretResult =
  | { ok: true; secret: string; replaced: boolean }
  | { ok: false; status: 409; error: string }

export type SessionRecord = {
  ownerId: string
  expiresAtMs: number
}

export type IssueSessionOptions = {
  remember?: boolean
}

export type SessionManager = {
  getAuthStatus(req: IncomingMessage): AuthStatusPayload
  generateAndConfigureSecret(options?: { replace?: boolean }): GenerateSecretResult
  verifyBootstrapBearer(req: IncomingMessage): boolean
  issueSessionCookie(
    ownerId?: string,
    options?: IssueSessionOptions,
  ): { token: string; cookie: string }
  revokeRequestSession(req: IncomingMessage): string
  authenticateRequest(req: IncomingMessage): SessionRecord | null
  revokeAll(): void
}

export type SessionManagerOptions = {
  bootstrapSecret?: string
  secretStore?: OwnerSecretStore
  sessionStore?: OwnerSessionStore
  ownerId?: string
  ttlMs?: number
  rememberTtlMs?: number
  clock?: () => number
}

export function createSessionManager(
  options: SessionManagerOptions,
): SessionManager {
  const {
    bootstrapSecret,
    secretStore,
    sessionStore,
    ownerId = 'local-owner',
    ttlMs = DEFAULT_SESSION_TTL_MS,
    rememberTtlMs = REMEMBER_SESSION_TTL_MS,
    clock = Date.now,
  } = options

  const mode: AuthMode = bootstrapSecret !== undefined ? 'env' : 'local'
  if (mode === 'env') {
    if (!bootstrapSecret || bootstrapSecret.length < MIN_OWNER_SECRET_LENGTH) {
      throw new Error(
        `bootstrapSecret must be at least ${MIN_OWNER_SECRET_LENGTH} characters`,
      )
    }
  } else if (!secretStore) {
    throw new Error('Either bootstrapSecret or secretStore must be provided')
  }

  const sessions = new Map<string, SessionRecord>()
  const ttlSeconds = Math.max(1, Math.floor(ttlMs / 1000))
  const rememberTtlSeconds = Math.max(1, Math.floor(rememberTtlMs / 1000))
  const clearCookie = `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`

  function pruneExpired(nowMs: number): void {
    for (const [tokenHash, record] of sessions) {
      if (record.expiresAtMs <= nowMs) {
        sessions.delete(tokenHash)
      }
    }
    sessionStore?.pruneExpired(nowMs)
  }

  function hasQueryCredential(url: string): boolean {
    if (!url.includes('?')) return false
    const query = url.slice(url.indexOf('?') + 1)
    return /(^|&)(token|secret|auth|session)=/i.test(query)
  }

  function getSessionToken(req: IncomingMessage): string | null {
    const rawCookie = getSingleHeader(req, 'cookie')
    if (!rawCookie) return null
    const cookies = parseCookies(rawCookie)
    return cookies.get(SESSION_COOKIE_NAME) ?? null
  }

  function authenticateRequest(req: IncomingMessage): SessionRecord | null {
    const token = getSessionToken(req)
    if (!token) return null
    const tokenHash = hashSessionToken(token)
    const nowMs = clock()
    let record = sessions.get(tokenHash) ?? null
    if (!record && sessionStore) {
      record = sessionStore.get(tokenHash)
      if (record && record.expiresAtMs > nowMs) {
        sessions.set(tokenHash, record)
        logInfo('auth_session_restored', { ownerId: record.ownerId }, clock)
      }
    }
    if (!record) {
      logWarn('auth_session_invalid', { reason: 'unknown_session' }, clock)
      return null
    }
    if (record.expiresAtMs <= nowMs) {
      sessions.delete(tokenHash)
      sessionStore?.delete(tokenHash)
      logInfo('auth_session_expired', { ownerId: record.ownerId }, clock)
      return null
    }
    return record
  }

  function revokeAll(): void {
    sessions.clear()
    sessionStore?.clear()
    logInfo('auth_sessions_revoked_all', { mode }, clock)
  }

  return {
    getAuthStatus(req: IncomingMessage): AuthStatusPayload {
      const setupRequired = mode === 'local' && secretStore?.get() === null
      return {
        mode,
        setupRequired,
        authenticated: authenticateRequest(req) !== null,
      }
    },

    generateAndConfigureSecret(
      setupOptions?: { replace?: boolean },
    ): GenerateSecretResult {
      if (mode === 'env') {
        logWarn('auth_setup_rejected', { reason: 'managed_by_env', mode }, clock)
        return {
          ok: false,
          status: 409,
          error: 'Owner secret is managed by WATCHHOUSE_OWNER_SECRET.',
        }
      }
      if (!secretStore) {
        logWarn('auth_setup_rejected', { reason: 'store_unavailable', mode }, clock)
        return {
          ok: false,
          status: 409,
          error: 'Owner secret store is unavailable.',
        }
      }
      const hasExisting = secretStore.get() !== null
      const allowReplace = setupOptions?.replace === true
      if (hasExisting && !allowReplace) {
        logWarn('auth_setup_rejected', { reason: 'already_configured', mode }, clock)
        return {
          ok: false,
          status: 409,
          error: 'Owner secret is already configured.',
        }
      }
      const secret = generateOwnerSecret()
      const { salt, hash } = hashOwnerSecret(secret)
      if (hasExisting) {
        secretStore.replace(salt, hash)
        revokeAll()
        logInfo('auth_secret_rotated', { mode }, clock)
        return { ok: true, secret, replaced: true }
      }
      if (!secretStore.setIfUnset(salt, hash)) {
        if (!allowReplace) {
          logWarn('auth_setup_rejected', { reason: 'already_configured', mode }, clock)
          return {
            ok: false,
            status: 409,
            error: 'Owner secret is already configured.',
          }
        }
        secretStore.replace(salt, hash)
        revokeAll()
        logInfo('auth_secret_rotated', { mode }, clock)
        return { ok: true, secret, replaced: true }
      }
      logInfo('auth_secret_created', { mode }, clock)
      return { ok: true, secret, replaced: false }
    },

    verifyBootstrapBearer(req: IncomingMessage): boolean {
      // Never accept credentials in URL query strings.
      if (hasQueryCredential(req.url ?? '')) {
        logWarn('auth_bearer_rejected', { reason: 'query_credential', mode }, clock)
        return false
      }
      const authHeader = getSingleHeader(req, 'authorization')
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        logWarn('auth_bearer_rejected', { reason: 'missing_header', mode }, clock)
        return false
      }
      const provided = authHeader.slice('Bearer '.length)
      if (!provided || provided.length > MAX_OWNER_SECRET_LENGTH) {
        logWarn('auth_bearer_rejected', { reason: 'invalid_length', mode }, clock)
        return false
      }
      if (mode === 'env') {
        const ok = constantTimeEquals(provided, bootstrapSecret!)
        if (!ok) {
          logWarn('auth_bearer_rejected', { reason: 'invalid_secret', mode }, clock)
        }
        return ok
      }
      const stored = secretStore?.get() ?? null
      if (!stored) {
        logWarn('auth_bearer_rejected', { reason: 'setup_required', mode }, clock)
        return false
      }
      const ok = verifyOwnerSecretHash(provided, stored)
      if (!ok) {
        logWarn('auth_bearer_rejected', { reason: 'invalid_secret', mode }, clock)
      }
      return ok
    },

    issueSessionCookie(
      sessionOwnerId = ownerId,
      issueOptions?: IssueSessionOptions,
    ) {
      const remember = issueOptions?.remember === true
      const nowMs = clock()
      pruneExpired(nowMs)
      const token = randomBytes(32).toString('base64url')
      const tokenHash = hashSessionToken(token)
      const record: SessionRecord = {
        ownerId: sessionOwnerId,
        expiresAtMs: nowMs + (remember ? rememberTtlMs : ttlMs),
      }
      sessions.set(tokenHash, record)
      if (remember) {
        sessionStore?.set(tokenHash, record, true)
      }
      logInfo(
        'auth_session_issued',
        {
          mode,
          ownerId: sessionOwnerId,
          remember,
          ttlSeconds: remember ? rememberTtlSeconds : ttlSeconds,
        },
        clock,
      )
      const cookie = remember
        ? `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${rememberTtlSeconds}`
        : `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/`
      return { token, cookie }
    },

    revokeRequestSession(req: IncomingMessage): string {
      const token = getSessionToken(req)
      if (token) {
        const tokenHash = hashSessionToken(token)
        sessions.delete(tokenHash)
        sessionStore?.delete(tokenHash)
      }
      logInfo('auth_session_revoked', { mode, hadSession: Boolean(token) }, clock)
      return clearCookie
    },

    authenticateRequest,

    revokeAll,
  }
}
