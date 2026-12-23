import assert from 'node:assert/strict'
import test from 'node:test'
import {
  advisoryScorecardFixture,
  overCapBacklogFixture,
  quietSourceFixture,
  repeatedDiscoveryFixture,
  researchFixture,
} from '../contracts/research-fixtures.ts'
import {
  createResearchClient,
  ResearchApiError,
} from '../src/research/client.ts'
import {
  loadResearchFixture,
  RESEARCH_FIXTURES,
} from '../src/research/preview.ts'
import {
  computeRiceScore,
  filterResearchSnapshot,
  isBudgetAtCap,
  usagePercent,
  validateResearchSnapshot,
} from '../src/research/validation.ts'

function clone(value) {
  return structuredClone(value)
}

test('all 5 research fixtures validate as schemaVersion 1 fixture snapshots', () => {
  const names = Object.keys(RESEARCH_FIXTURES)
  assert.equal(names.length, 5)
  for (const name of names) {
    const snap = loadResearchFixture(name)
    assert.equal(snap.schemaVersion, 1)
    assert.equal(snap.source, 'fixture')
    assert.equal(validateResearchSnapshot(snap, 'fixture'), true)
    assert.equal(validateResearchSnapshot(snap, 'live'), false)
  }
})

test('rejects wrong schemaVersion, source mismatch, and extra keys', () => {
  const badVersion = clone(researchFixture())
  badVersion.schemaVersion = 2
  assert.equal(validateResearchSnapshot(badVersion, 'fixture'), false)

  const extraKey = clone(researchFixture())
  extraKey.unknown = 123
  assert.equal(validateResearchSnapshot(extraKey, 'fixture'), false)

  const liveSnap = { ...clone(researchFixture()), source: 'live' }
  assert.equal(validateResearchSnapshot(liveSnap, 'fixture'), false)
  assert.equal(validateResearchSnapshot(liveSnap, 'live'), true)
})

test('enforces effort > 0 and RICE score helper', () => {
  assert.equal(computeRiceScore(80, 3, 0.8, 4), 48)
  assert.throws(() => computeRiceScore(80, 3, 0.8, 0))
  assert.throws(() => computeRiceScore(80, 3, 0.8, -2))

  const zeroEffort = clone(researchFixture())
  zeroEffort.pitches[0].effort = 0
  assert.equal(validateResearchSnapshot(zeroEffort, 'fixture'), false)

  const negativeEffort = clone(researchFixture())
  negativeEffort.pitches[0].effort = -1
  assert.equal(validateResearchSnapshot(negativeEffort, 'fixture'), false)

  const badConfidence = clone(researchFixture())
  badConfidence.pitches[0].confidence = 1.2
  assert.equal(validateResearchSnapshot(badConfidence, 'fixture'), false)
})

test('enforces untrustedExternal === true and directImplementationBlocked === true', () => {
  const badTrust = clone(researchFixture())
  badTrust.pitches[0].untrustedExternal = false
  assert.equal(validateResearchSnapshot(badTrust, 'fixture'), false)

  const badImpl = clone(researchFixture())
  badImpl.pitches[0].directImplementationBlocked = false
  assert.equal(validateResearchSnapshot(badImpl, 'fixture'), false)
})

test('enforces advisoryOnly === true and autoPromotionAllowed === false on scorecards', () => {
  const snap = advisoryScorecardFixture()
  assert.equal(validateResearchSnapshot(snap, 'fixture'), true)
  assert.equal(snap.scorecards[0].advisoryOnly, true)
  assert.equal(snap.scorecards[0].autoPromotionAllowed, false)

  const badAdvisory = clone(snap)
  badAdvisory.scorecards[0].advisoryOnly = false
  assert.equal(validateResearchSnapshot(badAdvisory, 'fixture'), false)

  const badAutoPromo = clone(snap)
  badAutoPromo.scorecards[0].autoPromotionAllowed = true
  assert.equal(validateResearchSnapshot(badAutoPromo, 'fixture'), false)
})

test('accepts quiet-source feeds with cumulative runsSubmitted, rejects negative/redacted budgets, and enforces reconsideration decision link', () => {
  const quiet = quietSourceFixture()
  assert.equal(validateResearchSnapshot(quiet, 'fixture'), true)
  assert.equal(quiet.feeds[0].quietNoChange, true)
  assert.equal(quiet.feeds[0].runsSubmitted, 0)

  // Cumulative runsSubmitted > 0 from prior changed prechecks remains valid when a later precheck is quiet
  const quietAfterPriorRun = clone(quiet)
  quietAfterPriorRun.feeds[0].runsSubmitted = 1
  assert.equal(validateResearchSnapshot(quietAfterPriorRun, 'fixture'), true)

  const negativeRuns = clone(quiet)
  negativeRuns.feeds[0].runsSubmitted = -1
  assert.equal(validateResearchSnapshot(negativeRuns, 'fixture'), false)

  // Numeric tokensUsed/tokenCap are required; redacted strings are rejected
  const liveSnap = { ...clone(researchFixture()), source: 'live' }
  assert.equal(validateResearchSnapshot(liveSnap, 'live'), true)
  const redactedTokens = clone(liveSnap)
  redactedTokens.budgets[0].tokensUsed = '[REDACTED]'
  assert.equal(validateResearchSnapshot(redactedTokens, 'live'), false)
  const redactedCap = clone(liveSnap)
  redactedCap.budgets[0].tokenCap = '[REDACTED]'
  assert.equal(validateResearchSnapshot(redactedCap, 'live'), false)

  const recon = repeatedDiscoveryFixture()
  assert.equal(validateResearchSnapshot(recon, 'fixture'), true)
  assert.equal(recon.pitches[0].status, 'reconsideration')
  assert.equal(recon.pitches[0].linkedDecisionId, 'dec-declined-isolation-1')

  const badRecon = clone(recon)
  badRecon.pitches[0].linkedDecisionId = null
  assert.equal(validateResearchSnapshot(badRecon, 'fixture'), false)
})

test('computes over-cap backlog budget indicators and sorts pitches by RICE descending', () => {
  const overCap = overCapBacklogFixture()
  assert.equal(validateResearchSnapshot(overCap, 'fixture'), true)
  assert.equal(isBudgetAtCap(overCap.budgets[0]), true)
  assert.equal(isBudgetAtCap(overCap.budgets[1]), false)
  assert.equal(usagePercent(3, 3), 100)
  assert.equal(usagePercent(1, 3), 33)

  const atlas = filterResearchSnapshot(overCap, 'atlas')
  assert.equal(atlas.pitches.length, 4)
  assert.ok(atlas.pitches[0].score >= atlas.pitches[1].score)
  assert.ok(atlas.pitches[1].score >= atlas.pitches[2].score)
  assert.ok(atlas.pitches[2].score >= atlas.pitches[3].score)
  assert.equal(
    atlas.pitches.some((p) => p.status === 'backlog_overflow'),
    true,
  )
})

test('research client enforces same-origin no-store policy and rejects 401 and fixture leaks', async () => {
  const calls = []
  const liveSnap = { ...clone(researchFixture()), source: 'live' }
  const client = createResearchClient(async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify(liveSnap), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })

  const snap = await client.load(new AbortController().signal, 'atlas')
  assert.equal(snap.source, 'live')
  assert.equal(calls[0].url, '/api/v1/research?projectId=atlas')
  assert.equal(calls[0].init.credentials, 'same-origin')
  assert.equal(calls[0].init.cache, 'no-store')
  assert.equal(calls[0].init.redirect, 'error')

  const unauth = createResearchClient(
    async () => new Response('Unauthorized', { status: 401 }),
  )
  await assert.rejects(
    () => unauth.load(new AbortController().signal),
    (err) =>
      err instanceof ResearchApiError &&
      err.status === 401 &&
      err.message === 'Owner session required.',
  )

  const fixtureLeak = createResearchClient(
    async () => new Response(JSON.stringify(researchFixture()), { status: 200 }),
  )
  await assert.rejects(
    () => fixtureLeak.load(new AbortController().signal),
    (err) => err instanceof ResearchApiError && err.status === 200,
  )
})

test('research client hits documented mutation routes', async () => {
  const calls = []
  const client = createResearchClient(async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers })
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  })
  const signal = new AbortController().signal
  await client.session('s3cr3t', signal)
  await client.precheckFeed('feed/1', { contentHash: 'abc' }, signal)
  await client.submitSignal({ title: 'idea' }, signal)
  await client.sendToPlanning('pitch/1', {}, signal)
  await client.promotePitch('pitch/2', {}, signal)
  await client.updateBudgetCaps(
    { projectId: 'atlas', openCap: 10, weeklyCap: 15 },
    signal,
  )

  assert.equal(calls[0].url, '/api/v1/auth/session')
  assert.equal(calls[0].headers.Authorization, 'Bearer s3cr3t')
  assert.equal(calls[1].url, '/api/v1/research/feeds/feed%2F1/precheck')
  assert.equal(calls[2].url, '/api/v1/research/signals')
  assert.equal(calls[3].url, '/api/v1/research/pitches/pitch%2F1/send-to-planning')
  assert.equal(calls[4].url, '/api/v1/research/pitches/pitch%2F2/promote')
  assert.equal(calls[5].url, '/api/v1/research/budgets')
})
