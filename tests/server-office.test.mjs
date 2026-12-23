import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import {
  createSessionManager,
  createSqliteOwnerSecretStore,
  createSqliteOwnerSessionStore,
} from '../server/auth.ts'
import { createDamPoller } from '../server/dam/poller.ts'
import { createOfficeServer, parseBobTimeoutMs } from '../server/index.ts'
import { runMigrations } from '../server/store/migrations.ts'
import { formatLogError, logInfo } from '../server/logger.ts'
import { buildStartupPlan } from '../scripts/dev-all.mjs'

const SECRET = 'test-bootstrap-secret-1234567890'

function request(port, { method = 'GET', path = '/', headers = {}, body = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          Host: `127.0.0.1:${port}`,
          ...headers,
        },
      },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    if (body !== undefined) {
      req.write(body)
    }
    req.end()
  })
}

function makePoller() {
  const adapter = {
    async listAgents() {
      return [
        { id: 'agent-1', name: 'Dammy', disabled: false, overBudget: false },
        { id: 'agent-unbound', name: 'HiddenAgent', disabled: false, overBudget: false },
      ]
    },
    async listPendingApprovals() {
      return []
    },
    async listSessions() {
      return [
        {
          sessionId: 's1',
          running: true,
          runStartedAt: '2026-12-19T10:00:00.000Z',
          title: 'NEVER_EXPOSE_THIS_PROMPT',
        },
      ]
    },
    async getCliVersion() {
      return '0.3.5'
    },
    getDetectedVersions() {
      return { cliVersion: '0.3.5', serverVersion: '0.3.7' }
    },
  }

  return createDamPoller({
    adapter,
    bindings: [
      {
        projectId: 'watchhouse',
        projectName: 'Watchhouse',
        profileId: 'dammy',
        bindingId: 'agent-1',
        displayName: 'Dammy',
        role: 'research',
        defaultRoom: null,
        allowedOwnerIds: ['local-owner'],
      },
    ],
  })
}

test('parseBobTimeoutMs parses positive finite integers and falls back to 180_000', () => {
  assert.equal(parseBobTimeoutMs(undefined), 180_000)
  assert.equal(parseBobTimeoutMs(''), 180_000)
  assert.equal(parseBobTimeoutMs('   '), 180_000)
  assert.equal(parseBobTimeoutMs('0'), 180_000)
  assert.equal(parseBobTimeoutMs('-5000'), 180_000)
  assert.equal(parseBobTimeoutMs('12.5'), 180_000)
  assert.equal(parseBobTimeoutMs('NaN'), 180_000)
  assert.equal(parseBobTimeoutMs('Infinity'), 180_000)
  assert.equal(parseBobTimeoutMs('abc'), 180_000)
  assert.equal(parseBobTimeoutMs('300000'), 300_000)
  assert.equal(parseBobTimeoutMs(' 600000 '), 600_000)
})

test('createOfficeServer refuses non-loopback bind host', () => {
  const poller = makePoller()
  const sessionManager = createSessionManager({ bootstrapSecret: SECRET })
  assert.throws(() =>
    createOfficeServer({ poller, sessionManager, host: '0.0.0.0', port: 0 }),
  )
})

test('server enforces 401/403/503, cookie auth, Host/Origin checks, no-store, and redacted health', async () => {
  const poller = makePoller()
  const sessionManager = createSessionManager({ bootstrapSecret: SECRET })
  const handle = createOfficeServer({ poller, sessionManager, port: 0 })
  const { port } = await handle.listen()

  try {
    // 1. Unauthenticated /api/v1/office => 401 opaque error
    const unauth = await request(port, { path: '/api/v1/office' })
    assert.equal(unauth.status, 401)
    assert.equal(unauth.headers['cache-control'], 'no-store')
    assert.deepEqual(JSON.parse(unauth.body), { error: 'unauthorized' })

    // 2. Spoofed Host => 403
    const badHost = await request(port, {
      path: '/api/v1/health',
      headers: { Host: 'evil.example.com' },
    })
    assert.equal(badHost.status, 403)
    assert.deepEqual(JSON.parse(badHost.body), { error: 'forbidden' })

    // 3. Spoofed Origin => 403
    const badOrigin = await request(port, {
      path: '/api/v1/health',
      headers: { Origin: 'https://evil.example.com' },
    })
    assert.equal(badOrigin.status, 403)

    // 4. Reject bearer token in query string
    const queryToken = await request(port, {
      method: 'POST',
      path: `/api/v1/auth/session?token=${SECRET}`,
      headers: { Authorization: `Bearer ${SECRET}` },
    })
    assert.equal(queryToken.status, 401)

    // 5. Bootstrap session cookie with Authorization header
    const login = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/session',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        Authorization: `Bearer ${SECRET}`,
      },
    })
    assert.equal(login.status, 200)
    const setCookie = String(login.headers['set-cookie']?.[0] ?? '')
    assert.ok(setCookie.includes('HttpOnly'))
    assert.ok(setCookie.includes('SameSite=Strict'))
    const cookiePair = setCookie.split(';')[0]

    // 6. Before first poll completes => 503 unavailable
    const notReady = await request(port, {
      path: '/api/v1/office',
      headers: { Cookie: cookiePair },
    })
    assert.equal(notReady.status, 503)
    assert.deepEqual(JSON.parse(notReady.body), { error: 'unavailable' })

    // 7. After poll completes => 200 sanitized OfficeSnapshot (source: 'dam')
    await poller.pollOnce()
    const ok = await request(port, {
      path: '/api/v1/office',
      headers: { Cookie: cookiePair },
    })
    assert.equal(ok.status, 200)
    assert.equal(ok.headers['cache-control'], 'no-store')
    assert.ok(!ok.body.includes('NEVER_EXPOSE_THIS_PROMPT'))
    assert.ok(!ok.body.includes('HiddenAgent'))
    assert.ok(!ok.body.includes(SECRET))

    const snap = JSON.parse(ok.body)
    assert.equal(snap.schemaVersion, 1)
    assert.equal(snap.source, 'dam')
    assert.equal(snap.projects.length, 1)
    assert.equal(snap.projects[0].agents.length, 1)
    assert.equal(snap.projects[0].agents[0].runs[0].task, null)
    assert.equal(snap.projects[0].agents[0].runs[0].lastToolSummary, null)
    assert.equal(snap.projects[0].agents[0].runs[0].room, null)

    // 8. Vite dev proxy (changeOrigin: false) forwards Host: 127.0.0.1:5173
    const proxied = await request(port, {
      path: '/api/v1/office',
      headers: {
        Host: '127.0.0.1:5173',
        Origin: 'http://127.0.0.1:5173',
        Cookie: cookiePair,
      },
    })
    assert.equal(proxied.status, 200)

    // 9. Health endpoint exposes redacted metadata only
    const health = await request(port, { path: '/api/v1/health' })
    assert.equal(health.status, 200)
    assert.equal(health.headers['cache-control'], 'no-store')
    assert.ok(!health.body.includes('agent-1'))
    assert.ok(!health.body.includes('Dammy'))
    assert.ok(!health.body.includes(SECRET))
    const healthJson = JSON.parse(health.body)
    assert.equal(healthJson.cliVersion, '0.3.5')
    assert.equal(healthJson.serverVersion, '0.3.7')
    assert.deepEqual(healthJson.capabilities, { appsCli: false, agentKept: false })
  } finally {
    await handle.close()
  }
})

test('local owner auth generates secrets server-side, supports remember-me, rotation, and sign-out', async () => {
  const db = new DatabaseSync(':memory:')
  runMigrations(db)
  const secretStore = createSqliteOwnerSecretStore(db)
  const sessionStore = createSqliteOwnerSessionStore(db)
  const poller = makePoller()
  const sessionManager = createSessionManager({ secretStore, sessionStore })
  const handle = createOfficeServer({ poller, sessionManager, port: 0 })
  const { port } = await handle.listen()

  let firstSecret = ''
  let secondSecret = ''
  let rememberedCookie = ''

  try {
    // 1. Starts in setup_required mode
    const initialStatus = await request(port, { path: '/api/v1/auth/status' })
    assert.equal(initialStatus.status, 200)
    assert.deepEqual(JSON.parse(initialStatus.body), {
      mode: 'local',
      setupRequired: true,
      authenticated: false,
    })

    // 2. Bearer login fails before setup
    const preSetupLogin = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/session',
      headers: { Authorization: 'Bearer wh-00000000000000000000000000000000' },
    })
    assert.equal(preSetupLogin.status, 401)

    // 3. Reject spoofed Origin, malformed JSON, and oversized payload on setup
    const spoofedSetup = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/setup',
      headers: { Origin: 'https://evil.example.com' },
    })
    assert.equal(spoofedSetup.status, 403)

    const badJsonSetup = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/setup',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
      },
      body: '{not-json',
    })
    assert.equal(badJsonSetup.status, 400)

    const hugeSetup = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/setup',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pad: 'a'.repeat(5000) }),
    })
    assert.equal(hugeSetup.status, 413)

    // 4. First setup with empty body auto-generates secret (no user-supplied secret required)
    const setupOk = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/setup',
      headers: { Origin: 'http://127.0.0.1:5173' },
    })
    assert.equal(setupOk.status, 200)
    const setupJson = JSON.parse(setupOk.body)
    assert.equal(setupJson.ok, true)
    assert.equal(setupJson.replaced, false)
    assert.match(setupJson.secret, /^wh-[0-9a-f]{32}$/)
    firstSecret = setupJson.secret

    const setCookie = String(setupOk.headers['set-cookie']?.[0] ?? '')
    assert.ok(setCookie.includes('HttpOnly'))
    assert.ok(setCookie.includes('SameSite=Strict'))
    assert.ok(!setCookie.includes('Max-Age='))
    const cookiePair = setCookie.split(';')[0]

    // 4. Status reports configured + authenticated
    const postSetupStatus = await request(port, {
      path: '/api/v1/auth/status',
      headers: { Cookie: cookiePair },
    })
    assert.equal(postSetupStatus.status, 200)
    assert.deepEqual(JSON.parse(postSetupStatus.body), {
      mode: 'local',
      setupRequired: false,
      authenticated: true,
    })

    // 5. Plaintext secret is never persisted in SQLite
    const rawRow = db
      .prepare('SELECT secret_salt, secret_hash FROM owner_auth_settings WHERE id = 1')
      .get()
    assert.ok(rawRow)
    assert.ok(!String(rawRow.secret_salt).includes(firstSecret))
    assert.ok(!String(rawRow.secret_hash).includes(firstSecret))

    // 6. Second setup without replace=true is rejected with 409
    const accidentalSetup = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/setup',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    })
    assert.equal(accidentalSetup.status, 409)

    // 7. Sign out revokes the session and clears the cookie
    const signOut = await request(port, {
      method: 'DELETE',
      path: '/api/v1/auth/session',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        Cookie: cookiePair,
      },
    })
    assert.equal(signOut.status, 200)
    assert.ok(String(signOut.headers['set-cookie']?.[0] ?? '').includes('Max-Age=0'))
    const afterSignOut = await request(port, {
      path: '/api/v1/auth/status',
      headers: { Cookie: cookiePair },
    })
    assert.equal(JSON.parse(afterSignOut.body).authenticated, false)

    // 8. Sign-in with wrong secret fails, right secret with remember=true persists cookie
    const badLogin = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/session',
      headers: { Authorization: 'Bearer wrong-owner-secret-00000000' },
    })
    assert.equal(badLogin.status, 401)

    const oversizedLogin = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/session',
      headers: { Authorization: `Bearer ${'x'.repeat(300)}` },
    })
    assert.equal(oversizedLogin.status, 401)

    const badLoginJson = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/session',
      headers: {
        Authorization: `Bearer ${firstSecret}`,
        'Content-Type': 'application/json',
      },
      body: '{bad-json',
    })
    assert.equal(badLoginJson.status, 400)

    const goodLogin = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/session',
      headers: {
        Authorization: `Bearer ${firstSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ remember: true }),
    })
    assert.equal(goodLogin.status, 200)
    const rememberSetCookie = String(goodLogin.headers['set-cookie']?.[0] ?? '')
    assert.ok(rememberSetCookie.includes('Max-Age=2592000'))
    rememberedCookie = rememberSetCookie.split(';')[0]
    const rawToken = rememberedCookie.split('=')[1]
    const sessionRow = db
      .prepare('SELECT token_hash FROM owner_sessions')
      .get()
    assert.ok(sessionRow)
    assert.notEqual(sessionRow.token_hash, rawToken)

    // 9. Explicit replace=true generates a new secret and invalidates old secret AND old remembered cookie
    const previousRememberedCookie = rememberedCookie
    const rotate = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/setup',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ replace: true, remember: true }),
    })
    assert.equal(rotate.status, 200)
    const rotateJson = JSON.parse(rotate.body)
    assert.equal(rotateJson.ok, true)
    assert.equal(rotateJson.replaced, true)
    assert.match(rotateJson.secret, /^wh-[0-9a-f]{32}$/)
    assert.notEqual(rotateJson.secret, firstSecret)
    secondSecret = rotateJson.secret
    rememberedCookie = String(rotate.headers['set-cookie']?.[0] ?? '').split(';')[0]

    const oldCookieStatus = await request(port, {
      path: '/api/v1/auth/status',
      headers: { Cookie: previousRememberedCookie },
    })
    assert.equal(JSON.parse(oldCookieStatus.body).authenticated, false)

    const oldSecretLogin = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/session',
      headers: { Authorization: `Bearer ${firstSecret}` },
    })
    assert.equal(oldSecretLogin.status, 401)
  } finally {
    await handle.close()
  }

  // 10. Fresh SessionManager over same DB keeps remembered session & new secret
  const restarted = createSessionManager({
    secretStore: createSqliteOwnerSecretStore(db),
    sessionStore: createSqliteOwnerSessionStore(db),
  })
  const restartedStatus = restarted.getAuthStatus({
    url: '/api/v1/auth/status',
    headers: { cookie: rememberedCookie },
  })
  assert.deepEqual(restartedStatus, {
    mode: 'local',
    setupRequired: false,
    authenticated: true,
  })
  assert.equal(
    restarted.verifyBootstrapBearer({
      url: '/api/v1/auth/session',
      headers: { authorization: `Bearer ${secondSecret}` },
    }),
    true,
  )

  // 11. Expired persisted session is rejected and pruned
  db.prepare('UPDATE owner_sessions SET expires_at_ms = ?').run(Date.now() - 1000)
  const expiredRestart = createSessionManager({
    secretStore: createSqliteOwnerSecretStore(db),
    sessionStore: createSqliteOwnerSessionStore(db),
  })
  assert.equal(
    expiredRestart.getAuthStatus({
      url: '/api/v1/auth/status',
      headers: { cookie: rememberedCookie },
    }).authenticated,
    false,
  )
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM owner_sessions').get().n, 0)
  db.close()
})

test('env owner secret disables /api/v1/auth/setup (even with replace) and reports mode env', async () => {
  const db = new DatabaseSync(':memory:')
  runMigrations(db)
  const poller = makePoller()
  const sessionManager = createSessionManager({
    bootstrapSecret: SECRET,
    sessionStore: createSqliteOwnerSessionStore(db),
  })
  const handle = createOfficeServer({ poller, sessionManager, port: 0 })
  const { port } = await handle.listen()

  try {
    const status = await request(port, { path: '/api/v1/auth/status' })
    assert.equal(status.status, 200)
    assert.deepEqual(JSON.parse(status.body), {
      mode: 'env',
      setupRequired: false,
      authenticated: false,
    })

    const setup = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/setup',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ replace: true }),
    })
    assert.equal(setup.status, 409)

    const login = await request(port, {
      method: 'POST',
      path: '/api/v1/auth/session',
      headers: {
        Authorization: `Bearer ${SECRET}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ remember: true }),
    })
    assert.equal(login.status, 200)
    const setCookie = String(login.headers['set-cookie']?.[0] ?? '')
    assert.ok(setCookie.includes('Max-Age=2592000'))
    const cookiePair = setCookie.split(';')[0]

    const signOut = await request(port, {
      method: 'DELETE',
      path: '/api/v1/auth/session',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        Cookie: cookiePair,
      },
    })
    assert.equal(signOut.status, 200)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM owner_sessions').get().n, 0)
  } finally {
    await handle.close()
    db.close()
  }
})

test('dev-all leaves WATCHHOUSE_OWNER_SECRET unset when not configured so UI setup runs', () => {
  const plan = buildStartupPlan({
    env: {},
    envHints: {},
    bobDetector: () => false,
  })
  assert.equal(plan.secretError, null)
  assert.equal(plan.serverEnv.WATCHHOUSE_OWNER_SECRET, undefined)
  assert.match(plan.ownerSecretDisplay, /manage in UI/i)
})

test('server logger formats structured JSON and redacts secret-like tokens', () => {
  const sanitized = formatLogError(
    new Error('SQLite failed with token=wh-1234567890abcdef and sk-secretkey1234567890'),
  )
  assert.ok(!sanitized.includes('wh-1234567890abcdef'))
  assert.ok(!sanitized.includes('sk-secretkey1234567890'))
  assert.ok(sanitized.includes('SQLite failed'))

  const originalLog = console.log
  const captured = []
  console.log = (line) => captured.push(line)
  try {
    logInfo('test_log_event', { path: '/api/v1/test', status: 200 }, () => 1700000000000)
  } finally {
    console.log = originalLog
  }
  assert.equal(captured.length, 1)
  assert.deepEqual(JSON.parse(captured[0]), {
    ts: '2023-11-14T22:13:20.000Z',
    level: 'info',
    event: 'test_log_event',
    path: '/api/v1/test',
    status: 200,
  })
})

test('session manager emits structured secret-safe auth logs for all lifecycle events', () => {
  const db = new DatabaseSync(':memory:')
  runMigrations(db)
  const originalLog = console.log
  const originalWarn = console.warn
  const logLines = []
  const warnLines = []
  console.log = (line) => logLines.push(String(line))
  console.warn = (line) => warnLines.push(String(line))

  let nowMs = 1_700_000_000_000
  const secrets = []
  const tokens = []

  try {
    // Env mode: setup rejected
    const envMgr = createSessionManager({
      bootstrapSecret: SECRET,
      clock: () => nowMs,
    })
    assert.equal(envMgr.generateAndConfigureSecret({ replace: true }).ok, false)

    // Local mode: full lifecycle
    const secretStore = createSqliteOwnerSecretStore(db, () => nowMs)
    const sessionStore = createSqliteOwnerSessionStore(db, () => nowMs)
    const localMgr = createSessionManager({
      secretStore,
      sessionStore,
      clock: () => nowMs,
    })

    // Bearer rejection reasons
    assert.equal(
      localMgr.verifyBootstrapBearer({ url: '/api/v1/auth/session?token=abc', headers: {} }),
      false,
    )
    assert.equal(
      localMgr.verifyBootstrapBearer({ url: '/api/v1/auth/session', headers: {} }),
      false,
    )
    assert.equal(
      localMgr.verifyBootstrapBearer({
        url: '/api/v1/auth/session',
        headers: { authorization: `Bearer ${'x'.repeat(300)}` },
      }),
      false,
    )
    assert.equal(
      localMgr.verifyBootstrapBearer({
        url: '/api/v1/auth/session',
        headers: { authorization: 'Bearer valid-length-before-setup-1234' },
      }),
      false,
    )

    // Setup created, duplicate rejected
    const created = localMgr.generateAndConfigureSecret()
    assert.equal(created.ok, true)
    secrets.push(created.secret)
    assert.equal(localMgr.generateAndConfigureSecret().ok, false)

    // Invalid secret rejected
    assert.equal(
      localMgr.verifyBootstrapBearer({
        url: '/api/v1/auth/session',
        headers: { authorization: 'Bearer wrong-owner-secret-00000000' },
      }),
      false,
    )

    // Issue remembered session and revoke via unknown cookie + real cookie
    const issued = localMgr.issueSessionCookie('local-owner', { remember: true })
    tokens.push(issued.token)
    assert.equal(
      localMgr.authenticateRequest({
        url: '/api/v1/office',
        headers: { cookie: 'watchhouse_session=nonexistent-token' },
      }),
      null,
    )

    // Restart restores remembered session
    const restoredMgr = createSessionManager({
      secretStore,
      sessionStore,
      clock: () => nowMs,
    })
    assert.ok(
      restoredMgr.authenticateRequest({
        url: '/api/v1/office',
        headers: { cookie: `watchhouse_session=${issued.token}` },
      }),
    )

    // Revoke single session
    restoredMgr.revokeRequestSession({
      url: '/api/v1/auth/session',
      headers: { cookie: `watchhouse_session=${issued.token}` },
    })

    // Issue another remembered session and expire it
    const expiring = restoredMgr.issueSessionCookie('local-owner', { remember: true })
    tokens.push(expiring.token)
    nowMs += 31 * 24 * 60 * 60 * 1000
    assert.equal(
      restoredMgr.authenticateRequest({
        url: '/api/v1/office',
        headers: { cookie: `watchhouse_session=${expiring.token}` },
      }),
      null,
    )

    // Rotate secret (triggers revokeAll + auth_secret_rotated)
    const rotated = restoredMgr.generateAndConfigureSecret({ replace: true })
    assert.equal(rotated.ok, true)
    secrets.push(rotated.secret)
  } finally {
    console.log = originalLog
    console.warn = originalWarn
    db.close()
  }

  const allRaw = [...logLines, ...warnLines].join('\n')
  for (const s of [SECRET, ...secrets, ...tokens]) {
    assert.ok(!allRaw.includes(s), 'auth logs must never contain plaintext secrets or tokens')
  }

  const logs = logLines.map((l) => JSON.parse(l))
  const warns = warnLines.map((l) => JSON.parse(l))

  const warnReasons = (event) =>
    new Set(warns.filter((e) => e.event === event).map((e) => e.reason))
  const logEvents = new Set(logs.map((e) => e.event))

  assert.deepEqual(
    warnReasons('auth_bearer_rejected'),
    new Set([
      'query_credential',
      'missing_header',
      'invalid_length',
      'setup_required',
      'invalid_secret',
    ]),
  )
  assert.deepEqual(
    warnReasons('auth_setup_rejected'),
    new Set(['managed_by_env', 'already_configured']),
  )
  assert.ok(warnReasons('auth_session_invalid').has('unknown_session'))

  for (const expected of [
    'auth_secret_created',
    'auth_secret_rotated',
    'auth_sessions_revoked_all',
    'auth_session_issued',
    'auth_session_restored',
    'auth_session_expired',
    'auth_session_revoked',
  ]) {
    assert.ok(logEvents.has(expected), `expected log event ${expected}`)
  }
})
