import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createSessionManager } from '../server/auth.ts'
import { DamAdapterError } from '../server/dam/cli-adapter.ts'
import { createDamPoller } from '../server/dam/poller.ts'
import { createOfficeServer } from '../server/index.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

const BOOTSTRAP_SECRET = 'test-bootstrap-secret-registry-12345'

function requestJson({ port, path, method = 'GET', headers = {}, body = undefined }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const reqHeaders = {
      Host: `127.0.0.1:${port}`,
      ...headers,
    }
    if (payload !== undefined) {
      reqHeaders['Content-Type'] = 'application/json'
      reqHeaders['Content-Length'] = Buffer.byteLength(payload)
    }
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: reqHeaders,
      },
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
    if (payload !== undefined) {
      req.write(payload)
    }
    req.end()
  })
}

function createMockPoller(options = {}) {
  let failAuth = false
  const adapter = {
    async listAgents() {
      if (failAuth) {
        throw new DamAdapterError('unauthorized', 'provider token revoked')
      }
      return [
        { id: 'agent-atlas-ada', name: 'Ada', disabled: false, overBudget: false },
        {
          id: 'agent-4ef462ff77ae1639',
          name: 'Dammy',
          disabled: false,
          overBudget: false,
        },
      ]
    },
    async listPendingApprovals() {
      return []
    },
    async listSessions() {
      return [
        {
          id: 'sess-1',
          agentId: 'agent-atlas-ada',
          status: 'idle',
          title: 'SENSITIVE PROMPT TITLE SHOULD NEVER LEAK',
        },
      ]
    },
    async getCliVersion() {
      return 'dam-test-1.0'
    },
    getDetectedVersions() {
      return { cliVersion: 'dam-test-1.0', serverVersion: 'srv-test-1.0' }
    },
  }
  const poller = createDamPoller({
    adapter,
    bindings: options.bindings ?? [
      {
        bindingId: 'agent-atlas-ada',
        projectId: 'atlas',
        projectName: 'Atlas',
        displayName: 'Ada',
        role: 'backend',
        room: 'build',
      },
    ],
  })
  return {
    poller,
    revokeAuth() {
      failAuth = true
    },
  }
}

test('registry HTTP endpoints enforce 401/403/409/422, no-store, dry-run plan, apply, retire, promote, and preserve Milestone A routes', async () => {
  const { poller, revokeAuth } = createMockPoller()
  await poller.pollOnce()

  const store = openRegistryStore({ dbPath: ':memory:' })
  const registry = createRegistryService({
    store,
    getDiscoveredAgents: () => poller.getDiscoveredAgents(),
  })
  const sessionManager = createSessionManager({
    bootstrapSecret: BOOTSTRAP_SECRET,
    ownerId: 'local-owner',
  })
  const server = createOfficeServer({
    poller,
    sessionManager,
    registry,
    port: 0,
  })

  try {
    const { port } = await server.listen()

    // 1. Milestone A health & office compatibility
    const healthRes = await requestJson({ port, path: '/api/v1/health' })
    assert.equal(healthRes.status, 200)
    assert.equal(healthRes.headers['cache-control'], 'no-store')
    assert.equal(healthRes.json.ok, true)

    // 2. Unauthenticated registry routes return opaque 401
    for (const [method, path] of [
      ['GET', '/api/v1/registry'],
      ['POST', '/api/v1/registry/plan'],
      ['POST', '/api/v1/registry/apply'],
      ['POST', '/api/v1/registry/bindings/agent-atlas-nova/retire'],
      ['POST', '/api/v1/registry/bindings/agent-atlas-sage/promote-reviewer'],
    ]) {
      const unauth = await requestJson({ port, path, method })
      assert.equal(unauth.status, 401, `${method} ${path} should be 401`)
      assert.equal(unauth.headers['cache-control'], 'no-store')
      assert.deepEqual(unauth.json, { error: 'unauthorized' })
    }

    // 3. Spoofed Host/Origin returns opaque 403
    const badHost = await requestJson({
      port,
      path: '/api/v1/registry',
      headers: { Host: 'evil.example:8787' },
    })
    assert.equal(badHost.status, 403)
    assert.deepEqual(badHost.json, { error: 'forbidden' })

    const badOrigin = await requestJson({
      port,
      path: '/api/v1/registry',
      headers: { Origin: 'https://evil.example' },
    })
    assert.equal(badOrigin.status, 403)
    assert.deepEqual(badOrigin.json, { error: 'forbidden' })

    // Authenticate session cookie
    const authRes = await requestJson({
      port,
      path: '/api/v1/auth/session',
      method: 'POST',
      headers: { Authorization: `Bearer ${BOOTSTRAP_SECRET}` },
    })
    assert.equal(authRes.status, 200)
    const setCookie = authRes.headers['set-cookie']?.[0] ?? ''
    assert.match(setCookie, /HttpOnly/)
    assert.match(setCookie, /SameSite=Strict/)
    const cookieHeader = setCookie.split(';')[0]
    const authHeaders = { Cookie: cookieHeader }

    // Milestone A GET /api/v1/office still works identically
    const officeRes = await requestJson({
      port,
      path: '/api/v1/office',
      headers: authHeaders,
    })
    assert.equal(officeRes.status, 200)
    assert.equal(officeRes.json.source, 'dam')
    assert.equal(officeRes.text.includes('SENSITIVE PROMPT TITLE'), false)

    // 4. GET /api/v1/registry merges sanitized discoveredAgents
    const initialSnap = await requestJson({
      port,
      path: '/api/v1/registry',
      headers: authHeaders,
    })
    assert.equal(initialSnap.status, 200)
    assert.equal(initialSnap.headers['cache-control'], 'no-store')
    assert.equal(initialSnap.json.source, 'registry')
    assert.equal(initialSnap.json.revision, 0)
    assert.equal(initialSnap.json.discoveredAgents.length, 2)
    assert.equal(initialSnap.text.includes('SENSITIVE PROMPT TITLE'), false)

    // 5. POST /api/v1/registry/plan is a zero-write dry run
    const fx = registryFixture()
    const planRes = await requestJson({
      port,
      path: '/api/v1/registry/plan',
      method: 'POST',
      headers: authHeaders,
      body: {
        expectedRevision: 0,
        projects: fx.projects,
        profiles: fx.profiles,
        bindings: fx.bindings,
      },
    })
    assert.equal(planRes.status, 200)
    assert.equal(planRes.json.canApply, true)
    assert.equal(planRes.json.hasChanges, true)
    assert.equal(store.getRevision(), 0)

    // 6. POST /api/v1/registry/apply commits revision 1
    const applyRes = await requestJson({
      port,
      path: '/api/v1/registry/apply',
      method: 'POST',
      headers: authHeaders,
      body: {
        expectedRevision: 0,
        idempotencyKey: 'http-apply-1',
        projects: fx.projects,
        profiles: fx.profiles,
        bindings: fx.bindings,
      },
    })
    assert.equal(applyRes.status, 200)
    assert.equal(applyRes.json.applied, true)
    assert.equal(applyRes.json.noOp, false)
    assert.equal(applyRes.json.revision, 1)

    // Reapply with same key returns noOp: true
    const reapplyRes = await requestJson({
      port,
      path: '/api/v1/registry/apply',
      method: 'POST',
      headers: authHeaders,
      body: {
        expectedRevision: 0,
        idempotencyKey: 'http-apply-1',
        projects: fx.projects,
        profiles: fx.profiles,
        bindings: fx.bindings,
      },
    })
    assert.equal(reapplyRes.status, 200)
    assert.equal(reapplyRes.json.applied, false)
    assert.equal(reapplyRes.json.noOp, true)

    // Stale expectedRevision returns 409
    const conflictRes = await requestJson({
      port,
      path: '/api/v1/registry/apply',
      method: 'POST',
      headers: authHeaders,
      body: {
        expectedRevision: 0,
        idempotencyKey: 'http-apply-stale',
        projects: fx.projects,
        profiles: fx.profiles,
        bindings: fx.bindings,
      },
    })
    assert.equal(conflictRes.status, 409)
    assert.deepEqual(conflictRes.json, { error: 'conflict' })

    // Escalation returns 422 with policy_violation and diff, leaving rev untouched
    const escalatedBindings = fx.bindings.map((b) =>
      b.bindingId === 'agent-atlas-nova'
        ? { ...b, flavour: { ...b.flavour, maxSpendUsd: 99 } }
        : b,
    )
    const rejectRes = await requestJson({
      port,
      path: '/api/v1/registry/apply',
      method: 'POST',
      headers: authHeaders,
      body: {
        expectedRevision: 1,
        idempotencyKey: 'http-apply-escalate',
        projects: fx.projects,
        profiles: fx.profiles,
        bindings: escalatedBindings,
      },
    })
    assert.equal(rejectRes.status, 422)
    assert.equal(rejectRes.json.error, 'policy_violation')
    assert.equal(rejectRes.json.diff.canApply, false)
    assert.equal(store.getRevision(), 1)

    // 7. Promote shadow reviewer Sage -> active (rev 2)
    const promoteRes = await requestJson({
      port,
      path: '/api/v1/registry/bindings/agent-atlas-sage/promote-reviewer',
      method: 'POST',
      headers: authHeaders,
      body: {
        expectedRevision: 1,
        evidenceSummary: 'Owner evaluated 15 shadow reviews with 0 missed defects.',
        missedDefects: 0,
        falsePositives: 1,
        idempotencyKey: 'http-promote-sage-1',
      },
    })
    assert.equal(promoteRes.status, 200)
    assert.equal(promoteRes.json.binding.reviewMode, 'active')
    assert.equal(promoteRes.json.revision, 2)

    // Promoting again returns 422
    const promoteAgain = await requestJson({
      port,
      path: '/api/v1/registry/bindings/agent-atlas-sage/promote-reviewer',
      method: 'POST',
      headers: authHeaders,
      body: {
        expectedRevision: 2,
        evidenceSummary: 'Repeat',
        missedDefects: 0,
        falsePositives: 0,
        idempotencyKey: 'http-promote-sage-2',
      },
    })
    assert.equal(promoteAgain.status, 422)

    // 8. Retire Nova preserving history and closing lease (rev 3)
    store.openLease('agent-atlas-nova', 'atlas')
    const retireRes = await requestJson({
      port,
      path: '/api/v1/registry/bindings/agent-atlas-nova/retire',
      method: 'POST',
      headers: authHeaders,
      body: {
        expectedRevision: 2,
        reason: 'HTTP retirement test',
        idempotencyKey: 'http-retire-nova-1',
      },
    })
    assert.equal(retireRes.status, 200)
    assert.equal(retireRes.json.closedLeaseCount, 1)
    assert.equal(retireRes.json.binding.status, 'retired')
    assert.equal(retireRes.json.revision, 3)

    // Unknown binding returns 404
    const missingRetire = await requestJson({
      port,
      path: '/api/v1/registry/bindings/does-not-exist/retire',
      method: 'POST',
      headers: authHeaders,
      body: {
        expectedRevision: 3,
        reason: 'Cleanup',
        idempotencyKey: 'http-retire-missing',
      },
    })
    assert.equal(missingRetire.status, 404)

    // 9. Wrong HTTP method returns 405
    const wrongMethod = await requestJson({
      port,
      path: '/api/v1/registry',
      method: 'DELETE',
      headers: authHeaders,
    })
    assert.equal(wrongMethod.status, 405)

    // 10. Provider auth revocation purges discoveredAgents
    revokeAuth()
    await poller.pollOnce()
    const afterRevoke = await requestJson({
      port,
      path: '/api/v1/registry',
      headers: authHeaders,
    })
    assert.equal(afterRevoke.status, 200)
    assert.equal(afterRevoke.json.discoveredAgents.length, 0)
  } finally {
    await server.close()
    store.close()
  }
})
