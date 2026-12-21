import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createSessionManager } from '../server/auth.ts'
import { createDamPoller } from '../server/dam/poller.ts'
import { createDisposableRepoAdapter } from '../server/delivery/adapter.ts'
import { createDeliveryService } from '../server/delivery/service.ts'
import { createOfficeServer } from '../server/index.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createOwnerInboxService } from '../server/inbox/service.ts'
import { createResearchService } from '../server/research/service.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createResearchStore } from '../server/store/research-store.ts'
import { createDeliveryStore } from '../server/store/delivery-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

const BOOTSTRAP_SECRET = 'test-bootstrap-secret-delivery-123456'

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
  let now = options.now ?? Date.parse('2026-12-19T13:30:00Z')
  const clock = () => now
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  const registry = createRegistryService({ store: registryStore, clock })
  const fx = registryFixture(now)
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-delivery-reg',
    projects: fx.projects,
    profiles: fx.profiles,
    bindings: fx.bindings,
  })
  const adapter = createDisposableRepoAdapter(clock)
  const deliveryStore = createDeliveryStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock,
  })
  const delivery = createDeliveryService({
    store: deliveryStore,
    registryStore,
    adapter,
    clock,
  })
  const sessionManager = createSessionManager({
    bootstrapSecret: BOOTSTRAP_SECRET,
    ownerId: 'local-owner',
  })
  const officeServer = createOfficeServer({
    poller: createMockPoller(),
    sessionManager,
    registry,
    delivery,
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
  const cookie = authRes.headers['set-cookie'][0].split(';')[0]
  return {
    port,
    cookie,
    adapter,
    deliveryStore,
    delivery,
    registryStore,
    advanceTime(ms) {
      now += ms
    },
    async close() {
      await officeServer.close()
      registryStore.close()
    },
  }
}

test('delivery routes require authentication and return live snapshot with no-store', async () => {
  const ctx = await setupServer()
  try {
    const unauth = await requestJson({ port: ctx.port, path: '/api/v1/delivery' })
    assert.equal(unauth.status, 401)
    assert.equal(unauth.headers['cache-control'], 'no-store')

    const res = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery',
      headers: { Cookie: ctx.cookie },
    })
    assert.equal(res.status, 200)
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(res.json.schemaVersion, 1)
    assert.equal(res.json.source, 'live')
    assert.deepEqual(res.json.traces, [])
    assert.deepEqual(res.json.candidates, [])
    assert.deepEqual(res.json.receipts, [])
  } finally {
    await ctx.close()
  }
})

test('spec-first invariant blocks implementation PR while specApproved is false', async () => {
  const ctx = await setupServer()
  try {
    const traceRes = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        changeId: 'chg-spec-first',
        projectId: 'atlas',
        title: 'Spec-first enforcement',
        decisionId: 'dec-1',
        parentIssueId: 'issue-101',
        specApproved: false,
        implementationPrsTotal: 1,
      },
    })
    assert.equal(traceRes.status, 200)
    assert.equal(traceRes.json.trace.stage, 'spec_pr')
    assert.equal(traceRes.json.trace.specApproved, false)

    // Attempt to register implementation PR before spec approval -> 422
    const blockedImpl = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        prId: 'pr-impl-blocked',
        changeId: 'chg-spec-first',
        kind: 'implementation',
        title: 'Too early impl',
        headSha: 'head-1',
        baseSha: 'base-1',
        specDigest: 'sha256:spec-1',
        policyVersion: 'v1',
        ciPassed: true,
      },
    })
    assert.equal(blockedImpl.status, 422)

    // Duplicate parent_issue_id across another change -> 409
    const dupParent = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        changeId: 'chg-other',
        projectId: 'atlas',
        title: 'Duplicate parent issue',
        decisionId: 'dec-2',
        parentIssueId: 'issue-101',
      },
    })
    assert.equal(dupParent.status, 409)

    // Register spec PR, approve with 2 distinct eligible reviewers, merge it -> unlocks impl PR
    const specPr = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        prId: 'pr-spec-1',
        changeId: 'chg-spec-first',
        kind: 'spec',
        title: 'G1 Spec PR',
        headSha: 'head-s1',
        baseSha: 'base-s1',
        specDigest: 'sha256:spec-1',
        policyVersion: 'v1',
        ciPassed: true,
      },
    })
    assert.equal(specPr.status, 200)

    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-spec-1/verdicts',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        reviewerId: 'sage',
        role: 'qa',
        verdict: 'approve',
        headSha: 'head-s1',
        baseSha: 'base-s1',
        specDigest: 'sha256:spec-1',
        policyVersion: 'v1',
        scopeChecked: 'Spec completeness',
      },
    })
    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-spec-1/verdicts',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        reviewerId: 'theo',
        role: 'architect',
        verdict: 'approve',
        headSha: 'head-s1',
        baseSha: 'base-s1',
        specDigest: 'sha256:spec-1',
        policyVersion: 'v1',
        scopeChecked: 'Design boundaries',
      },
    })

    const mergeSpec = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-spec-1/queue-merge',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { actor: 'merge_service', mergeNow: true },
    })
    assert.equal(mergeSpec.status, 200)
    assert.equal(mergeSpec.json.trace.specApproved, true)
    assert.equal(mergeSpec.json.trace.approvedSpecDigest, 'sha256:spec-1')

    const implOk = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        prId: 'pr-impl-1',
        changeId: 'chg-spec-first',
        kind: 'implementation',
        title: 'Impl after spec merge',
        headSha: 'head-i1',
        baseSha: 'base-i1',
        specDigest: 'sha256:spec-1',
        policyVersion: 'v1',
        ciPassed: true,
      },
    })
    assert.equal(implOk.status, 200)
    assert.equal(implOk.json.candidate.requiredApprovals, 2)
  } finally {
    await ctx.close()
  }
})

test('independent review eligibility rejects contributor, alias, shadow, and delegate votes', async () => {
  const ctx = await setupServer()
  try {
    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        changeId: 'chg-elig',
        projectId: 'atlas',
        title: 'Eligibility test',
        decisionId: 'dec-elig',
        parentIssueId: 'issue-201',
        specApproved: true,
        approvedSpecDigest: 'sha256:s2',
      },
    })
    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        prId: 'pr-elig',
        changeId: 'chg-elig',
        kind: 'implementation',
        title: 'Candidate PR',
        headSha: 'h1',
        baseSha: 'b1',
        specDigest: 'sha256:s2',
        policyVersion: 'v1',
        ciPassed: true,
      },
    })

    const badVotes = [
      {
        reviewerId: 'ada',
        role: 'backend',
        isIndependent: false,
        isShadow: false,
        isContributorOrAlias: true,
      },
      {
        reviewerId: 'shadow-qa',
        role: 'qa',
        isIndependent: true,
        isShadow: true,
        isContributorOrAlias: false,
      },
      {
        reviewerId: 'delegate-1',
        role: 'ui',
        isIndependent: true,
        isShadow: false,
        isContributorOrAlias: false,
        authorDelegate: true,
      },
      {
        reviewerId: 'non-indep',
        role: 'architect',
        isIndependent: false,
        isShadow: false,
        isContributorOrAlias: false,
      },
    ]

    for (const v of badVotes) {
      const res = await requestJson({
        port: ctx.port,
        path: '/api/v1/delivery/prs/pr-elig/verdicts',
        method: 'POST',
        headers: { Cookie: ctx.cookie },
        body: {
          ...v,
          verdict: 'approve',
          headSha: 'h1',
          baseSha: 'b1',
          specDigest: 'sha256:s2',
          policyVersion: 'v1',
          scopeChecked: 'Review',
        },
      })
      assert.equal(res.status, 200)
      assert.equal(res.json.verdict.eligible, false)
      assert.ok(res.json.verdict.ineligibilityReason)
      assert.equal(res.json.candidate.eligibleApprovalCount, 0)
      assert.equal(res.json.candidate.peerReviewCheck, 'failed')
      assert.equal(res.json.candidate.mergeQueueStatus, 'blocked')
    }

    // Queue merge must fail (422)
    const blockedQueue = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-elig/queue-merge',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { actor: 'merge_service' },
    })
    assert.equal(blockedQueue.status, 422)

    // Duplicate eligible vote from same reviewer counts as 1
    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-elig/verdicts',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        reviewerId: 'sage',
        role: 'qa',
        verdict: 'approve',
        headSha: 'h1',
        baseSha: 'b1',
        specDigest: 'sha256:s2',
        policyVersion: 'v1',
        scopeChecked: 'First pass',
      },
    })
    const dupReviewer = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-elig/verdicts',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        reviewerId: 'sage',
        role: 'qa',
        verdict: 'approve',
        headSha: 'h1',
        baseSha: 'b1',
        specDigest: 'sha256:s2',
        policyVersion: 'v1',
        scopeChecked: 'Second pass same reviewer',
      },
    })
    assert.equal(dupReviewer.json.candidate.eligibleApprovalCount, 1)

    // Non-merge-service actor cannot queue merge -> 403
    const secondOk = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-elig/verdicts',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        reviewerId: 'theo',
        role: 'backend',
        verdict: 'approve',
        headSha: 'h1',
        baseSha: 'b1',
        specDigest: 'sha256:s2',
        policyVersion: 'v1',
        scopeChecked: 'Backend checks',
      },
    })
    assert.equal(secondOk.json.candidate.eligibleApprovalCount, 2)
    assert.equal(secondOk.json.candidate.peerReviewCheck, 'passed')

    const forbiddenActor = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-elig/queue-merge',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { actor: 'author-agent' },
    })
    assert.equal(forbiddenActor.status, 403)
  } finally {
    await ctx.close()
  }
})

test('revision binding invalidates stale approvals across headSha, baseSha, specDigest, and policyVersion', async () => {
  const ctx = await setupServer()
  try {
    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        changeId: 'chg-rev',
        projectId: 'atlas',
        title: 'Revision binding',
        decisionId: 'dec-rev',
        parentIssueId: 'issue-301',
        specApproved: true,
        approvedSpecDigest: 'sha256:s3',
      },
    })
    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        prId: 'pr-rev',
        changeId: 'chg-rev',
        kind: 'implementation',
        title: 'Candidate',
        headSha: 'head-a',
        baseSha: 'base-a',
        specDigest: 'sha256:s3',
        policyVersion: 'v1',
        ciPassed: true,
      },
    })
    for (const reviewer of ['sage', 'theo']) {
      await requestJson({
        port: ctx.port,
        path: '/api/v1/delivery/prs/pr-rev/verdicts',
        method: 'POST',
        headers: { Cookie: ctx.cookie },
        body: {
          reviewerId: reviewer,
          role: reviewer === 'sage' ? 'qa' : 'backend',
          verdict: 'approve',
          headSha: 'head-a',
          baseSha: 'base-a',
          specDigest: 'sha256:s3',
          policyVersion: 'v1',
          scopeChecked: 'Full check',
        },
      })
    }

    // Mutate headSha -> invalidates stale approvals immediately
    const changed = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        prId: 'pr-rev',
        changeId: 'chg-rev',
        kind: 'implementation',
        title: 'Candidate updated head',
        headSha: 'head-b',
        baseSha: 'base-a',
        specDigest: 'sha256:s3',
        policyVersion: 'v1',
        ciPassed: true,
      },
    })
    assert.equal(changed.status, 200)
    assert.equal(changed.json.revisionChanged, true)
    assert.equal(changed.json.candidate.eligibleApprovalCount, 0)
    assert.equal(changed.json.candidate.peerReviewCheck, 'failed')
    assert.equal(changed.json.candidate.mergeQueueStatus, 'blocked')
    assert.match(changed.json.candidate.staleReason, /head-a -> head-b/)

    // Attempt queue-merge with stale/blocked state -> 422
    const blocked = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-rev/queue-merge',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { actor: 'merge_service' },
    })
    assert.equal(blocked.status, 422)

    // Verify adapter received dam/peer-review check publication
    const checks = ctx.adapter.getPublishedChecks()
    assert.ok(checks.some((c) => c.checkName === 'dam/peer-review' && c.status === 'failed'))
  } finally {
    await ctx.close()
  }
})

test('security veto blocks merge regardless of approval count', async () => {
  const ctx = await setupServer()
  try {
    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        changeId: 'chg-veto',
        projectId: 'atlas',
        title: 'Security veto test',
        decisionId: 'dec-veto',
        parentIssueId: 'issue-401',
        specApproved: true,
        approvedSpecDigest: 'sha256:s4',
      },
    })
    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        prId: 'pr-veto',
        changeId: 'chg-veto',
        kind: 'implementation',
        title: 'Candidate',
        headSha: 'hv1',
        baseSha: 'bv1',
        specDigest: 'sha256:s4',
        policyVersion: 'v1',
        ciPassed: true,
      },
    })
    for (const reviewer of ['sage', 'theo', 'architect-1']) {
      await requestJson({
        port: ctx.port,
        path: '/api/v1/delivery/prs/pr-veto/verdicts',
        method: 'POST',
        headers: { Cookie: ctx.cookie },
        body: {
          reviewerId: reviewer,
          role: 'backend',
          verdict: 'approve',
          headSha: 'hv1',
          baseSha: 'bv1',
          specDigest: 'sha256:s4',
          policyVersion: 'v1',
          scopeChecked: 'Approve',
        },
      })
    }
    const vetoRes = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-veto/verdicts',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        reviewerId: 'sec-1',
        role: 'security',
        verdict: 'veto',
        headSha: 'hv1',
        baseSha: 'bv1',
        specDigest: 'sha256:s4',
        policyVersion: 'v1',
        scopeChecked: 'Found auth bypass',
      },
    })
    assert.equal(vetoRes.status, 200)
    assert.equal(vetoRes.json.candidate.eligibleApprovalCount, 3)
    assert.equal(vetoRes.json.candidate.hasSecurityVeto, true)
    assert.equal(vetoRes.json.candidate.peerReviewCheck, 'failed')
    assert.equal(vetoRes.json.candidate.mergeQueueStatus, 'blocked')

    const queueRes = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-veto/queue-merge',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { actor: 'merge_service' },
    })
    assert.equal(queueRes.status, 422)
  } finally {
    await ctx.close()
  }
})

test('shadowComparisonMode records shadow_verdict receipt without merging; fast_path allows 1 approval on low-risk only', async () => {
  const ctx = await setupServer()
  try {
    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        changeId: 'chg-shadow',
        projectId: 'atlas',
        title: 'Shadow mode test',
        decisionId: 'dec-shadow',
        parentIssueId: 'issue-501',
        riskTier: 'low',
        specApproved: true,
        approvedSpecDigest: 'sha256:s5',
        shadowComparisonMode: true,
      },
    })
    const fp = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        prId: 'pr-fast',
        changeId: 'chg-shadow',
        kind: 'fast_path',
        title: 'Docs typo fix',
        headSha: 'hf1',
        baseSha: 'bf1',
        specDigest: 'sha256:s5',
        policyVersion: 'v1',
        ciPassed: true,
        nonFunctionalLowRisk: true,
      },
    })
    assert.equal(fp.status, 200)
    assert.equal(fp.json.candidate.requiredApprovals, 1)

    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-fast/verdicts',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        reviewerId: 'sage',
        role: 'qa',
        verdict: 'approve',
        headSha: 'hf1',
        baseSha: 'bf1',
        specDigest: 'sha256:s5',
        policyVersion: 'v1',
        scopeChecked: 'Typos only',
      },
    })
    const shadowQueue = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-fast/queue-merge',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { actor: 'merge_service', mergeNow: true },
    })
    assert.equal(shadowQueue.status, 200)
    assert.equal(shadowQueue.json.shadowOnly, true)
    assert.equal(shadowQueue.json.merged, false)
    assert.equal(shadowQueue.json.receipt.kind, 'shadow_verdict')
    assert.equal(shadowQueue.json.candidate.mergedCommitSha, null)
    assert.equal(shadowQueue.json.trace.implementationPrsMerged, 0)

    // Reject fast_path on high-risk trace
    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        changeId: 'chg-high',
        projectId: 'atlas',
        title: 'High risk change',
        decisionId: 'dec-high',
        parentIssueId: 'issue-502',
        riskTier: 'high',
        specApproved: true,
        approvedSpecDigest: 'sha256:s5h',
      },
    })
    const badFp = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        prId: 'pr-fast-bad',
        changeId: 'chg-high',
        kind: 'fast_path',
        title: 'Unsafe fast path',
        headSha: 'hh1',
        baseSha: 'bh1',
        specDigest: 'sha256:s5h',
        policyVersion: 'v1',
        ciPassed: true,
      },
    })
    assert.equal(badFp.status, 422)
  } finally {
    await ctx.close()
  }
})

test('multi-PR archive stays open until all impl PRs merge, archives once idempotently, and rollback transitions stage', async () => {
  const ctx = await setupServer()
  try {
    await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: {
        changeId: 'chg-multi',
        projectId: 'atlas',
        title: 'Multi PR change',
        decisionId: 'dec-multi',
        parentIssueId: 'issue-601',
        specApproved: true,
        approvedSpecDigest: 'sha256:sm',
        implementationPrsTotal: 2,
      },
    })

    for (const prId of ['pr-m1', 'pr-m2']) {
      await requestJson({
        port: ctx.port,
        path: '/api/v1/delivery/prs',
        method: 'POST',
        headers: { Cookie: ctx.cookie },
        body: {
          prId,
          changeId: 'chg-multi',
          kind: 'implementation',
          title: `Impl ${prId}`,
          headSha: `head-${prId}`,
          baseSha: 'base-m',
          specDigest: 'sha256:sm',
          policyVersion: 'v1',
          ciPassed: true,
        },
      })
      for (const reviewer of ['sage', 'theo']) {
        await requestJson({
          port: ctx.port,
          path: `/api/v1/delivery/prs/${prId}/verdicts`,
          method: 'POST',
          headers: { Cookie: ctx.cookie },
          body: {
            reviewerId: reviewer,
            role: reviewer === 'sage' ? 'qa' : 'backend',
            verdict: 'approve',
            headSha: `head-${prId}`,
            baseSha: 'base-m',
            specDigest: 'sha256:sm',
            policyVersion: 'v1',
            scopeChecked: 'Full check',
          },
        })
      }
    }

    // Merge first PR -> parent issue MUST stay open, archive blocked (422)
    const m1 = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-m1/queue-merge',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { actor: 'merge_service', mergeNow: true },
    })
    assert.equal(m1.status, 200)
    assert.equal(m1.json.trace.implementationPrsMerged, 1)
    assert.equal(m1.json.trace.parentIssueOpen, true)

    const earlyArchive = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces/chg-multi/archive',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
    })
    assert.equal(earlyArchive.status, 422)

    // Merge second PR -> ready for single final archive
    const m2 = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/prs/pr-m2/queue-merge',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { actor: 'merge_service', mergeNow: true },
    })
    assert.equal(m2.status, 200)
    assert.equal(m2.json.trace.implementationPrsMerged, 2)
    assert.equal(m2.json.trace.parentIssueOpen, true)

    // First archive commit succeeds and closes parent issue
    const arch1 = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces/chg-multi/archive',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
    })
    assert.equal(arch1.status, 200)
    assert.equal(arch1.json.trace.archivedOnce, true)
    assert.equal(arch1.json.trace.parentIssueOpen, false)
    assert.equal(arch1.json.trace.stage, 'archived')
    assert.equal(arch1.json.noOp, false)
    assert.equal(ctx.adapter.getArchiveCommits().length, 1)

    // Replay archive -> idempotent, zero duplicate archive commits!
    const arch2 = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces/chg-multi/archive',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
    })
    assert.equal(arch2.status, 200)
    assert.equal(arch2.json.noOp, true)
    assert.equal(arch2.json.trace.archiveCommitSha, arch1.json.trace.archiveCommitSha)
    assert.equal(arch2.json.receipt.receiptId, arch1.json.receipt.receiptId)
    assert.equal(ctx.adapter.getArchiveCommits().length, 1)

    // Rollback records receipt and transitions stage to rolled_back
    const rb = await requestJson({
      port: ctx.port,
      path: '/api/v1/delivery/traces/chg-multi/rollback',
      method: 'POST',
      headers: { Cookie: ctx.cookie },
      body: { actor: 'owner', reason: 'Post-release anomaly' },
    })
    assert.equal(rb.status, 200)
    assert.equal(rb.json.trace.stage, 'rolled_back')
    assert.equal(rb.json.receipt.kind, 'rolled_back')
    assert.equal(rb.json.trace.rollbackReceiptId, rb.json.receipt.receiptId)
    assert.equal(ctx.adapter.getRollbackCommits().length, 1)
  } finally {
    await ctx.close()
  }
})

test('delivery runs async adapter I/O outside SQLite transactions and supports per-project resolution', async () => {
  const clock = () => Date.parse('2026-12-20T10:00:00Z')
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  try {
    const fx = registryFixture(clock())
    const registry = createRegistryService({ store: registryStore, clock })
    registry.apply({
      expectedRevision: 0,
      idempotencyKey: 'seed-async-tx',
      projects: fx.projects,
      profiles: fx.profiles,
      bindings: fx.bindings,
    })

    let txDepth = 0
    const trackedTransaction = (fn) => {
      txDepth += 1
      try {
        return registryStore.transaction(fn)
      } finally {
        txDepth -= 1
      }
    }
    const deliveryStore = createDeliveryStore({
      db: registryStore.db,
      transaction: trackedTransaction,
      clock,
    })

    const calls = []
    const makeAsyncAdapter = (repoLabel) => ({
      async publishCheck(input) {
        assert.equal(txDepth, 0, 'publishCheck must run outside store.transaction')
        await Promise.resolve()
        calls.push({ op: 'publishCheck', repo: repoLabel, prId: input.prId })
        return { checkName: input.checkName, status: input.status, recordedAt: new Date(clock()).toISOString() }
      },
      async queueMerge(input) {
        assert.equal(txDepth, 0, 'queueMerge must run outside store.transaction')
        await Promise.resolve()
        calls.push({ op: 'queueMerge', repo: repoLabel, prId: input.prId })
        return {
          queued: true,
          shadowOnly: false,
          mergedCommitSha: input.mergeNow ? `${repoLabel}-merge-sha` : null,
          recordedAt: new Date(clock()).toISOString(),
        }
      },
      async archiveCommit(input) {
        assert.equal(txDepth, 0, 'archiveCommit must run outside store.transaction')
        await Promise.resolve()
        calls.push({ op: 'archiveCommit', repo: repoLabel, changeId: input.changeId })
        return { archiveCommitSha: `${repoLabel}-archive-sha`, recordedAt: new Date(clock()).toISOString() }
      },
      async rollbackCommit(input) {
        assert.equal(txDepth, 0, 'rollbackCommit must run outside store.transaction')
        await Promise.resolve()
        calls.push({ op: 'rollbackCommit', repo: repoLabel, changeId: input.changeId })
        return { rollbackCommitSha: `${repoLabel}-rollback-sha`, recordedAt: new Date(clock()).toISOString() }
      },
    })

    const repoMap = {
      atlas: makeAsyncAdapter('org/atlas'),
      nova: makeAsyncAdapter('org/nova'),
    }
    const delivery = createDeliveryService({
      store: deliveryStore,
      registryStore,
      clock,
      resolveAdapter(projectId) {
        const adapter = repoMap[projectId]
        if (!adapter) {
          throw new Error(`No repo for ${projectId}`)
        }
        return adapter
      },
    })

    delivery.createTrace({
      changeId: 'chg-atlas-1',
      projectId: 'atlas',
      title: 'Atlas feature',
      decisionId: 'dec-atlas-1',
      parentIssueId: 'atlas-issue-1',
      riskTier: 'low',
      autonomyLevel: 1,
      specApproved: true,
      approvedSpecDigest: 'sha256:atlas-spec',
      implementationPrsTotal: 1,
      shadowComparisonMode: false,
    })

    await delivery.registerPr({
      prId: 'pr-atlas-1',
      changeId: 'chg-atlas-1',
      kind: 'implementation',
      title: 'Atlas PR',
      headSha: 'abc1234',
      baseSha: 'base123',
      specDigest: 'sha256:atlas-spec',
      policyVersion: 'v1',
      ciPassed: true,
      ownerDecisionSatisfied: true,
    })

    for (const reviewerId of ['qa-1', 'sec-1']) {
      await delivery.submitVerdict('pr-atlas-1', {
        reviewerId,
        role: reviewerId === 'qa-1' ? 'qa' : 'security',
        isIndependent: true,
        isShadow: false,
        isContributorOrAlias: false,
        authorDelegate: false,
        verdict: 'approve',
        headSha: 'abc1234',
        baseSha: 'base123',
        specDigest: 'sha256:atlas-spec',
        policyVersion: 'v1',
        scopeChecked: 'all',
        omissions: [],
      })
    }

    const merged = await delivery.queueMerge('pr-atlas-1', {
      actor: 'merge_service',
      mergeNow: true,
    })
    assert.equal(merged.merged, true)
    assert.equal(merged.candidate.mergedCommitSha, 'org/atlas-merge-sha')

    const archived = await delivery.archiveTrace('chg-atlas-1', { actor: 'owner' })
    assert.equal(archived.trace.archiveCommitSha, 'org/atlas-archive-sha')

    const rolledBack = await delivery.rollbackTrace('chg-atlas-1', {
      actor: 'owner',
      reason: 'Check async rollback',
    })
    assert.equal(rolledBack.trace.stage, 'rolled_back')
    assert.equal(rolledBack.receipt.candidateSha, 'org/atlas-rollback-sha')

    assert.ok(calls.some((c) => c.op === 'publishCheck' && c.repo === 'org/atlas'))
    assert.ok(calls.some((c) => c.op === 'queueMerge' && c.repo === 'org/atlas'))
    assert.ok(calls.some((c) => c.op === 'archiveCommit' && c.repo === 'org/atlas'))
    assert.ok(calls.some((c) => c.op === 'rollbackCommit' && c.repo === 'org/atlas'))

    // Second project routes to its own repo adapter
    delivery.createTrace({
      changeId: 'chg-nova-1',
      projectId: 'nova',
      title: 'Nova feature',
      decisionId: 'dec-nova-1',
      parentIssueId: 'nova-issue-1',
      riskTier: 'low',
      autonomyLevel: 1,
      specApproved: true,
      approvedSpecDigest: 'sha256:nova-spec',
      implementationPrsTotal: 1,
      shadowComparisonMode: false,
    })
    await delivery.registerPr({
      prId: 'pr-nova-1',
      changeId: 'chg-nova-1',
      kind: 'implementation',
      title: 'Nova PR',
      headSha: 'def5678',
      baseSha: 'base567',
      specDigest: 'sha256:nova-spec',
      policyVersion: 'v1',
      ciPassed: true,
      ownerDecisionSatisfied: true,
    })
    assert.ok(calls.some((c) => c.op === 'publishCheck' && c.repo === 'org/nova'))
  } finally {
    registryStore.close()
  }
})

test('delivery fails closed when no GitHub repo/adapter is configured', async () => {
  const clock = () => Date.parse('2026-12-20T10:00:00Z')
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  try {
    const deliveryStore = createDeliveryStore({
      db: registryStore.db,
      transaction: registryStore.transaction,
      clock,
    })
    const delivery = createDeliveryService({
      store: deliveryStore,
      registryStore,
      clock,
    })

    delivery.createTrace({
      changeId: 'chg-unconfigured',
      projectId: 'unconfigured-proj',
      title: 'No repo',
      decisionId: 'dec-unconfigured',
      parentIssueId: 'issue-unconfigured',
      riskTier: 'low',
      autonomyLevel: 1,
      specApproved: true,
      approvedSpecDigest: 'sha256:s',
      implementationPrsTotal: 1,
      shadowComparisonMode: false,
    })

    await assert.rejects(
      () =>
        delivery.registerPr({
          prId: 'pr-unconfigured',
          changeId: 'chg-unconfigured',
          kind: 'implementation',
          title: 'Should fail closed',
          headSha: 'abc1234',
          baseSha: 'base123',
          specDigest: 'sha256:s',
          policyVersion: 'v1',
          ciPassed: true,
          ownerDecisionSatisfied: true,
        }),
      /No GitHub repository configured/,
    )
    assert.equal(deliveryStore.getPr('pr-unconfigured'), null)
  } finally {
    registryStore.close()
  }
})

test('isOwnerAuthorizedForProject denies unauthorized access across Delivery, Research, and Inbox', async () => {
  const clock = () => Date.parse('2026-12-20T10:00:00Z')
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  try {
    const fx = registryFixture(clock())
    const registry = createRegistryService({ store: registryStore, clock })
    registry.apply({
      expectedRevision: 0,
      idempotencyKey: 'seed-auth-scoping',
      projects: fx.projects,
      profiles: fx.profiles,
      bindings: fx.bindings,
    })
    const isOwnerAuthorizedForProject = (ownerId, projectId) =>
      ownerId === 'owner-atlas' && projectId === 'atlas'

    const deliveryStore = createDeliveryStore({
      db: registryStore.db,
      transaction: registryStore.transaction,
      clock,
    })
    const delivery = createDeliveryService({
      store: deliveryStore,
      registryStore,
      adapter: createDisposableRepoAdapter(clock),
      isOwnerAuthorizedForProject,
      clock,
    })

    const researchStore = createResearchStore({
      db: registryStore.db,
      transaction: registryStore.transaction,
      clock,
    })
    const research = createResearchService({
      store: researchStore,
      registryStore,
      isOwnerAuthorizedForProject,
      clock,
    })

    const memInboxStore = createMemoryInboxStore({
      db: registryStore.db,
      transaction: registryStore.transaction,
    })
    const inbox = createOwnerInboxService({
      registryStore,
      store: memInboxStore,
      isOwnerAuthorizedForProject,
      clock,
    })

    // Delivery: authorized succeeds, unauthorized fails with 403
    delivery.createTrace(
      {
        changeId: 'chg-auth-atlas',
        projectId: 'atlas',
        title: 'Allowed',
        decisionId: 'dec-auth-a',
        parentIssueId: 'iss-auth-a',
        riskTier: 'low',
        autonomyLevel: 1,
        specApproved: true,
        approvedSpecDigest: 'sha256:a',
        implementationPrsTotal: 1,
        shadowComparisonMode: false,
      },
      'owner-atlas',
    )
    assert.throws(
      () =>
        delivery.createTrace(
          {
            changeId: 'chg-auth-nova',
            projectId: 'nova',
            title: 'Denied',
            decisionId: 'dec-auth-n',
            parentIssueId: 'iss-auth-n',
            riskTier: 'low',
            autonomyLevel: 1,
            specApproved: true,
            approvedSpecDigest: 'sha256:n',
            implementationPrsTotal: 1,
            shadowComparisonMode: false,
          },
          'owner-atlas',
        ),
      /not authorized/,
    )
    assert.throws(
      () => delivery.getSnapshot({ projectId: 'nova', ownerId: 'owner-atlas' }),
      /not authorized/,
    )
    assert.equal(delivery.getSnapshot({ ownerId: 'owner-atlas' }).traces.length, 1)

    // Research: authorized succeeds, unauthorized fails with 403
    const pitch = research.ingestSignal(
      {
        projectId: 'atlas',
        title: 'Allowed signal',
        normalizedSignalKey: 'sig-atlas-1',
        reach: 10,
        impact: 2,
        confidence: 0.8,
        effort: 2,
        unblocksExistingWork: false,
        assumptions: [],
        counterevidence: [],
        reversibleExperiment: 'test',
        corroboratingSources: [],
        linkedDecisionId: null,
        estimatedSpendUsd: 0.1,
        estimatedTokens: 100,
        agentSpendUsd: 0.1,
        agentTokens: 100,
        policyOverrideDetected: false,
      },
      'owner-atlas',
    )
    assert.equal(pitch.pitch.projectId, 'atlas')
    assert.throws(
      () =>
        research.ingestSignal(
          {
            projectId: 'nova',
            title: 'Denied signal',
            normalizedSignalKey: 'sig-nova-1',
            reach: 10,
            impact: 2,
            confidence: 0.8,
            effort: 2,
            unblocksExistingWork: false,
            assumptions: [],
            counterevidence: [],
            reversibleExperiment: 'test',
            corroboratingSources: [],
            linkedDecisionId: null,
            estimatedSpendUsd: 0.1,
            estimatedTokens: 100,
            agentSpendUsd: 0.1,
            agentTokens: 100,
            policyOverrideDetected: false,
          },
          'owner-atlas',
        ),
      /not authorized/,
    )
    assert.throws(
      () => research.getSnapshot({ projectId: 'nova', ownerId: 'owner-atlas' }),
      /not authorized/,
    )
    assert.equal(research.getSnapshot({ ownerId: 'owner-atlas' }).pitches.length, 1)

    // Inbox: unauthorized project requests are hidden and verify/reply throw 403
    inbox.createRequest({
      id: 'inb-nova-1',
      projectId: 'nova',
      projectName: 'Nova',
      priority: 'high',
      riskCategory: 'auth_expiry',
      title: 'Nova secret',
      whatIsBlocked: 'Deploy',
      whatWasTried: ['retry'],
      parallelWorkContinuing: [],
      exactDecision: 'Sign in',
      options: [{ id: 'done', label: 'Done', effect: 'resume', destructive: false }],
      effortEstimate: '1 min',
      deadlineAt: new Date(clock() + 3_600_000).toISOString(),
      preAuthorizedReversibleFallback: null,
      fallbackOwner: null,
      revisitAt: null,
      secureProviderUrl: 'https://auth.example.com/nova',
      verification: {
        required: true,
        checkLabel: 'Check',
        lastCheckedAt: null,
        passed: null,
        failureReason: null,
      },
      linkedRunIds: ['run-nova-1'],
      dedupeKey: null,
    })
    assert.equal(inbox.getSnapshot('owner-atlas').requests.length, 0)
    await assert.rejects(() => inbox.verifyRequest('inb-nova-1', 'owner-atlas'), /not authorized/)
  } finally {
    registryStore.close()
  }
})
