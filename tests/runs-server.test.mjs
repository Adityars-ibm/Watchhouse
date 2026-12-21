import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createSessionManager } from '../server/auth.ts'
import { createDamPoller } from '../server/dam/poller.ts'
import { createOfficeServer } from '../server/index.ts'
import { createMcpHandoffService } from '../server/mcp/handoff-service.ts'
import { createRegistryService } from '../server/registry/service.ts'
import {
  createRunSupervisor,
  fullRunControlCapabilities,
} from '../server/runs/supervisor.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

const BOOTSTRAP_SECRET = 'test-bootstrap-secret-runs-123456'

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
  const adapter = {
    async listAgents() {
      return [{ id: 'agent-atlas-ada', name: 'Ada', disabled: false, overBudget: false }]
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
  }
  return createDamPoller({
    adapter,
    bindings: [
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
}

test('run-control HTTP routes enforce 401/403/404/405/409/422, no-store, MCP handoff fencing, and preserve Milestones A & B', async () => {
  const poller = createMockPoller()
  await poller.pollOnce()

  const registryStore = openRegistryStore({ dbPath: ':memory:' })
  const registry = createRegistryService({
    store: registryStore,
    getDiscoveredAgents: () => poller.getDiscoveredAgents(),
  })
  const fx = registryFixture()
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'http-seed-runs-1',
    projects: fx.projects.map((p) => ({
      ...p,
      autonomyLevel: p.id === 'atlas' ? 1 : 0, // Atlas autonomy 1, Beacon autonomy 0
    })),
    profiles: fx.profiles,
    bindings: fx.bindings,
  })

  const runStore = createRunControlStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const runSupervisor = createRunSupervisor({
    registryStore,
    runStore,
    capabilities: fullRunControlCapabilities(),
    provider: {
      async submit() {
        return {
          accepted: true,
          damSessionId: 'sess-http-1',
          usage: { costMicros: 250_000, tokensUsed: 8_000, zeroCostModel: false },
          summary: 'HTTP fake submit ok',
        }
      },
      async cancel() {
        return { confirmed: false, timedOut: true }
      },
      async reconcile(input) {
        return {
          found: true,
          damSessionId: input.damSessionId,
          state: 'cancelled',
          summary: 'Confirmed cancelled',
        }
      },
      async getUsage() {
        return { costMicros: 250_000, tokensUsed: 8_000, zeroCostModel: false }
      },
    },
  })
  const mcpHandoff = createMcpHandoffService({
    registryStore,
    runStore,
    enabled: true,
  })
  const sessionManager = createSessionManager({
    bootstrapSecret: BOOTSTRAP_SECRET,
    ownerId: 'local-owner',
  })
  const server = createOfficeServer({
    poller,
    sessionManager,
    registry,
    runSupervisor,
    mcpHandoff,
    port: 0,
  })

  try {
    const { port } = await server.listen()

    // 1. Unauthenticated requests return opaque 401
    for (const [method, path] of [
      ['GET', '/api/v1/runs'],
      ['POST', '/api/v1/runs/dispatch'],
      ['POST', '/api/v1/runs/projects/atlas/command'],
      ['POST', '/api/v1/runs/run-1/command'],
      ['POST', '/api/v1/mcp/handoff'],
      ['POST', '/api/v1/mcp/bindings/agent-atlas-ada/handoff'],
    ]) {
      const res = await requestJson({ port, path, method })
      assert.equal(res.status, 401, `${method} ${path} should be 401`)
      assert.equal(res.headers['cache-control'], 'no-store')
      assert.deepEqual(res.json, { error: 'unauthorized' })
    }

    // 2. Spoofed Host/Origin returns opaque 403
    const badHost = await requestJson({
      port,
      path: '/api/v1/runs',
      headers: { Host: 'evil.example:8787' },
    })
    assert.equal(badHost.status, 403)
    assert.deepEqual(badHost.json, { error: 'forbidden' })

    // Authenticate session cookie
    const authRes = await requestJson({
      port,
      path: '/api/v1/auth/session',
      method: 'POST',
      headers: { Authorization: `Bearer ${BOOTSTRAP_SECRET}` },
    })
    const cookieHeader = (authRes.headers['set-cookie']?.[0] ?? '').split(';')[0]
    const authHeaders = { Cookie: cookieHeader }

    // 3. Milestone A & B backward compatibility
    assert.equal((await requestJson({ port, path: '/api/v1/health' })).status, 200)
    const officeRes = await requestJson({ port, path: '/api/v1/office', headers: authHeaders })
    assert.equal(officeRes.status, 200)
    assert.equal(officeRes.json.source, 'dam')
    const regRes = await requestJson({ port, path: '/api/v1/registry', headers: authHeaders })
    assert.equal(regRes.status, 200)
    assert.equal(regRes.json.source, 'registry')

    // 4. GET /api/v1/runs returns v2 live snapshot
    const runsSnap = await requestJson({ port, path: '/api/v1/runs', headers: authHeaders })
    assert.equal(runsSnap.status, 200)
    assert.equal(runsSnap.headers['cache-control'], 'no-store')
    assert.equal(runsSnap.json.schemaVersion, 2)
    assert.equal(runsSnap.json.source, 'live')

    // 5. Beacon (autonomyLevel 0) rejects dispatch with 422
    const auto0Res = await requestJson({
      port,
      path: '/api/v1/runs/dispatch',
      method: 'POST',
      headers: authHeaders,
      body: {
        projectId: 'beacon',
        bindingId: 'agent-beacon-ada',
        taskLabel: 'Blocked by autonomy 0',
        idempotencyKey: 'http-disp-beacon-0',
      },
    })
    assert.equal(auto0Res.status, 422)
    assert.deepEqual(auto0Res.json, { error: 'policy_violation' })

    // 6. Dispatch on Atlas succeeds (200) and replays noOp (200) and conflicts on mismatch (409)
    const dispRes = await requestJson({
      port,
      path: '/api/v1/runs/dispatch',
      method: 'POST',
      headers: authHeaders,
      body: {
        projectId: 'atlas',
        bindingId: 'agent-atlas-ada',
        taskLabel: 'HTTP run dispatch',
        room: 'backend',
        idempotencyKey: 'http-disp-atlas-1',
      },
    })
    assert.equal(dispRes.status, 200)
    assert.equal(dispRes.json.schemaVersion, 2)
    assert.equal(dispRes.json.accepted, true)
    assert.equal(dispRes.json.noOp, false)
    const runId = dispRes.json.runId

    const dispMismatch = await requestJson({
      port,
      path: '/api/v1/runs/dispatch',
      method: 'POST',
      headers: authHeaders,
      body: {
        projectId: 'atlas',
        bindingId: 'agent-atlas-ada',
        taskLabel: 'Different label same key',
        room: 'backend',
        idempotencyKey: 'http-disp-atlas-1',
      },
    })
    assert.equal(dispMismatch.status, 409)
    assert.deepEqual(dispMismatch.json, { error: 'conflict' })

    // Worker claims run
    const claim = await runSupervisor.claimAndExecuteNext('http-worker-1')
    assert.equal(claim.claimed, true)

    // 7. Scoped MCP handoff route enforces binding match (403), fencing token (409), and accepts valid (200)
    const wrongBinding = await requestJson({
      port,
      path: '/api/v1/mcp/bindings/agent-beacon-ada/handoff',
      method: 'POST',
      headers: authHeaders,
      body: {
        runId,
        assignmentId: claim.run.assignmentId,
        bindingId: 'agent-atlas-ada',
        leaseFencingToken: claim.leaseFencingToken,
        status: 'progress',
        verifiedProgress: 'Mismatch',
        artifacts: [],
        rejectedPaths: [],
        openQuestions: [],
        nextCheck: null,
        idempotencyKey: 'http-mcp-wrong-binding',
      },
    })
    assert.equal(wrongBinding.status, 403)

    const staleMcp = await requestJson({
      port,
      path: '/api/v1/mcp/bindings/agent-atlas-ada/handoff',
      method: 'POST',
      headers: authHeaders,
      body: {
        runId,
        assignmentId: claim.run.assignmentId,
        bindingId: 'agent-atlas-ada',
        leaseFencingToken: 999,
        status: 'progress',
        verifiedProgress: 'Stale',
        artifacts: [],
        rejectedPaths: [],
        openQuestions: [],
        nextCheck: null,
        idempotencyKey: 'http-mcp-stale',
      },
    })
    assert.equal(staleMcp.status, 409)

    const okMcp = await requestJson({
      port,
      path: '/api/v1/mcp/bindings/agent-atlas-ada/handoff',
      method: 'POST',
      headers: authHeaders,
      body: {
        runId,
        assignmentId: claim.run.assignmentId,
        bindingId: 'agent-atlas-ada',
        leaseFencingToken: claim.leaseFencingToken,
        status: 'progress',
        verifiedProgress: 'Tests green on isolated workspace.',
        artifacts: ['server/runs/supervisor.ts'],
        rejectedPaths: [],
        openQuestions: [],
        nextCheck: 'Wait for cancel command test',
        idempotencyKey: 'http-mcp-ok-1',
      },
    })
    assert.equal(okMcp.status, 200)
    assert.equal(okMcp.json.accepted, true)

    // 8. Project pause / unconfirmed freeze (422) / run cancel timeout (cancel_requested) / reconcile (cancelled)
    const pauseRes = await requestJson({
      port,
      path: '/api/v1/runs/projects/atlas/command',
      method: 'POST',
      headers: authHeaders,
      body: {
        command: 'pause',
        reason: 'Operator pause',
        idempotencyKey: 'http-cmd-pause',
      },
    })
    assert.equal(pauseRes.status, 200)
    assert.equal(pauseRes.json.state, 'paused')

    const badFreeze = await requestJson({
      port,
      path: '/api/v1/runs/projects/atlas/command',
      method: 'POST',
      headers: authHeaders,
      body: {
        command: 'freeze',
        reason: 'Missing confirm',
        idempotencyKey: 'http-cmd-freeze-bad',
      },
    })
    assert.equal(badFreeze.status, 422)

    const cancelRes = await requestJson({
      port,
      path: `/api/v1/runs/${runId}/command`,
      method: 'POST',
      headers: authHeaders,
      body: {
        command: 'cancel',
        reason: 'Abort',
        confirmed: true,
        idempotencyKey: 'http-cmd-cancel',
      },
    })
    assert.equal(cancelRes.status, 200)
    assert.equal(cancelRes.json.state, 'cancel_requested')

    const reconRes = await requestJson({
      port,
      path: `/api/v1/runs/${runId}/command`,
      method: 'POST',
      headers: authHeaders,
      body: {
        command: 'reconcile',
        reason: 'Check cancel ack',
        idempotencyKey: 'http-cmd-recon',
      },
    })
    assert.equal(reconRes.status, 200)
    assert.equal(reconRes.json.state, 'cancelled')

    // Unknown run -> 404; wrong method -> 405
    assert.equal(
      (
        await requestJson({
          port,
          path: '/api/v1/runs/missing-run/command',
          method: 'POST',
          headers: authHeaders,
          body: { command: 'reconcile', reason: 'x', idempotencyKey: 'missing-1' },
        })
      ).status,
      404,
    )
    assert.equal(
      (
        await requestJson({
          port,
          path: '/api/v1/runs',
          method: 'DELETE',
          headers: authHeaders,
        })
      ).status,
      405,
    )
  } finally {
    await server.close()
    registryStore.close()
  }
})

test('GET /api/v1/runs/:runId enforces 401/403/404/405 and returns redacted RunDetail with handoff details', async () => {
  const poller = createMockPoller()
  await poller.pollOnce()

  const registryStore = openRegistryStore({ dbPath: ':memory:' })
  const registry = createRegistryService({
    store: registryStore,
    getDiscoveredAgents: () => poller.getDiscoveredAgents(),
  })
  const fx = registryFixture()
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'http-seed-detail-1',
    projects: fx.projects.map((p) => ({ ...p, autonomyLevel: 1 })),
    profiles: fx.profiles,
    bindings: fx.bindings,
  })

  const runStore = createRunControlStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const runSupervisor = createRunSupervisor({
    registryStore,
    runStore,
    capabilities: fullRunControlCapabilities(),
    isOwnerAuthorizedForProject: (ownerId, projectId) =>
      (ownerId === 'local-owner' && projectId !== 'beacon') ||
      (ownerId === 'beacon-owner' && projectId === 'beacon'),
    provider: {
      async submit() {
        return {
          accepted: true,
          damSessionId: 'sess-http-detail-1',
          usage: { costMicros: 120_000, tokensUsed: 4_000, zeroCostModel: false },
          summary: 'Submitted',
        }
      },
      async cancel() {
        return { confirmed: true, terminalState: 'cancelled', summary: 'Cancelled' }
      },
      async reconcile(input) {
        return {
          found: true,
          damSessionId: input.damSessionId,
          state: 'completed',
          summary: 'Done',
          finalText: 'Report line 1\nToken: sk-httpsecret123456789\nReport line 3',
        }
      },
      async getUsage() {
        return { costMicros: 120_000, tokensUsed: 4_000, zeroCostModel: false }
      },
    },
  })
  const mcpHandoff = createMcpHandoffService({
    registryStore,
    runStore,
    enabled: true,
  })
  const sessionManager = createSessionManager({
    bootstrapSecret: BOOTSTRAP_SECRET,
    ownerId: 'local-owner',
  })
  const server = createOfficeServer({
    poller,
    sessionManager,
    registry,
    runSupervisor,
    mcpHandoff,
    port: 0,
  })

  try {
    const { port } = await server.listen()

    // 401 when unauthenticated
    const unauth = await requestJson({ port, path: '/api/v1/runs/run-1' })
    assert.equal(unauth.status, 401)
    assert.equal(unauth.headers['cache-control'], 'no-store')

    const authRes = await requestJson({
      port,
      path: '/api/v1/auth/session',
      method: 'POST',
      headers: { Authorization: `Bearer ${BOOTSTRAP_SECRET}` },
    })
    const cookieHeader = (authRes.headers['set-cookie']?.[0] ?? '').split(';')[0]
    const authHeaders = { Cookie: cookieHeader }

    // 405 for non-GET
    const wrongMethod = await requestJson({
      port,
      path: '/api/v1/runs/run-1',
      method: 'POST',
      headers: authHeaders,
    })
    assert.equal(wrongMethod.status, 405)

    // 404 for unknown run
    const notFound = await requestJson({
      port,
      path: '/api/v1/runs/does-not-exist',
      headers: authHeaders,
    })
    assert.equal(notFound.status, 404)

    // 403 for forbidden project run
    const forbiddenDisp = runSupervisor.dispatch(
      {
        projectId: 'beacon',
        bindingId: 'agent-beacon-ada',
        taskLabel: 'Forbidden run',
        idempotencyKey: 'http-detail-forbid',
      },
      'beacon-owner',
    )
    const forbiddenRes = await requestJson({
      port,
      path: `/api/v1/runs/${forbiddenDisp.runId}`,
      headers: authHeaders,
    })
    assert.equal(forbiddenRes.status, 403)

    // 200 with full RunDetail
    const okDisp = runSupervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'HTTP detail view',
      room: 'backend',
      isReviewTask: true,
      idempotencyKey: 'http-detail-ok',
    })
    const claim = await runSupervisor.claimAndExecuteNext('http-worker-detail')
    assert.equal(claim.claimed, true)

    mcpHandoff.submitHandoff(
      {
        runId: okDisp.runId,
        assignmentId: claim.run.assignmentId,
        bindingId: 'agent-atlas-ada',
        leaseFencingToken: claim.leaseFencingToken,
        status: 'progress',
        verifiedProgress: 'Implemented route',
        artifacts: ['server/index.ts'],
        rejectedPaths: ['old-route'],
        openQuestions: [],
        nextCheck: 'verify 200',
        idempotencyKey: 'http-detail-mcp-1',
      },
      'agent-atlas-ada',
    )

    await runSupervisor.executeRunCommand(okDisp.runId, {
      command: 'reconcile',
      reason: 'Complete run',
      idempotencyKey: 'http-detail-recon-1',
    })

    const detailRes = await requestJson({
      port,
      path: `/api/v1/runs/${okDisp.runId}`,
      headers: authHeaders,
    })
    assert.equal(detailRes.status, 200)
    assert.equal(detailRes.headers['cache-control'], 'no-store')
    assert.equal(detailRes.json.run.runId, okDisp.runId)
    assert.equal(detailRes.json.run.state, 'completed')
    assert.equal(detailRes.json.run.isReviewTask, true)
    assert.equal(
      detailRes.json.finalText,
      'Report line 1\nToken: [redacted]\nReport line 3',
    )
    assert.equal(detailRes.json.handoffs.length, 1)
    assert.deepEqual(detailRes.json.handoffs[0].details, {
      artifacts: ['server/index.ts'],
      rejectedPaths: ['old-route'],
      openQuestions: [],
      nextCheck: 'verify 200',
    })
    assert.ok(detailRes.json.activityEvents.length >= 3)
  } finally {
    await server.close()
    registryStore.close()
  }
})
