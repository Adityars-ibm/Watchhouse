import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import {
  RegistryConflictError,
  RegistryNotFoundError,
  RegistryPolicyError,
  createRegistryService,
} from '../server/registry/service.ts'
import {
  validateApplyRequest,
  validatePlanRequest,
} from '../server/registry/validation.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

function createTestHarness(initialClock = Date.parse('2026-12-19T11:00:00Z')) {
  let now = initialClock
  const store = openRegistryStore({
    dbPath: ':memory:',
    clock: () => now,
  })
  const service = createRegistryService({
    store,
    clock: () => now,
  })
  return {
    store,
    service,
    advance(ms) {
      now += ms
    },
    seedFromFixture() {
      const fx = registryFixture(now)
      return service.apply({
        expectedRevision: 0,
        idempotencyKey: 'seed-fixture-v1',
        projects: fx.projects,
        profiles: fx.profiles,
        bindings: fx.bindings,
      })
    },
  }
}

test('example seed JSON validates and applies cleanly with autonomyLevel 0', () => {
  const raw = readFileSync(
    new URL('../config/examples/team-registry.example.json', import.meta.url),
    'utf8',
  )
  const seed = JSON.parse(raw)
  const req = validateApplyRequest({
    expectedRevision: 0,
    idempotencyKey: 'example-seed-1',
    projects: seed.projects,
    profiles: seed.profiles,
    bindings: seed.bindings,
  })
  const { store, service } = createTestHarness()
  try {
    const res = service.apply(req)
    assert.equal(res.applied, true)
    assert.equal(res.noOp, false)
    assert.equal(res.revision, 1)

    const snap = service.getSnapshot()
    assert.equal(snap.source, 'registry')
    assert.equal(snap.projects.length, 2)
    assert.equal(snap.profiles.length, 3)
    assert.equal(snap.bindings.length, 4)
    assert.equal(snap.skills.length, 4)
    for (const project of snap.projects) {
      assert.equal(project.autonomyLevel, 0)
    }
  } finally {
    store.close()
  }
})

test('tightened posture: Atlas payments vs Beacon standard preserves pinned versions', () => {
  const { store, service, seedFromFixture } = createTestHarness()
  try {
    const seedRes = seedFromFixture()
    assert.equal(seedRes.revision, 1)

    const current = service.getSnapshot()
    const nextBindings = current.bindings.map((binding) =>
      binding.bindingId === 'agent-atlas-ada'
        ? {
            ...binding,
            flavour: {
              ...binding.flavour,
              version: '1.3.0',
              maxSpendUsd: 3,
              additionalEvidence: ['idempotency', 'rollback', 'audit_trail', 'ledger_diff'],
            },
          }
        : binding,
    )

    const plan = service.plan({
      expectedRevision: 1,
      projects: current.projects,
      profiles: current.profiles,
      bindings: nextBindings,
    })
    assert.equal(plan.canApply, true)
    assert.equal(plan.hasChanges, true)
    assert.equal(plan.violations.length, 0)

    const atlasItem = plan.items.find((i) => i.kind === 'binding' && i.id === 'agent-atlas-ada')
    const beaconItem = plan.items.find((i) => i.kind === 'binding' && i.id === 'agent-beacon-ada')
    assert.equal(atlasItem?.classification, 'update')
    assert.equal(beaconItem?.classification, 'unchanged')

    const atlasPreview = plan.effectivePreviews.find((p) => p.bindingId === 'agent-atlas-ada')
    const beaconPreview = plan.effectivePreviews.find((p) => p.bindingId === 'agent-beacon-ada')
    assert.ok(atlasPreview?.requiredEvidence.includes('ledger_diff'))
    assert.ok(atlasPreview?.requiredEvidence.includes('idempotency'))
    assert.equal(atlasPreview?.effectiveLimits.maxSpendUsd, 3)
    assert.equal(beaconPreview?.requiredEvidence.includes('ledger_diff'), false)
    assert.equal(beaconPreview?.requiredEvidence.includes('idempotency'), false)
    assert.equal(beaconPreview?.effectiveLimits.maxSpendUsd, 8)

    const applied = service.apply({
      expectedRevision: 1,
      idempotencyKey: 'tighten-atlas-ada-v130',
      projects: current.projects,
      profiles: current.profiles,
      bindings: nextBindings,
    })
    assert.equal(applied.applied, true)
    assert.equal(applied.revision, 2)

    const after = service.getSnapshot()
    const atlasAfter = after.bindings.find((b) => b.bindingId === 'agent-atlas-ada')
    const beaconAfter = after.bindings.find((b) => b.bindingId === 'agent-beacon-ada')
    assert.equal(atlasAfter?.pinnedRevision, 2)
    assert.equal(beaconAfter?.pinnedRevision, 1)
  } finally {
    store.close()
  }
})

test('attempted privilege escalation is rejected and leaves active revision untouched', () => {
  const { store, service, seedFromFixture } = createTestHarness()
  try {
    seedFromFixture()
    const current = service.getSnapshot()

    const escalatedBindings = current.bindings.map((binding) =>
      binding.bindingId === 'agent-atlas-nova'
        ? {
            ...binding,
            flavour: {
              ...binding.flavour,
              restrictActionsTo: ['observe', 'read_repo', 'merge_pr'],
              maxSpendUsd: 25,
            },
          }
        : binding,
    )

    const diff = service.plan({
      expectedRevision: 1,
      projects: current.projects,
      profiles: current.profiles,
      bindings: escalatedBindings,
    })
    assert.equal(diff.canApply, false)
    const novaItem = diff.items.find((i) => i.kind === 'binding' && i.id === 'agent-atlas-nova')
    assert.equal(novaItem?.classification, 'rejected_escalation')
    assert.equal(
      diff.violations.filter((v) => v.code === 'privilege_escalation').length,
      2,
    )

    assert.throws(
      () =>
        service.apply({
          expectedRevision: 1,
          idempotencyKey: 'escalate-nova-1',
          projects: current.projects,
          profiles: current.profiles,
          bindings: escalatedBindings,
        }),
      (err) => err instanceof RegistryPolicyError && err.statusCode === 422,
    )
    assert.equal(store.getRevision(), 1)

    // Dropping requiredEvidence from an existing project is also rejected.
    const weakenedProjects = current.projects.map((p) =>
      p.id === 'atlas'
        ? {
            ...p,
            limits: { ...p.limits, requiredEvidence: ['unit_tests'] },
          }
        : p,
    )
    const weakDiff = service.plan({
      expectedRevision: 1,
      projects: weakenedProjects,
      profiles: current.profiles,
      bindings: current.bindings,
    })
    assert.equal(weakDiff.canApply, false)
    assert.ok(weakDiff.violations.some((v) => v.code === 'privilege_escalation'))
  } finally {
    store.close()
  }
})

test('fast preset on non-reversible or high-risk task is rejected', () => {
  const { store, service, seedFromFixture } = createTestHarness()
  try {
    seedFromFixture()
    const current = service.getSnapshot()

    const fastProfiles = current.profiles.map((p) =>
      p.id === 'ada' ? { ...p, preset: 'fast' } : p,
    )

    const diff = service.plan({
      expectedRevision: 1,
      projects: current.projects,
      profiles: fastProfiles,
      bindings: current.bindings,
    })
    assert.equal(diff.canApply, false)
    assert.ok(diff.violations.some((v) => v.code === 'fast_preset_non_reversible'))
  } finally {
    store.close()
  }
})

test('CredentialRef rejects raw secret fields and token values, defaults autonomyLevel to 0', () => {
  const { store, service, seedFromFixture } = createTestHarness()
  try {
    seedFromFixture()
    const current = service.getSnapshot()

    const rawSecret = 'sk-testsecretvalue1234567890'
    const badProjects = current.projects.map((p) =>
      p.id === 'beacon'
        ? {
            ...p,
            credentialRefs: [
              {
                id: 'cred-bad-1',
                kind: 'secret_ref',
                providerRef: `secret://${rawSecret}`,
                scope: 'read:beacon',
                token: rawSecret,
              },
            ],
          }
        : p,
    )

    const diff = service.plan({
      expectedRevision: 1,
      projects: badProjects,
      profiles: current.profiles,
      bindings: current.bindings,
    })
    assert.equal(diff.canApply, false)
    assert.ok(diff.violations.some((v) => v.code === 'invalid_credential_ref'))
    // Never echo raw secret values into diff summaries or messages.
    const serialized = JSON.stringify(diff)
    assert.equal(serialized.includes(rawSecret), false)

    // Omitting autonomyLevel defaults to 0.
    const omittedAutonomy = structuredClone(current.projects[0])
    delete omittedAutonomy.autonomyLevel
    const parsed = validatePlanRequest({
      expectedRevision: 1,
      projects: [omittedAutonomy],
      profiles: current.profiles,
      bindings: [],
    })
    assert.equal(parsed.projects[0].autonomyLevel, 0)
  } finally {
    store.close()
  }
})

test('enforces profile capacity across projects', () => {
  const { store, service, seedFromFixture } = createTestHarness()
  try {
    seedFromFixture()
    const current = service.getSnapshot()

    // Nova has maxConcurrentRuns: 1 and is already bound in atlas.
    const extraNova = {
      bindingId: 'agent-beacon-nova',
      projectId: 'beacon',
      profileId: 'nova',
      damAgentId: 'agent-beacon-nova',
      role: 'research',
      flavour: {
        id: 'standard-research',
        version: '1.0.0',
        label: 'Standard research',
        additionalEvidence: [],
        instructionsSummary: 'Isolated research in Beacon.',
      },
      reviewMode: 'active',
      status: 'active',
      isolation: {
        boundaryId: 'env-beacon-02',
        workspaceType: 'container',
        credentialBoundary: 'isolated',
        proof: 'dam-container:beacon-nova-v1',
        verified: true,
      },
      pinnedRevision: 1,
      retiredAt: null,
      retirementReason: null,
    }

    const diff = service.plan({
      expectedRevision: 1,
      projects: current.projects,
      profiles: current.profiles,
      bindings: [...current.bindings, extraNova],
    })
    assert.equal(diff.canApply, false)
    assert.ok(
      diff.violations.some(
        (v) => v.code === 'capacity_exceeded' && v.bindingId === 'agent-beacon-nova',
      ),
    )
  } finally {
    store.close()
  }
})

test('missing isolation and shared boundary/damAgentId across projects are blocked_isolation', () => {
  const { store, service, seedFromFixture } = createTestHarness()
  try {
    seedFromFixture()
    const current = service.getSnapshot()

    const sharedBinding = {
      bindingId: 'agent-beacon-dammy',
      projectId: 'beacon',
      profileId: 'ada',
      damAgentId: 'agent-4ef462ff77ae1639',
      role: 'backend',
      flavour: {
        id: 'standard',
        version: '1.0.0',
        label: 'Standard',
        additionalEvidence: [],
        instructionsSummary: 'Shared boundary attempt.',
      },
      reviewMode: 'active',
      status: 'active',
      isolation: {
        boundaryId: 'env-shared-01',
        workspaceType: 'shared_workspace',
        credentialBoundary: 'shared',
        proof: null,
        verified: false,
      },
      pinnedRevision: 1,
      retiredAt: null,
      retirementReason: null,
    }

    const increasedAda = current.profiles.map((p) =>
      p.id === 'ada' ? { ...p, maxConcurrentRuns: 3 } : p,
    )

    const diff = service.plan({
      expectedRevision: 1,
      projects: current.projects,
      profiles: increasedAda,
      bindings: [...current.bindings, sharedBinding],
    })
    assert.equal(diff.canApply, false)
    const item = diff.items.find((i) => i.id === 'agent-beacon-dammy')
    assert.equal(item?.classification, 'blocked_isolation')
    assert.ok(diff.violations.some((v) => v.code === 'missing_isolation'))

    // Reusing damAgentId from atlas in beacon must also fail isolation.
    const dupDamBinding = {
      ...sharedBinding,
      bindingId: 'agent-beacon-dup-dam',
      damAgentId: 'agent-atlas-ada',
      isolation: {
        boundaryId: 'env-beacon-unique',
        workspaceType: 'container',
        credentialBoundary: 'isolated',
        proof: 'dam-container:beacon-unique-proof',
        verified: true,
      },
    }
    const dupDiff = service.plan({
      expectedRevision: 1,
      projects: current.projects,
      profiles: increasedAda,
      bindings: [...current.bindings, dupDamBinding],
    })
    assert.equal(dupDiff.canApply, false)
    const dupItem = dupDiff.items.find((i) => i.id === 'agent-beacon-dup-dam')
    assert.equal(dupItem?.classification, 'blocked_isolation')
  } finally {
    store.close()
  }
})

test('repeated apply is a no-op without duplicates; stale revision and mismatched idempotency conflict', () => {
  const { store, service, seedFromFixture } = createTestHarness()
  try {
    const first = seedFromFixture()
    assert.equal(first.applied, true)
    assert.equal(first.revision, 1)

    const current = service.getSnapshot()

    // Duplicate idempotencyKey returns replay noOp without changing revision.
    const fx = registryFixture()
    const replay = service.apply({
      expectedRevision: 0,
      idempotencyKey: 'seed-fixture-v1',
      projects: fx.projects,
      profiles: fx.profiles,
      bindings: fx.bindings,
    })
    assert.equal(replay.applied, false)
    assert.equal(replay.noOp, true)
    assert.equal(replay.revision, 1)

    // New idempotencyKey with identical state returns noOp and keeps revision.
    const unchanged = service.apply({
      expectedRevision: 1,
      idempotencyKey: 'reapply-unchanged-1',
      projects: current.projects,
      profiles: current.profiles,
      bindings: current.bindings,
    })
    assert.equal(unchanged.applied, false)
    assert.equal(unchanged.noOp, true)
    assert.equal(unchanged.revision, 1)
    assert.equal(service.getSnapshot().bindings.length, 4)

    // Stale expectedRevision throws 409 conflict.
    assert.throws(
      () =>
        service.apply({
          expectedRevision: 0,
          idempotencyKey: 'stale-rev-key',
          projects: current.projects,
          profiles: current.profiles,
          bindings: current.bindings,
        }),
      (err) => err instanceof RegistryConflictError && err.statusCode === 409,
    )

    // Reusing idempotencyKey with different payload throws 409 conflict.
    assert.throws(
      () =>
        service.apply({
          expectedRevision: 1,
          idempotencyKey: 'reapply-unchanged-1',
          projects: current.projects.slice(0, 1),
          profiles: current.profiles,
          bindings: current.bindings.filter((b) => b.projectId === 'atlas'),
        }),
      (err) => err instanceof RegistryConflictError && err.statusCode === 409,
    )
  } finally {
    store.close()
  }
})

test('drift and missing_access classifications are surfaced in dry-run plan', () => {
  const { store, service, seedFromFixture } = createTestHarness()
  try {
    seedFromFixture()
    const current = service.getSnapshot()

    // Updating profile ada triggers drift on unchanged active bindings for ada.
    const bumpedProfiles = current.profiles.map((p) =>
      p.id === 'ada' ? { ...p, revision: 3 } : p,
    )
    const noCredProjects = current.projects.map((p) =>
      p.id === 'beacon' ? { ...p, credentialRefs: [] } : p,
    )

    const diff = service.plan({
      expectedRevision: 1,
      projects: noCredProjects,
      profiles: bumpedProfiles,
      bindings: current.bindings,
    })
    assert.equal(
      diff.items.find((i) => i.kind === 'binding' && i.id === 'agent-atlas-ada')?.classification,
      'drift',
    )
    assert.equal(
      diff.items.find((i) => i.kind === 'project' && i.id === 'beacon')?.classification,
      'missing_access',
    )
    assert.equal(store.getRevision(), 1)
  } finally {
    store.close()
  }
})

test('retirement preserves history, closes open leases, and revokes eligibility', () => {
  const { store, service, seedFromFixture, advance } = createTestHarness()
  try {
    seedFromFixture()
    const lease = store.openLease('agent-atlas-nova', 'atlas')
    assert.equal(lease.status, 'open')

    advance(60_000)
    const res = service.retireBinding(
      'agent-atlas-nova',
      {
        expectedRevision: 1,
        reason: 'Replaced by updated research binding',
        idempotencyKey: 'retire-nova-1',
      },
      'local-owner',
    )
    assert.equal(res.applied, true)
    assert.equal(res.closedLeaseCount, 1)
    assert.equal(res.binding.status, 'retired')
    assert.ok(res.binding.retiredAt)
    assert.equal(res.binding.retirementReason, 'Replaced by updated research binding')

    const leases = store.listLeases('agent-atlas-nova')
    assert.equal(leases[0].status, 'closed')
    assert.ok(leases[0].closedAt)

    const snap = service.getSnapshot()
    const retained = snap.bindings.find((b) => b.bindingId === 'agent-atlas-nova')
    assert.equal(retained?.status, 'retired')
    assert.equal(snap.bindings.length, 4)

    // Unknown binding throws 404.
    assert.throws(
      () =>
        service.retireBinding('nonexistent', {
          expectedRevision: 2,
          reason: 'Cleanup',
          idempotencyKey: 'retire-missing',
        }),
      (err) => err instanceof RegistryNotFoundError && err.statusCode === 404,
    )

    // Re-retiring an already retired binding is a noOp.
    const repeat = service.retireBinding('agent-atlas-nova', {
      expectedRevision: 2,
      reason: 'Already retired',
      idempotencyKey: 'retire-nova-2',
    })
    assert.equal(repeat.applied, false)
    assert.equal(repeat.noOp, true)
    assert.equal(repeat.closedLeaseCount, 0)
  } finally {
    store.close()
  }
})

test('shadow reviewer promotion requires owner evaluation evidence and never auto-promotes', () => {
  const { store, service, seedFromFixture } = createTestHarness()
  try {
    seedFromFixture()
    const before = service.getSnapshot().bindings.find((b) => b.bindingId === 'agent-atlas-sage')
    assert.equal(before?.reviewMode, 'shadow')

    const promoted = service.promoteReviewer(
      'agent-atlas-sage',
      {
        expectedRevision: 1,
        evidenceSummary: 'Reviewed 20 PRs across Atlas with zero missed high-severity defects.',
        missedDefects: 0,
        falsePositives: 1,
        idempotencyKey: 'promote-sage-1',
      },
      'local-owner',
    )
    assert.equal(promoted.applied, true)
    assert.equal(promoted.binding.reviewMode, 'active')
    assert.equal(promoted.revision, 2)

    const events = store.listAuditEvents(10)
    const audit = events.find((e) => e.eventType === 'reviewer_promoted')
    assert.ok(audit)
    assert.equal(audit.actorId, 'local-owner')
    assert.equal(audit.payload.missedDefects, 0)
    assert.equal(audit.payload.falsePositives, 1)

    // Promoting an already-active reviewer is rejected.
    assert.throws(
      () =>
        service.promoteReviewer(
          'agent-atlas-sage',
          {
            expectedRevision: 2,
            evidenceSummary: 'Duplicate promotion attempt',
            missedDefects: 0,
            falsePositives: 0,
            idempotencyKey: 'promote-sage-dup',
          },
          'local-owner',
        ),
      (err) => err instanceof RegistryPolicyError && err.statusCode === 422,
    )
  } finally {
    store.close()
  }
})

test('file-backed SQLite store persists revisions and retired history across reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'watchhouse-registry-'))
  const dbPath = join(dir, 'test.sqlite')
  try {
    const store1 = openRegistryStore({ dbPath })
    const service1 = createRegistryService({ store: store1 })
    const fx = registryFixture()
    service1.apply({
      expectedRevision: 0,
      idempotencyKey: 'persist-1',
      projects: fx.projects,
      profiles: fx.profiles,
      bindings: fx.bindings,
    })
    service1.retireBinding('agent-atlas-nova', {
      expectedRevision: 1,
      reason: 'Persistence check',
      idempotencyKey: 'persist-retire-1',
    })
    store1.close()

    const store2 = openRegistryStore({ dbPath })
    try {
      assert.equal(store2.getRevision(), 2)
      const snap = store2.getSnapshot()
      assert.equal(snap.bindings.length, 4)
      const nova = snap.bindings.find((b) => b.bindingId === 'agent-atlas-nova')
      assert.equal(nova?.status, 'retired')
      assert.equal(nova?.retirementReason, 'Persistence check')
    } finally {
      store2.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('local/sandbox pilots without credential references are not flagged as missing_access and avoid camelCase wording', () => {
  const { store, service } = createTestHarness()
  try {
    const fx = registryFixture()
    const sandboxProject = {
      ...fx.projects[1],
      id: 'local-pilot',
      name: 'Local Pilot',
      revision: 0,
      credentialRefs: [],
    }
    const sandboxBinding = {
      ...fx.bindings[1],
      bindingId: 'agent-local-pilot',
      projectId: 'local-pilot',
      isolation: {
        ...fx.bindings[1].isolation,
        boundaryId: 'local-bob-1',
        workspaceType: 'sandbox',
        verified: true,
        proof: 'Bob Shell local runtime',
      },
    }

    const createDiff = service.plan({
      expectedRevision: 0,
      projects: [sandboxProject],
      profiles: fx.profiles,
      bindings: [sandboxBinding],
    })
    const createdItem = createDiff.items.find((i) => i.kind === 'project' && i.id === 'local-pilot')
    assert.equal(createdItem?.classification, 'create')
    assert.match(createdItem?.summary ?? '', /credential references/i)
    assert.doesNotMatch(createdItem?.summary ?? '', /credentialRefs/)

    service.apply({
      expectedRevision: 0,
      idempotencyKey: 'local-pilot-init',
      projects: [sandboxProject],
      profiles: fx.profiles,
      bindings: [sandboxBinding],
    })

    const snap = service.getSnapshot()
    const unchangedDiff = service.plan({
      expectedRevision: snap.revision,
      projects: snap.projects,
      profiles: snap.profiles,
      bindings: snap.bindings,
    })
    const unchangedItem = unchangedDiff.items.find(
      (i) => i.kind === 'project' && i.id === 'local-pilot',
    )
    assert.equal(unchangedItem?.classification, 'unchanged')
    assert.equal(unchangedDiff.hasChanges, false)
    assert.doesNotMatch(unchangedItem?.summary ?? '', /credentialRefs/)

    const updatedDiff = service.plan({
      expectedRevision: snap.revision,
      projects: snap.projects.map((p) =>
        p.id === 'local-pilot' ? { ...p, name: 'Local Pilot Renamed' } : p,
      ),
      profiles: snap.profiles,
      bindings: snap.bindings,
    })
    const updatedItem = updatedDiff.items.find((i) => i.kind === 'project' && i.id === 'local-pilot')
    assert.equal(updatedItem?.classification, 'update')
    assert.doesNotMatch(updatedItem?.summary ?? '', /credentialRefs/)
  } finally {
    store.close()
  }
})

test('plan allows new sandbox bob-* bindings in Bob runtime while keeping missing_access strict for other cases', () => {
  const fx = registryFixture()
  const baseProject = {
    ...fx.projects[1],
    id: 'local-bob-proj',
    name: 'Local Bob Project',
    revision: 0,
    credentialRefs: [],
  }
  const makeBinding = (overrides) => ({
    ...fx.bindings[1],
    bindingId: 'binding-local-bob-qa',
    projectId: 'local-bob-proj',
    damAgentId: 'bob-qa-new1',
    role: 'qa',
    reviewMode: 'shadow',
    isolation: {
      boundaryId: 'local-bob-qa-new1',
      workspaceType: 'sandbox',
      credentialBoundary: 'isolated',
      proof: 'Bob Shell isolated workspace · local-bob-proj · qa',
      verified: true,
    },
    ...overrides,
  })

  // Case 1: Bob runtime allows new sandbox bob-* binding without missing_access
  {
    const store = openRegistryStore({ dbPath: ':memory:' })
    try {
      const service = createRegistryService({
        store,
        getDiscoveredAgents: () => [
          {
            damAgentId: 'bob-manager',
            displayLabel: 'Bob Manager',
            alreadyBoundToProjectId: null,
            disabled: false,
            overBudget: false,
          },
        ],
      })
      const bobBinding = makeBinding({})
      const diff = service.plan({
        expectedRevision: 0,
        projects: [baseProject],
        profiles: fx.profiles,
        bindings: [bobBinding],
      })
      assert.equal(diff.canApply, true)
      assert.equal(
        diff.items.find((i) => i.kind === 'binding' && i.id === 'binding-local-bob-qa')
          ?.classification,
        'create',
      )

      // Non-bob- agent in Bob runtime is still flagged missing_access
      const nonBobDiff = service.plan({
        expectedRevision: 0,
        projects: [baseProject],
        profiles: fx.profiles,
        bindings: [makeBinding({ bindingId: 'binding-other', damAgentId: 'agent-unknown' })],
      })
      assert.equal(
        nonBobDiff.items.find((i) => i.kind === 'binding' && i.id === 'binding-other')
          ?.classification,
        'missing_access',
      )

      // Non-sandbox bob-* binding in Bob runtime is still flagged missing_access
      const containerDiff = service.plan({
        expectedRevision: 0,
        projects: [baseProject],
        profiles: fx.profiles,
        bindings: [
          makeBinding({
            bindingId: 'binding-container-bob',
            damAgentId: 'bob-qa-container',
            isolation: {
              boundaryId: 'env-container-1',
              workspaceType: 'container',
              credentialBoundary: 'isolated',
              proof: 'dam-container:env-container-1',
              verified: true,
            },
          }),
        ],
      })
      assert.equal(
        containerDiff.items.find((i) => i.kind === 'binding' && i.id === 'binding-container-bob')
          ?.classification,
        'missing_access',
      )

      // Applying the valid sandbox bob-* binding succeeds cleanly on the first pass
      const applied = service.apply({
        expectedRevision: 0,
        idempotencyKey: 'bob-dynamic-apply-1',
        projects: [baseProject],
        profiles: fx.profiles,
        bindings: [bobBinding],
      })
      assert.equal(applied.applied, true)
      assert.equal(applied.revision, 1)
    } finally {
      store.close()
    }
  }

  // Case 2: Remote DAM runtime (including mixed list containing a bob- agent) stays strict
  for (const discoveredAgents of [
    [
      {
        damAgentId: 'agent-dam-1',
        displayLabel: 'Remote Agent',
        alreadyBoundToProjectId: null,
        disabled: false,
        overBudget: false,
      },
    ],
    [
      {
        damAgentId: 'agent-dam-1',
        displayLabel: 'Remote Agent',
        alreadyBoundToProjectId: null,
        disabled: false,
        overBudget: false,
      },
      {
        damAgentId: 'bob-legacy',
        displayLabel: 'Bob Legacy',
        alreadyBoundToProjectId: null,
        disabled: false,
        overBudget: false,
      },
    ],
  ]) {
    const store = openRegistryStore({ dbPath: ':memory:' })
    try {
      const service = createRegistryService({
        store,
        getDiscoveredAgents: () => discoveredAgents,
      })
      const diff = service.plan({
        expectedRevision: 0,
        projects: [baseProject],
        profiles: fx.profiles,
        bindings: [makeBinding({})],
      })
      assert.equal(
        diff.items.find((i) => i.kind === 'binding' && i.id === 'binding-local-bob-qa')
          ?.classification,
        'missing_access',
      )
    } finally {
      store.close()
    }
  }
})
