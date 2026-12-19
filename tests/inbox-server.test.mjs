import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createSessionManager } from '../server/auth.ts'
import { createDamPoller } from '../server/dam/poller.ts'
import { createOwnerInboxService } from '../server/inbox/service.ts'
import { InboxPolicyError, validateSecureProviderUrl } from '../server/inbox/validation.ts'
import { createOfficeServer } from '../server/index.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

const BOOTSTRAP_SECRET = 'test-bootstrap-secret-inbox-123456'

function requestJson({ port, path, method = 'GET', headers = {}, body = undefined }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const reqHeaders = { Host: `127.0.0.1:${port}`, ...headers }
    if (payload !== undefined) {
      reqHeaders['Content-Type'] = 'application/json'
      reqHeaders['Content-Length'] = Buffer.byteLength(payload)
    }
    const req = http.request(
      { host: '127.0.0.1', port, path, method, headers: reqHeaders },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text,
            json: text ? JSON.parse(text) : null,
          })
        })
      },
    )
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

function createMockPoller() {
  return createDamPoller({
    adapter: {
      async listAgents() {
        return []
      },
      async listPendingApprovals() {
        return []
      },
      async listSessions() {
        return []
      },
      async getCliVersion() {
        return 'dam-test-1.0'
      },
      getDetectedVersions() {
        return { cliVersion: 'dam-test-1.0', serverVersion: 'srv-test-1.0' }
      },
    },
    bindings: [],
  })
}

function baseReq(overrides) {
  return {
    id: overrides.id,
    projectId: overrides.projectId ?? 'atlas',
    projectName: overrides.projectName ?? 'Atlas',
    priority: overrides.priority ?? 'high',
    riskCategory: overrides.riskCategory,
    title: overrides.title ?? `Request ${overrides.id}`,
    whatIsBlocked: 'Dependent task is parked.',
    whatWasTried: ['Checked read-only status'],
    parallelWorkContinuing: ['Offline research continues'],
    exactDecision: 'Explicitly authorize or defer.',
    options: [
      {
        id: 'approve',
        label: 'Approve',
        consequence: 'Triggers verification check before resume.',
        requiresOwnerAuth: true,
      },
      {
        id: 'defer',
        label: 'Defer',
        consequence: 'Keeps work parked.',
        requiresOwnerAuth: false,
      },
    ],
    effortEstimate: '2 min',
    deadlineAt: overrides.deadlineAt,
    preAuthorizedReversibleFallback: overrides.preAuthorizedReversibleFallback ?? null,
    fallbackOwner: overrides.fallbackOwner ?? null,
    revisitAt: overrides.revisitAt ?? null,
    secureProviderUrl: overrides.secureProviderUrl ?? null,
    verification: {
      kind: 'independent_check',
      description: 'Independent check must pass.',
      lastCheckedAt: null,
      passed: null,
      failureReason: null,
    },
    linkedRunIds: overrides.linkedRunIds ?? ['run-atlas-ada-1'],
    dedupeKey: overrides.dedupeKey ?? null,
  }
}

test('secureProviderUrl enforces HTTPS-only without credentials or secret query params', () => {
  assert.equal(validateSecureProviderUrl('https://github.com/settings/apps'), 'https://github.com/settings/apps')
  assert.equal(validateSecureProviderUrl(null), null)
  assert.throws(() => validateSecureProviderUrl('http://github.com/settings/apps'), InboxPolicyError)
  assert.throws(() => validateSecureProviderUrl('javascript:alert(1)'), InboxPolicyError)
  assert.throws(() => validateSecureProviderUrl('https://user:pass@example.com'), InboxPolicyError)
  assert.throws(() => validateSecureProviderUrl('https://example.com?token=secret123'), InboxPolicyError)
})

test('expiry rules cover all 6 risk categories without granting consent by timeout', () => {
  let now = Date.parse('2026-12-19T12:30:00Z')
  const clock = () => now
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  const registry = createRegistryService({ store: registryStore, clock })
  const fx = registryFixture(now)
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-exp-reg',
    projects: fx.projects,
    profiles: fx.profiles,
    bindings: fx.bindings,
  })
  const store = createMemoryInboxStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock,
  })
  const inbox = createOwnerInboxService({ registryStore, store, clock })

  try {
    const deadlineAt = new Date(now + 60_000).toISOString()
    const highRisk = ['credential', 'production', 'spending', 'security', 'irreversible']
    for (const category of highRisk) {
      // High-risk categories cannot have a pre-authorized fallback.
      assert.throws(
        () =>
          inbox.createRequest(
            baseReq({
              id: `bad-${category}`,
              riskCategory: category,
              deadlineAt,
              preAuthorizedReversibleFallback: 'Unsafe fallback',
            }),
          ),
        InboxPolicyError,
      )
      inbox.createRequest(
        baseReq({
          id: `req-${category}`,
          riskCategory: category,
          deadlineAt,
          preAuthorizedReversibleFallback: null,
        }),
      )
    }

    // Only reversible_assumption with non-null preAuthorizedReversibleFallback may proceed.
    inbox.createRequest(
      baseReq({
        id: 'req-reversible-ok',
        riskCategory: 'reversible_assumption',
        deadlineAt,
        preAuthorizedReversibleFallback: 'Sort descending by impact score.',
        fallbackOwner: 'local-owner',
      }),
    )

    // Advance past deadline.
    now += 120_000
    inbox.evaluateDeadlines()

    for (const category of highRisk) {
      const req = store.getInboxRequest(`req-${category}`)
      assert.equal(req?.status, 'expired_parked', `${category} must expire parked`)
      assert.equal(req?.expired, true)
      assert.equal(req?.escalated, true)
    }

    const rev = store.getInboxRequest('req-reversible-ok')
    assert.equal(rev?.status, 'proceeded_reversible')
    assert.equal(rev?.expired, true)
    assert.equal(rev?.escalated, false)
    assert.equal(rev?.fallbackOwner, 'local-owner')
    assert.ok(rev?.revisitAt)
  } finally {
    registryStore.close()
  }
})

test('inbox HTTP endpoints enforce deduplication, verification_failed blocking resume, exactly-once resume, and 401/403/409/422', async () => {
  let now = Date.parse('2026-12-19T12:30:00Z')
  const clock = () => now
  let verifyPasses = false
  const resumeCommands = []

  const poller = createMockPoller()
  await poller.pollOnce()

  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  const registry = createRegistryService({ store: registryStore, clock })
  const fx = registryFixture(now)
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-inbox-http',
    projects: fx.projects,
    profiles: fx.profiles,
    bindings: fx.bindings,
  })
  const store = createMemoryInboxStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock,
  })
  const inboxService = createOwnerInboxService({
    registryStore,
    store,
    clock,
    verifier: async () =>
      verifyPasses
        ? { passed: true }
        : { passed: false, failureReason: 'Independent check returned 401.' },
    onResumeRun: async (cmd) => {
      resumeCommands.push(cmd)
    },
  })

  // Deduplication by dedupeKey
  const deadlineAt = new Date(now + 3_600_000).toISOString()
  const created1 = inboxService.createRequest(
    baseReq({
      id: 'req-cred-1',
      riskCategory: 'credential',
      deadlineAt,
      secureProviderUrl: 'https://github.com/settings/apps',
      dedupeKey: 'dedupe-atlas-cred-1',
    }),
  )
  const created2 = inboxService.createRequest(
    baseReq({
      id: 'req-cred-dup',
      riskCategory: 'credential',
      deadlineAt,
      dedupeKey: 'dedupe-atlas-cred-1',
    }),
  )
  assert.equal(created1.deduplicated, false)
  assert.equal(created2.deduplicated, true)
  assert.equal(created2.request.id, 'req-cred-1')

  const sessionManager = createSessionManager({
    bootstrapSecret: BOOTSTRAP_SECRET,
    ownerId: 'local-owner',
  })
  const server = createOfficeServer({
    poller,
    sessionManager,
    registry,
    inboxService,
    port: 0,
  })

  try {
    const { port } = await server.listen()

    // 1. Unauthenticated routes return opaque 401
    for (const [method, path] of [
      ['GET', '/api/v1/inbox'],
      ['POST', '/api/v1/inbox/req-cred-1/reply'],
      ['POST', '/api/v1/inbox/req-cred-1/verify'],
    ]) {
      const res = await requestJson({ port, path, method })
      assert.equal(res.status, 401, `${method} ${path} should be 401`)
      assert.equal(res.headers['cache-control'], 'no-store')
      assert.deepEqual(res.json, { error: 'unauthorized' })
    }

    // Bad Origin -> 403
    assert.equal(
      (
        await requestJson({
          port,
          path: '/api/v1/inbox',
          headers: { Origin: 'https://evil.example' },
        })
      ).status,
      403,
    )

    // Authenticate session
    const authRes = await requestJson({
      port,
      path: '/api/v1/auth/session',
      method: 'POST',
      headers: { Authorization: `Bearer ${BOOTSTRAP_SECRET}` },
    })
    const cookieHeader = (authRes.headers['set-cookie']?.[0] ?? '').split(';')[0]
    const authHeaders = { Cookie: cookieHeader }

    // 2. GET /api/v1/inbox returns live snapshot
    const snap1 = await requestJson({ port, path: '/api/v1/inbox', headers: authHeaders })
    assert.equal(snap1.status, 200)
    assert.equal(snap1.headers['cache-control'], 'no-store')
    assert.equal(snap1.json.source, 'live')
    assert.equal(snap1.json.digest.waitingOwnerCount, 1)

    // 3. Owner replies while independent check FAILS -> verification_failed, no resume!
    const failedReply = await requestJson({
      port,
      path: '/api/v1/inbox/req-cred-1/reply',
      method: 'POST',
      headers: authHeaders,
      body: {
        optionId: 'approve',
        note: 'Rotated token in portal',
        idempotencyKey: 'reply-cred-fail-1',
      },
    })
    assert.equal(failedReply.status, 200)
    assert.equal(failedReply.json.verified, false)
    assert.equal(failedReply.json.resumeDispatched, false)
    assert.equal(failedReply.json.resumeCommandId, null)
    assert.equal(resumeCommands.length, 0)
    assert.equal(store.getInboxRequest('req-cred-1')?.status, 'verification_failed')

    // Explicit /verify while failing keeps verification_failed
    const verifyFail = await requestJson({
      port,
      path: '/api/v1/inbox/req-cred-1/verify',
      method: 'POST',
      headers: authHeaders,
    })
    assert.equal(verifyFail.status, 200)
    assert.equal(verifyFail.json.verified, false)
    assert.equal(verifyFail.json.request.status, 'verification_failed')

    // 4. Independent check now passes -> reply resolves and dispatches EXACTLY ONE resume!
    verifyPasses = true
    const okReply = await requestJson({
      port,
      path: '/api/v1/inbox/req-cred-1/reply',
      method: 'POST',
      headers: authHeaders,
      body: {
        optionId: 'approve',
        note: 'Confirmed token rotated',
        idempotencyKey: 'reply-cred-ok-1',
      },
    })
    assert.equal(okReply.status, 200)
    assert.equal(okReply.json.verified, true)
    assert.equal(okReply.json.resumeDispatched, true)
    assert.ok(okReply.json.resumeCommandId)
    assert.equal(resumeCommands.length, 1)

    // Duplicate reply (same key AND new key on already-resolved request) creates NO second receipt or resume!
    const dupSameKey = await requestJson({
      port,
      path: '/api/v1/inbox/req-cred-1/reply',
      method: 'POST',
      headers: authHeaders,
      body: {
        optionId: 'approve',
        note: 'Confirmed token rotated',
        idempotencyKey: 'reply-cred-ok-1',
      },
    })
    assert.equal(dupSameKey.status, 200)
    assert.equal(dupSameKey.json.resumeCommandId, okReply.json.resumeCommandId)

    const dupNewKey = await requestJson({
      port,
      path: '/api/v1/inbox/req-cred-1/reply',
      method: 'POST',
      headers: authHeaders,
      body: {
        optionId: 'approve',
        note: 'Duplicate click',
        idempotencyKey: 'reply-cred-ok-2',
      },
    })
    assert.equal(dupNewKey.status, 200)
    assert.equal(dupNewKey.json.receiptId, okReply.json.receiptId)
    assert.equal(resumeCommands.length, 1)

    // Same idempotency key with different payload -> 409
    const keyMismatch = await requestJson({
      port,
      path: '/api/v1/inbox/req-cred-1/reply',
      method: 'POST',
      headers: authHeaders,
      body: {
        optionId: 'defer',
        note: 'Different option',
        idempotencyKey: 'reply-cred-ok-1',
      },
    })
    assert.equal(keyMismatch.status, 409)
    assert.deepEqual(keyMismatch.json, { error: 'conflict' })

    // Invalid option on a fresh request -> 422
    inboxService.createRequest(
      baseReq({
        id: 'req-opt-check',
        riskCategory: 'spending',
        deadlineAt,
      }),
    )
    const badOpt = await requestJson({
      port,
      path: '/api/v1/inbox/req-opt-check/reply',
      method: 'POST',
      headers: authHeaders,
      body: {
        optionId: 'nonexistent-option',
        note: 'Bad',
        idempotencyKey: 'reply-bad-opt',
      },
    })
    assert.equal(badOpt.status, 422)
    assert.deepEqual(badOpt.json, { error: 'policy_violation' })
  } finally {
    await server.close()
    registryStore.close()
  }
})
