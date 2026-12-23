import test from 'node:test'
import assert from 'node:assert/strict'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createDisposableRepoAdapter } from '../server/delivery/adapter.ts'
import {
  createGitHubDeliveryAdapter,
  sanitizeBody,
} from '../server/delivery/github-adapter.ts'
import {
  createDeliveryService,
  formatVerdictComment,
} from '../server/delivery/service.ts'
import { createRoomDeliveryMirrorHook } from '../server/index.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createRoomsService } from '../server/rooms/service.ts'
import { createDeliveryStore } from '../server/store/delivery-store.ts'
import { createRoomsStore } from '../server/store/rooms-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

function setupTestStores(t) {
  const registryStore = openRegistryStore({ dbPath: ':memory:' })
  t.after(() => registryStore.close())
  const baseDeliveryStore = createDeliveryStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const baseRoomsStore = createRoomsStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  let txDepth = 0
  const wrapStore = (store) => ({
    ...store,
    transaction(fn) {
      txDepth += 1
      try {
        return store.transaction(fn)
      } finally {
        txDepth -= 1
      }
    },
  })
  return {
    registryStore,
    deliveryStore: wrapStore(baseDeliveryStore),
    roomsStore: wrapStore(baseRoomsStore),
    getTxDepth: () => txDepth,
  }
}

function fixedClock(iso = '2026-12-22T07:00:00.000Z') {
  let ms = Date.parse(iso)
  return () => {
    ms += 1000
    return ms
  }
}

function seedProject(registryStore) {
  const now = Date.parse('2026-12-22T06:00:00.000Z')
  const registry = createRegistryService({ store: registryStore, clock: () => now })
  const fx = registryFixture(now)
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-gh-comments-reg',
    projects: fx.projects,
    profiles: fx.profiles,
    bindings: fx.bindings,
  })
  return fx.projects[0].id
}

test('publishPrComment uses issues/{n}/comments, avoids review events, sanitizes body, and tolerates varying gh output', async () => {
  const calls = []
  let nextResponse = {
    exitCode: 0,
    stdout: JSON.stringify({
      id: 987654,
      html_url: 'https://github.com/Adityars-ibm/watchhouse/pull/42#issuecomment-987654',
    }),
    stderr: '',
  }
  const runner = async (args) => {
    calls.push(args)
    return nextResponse
  }

  const adapter = createGitHubDeliveryAdapter({
    repo: 'Adityars-ibm/watchhouse',
    runner,
    clock: fixedClock(),
  })

  // Accepts numeric, #n, and pr-n formats and sanitizes control chars + secrets.
  const res1 = await adapter.publishPrComment({
    prId: 'pr-42',
    changeId: 'chg-1',
    body: 'Line 1\r\nLine 2\u0000 token ghp_1234567890abcdef and sk-secretkey99999\n',
    kind: 'verdict',
  })
  assert.equal(res1.commentId, '987654')
  assert.equal(res1.url, 'https://github.com/Adityars-ibm/watchhouse/pull/42#issuecomment-987654')
  assert.ok(res1.recordedAt.startsWith('2026-12-22T'))

  const args1 = calls[0]
  assert.deepEqual(args1.slice(0, 4), [
    'api',
    '--method',
    'POST',
    'repos/Adityars-ibm/watchhouse/issues/42/comments',
  ])
  assert.equal(args1[4], '-f')
  assert.ok(args1[5].startsWith('body='))
  const postedBody = args1[5].slice('body='.length)
  assert.equal(postedBody.includes('\r'), false)
  assert.equal(postedBody.includes('\u0000'), false)
  assert.equal(postedBody.includes('ghp_1234567890abcdef'), false)
  assert.equal(postedBody.includes('sk-secretkey99999'), false)
  assert.ok(postedBody.includes('[redacted]'))

  // Never uses pulls/{n}/reviews, APPROVE, or REQUEST_CHANGES (shared-token safety).
  assert.ok(!args1.some((a) => a.includes('/reviews')))
  assert.ok(!args1.some((a) => a.includes('APPROVE') || a.includes('REQUEST_CHANGES')))

  // Handles "#12" and missing optional fields safely.
  nextResponse = { exitCode: 0, stdout: JSON.stringify({}), stderr: '' }
  const res2 = await adapter.publishPrComment({
    prId: '#12',
    changeId: 'chg-2',
    body: 'Simple comment',
  })
  assert.equal(calls[1][3], 'repos/Adityars-ibm/watchhouse/issues/12/comments')
  assert.equal(res2.commentId, null)
  assert.equal(res2.url, null)

  // Handles plain numeric ID and non-JSON stdout safely.
  nextResponse = { exitCode: 0, stdout: 'ok', stderr: '' }
  const res3 = await adapter.publishPrComment({
    prId: '7',
    changeId: 'chg-3',
    body: 'Another comment',
  })
  assert.equal(calls[2][3], 'repos/Adityars-ibm/watchhouse/issues/7/comments')
  assert.equal(res3.commentId, null)
  assert.equal(res3.url, null)

  // Rejects non-numeric PR IDs and empty bodies.
  await assert.rejects(() =>
    adapter.publishPrComment({ prId: 'non-numeric-pr', changeId: 'chg-1', body: 'hi' }),
  )
  await assert.rejects(() =>
    adapter.publishPrComment({ prId: '42', changeId: 'chg-1', body: '   \u0000  ' }),
  )

  // Truncates oversized bodies cleanly.
  const longBody = sanitizeBody('x'.repeat(20_000))
  assert.equal(longBody.length, 16_000)
  assert.ok(longBody.endsWith('...'))
})

test('createDisposableRepoAdapter records published comments defensively', async () => {
  const adapter = createDisposableRepoAdapter(fixedClock())
  const comment = {
    prId: 'pr-1',
    changeId: 'chg-1',
    body: 'Hello PR',
    kind: 'verdict',
    tag: 'verdict:approve:active',
  }
  const result = await adapter.publishPrComment(comment)
  assert.equal(result.commentId, 'disp-cmt-1')
  assert.equal(result.url, null)

  const list = adapter.getPublishedComments()
  assert.equal(list.length, 1)
  assert.deepEqual(list[0], comment)
  list[0].body = 'mutated'
  assert.equal(adapter.getPublishedComments()[0].body, 'Hello PR')
})

test('submitVerdict mirrors formatted verdict comments outside transactions and handles failures non-fatally', async (t) => {
  const { registryStore, deliveryStore, getTxDepth } = setupTestStores(t)
  const projectId = seedProject(registryStore)
  const baseAdapter = createDisposableRepoAdapter(fixedClock())
  const commentCalls = []
  let shouldFailComment = false

  const adapter = {
    ...baseAdapter,
    publishCheck(input) {
      assert.equal(getTxDepth(), 0, 'publishCheck must run outside SQLite transaction')
      return baseAdapter.publishCheck(input)
    },
    async publishPrComment(input) {
      assert.equal(getTxDepth(), 0, 'publishPrComment must run outside SQLite transaction')
      commentCalls.push(input)
      if (shouldFailComment) {
        throw new Error('GitHub 502 Bad Gateway ghp_secretShouldBeRedacted')
      }
      return baseAdapter.publishPrComment(input)
    },
  }

  const delivery = createDeliveryService({
    store: deliveryStore,
    registryStore,
    adapter,
    clock: fixedClock(),
  })

  delivery.createTrace({
    changeId: 'chg-comments',
    projectId,
    title: 'Mirror PR review comments',
    decisionId: 'dec-1',
    parentIssueId: '#10',
    riskTier: 'medium',
    autonomyLevel: 3,
    specApproved: false,
    approvedSpecDigest: null,
    implementationPrsTotal: 1,
    shadowComparisonMode: false,
  })

  await delivery.registerPr({
    prId: 'pr-101',
    changeId: 'chg-comments',
    kind: 'spec',
    title: 'OpenSpec for comment mirroring',
    headSha: 'aaa1111',
    baseSha: 'bbb2222',
    specDigest: 'sha256:spec1',
    policyVersion: 'v1',
    ciPassed: true,
    ownerDecisionSatisfied: true,
  })

  // Shadow verdict comment
  await delivery.submitVerdict('pr-101', {
    reviewerId: 'agent-qa-shadow',
    role: 'qa',
    isIndependent: true,
    isShadow: true,
    isContributorOrAlias: false,
    authorDelegate: false,
    verdict: 'approve',
    headSha: 'aaa1111',
    baseSha: 'bbb2222',
    specDigest: 'sha256:spec1',
    policyVersion: 'v1',
    scopeChecked: 'Checked OpenSpec error paths and edge cases',
    omissions: ['Load test skipped'],
    idempotencyKey: 'vrd-shadow-1',
  })

  assert.equal(commentCalls.length, 1)
  const shadowComment = commentCalls[0].body
  assert.ok(shadowComment.includes('agent-qa-shadow'))
  assert.ok(shadowComment.includes('(qa)'))
  assert.ok(shadowComment.includes('`approve`'))
  assert.ok(shadowComment.includes('shadow (non-gating)'))
  assert.ok(shadowComment.includes('Shadow reviewer votes carry no merge-gate authority.'))
  assert.ok(shadowComment.includes('`aaa1111`'))
  assert.ok(shadowComment.includes('Checked OpenSpec error paths and edge cases'))
  assert.ok(shadowComment.includes('Load test skipped'))

  // Replaying idempotent verdict must NOT post a duplicate comment.
  const replay = await delivery.submitVerdict('pr-101', {
    reviewerId: 'agent-qa-shadow',
    role: 'qa',
    isIndependent: true,
    isShadow: true,
    isContributorOrAlias: false,
    authorDelegate: false,
    verdict: 'approve',
    headSha: 'aaa1111',
    baseSha: 'bbb2222',
    specDigest: 'sha256:spec1',
    policyVersion: 'v1',
    scopeChecked: 'Checked OpenSpec error paths and edge cases',
    omissions: ['Load test skipped'],
    idempotencyKey: 'vrd-shadow-1',
  })
  assert.equal(replay.noOp, true)
  assert.equal(commentCalls.length, 1)

  // Active veto (block) comment + non-fatal failure when publishPrComment throws.
  shouldFailComment = true
  const warnings = []
  const origWarn = console.warn
  console.warn = (line) => warnings.push(String(line))
  let vetoResult
  try {
    vetoResult = await delivery.submitVerdict('pr-101', {
      reviewerId: 'agent-sec-active',
      role: 'security',
      isIndependent: true,
      isShadow: false,
      isContributorOrAlias: false,
      authorDelegate: false,
      verdict: 'veto',
      headSha: 'aaa1111',
      baseSha: 'bbb2222',
      specDigest: 'sha256:spec1',
      policyVersion: 'v1',
      scopeChecked: 'Auth token handling and SQL boundaries',
      omissions: [],
      idempotencyKey: 'vrd-veto-1',
    })
  } finally {
    console.warn = origWarn
  }

  assert.equal(vetoResult.verdict.verdict, 'veto')
  assert.equal(vetoResult.candidate.hasSecurityVeto, true)
  assert.equal(commentCalls.length, 2)
  const vetoComment = commentCalls[1].body
  assert.ok(vetoComment.includes('agent-sec-active'))
  assert.ok(vetoComment.includes('(security)'))
  assert.ok(vetoComment.includes('`veto` (block)'))
  assert.ok(vetoComment.includes('active'))
  assert.ok(vetoComment.includes('**Eligible:** yes'))
  assert.ok(vetoComment.includes('Unresolved veto by agent-sec-active (security).'))

  assert.equal(warnings.length, 1)
  assert.ok(warnings[0].includes('delivery_verdict_comment_mirror_failed'))
  assert.equal(warnings[0].includes('ghp_secretShouldBeRedacted'), false)

  // formatVerdictComment supports optional bindingId, scenarioResults, and findings with sanitization.
  const formatted = formatVerdictComment({
    verdict: vetoResult.verdict,
    candidate: vetoResult.candidate,
    bindingId: 'bind-sec-1',
    scenarioResults: ['Scenario A: PASS', 'Scenario B: FAIL (token Bearer secretvalue)'],
    findings: ['Missing rate limit on login'],
  })
  assert.ok(formatted.includes('agent-sec-active (`bind-sec-1`)'))
  assert.ok(formatted.includes('**Scenario results**'))
  assert.ok(formatted.includes('Scenario A: PASS'))
  assert.equal(formatted.includes('secretvalue'), false)
  assert.ok(formatted.includes('Missing rate limit on login'))
})

test('submitVerdict works cleanly when adapter does not implement publishPrComment', async (t) => {
  const { registryStore, deliveryStore } = setupTestStores(t)
  const projectId = seedProject(registryStore)
  const baseAdapter = createDisposableRepoAdapter(fixedClock())
  const minimalAdapter = {
    publishCheck: baseAdapter.publishCheck,
    queueMerge: baseAdapter.queueMerge,
    archiveCommit: baseAdapter.archiveCommit,
    rollbackCommit: baseAdapter.rollbackCommit,
  }
  const delivery = createDeliveryService({
    store: deliveryStore,
    registryStore,
    adapter: minimalAdapter,
    clock: fixedClock(),
  })
  delivery.createTrace({
    changeId: 'chg-minimal',
    projectId,
    title: 'Minimal adapter',
    decisionId: 'dec-min',
    parentIssueId: '#11',
    riskTier: 'low',
    autonomyLevel: 3,
    specApproved: true,
    approvedSpecDigest: 'sha256:s1',
    implementationPrsTotal: 1,
    shadowComparisonMode: false,
  })
  await delivery.registerPr({
    prId: 'pr-11',
    changeId: 'chg-minimal',
    kind: 'implementation',
    title: 'Impl PR',
    headSha: 'abc1234',
    baseSha: 'def5678',
    specDigest: 'sha256:s1',
    policyVersion: 'v1',
    ciPassed: true,
    ownerDecisionSatisfied: true,
  })
  const res = await delivery.submitVerdict('pr-11', {
    reviewerId: 'reviewer-1',
    role: 'backend',
    isIndependent: true,
    isShadow: false,
    isContributorOrAlias: false,
    authorDelegate: false,
    verdict: 'approve',
    headSha: 'abc1234',
    baseSha: 'def5678',
    specDigest: 'sha256:s1',
    policyVersion: 'v1',
    scopeChecked: 'Full diff',
    omissions: [],
  })
  assert.equal(res.verdict.eligible, true)
})

test('room reveal, decision, and demo-feedback mirror to linked delivery PRs and no-op when unlinked', async (t) => {
  const { registryStore, deliveryStore, roomsStore, getTxDepth } = setupTestStores(t)
  const projectId = seedProject(registryStore)
  const baseAdapter = createDisposableRepoAdapter(fixedClock())
  const commentCalls = []
  let failComments = false

  const adapter = {
    ...baseAdapter,
    async publishPrComment(input) {
      assert.equal(getTxDepth(), 0, 'room comment mirror must run outside SQLite transactions')
      commentCalls.push(input)
      if (failComments) throw new Error('network down')
      return baseAdapter.publishPrComment(input)
    },
  }

  const delivery = createDeliveryService({
    store: deliveryStore,
    registryStore,
    adapter,
    clock: fixedClock(),
  })

  const rooms = createRoomsService({
    store: roomsStore,
    registryStore,
    clock: fixedClock(),
    onRoomEvent: createRoomDeliveryMirrorHook(() => delivery),
  })

  // Seed delivery trace + Spec PR (specApproved: false -> targets Spec PR).
  delivery.createTrace({
    changeId: 'chg-room-1',
    projectId,
    title: 'Room linked change',
    decisionId: 'dec-room-1',
    parentIssueId: '#20',
    riskTier: 'medium',
    autonomyLevel: 3,
    specApproved: false,
    approvedSpecDigest: null,
    implementationPrsTotal: 1,
    shadowComparisonMode: false,
  })
  await delivery.registerPr({
    prId: 'pr-20',
    changeId: 'chg-room-1',
    kind: 'spec',
    title: 'Spec PR #20',
    headSha: 'aaa0001',
    baseSha: 'bbb0001',
    specDigest: 'sha256:roomspec',
    policyVersion: 'v1',
    ciPassed: true,
    ownerDecisionSatisfied: true,
  })

  // 1) Planning room: blind round-1 submission must NOT mirror before reveal.
  const planRoom = rooms.createRoom(
    {
      projectId,
      workRef: 'chg-room-1',
      kind: 'planning',
      title: 'Planning: Room mirroring',
      question: 'Should we mirror room notes to PR #20?',
      presenterId: 'agent-pm',
      presenterEvidence: [],
      requiredRoles: ['architect'],
      challengerId: 'agent-arch',
      deadlineAt: '2026-12-23T00:00:00.000Z',
      outcomeRule: 'Consensus',
      idempotencyKey: 'rm-plan-1',
    },
    'owner-1',
  ).room

  rooms.submitPosition(
    planRoom.id,
    {
      round: 1,
      participantId: 'agent-arch',
      role: 'architect',
      stance: 'accept',
      severity: 'info',
      summary: 'Secret unrevealed round-1 stance',
      evidence: [],
      idempotencyKey: 'pos-plan-1',
    },
    'owner-1',
  )
  assert.equal(commentCalls.length, 0)

  // Reveal emits mirrored comment to pr-20.
  rooms.revealRound(planRoom.id, { idempotencyKey: 'rev-plan-1' }, 'owner-1')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(commentCalls.length, 1)
  assert.equal(commentCalls[0].prId, 'pr-20')
  assert.equal(commentCalls[0].kind, 'room_reveal')
  assert.ok(commentCalls[0].body.startsWith('**[OpenSpec / Planning Room · owner-1]**'))
  assert.ok(commentCalls[0].body.includes('agent-arch'))
  assert.ok(commentCalls[0].body.includes('Secret unrevealed round-1 stance'))

  // Replay reveal does not duplicate comment.
  rooms.revealRound(planRoom.id, { idempotencyKey: 'rev-plan-1' }, 'owner-1')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(commentCalls.length, 1)

  // Decision emits mirrored comment to pr-20.
  rooms.recordDecision(
    planRoom.id,
    {
      outcome: 'accept',
      rationale: 'Aligned on non-fatal issue comment mirroring.',
      dissent: [],
      actionItems: [{ owner: 'agent-be', summary: 'Wire hook', dueCondition: 'Before E2E' }],
      idempotencyKey: 'dec-plan-1',
    },
    'owner-1',
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(commentCalls.length, 2)
  assert.equal(commentCalls[1].kind, 'room_decision')
  assert.ok(commentCalls[1].body.startsWith('**[OpenSpec / Planning Room · owner-1]**'))
  assert.ok(commentCalls[1].body.includes('Aligned on non-fatal issue comment mirroring.'))
  assert.ok(commentCalls[1].body.includes('Room decisions do not count as PR approval votes.'))

  // 2) Architecture room referencing direct prId ("pr-20").
  const archRoom = rooms.createRoom(
    {
      projectId,
      workRef: 'pr-20',
      kind: 'architecture',
      title: 'Architecture check',
      question: 'Confirm adapter boundaries?',
      presenterId: 'agent-arch',
      presenterEvidence: [],
      requiredRoles: ['backend'],
      challengerId: 'agent-be',
      deadlineAt: '2026-12-23T00:00:00.000Z',
      outcomeRule: 'Consensus',
      idempotencyKey: 'rm-arch-1',
    },
    'owner-1',
  ).room
  rooms.submitPosition(
    archRoom.id,
    {
      round: 1,
      participantId: 'agent-be',
      role: 'backend',
      stance: 'accept',
      severity: 'info',
      summary: 'Clean boundary confirmed',
      evidence: [],
      idempotencyKey: 'pos-arch-1',
    },
    'owner-1',
  )
  rooms.revealRound(archRoom.id, { idempotencyKey: 'rev-arch-1' }, 'owner-1')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(commentCalls.length, 3)
  assert.equal(commentCalls[2].prId, 'pr-20')
  assert.ok(commentCalls[2].body.startsWith('**[Architecture Room · owner-1]**'))

  // 3) Demo room feedback (scope_change) mirrors to pr-20 via parentIssueId "#20".
  const demoRoom = rooms.createRoom(
    {
      projectId,
      workRef: '#20',
      kind: 'demo',
      title: 'Demo walkthrough',
      question: 'Does PR commenting meet acceptance criteria?',
      presenterId: 'agent-ui',
      presenterEvidence: [],
      requiredRoles: ['qa'],
      challengerId: 'agent-qa',
      deadlineAt: '2026-12-23T00:00:00.000Z',
      outcomeRule: 'Consensus',
      idempotencyKey: 'rm-demo-1',
    },
    'owner-1',
  ).room
  rooms.submitDemoFeedback(
    demoRoom.id,
    {
      authorId: 'agent-qa',
      role: 'qa',
      kind: 'scope_change',
      summary: 'Add truncation check for 16KB bodies.',
      evidence: [],
      idempotencyKey: 'fb-demo-1',
    },
    'owner-1',
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(commentCalls.length, 4)
  assert.equal(commentCalls[3].prId, 'pr-20')
  assert.equal(commentCalls[3].kind, 'demo_feedback')
  assert.ok(commentCalls[3].body.startsWith('**[Demo Room · agent-qa]**'))
  assert.ok(commentCalls[3].body.includes('reopens the OpenSpec gate'))

  // 4) Unlinked room is a silent no-op and never fails.
  const unlinkedRoom = rooms.createRoom(
    {
      projectId,
      workRef: 'unlinked-pitch-999',
      kind: 'demo',
      title: 'Unlinked demo',
      question: 'No PR here?',
      presenterId: 'agent-ui',
      presenterEvidence: [],
      requiredRoles: ['qa'],
      challengerId: 'agent-qa',
      deadlineAt: '2026-12-23T00:00:00.000Z',
      outcomeRule: 'Consensus',
      idempotencyKey: 'rm-unlinked-1',
    },
    'owner-1',
  ).room
  rooms.submitDemoFeedback(
    unlinkedRoom.id,
    {
      authorId: 'agent-qa',
      role: 'qa',
      kind: 'task',
      summary: 'Should be ignored gracefully.',
      evidence: [],
      idempotencyKey: 'fb-unlinked-1',
    },
    'owner-1',
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(commentCalls.length, 4)

  // 5) Failing publishPrComment never breaks room actions.
  failComments = true
  const warnings = []
  const origWarn = console.warn
  console.warn = (line) => warnings.push(String(line))
  try {
    const fbRes = rooms.submitDemoFeedback(
      demoRoom.id,
      {
        authorId: 'agent-pm',
        role: 'manager',
        kind: 'follow_up',
        summary: 'Follow up even if GitHub fails.',
        evidence: [],
        idempotencyKey: 'fb-demo-2',
      },
      'owner-1',
    )
    assert.equal(fbRes.noOp, false)
    await new Promise((resolve) => setImmediate(resolve))
  } finally {
    console.warn = origWarn
  }
  assert.equal(commentCalls.length, 5)
  assert.ok(warnings.some((w) => w.includes('delivery_room_comment_mirror_failed')))
})
