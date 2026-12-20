import test from 'node:test'
import assert from 'node:assert/strict'
import {
  registryFixture,
  retiredBindingFixture,
  planTightenedPostureFixture,
  planEscalationRejectedFixture,
  planMissingIsolationFixture,
  planUnchangedReapplyFixture,
} from '../contracts/registry-fixtures.ts'
import {
  isRegistrySnapshot,
  isRegistryPlanDiff,
  applyEnabled,
  isPlanRequest,
  safeRefInput,
  isApplyResult,
} from '../src/registry/validation.ts'
import {
  fixturePlan,
  fixtureScenario,
  proposal,
  scenarios,
  updatedFixture,
} from '../src/registry/fixtures.ts'
import { registryClient } from '../src/registry/client.ts'

test('base and retirement snapshots validate only under their actual source', () => {
  for (const make of [registryFixture, retiredBindingFixture]) {
    const s = make()
    assert.ok(isRegistrySnapshot(s, 'fixture'))
    assert.equal(isRegistrySnapshot(s, 'registry'), false)
    assert.ok(isRegistrySnapshot({ ...s, source: 'registry' }, 'registry'))
    assert.equal(
      isRegistrySnapshot({ ...s, schemaVersion: 2 }, 'fixture'),
      false,
    )
  }
  const s = retiredBindingFixture()
  s.bindings.at(-1).retirementReason = null
  assert.equal(isRegistrySnapshot(s, 'fixture'), false)
})
test('rejects malformed nested data, orphaned bindings and unsafe discovery', () => {
  for (const edit of [
    (s) => (s.generatedAt = '2026-02-30T00:00:00Z'),
    (s) => (s.projects[0].autonomyLevel = 5),
    (s) => (s.profiles[0].preset = 'unsafe'),
    (s) => (s.profiles[0].reservedReviewPercent = 101),
    (s) => (s.profiles[0].personality.values = 3),
    (s) => (s.skills[0].hasExample = null),
    (s) => (s.bindings[0].role = 'root'),
    (s) => (s.bindings[0].projectId = 'missing'),
    (s) => (s.bindings[0].isolation.verified = 1),
    (s) => (s.bindings[0].flavour.maxTokens = -1),
    (s) => (s.discoveredAgents[0].prompt = 'hidden'),
    (s) => (s.discoveredAgents[0].state = 123),
    (s) => (s.discoveredAgents[0].state = null),
    (s) => s.bindings.push(s.bindings[0]),
  ]) {
    const s = structuredClone(registryFixture())
    edit(s)
    assert.equal(isRegistrySnapshot(s, 'fixture'), false, String(edit))
  }
  const withState = structuredClone(registryFixture())
  withState.discoveredAgents[0].state = 'running'
  assert.ok(isRegistrySnapshot(withState, 'fixture'))
})
test('credentials must be provider references, including in drafts and nested diff records', () => {
  for (const patch of [
    { token: 'value' },
    { apiKey: 'value' },
    { providerRef: 'raw-value' },
    { providerRef: 'dam://user:password@host' },
    { providerRef: 'dam://conn/path?key=value' },
    { providerRef: 'secret://store/sk-test' },
    { id: 'ghp_example' },
    { scope: 'Bearer value' },
  ]) {
    const s = registryFixture()
    Object.assign(s.projects[0].credentialRefs[0], patch)
    assert.equal(isRegistrySnapshot(s, 'fixture'), false)
    assert.equal(isPlanRequest(proposal(s)), false)
    const diff = planTightenedPostureFixture()
    diff.items[0].after = { project: s.projects[0] }
    assert.equal(isRegistryPlanDiff(diff), false)
  }
  assert.equal(safeRefInput('sk-example'), false)
})
test('all four plan fixtures validate and only tightened posture enables Apply', () => {
  for (const [make, ok] of [
    [planTightenedPostureFixture, true],
    [planMissingIsolationFixture, false],
    [planEscalationRejectedFixture, false],
    [planUnchangedReapplyFixture, false],
  ]) {
    const p = make()
    assert.ok(isRegistryPlanDiff(p))
    assert.equal(applyEnabled(p), ok)
  }
  const [atlas, beacon] = planTightenedPostureFixture().effectivePreviews
  assert.deepEqual(
    [atlas.effectiveLimits.maxSpendUsd, beacon.effectiveLimits.maxSpendUsd],
    [3, 8],
  )
  assert.ok(atlas.requiredEvidence.includes('ledger_diff'))
  assert.ok(!beacon.requiredEvidence.includes('ledger_diff'))
  assert.deepEqual(
    [atlas.pinnedVersions.flavourVersion, beacon.pinnedVersions.flavourVersion],
    ['1.3.0', '1.0.0'],
  )
})
test('blocked items require corresponding violations even for inconsistent server flags', () => {
  for (const make of [
    planMissingIsolationFixture,
    planEscalationRejectedFixture,
  ]) {
    const p = make()
    p.canApply = true
    assert.equal(applyEnabled(p), false)
    p.violations = []
    assert.equal(isRegistryPlanDiff(p), false)
    assert.equal(applyEnabled(p), false)
  }
})
test('bad plan shape and invalid apply flags fail closed', () => {
  for (const change of [
    { schemaVersion: 2 },
    { source: 'fixture' },
    { items: null },
    { violations: null },
    { effectivePreviews: [{}] },
  ]) {
    assert.equal(
      isRegistryPlanDiff({ ...planTightenedPostureFixture(), ...change }),
      false,
    )
  }
  for (const p of [
    null,
    {},
    ...['canApply', 'hasChanges'].map((k) => ({
      ...planTightenedPostureFixture(),
      [k]: false,
    })),
  ])
    assert.equal(applyEnabled(p), false)
  const p = planTightenedPostureFixture()
  p.effectivePreviews[0].pinnedVersions.skillVersions = { sample: 1 }
  assert.equal(isRegistryPlanDiff(p), false)
})
test('fixture edits recalculate actions, evidence, limits, posture and isolation', () => {
  for (const name of scenarios) {
    const { snapshot, draft, plan } = fixtureScenario(name)
    assert.ok(isPlanRequest(draft))
    const diff = fixturePlan(snapshot, draft)
    assert.ok(isRegistryPlanDiff(diff))
    assert.equal(applyEnabled(diff), applyEnabled(plan))
  }
  const { snapshot, draft } = fixtureScenario('Tightened posture')
  draft.bindings[0].flavour.restrictActionsTo = ['observe']
  const [atlas, beacon] = fixturePlan(snapshot, draft).effectivePreviews
  assert.deepEqual(atlas.effectiveActions, ['observe'])
  assert.ok(atlas.requiredEvidence.includes('unit_tests'))
  assert.ok(atlas.requiredEvidence.includes('ledger_diff'))
  assert.equal(atlas.effectiveLimits.maxSpendUsd, 3)
  assert.equal(beacon.effectiveLimits.maxSpendUsd, 8)
  const next = updatedFixture(snapshot, draft)
  assert.equal(applyEnabled(fixturePlan(next, proposal(next))), false)
  draft.profiles[0].preset = 'fast'
  assert.equal(applyEnabled(fixturePlan(snapshot, draft)), false)
  draft.profiles[0].preset = 'balanced'
  draft.bindings[1].isolation.boundaryId =
    draft.bindings[0].isolation.boundaryId
  assert.equal(applyEnabled(fixturePlan(snapshot, draft)), false)
})
test('live transport never accepts fixture fallback or forwards opaque errors', async () => {
  for (const status of [200, 401, 403, 409, 422, 503]) {
    const api = registryClient(new AbortController().signal, async () =>
      Response.json(status === 200 ? registryFixture() : { error: 'hidden' }, {
        status,
      }),
    )
    await assert.rejects(
      api.load(),
      (err) => err.status === status && !err.message.includes('hidden'),
    )
  }
})
test('live plan, apply, retire and explicit promotion use versioned same-origin requests', async () => {
  const calls = []
  const { snapshot, draft, plan } = fixtureScenario('Tightened posture')
  const result = {
    schemaVersion: 1,
    revision: 4,
    applied: true,
    noOp: false,
    diff: plan,
  }
  assert.ok(isApplyResult(result))
  const api = registryClient(
    new AbortController().signal,
    async (path, opts) => {
      calls.push([path, opts.method, opts.body && JSON.parse(opts.body)])
      return Response.json(
        opts.method === 'GET'
          ? { ...snapshot, source: 'registry' }
          : path.endsWith('/plan')
            ? plan
            : result,
      )
    },
  )
  await api.load()
  const diff = await api.plan(draft)
  const body = { expectedRevision: 3, idempotencyKey: 'test' }
  await assert.rejects(
    api.apply({ ...draft, ...body }, planMissingIsolationFixture()),
  )
  await assert.rejects(
    api.apply({ ...draft, ...body, expectedRevision: 2 }, diff),
  )
  await api.apply({ ...draft, ...body }, diff)
  await api.retire('one/two', { ...body, reason: 'retire' })
  await api.promote('sage', {
    ...body,
    evidenceSummary: 'evaluated',
    missedDefects: 1,
    falsePositives: 0,
  })
  assert.deepEqual(
    calls.map(([p, m]) => m + ' ' + p),
    [
      'GET /api/v1/registry',
      'POST /api/v1/registry/plan',
      'POST /api/v1/registry/apply',
      'POST /api/v1/registry/bindings/one%2Ftwo/retire',
      'POST /api/v1/registry/bindings/sage/promote-reviewer',
    ],
  )
  assert.deepEqual(calls[2][2], { ...draft, ...body })
})

test('reordering form fields is a no-op and unrelated bindings retain their pins', () => {
  const { snapshot, draft } = fixtureScenario('Registry')
  const binding = draft.bindings[0]
  binding.flavour = Object.fromEntries(
    Object.entries(binding.flavour).reverse(),
  )
  assert.equal(fixturePlan(snapshot, draft).hasChanges, false)
  binding.flavour.maxSpendUsd = 3
  const next = updatedFixture(snapshot, draft)
  assert.equal(next.bindings[0].pinnedRevision, 4)
  assert.equal(next.bindings[1].pinnedRevision, 3)
})

test('a stale plan or a policy refusal cannot authorize an apply', async () => {
  const { draft } = fixtureScenario('Tightened posture')
  const stale = { ...planTightenedPostureFixture(), baseRevision: 2 }
  const signal = new AbortController().signal
  const api = registryClient(signal, async () => Response.json(stale))
  await assert.rejects(api.plan(draft), /Invalid registry response/)
  const refused = registryClient(signal, async () =>
    Response.json(
      { error: 'hidden', diff: planTightenedPostureFixture() },
      { status: 422 },
    ),
  )
  await assert.rejects(
    refused.plan(draft),
    (err) =>
      err.status === 422 &&
      !!err.diff &&
      !applyEnabled(err.diff) &&
      !err.message.includes('hidden'),
  )
})

test('fixture replays preserve supplied effective limits and never invent a profile for missing proof', () => {
  const { snapshot, draft, plan } = fixtureScenario('Tightened posture')
  const next = updatedFixture(snapshot, draft)
  assert.deepEqual(
    fixturePlan(next, proposal(next)).effectivePreviews,
    plan.effectivePreviews,
  )
  const blocked = fixtureScenario('Missing isolation')
  assert.ok(
    !blocked.draft.bindings.some(
      (b) => b.bindingId === blocked.plan.items[0].id,
    ),
  )
  assert.equal(applyEnabled(blocked.plan), false)
})
