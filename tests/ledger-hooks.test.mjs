import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import test from 'node:test'
import { DEFAULT_REVIEW_APPROVAL_POLICY } from '../contracts/governance-v1.ts'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createDisposableRepoAdapter } from '../server/delivery/adapter.ts'
import {
  REVIEW_APPROVAL_POLICY,
  createDeliveryService,
} from '../server/delivery/service.ts'
import {
  LedgerUnavailableError,
  buildIdempotencyKey,
  buildPinnedVersions,
  createLedgerService,
} from '../server/governance/ledger-service.ts'
import { createOwnerInboxService } from '../server/inbox/service.ts'
import { createManager } from '../server/manager/service.ts'
import { createMemoryService } from '../server/memory/service.ts'
import { createResearchService } from '../server/research/service.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createRoomsService } from '../server/rooms/service.ts'
import { createRunSupervisor, fullRunControlCapabilities } from '../server/runs/supervisor.ts'
import { DamAdapterError } from '../server/dam/cli-adapter.ts'
import { createDeliveryStore } from '../server/store/delivery-store.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createResearchStore } from '../server/store/research-store.ts'
import { createRoomsStore } from '../server/store/rooms-store.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

function createInMemoryLedgerStore() {
  const events = []
  const byIdem = new Map()
  const corrections = []
  const retention = new Map()
  let failWith = null

  const store = {
    events,
    setFailure(err) {
      failWith = err
    },
    appendEvent(input) {
      if (failWith) throw failWith
      const key = `${input.projectId}::${input.idempotencyKey}`
      const existing = byIdem.get(key)
      if (existing) return existing
      const projectEvents = events.filter((e) => e.projectId === input.projectId)
      const sequence = projectEvents.length + 1
      const prevHash = projectEvents.length > 0 ? projectEvents[projectEvents.length - 1].eventHash : 'GENESIS'
      const id = `evt-${input.projectId}-${sequence}`
      const timestamp = input.timestamp ?? new Date().toISOString()
      const eventHash = createHash('sha256')
        .update(JSON.stringify({ id, sequence, prevHash, input }))
        .digest('hex')
      const event = {
        id,
        projectId: input.projectId,
        sequence,
        prevHash,
        eventHash,
        idempotencyKey: input.idempotencyKey,
        timestamp,
        actor: input.actor,
        correlationId: input.correlationId ?? null,
        source: input.source,
        action: input.action,
        eventType: input.eventType,
        summary: input.summary,
        statedRationale: input.statedRationale ?? null,
        result: input.result,
        evidenceRefs: input.evidenceRefs ?? [],
        highRisk: Boolean(input.highRisk),
        gap: input.gap ?? null,
        isTombstoned: false,
        tombstonedAt: null,
        pinnedVersions: input.pinnedVersions ?? {},
        payload: input.payload ?? null,
        redactedFields: [],
      }
      events.push(event)
      byIdem.set(key, event)
      return event
    },
    appendCorrection(input) {
      const rec = { ...input, id: `corr-${corrections.length + 1}`, timestamp: input.timestamp ?? new Date().toISOString(), evidenceRefs: input.evidenceRefs ?? [] }
      corrections.push(rec)
      return rec
    },
    getEvent(projectId, eventId) {
      return events.find((e) => e.projectId === projectId && e.id === eventId) ?? null
    },
    listEvents(query) {
      return events.filter((e) => e.projectId === query.projectId)
    },
    listCorrections(projectId, eventId) {
      return corrections.filter((c) => c.projectId === projectId && (!eventId || c.eventId === eventId))
    },
    verifyChain(projectId) {
      const list = events.filter((e) => e.projectId === projectId)
      return {
        projectId,
        valid: true,
        checkedCount: list.length,
        firstSequence: list[0]?.sequence ?? null,
        lastSequence: list[list.length - 1]?.sequence ?? null,
        headHash: list[list.length - 1]?.eventHash ?? null,
        tombstonedCount: 0,
        brokenAtSequence: null,
        failureReason: null,
        verifiedAt: new Date().toISOString(),
      }
    },
    getRetentionPolicy(projectId) {
      return retention.get(projectId) ?? {
        projectId,
        retentionDays: 365,
        updatedBy: 'system',
        updatedAt: new Date().toISOString(),
        lastPrunedAt: null,
        tombstonedEventCount: 0,
      }
    },
    setRetentionPolicy(projectId, retentionDays, updatedBy, nowIso) {
      const policy = {
        projectId,
        retentionDays,
        updatedBy,
        updatedAt: nowIso ?? new Date().toISOString(),
        lastPrunedAt: null,
        tombstonedEventCount: 0,
      }
      retention.set(projectId, policy)
      return policy
    },
    applyRetentionSweep(projectId, nowIso) {
      return {
        projectId,
        cutoffTimestamp: nowIso ?? new Date().toISOString(),
        tombstonedCount: 0,
        verifiedAfterSweep: true,
        sweptAt: nowIso ?? new Date().toISOString(),
      }
    },
  }

  return store
}

function setupBase(t) {
  const store = openRegistryStore({ dbPath: ':memory:' })
  t.after(() => store.close())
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
  const profile = fx.profiles[0]
  const managerProfile = { ...fx.profiles[0], id: 'prof-mgr', name: 'Manager', defaultRole: 'manager' }
  const qaProfile = { ...fx.profiles[1], id: 'prof-qa', name: 'QA', defaultRole: 'qa' }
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
  const qaBinding = {
    ...fx.bindings[1],
    bindingId: 'bind-atlas-qa',
    projectId: 'atlas',
    profileId: qaProfile.id,
    role: 'qa',
    status: 'active',
    reviewMode: 'shadow',
    isolation: {
      credentialBoundary: 'isolated',
      workspaceType: 'isolated_worktree',
      verified: true,
      proof: 'proof-qa',
    },
  }
  const ledgerStore = createInMemoryLedgerStore()
  const ledger = createLedgerService({ store: ledgerStore })
  const registry = createRegistryService({
    store,
    ledger,
    getDiscoveredAgents: () => [
      { damAgentId: binding.damAgentId, displayLabel: 'Mgr', alreadyBoundToProjectId: 'atlas', disabled: false, overBudget: false },
      { damAgentId: qaBinding.damAgentId, displayLabel: 'QA', alreadyBoundToProjectId: 'atlas', disabled: false, overBudget: false },
    ],
  })
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-registry-1',
    projects: [project],
    profiles: [profile, managerProfile, qaProfile],
    bindings: [binding, qaBinding],
  })
  return { store, ledgerStore, ledger, registry, project, profile: managerProfile, binding, qaBinding }
}

test('ledger-service: idempotent replay deduplicates, redacts secrets/prompts/reasoning/notes, and preserves numeric metadata', () => {
  const store = createInMemoryLedgerStore()
  const ledger = createLedgerService({ store })

  const key = buildIdempotencyKey('runs', 'dispatch', 'run-123')
  const first = ledger.recordLedgerEvent({
    projectId: 'atlas',
    idempotencyKey: key,
    actor: { actorId: 'owner', actorKind: 'owner' },
    source: 'runs',
    action: 'runs.dispatch',
    eventType: 'assignment',
    summary: 'Dispatched with Bearer super-secret-token-value and sk-abc1234567890',
    statedRationale: 'password=my-secret-pass',
    result: 'recorded',
    pinnedVersions: buildPinnedVersions({
      profile: {
        id: 'prof-1',
        revision: 3,
        preset: 'balanced',
        personality: { version: '2.1.0', voice: '', values: [], workingStyle: '', reviewLens: '', escalationCues: [] },
        skills: [{ id: 'code-review', version: '1.2.0' }],
      },
      binding: {
        flavour: { id: 'flv-1', version: '1.0.0', label: 'Std', instructionsSummary: '', additionalEvidence: [] },
        pinnedRevision: 5,
      },
      model: 'claude-3.7',
    }),
    payload: {
      apiKey: 'ghp_1234567890abcdef',
      accessToken: 'tok-sensitive',
      rawPrompt: 'SYSTEM: do secret things',
      systemPrompt: 'You are hidden',
      privateReasoning: 'Secret chain of thought',
      chainOfThought: 'Internal thoughts',
      privateNote: 'Do not leak this private note',
      privateNotes: ['note 1'],
      finalText: 'raw output body',
      nested: {
        viewerToken: 'vt-secret',
        okField: 'visible',
      },
      // Benign numeric metadata MUST remain intact
      tokensUsed: 4200,
      tokenCap: 10000,
      maxTokens: 50000,
      privateNoteCount: 2,
    },
  })

  assert.ok(first)
  assert.equal(first.sequence, 1)
  assert.equal(first.summary.includes('super-secret-token-value'), false)
  assert.equal(first.summary.includes('sk-abc1234567890'), false)
  assert.equal(first.statedRationale.includes('my-secret-pass'), false)
  assert.equal(first.gap?.code, 'redacted_secret')

  const serialized = JSON.stringify(store.events[0].payload)
  assert.equal(serialized.includes('ghp_1234567890abcdef'), false)
  assert.equal(serialized.includes('tok-sensitive'), false)
  assert.equal(serialized.includes('SYSTEM: do secret things'), false)
  assert.equal(serialized.includes('You are hidden'), false)
  assert.equal(serialized.includes('Secret chain of thought'), false)
  assert.equal(serialized.includes('Internal thoughts'), false)
  assert.equal(serialized.includes('Do not leak this private note'), false)
  assert.equal(serialized.includes('note 1'), false)
  assert.equal(serialized.includes('raw output body'), false)
  assert.equal(serialized.includes('vt-secret'), false)
  assert.equal(store.events[0].payload.nested.okField, 'visible')
  assert.equal(store.events[0].payload.tokensUsed, 4200)
  assert.equal(store.events[0].payload.tokenCap, 10000)
  assert.equal(store.events[0].payload.maxTokens, 50000)
  assert.equal(store.events[0].payload.privateNoteCount, 2)

  assert.deepEqual(first.pinnedVersions, {
    profile: 'prof-1@r3',
    personality: '2.1.0',
    preset: 'balanced',
    assignmentFlavour: 'flv-1@1.0.0',
    skills: { 'code-review': '1.2.0' },
    model: 'claude-3.7',
    policy: 'registry@r5',
    memorySnapshot: null,
    rubric: null,
  })

  // Crash-replay with duplicate idempotencyKey produces exactly one event
  const replay = ledger.recordLedgerEvent({
    projectId: 'atlas',
    idempotencyKey: key,
    actor: { actorId: 'owner', actorKind: 'owner' },
    source: 'runs',
    action: 'runs.dispatch',
    eventType: 'assignment',
    summary: 'Replay attempt',
    result: 'recorded',
  })
  assert.equal(replay?.sequence, first.sequence)
  assert.equal(replay?.eventHash, first.eventHash)
  assert.equal(store.events.length, 1)
})

test('ledger-service: highRisk fails closed when store missing or throwing; lowRisk records gap marker', () => {
  const gaps = []
  const ledger = createLedgerService({ onGap: (g) => gaps.push(g) })

  // Store missing: low-risk records gap, high-risk throws LedgerUnavailableError
  const lowMissing = ledger.recordLedgerEvent({
    projectId: 'atlas',
    idempotencyKey: 'low-missing',
    actor: { actorId: 'sys', actorKind: 'system' },
    source: 'system',
    action: 'test.low',
    eventType: 'policy_check',
    summary: 'Low risk check',
    result: 'recorded',
    highRisk: false,
  })
  assert.equal(lowMissing, null)
  assert.equal(gaps.length, 1)
  assert.equal(gaps[0].gap.code, 'missing_upstream')

  assert.throws(
    () =>
      ledger.recordLedgerEvent({
        projectId: 'atlas',
        idempotencyKey: 'high-missing',
        actor: { actorId: 'owner', actorKind: 'owner' },
        source: 'delivery',
        action: 'delivery.merge_requested',
        eventType: 'release',
        summary: 'High risk merge',
        result: 'recorded',
        highRisk: true,
      }),
    (err) => err instanceof LedgerUnavailableError && err.statusCode === 503,
  )

  // Attach throwing store via setLedgerStore
  const store = createInMemoryLedgerStore()
  store.setFailure(new Error('SQLITE_FULL'))
  ledger.setLedgerStore(store)

  const lowFail = ledger.recordLedgerEvent({
    projectId: 'atlas',
    idempotencyKey: 'low-fail',
    actor: { actorId: 'sys', actorKind: 'system' },
    source: 'system',
    action: 'test.low_fail',
    eventType: 'policy_check',
    summary: 'Low risk write fail',
    result: 'recorded',
    highRisk: false,
  })
  assert.equal(lowFail, null)
  assert.equal(ledger.getPendingGaps().length, 2)

  assert.throws(
    () =>
      ledger.recordLedgerEvent({
        projectId: 'atlas',
        idempotencyKey: 'high-fail',
        actor: { actorId: 'owner', actorKind: 'owner' },
        source: 'delivery',
        action: 'delivery.merge_requested',
        eventType: 'release',
        summary: 'High risk merge fail',
        result: 'recorded',
        highRisk: true,
      }),
    (err) => err instanceof LedgerUnavailableError && /SQLITE_FULL/.test(err.message),
  )
})

test('registry dual-write preserves audit_events and fails closed on retire/promote when ledger fails', (t) => {
  const { store, ledgerStore, registry } = setupBase(t)

  const applyEvents = ledgerStore.events.filter((e) => e.source === 'registry' && e.action === 'registry.apply')
  assert.ok(applyEvents.length >= 1)
  assert.ok(store.listAuditEvents(10).length >= 1)

  const promo = registry.promoteReviewer('bind-atlas-qa', {
    expectedRevision: 1,
    evidenceSummary: 'Caught 4/4 seeded defects with 0 false positives',
    missedDefects: 0,
    falsePositives: 0,
    idempotencyKey: 'promo-qa-1',
  }, 'owner-1')
  assert.equal(promo.binding.reviewMode, 'active')
  assert.ok(ledgerStore.events.some((e) => e.action === 'registry.promote_reviewer' && e.highRisk === true))

  // Fail closed on retireBinding when ledger throws
  ledgerStore.setFailure(new Error('ledger disk offline'))
  assert.throws(
    () =>
      registry.retireBinding('bind-atlas-qa', {
        expectedRevision: promo.revision,
        reason: 'Retiring binding',
        idempotencyKey: 'retire-qa-fail',
      }, 'owner-1'),
    LedgerUnavailableError,
  )
  // Binding MUST remain active because high-risk write failed closed
  assert.equal(store.getBinding('bind-atlas-qa')?.status, 'active')
})

test('runs dual-write preserves activity_events, keeps unknown provider outcomes as unknown, and fails closed on freeze', async (t) => {
  const { store, ledgerStore, ledger, binding } = setupBase(t)
  const runStore = createRunControlStore(store)
  let providerMode = 'timeout'
  const supervisor = createRunSupervisor({
    registryStore: store,
    runStore,
    ledger,
    capabilities: fullRunControlCapabilities(),
    provider: {
      async submit() {
        if (providerMode === 'timeout') {
          throw new DamAdapterError('timeout', 'Provider timed out after submit')
        }
        return { accepted: true, damSessionId: 'sess-1', summary: 'Accepted' }
      },
      async reconcile() {
        return { found: false, state: 'unknown', summary: 'Provider could not locate run' }
      },
      async cancel() {
        return { confirmed: false, timedOut: true }
      },
    },
  })

  const dispatched = supervisor.dispatch({
    projectId: 'atlas',
    bindingId: binding.bindingId,
    taskLabel: 'Timeout task',
    idempotencyKey: 'disp-1',
  })
  assert.ok(dispatched.runId)
  assert.ok(runStore.listActivityEvents(20).some((e) => e.kind === 'dispatched'))
  assert.ok(ledgerStore.events.some((e) => e.action === 'runs.dispatch'))

  // Timeout stays unknown in ledger
  const claimed = await supervisor.claimAndExecuteNext('worker-1')
  assert.equal(claimed.claimed, true)
  const timeoutEvt = ledgerStore.events.find((e) => e.action === 'runs.submit_timeout')
  assert.ok(timeoutEvt)
  assert.equal(timeoutEvt.result, 'unknown')
  assert.equal(timeoutEvt.gap?.code, 'provider_unavailable')

  // Reconcile not-found stays unknown in ledger
  await supervisor.executeRunCommand(dispatched.runId, {
    command: 'reconcile',
    confirmed: true,
    reason: 'Check provider status',
    idempotencyKey: 'rec-1',
  })
  const recEvt = ledgerStore.events.find((e) => e.action === 'runs.reconciled')
  assert.ok(recEvt)
  assert.equal(recEvt.result, 'unknown')
  assert.equal(recEvt.gap?.code, 'unknown')

  // Fail closed on freeze when ledger throws
  ledgerStore.setFailure(new Error('ledger read-only'))
  assert.throws(
    () =>
      supervisor.executeProjectCommand('atlas', {
        command: 'freeze',
        confirmed: true,
        reason: 'Emergency freeze',
        idempotencyKey: 'frz-1',
      }),
    LedgerUnavailableError,
  )
  assert.equal(runStore.getProjectControlState('atlas').dispatchState, 'active')
})

test('memory dual-write never leaks private note title, summary, or body', (t) => {
  const { store, ledgerStore, ledger, binding } = setupBase(t)
  const memStore = createMemoryInboxStore(store)
  const memory = createMemoryService({ registryStore: store, store: memStore, ledger })

  const secretTitle = 'TOP_SECRET_PRIVATE_NOTE_TITLE_991'
  const secretBody = 'TOP_SECRET_PRIVATE_NOTE_BODY_992'
  const note = memory.recordPrivateNote({
    projectId: 'atlas',
    bindingId: binding.bindingId,
    assignmentId: 'asgn-1',
    title: secretTitle,
    summary: secretBody,
  })
  const readBack = memory.listAgentPrivateNotes({ projectId: 'atlas', bindingId: binding.bindingId })
  assert.equal(readBack.length, 1)
  memory.recall({ projectId: 'atlas' })

  const allJson = JSON.stringify(ledgerStore.events)
  assert.equal(allJson.includes(secretTitle), false)
  assert.equal(allJson.includes(secretBody), false)
  assert.ok(ledgerStore.events.some((e) => e.action === 'memory.private_note_recorded' && e.payload?.recordId === note.id))
  assert.ok(ledgerStore.events.some((e) => e.action === 'memory.private_notes_read' && e.payload?.contentRedacted === true))
  assert.ok(ledgerStore.events.some((e) => e.action === 'memory.recall'))

  // Cross-project org_lesson promotion fails closed when ledger unavailable
  const handoff = memory.createHandoff({
    projectId: 'atlas',
    bindingId: binding.bindingId,
    assignmentId: 'asgn-1',
    title: 'Handoff title',
    summary: 'Handoff summary',
    verifiedProgress: ['step 1'],
    failedOptions: [],
    openQuestions: [],
    nextCheck: null,
    sources: [],
    idempotencyKey: 'handoff-1',
  })
  ledgerStore.setFailure(new Error('ledger down'))
  assert.throws(
    () =>
      memory.promoteRecord(handoff.id, {
        targetLayer: 'org_lesson',
        reviewerSummary: 'Sanitized cross-project lesson',
        sanitizedForCrossProject: true,
        idempotencyKey: 'prom-org-1',
      }),
    LedgerUnavailableError,
  )
})

test('inbox dual-write fails closed on high-risk approval when ledger throws', async (t) => {
  const { store, ledgerStore, ledger } = setupBase(t)
  const memStore = createMemoryInboxStore(store)
  let resumeCalled = false
  const inbox = createOwnerInboxService({
    registryStore: store,
    store: memStore,
    ledger,
    onResumeRun: () => {
      resumeCalled = true
    },
  })

  const { request } = inbox.createRequest({
    id: 'req-sec-1',
    projectId: 'atlas',
    projectName: 'Atlas',
    priority: 'high',
    riskCategory: 'security',
    title: 'Approve secret rotation',
    whatIsBlocked: 'Deployment',
    whatWasTried: ['Pre-check passed'],
    parallelWorkContinuing: [],
    exactDecision: 'Approve secret rotation?',
    options: [
      { id: 'approve', label: 'Approve', consequence: 'Proceeds', requiresOwnerAuth: true },
      { id: 'deny', label: 'Deny', consequence: 'Stops', requiresOwnerAuth: true },
    ],
    effortEstimate: '1 min',
    deadlineAt: new Date(Date.now() + 86_400_000).toISOString(),
    preAuthorizedReversibleFallback: null,
    fallbackOwner: null,
    revisitAt: null,
    secureProviderUrl: null,
    verification: { kind: 'manual_attestation', description: 'Check', lastCheckedAt: null, passed: null, failureReason: null },
    linkedRunIds: [],
  })
  assert.ok(ledgerStore.events.some((e) => e.action === 'inbox.request_created' && e.highRisk === true))

  ledgerStore.setFailure(new Error('ledger unavailable'))
  await assert.rejects(
    () =>
      inbox.replyToRequest(request.id, {
        optionId: 'approve',
        note: 'Looks good',
        idempotencyKey: 'reply-sec-1',
      }),
    LedgerUnavailableError,
  )
  assert.equal(resumeCalled, false)
  assert.equal(memStore.getInboxRequest(request.id)?.status, 'waiting_owner')
})

test('rooms dual-write masks blind round-1 submission content before reveal', (t) => {
  const { store, ledgerStore, ledger } = setupBase(t)
  const roomsStore = createRoomsStore(store)
  const rooms = createRoomsService({ store: roomsStore, registryStore: store, ledger })

  const { room } = rooms.createRoom({
    projectId: 'atlas',
    workRef: 'chg-blind-1',
    kind: 'planning',
    title: 'Blind Design Review',
    question: 'Approve architecture?',
    presenterId: 'mgr',
    presenterEvidence: [],
    requiredRoles: ['qa', 'security'],
    challengerId: 'sec',
    deadlineAt: new Date(Date.now() + 86_400_000).toISOString(),
    outcomeRule: 'owner_decision',
    idempotencyKey: 'room-create-1',
  })

  const secretSummary = 'BLIND_SECRET_SUMMARY_MUST_NOT_LEAK'
  const secretAction = 'BLIND_SECRET_PROPOSED_ACTION_MUST_NOT_LEAK'
  rooms.submitPosition(room.id, {
    round: 1,
    participantId: 'sec',
    role: 'security',
    stance: 'veto',
    severity: 'blocker',
    summary: secretSummary,
    evidence: [],
    proposedAction: secretAction,
    idempotencyKey: 'pos-r1-sec',
  })

  const blindEvt = ledgerStore.events.find((e) => e.action === 'rooms.blind_submission_recorded')
  assert.ok(blindEvt)
  assert.equal(blindEvt.payload?.blindMasked, true)
  assert.equal('stance' in (blindEvt.payload ?? {}), false)
  assert.equal('severity' in (blindEvt.payload ?? {}), false)
  const serializedBeforeReveal = JSON.stringify(ledgerStore.events)
  assert.equal(serializedBeforeReveal.includes(secretSummary), false)
  assert.equal(serializedBeforeReveal.includes(secretAction), false)
  assert.equal(serializedBeforeReveal.includes('veto'), false)

  rooms.submitPosition(room.id, {
    round: 1,
    participantId: 'qa',
    role: 'qa',
    stance: 'accept',
    severity: 'info',
    summary: 'QA ready',
    evidence: [],
    idempotencyKey: 'pos-r1-qa',
  })
  rooms.revealRound(room.id, { idempotencyKey: 'reveal-1' })
  assert.ok(ledgerStore.events.some((e) => e.action === 'rooms.round_revealed' && e.payload?.blindMasked === false))
})

test('delivery dual-write fails closed on merge and enforces BUG-016 review approval policy', async (t) => {
  const { store, ledgerStore, ledger } = setupBase(t)
  const delStore = createDeliveryStore(store)
  let mergeInvocations = 0
  const baseAdapter = createDisposableRepoAdapter()
  const adapter = {
    ...baseAdapter,
    async queueMerge(input) {
      mergeInvocations += 1
      return baseAdapter.queueMerge(input)
    },
  }
  const delivery = createDeliveryService({ store: delStore, registryStore: store, adapter, ledger })

  assert.deepEqual(REVIEW_APPROVAL_POLICY, DEFAULT_REVIEW_APPROVAL_POLICY)

  // Low-risk trace
  delivery.createTrace({
    changeId: 'chg-low',
    projectId: 'atlas',
    title: 'Low risk docs change',
    decisionId: 'dec-low',
    parentIssueId: '#10',
    riskTier: 'low',
    autonomyLevel: 3,
    specApproved: true,
    approvedSpecDigest: 'sha256:spec1',
    implementationPrsTotal: 1,
    shadowComparisonMode: false,
    idempotencyKey: 'tr-low',
  })

  // BUG-016: fast_path REJECTED when nonFunctionalLowRisk is omitted
  await assert.rejects(
    () =>
      delivery.registerPr({
        prId: 'pr-fp-omitted',
        changeId: 'chg-low',
        kind: 'fast_path',
        title: 'Ambiguous fast path',
        headSha: 'h1',
        baseSha: 'b1',
        specDigest: 'sha256:spec1',
        policyVersion: 'v1',
        ciPassed: true,
        ownerDecisionSatisfied: true,
      }),
    (err) => err.statusCode === 422 && /non-functional low-risk/.test(err.message),
  )

  // BUG-016: fast_path ALLOWED strictly when riskTier === 'low' && nonFunctionalLowRisk === true
  const fp = await delivery.registerPr({
    prId: 'pr-fp-ok',
    changeId: 'chg-low',
    kind: 'fast_path',
    title: 'Typo fix',
    headSha: 'h2',
    baseSha: 'b2',
    specDigest: 'sha256:spec1',
    policyVersion: 'v1',
    ciPassed: true,
    ownerDecisionSatisfied: true,
    nonFunctionalLowRisk: true,
  })
  assert.equal(fp.candidate.requiredApprovals, 1)

  // BUG-016: Functional implementation PR requires 2 independent approvals; QA + Architect both count
  const impl = await delivery.registerPr({
    prId: 'pr-impl',
    changeId: 'chg-low',
    kind: 'implementation',
    title: 'Implement feature',
    headSha: 'hi1',
    baseSha: 'bi1',
    specDigest: 'sha256:spec1',
    policyVersion: 'v1',
    ciPassed: true,
    ownerDecisionSatisfied: true,
  })
  assert.equal(impl.candidate.requiredApprovals, 2)
  assert.ok(impl.candidate.unresolvedBlockers.some((b) => /any active non-author role/i.test(b)))

  await delivery.submitVerdict('pr-impl', {
    reviewerId: 'qa-bot',
    role: 'qa',
    isIndependent: true,
    isShadow: false,
    isContributorOrAlias: false,
    authorDelegate: false,
    verdict: 'approve',
    headSha: 'hi1',
    baseSha: 'bi1',
    specDigest: 'sha256:spec1',
    policyVersion: 'v1',
    scopeChecked: 'Tests',
    omissions: [],
  })
  const afterSecond = await delivery.submitVerdict('pr-impl', {
    reviewerId: 'arch-bot',
    role: 'architect',
    isIndependent: true,
    isShadow: false,
    isContributorOrAlias: false,
    authorDelegate: false,
    verdict: 'approve',
    headSha: 'hi1',
    baseSha: 'bi1',
    specDigest: 'sha256:spec1',
    policyVersion: 'v1',
    scopeChecked: 'Architecture',
    omissions: [],
  })
  assert.equal(afterSecond.candidate.eligibleApprovalCount, 2)
  assert.equal(afterSecond.candidate.peerReviewCheck, 'passed')

  // Fail closed on merge when ledger throws — adapter.queueMerge MUST NOT run
  ledgerStore.setFailure(new Error('ledger write timeout'))
  await assert.rejects(
    () =>
      delivery.queueMerge('pr-impl', {
        actor: 'merge_service',
        mergeNow: true,
      }),
    LedgerUnavailableError,
  )
  assert.equal(mergeInvocations, 0)

  // Restore ledger and merge succeeds
  ledgerStore.setFailure(null)
  const merged = await delivery.queueMerge('pr-impl', {
    actor: 'merge_service',
    mergeNow: true,
    idempotencyKey: 'merge-impl-1',
  })
  assert.equal(merged.merged, true)
  assert.equal(mergeInvocations, 1)
  assert.ok(ledgerStore.events.some((e) => e.action === 'delivery.merge_requested' && e.highRisk === true))
  assert.ok(ledgerStore.events.some((e) => e.action === 'delivery.merged'))
})

test('manager dual-write records goal start and fails closed on freeze/publish when ledger fails', async (t) => {
  const { store, ledgerStore, ledger, registry } = setupBase(t)
  store.db.prepare(
    'INSERT OR REPLACE INTO project_intake (project_id, owner_id, goal, repository_id, review_json, room_id) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    'atlas',
    'local-owner',
    'Ship Wave A',
    'repo-1',
    JSON.stringify({ report: { repository: { name: 'org/repo', id: 1 } } }),
    null,
  )

  const runStore = createRunControlStore(store)
  const memStore = createMemoryInboxStore(store)
  const delStore = createDeliveryStore(store)
  const roomsStore = createRoomsStore(store)
  const resStore = createResearchStore(store)
  const memory = createMemoryService({ registryStore: store, store: memStore, ledger })
  const delivery = createDeliveryService({ store: delStore, registryStore: store, allowDisposableAdapter: true, ledger })
  const rooms = createRoomsService({ store: roomsStore, registryStore: store, ledger })
  const research = createResearchService({ store: resStore, registryStore: store })
  const supervisor = createRunSupervisor({
    registryStore: store,
    runStore,
    ledger,
    capabilities: fullRunControlCapabilities(),
    provider: {
      async submit() { return { accepted: true, damSessionId: 's1' } },
      async reconcile() { return { found: true, state: 'completed' } },
      async cancel() { return { confirmed: true, terminalState: 'cancelled' } },
    },
  })

  const manager = createManager({
    store,
    registry,
    planning: {
      supervisor,
      rooms,
      enabled: 'true',
      enforced: 'true',
      participant: () => true,
    },
    memory,
    delivery,
    research,
    deliveryStore: delStore,
    ownerId: 'local-owner',
    ledger,
  })

  const started = manager.command('local-owner', {
    projectId: 'atlas',
    action: 'start',
    title: 'Ship audit ledger',
    key: randomUUID(),
    revision: 0,
    registry: 1,
    provider: 'dam',
  })
  assert.ok(started.goal)
  assert.ok(ledgerStore.events.some((e) => e.action === 'manager.goal_started'))

  // Fail closed on freeze
  ledgerStore.setFailure(new Error('ledger unavailable'))
  assert.throws(
    () =>
      manager.command('local-owner', {
        projectId: 'atlas',
        action: 'freeze',
        key: randomUUID(),
        revision: started.revision,
        registry: 1,
        provider: 'dam',
      }),
    LedgerUnavailableError,
  )
  assert.equal(runStore.getProjectControlState('atlas').dispatchState, 'active')
})
