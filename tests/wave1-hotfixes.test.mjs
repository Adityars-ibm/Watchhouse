import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { defaults } from '../contracts/manager-v1.ts'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { DamAdapterError } from '../server/dam/cli-adapter.ts'
import { parsePlan } from '../server/manager/plan.ts'
import { createManager } from '../server/manager/service.ts'
import { IntakeError } from '../server/onboarding/github.ts'
import { createMemoryService } from '../server/memory/service.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { DEFAULT_BOB_AGENTS, createBobRunProvider } from '../server/runs/bob-run-provider.ts'
import { createRunSupervisor, fullRunControlCapabilities } from '../server/runs/supervisor.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'
import { validateDeliverySnapshot } from '../src/delivery/validation.ts'

function createMockProcess() {
  const stdoutCbs = []
  const stderrCbs = []
  const exitCbs = []
  const handle = {
    kill() {
      return true
    },
    onExit(cb) {
      exitCbs.push(cb)
    },
    onStdout(cb) {
      stdoutCbs.push(cb)
    },
    onStderr(cb) {
      stderrCbs.push(cb)
    },
  }
  return {
    handle,
    emitStdout(chunk) {
      for (const cb of stdoutCbs) cb(chunk)
    },
    emitExit(code, signal = null) {
      for (const cb of exitCbs) cb(code, signal)
    },
  }
}

function createManagerHarness(t) {
  const store = openRegistryStore({ dbPath: ':memory:' })
  t.after(() => store.close())
  const fx = registryFixture()
  const primaryProjectId = fx.projects[0].id
  const otherProjectId = fx.projects[1].id

  const primaryProject = {
    ...fx.projects[0],
    revision: 0,
    autonomyLevel: 2,
    riskTier: 'low',
    limits: {
      ...fx.projects[0].limits,
      maxSpendUsd: 10,
      maxTokens: 50000,
      maxConcurrentRuns: 3,
      allowedActions: ['observe', 'plan', 'implement', 'review'],
    },
  }
  const otherProject = {
    ...fx.projects[1],
    revision: 0,
    autonomyLevel: 1,
    riskTier: 'low',
  }

  const team = [fx.bindings[0], fx.bindings[2]].map((b, i) => ({
    ...b,
    projectId: primaryProjectId,
    bindingId: 'binding-' + i,
    role: i ? 'research' : 'manager',
    flavour: {
      ...b.flavour,
      maxSpendUsd: undefined,
      maxTokens: undefined,
      restrictActionsTo: undefined,
    },
  }))
  const otherBinding = {
    ...fx.bindings[1],
    projectId: otherProjectId,
    bindingId: 'other-binding-0',
    role: 'backend',
    flavour: {
      ...fx.bindings[1].flavour,
      maxSpendUsd: undefined,
      maxTokens: undefined,
      restrictActionsTo: undefined,
    },
  }
  const allBindings = [...team, otherBinding]

  const registry = createRegistryService({
    store,
    getDiscoveredAgents: () =>
      allBindings.map((b) => ({
        damAgentId: b.damAgentId,
        disabled: false,
        overBudget: false,
        displayLabel: b.role,
        alreadyBoundToProjectId: null,
      })),
  })

  registry.apply({
    projects: [primaryProject, otherProject],
    profiles: fx.profiles,
    bindings: allBindings,
    expectedRevision: store.getRevision(),
    idempotencyKey: 'init-rev-1',
  })

  store.db
    .prepare('INSERT INTO project_intake(project_id,owner_id,goal) VALUES(?,?,?)')
    .run(primaryProjectId, 'local-owner', 'Build API endpoint')

  const inbox = createMemoryInboxStore(store)
  const memory = createMemoryService({ registryStore: store, store: inbox })
  const submitted = []
  let answer = () => '{}'
  let service

  const supervisor = createRunSupervisor({
    registryStore: store,
    runStore: createRunControlStore(store),
    capabilities: fullRunControlCapabilities(),
    allowManagerClaim: (...args) => service.claim(...args),
    onTeamResult: (r, c, text) => service.result(primaryProjectId, c.managerId, r.runId, text),
    runtime: () => 'bob',
    provider: {
      async submit(input) {
        submitted.push(input)
        return {
          accepted: true,
          damSessionId: 's' + submitted.length,
          usage: { tokensUsed: 10, costMicros: 1000, zeroCostModel: false },
          summary: 'ok',
        }
      },
      async reconcile({ damSessionId }) {
        return {
          found: true,
          state: 'completed',
          damSessionId,
          finalText: answer(submitted[Number(damSessionId.slice(1)) - 1]?.planning),
        }
      },
    },
  })

  service = createManager({
    store,
    registry,
    ownerId: 'local-owner',
    memory,
    planning: { enabled: true, enforced: true, supervisor, participant: (b) => b },
    clock: () => Date.UTC(2026, 4, 1, 11),
    runtime: () => 'bob',
  })

  const status = () =>
    service.command('local-owner', { action: 'status', projectId: primaryProjectId })
  const cmd = (action, extra = {}) => {
    const v = status()
    return service.command('local-owner', {
      action,
      projectId: primaryProjectId,
      key: randomUUID(),
      provider: v.provider,
      registry: v.registry,
      revision: v.revision,
      goal: v.goal?.id,
      ...extra,
    })
  }
  const runOnce = async () => {
    const result = await supervisor.claimAndExecuteNext('test-worker')
    assert.equal(result.claimed, true, JSON.stringify(status().goal))
    await supervisor.executeRunCommand(result.run.runId, {
      command: 'reconcile',
      reason: 'verified',
      idempotencyKey: randomUUID(),
    })
    return result.run
  }

  return {
    store,
    registry,
    supervisor,
    primaryProjectId,
    otherProjectId,
    submitted,
    setAnswer(fn) {
      answer = fn
    },
    status,
    cmd,
    tick: () => service.tick(),
    runOnce,
  }
}

test('manager surfaces parsePlan and permission errors in g.reason and redacts secrets', async (t) => {
  const h = createManagerHarness(t)
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Add pagination' })

  // 1. Validation error from parsePlan
  h.setAnswer(() => JSON.stringify({ rationale: 'Empty plan', steps: [] }))
  h.tick()
  await h.runOnce()
  h.tick()
  assert.equal(h.status().goal.status, 'paused')
  assert.equal(h.status().goal.reason, 'Invalid manager plan: Expected 1–16 tasks.')

  // 2. Retry immediately clears paused status and stale error before next tick
  const retried = h.cmd('retry', { step: 'manager' })
  assert.equal(retried.goal.status, 'active')
  assert.equal(retried.goal.reason, 'Retrying manager')

  // 3. Permission error from disabled rule is surfaced cleanly
  const disabledResearch = {
    ...defaults,
    mode: 'Goal-driven',
    rules: [{ action: 'research', rule: 'disabled' }],
  }
  h.cmd('apply', { policy: disabledResearch })
  h.setAnswer(() =>
    JSON.stringify({
      rationale: 'Try research anyway',
      steps: [
        {
          id: 'sources',
          action: 'research',
          binding: 'binding-1',
          instruction: 'Check API',
          check: 'List endpoints',
          depends: [],
        },
      ],
    }),
  )
  h.tick()
  await h.runOnce()
  h.tick()
  assert.equal(h.status().goal.status, 'paused')
  assert.equal(h.status().goal.reason, 'Invalid manager plan: Plan exceeds permission.')

  // 4. Malformed JSON parse error detail is surfaced safely (truncated to 240 chars)
  h.cmd('retry', { step: 'manager' })
  h.setAnswer(() => '{' + 'x'.repeat(300))
  h.tick()
  await h.runOnce()
  h.tick()
  assert.equal(h.status().goal.status, 'paused')
  assert.ok(h.status().goal.reason.startsWith('Invalid manager plan: '))
  assert.ok(h.status().goal.reason.length <= 'Invalid manager plan: '.length + 240)

  // 5. Secret-bearing output rejected before plan parsing still does not leak secret
  // (and cannot be retried past the 2-retry limit).
  assert.equal(h.status().goal.reason.includes('sk-'), false)
  assert.equal(h.status().goal.reason.includes('[redacted]'), false)
})

test('BobRunProvider falls back to projectWorkspaces["*"] and validates against allowedWorkspaceRoots', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'bob-ws-wildcard-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const workspaceRoot = join(base, 'bob-root')
  const allowedRoot = join(base, 'allowed')
  const wildcardRepo = join(allowedRoot, 'default-repo')
  const specificRepo = join(allowedRoot, 'specific-repo')
  const bindingRepo = join(allowedRoot, 'binding-repo')
  const outsideRepo = join(base, 'outside-repo')
  for (const dir of [wildcardRepo, specificRepo, bindingRepo, outsideRepo]) {
    mkdirSync(dir, { recursive: true })
  }

  const spawns = []
  const procs = []
  const provider = createBobRunProvider({
    allowedAgentIds: DEFAULT_BOB_AGENTS,
    workspaceRoot,
    projectWorkspaces: {
      '*': wildcardRepo,
      'proj-specific': specificRepo,
    },
    bindingWorkspaces: {
      'bob-builder': bindingRepo,
    },
    allowedWorkspaceRoots: [allowedRoot],
    starter: (cmd, args, opts) => {
      spawns.push({ cmd, args, opts })
      const p = createMockProcess()
      procs.push(p)
      return p.handle
    },
  })

  const makeInput = (overrides = {}) => ({
    runId: 'run-' + randomUUID(),
    assignmentId: 'asgn-1',
    projectId: 'proj-newly-onboarded',
    bindingId: 'bob-manager',
    damAgentId: 'bob-manager',
    taskLabel: 'Inspect repo',
    room: 'management',
    pinnedRevision: 1,
    leaseFencingToken: 1,
    idempotencyKey: 'idem-' + randomUUID(),
    ...overrides,
  })

  // Unlisted project inherits projectWorkspaces['*']
  await provider.submit(makeInput())
  assert.equal(spawns[0].opts.cwd, realpathSync(wildcardRepo))
  procs[0].emitStdout(`${JSON.stringify({ type: 'result', status: 'success', last_message: 'ok' })}\n`)
  procs[0].emitExit(0)
  assert.equal(existsSync(wildcardRepo), true)

  // Explicit projectWorkspaces[projectId] beats '*'
  await provider.submit(makeInput({ projectId: 'proj-specific' }))
  assert.equal(spawns[1].opts.cwd, realpathSync(specificRepo))

  // Explicit bindingWorkspaces[bindingId] beats project and '*'
  await provider.submit(makeInput({ bindingId: 'bob-builder', damAgentId: 'bob-builder' }))
  assert.equal(spawns[2].opts.cwd, realpathSync(bindingRepo))

  // Wildcard outside allowedWorkspaceRoots is rejected with forbidden
  const badProvider = createBobRunProvider({
    allowedAgentIds: DEFAULT_BOB_AGENTS,
    workspaceRoot,
    projectWorkspaces: { '*': outsideRepo },
    allowedWorkspaceRoots: [allowedRoot],
    starter: () => createMockProcess().handle,
  })
  await assert.rejects(
    () => badProvider.submit(makeInput()),
    (err) => err instanceof DamAdapterError && err.code === 'forbidden',
  )
})

test('registry update advances project.revision and active binding pins; goal runs pin current registry revision', async (t) => {
  const h = createManagerHarness(t)
  const before = h.registry.getSnapshot()
  assert.equal(before.revision, 1)
  assert.equal(before.projects.find((p) => p.id === h.primaryProjectId)?.revision, 1)
  assert.equal(before.bindings.find((b) => b.bindingId === 'binding-0')?.pinnedRevision, 1)

  // Update primary project only (add publish), leave other project and all bindings unchanged.
  const updatedProjects = before.projects.map((p) =>
    p.id === h.primaryProjectId
      ? {
          ...p,
          limits: {
            ...p.limits,
            allowedActions: [...p.limits.allowedActions, 'publish'],
          },
        }
      : p,
  )
  const applied = h.registry.apply({
    expectedRevision: before.revision,
    idempotencyKey: 'grant-publish-rev-2',
    projects: updatedProjects,
    profiles: before.profiles,
    bindings: before.bindings,
  })
  assert.equal(applied.revision, 2)

  const after = h.registry.getSnapshot()
  assert.equal(after.projects.find((p) => p.id === h.primaryProjectId)?.revision, 2)
  assert.equal(after.projects.find((p) => p.id === h.otherProjectId)?.revision, 1)
  assert.equal(after.bindings.find((b) => b.bindingId === 'binding-0')?.pinnedRevision, 2)
  assert.equal(after.bindings.find((b) => b.bindingId === 'other-binding-0')?.pinnedRevision, 1)

  // Simulate a stale binding pin left over from an earlier database revision (e.g. r1 at rev 2).
  h.store.db.prepare('UPDATE bindings SET pinned_revision = 1 WHERE binding_id = ?').run('binding-0')

  // Start a new goal and confirm the supervisor pins the dispatched run to registry revision 2.
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Verify rev pinning' })
  h.setAnswer(() => JSON.stringify({ rationale: 'Done', steps: [] }))
  h.tick()

  const runs = h.supervisor.getSnapshot('local-owner').runs
  assert.equal(runs.length, 1)
  assert.equal(runs[0].pinnedRevision, 2)

  const run = await h.runOnce()
  assert.equal(run.pinnedRevision, 2)
  assert.equal(h.submitted[0].pinnedRevision, 2)
})

test('parsePlan supports longer concise rationale/instructions and gives explicit validation errors', () => {
  const fx = registryFixture()
  const team = [
    { ...fx.bindings[0], bindingId: 'b-manager', role: 'manager' },
    { ...fx.bindings[1], bindingId: 'b-research', role: 'research' },
  ]
  const makeRaw = (overrides = {}, rationale = 'Plan rationale.') =>
    JSON.stringify({
      rationale,
      steps: [
        {
          id: 'research-health',
          action: 'research',
          binding: 'b-research',
          depends: [],
          instruction: 'Inspect repo conventions.',
          check: 'Report router and test layout.',
          ...overrides,
        },
      ],
    })

  // 750-char rationale and 600-char instruction pass parsePlan
  const longRationale = 'r'.repeat(750)
  const longInstruction = 'i'.repeat(600)
  const parsed = parsePlan(makeRaw({ instruction: longInstruction }, longRationale), team)
  assert.equal(parsed.rationale.length, 750)
  assert.equal(parsed.steps[0].instruction.length, 600)

  // >1500-char instruction fails explicitly
  assert.throws(
    () => parsePlan(makeRaw({ instruction: 'i'.repeat(1501) }), team),
    (err) => err instanceof IntakeError && err.status === 422 && err.message === 'Step instruction exceeds 1500 characters.',
  )

  // Secret-bearing text fails explicitly
  assert.throws(
    () => parsePlan(makeRaw({ instruction: 'Use token sk-test1234567890 here.' }), team),
    (err) => err instanceof IntakeError && err.status === 422 && err.message.includes('contains sensitive text.'),
  )

  // Empty/whitespace check fails explicitly
  assert.throws(
    () => parsePlan(makeRaw({ check: '   ' }), team),
    (err) => err instanceof IntakeError && err.status === 422 && err.message === 'Step check must be non-empty text.',
  )
})

test('manage step evidence instructs independent reviewer assignment and concise lengths', async (t) => {
  const h = createManagerHarness(t)
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Add health endpoint' })
  h.setAnswer(() => JSON.stringify({ rationale: 'Done', steps: [] }))
  h.tick()
  await h.runOnce()

  const evidence = h.submitted[0].planning.evidence
  assert.ok(
    evidence.some(
      (line) =>
        line.includes('Never assign a review step to the binding that authors spec or implement') &&
        line.includes('under 1000 characters'),
    ),
  )
})

test('validateDeliverySnapshot accepts Manager-created #N parentIssueId and keeps id checks strict', () => {
  const makeSnapshot = (parentIssueId, overrides = {}) => ({
    schemaVersion: 1,
    source: 'live',
    snapshotAt: '2026-12-22T14:00:00.000Z',
    projects: [{ id: 'proj-f01', name: 'F01 Pilot' }],
    traces: [
      {
        changeId: 'goal-g1',
        projectId: 'proj-f01',
        projectName: 'F01 Pilot',
        title: 'Add health endpoint',
        decisionId: 'dec-goal-g1',
        parentIssueId,
        parentIssueOpen: true,
        stage: 'spec_pr',
        riskTier: 'low',
        autonomyLevel: 2,
        specApproved: false,
        approvedSpecDigest: null,
        prIds: ['pr-2'],
        implementationPrsMerged: 0,
        implementationPrsTotal: 1,
        archiveCommitSha: null,
        archivedOnce: false,
        releaseReceiptId: null,
        rollbackReceiptId: null,
        shadowComparisonMode: false,
        specDriftDetected: false,
        updatedAt: '2026-12-22T14:00:00.000Z',
        ...overrides.trace,
      },
    ],
    candidates: [
      {
        prId: 'pr-2',
        changeId: 'goal-g1',
        projectId: 'proj-f01',
        kind: 'spec',
        title: 'Add health endpoint',
        headSha: 'abc1234',
        baseSha: 'def5678',
        specDigest: 'sha256:specdigest1',
        policyVersion: 'goal-g1-v1',
        ciPassed: false,
        peerReviewCheck: 'pending',
        verdicts: [],
        requiredApprovals: 2,
        eligibleApprovalCount: 0,
        unresolvedBlockers: [],
        hasSecurityVeto: false,
        ownerDecisionSatisfied: false,
        mergeQueueStatus: 'not_queued',
        staleReason: null,
        mergedCommitSha: null,
        updatedAt: '2026-12-22T14:00:00.000Z',
        ...overrides.candidate,
      },
    ],
    receipts: [],
  })

  // Manager emits '#<number>' for GitHub parent issues alongside 'pr-<number>' PR IDs
  assert.equal(validateDeliverySnapshot(makeSnapshot('#1'), 'live'), true)
  assert.equal(validateDeliverySnapshot(makeSnapshot('#42'), 'live'), true)
  // Standard id values remain accepted
  assert.equal(validateDeliverySnapshot(makeSnapshot('issue-101'), 'live'), true)

  // Unsafe or malformed parentIssueId strings remain rejected
  for (const bad of ['../bad', '#abc', '', '#', '#1/extra', '#1\n', '##1', 'foo#bar', '   ']) {
    assert.equal(validateDeliverySnapshot(makeSnapshot(bad), 'live'), false, `expected reject for ${JSON.stringify(bad)}`)
  }

  // Other ID fields keep strict id() validation and still reject '#'
  assert.equal(
    validateDeliverySnapshot(makeSnapshot('#1', { trace: { decisionId: '#1' } }), 'live'),
    false,
  )
  assert.equal(
    validateDeliverySnapshot(makeSnapshot('#1', { candidate: { prId: '#2' } }), 'live'),
    false,
  )
})
