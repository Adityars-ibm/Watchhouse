import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createSessionManager } from '../server/auth.ts'
import { createDamPoller } from '../server/dam/poller.ts'
import { createOfficeServer } from '../server/index.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createRoomsService } from '../server/rooms/service.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createRoomsStore } from '../server/store/rooms-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

const BOOTSTRAP_SECRET = 'test-bootstrap-secret-rooms-123456'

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

async function setupServer(options = {}) {
  let now = options.now ?? Date.parse('2026-12-19T13:00:00Z')
  const clock = () => now
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  const registry = createRegistryService({ store: registryStore, clock })
  const fx = registryFixture(now)
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-rooms-reg',
    projects: fx.projects,
    profiles: fx.profiles,
    bindings: fx.bindings,
  })
  const inboxStore = createMemoryInboxStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock,
  })
  const roomsStore = createRoomsStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock,
  })
  const rooms = createRoomsService({
    store: roomsStore,
    registryStore,
    inboxStore,
    clock,
    isOwnerAuthorizedForProject: options.isOwnerAuthorizedForProject,
  })
  const sessionManager = createSessionManager({
    bootstrapSecret: BOOTSTRAP_SECRET,
    ownerId: 'local-owner',
  })
  const officeServer = createOfficeServer({
    poller: createMockPoller(),
    sessionManager,
    registry,
    rooms,
    host: '127.0.0.1',
    port: 0,
  })
  const { port } = await officeServer.listen()
  const authRes = await requestJson({
    port,
    path: '/api/v1/auth/session',
    method: 'POST',
    headers: { Authorization: `Bearer ${BOOTSTRAP_SECRET}` },
  })
  assert.equal(authRes.status, 200)
  const setCookie = authRes.headers['set-cookie']
  assert.ok(setCookie && setCookie.length > 0)
  const cookie = setCookie[0].split(';')[0]

  return {
    port,
    cookie,
    registryStore,
    inboxStore,
    roomsStore,
    rooms,
    advanceMs(ms) {
      now += ms
    },
    getNow() {
      return now
    },
    async close() {
      await officeServer.close()
      registryStore.close()
    },
  }
}

function baseCreateRoom(now, overrides = {}) {
  return {
    projectId: overrides.projectId ?? 'atlas',
    workRef: overrides.workRef ?? 'idea-payments-retry',
    kind: overrides.kind ?? 'planning',
    title: overrides.title ?? 'Planning: Idempotent payment retries',
    question: overrides.question ?? 'Should we accept server-side idempotency keys?',
    presenterId: overrides.presenterId ?? 'nova',
    presenterEvidence: overrides.presenterEvidence ?? [
      { label: 'Incident brief', kind: 'research', uri: null },
    ],
    requiredRoles: overrides.requiredRoles ?? ['manager', 'backend', 'qa'],
    challengerId: overrides.challengerId ?? 'sage',
    deadlineAt: overrides.deadlineAt ?? new Date(now + 2 * 3_600_000).toISOString(),
    outcomeRule: overrides.outcomeRule ?? 'Consensus after blind round 1; unresolved veto escalates.',
    idempotencyKey: overrides.idempotencyKey ?? 'create-room-1',
  }
}

test('blind round-1 hides unrevealed content and enforces reveal deadline & missing role handling', async () => {
  const ctx = await setupServer()
  try {
    const createRes = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: baseCreateRoom(ctx.getNow()),
    })
    assert.equal(createRes.status, 200)
    assert.equal(createRes.headers['cache-control'], 'no-store')
    assert.equal(createRes.json.noOp, false)
    const roomId = createRes.json.room.id
    assert.equal(createRes.json.room.phase, 'blind_round_1')
    assert.deepEqual(createRes.json.room.revealedPositions, [])

    const secretText = 'SUPER-SECRET-BLIND-RATIONALE-XYZ'
    const pos1Res = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 1,
        participantId: 'morgan',
        role: 'manager',
        stance: 'veto',
        severity: 'blocker',
        summary: secretText,
        evidence: [{ label: 'Secret note', kind: 'spec', uri: null }],
        proposedAction: 'Block immediately',
        idempotencyKey: 'pos-morgan-r1',
      },
    })
    assert.equal(pos1Res.status, 200)
    assert.equal(pos1Res.json.room.phase, 'blind_round_1')
    assert.deepEqual(pos1Res.json.room.revealedPositions, [])
    assert.equal(pos1Res.text.includes(secretText), false)
    assert.equal(pos1Res.text.includes('"stance"'), false)
    assert.equal(pos1Res.text.includes('"severity"'), false)
    assert.equal(pos1Res.text.includes('"proposedAction"'), false)

    // GET /api/v1/rooms MUST NOT leak unrevealed content, stance, or severity.
    const getRes = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms?projectId=atlas',
      headers: { Cookie: ctx.cookie },
    })
    assert.equal(getRes.status, 200)
    assert.equal(getRes.headers['cache-control'], 'no-store')
    assert.equal(getRes.json.source, 'live')
    assert.equal(getRes.json.rooms.length, 1)
    assert.deepEqual(getRes.json.rooms[0].revealedPositions, [])
    assert.equal(getRes.text.includes(secretText), false)
    assert.equal(getRes.text.includes('"veto"'), false)
    assert.equal(getRes.text.includes('"blocker"'), false)

    const statuses = getRes.json.rooms[0].submissionStatuses
    assert.equal(statuses.length, 3)
    const managerStatus = statuses.find((s) => s.role === 'manager')
    const backendStatus = statuses.find((s) => s.role === 'backend')
    const qaStatus = statuses.find((s) => s.role === 'qa')
    assert.equal(managerStatus.submitted, true)
    assert.equal(managerStatus.participantId, 'morgan')
    assert.equal(managerStatus.isChallenger, false)
    assert.equal(backendStatus.submitted, false)
    assert.equal(backendStatus.submittedAt, null)
    assert.equal(qaStatus.submitted, false)
    assert.deepEqual(Object.keys(managerStatus).sort(), [
      'isChallenger',
      'participantId',
      'role',
      'submitted',
      'submittedAt',
    ])

    // Round 2 before reveal is rejected with 409.
    const earlyR2 = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 2,
        participantId: 'sage',
        role: 'qa',
        stance: 'revise',
        severity: 'concern',
        summary: 'Early rebuttal',
        evidence: [],
        idempotencyKey: 'pos-sage-early-r2',
      },
    })
    assert.equal(earlyR2.status, 409)

    // Cannot reveal before deadline while required roles are missing (even with forceAfterDeadline).
    const earlyReveal = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/reveal`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { forceAfterDeadline: true },
    })
    assert.equal(earlyReveal.status, 422)

    // Advance past deadline and force reveal; missing roles remain submitted: false.
    ctx.advanceMs(3 * 3_600_000)
    const revealRes = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/reveal`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { forceAfterDeadline: true, idempotencyKey: 'reveal-1' },
    })
    assert.equal(revealRes.status, 200)
    assert.equal(revealRes.json.room.phase, 'revealed_round_1')
    assert.deepEqual(revealRes.json.missingRoles, ['backend', 'qa'])
    assert.equal(revealRes.json.room.revealedPositions.length, 1)
    assert.equal(revealRes.json.room.revealedPositions[0].summary, secretText)
    assert.equal(
      revealRes.json.room.submissionStatuses.find((s) => s.role === 'backend').submitted,
      false,
    )
    assert.equal(
      revealRes.json.room.submissionStatuses.find((s) => s.role === 'qa').submitted,
      false,
    )

    // Repeat reveal with empty body is idempotent no-op.
    const repeatReveal = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/reveal`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
    })
    assert.equal(repeatReveal.status, 200)
    assert.equal(repeatReveal.json.noOp, true)
  } finally {
    await ctx.close()
  }
})

test('round 2 rebuttal, challenger tracking, veto blocking accept, and deadlock inbox escalation', async () => {
  const ctx = await setupServer()
  try {
    const createRes = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: baseCreateRoom(ctx.getNow(), {
        kind: 'architecture',
        requiredRoles: ['backend', 'security'],
        challengerId: 'security-lead',
        idempotencyKey: 'create-arch-deadlock',
      }),
    })
    const roomId = createRes.json.room.id

    // Round 1 submissions
    await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 1,
        participantId: 'ada',
        role: 'backend',
        stance: 'accept',
        severity: 'info',
        summary: 'Shared pool reduces setup latency.',
        evidence: [],
        idempotencyKey: 'arch-ada-r1',
      },
    })
    const secR1 = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 1,
        participantId: 'security-lead',
        role: 'security',
        stance: 'veto',
        severity: 'blocker',
        summary: 'Breaks credential isolation.',
        evidence: [{ label: 'Isolation spec', kind: 'spec', uri: null }],
        idempotencyKey: 'arch-sec-r1',
      },
    })
    assert.equal(secR1.json.submissionStatus.isChallenger, true)

    // Duplicate round 1 submission from same participant with different key -> 409
    const dupPos = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 1,
        participantId: 'ada',
        role: 'backend',
        stance: 'revise',
        severity: 'concern',
        summary: 'Changing my blind vote',
        evidence: [],
        idempotencyKey: 'arch-ada-r1-dup',
      },
    })
    assert.equal(dupPos.status, 409)

    // Reveal round 1 (empty body supported)
    const rev = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/reveal`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
    })
    assert.equal(rev.status, 200)
    assert.equal(rev.json.room.phase, 'revealed_round_1')

    // Unresolved veto blocks outcome: 'accept' with 422
    const blockedAccept = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/decision`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        outcome: 'accept',
        rationale: 'Trying to override security veto',
        dissent: ['security-lead vetoed'],
        actionItems: [],
        idempotencyKey: 'dec-blocked-1',
      },
    })
    assert.equal(blockedAccept.status, 422)

    // Round 3 exceeds two-round limit -> 422
    const round3 = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 3,
        participantId: 'ada',
        role: 'backend',
        stance: 'accept',
        severity: 'info',
        summary: 'Too many rounds',
        evidence: [],
        idempotencyKey: 'arch-ada-r3',
      },
    })
    assert.equal(round3.status, 422)

    // Round 2 rebuttal: challenger maintains veto, completing round 2 triggers deadlock escalation
    const adaR2 = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 2,
        participantId: 'ada',
        role: 'backend',
        stance: 'revise',
        severity: 'concern',
        summary: 'Proposing namespace prefix fallback.',
        evidence: [],
        idempotencyKey: 'arch-ada-r2',
      },
    })
    assert.equal(adaR2.status, 200)
    assert.equal(adaR2.json.room.phase, 'rebuttal_round_2')
    assert.equal(adaR2.json.room.round, 2)
    assert.equal(adaR2.json.escalated, false)

    const secR2 = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 2,
        participantId: 'security-lead',
        role: 'security',
        stance: 'veto',
        severity: 'blocker',
        summary: 'Namespace prefix still shares credentials.',
        evidence: [],
        idempotencyKey: 'arch-sec-r2',
      },
    })
    assert.equal(secR2.status, 200)
    assert.equal(secR2.json.escalated, true)
    assert.equal(secR2.json.room.phase, 'deadlocked_escalated')
    assert.equal(secR2.json.room.decision, null)
    assert.ok(secR2.json.room.escalatedInboxRequestId)

    // Owner inbox request was created in shared SQLite DB.
    const inboxReq = ctx.inboxStore.getInboxRequest(secR2.json.room.escalatedInboxRequestId)
    assert.ok(inboxReq)
    assert.equal(inboxReq.status, 'waiting_owner')
    assert.equal(inboxReq.escalated, true)
    assert.equal(inboxReq.preAuthorizedReversibleFallback, null)
    assert.equal(inboxReq.riskCategory, 'security')

    // Transition remains blocked after deadlock escalation (422 on accept).
    const postDeadlockAccept = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/decision`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        outcome: 'accept',
        rationale: 'Should remain blocked',
        dissent: [],
        actionItems: [],
        idempotencyKey: 'dec-after-deadlock',
      },
    })
    assert.equal(postDeadlockAccept.status, 422)
  } finally {
    await ctx.close()
  }
})

test('explicit deadlock recording escalates once and repeated veto withdrawal allows accept', async () => {
  const ctx = await setupServer()
  try {
    // 1. Explicit deadlock without unresolved veto
    const r1 = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: baseCreateRoom(ctx.getNow(), {
        kind: 'architecture',
        requiredRoles: ['architect'],
        challengerId: 'arch-1',
        idempotencyKey: 'create-explicit-deadlock',
      }),
    })
    const roomA = r1.json.room.id
    await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomA}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 1,
        participantId: 'arch-1',
        role: 'architect',
        stance: 'revise',
        severity: 'concern',
        summary: 'Needs owner tradeoff decision.',
        evidence: [],
        idempotencyKey: 'exp-r1',
      },
    })
    await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomA}/reveal`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
    })
    const dl = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomA}/decision`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        outcome: 'defer',
        escalateDeadlock: true,
        rationale: 'Round 2 cannot resolve cost vs latency tradeoff.',
        dissent: ['Architect requested owner choice.'],
        actionItems: [],
        idempotencyKey: 'exp-dl-1',
      },
    })
    assert.equal(dl.status, 200)
    assert.equal(dl.json.escalated, true)
    assert.equal(dl.json.room.phase, 'deadlocked_escalated')
    assert.ok(dl.json.room.escalatedInboxRequestId)
    assert.equal(ctx.inboxStore.listInboxRequests().length, 1)

    // 2. Withdrawn veto in round 2 allows accept, with no issue intent for non-planning room
    const r2 = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: baseCreateRoom(ctx.getNow(), {
        kind: 'architecture',
        requiredRoles: ['security'],
        challengerId: 'sec-1',
        idempotencyKey: 'create-withdraw-veto',
      }),
    })
    const roomB = r2.json.room.id
    await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomB}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 1,
        participantId: 'sec-1',
        role: 'security',
        stance: 'veto',
        severity: 'blocker',
        summary: 'Missing revocation check.',
        evidence: [],
        idempotencyKey: 'wv-r1',
      },
    })
    await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomB}/reveal`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
    })
    await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomB}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 2,
        participantId: 'sec-1',
        role: 'security',
        stance: 'accept',
        severity: 'info',
        summary: 'Revocation test added; veto withdrawn.',
        evidence: [],
        idempotencyKey: 'wv-r2',
      },
    })
    const accepted = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomB}/decision`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        outcome: 'accept',
        rationale: 'Veto resolved after revocation test commitment.',
        dissent: [],
        actionItems: [],
        idempotencyKey: 'wv-accept',
      },
    })
    assert.equal(accepted.status, 200)
    assert.equal(accepted.json.decision.prVoteAuthority, false)
    assert.equal(accepted.json.issueIntent, null)
    assert.equal(ctx.roomsStore.listIssueIntents().length, 0)
  } finally {
    await ctx.close()
  }
})

test('repeated planning acceptance produces exactly 1 deduplicated issue intent and prVoteAuthority is always false', async () => {
  const ctx = await setupServer()
  try {
    const createRes = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: baseCreateRoom(ctx.getNow(), {
        kind: 'planning',
        requiredRoles: ['manager'],
        challengerId: 'morgan',
        idempotencyKey: 'create-plan-dedupe',
      }),
    })
    const roomId = createRes.json.room.id

    await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 1,
        participantId: 'morgan',
        role: 'manager',
        stance: 'accept',
        severity: 'info',
        summary: 'Bounded scope and clear rollback.',
        evidence: [],
        idempotencyKey: 'plan-pos-1',
      },
    })
    await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/reveal`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
    })

    // Attempting to claim prVoteAuthority: true is rejected with 422
    const badVote = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/decision`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        outcome: 'accept',
        rationale: 'Should not grant PR vote',
        dissent: [],
        actionItems: [],
        prVoteAuthority: true,
        idempotencyKey: 'plan-bad-vote',
      },
    })
    assert.equal(badVote.status, 422)

    const payload = {
      outcome: 'accept',
      rationale: 'Accepted with 409 mismatch requirement.',
      dissent: ['Include mismatch test before G1.'],
      revisitTrigger: 'Revisit if key table exceeds 100k rows/day.',
      actionItems: [{ owner: 'ada', summary: 'Write OpenSpec delta', dueCondition: 'Before G1' }],
      issueTitle: 'Add idempotency keys to retryable payment POSTs',
      issueSummary: 'Accepted in planning room.',
      idempotencyKey: 'plan-accept-key-1',
    }
    const d1 = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/decision`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: payload,
    })
    assert.equal(d1.status, 200)
    assert.equal(d1.json.noOp, false)
    assert.equal(d1.json.decision.prVoteAuthority, false)
    assert.equal(d1.json.issueIntent.status, 'queued_for_08')
    assert.equal(d1.json.issueIntent.decisionId, d1.json.decision.decisionId)

    // Repeat with SAME idempotency key -> noOp: true, same intentId
    const d2 = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/decision`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: payload,
    })
    assert.equal(d2.status, 200)
    assert.equal(d2.json.noOp, true)
    assert.equal(d2.json.issueIntent.intentId, d1.json.issueIntent.intentId)

    // Repeat acceptance delivery with DIFFERENT idempotency key -> noOp: true, still 1 intent
    const d3 = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/decision`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { ...payload, idempotencyKey: 'plan-accept-key-2' },
    })
    assert.equal(d3.status, 200)
    assert.equal(d3.json.noOp, true)
    assert.equal(d3.json.issueIntent.intentId, d1.json.issueIntent.intentId)

    // Conflicting outcome on already-decided room -> 409
    const conflict = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/decision`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { ...payload, outcome: 'decline', idempotencyKey: 'plan-decline-key' },
    })
    assert.equal(conflict.status, 409)

    // Exactly ONE issue intent in DB and snapshot
    const intents = ctx.roomsStore.listIssueIntents()
    assert.equal(intents.length, 1)
    assert.equal(intents[0].decisionId, d1.json.decision.decisionId)

    // DB CHECK constraint strictly forbids pr_vote_authority = 1
    assert.throws(() => {
      ctx.registryStore.db
        .prepare('UPDATE room_decisions SET pr_vote_authority = 1 WHERE decision_id = ?')
        .run(d1.json.decision.decisionId)
    })
  } finally {
    await ctx.close()
  }
})

test('demo scope_change pauses implementation and reopens spec gate without clearing history', async () => {
  const ctx = await setupServer()
  try {
    const createRes = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: baseCreateRoom(ctx.getNow(), {
        kind: 'demo',
        title: 'Demo: Export history CSV preview',
        requiredRoles: ['qa'],
        challengerId: 'sage',
        idempotencyKey: 'create-demo-1',
      }),
    })
    const roomId = createRes.json.room.id

    await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 1,
        participantId: 'sage',
        role: 'qa',
        stance: 'revise',
        severity: 'blocker',
        summary: 'Timezone normalization missing in CSV export.',
        evidence: [{ label: 'Preview artifact', kind: 'preview', uri: null }],
        idempotencyKey: 'demo-pos-1',
      },
    })
    await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/reveal`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
    })

    const fb1 = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/demo-feedback`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        authorId: 'morgan',
        role: 'manager',
        kind: 'follow_up',
        summary: 'Track column reorder preference later.',
        evidence: [],
        idempotencyKey: 'demo-fb-1',
      },
    })
    assert.equal(fb1.status, 200)
    assert.equal(fb1.json.feedback.reopensSpecGate, false)
    assert.equal(fb1.json.room.implementationPausedForSpec, false)

    const fb2 = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/demo-feedback`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        authorId: 'sage',
        role: 'qa',
        kind: 'scope_change',
        summary: 'Export timestamps must convert to UTC ISO 8601.',
        evidence: [{ label: 'CSV diff', kind: 'preview', uri: null }],
        idempotencyKey: 'demo-fb-2',
      },
    })
    assert.equal(fb2.status, 200)
    assert.equal(fb2.json.feedback.reopensSpecGate, true)
    assert.equal(fb2.json.room.implementationPausedForSpec, true)
    assert.equal(fb2.json.room.specAmendmentRequested, true)
    assert.equal(fb2.json.room.requiresReDemo, true)
    // Prior history preserved
    assert.equal(fb2.json.room.revealedPositions.length, 1)
    assert.equal(fb2.json.room.demoFeedback.length, 2)
    assert.equal(fb2.json.room.demoFeedback[0].kind, 'follow_up')
    assert.equal(fb2.json.room.demoFeedback[1].kind, 'scope_change')
  } finally {
    await ctx.close()
  }
})

test('HTTP validation, auth, origin, 404, 409, and 422 error responses', async () => {
  const ctx = await setupServer({
    isOwnerAuthorizedForProject: (_ownerId, projectId) => projectId === 'atlas',
  })
  try {
    // 401 unauthenticated
    const unauth = await requestJson({ port: ctx.port, path: '/api/v1/rooms' })
    assert.equal(unauth.status, 401)
    assert.deepEqual(unauth.json, { error: 'unauthorized' })

    // 403 bad Origin
    const badOrigin = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms',
      headers: { Cookie: ctx.cookie, Origin: 'https://evil.example' },
    })
    assert.equal(badOrigin.status, 403)
    assert.deepEqual(badOrigin.json, { error: 'forbidden' })

    // 403 unauthorized project
    const forbiddenProj = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms?projectId=beacon',
      headers: { Cookie: ctx.cookie },
    })
    assert.equal(forbiddenProj.status, 403)

    // 404 unknown room
    const missingRoom = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms/nonexistent-room/reveal',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
    })
    assert.equal(missingRoom.status, 404)
    assert.equal(missingRoom.json.error, 'not_found')
    assert.equal(typeof missingRoom.json.message, 'string')
    assert.ok(missingRoom.json.message.length > 0)

    // 405 wrong method
    const badMethod = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms',
      method: 'DELETE',
      headers: { Cookie: ctx.cookie },
    })
    assert.equal(badMethod.status, 405)

    // Create room, then test missing summary/rationale, demo-feedback on non-demo room, and idempotency conflict
    const created = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: baseCreateRoom(ctx.getNow(), { idempotencyKey: 'sec-room-1', requiredRoles: ['qa'] }),
    })
    const roomId = created.json.room.id

    // 409 idempotency key reused with different payload
    const idemConflict = await requestJson({
      port: ctx.port,
      path: '/api/v1/rooms',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: baseCreateRoom(ctx.getNow(), {
        idempotencyKey: 'sec-room-1',
        title: 'Different title',
        requiredRoles: ['qa'],
      }),
    })
    assert.equal(idemConflict.status, 409)

    // 400 missing/empty summary on position
    const emptySummary = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 1,
        participantId: 'sage',
        role: 'qa',
        stance: 'accept',
        severity: 'info',
        summary: '   ',
        evidence: [],
        idempotencyKey: 'bad-summary-1',
      },
    })
    assert.equal(emptySummary.status, 400)
    assert.equal(emptySummary.json.error, 'invalid_request')
    assert.equal(typeof emptySummary.json.message, 'string')
    assert.ok(emptySummary.json.message.length > 0)

    // 422 unsafe URI scheme in evidence
    const badUri = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/positions`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        round: 1,
        participantId: 'sage',
        role: 'qa',
        stance: 'accept',
        severity: 'info',
        summary: 'Valid summary',
        evidence: [{ label: 'Bad', kind: 'spec', uri: 'javascript:alert(1)' }],
        idempotencyKey: 'bad-uri-1',
      },
    })
    assert.equal(badUri.status, 422)

    // 422 demo feedback on non-demo room
    const wrongRoomKind = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/demo-feedback`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        authorId: 'sage',
        role: 'qa',
        kind: 'scope_change',
        summary: 'Should reject on planning room',
        evidence: [],
        idempotencyKey: 'wrong-kind-fb',
      },
    })
    assert.equal(wrongRoomKind.status, 422)

    // 400 missing/empty rationale on decision
    const emptyRationale = await requestJson({
      port: ctx.port,
      path: `/api/v1/rooms/${roomId}/decision`,
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        outcome: 'defer',
        rationale: '',
        dissent: [],
        actionItems: [],
        idempotencyKey: 'empty-rat-1',
      },
    })
    assert.equal(emptyRationale.status, 400)
    assert.equal(emptyRationale.json.error, 'invalid_request')
    assert.equal(typeof emptyRationale.json.message, 'string')
    assert.ok(emptyRationale.json.message.length > 0)

    // Verify migration 004 tables exist
    const tables = ctx.registryStore.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%room%'")
      .all()
      .map((r) => r.name)
      .sort()
    assert.deepEqual(tables, [
      'design_rooms',
      'room_decisions',
      'room_demo_feedback',
      'room_idempotency_keys',
      'room_issue_intents',
      'room_positions',
    ])
  } finally {
    await ctx.close()
  }
})

test('recordDecision writes a project_decision memory record once when memoryStore is provided', () => {
  const now = Date.parse('2026-12-19T13:00:00Z')
  const clock = () => now
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  try {
    const inboxStore = createMemoryInboxStore({
      db: registryStore.db,
      transaction: registryStore.transaction,
      clock,
    })
    const roomsStore = createRoomsStore({
      db: registryStore.db,
      transaction: registryStore.transaction,
      clock,
    })
    const roomsWithMemory = createRoomsService({
      store: roomsStore,
      registryStore,
      inboxStore,
      memoryStore: inboxStore,
      clock,
      getProjectName: () => 'Watchhouse',
    })
    const roomsWithoutMemory = createRoomsService({
      store: roomsStore,
      registryStore,
      inboxStore,
      clock,
      getProjectName: () => 'Watchhouse',
    })

    const created = roomsWithMemory.createRoom({
      projectId: 'proj-alpha',
      workRef: 'spec-mem-1',
      kind: 'planning',
      title: 'Cache invalidation policy',
      question: 'Use write-through or TTL expiry?',
      presenterId: 'lead',
      presenterEvidence: [],
      requiredRoles: ['qa'],
      challengerId: 'qa-1',
      deadlineAt: new Date(now + 3_600_000).toISOString(),
      outcomeRule: 'explicit_owner',
      idempotencyKey: 'mem-room-create-1',
    })
    roomsWithMemory.submitPosition(created.room.id, {
      round: 1,
      participantId: 'qa-1',
      role: 'qa',
      stance: 'accept',
      severity: 'info',
      summary: 'TTL expiry is simple and observable',
      evidence: [],
      idempotencyKey: 'mem-pos-1',
    })
    roomsWithMemory.revealRound(created.room.id, { idempotencyKey: 'mem-rev-1' })

    const decided = roomsWithMemory.recordDecision(
      created.room.id,
      {
        outcome: 'accept',
        rationale: 'Adopt 5-minute TTL with manual purge endpoint',
        dissent: [],
        revisitTrigger: 'P95 stale reads > 1%',
        actionItems: ['Add purge route'],
        idempotencyKey: 'mem-dec-1',
      },
      'owner-1',
    )
    assert.equal(decided.noOp, false)
    assert.ok(decided.decision)

    const records = inboxStore.listMemoryRecords()
    assert.equal(records.length, 1)
    const rec = records[0]
    assert.equal(rec.layer, 'project_decision')
    assert.equal(rec.kind, 'decision')
    assert.equal(rec.projectId, 'proj-alpha')
    assert.equal(rec.trustStatus, 'reviewed')
    assert.equal(rec.reviewedBy, 'owner-1')
    assert.ok(rec.title.includes('Cache invalidation policy'))
    assert.ok(rec.summary.includes(decided.decision.decisionId))
    assert.ok(rec.summary.includes('5-minute TTL'))
    assert.ok(rec.sources.some((s) => s.label.includes(created.room.id)))

    // Deduplicated repeat acceptance must not insert a second memory record
    const replay = roomsWithMemory.recordDecision(
      created.room.id,
      {
        outcome: 'accept',
        rationale: 'Adopt 5-minute TTL with manual purge endpoint',
        dissent: [],
        actionItems: ['Add purge route'],
        idempotencyKey: 'mem-dec-2',
      },
      'owner-1',
    )
    assert.equal(replay.noOp, true)
    assert.equal(inboxStore.listMemoryRecords().length, 1)

    // Omitting memoryStore does not write any new memory record
    const room2 = roomsWithoutMemory.createRoom({
      projectId: 'proj-alpha',
      workRef: 'spec-mem-2',
      kind: 'planning',
      title: 'No memory store room',
      question: 'Should we skip memory write?',
      presenterId: 'lead',
      presenterEvidence: [],
      requiredRoles: ['qa'],
      challengerId: 'qa-1',
      deadlineAt: new Date(now + 3_600_000).toISOString(),
      outcomeRule: 'explicit_owner',
      idempotencyKey: 'mem-room-create-2',
    })
    roomsWithoutMemory.submitPosition(room2.room.id, {
      round: 1,
      participantId: 'qa-1',
      role: 'qa',
      stance: 'accept',
      severity: 'info',
      summary: 'Looks good',
      evidence: [],
      idempotencyKey: 'mem-pos-2',
    })
    roomsWithoutMemory.revealRound(room2.room.id, { idempotencyKey: 'mem-rev-2' })
    roomsWithoutMemory.recordDecision(room2.room.id, {
      outcome: 'accept',
      rationale: 'Approved without memoryStore',
      dissent: [],
      actionItems: [],
      idempotencyKey: 'mem-dec-3',
    })
    assert.equal(inboxStore.listMemoryRecords().length, 1)
  } finally {
    registryStore.close()
  }
})
