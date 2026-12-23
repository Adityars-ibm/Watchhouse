import assert from 'node:assert/strict'
import test from 'node:test'
import {
  deliveryFixture,
  ineligibleVotesFixture,
  multiPrArchiveFixture,
  specNotApprovedFixture,
  staleRevisionFixture,
} from '../contracts/delivery-fixtures.ts'
import {
  createDeliveryClient,
  DeliveryApiError,
} from '../src/delivery/client.ts'
import {
  DELIVERY_FIXTURES,
  loadDeliveryFixture,
} from '../src/delivery/preview.ts'
import {
  countFreshEligibleApprovals,
  filterDeliveryTraces,
  ineligibleVerdictFlags,
  isVerdictStale,
  traceTimelineSteps,
  validateDeliverySnapshot,
  verdictMismatchFields,
} from '../src/delivery/validation.ts'

function clone(value) {
  return structuredClone(value)
}

test('all 5 delivery fixtures validate as schemaVersion 1 fixture snapshots', () => {
  const names = Object.keys(DELIVERY_FIXTURES)
  assert.equal(names.length, 5)
  for (const name of names) {
    const snap = loadDeliveryFixture(name)
    assert.equal(snap.schemaVersion, 1)
    assert.equal(snap.source, 'fixture')
    assert.equal(validateDeliverySnapshot(snap, 'fixture'), true)
    assert.equal(validateDeliverySnapshot(snap, 'live'), false)
  }
})

test('rejects wrong schemaVersion, source mismatch, and extra keys', () => {
  const badVersion = clone(deliveryFixture())
  badVersion.schemaVersion = 2
  assert.equal(validateDeliverySnapshot(badVersion, 'fixture'), false)

  const extraKey = clone(deliveryFixture())
  extraKey.extraField = true
  assert.equal(validateDeliverySnapshot(extraKey, 'fixture'), false)

  const liveSource = { ...clone(deliveryFixture()), source: 'live' }
  assert.equal(validateDeliverySnapshot(liveSource, 'fixture'), false)
  assert.equal(validateDeliverySnapshot(liveSource, 'live'), true)
})

test('enforces eligible === false for shadow, contributor/alias, and non-independent votes', () => {
  const snap = ineligibleVotesFixture()
  assert.equal(validateDeliverySnapshot(snap, 'fixture'), true)
  const cand = snap.candidates[0]
  assert.equal(countFreshEligibleApprovals(cand), 0)
  assert.deepEqual(ineligibleVerdictFlags(cand, cand.verdicts[0]), [
    'Contributor / alias',
    'Non-independent',
  ])
  assert.deepEqual(ineligibleVerdictFlags(cand, cand.verdicts[1]), [
    'Shadow reviewer',
  ])

  const badContributor = clone(snap)
  badContributor.candidates[0].verdicts[0].eligible = true
  assert.equal(validateDeliverySnapshot(badContributor, 'fixture'), false)

  const badShadow = clone(snap)
  badShadow.candidates[0].verdicts[1].eligible = true
  assert.equal(validateDeliverySnapshot(badShadow, 'fixture'), false)

  const badNonIndependent = clone(deliveryFixture())
  badNonIndependent.candidates[0].verdicts[0].isIndependent = false
  badNonIndependent.candidates[0].verdicts[0].eligible = true
  assert.equal(validateDeliverySnapshot(badNonIndependent, 'fixture'), false)
})

test('rejects stale revision approvals and reports mismatched revision fields', () => {
  const stale = staleRevisionFixture()
  assert.equal(validateDeliverySnapshot(stale, 'fixture'), true)
  const cand = stale.candidates[0]
  assert.equal(isVerdictStale(cand, cand.verdicts[0]), true)
  assert.deepEqual(verdictMismatchFields(cand, cand.verdicts[0]), ['headSha'])
  assert.equal(countFreshEligibleApprovals(cand), 0)

  const badQueued = clone(stale)
  badQueued.candidates[0].mergeQueueStatus = 'queued'
  assert.equal(validateDeliverySnapshot(badQueued, 'fixture'), false)

  const badPassed = clone(stale)
  badPassed.candidates[0].peerReviewCheck = 'passed'
  assert.equal(validateDeliverySnapshot(badPassed, 'fixture'), false)

  const badCount = clone(stale)
  badCount.candidates[0].eligibleApprovalCount = 2
  assert.equal(validateDeliverySnapshot(badCount, 'fixture'), false)

  const badSpecDigest = clone(deliveryFixture())
  badSpecDigest.candidates[0].specDigest = 'sha256:spec-v2'
  assert.equal(validateDeliverySnapshot(badSpecDigest, 'fixture'), false)
})

test('enforces spec-first gate, security veto, and multi-PR open parent issue invariants', () => {
  const specBlocked = specNotApprovedFixture()
  assert.equal(validateDeliverySnapshot(specBlocked, 'fixture'), true)
  const specSteps = traceTimelineSteps(
    specBlocked.traces[0],
    specBlocked.candidates,
  )
  assert.equal(specSteps.find((s) => s.id === 'spec-pr')?.state, 'blocked')

  const badImplBeforeSpec = clone(deliveryFixture())
  badImplBeforeSpec.traces[0].specApproved = false
  badImplBeforeSpec.traces[0].approvedSpecDigest = null
  assert.equal(validateDeliverySnapshot(badImplBeforeSpec, 'fixture'), false)

  const badVeto = clone(deliveryFixture())
  badVeto.candidates[0].hasSecurityVeto = true
  assert.equal(validateDeliverySnapshot(badVeto, 'fixture'), false)

  const multi = multiPrArchiveFixture()
  assert.equal(validateDeliverySnapshot(multi, 'fixture'), true)
  assert.equal(multi.traces[0].parentIssueOpen, true)
  assert.equal(multi.traces[0].archivedOnce, false)

  const badPrematureArchive = clone(multi)
  badPrematureArchive.traces[0].archivedOnce = true
  badPrematureArchive.traces[0].archiveCommitSha = 'arch-123'
  badPrematureArchive.traces[0].parentIssueOpen = false
  assert.equal(validateDeliverySnapshot(badPrematureArchive, 'fixture'), false)
})

test('rejects non-fast-path candidate with requiredApprovals === 1', () => {
  const bad = clone(deliveryFixture())
  bad.candidates[0].requiredApprovals = 1
  assert.equal(validateDeliverySnapshot(bad, 'fixture'), false)
})

test('allows peerReviewCheck passed while ciPassed is false only when not queued or merged', () => {
  const passedCiPending = clone(deliveryFixture())
  passedCiPending.candidates[0].ciPassed = false
  passedCiPending.candidates[0].peerReviewCheck = 'passed'
  passedCiPending.candidates[0].eligibleApprovalCount = 2
  passedCiPending.candidates[0].mergeQueueStatus = 'blocked'
  assert.equal(validateDeliverySnapshot(passedCiPending, 'fixture'), true)

  const queuedWithoutCi = clone(passedCiPending)
  queuedWithoutCi.candidates[0].mergeQueueStatus = 'queued'
  assert.equal(validateDeliverySnapshot(queuedWithoutCi, 'fixture'), false)

  const mergedWithoutCi = clone(passedCiPending)
  mergedWithoutCi.candidates[0].mergeQueueStatus = 'merged'
  mergedWithoutCi.candidates[0].mergedCommitSha = 'deadbeef'
  assert.equal(validateDeliverySnapshot(mergedWithoutCi, 'fixture'), false)

  const mergedWithCi = clone(mergedWithoutCi)
  mergedWithCi.candidates[0].ciPassed = true
  assert.equal(validateDeliverySnapshot(mergedWithCi, 'fixture'), true)
})

test('filterDeliveryTraces filters by projectId', () => {
  const snap = deliveryFixture()
  assert.equal(filterDeliveryTraces(snap, '').length, 1)
  assert.equal(filterDeliveryTraces(snap, 'atlas').length, 1)
  assert.equal(filterDeliveryTraces(snap, 'beacon').length, 0)
})

test('delivery client uses same-origin no-store policy and rejects 401 and fixture leaks', async () => {
  const calls = []
  const liveSnap = { ...clone(deliveryFixture()), source: 'live' }
  const client = createDeliveryClient(async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify(liveSnap), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })

  const snap = await client.load(new AbortController().signal, 'atlas')
  assert.equal(snap.source, 'live')
  assert.equal(calls[0].url, '/api/v1/delivery?projectId=atlas')
  assert.equal(calls[0].init.credentials, 'same-origin')
  assert.equal(calls[0].init.cache, 'no-store')
  assert.equal(calls[0].init.redirect, 'error')

  const unauth = createDeliveryClient(
    async () => new Response('Unauthorized', { status: 401 }),
  )
  await assert.rejects(
    () => unauth.load(new AbortController().signal),
    (err) =>
      err instanceof DeliveryApiError &&
      err.status === 401 &&
      err.message === 'Owner session required.',
  )

  const fixtureLeak = createDeliveryClient(
    async () => new Response(JSON.stringify(deliveryFixture()), { status: 200 }),
  )
  await assert.rejects(
    () => fixtureLeak.load(new AbortController().signal),
    (err) => err instanceof DeliveryApiError && err.status === 200,
  )
})

test('delivery client hits documented mutation routes', async () => {
  const calls = []
  const client = createDeliveryClient(async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers })
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  })
  const signal = new AbortController().signal
  await client.session('s3cr3t', signal)
  await client.createTrace({ changeId: 'chg-1' }, signal)
  await client.registerPr({ prId: 'pr-1' }, signal)
  await client.recordVerdict('pr/1', { verdict: 'approve' }, signal)
  await client.queueMerge('pr-1', { headSha: 'abc' }, signal)
  await client.archiveTrace('chg/1', {}, signal)
  await client.rollbackTrace('chg-1', { reason: 'err' }, signal)

  assert.equal(calls[0].url, '/api/v1/auth/session')
  assert.equal(calls[0].headers.Authorization, 'Bearer s3cr3t')
  assert.equal(calls[1].url, '/api/v1/delivery/traces')
  assert.equal(calls[2].url, '/api/v1/delivery/prs')
  assert.equal(calls[3].url, '/api/v1/delivery/prs/pr%2F1/verdicts')
  assert.equal(calls[4].url, '/api/v1/delivery/prs/pr-1/queue-merge')
  assert.equal(calls[5].url, '/api/v1/delivery/traces/chg%2F1/archive')
  assert.equal(calls[6].url, '/api/v1/delivery/traces/chg-1/rollback')
})

test('recordVerdict forwards server-valid payload and surfaces HTTP 422 detail', async () => {
  const { validateSubmitVerdictRequest } = await import(
    '../server/delivery/validation.ts'
  )
  let capturedBody = null
  const okClient = createDeliveryClient(async (_url, init) => {
    capturedBody = JSON.parse(init.body)
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  })
  await okClient.recordVerdict(
    'pr-2',
    {
      reviewerId: 'bob-reviewer',
      role: 'qa',
      verdict: 'approve',
      isIndependent: true,
      isShadow: false,
      isContributorOrAlias: false,
      headSha: 'abc1234',
      baseSha: 'def5678',
      specDigest: 'sha256:spec-v1',
      policyVersion: 'v1',
      scopeChecked: 'Verified spec acceptance criteria and diff',
      omissions: ['load test deferred'],
      idempotencyKey: 'idem-verdict-1',
    },
    new AbortController().signal,
  )
  const validated = validateSubmitVerdictRequest(capturedBody)
  assert.equal(validated.reviewerId, 'bob-reviewer')
  assert.equal(validated.role, 'qa')
  assert.equal(validated.verdict, 'approve')
  assert.equal(validated.isIndependent, true)
  assert.equal(validated.isShadow, false)
  assert.equal(validated.isContributorOrAlias, false)
  assert.deepEqual(validated.omissions, ['load test deferred'])
  assert.equal(validated.idempotencyKey, 'idem-verdict-1')

  const rejectedClient = createDeliveryClient(
    async () =>
      new Response(
        JSON.stringify({ message: 'dam/peer-review requires 2 eligible approvals.' }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
  )
  await assert.rejects(
    () =>
      rejectedClient.queueMerge(
        'pr-2',
        { actor: 'merge_service', mergeNow: false },
        new AbortController().signal,
      ),
    (err) =>
      err instanceof DeliveryApiError &&
      err.status === 422 &&
      err.message === 'dam/peer-review requires 2 eligible approvals.',
  )
})

test('delivery UI decomposition defines stage filter, manual disclosure, and non-redundant Sync CI banner helper', async () => {
  const { readFileSync } = await import('node:fs')
  const ts = (await import('typescript')).default
  const vm = await import('node:vm')

  const read = (rel) => readFileSync(new URL(`../src/delivery/${rel}`, import.meta.url), 'utf8')
  const deliverySrc = read('Delivery.tsx')
  const traceListSrc = read('TraceList.tsx')
  const traceDetailSrc = read('TraceDetail.tsx')
  const candidateSrc = read('CandidateCard.tsx')
  const verdictSrc = read('VerdictRow.tsx')
  const receiptSrc = read('ReceiptList.tsx')

  // Slim Delivery.tsx imports all decomposed modules.
  assert.match(deliverySrc, /from '\.\/TraceList\.tsx'/)
  assert.match(deliverySrc, /from '\.\/TraceDetail\.tsx'/)
  assert.match(traceDetailSrc, /from '\.\/CandidateCard\.tsx'/)
  assert.match(traceDetailSrc, /from '\.\/ReceiptList\.tsx'/)
  assert.match(candidateSrc, /from '\.\/VerdictRow\.tsx'/)
  assert.ok(verdictSrc.includes('export function VerdictRow'))
  assert.ok(receiptSrc.includes('export function ReceiptList'))

  // Manual/harness forms and raw merge_service pickers are gated behind collapsed disclosure.
  assert.match(deliverySrc, /Manual \/ developer registration/)
  assert.match(traceDetailSrc, /Manual \/ developer registration/)
  assert.ok(
    !deliverySrc.includes('delivery-manual-disclosure" open') &&
      !deliverySrc.includes('delivery-manual-disclosure open'),
    'Delivery manual disclosure must start collapsed',
  )
  assert.ok(
    !traceDetailSrc.includes('delivery-manual-disclosure" open') &&
      !traceDetailSrc.includes('delivery-manual-disclosure open'),
    'TraceDetail manual disclosure must start collapsed',
  )
  // TraceActions should not render a visible raw Actor <select>.
  const traceActionsBlock = traceDetailSrc.match(
    /export function TraceActions[\s\S]*?\nexport function TraceDetail/,
  )?.[0]
  assert.ok(traceActionsBlock, 'TraceActions block not found')
  assert.ok(
    !traceActionsBlock.includes('<select'),
    'TraceActions must not expose raw merge_service actor pickers outside manual disclosure',
  )

  // Stage filter helper behavior tested directly via transpiled pure function.
  const filterFnSrc = traceListSrc.match(
    /export function filterTracesByStage[\s\S]*?\n\}/,
  )?.[0]
  assert.ok(filterFnSrc, 'filterTracesByStage not found in TraceList.tsx')
  const transpiledFilter = ts.transpileModule(
    filterFnSrc.replace('export ', ''),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText
  const filterTracesByStage = vm.runInNewContext(`(function(){ ${transpiledFilter}; return filterTracesByStage })()`)
  const sampleTraces = [
    { changeId: 't1', stage: 'spec_pr' },
    { changeId: 't2', stage: 'implementation_pr' },
    { changeId: 't3', stage: 'merge_queue' },
    { changeId: 't4', stage: 'archived' },
    { changeId: 't5', stage: 'rolled_back' },
  ]
  assert.equal(filterTracesByStage(sampleTraces, 'all').length, 5)
  assert.deepEqual(
    filterTracesByStage(sampleTraces, 'merge_queue').map((t) => t.changeId),
    ['t3'],
  )
  assert.deepEqual(
    filterTracesByStage(sampleTraces, 'archived').map((t) => t.changeId),
    ['t4'],
  )
  assert.deepEqual(
    filterTracesByStage(sampleTraces, 'rolled_back').map((t) => t.changeId),
    ['t5'],
  )

  // Stage filter options include all required labels.
  for (const label of [
    'All stages',
    'deliveryStageLabels.spec_pr',
    'deliveryStageLabels.implementation_pr',
    'deliveryStageLabels.merge_queue',
    'deliveryStageLabels.archived',
    'deliveryStageLabels.rolled_back',
  ]) {
    assert.ok(traceListSrc.includes(label), `Missing stage option ${label}`)
  }

  // formatCiSyncBanner avoids duplicating "(N checks)" when summary already contains check counts.
  const ciFnSrc = candidateSrc.match(
    /export function formatCiSyncBanner[\s\S]*?\n\}/,
  )?.[0]
  assert.ok(ciFnSrc, 'formatCiSyncBanner not found in CandidateCard.tsx')
  const transpiledCi = ts.transpileModule(
    ciFnSrc.replace('export ', ''),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText
  const formatCiSyncBanner = vm.runInNewContext(`(function(){ ${transpiledCi}; return formatCiSyncBanner })()`)
  assert.equal(
    formatCiSyncBanner('CI passed (2/2 checks completed successfully).', 2, false),
    'CI passed (2/2 checks completed successfully).',
  )
  assert.equal(
    formatCiSyncBanner('CI passed (2/2 checks completed successfully).', 2, true),
    'CI passed (2/2 checks completed successfully). PR state updated.',
  )
  assert.equal(
    formatCiSyncBanner('CI failed (1/2): build (failure)', 2, false),
    'CI failed (1/2): build (failure)',
  )
  assert.equal(
    formatCiSyncBanner('CI status could not be determined (2 checks).', 2, false),
    'CI status could not be determined (2 checks).',
  )
  assert.equal(
    formatCiSyncBanner('All workflows green', 2, false),
    'All workflows green (2 checks)',
  )
  assert.equal(
    formatCiSyncBanner('Single workflow green', 1, true),
    'Single workflow green (1 check) — PR state updated.',
  )
  assert.ok(
    candidateSrc.includes('formatCiSyncBanner(ciSync.summary, ciSync.checkCount)'),
    'CandidateCard TechDetails must use formatCiSyncBanner',
  )
  assert.ok(
    deliverySrc.includes('formatCiSyncBanner('),
    'Delivery handleSyncCi must use formatCiSyncBanner',
  )
})

test('verifyHumanMerge fetches manager status, posts publish verify, and surfaces error field', async () => {
  const calls = []
  const okClient = createDeliveryClient(async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ url, method: init.method, body })
    if (body.action === 'status') {
      return new Response(
        JSON.stringify({
          provider: 'bob',
          revision: 3,
          registry: 5,
          goal: { id: 'abc' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })

  await okClient.verifyHumanMerge('proj-1', 'goal-abc', new AbortController().signal)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, '/api/v1/onboarding/manager')
  assert.deepEqual(calls[0].body, { action: 'status', projectId: 'proj-1' })
  assert.equal(calls[1].url, '/api/v1/onboarding/manager')
  assert.equal(calls[1].body.action, 'publish')
  assert.equal(calls[1].body.stage, 'verify')
  assert.equal(calls[1].body.projectId, 'proj-1')
  assert.equal(calls[1].body.provider, 'bob')
  assert.equal(calls[1].body.revision, 3)
  assert.equal(calls[1].body.registry, 5)
  assert.equal(calls[1].body.goal, 'abc')
  assert.equal(typeof calls[1].body.key, 'string')
  assert.ok(calls[1].body.key.length > 0)

  const errClient = createDeliveryClient(async (_url, init) => {
    const body = JSON.parse(init.body)
    if (body.action === 'status') {
      return new Response(
        JSON.stringify({
          provider: 'bob',
          revision: 3,
          registry: 5,
          goal: { id: 'abc' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    return new Response(
      JSON.stringify({ error: 'Waiting for verified human merge of this revision.' }),
      { status: 422, headers: { 'Content-Type': 'application/json' } },
    )
  })
  await assert.rejects(
    () => errClient.verifyHumanMerge('proj-1', 'goal-abc', new AbortController().signal),
    (err) =>
      err instanceof DeliveryApiError &&
      err.status === 422 &&
      err.message === 'Waiting for verified human merge of this revision.',
  )
})

test('syncIssue and requestAgentReviews hit their POST routes', async () => {
  const calls = []
  const client = createDeliveryClient(async (url, init) => {
    calls.push({ url, method: init.method })
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })
  const signal = new AbortController().signal
  await client.syncIssue('goal/1', signal)
  await client.requestAgentReviews('pr/34', signal)
  assert.deepEqual(calls, [
    { url: '/api/v1/delivery/traces/goal%2F1/sync-issue', method: 'POST' },
    { url: '/api/v1/delivery/prs/pr%2F34/request-agent-reviews', method: 'POST' },
  ])
})
