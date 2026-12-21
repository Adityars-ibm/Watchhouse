import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createSessionManager } from '../server/auth.ts'
import { createDamPoller } from '../server/dam/poller.ts'
import { createOfficeServer, parseBobTimeoutMs } from '../server/index.ts'

const SECRET = 'test-bootstrap-secret-1234567890'

function request(port, { method = 'GET', path = '/', headers = {} } = {}) {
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
