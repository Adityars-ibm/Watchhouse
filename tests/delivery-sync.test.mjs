import assert from 'node:assert/strict'
import http from 'node:http'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { defaults } from '../contracts/manager-v1.ts'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createSessionManager } from '../server/auth.ts'
import { createDamPoller } from '../server/dam/poller.ts'
import { createDisposableRepoAdapter } from '../server/delivery/adapter.ts'
import { createGitHubDeliveryAdapter } from '../server/delivery/github-adapter.ts'
import { createDeliveryService } from '../server/delivery/service.ts'
import { createOfficeServer } from '../server/index.ts'
import { createManager } from '../server/manager/service.ts'
import { createMemoryService } from '../server/memory/service.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createRunSupervisor, fullRunControlCapabilities } from '../server/runs/supervisor.ts'
import { createDeliveryStore } from '../server/store/delivery-store.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

const BOOTSTRAP_SECRET = 'test-bootstrap-secret-sync-123456'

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

test('github adapter fetchCheckStatus evaluates passed, failed, pending, and unknown fail-closed states', async () => {
  const clock = () => Date.parse('2026-12-22T15:00:00Z')
  let nextResponse = { check_runs: [] }
  const seenArgs = []

  const adapter = createGitHubDeliveryAdapter({
    repo: 'acme/watchhouse-test',
    clock,
    runner: async (args) => {
      seenArgs.push(args)
      return { exitCode: 0, stdout: JSON.stringify(nextResponse), stderr: '' }
    },
  })

  // Empty check_runs -> unknown (fail closed)
  nextResponse = { check_runs: [] }
  const emptyRes = await adapter.fetchCheckStatus('abc1234')
  assert.equal(emptyRes.state, 'unknown')
  assert.equal(emptyRes.ciPassed, false)
  assert.equal(emptyRes.checkCount, 0)
  assert.deepEqual(seenArgs[0], ['api', 'repos/acme/watchhouse-test/commits/abc1234/check-runs'])

  // Missing check_runs field -> unknown (fail closed)
  nextResponse = {}
  const missingRes = await adapter.fetchCheckStatus('abc1234')
  assert.equal(missingRes.state, 'unknown')
  assert.equal(missingRes.ciPassed, false)

  // All completed success/neutral/skipped (and excludes dam/peer-review if present) -> passed
  nextResponse = {
    check_runs: [
      { name: 'verify', status: 'completed', conclusion: 'success' },
      { name: 'GitGuardian Security Checks', status: 'completed', conclusion: 'neutral' },
      { name: 'docs-only', status: 'completed', conclusion: 'skipped' },
      { name: 'dam/peer-review', status: 'completed', conclusion: 'failure' },
    ],
  }
  const passRes = await adapter.fetchCheckStatus('abc1234')
  assert.equal(passRes.state, 'passed')
  assert.equal(passRes.ciPassed, true)
  assert.equal(passRes.checkCount, 3)

  // Only Watchhouse's own check run -> empty after exclusion -> unknown
  nextResponse = {
    check_runs: [{ name: 'dam/peer-review', status: 'completed', conclusion: 'success' }],
  }
  const onlyDamRes = await adapter.fetchCheckStatus('abc1234')
  assert.equal(onlyDamRes.state, 'unknown')
  assert.equal(onlyDamRes.ciPassed, false)
  assert.equal(onlyDamRes.checkCount, 0)

  // Any completed failure/timed_out/cancelled/action_required -> failed
  for (const conclusion of ['failure', 'timed_out', 'cancelled', 'action_required']) {
    nextResponse = {
      check_runs: [
        { name: 'verify', status: 'completed', conclusion: 'success' },
        { name: 'lint', status: 'completed', conclusion },
        { name: 'e2e', status: 'in_progress', conclusion: null },
      ],
    }
    const failRes = await adapter.fetchCheckStatus('abc1234')
    assert.equal(failRes.state, 'failed', `expected failed for conclusion=${conclusion}`)
    assert.equal(failRes.ciPassed, false)
    assert.match(failRes.summary, /lint/)
  }

  // Queued / in_progress with no failures -> pending
  nextResponse = {
    check_runs: [
      { name: 'verify', status: 'completed', conclusion: 'success' },
      { name: 'e2e', status: 'in_progress', conclusion: null },
    ],
  }
  const pendingRes = await adapter.fetchCheckStatus('abc1234')
  assert.equal(pendingRes.state, 'pending')
  assert.equal(pendingRes.ciPassed, false)
  assert.match(pendingRes.summary, /e2e/)

  // Invalid headSha rejected
  await assert.rejects(() => adapter.fetchCheckStatus('--bad;sha'), /Invalid headSha/)
})

test('syncPrCi runs outside SQLite tx, updates ciPassed & mergeQueueStatus, and handles missing adapter method', async () => {
  const clock = () => Date.parse('2026-12-22T15:30:00Z')
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  try {
    let txDepth = 0
    const trackedTx = (fn) => {
      txDepth += 1
      try {
        return registryStore.transaction(fn)
      } finally {
        txDepth -= 1
      }
    }
    const deliveryStore = createDeliveryStore({
      db: registryStore.db,
      transaction: trackedTx,
      clock,
    })

    let nextCi = {
      headSha: 'head-sync-1',
      ciPassed: true,
      state: 'passed',
      summary: 'CI passed (2/2 checks completed successfully).',
      checkCount: 2,
      recordedAt: new Date(clock()).toISOString(),
    }
    let fetchCalls = 0
    const adapter = {
      ...createDisposableRepoAdapter(clock),
      async fetchCheckStatus(headSha) {
        assert.equal(txDepth, 0, 'fetchCheckStatus must run outside SQLite transaction')
        fetchCalls += 1
        await Promise.resolve()
        return { ...nextCi, headSha }
      },
    }

    const delivery = createDeliveryService({
      store: deliveryStore,
      registryStore,
      adapter,
      clock,
    })

    delivery.createTrace({
      changeId: 'chg-sync',
      projectId: 'atlas',
      title: 'Sync CI test',
      decisionId: 'dec-sync',
      parentIssueId: '#42',
      riskTier: 'low',
      autonomyLevel: 2,
      specApproved: true,
      approvedSpecDigest: 'sha256:sync-spec',
      implementationPrsTotal: 1,
      shadowComparisonMode: false,
    })
    const reg = await delivery.registerPr({
      prId: 'pr-42',
      changeId: 'chg-sync',
      kind: 'spec',
      title: 'Spec PR',
      headSha: 'head-sync-1',
      baseSha: 'base-sync-1',
      specDigest: 'sha256:sync-spec',
      policyVersion: '1',
      ciPassed: false,
      ownerDecisionSatisfied: true,
    })
    assert.equal(reg.candidate.ciPassed, false)
    assert.equal(reg.candidate.mergeQueueStatus, 'blocked')

    for (const reviewerId of ['qa-1', 'res-1']) {
      await delivery.submitVerdict('pr-42', {
        reviewerId,
        role: reviewerId === 'qa-1' ? 'qa' : 'research',
        isIndependent: true,
        isShadow: false,
        isContributorOrAlias: false,
        authorDelegate: false,
        verdict: 'approve',
        headSha: 'head-sync-1',
        baseSha: 'base-sync-1',
        specDigest: 'sha256:sync-spec',
        policyVersion: '1',
        scopeChecked: 'Spec review',
        omissions: [],
      })
    }

    // Still blocked until CI passes
    assert.equal(deliveryStore.getPr('pr-42').mergeQueueStatus, 'blocked')

    // Sync CI -> passed -> unblocks to not_queued
    const synced = await delivery.syncPrCi('pr-42')
    assert.equal(fetchCalls, 1)
    assert.equal(synced.changed, true)
    assert.equal(synced.sync.state, 'passed')
    assert.equal(synced.candidate.ciPassed, true)
    assert.equal(synced.candidate.mergeQueueStatus, 'not_queued')

    // Repeat sync with same state -> no-op
    const syncedAgain = await delivery.syncPrCi('pr-42')
    assert.equal(syncedAgain.changed, false)
    assert.equal(syncedAgain.candidate.ciPassed, true)

    // Flip to failed -> blocks again
    nextCi = { ...nextCi, ciPassed: false, state: 'failed', summary: 'verify failed' }
    const failedSync = await delivery.syncPrCi('pr-42')
    assert.equal(failedSync.changed, true)
    assert.equal(failedSync.candidate.ciPassed, false)
    assert.equal(failedSync.candidate.mergeQueueStatus, 'blocked')

    // Adapter without fetchCheckStatus returns graceful unknown without corrupting state
    const deliveryNoSync = createDeliveryService({
      store: deliveryStore,
      registryStore,
      adapter: createDisposableRepoAdapter(clock),
      clock,
    })
    const graceful = await deliveryNoSync.syncPrCi('pr-42')
    assert.equal(graceful.changed, false)
    assert.equal(graceful.sync.state, 'unknown')
    assert.equal(graceful.candidate.ciPassed, false)
  } finally {
    registryStore.close()
  }
})

test('POST /api/v1/delivery/prs/:prId/sync-ci enforces owner auth and syncs CI state', async () => {
  const clock = () => Date.parse('2026-12-22T15:40:00Z')
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  const registry = createRegistryService({ store: registryStore, clock })
  const fx = registryFixture(clock())
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-sync-http',
    projects: fx.projects,
    profiles: fx.profiles,
    bindings: fx.bindings,
  })
  const deliveryStore = createDeliveryStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock,
  })
  const adapter = {
    ...createDisposableRepoAdapter(clock),
    async fetchCheckStatus(headSha) {
      return {
        headSha,
        ciPassed: true,
        state: 'passed',
        summary: 'CI passed (1/1)',
        checkCount: 1,
        recordedAt: new Date(clock()).toISOString(),
      }
    },
  }
  const delivery = createDeliveryService({ store: deliveryStore, registryStore, adapter, clock })
  const sessionManager = createSessionManager({
    bootstrapSecret: BOOTSTRAP_SECRET,
    ownerId: 'local-owner',
  })
  const server = createOfficeServer({
    poller: createMockPoller(),
    sessionManager,
    registry,
    delivery,
    host: '127.0.0.1',
    port: 0,
  })
  const { port } = await server.listen()
  try {
    const authRes = await requestJson({
      port,
      path: '/api/v1/auth/session',
      method: 'POST',
      headers: { Authorization: `Bearer ${BOOTSTRAP_SECRET}` },
    })
    const cookie = authRes.headers['set-cookie'][0].split(';')[0]

    delivery.createTrace({
      changeId: 'chg-http-sync',
      projectId: 'atlas',
      title: 'HTTP CI sync',
      decisionId: 'dec-http-sync',
      parentIssueId: '#99',
      riskTier: 'low',
      autonomyLevel: 2,
      specApproved: true,
      approvedSpecDigest: 'sha256:http',
      implementationPrsTotal: 1,
      shadowComparisonMode: false,
    })
    await delivery.registerPr({
      prId: 'pr-99',
      changeId: 'chg-http-sync',
      kind: 'spec',
      title: 'HTTP PR',
      headSha: 'abc9999',
      baseSha: 'base999',
      specDigest: 'sha256:http',
      policyVersion: '1',
      ciPassed: false,
      ownerDecisionSatisfied: true,
    })

    const unauth = await requestJson({
      port,
      path: '/api/v1/delivery/prs/pr-99/sync-ci',
      method: 'POST',
    })
    assert.equal(unauth.status, 401)

    const ok = await requestJson({
      port,
      path: '/api/v1/delivery/prs/pr-99/sync-ci',
      method: 'POST',
      headers: { Cookie: cookie },
    })
    assert.equal(ok.status, 200)
    assert.equal(ok.json.changed, true)
    assert.equal(ok.json.sync.state, 'passed')
    assert.equal(ok.json.candidate.ciPassed, true)
  } finally {
    await server.close()
    registryStore.close()
  }
})

test('BUG-023: shadow-only verdicts keep dam/peer-review pending while non-shadow ineligible approval still fails', async () => {
  const clock = () => Date.parse('2026-12-22T15:45:00Z')
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  try {
    const adapter = createDisposableRepoAdapter(clock)
    const deliveryStore = createDeliveryStore({
      db: registryStore.db,
      transaction: registryStore.transaction,
      clock,
    })
    const delivery = createDeliveryService({ store: deliveryStore, registryStore, adapter, clock })

    delivery.createTrace({
      changeId: 'chg-shadow-bug',
      projectId: 'atlas',
      title: 'Shadow pending test',
      decisionId: 'dec-shadow-bug',
      parentIssueId: '#23',
      riskTier: 'low',
      autonomyLevel: 2,
      specApproved: false,
      approvedSpecDigest: null,
      implementationPrsTotal: 1,
      shadowComparisonMode: false,
    })
    await delivery.registerPr({
      prId: 'pr-23',
      changeId: 'chg-shadow-bug',
      kind: 'spec',
      title: 'Spec PR #23',
      headSha: 'sha23a',
      baseSha: 'base23',
      specDigest: 'sha256:s23',
      policyVersion: '2',
      ciPassed: true,
      ownerDecisionSatisfied: true,
    })

    const shadowApprove = await delivery.submitVerdict('pr-23', {
      reviewerId: 'bob-reviewer',
      role: 'qa',
      isIndependent: true,
      isShadow: true,
      isContributorOrAlias: false,
      authorDelegate: false,
      verdict: 'approve',
      headSha: 'sha23a',
      baseSha: 'base23',
      specDigest: 'sha256:s23',
      policyVersion: '2',
      scopeChecked: 'Shadow pass',
      omissions: [],
    })
    assert.equal(shadowApprove.verdict.eligible, false)
    assert.equal(shadowApprove.candidate.eligibleApprovalCount, 0)
    assert.equal(shadowApprove.candidate.peerReviewCheck, 'pending')

    const shadowVeto = await delivery.submitVerdict('pr-23', {
      reviewerId: 'bob-shadow-sec',
      role: 'security',
      isIndependent: true,
      isShadow: true,
      isContributorOrAlias: false,
      authorDelegate: false,
      verdict: 'veto',
      headSha: 'sha23a',
      baseSha: 'base23',
      specDigest: 'sha256:s23',
      policyVersion: '2',
      scopeChecked: 'Shadow veto ignored for check status',
      omissions: [],
    })
    assert.equal(shadowVeto.candidate.peerReviewCheck, 'pending')

    const published = adapter.getPublishedChecks()
    assert.ok(published.every((c) => c.status === 'pending'))

    // Non-shadow ineligible approval still fails dam/peer-review
    const nonShadowIneligible = await delivery.submitVerdict('pr-23', {
      reviewerId: 'author-alias',
      role: 'backend',
      isIndependent: false,
      isShadow: false,
      isContributorOrAlias: true,
      authorDelegate: false,
      verdict: 'approve',
      headSha: 'sha23a',
      baseSha: 'base23',
      specDigest: 'sha256:s23',
      policyVersion: '2',
      scopeChecked: 'Self approval',
      omissions: [],
    })
    assert.equal(nonShadowIneligible.candidate.peerReviewCheck, 'failed')
  } finally {
    registryStore.close()
  }
})

test('manager.publish sets ownerDecisionSatisfied=true and ManagerView.goal.links exposes GitHub URLs', async (t) => {
  const store = openRegistryStore({ dbPath: ':memory:' })
  t.after(() => store.close())
  const fx = registryFixture()
  const projectId = fx.projects[0].id
  const project = {
    ...fx.projects[0],
    autonomyLevel: 2,
    riskTier: 'low',
    limits: {
      ...fx.projects[0].limits,
      maxSpendUsd: 5,
      maxTokens: 30000,
      maxConcurrentRuns: 3,
      allowedActions: ['plan', 'implement', 'review', 'publish', 'queue'],
    },
  }
  const team = [fx.bindings[0], fx.bindings[2]].map((b, i) => ({
    ...b,
    projectId,
    bindingId: 'binding-' + i,
    role: i ? 'research' : 'manager',
    flavour: { ...b.flavour, maxSpendUsd: undefined, maxTokens: undefined, restrictActionsTo: undefined },
  }))
  for (const role of ['architect', 'backend']) {
    const b = structuredClone(team[0])
    b.bindingId = b.damAgentId = 'binding-' + role
    b.isolation.boundaryId = 'boundary-' + role
    b.profileId = role
    b.role = role
    team.push(b)
    fx.profiles.push({ ...fx.profiles[0], id: role, name: role, defaultRole: role })
  }
  const registry = createRegistryService({
    store,
    getDiscoveredAgents: () =>
      team.map((b) => ({
        damAgentId: b.damAgentId,
        disabled: false,
        overBudget: false,
        displayLabel: b.role,
        alreadyBoundToProjectId: null,
      })),
  })
  registry.apply({
    projects: [project],
    profiles: fx.profiles,
    bindings: team,
    expectedRevision: store.getRevision(),
    idempotencyKey: 'init-links',
  })

  const repoName = 'acme/demo-links'
  store.db
    .prepare('INSERT INTO project_intake(project_id,owner_id,goal,room_id,review_json) VALUES(?,?,?,?,?)')
    .run(
      projectId,
      'local-owner',
      'Build links feature',
      'plan-room-1',
      JSON.stringify({ report: { repository: { id: 123, name: repoName } } }),
    )

  const ds = createDeliveryStore(store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: store,
    adapter: createDisposableRepoAdapter(),
  })
  const memory = createMemoryService({ registryStore: store, store: createMemoryInboxStore(store) })
  const submitted = []
  let manager
  const supervisor = createRunSupervisor({
    registryStore: store,
    runStore: createRunControlStore(store),
    capabilities: fullRunControlCapabilities(),
    allowManagerClaim: (...args) => manager.claim(...args),
    onTeamResult: (r, c, text) => manager.result(projectId, c.managerId, r.runId, text),
    provider: {
      async submit(input) {
        submitted.push(input)
        return {
          accepted: true,
          damSessionId: 's' + submitted.length,
          usage: { tokensUsed: 1, costMicros: 1, zeroCostModel: false },
          summary: 'ok',
        }
      },
      async reconcile({ damSessionId }) {
        const idx = Number(damSessionId.slice(1)) - 1
        const stage = submitted[idx].planning.stage
        const finalText =
          stage === 'manage'
            ? JSON.stringify({
                rationale: 'Ship links',
                steps: [
                  {
                    id: 'spec',
                    action: 'spec',
                    binding: 'binding-architect',
                    instruction: 'Draft spec',
                    check: 'Valid spec',
                    depends: [],
                  },
                  {
                    id: 'implement',
                    action: 'implement',
                    binding: 'binding-backend',
                    instruction: 'Implement links',
                    check: 'Valid code',
                    depends: ['spec'],
                  },
                ],
              })
            : 'Spec content for links feature'
        return { found: true, state: 'completed', damSessionId, finalText }
      },
    },
  })

  const rooms = [
    {
      id: 'plan-room-1',
      projectId,
      kind: 'planning',
      question: 'Build links feature',
      decision: { decisionId: 'dec-links-1', outcome: 'accept', rationale: 'Approved plan' },
      issueIntents: [
        { decisionId: 'dec-links-1', projectId, title: 'Links feature', summary: 'Add GitHub links' },
      ],
    },
  ]

  let nextNumber = 10
  manager = createManager({
    store,
    registry,
    memory,
    delivery,
    deliveryStore: ds,
    ownerId: 'local-owner',
    clock: () => Date.UTC(2026, 11, 22, 15, 0),
    planning: {
      enabled: true,
      enforced: true,
      supervisor,
      participant: (b) => b,
      rooms: { getSnapshot: () => ({ rooms }) },
    },
    research: { getSnapshot: () => ({ pitches: [] }) },
    github: {
      async issue() {
        return ++nextNumber
      },
      async publish() {
        const number = ++nextNumber
        return { number, head: `head-${number}`, base: 'base-main' }
      },
      async merged() {
        return 'merge-sha-1'
      },
      async archive() {
        return 'archive-sha-1'
      },
    },
  })

  const cmd = (action, extra = {}) => {
    const status = manager.command('local-owner', { projectId, action: 'status' })
    return manager.command('local-owner', {
      projectId,
      action,
      goal: status.goal?.id,
      registry: status.registry,
      revision: status.revision,
      key: randomUUID(),
      ...extra,
    })
  }
  const publish = (stage) => {
    const status = manager.command('local-owner', { projectId, action: 'status' })
    return manager.publish(
      'local-owner',
      {
        stage,
        projectId,
        goal: status.goal.id,
        registry: status.registry,
        revision: status.revision,
      },
      () => true,
    )
  }

  async function runNext() {
    const result = await supervisor.claimAndExecuteNext('test')
    assert.equal(result.claimed, true)
    await supervisor.executeRunCommand(result.run.runId, {
      command: 'reconcile',
      reason: 'verified',
      idempotencyKey: randomUUID(),
    })
  }

  cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  cmd('start', { title: 'Build links feature' })
  manager.tick()
  await runNext()
  manager.tick()
  await runNext()
  manager.tick()

  // Before publishing issue, repo is populated
  const beforeIssue = manager.command('local-owner', { projectId, action: 'status' })
  assert.deepEqual(beforeIssue.goal.links, { repo: repoName })

  // Publish issue (#11)
  const afterIssue = await publish('issue')
  assert.deepEqual(afterIssue.goal.links, {
    repo: repoName,
    issueNumber: 11,
    issueUrl: `https://github.com/${repoName}/issues/11`,
  })

  // Publish spec PR (#12) -> ownerDecisionSatisfied MUST be true
  const afterSpec = await publish('spec')
  const specCandidate = ds.getPr('pr-12')
  assert.ok(specCandidate)
  assert.equal(specCandidate.ownerDecisionSatisfied, true)
  assert.deepEqual(afterSpec.goal.links, {
    repo: repoName,
    issueNumber: 11,
    issueUrl: `https://github.com/${repoName}/issues/11`,
    specPrNumber: 12,
    specPrUrl: `https://github.com/${repoName}/pull/12`,
  })
})
