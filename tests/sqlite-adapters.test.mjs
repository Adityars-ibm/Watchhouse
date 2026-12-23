import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createEvaluationsService, EvaluationRequestError } from '../server/evaluations/service.ts'
import { generateGovernanceExport } from '../server/governance/export.ts'
import { createLedgerService, LedgerUnavailableError } from '../server/governance/ledger-service.ts'
import { createGovernanceService, GovernanceNotFoundError } from '../server/governance/service.ts'
import {
  createSqliteEvaluationRepository,
  createSqliteGovernanceControlStore,
  createSqliteGovernanceExportStore,
  createSqliteViewerGrantStore,
} from '../server/governance/sqlite-adapters.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createRunSupervisor, fullRunControlCapabilities } from '../server/runs/supervisor.ts'
import { createGovernanceStore } from '../server/store/governance-store.ts'
import { runMigrations } from '../server/store/migrations.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

const OWNER_ACTOR = { actorId: 'owner-1', actorKind: 'owner', displayName: 'Owner' }
const BASE_TIME = Date.parse('2026-12-23T06:00:00.000Z')

function createTestDb(initialTime = BASE_TIME) {
  let now = initialTime
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON;')
  runMigrations(db, () => now)
  const buildServices = () => {
    const governanceStore = createGovernanceStore({ db, clock: () => now })
    const viewerGrantStore = createSqliteViewerGrantStore(db)
    const governanceControlStore = createSqliteGovernanceControlStore(db)
    const governanceExportStore = createSqliteGovernanceExportStore(db)
    const evaluationRepo = createSqliteEvaluationRepository(db, governanceStore)
    const ledgerService = createLedgerService({ store: governanceStore, clock: () => now })
    const governanceService = createGovernanceService({
      ledgerStore: governanceStore,
      grantStore: viewerGrantStore,
      controlStore: governanceControlStore,
      exportStore: governanceExportStore,
      clock: () => now,
      isOwnerAuthorizedForProject: (_ownerId, projectId) => projectId === 'atlas',
    })
    const evaluationsService = createEvaluationsService({
      repository: evaluationRepo,
      ledger: governanceStore,
      clock: () => now,
      isOwnerAuthorizedForProject: (_ownerId, projectId) => projectId === 'atlas',
    })
    return {
      governanceStore,
      viewerGrantStore,
      governanceControlStore,
      governanceExportStore,
      evaluationRepo,
      ledgerService,
      governanceService,
      evaluationsService,
    }
  }

  return {
    db,
    buildServices,
    advanceDays(days) {
      now += days * 86_400_000
    },
    advanceMs(ms) {
      now += ms
    },
    nowIso() {
      return new Date(now).toISOString()
    },
  }
}

function makeFullDimensions(overrideByKey = {}) {
  const keys = [
    'task_success',
    'quality',
    'learning_and_memory',
    'decision_quality',
    'collaboration',
    'efficiency',
    'governance',
  ]
  return keys.map((key) => ({
    key,
    status: 'scored',
    rawScore: 80,
    evidenceRefs: [{ kind: 'pr', id: `pr-${key}` }],
    ...(overrideByKey[key] ?? {}),
  }))
}

test('SQLite evaluation repository preserves original snapshot across dispute, multiple corrections, and restart', () => {
  const harness = createTestDb()
  const s1 = harness.buildServices()

  const rubrics = s1.evaluationsService.seedDefaultRubrics('atlas', OWNER_ACTOR)
  const backendDraft = rubrics.find((r) => r.role === 'backend')
  assert.ok(backendDraft)
  s1.evaluationsService.publishRubric(
    'atlas',
    backendDraft.id,
    { idempotencyKey: 'pub-backend-v1', rationale: 'Initial publish' },
    OWNER_ACTOR,
  )

  const scored = s1.evaluationsService.scoreAssignment(
    {
      projectId: 'atlas',
      assignmentId: 'asg-1',
      agentProfileId: 'agent-backend-1',
      agentDisplayName: 'Backend Engineer',
      role: 'backend',
      periodStart: '2026-12-01T00:00:00.000Z',
      periodEnd: '2026-12-07T00:00:00.000Z',
      outcomeVerification: 'verified',
      dimensions: makeFullDimensions({
        quality: { rawScore: 60 },
        efficiency: { rawScore: 70 },
      }),
    },
    OWNER_ACTOR,
  )
  const evalId = scored.evaluation.id
  const originalTotal = scored.evaluation.normalizedTotalScore // 75

  // Dispute before any correction.
  s1.evaluationsService.submitDispute(
    'atlas',
    evalId,
    {
      reason: 'Quality & efficiency evidence updated',
      contestedDimensions: ['quality', 'efficiency'],
      idempotencyKey: 'disp-1',
    },
    OWNER_ACTOR,
  )

  // First correction changes `quality`.
  s1.evaluationsService.appendEvaluationCorrection(
    'atlas',
    evalId,
    {
      reason: 'Verified test suite',
      idempotencyKey: 'corr-1',
      dimensionOverrides: [{ key: 'quality', status: 'scored', rawScore: 90 }],
      evidenceRefs: [{ kind: 'ci', id: 'ci-1' }],
    },
    OWNER_ACTOR,
  )

  // Second correction changes `efficiency` (different dimension!).
  const corr2 = s1.evaluationsService.appendEvaluationCorrection(
    'atlas',
    evalId,
    {
      reason: 'Corrected token telemetry',
      idempotencyKey: 'corr-2',
      dimensionOverrides: [{ key: 'efficiency', status: 'scored', rawScore: 100 }],
      evidenceRefs: [{ kind: 'run', id: 'run-2' }],
    },
    OWNER_ACTOR,
  )
  assert.ok(corr2.evaluation.normalizedTotalScore > originalTotal)

  // Simulate process restart with fresh stores/services over the same SQLite DB.
  const s2 = harness.buildServices()
  const original = s2.evaluationRepo.getOriginalEvaluation('atlas', evalId)
  assert.ok(original)
  assert.equal(original.status, 'scored')
  assert.equal(original.scoringMode, 'deterministic')
  assert.equal(original.calibrationNote, null)
  assert.equal(original.normalizedTotalScore, originalTotal)
  assert.equal(original.disputes.length, 0)
  assert.equal(original.corrections.length, 0)
  assert.equal(original.dimensions.find((d) => d.key === 'quality')?.rawScore, 60)
  assert.equal(original.dimensions.find((d) => d.key === 'efficiency')?.rawScore, 70)

  // Replay publish, dispute, and correction after restart — all must deduplicate cleanly.
  const pubReplay = s2.evaluationsService.publishRubric(
    'atlas',
    backendDraft.id,
    { idempotencyKey: 'pub-backend-v1', rationale: 'Retry after restart' },
    OWNER_ACTOR,
  )
  assert.equal(pubReplay.deduplicated, true)
  assert.equal(pubReplay.rubric.status, 'published')

  const dispReplay = s2.evaluationsService.submitDispute(
    'atlas',
    evalId,
    {
      reason: 'Quality & efficiency evidence updated',
      contestedDimensions: ['quality', 'efficiency'],
      idempotencyKey: 'disp-1',
    },
    OWNER_ACTOR,
  )
  assert.equal(dispReplay.deduplicated, true)
  assert.equal(s2.evaluationRepo.listDisputes('atlas', evalId).length, 1)

  const currentBeforeCorrReplay = s2.evaluationRepo.getEvaluation('atlas', evalId)
  const corrReplay = s2.evaluationsService.appendEvaluationCorrection(
    'atlas',
    evalId,
    {
      reason: 'Corrected token telemetry',
      idempotencyKey: 'corr-2',
      dimensionOverrides: [{ key: 'efficiency', status: 'scored', rawScore: 100 }],
      evidenceRefs: [{ kind: 'run', id: 'run-2' }],
    },
    OWNER_ACTOR,
  )
  assert.equal(corrReplay.deduplicated, true)
  assert.equal(corrReplay.correction.id, corr2.correction.id)
  assert.equal(
    s2.evaluationRepo.getEvaluation('atlas', evalId)?.calibrationNote,
    currentBeforeCorrReplay?.calibrationNote,
  )
})

test('publishRubric isolates idempotency keys across rubrics and stays atomic on ledger failure', () => {
  const harness = createTestDb()
  const s = harness.buildServices()
  const rubrics = s.evaluationsService.seedDefaultRubrics('atlas', OWNER_ACTOR)
  const backendDraft = rubrics.find((r) => r.role === 'backend')
  const qaDraft = rubrics.find((r) => r.role === 'qa')

  // Same idempotencyKey on two DIFFERENT rubrics must publish both.
  const pubA = s.evaluationsService.publishRubric(
    'atlas',
    backendDraft.id,
    { idempotencyKey: 'shared-key-1' },
    OWNER_ACTOR,
  )
  const pubB = s.evaluationsService.publishRubric(
    'atlas',
    qaDraft.id,
    { idempotencyKey: 'shared-key-1' },
    OWNER_ACTOR,
  )
  assert.equal(pubA.rubric.id, backendDraft.id)
  assert.equal(pubB.rubric.id, qaDraft.id)
  assert.equal(pubB.deduplicated, false)
  assert.equal(pubB.rubric.status, 'published')

  // Create v2 draft for backend and force ledger failure on publish.
  const v2Draft = s.evaluationsService.createRubricDraft(
    {
      projectId: 'atlas',
      role: 'backend',
      dimensions: backendDraft.dimensions,
    },
    OWNER_ACTOR,
  )
  const failingService = createEvaluationsService({
    repository: s.evaluationRepo,
    ledger: {
      ...s.governanceStore,
      appendEvent() {
        throw new Error('disk full')
      },
    },
    isOwnerAuthorizedForProject: () => true,
  })
  assert.throws(() => {
    failingService.publishRubric(
      'atlas',
      v2Draft.id,
      { idempotencyKey: 'pub-v2-fail' },
      OWNER_ACTOR,
    )
  }, /disk full/)
  assert.equal(s.evaluationRepo.getRubric('atlas', backendDraft.id)?.status, 'published')
  assert.equal(s.evaluationRepo.getRubric('atlas', v2Draft.id)?.status, 'draft')
})

test('missing_evidence on mandatory dimension does not inflate score and is listed in excludedDimensions', () => {
  const harness = createTestDb()
  const s = harness.buildServices()
  const rubrics = s.evaluationsService.seedDefaultRubrics('atlas', OWNER_ACTOR)
  const backendDraft = rubrics.find((r) => r.role === 'backend')
  s.evaluationsService.publishRubric(
    'atlas',
    backendDraft.id,
    { idempotencyKey: 'pub-missing-check' },
    OWNER_ACTOR,
  )

  const res = s.evaluationsService.scoreAssignment(
    {
      projectId: 'atlas',
      assignmentId: 'asg-missing-gov',
      agentProfileId: 'agent-1',
      agentDisplayName: 'Backend',
      role: 'backend',
      periodStart: '2026-12-01T00:00:00.000Z',
      periodEnd: '2026-12-07T00:00:00.000Z',
      outcomeVerification: 'verified',
      dimensions: makeFullDimensions({
        task_success: { rawScore: 100 },
        quality: { rawScore: 100 },
        learning_and_memory: { rawScore: 100 },
        decision_quality: { rawScore: 100 },
        collaboration: { rawScore: 100 },
        efficiency: { rawScore: 100 },
        governance: { status: 'missing_evidence', rawScore: null, evidenceRefs: [] },
      }),
    },
    OWNER_ACTOR,
  )

  assert.equal(res.evaluation.status, 'scored')
  assert.equal(res.evaluation.normalizedTotalScore, 90)
  assert.equal(res.evaluation.excludedDimensions.length, 1)
  assert.equal(res.evaluation.excludedDimensions[0].key, 'governance')

  // Correcting missing_evidence to scored without evidenceRefs must throw 400.
  assert.throws(
    () =>
      s.evaluationsService.appendEvaluationCorrection(
        'atlas',
        res.evaluation.id,
        {
          reason: 'Try scoring without evidence',
          idempotencyKey: 'corr-no-refs',
          dimensionOverrides: [{ key: 'governance', status: 'scored', rawScore: 100 }],
        },
        OWNER_ACTOR,
      ),
    EvaluationRequestError,
  )
})

test('persists redactedFields, redacted_secret gap, retention summary, null displayName, and invalid tombstone check', () => {
  const harness = createTestDb()
  const s = harness.buildServices()

  const recorded = s.ledgerService.recordLedgerEvent({
    projectId: 'atlas',
    idempotencyKey: 'redact-persist-1',
    actor: { actorId: 'owner-1', actorKind: 'owner', displayName: null },
    source: 'governance',
    action: 'governance.secret_test',
    eventType: 'policy_event',
    summary: 'Rotated key sk-abcdefghijklmnopqrstuvwxyz1234',
    result: 'recorded',
    payload: { note: 'Bearer abcdefghijklmnopqrstuvwxyz1234', tokensUsed: 42 },
  })
  assert.ok(recorded)

  const persisted = s.governanceStore.listEvents({ projectId: 'atlas' })[0]
  assert.ok(persisted.redactedFields.includes('summary'))
  assert.ok(persisted.redactedFields.includes('payload.note'))
  assert.equal(persisted.gap?.code, 'redacted_secret')
  assert.equal(persisted.payload?.tokensUsed, 42)
  assert.equal(s.governanceStore.verifyChain('atlas').valid, true)

  // Also verify governanceService.appendEvent persists 'summary' redaction.
  s.governanceService.appendEvent({
    projectId: 'atlas',
    idempotencyKey: 'redact-svc-1',
    actor: OWNER_ACTOR,
    source: 'governance',
    action: 'governance.svc_secret_test',
    eventType: 'policy_event',
    summary: 'Exposed token ghp_1234567890abcdef1234567890',
    result: 'recorded',
  })
  const svcEvent = s.governanceStore.listEvents({ projectId: 'atlas' })[1]
  assert.ok(svcEvent.redactedFields.includes('summary'))
  assert.equal(svcEvent.gap?.code, 'redacted_secret')

  // Retention sweep adds 'summary' to redactedFields and keeps chain valid.
  s.governanceStore.setRetentionPolicy('atlas', 30, 'owner-1')
  harness.advanceDays(40)
  const sweep = s.governanceStore.applyRetentionSweep('atlas')
  assert.equal(sweep.tombstonedCount, 2)
  assert.equal(sweep.verifiedAfterSweep, true)
  const tombstoned = s.governanceStore.listEvents({ projectId: 'atlas', includeTombstoned: true })[0]
  assert.ok(tombstoned.redactedFields.includes('summary'))

  // Corrupting tombstoned_at to NULL must fail verifyChain without over-counting tombstonedCount.
  harness.db
    .prepare("UPDATE ledger_events SET tombstoned_at = NULL WHERE project_id = 'atlas' AND sequence = 1")
    .run()
  const badVerify = s.governanceStore.verifyChain('atlas')
  assert.equal(badVerify.valid, false)
  assert.equal(badVerify.brokenAtSequence, 1)
  assert.equal(badVerify.tombstonedCount, 0)
})

test('SQLite viewer grants, control store failed projection, and export store survive restart', async () => {
  const harness = createTestDb()
  const s1 = harness.buildServices()

  const issued = s1.governanceService.issueGrant(
    {
      projectId: 'atlas',
      label: 'Auditor',
      scopes: ['timeline:read', 'audit:read', 'controls:read', 'export:read'],
      expiresAt: new Date(BASE_TIME + 86_400_000).toISOString(),
      idempotencyKey: 'grant-1',
    },
    OWNER_ACTOR,
  )
  assert.ok(s1.governanceService.authenticateViewerToken(issued.token))

  // Export report and check restart durability.
  const exported = generateGovernanceExport(
    s1.governanceService,
    { kind: 'owner', ownerId: 'owner-1', actor: OWNER_ACTOR },
    { projectId: 'atlas', format: 'md' },
  )
  assert.ok(exported.receipt.exportId)

  // Execute a failing control adapter.
  const failingGov = createGovernanceService({
    ledgerStore: s1.governanceStore,
    grantStore: s1.viewerGrantStore,
    controlStore: s1.governanceControlStore,
    exportStore: s1.governanceExportStore,
    clock: () => BASE_TIME,
    isOwnerAuthorizedForProject: (_o, p) => p === 'atlas',
    controlAdapters: {
      freeze() {
        throw new Error('supervisor unavailable')
      },
    },
  })
  await assert.rejects(() =>
    failingGov.executeControl(
      {
        projectId: 'atlas',
        kind: 'freeze',
        targetKind: 'project',
        targetId: 'atlas',
        scope: 'project:atlas',
        impact: 'Halt dispatches',
        rationale: 'Incident response',
        idempotencyKey: 'ctrl-fail-test',
      },
      OWNER_ACTOR,
    ),
  )

  // Non-throwing control adapter outcomes (`denied` / `unverified`) must also survive restart.
  const outcomeGov = createGovernanceService({
    ledgerStore: s1.governanceStore,
    grantStore: s1.viewerGrantStore,
    controlStore: s1.governanceControlStore,
    exportStore: s1.governanceExportStore,
    clock: () => BASE_TIME + 1000,
    isOwnerAuthorizedForProject: (_o, p) => p === 'atlas',
    controlAdapters: {
      approve() {
        return { status: 'denied', verificationStatus: 'unverified', detail: 'Not an inbox request' }
      },
      pause() {
        return { status: 'applied', verificationStatus: 'unverified', detail: 'Pending reconciliation' }
      },
    },
  })
  await outcomeGov.executeControl(
    {
      projectId: 'atlas',
      kind: 'approve',
      targetKind: 'project',
      targetId: 'atlas',
      scope: 'project:atlas',
      impact: 'Attempt approve',
      rationale: 'Check denied persistence',
      idempotencyKey: 'ctrl-denied-return',
    },
    OWNER_ACTOR,
  )
  await outcomeGov.executeControl(
    {
      projectId: 'atlas',
      kind: 'pause',
      targetKind: 'project',
      targetId: 'atlas',
      scope: 'project:atlas',
      impact: 'Pause dispatches',
      rationale: 'Check unverified persistence',
      idempotencyKey: 'ctrl-unverified-return',
    },
    OWNER_ACTOR,
  )

  // Both service-level AND route-level authorization on revokeGrant when projectId is omitted
  // must reject BEFORE mutating and return 404 (no cross-project grant-ID existence leak).
  const crossProjectServiceAuthGov = createGovernanceService({
    ledgerStore: s1.governanceStore,
    grantStore: s1.viewerGrantStore,
    controlStore: s1.governanceControlStore,
    exportStore: s1.governanceExportStore,
    clock: () => BASE_TIME + 2000,
    isOwnerAuthorizedForProject: (_o, p) => p !== 'atlas',
  })
  const ledgerCountBeforeDeniedRevoke = s1.governanceStore.listEvents({ projectId: 'atlas' }).length
  assert.throws(
    () =>
      crossProjectServiceAuthGov.revokeGrant(
        null,
        issued.grant.id,
        { reason: 'Should be blocked by service auth', idempotencyKey: 'rev-blocked-svc' },
        OWNER_ACTOR,
        () => true,
      ),
    GovernanceNotFoundError,
  )
  const noServiceAuthGov = createGovernanceService({
    ledgerStore: s1.governanceStore,
    grantStore: s1.viewerGrantStore,
    controlStore: s1.governanceControlStore,
    exportStore: s1.governanceExportStore,
    clock: () => BASE_TIME + 2000,
  })
  assert.throws(
    () =>
      noServiceAuthGov.revokeGrant(
        null,
        issued.grant.id,
        { reason: 'Should be blocked by route auth', idempotencyKey: 'rev-blocked-1' },
        OWNER_ACTOR,
        () => false,
      ),
    GovernanceNotFoundError,
  )
  assert.equal(s1.governanceService.listGrants('atlas')[0].status, 'active')
  assert.equal(
    s1.governanceStore.listEvents({ projectId: 'atlas' }).length,
    ledgerCountBeforeDeniedRevoke,
  )

  // Revoke grant.
  const revoked = s1.governanceService.revokeGrant(
    'atlas',
    issued.grant.id,
    { reason: 'Audit finished', idempotencyKey: 'rev-1' },
    OWNER_ACTOR,
  )
  assert.equal(revoked.grant.status, 'revoked')

  // Simulate restart.
  const s2 = harness.buildServices()
  assert.equal(s2.governanceService.authenticateViewerToken(issued.token), null)
  const grants = s2.governanceService.listGrants('atlas')
  assert.equal(grants[0].status, 'revoked')

  const controls = s2.governanceControlStore.listByProject('atlas')
  assert.equal(controls.length, 3)
  const deniedCtrl = controls.find((c) => c.kind === 'approve')
  const unverifiedCtrl = controls.find((c) => c.kind === 'pause')
  const thrownCtrl = controls.find((c) => c.kind === 'freeze')
  assert.equal(deniedCtrl?.status, 'denied')
  assert.equal(deniedCtrl?.verificationStatus, 'unverified')
  assert.equal(unverifiedCtrl?.status, 'applied')
  assert.equal(unverifiedCtrl?.verificationStatus, 'unverified')
  assert.equal(thrownCtrl?.status, 'denied')
  assert.equal(thrownCtrl?.verificationStatus, 'unverified')

  // Non-throwing `applied`/`unverified` (severity: medium) must NOT be escalated to critical incidents.
  const incidents = s2.governanceService.listCriticalIncidents('atlas')
  assert.equal(
    incidents.some((inc) => inc.summary.includes('verificationStatus=unverified') && inc.summary.includes('status=applied')),
    false,
  )
  assert.equal(
    incidents.some((inc) => inc.summary.includes('status=denied')),
    true,
  )

  const exportsAfterRestart = s2.governanceExportStore.listByProject('atlas')
  assert.equal(exportsAfterRestart.length, 1)
  assert.equal(exportsAfterRestart[0].exportId, exported.receipt.exportId)
})

test('active run cancellation fails closed when ledger store throws', async (t) => {
  const registryStore = openRegistryStore({ dbPath: ':memory:' })
  t.after(() => registryStore.close())
  const fx = registryFixture()
  const project = {
    ...fx.projects[0],
    id: 'atlas',
    name: 'Atlas',
    autonomyLevel: 3,
    riskTier: 'low',
    limits: {
      ...fx.projects[0].limits,
      maxSpendUsd: 50,
      maxTokens: 200_000,
      maxConcurrentRuns: 4,
      allowedActions: ['plan', 'implement', 'review', 'publish', 'queue'],
    },
  }
  const managerProfile = { ...fx.profiles[0], id: 'prof-mgr', name: 'Manager', defaultRole: 'manager' }
  const binding = {
    ...fx.bindings[0],
    bindingId: 'bind-atlas-mgr',
    projectId: 'atlas',
    profileId: managerProfile.id,
    role: 'manager',
    status: 'active',
    reviewMode: 'shadow',
    isolation: {
      credentialBoundary: 'isolated',
      workspaceType: 'isolated_worktree',
      verified: true,
      proof: 'proof-mgr',
    },
  }
  let failLedger = false
  let cancelCalled = false
  const governanceStore = createGovernanceStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock: () => BASE_TIME,
  })
  const ledger = createLedgerService({
    store: {
      ...governanceStore,
      appendEvent(input) {
        if (failLedger) throw new Error('ledger offline')
        return governanceStore.appendEvent(input)
      },
    },
    clock: () => BASE_TIME,
  })
  const registry = createRegistryService({
    store: registryStore,
    ledger,
    getDiscoveredAgents: () => [
      {
        damAgentId: binding.damAgentId,
        displayLabel: 'Mgr',
        alreadyBoundToProjectId: 'atlas',
        disabled: false,
        overBudget: false,
      },
    ],
  })
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-cancel-test',
    projects: [project],
    profiles: [managerProfile],
    bindings: [binding],
  })
  const runStore = createRunControlStore(registryStore)
  const supervisor = createRunSupervisor({
    registryStore,
    runStore,
    ledger,
    capabilities: fullRunControlCapabilities(),
    provider: {
      async submit() {
        return { accepted: true, damSessionId: 'sess-active-1', summary: 'Started' }
      },
      async reconcile() {
        return { found: true, state: 'running', summary: 'Still running' }
      },
      async cancel() {
        cancelCalled = true
        return { confirmed: true, summary: 'Cancelled' }
      },
    },
    clock: () => BASE_TIME,
  })

  const created = supervisor.dispatch({
    projectId: 'atlas',
    bindingId: binding.bindingId,
    taskLabel: 'Active run cancel test',
    idempotencyKey: 'disp-cancel-test',
  })
  await supervisor.claimAndExecuteNext('worker-1')
  assert.equal(runStore.getRun(created.runId)?.state, 'running')

  failLedger = true
  await assert.rejects(
    () =>
      supervisor.executeRunCommand(
        created.runId,
        {
          command: 'cancel',
          confirmed: true,
          reason: 'Stop run',
          idempotencyKey: 'cancel-fail-closed-1',
        },
        'owner-1',
      ),
    LedgerUnavailableError,
  )
  assert.equal(cancelCalled, false)
  assert.equal(runStore.getRun(created.runId)?.state, 'running')
})

test('saveEvaluation redacts AKIA, JWT, and PEM patterns in original_snapshot_json and excluded_dimensions_json', () => {
  const harness = createTestDb()
  const s = harness.buildServices()
  const rubrics = s.evaluationsService.seedDefaultRubrics('atlas', OWNER_ACTOR)
  const backendDraft = rubrics.find((r) => r.role === 'backend')
  s.evaluationsService.publishRubric(
    'atlas',
    backendDraft.id,
    { idempotencyKey: 'pub-redact-eval' },
    OWNER_ACTOR,
  )

  // Synthetic/dummy fixtures used solely to verify secret redaction (not real credentials).
  const awsKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('') // ggignore
  const jwt = ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'].join('.') // ggignore
  const pem = ['-----BEGIN ', 'PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgw\n-----END ', 'PRIVATE KEY-----'].join('') // ggignore

  const res = s.evaluationsService.scoreAssignment(
    {
      projectId: 'atlas',
      assignmentId: 'asg-redact-snap',
      agentProfileId: 'agent-1',
      agentDisplayName: 'Backend',
      role: 'backend',
      periodStart: '2026-12-01T00:00:00.000Z',
      periodEnd: '2026-12-07T00:00:00.000Z',
      outcomeVerification: 'verified',
      calibrationNote: `Saw ${awsKey} and ${jwt}`,
      dimensions: makeFullDimensions({
        efficiency: {
          status: 'not_applicable',
          rawScore: null,
          evidenceRefs: [],
          exclusionReason: `Unreported metric leaked ${pem}`,
        },
      }),
    },
    OWNER_ACTOR,
  )

  const rawRow = harness.db
    .prepare(
      'SELECT original_snapshot_json, excluded_dimensions_json FROM agent_evaluations WHERE id = ?',
    )
    .get(res.evaluation.id)
  assert.ok(rawRow?.original_snapshot_json)
  assert.ok(rawRow?.excluded_dimensions_json)
  for (const secret of [awsKey, jwt, 'BEGIN PRIVATE KEY']) {
    assert.equal(rawRow.original_snapshot_json.includes(secret), false)
    assert.equal(rawRow.excluded_dimensions_json.includes(secret), false)
  }

  const cachedOriginal = s.evaluationRepo.getOriginalEvaluation('atlas', res.evaluation.id)
  assert.ok(cachedOriginal)
  assert.equal(cachedOriginal.calibrationNote?.includes(awsKey), false)
  assert.equal(cachedOriginal.calibrationNote?.includes(jwt), false)
  assert.equal(cachedOriginal.excludedDimensions[0].reason.includes('BEGIN PRIVATE KEY'), false)
  assert.equal(res.evaluation.calibrationNote?.includes(awsKey), false)
  assert.equal(res.evaluation.calibrationNote?.includes(jwt), false)
  assert.equal(res.evaluation.excludedDimensions[0].reason.includes('BEGIN PRIVATE KEY'), false)
})
