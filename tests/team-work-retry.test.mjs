import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openRegistryStore } from '../server/store/sqlite-store.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createRoomsStore } from '../server/store/rooms-store.ts'
import { createRoomsService } from '../server/rooms/service.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import {
  createRunSupervisor,
  fullRunControlCapabilities,
} from '../server/runs/supervisor.ts'
import { completeTeamWork, teamAction } from '../server/onboarding/work.ts'

function createHarness(options = {}) {
  const store = openRegistryStore({ dbPath: ':memory:' })
  const agents = [
    {
      damAgentId: 'agent-spec',
      name: 'Spec Agent',
      source: 'dam',
      disabled: false,
      overBudget: false,
      lastSeenAt: '2026-12-23T00:00:00.000Z',
    },
    {
      damAgentId: 'agent-build',
      name: 'Build Agent',
      source: 'dam',
      disabled: false,
      overBudget: false,
      lastSeenAt: '2026-12-23T00:00:00.000Z',
    },
    {
      damAgentId: 'agent-review',
      name: 'Review Agent',
      source: 'dam',
      disabled: false,
      overBudget: false,
      lastSeenAt: '2026-12-23T00:00:00.000Z',
    },
  ]
  const registry = createRegistryService({
    store,
    getDiscoveredAgents: () => agents,
  })
  const inboxStore = createMemoryInboxStore(store)
  const rooms = createRoomsService({
    registryStore: store,
    store: createRoomsStore(store),
    inboxStore,
    isOwnerAuthorizedForProject: () => true,
  })
  const runStore = createRunControlStore(store)
  const submits = []
  const sessionByRun = new Map()
  const reconcileOutcomes = new Map()
  const submitBehaviors = new Map()

  const supervisor = createRunSupervisor({
    registryStore: store,
    runStore,
    inboxStore,
    capabilities: fullRunControlCapabilities(),
    onTeamResult: (run, context, text) =>
      completeTeamWork(store, rooms, 'local-owner', run, context, text, inboxStore),
    provider: {
      async submit(input) {
        submits.push(input)
        const behavior = submitBehaviors.get(submits.length)
        if (behavior === 'fail') {
          throw new Error('provider transient failure')
        }
        const damSessionId = 's' + submits.length
        sessionByRun.set(input.runId, damSessionId)
        return {
          accepted: true,
          damSessionId,
          usage: { tokensUsed: 10, costMicros: 100, zeroCostModel: false },
          summary: 'ok',
        }
      },
      async cancel() {
        return { confirmed: true, terminalState: 'cancelled', summary: 'cancelled' }
      },
      async reconcile({ runId, damSessionId }) {
        const custom = reconcileOutcomes.get(runId) ?? reconcileOutcomes.get(damSessionId)
        if (custom) return { damSessionId, ...custom }
        return {
          found: true,
          damSessionId,
          state: 'completed',
          finalText: 'Completed output for ' + damSessionId,
        }
      },
      async getUsage() {
        return { costMicros: 0, tokensUsed: 0, zeroCostModel: true }
      },
    },
  })

  const baseSnap = registry.getSnapshot()
  const projectId = 'proj-retry'
  const profileBase = {
    revision: 1,
    preset: 'balanced',
    personality: {
      version: '1.0.0',
      voice: 'Direct and clear',
      values: ['correctness'],
      workingStyle: 'Incremental',
      reviewLens: 'Check edge cases',
      escalationCues: ['security'],
    },
    skills: [],
    maxConcurrentRuns: options.maxConcurrentRuns ?? 2,
    reservedReviewPercent: 0,
  }
  const profiles = [
    { ...profileBase, id: 'prof-spec', name: 'Architect', defaultRole: 'architect' },
    { ...profileBase, id: 'prof-build', name: 'Builder', defaultRole: 'backend' },
    { ...profileBase, id: 'prof-review', name: 'Reviewer', defaultRole: 'qa' },
  ]
  const projects = [
    {
      id: projectId,
      name: 'Retry Project',
      revision: 1,
      autonomyLevel: 2,
      riskTier: 'medium',
      limits: {
        maxSpendUsd: 50,
        maxTokens: 100000,
        maxConcurrentRuns: 4,
        requiredEvidence: ['unit_tests'],
        allowedActions: ['plan', 'implement', 'review'],
      },
      credentialRefs: [
        {
          id: 'cred-retry-dam',
          kind: 'dam_connection',
          providerRef: 'dam://conn/retry',
          scope: 'write:retry',
        },
      ],
    },
  ]
  const bindings = [
    {
      bindingId: 'bind-spec',
      projectId,
      profileId: 'prof-spec',
      damAgentId: 'agent-spec',
      role: 'architect',
      reviewMode: 'active',
      status: 'active',
      pinnedRevision: 1,
      retiredAt: null,
      retirementReason: null,
      flavour: {
        id: 'flv-spec',
        label: 'Spec',
        version: '1.0.0',
        instructionsSummary: 'Draft specs',
        additionalEvidence: [],
      },
      isolation: {
        boundaryId: 'env-spec-01',
        credentialBoundary: 'isolated',
        workspaceType: 'container',
        verified: true,
        proof: 'isolated-proof-spec',
      },
    },
    {
      bindingId: 'bind-build',
      projectId,
      profileId: 'prof-build',
      damAgentId: 'agent-build',
      role: 'backend',
      reviewMode: 'active',
      status: 'active',
      pinnedRevision: 1,
      retiredAt: null,
      retirementReason: null,
      flavour: {
        id: 'flv-build',
        label: 'Build',
        version: '1.0.0',
        instructionsSummary: 'Build prototypes',
        additionalEvidence: [],
      },
      isolation: {
        boundaryId: 'env-build-01',
        credentialBoundary: 'isolated',
        workspaceType: 'container',
        verified: true,
        proof: 'isolated-proof-build',
      },
    },
    {
      bindingId: 'bind-review',
      projectId,
      profileId: 'prof-review',
      damAgentId: 'agent-review',
      role: 'qa',
      reviewMode: 'active',
      status: 'active',
      pinnedRevision: 1,
      retiredAt: null,
      retirementReason: null,
      flavour: {
        id: 'flv-review',
        label: 'Review',
        version: '1.0.0',
        instructionsSummary: 'Review patches',
        additionalEvidence: [],
      },
      isolation: {
        boundaryId: 'env-review-01',
        credentialBoundary: 'isolated',
        workspaceType: 'container',
        verified: true,
        proof: 'isolated-proof-review',
      },
    },
  ]
  const plan = registry.plan({
    baseRevision: baseSnap.revision,
    reason: 'Setup retry test fixture',
    idempotencyKey: 'plan-' + randomUUID(),
    profiles,
    projects,
    bindings,
  })
  assert.equal(plan.canApply, true, JSON.stringify(plan.violations))
  registry.apply({
    expectedRevision: baseSnap.revision,
    reason: 'Setup retry test fixture',
    idempotencyKey: 'apply-' + randomUUID(),
    profiles,
    projects,
    bindings,
  })

  const planning = {
    supervisor,
    rooms,
    enabled: true,
    enforced: true,
    participant: (b) => b,
  }

  // Create an accepted planning room so teamAction accepts spec/prototype/review dispatches.
  const { room } = rooms.createRoom(
    {
      kind: 'planning',
      projectId,
      title: 'Retry test planning room',
      question: 'Add idempotent webhook retries',
      workRef: 'pitch-retry-1',
      presenterId: 'bind-spec',
      presenterEvidence: [{ label: 'Incident brief', kind: 'research', uri: null }],
      requiredRoles: ['architect', 'backend', 'qa'],
      challengerId: 'bind-review',
      deadlineAt: new Date(Date.now() + 86400_000).toISOString(),
      outcomeRule: 'owner_decision',
      idempotencyKey: 'room-' + randomUUID(),
    },
    'local-owner',
  )
  rooms.submitPosition(
    room.id,
    {
      participantId: 'bind-spec',
      role: 'architect',
      round: 1,
      stance: 'accept',
      severity: 'info',
      summary: 'Spec first',
      proposedAction: 'Draft spec',
      evidence: [],
      idempotencyKey: 'pos-1',
    },
    'local-owner',
  )
  rooms.submitPosition(
    room.id,
    {
      participantId: 'bind-build',
      role: 'backend',
      round: 1,
      stance: 'accept',
      severity: 'info',
      summary: 'Build second',
      proposedAction: 'Implement',
      evidence: [],
      idempotencyKey: 'pos-2',
    },
    'local-owner',
  )
  rooms.submitPosition(
    room.id,
    {
      participantId: 'bind-review',
      role: 'qa',
      round: 1,
      stance: 'accept',
      severity: 'info',
      summary: 'Review third',
      proposedAction: 'Review',
      evidence: [],
      idempotencyKey: 'pos-3',
    },
    'local-owner',
  )
  rooms.revealRound(room.id, { round: 1, idempotencyKey: 'reveal-1' }, 'local-owner')
  rooms.recordDecision(
    room.id,
    {
      outcome: 'accept',
      rationale: 'Proceed with spec, prototype, and independent review',
      dissent: [],
      actionItems: [],
      idempotencyKey: 'dec-1',
    },
    'local-owner',
  )

  return {
    store,
    registry,
    inboxStore,
    rooms,
    runStore,
    supervisor,
    planning,
    projectId,
    roomId: room.id,
    submits,
    reconcileOutcomes,
    submitBehaviors,
  }
}

function getStatus(h) {
  return teamAction(
    h.store,
    h.planning,
    undefined,
    h.registry.getSnapshot(),
    'local-owner',
    h.projectId,
    null,
    { action: 'status', roomId: h.roomId },
  )
}

function dispatchStage(h, stage, binding, source) {
  return teamAction(
    h.store,
    h.planning,
    undefined,
    h.registry.getSnapshot(),
    'local-owner',
    h.projectId,
    null,
    {
      action: stage,
      roomId: h.roomId,
      binding,
      source,
      revision: h.registry.getSnapshot().revision,
      spend: 1,
      tokens: 100,
      key: randomUUID(),
    },
  )
}

test('Run Control retry of failed spec run links back to team_work on completion and enables approval', async (t) => {
  const h = createHarness()
  t.after(() => h.store.close())

  // 1. Dispatch spec run and fail it on submit.
  const first = dispatchStage(h, 'spec', 'bind-spec')
  h.submitBehaviors.set(1, 'fail')
  await h.supervisor.claimAndExecuteNext('worker-1')

  const origRun = h.runStore.getRun(first.runId)
  assert.equal(origRun.state, 'failed')
  assert.equal(getStatus(h).jobs[0].run_id, first.runId)
  assert.equal(getStatus(h).jobs[0].state, 'failed')
  assert.equal(getStatus(h).jobs[0].output, null)

  // 2. Retry from Run Control (normal dispatch without planning arg).
  const retryKey = randomUUID()
  const retry = h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: origRun.bindingId,
      taskLabel: origRun.taskLabel,
      room: origRun.room,
      isReviewTask: origRun.isReviewTask,
      estimatedSpendUsd: 1,
      estimatedTokens: 100,
      idempotencyKey: retryKey,
    },
    'local-owner',
  )
  assert.equal(retry.accepted, true)
  assert.notEqual(retry.runId, first.runId)

  // Claim and submit the retry; provider receives clean planning context without retryOfRunId.
  await h.supervisor.claimAndExecuteNext('worker-1')
  const retrySubmit = h.submits.at(-1)
  assert.equal(retrySubmit.runId, retry.runId)
  assert.equal(retrySubmit.planning?.stage, 'spec')
  assert.equal(retrySubmit.planning?.roomId, h.roomId)
  assert.equal('retryOfRunId' in (retrySubmit.planning ?? {}), false)

  // Reconcile the completed retry.
  h.reconcileOutcomes.set(retrySubmit.damSessionId ?? 's2', {
    found: true,
    state: 'completed',
    finalText: '# Retry Spec\nAcceptance test passes.',
  })
  await h.supervisor.reconcileRunInternal(retry.runId)

  // Room team_work row now points to the completed retry with output and memory handoff.
  const status = getStatus(h)
  assert.equal(status.jobs.length, 1)
  assert.equal(status.jobs[0].run_id, retry.runId)
  assert.equal(status.jobs[0].state, 'completed')
  assert.equal(status.jobs[0].output, '# Retry Spec\nAcceptance test passes.\n')

  const mem = h.inboxStore.listMemoryRecords().find((m) => m.id === `mem-work-${retry.runId}`)
  assert.ok(mem, 'expected assignment handoff memory record for retried run')

  // Idempotency replay of the retry dispatch still succeeds as noOp after completion.
  const replay = h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: origRun.bindingId,
      taskLabel: origRun.taskLabel,
      room: origRun.room,
      isReviewTask: origRun.isReviewTask,
      estimatedSpendUsd: 1,
      estimatedTokens: 100,
      idempotencyKey: retryKey,
    },
    'local-owner',
  )
  assert.equal(replay.noOp, true)
  assert.equal(replay.runId, retry.runId)

  // Owner can approve the completed retried spec.
  const approved = teamAction(
    h.store,
    h.planning,
    undefined,
    h.registry.getSnapshot(),
    'local-owner',
    h.projectId,
    null,
    { action: 'approve', roomId: h.roomId, source: retry.runId },
  )
  assert.equal(approved.ok, true)
})

test('Chained retries and manual owner reconcile preserve prototype source_run and update team_work', async (t) => {
  const h = createHarness()
  t.after(() => h.store.close())

  // Complete and approve a spec first.
  const spec = dispatchStage(h, 'spec', 'bind-spec')
  await h.supervisor.claimAndExecuteNext('worker-1')
  h.reconcileOutcomes.set('s1', { found: true, state: 'completed', finalText: '# Spec' })
  await h.supervisor.reconcileRunInternal(spec.runId)
  teamAction(
    h.store,
    h.planning,
    undefined,
    h.registry.getSnapshot(),
    'local-owner',
    h.projectId,
    null,
    { action: 'approve', roomId: h.roomId, source: spec.runId },
  )

  // Dispatch prototype run -> fails.
  const proto1 = dispatchStage(h, 'prototype', 'bind-build', spec.runId)
  h.submitBehaviors.set(2, 'fail')
  await h.supervisor.claimAndExecuteNext('worker-1')
  const origProto = h.runStore.getRun(proto1.runId)
  assert.equal(origProto.state, 'failed')

  // Retry #1 -> also fails.
  const proto2 = h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: origProto.bindingId,
      taskLabel: origProto.taskLabel,
      room: origProto.room,
      isReviewTask: origProto.isReviewTask,
      idempotencyKey: randomUUID(),
    },
    'local-owner',
  )
  h.submitBehaviors.set(3, 'fail')
  await h.supervisor.claimAndExecuteNext('worker-1')
  assert.equal(h.runStore.getRun(proto2.runId).state, 'failed')

  // Retry #2 -> succeeds and completes via manual executeRunCommand('reconcile').
  const proto3 = h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: origProto.bindingId,
      taskLabel: origProto.taskLabel,
      room: origProto.room,
      isReviewTask: origProto.isReviewTask,
      idempotencyKey: randomUUID(),
    },
    'local-owner',
  )
  await h.supervisor.claimAndExecuteNext('worker-1')
  h.reconcileOutcomes.set('s4', {
    found: true,
    state: 'completed',
    finalText: 'diff --git a/a.js b/a.js\n+export const ok = true',
  })
  await h.supervisor.executeRunCommand(
    proto3.runId,
    { command: 'reconcile', reason: 'Check retry result', idempotencyKey: randomUUID() },
    'local-owner',
  )

  const protoJob = getStatus(h).jobs.find((j) => j.stage === 'prototype')
  assert.equal(protoJob.run_id, proto3.runId)
  assert.equal(protoJob.state, 'completed')
  assert.equal(protoJob.source_run, spec.runId)
  assert.ok(protoJob.output.includes('export const ok = true'))
})

test('Review retry enforces reviewer independence and updates agent/profile when reassigned', async (t) => {
  const h = createHarness()
  t.after(() => h.store.close())

  // Complete spec -> approve -> complete prototype by bind-build.
  const spec = dispatchStage(h, 'spec', 'bind-spec')
  await h.supervisor.claimAndExecuteNext('worker-1')
  h.reconcileOutcomes.set('s1', { found: true, state: 'completed', finalText: '# Spec' })
  await h.supervisor.reconcileRunInternal(spec.runId)
  teamAction(
    h.store,
    h.planning,
    undefined,
    h.registry.getSnapshot(),
    'local-owner',
    h.projectId,
    null,
    { action: 'approve', roomId: h.roomId, source: spec.runId },
  )
  const proto = dispatchStage(h, 'prototype', 'bind-build', spec.runId)
  await h.supervisor.claimAndExecuteNext('worker-1')
  h.reconcileOutcomes.set('s2', { found: true, state: 'completed', finalText: 'diff --git a/x b/x' })
  await h.supervisor.reconcileRunInternal(proto.runId)

  // Dispatch review by bind-review -> fails.
  const rev1 = dispatchStage(h, 'review', 'bind-review', proto.runId)
  h.submitBehaviors.set(3, 'fail')
  await h.supervisor.claimAndExecuteNext('worker-1')
  const origRev = h.runStore.getRun(rev1.runId)
  assert.equal(origRev.state, 'failed')

  // Attempting to retry review as the prototype author must NOT link to team_work.
  const selfRetry = h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: 'bind-build',
      taskLabel: origRev.taskLabel,
      room: origRev.room,
      isReviewTask: origRev.isReviewTask,
      idempotencyKey: randomUUID(),
    },
    'local-owner',
  )
  await h.supervisor.claimAndExecuteNext('worker-1')
  h.reconcileOutcomes.set('s4', { found: true, state: 'completed', finalText: 'self review' })
  await h.supervisor.reconcileRunInternal(selfRetry.runId)

  assert.equal(getStatus(h).jobs.find((j) => j.stage === 'review').run_id, rev1.runId)
  assert.equal(getStatus(h).jobs.find((j) => j.stage === 'review').output, null)

  // Retrying review as independent architect (bind-spec) links and updates agent/profile.
  const validRetry = h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: 'bind-spec',
      taskLabel: origRev.taskLabel,
      room: origRev.room,
      isReviewTask: origRev.isReviewTask,
      idempotencyKey: randomUUID(),
    },
    'local-owner',
  )
  await h.supervisor.claimAndExecuteNext('worker-1')
  h.reconcileOutcomes.set('s5', { found: true, state: 'completed', finalText: 'LGTM with 1 minor note' })
  await h.supervisor.reconcileRunInternal(validRetry.runId)

  const revJob = getStatus(h).jobs.find((j) => j.stage === 'review')
  assert.equal(revJob.run_id, validRetry.runId)
  assert.equal(revJob.agent_id, 'agent-spec')
  assert.equal(revJob.profile_id, 'prof-spec')
  assert.equal(revJob.source_run, proto.runId)
  assert.equal(revJob.output, 'LGTM with 1 minor note\n')
})

test('Concurrent retries let first winner update team_work; unrelated dispatch and secret output stay safe', async (t) => {
  const h = createHarness()
  t.after(() => h.store.close())

  const spec = dispatchStage(h, 'spec', 'bind-spec')
  h.submitBehaviors.set(1, 'fail')
  await h.supervisor.claimAndExecuteNext('worker-1')
  const orig = h.runStore.getRun(spec.runId)

  // Unrelated dispatch with different taskLabel must not link.
  const unrelated = h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: orig.bindingId,
      taskLabel: 'unrelated housekeeping task',
      room: orig.room,
      isReviewTask: orig.isReviewTask,
      idempotencyKey: randomUUID(),
    },
    'local-owner',
  )
  await h.supervisor.claimAndExecuteNext('worker-1')
  await h.supervisor.reconcileRunInternal(unrelated.runId)
  assert.equal(getStatus(h).jobs[0].run_id, spec.runId)
  assert.equal(getStatus(h).jobs[0].output, null)

  // Two retries dispatched before either finishes.
  const retryA = h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: orig.bindingId,
      taskLabel: orig.taskLabel,
      room: orig.room,
      isReviewTask: orig.isReviewTask,
      idempotencyKey: randomUUID(),
    },
    'local-owner',
  )
  const retryB = h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: orig.bindingId,
      taskLabel: orig.taskLabel,
      room: orig.room,
      isReviewTask: orig.isReviewTask,
      idempotencyKey: randomUUID(),
    },
    'local-owner',
  )
  await h.supervisor.claimAndExecuteNext('worker-1')
  await h.supervisor.claimAndExecuteNext('worker-1')

  // First retry finishes -> wins.
  h.reconcileOutcomes.set(retryA.runId, { found: true, state: 'completed', finalText: 'Winner output' })
  await h.supervisor.reconcileRunInternal(retryA.runId)
  // Second retry finishes -> must not overwrite winner.
  h.reconcileOutcomes.set(retryB.runId, { found: true, state: 'completed', finalText: 'Late output' })
  await h.supervisor.reconcileRunInternal(retryB.runId)

  const job = getStatus(h).jobs[0]
  assert.equal(job.run_id, retryA.runId)
  assert.equal(job.output, 'Winner output\n')

  // Unsafe output test on a fresh failed review/spec.
  const spec2 = dispatchStage(h, 'spec', 'bind-spec')
  h.submitBehaviors.set(5, 'fail')
  await h.supervisor.claimAndExecuteNext('worker-1')
  const orig2 = h.runStore.getRun(spec2.runId)
  const secretRetry = h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: orig2.bindingId,
      taskLabel: orig2.taskLabel,
      room: orig2.room,
      isReviewTask: orig2.isReviewTask,
      idempotencyKey: randomUUID(),
    },
    'local-owner',
  )
  await h.supervisor.claimAndExecuteNext('worker-1')
  h.reconcileOutcomes.set(secretRetry.runId, {
    found: true,
    state: 'completed',
    finalText: 'api_key=super_secret_should_not_persist',
  })
  await h.supervisor.reconcileRunInternal(secretRetry.runId)

  const job2 = getStatus(h).jobs[1]
  assert.equal(job2.run_id, secretRetry.runId)
  assert.equal(job2.output, null)
  assert.equal(
    h.inboxStore.listMemoryRecords().some((m) => m.id === `mem-work-${secretRetry.runId}`),
    false,
  )
})

test('Run Control retry queues gracefully when agent is at capacity', async (t) => {
  const h = createHarness({ maxConcurrentRuns: 1 })
  t.after(() => h.store.close())

  const spec = dispatchStage(h, 'spec', 'bind-spec')
  h.submitBehaviors.set(1, 'fail')
  await h.supervisor.claimAndExecuteNext('worker-1')
  const orig = h.runStore.getRun(spec.runId)

  // Occupy the single profile slot with another active run.
  h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: 'bind-spec',
      taskLabel: 'blocking task',
      room: 'design',
      isReviewTask: false,
      idempotencyKey: randomUUID(),
    },
    'local-owner',
  )
  await h.supervisor.claimAndExecuteNext('worker-1')

  // Retry must queue rather than throwing 422.
  const queuedRetry = h.supervisor.dispatch(
    {
      projectId: h.projectId,
      bindingId: orig.bindingId,
      taskLabel: orig.taskLabel,
      room: orig.room,
      isReviewTask: orig.isReviewTask,
      idempotencyKey: randomUUID(),
    },
    'local-owner',
  )
  assert.equal(queuedRetry.accepted, true)
  assert.equal(queuedRetry.state, 'queued')
  const outbox = h.runStore.getOutboxForRun(queuedRetry.runId, 'submit_run')
  assert.equal(outbox?.payload.retryOfRunId, spec.runId)
  assert.equal(outbox?.payload.planning?.stage, 'spec')
})
