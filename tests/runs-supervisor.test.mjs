import assert from 'node:assert/strict'
import test from 'node:test'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createMcpHandoffService } from '../server/mcp/handoff-service.ts'
import { createRegistryService } from '../server/registry/service.ts'
import {
  createRunSupervisor,
  fullRunControlCapabilities,
  observerOnlyCapabilities,
} from '../server/runs/supervisor.ts'
import {
  RunControlConflictError,
  RunControlForbiddenError,
  RunControlPolicyError,
} from '../server/runs/validation.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

function createFakeProvider(overrides = {}) {
  const submits = []
  const cancels = []
  const reconciles = []
  let seq = 0
  const provider = {
    async submit(input) {
      submits.push(input)
      if (overrides.submit) return overrides.submit(input, submits.length)
      seq += 1
      return {
        accepted: true,
        damSessionId: `sess-fake-${seq}`,
        usage: { costMicros: 500_000, tokensUsed: 10_000, zeroCostModel: false },
        summary: 'Submitted cleanly',
      }
    },
    async cancel(input) {
      cancels.push(input)
      if (overrides.cancel) return overrides.cancel(input, cancels.length)
      return {
        confirmed: true,
        terminalState: 'cancelled',
        summary: 'Provider confirmed cancel',
      }
    },
    async reconcile(input) {
      reconciles.push(input)
      if (overrides.reconcile) return overrides.reconcile(input, reconciles.length)
      return {
        found: true,
        damSessionId: input.damSessionId ?? 'sess-recovered-1',
        state: 'running',
        summary: 'Recovered active session',
      }
    },
    async getUsage(input) {
      if (overrides.getUsage) return overrides.getUsage(input)
      return { costMicros: 0, tokensUsed: 0, zeroCostModel: true }
    },
  }
  return { provider, submits, cancels, reconciles }
}

function createHarness(options = {}) {
  let now = options.startMs ?? Date.parse('2026-12-19T12:00:00Z')
  const clock = () => now
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  const registryService = createRegistryService({ store: registryStore, clock })
  const fx = registryFixture(now)
  const projects = fx.projects.map((p) => ({
    ...p,
    autonomyLevel: options.autonomyLevel ?? 1,
    ...(options.projectOverrides?.[p.id] ?? {}),
  }))
  const profiles = fx.profiles.map((p) => ({
    ...p,
    ...(options.profileOverrides?.[p.id] ?? {}),
  }))
  const bindings = fx.bindings.map((b) => ({
    ...b,
    ...(options.bindingOverrides?.[b.bindingId] ?? {}),
  }))
  registryService.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-reg-1',
    projects,
    profiles,
    bindings,
  })

  const runStore = createRunControlStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock,
  })
  const fake = createFakeProvider(options.providerOverrides)
  const supervisor = createRunSupervisor({
    registryStore,
    runStore,
    provider: fake.provider,
    capabilities: options.capabilities ?? fullRunControlCapabilities(),
    clock,
    leaseTtlMs: options.leaseTtlMs ?? 60_000,
    isOwnerAuthorizedForProject: options.isOwnerAuthorizedForProject,
  })
  const mcp = createMcpHandoffService({
    registryStore,
    runStore,
    clock,
    enabled: options.mcpEnabled ?? true,
  })

  return {
    registryStore,
    runStore,
    supervisor,
    mcp,
    fake,
    advance(ms) {
      now += ms
    },
    clock,
    close() {
      registryStore.close()
    },
  }
}

test('autonomyLevel 0 and disabled capabilities reject dispatch and control commands', async () => {
  const h0 = createHarness({ autonomyLevel: 0 })
  try {
    assert.throws(
      () =>
        h0.supervisor.dispatch({
          projectId: 'atlas',
          bindingId: 'agent-atlas-ada',
          taskLabel: 'Should be rejected at autonomy 0',
          idempotencyKey: 'disp-auto-0',
        }),
      (err) => err instanceof RunControlPolicyError && err.statusCode === 422,
    )
    assert.throws(
      () =>
        h0.supervisor.executeProjectCommand('atlas', {
          command: 'pause',
          reason: 'Test',
          idempotencyKey: 'pause-auto-0',
        }),
      (err) => err instanceof RunControlPolicyError && err.statusCode === 422,
    )
  } finally {
    h0.close()
  }

  const hObs = createHarness({ capabilities: observerOnlyCapabilities() })
  try {
    assert.throws(
      () =>
        hObs.supervisor.dispatch({
          projectId: 'atlas',
          bindingId: 'agent-atlas-ada',
          taskLabel: 'Disabled cap',
          idempotencyKey: 'disp-obs',
        }),
      (err) => err instanceof RunControlForbiddenError && err.statusCode === 403,
    )
  } finally {
    hObs.close()
  }
})

test('repeated dispatch events are idempotent; payload mismatch throws 409', () => {
  const h = createHarness()
  try {
    const first = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Implement idempotency check',
      room: 'backend',
      estimatedSpendUsd: 1,
      estimatedTokens: 20_000,
      idempotencyKey: 'disp-idem-1',
    })
    assert.equal(first.accepted, true)
    assert.equal(first.noOp, false)
    assert.equal(first.state, 'queued')

    const replay = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Implement idempotency check',
      room: 'backend',
      estimatedSpendUsd: 1,
      estimatedTokens: 20_000,
      idempotencyKey: 'disp-idem-1',
    })
    assert.equal(replay.accepted, true)
    assert.equal(replay.noOp, true)
    assert.equal(replay.runId, first.runId)
    assert.equal(h.runStore.listRuns().length, 1)

    assert.throws(
      () =>
        h.supervisor.dispatch({
          projectId: 'atlas',
          bindingId: 'agent-atlas-ada',
          taskLabel: 'Different payload same key',
          idempotencyKey: 'disp-idem-1',
        }),
      (err) => err instanceof RunControlConflictError && err.statusCode === 409,
    )
  } finally {
    h.close()
  }
})

test('crash after submit parks run in reconciling without duplicate submit and reconciles cleanly', async () => {
  const h = createHarness({
    leaseTtlMs: 30_000,
    bindingOverrides: {
      'agent-atlas-ada': {
        flavour: {
          ...registryFixture().bindings.find((b) => b.bindingId === 'agent-atlas-ada').flavour,
          maxSpendUsd: 2,
          maxTokens: 100_000,
        },
      },
    },
    providerOverrides: {
      reconcile: async (input) => ({
        found: true,
        damSessionId: 'sess-recovered-after-crash',
        state: 'running',
        usage: { costMicros: 1_200_000, tokensUsed: 32_000, zeroCostModel: false },
        summary: 'Recovered active provider session',
      }),
    },
  })
  try {
    const receipt = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Crash recovery test',
      estimatedSpendUsd: 1,
      estimatedTokens: 10_000,
      idempotencyKey: 'disp-crash-1',
    })

    // Worker 1 submits and crashes before acknowledging outbox.
    const claim1 = await h.supervisor.claimAndExecuteNext('worker-1', {
      simulateCrashAfterSubmit: true,
    })
    assert.equal(claim1.claimed, true)
    assert.equal(claim1.simulatedCrash, true)
    assert.equal(h.fake.submits.length, 1)

    // Lease expires on fake clock.
    h.advance(35_000)

    // Worker 2 runs recovery -> parks in reconciling, NEVER submits a duplicate!
    const parked = h.supervisor.recoverOrphanedWork('worker-2')
    assert.equal(parked.length, 1)
    assert.equal(parked[0].state, 'reconciling')
    assert.equal(parked[0].requiresReconciliation, true)

    const claim2 = await h.supervisor.claimAndExecuteNext('worker-2')
    assert.equal(claim2.claimed, false)
    assert.equal(h.fake.submits.length, 1)

    // Owner reconciles against provider -> recovers existing damSessionId.
    const recon = await h.supervisor.executeRunCommand(receipt.runId, {
      command: 'reconcile',
      reason: 'Check provider after crash',
      idempotencyKey: 'recon-crash-1',
    })
    assert.equal(recon.accepted, true)
    assert.equal(recon.state, 'running')
    assert.equal(recon.requiresReconciliation, false)

    const run = h.runStore.getRun(receipt.runId)
    assert.equal(run.damSessionId, 'sess-recovered-after-crash')
    assert.equal(run.spendUsd, 1.2)
    assert.equal(run.tokensUsed, 32_000)
    assert.equal(h.fake.submits.length, 1)
  } finally {
    h.close()
  }
})

test('stale lease writes are rejected after fencing token advances or lease expires', async () => {
  const h = createHarness({ leaseTtlMs: 20_000 })
  try {
    const receipt = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Fencing test',
      idempotencyKey: 'disp-fence-1',
    })
    const claim = await h.supervisor.claimAndExecuteNext('worker-1')
    assert.equal(claim.claimed, true)
    assert.equal(claim.leaseFencingToken, 1)

    // Worker 1 tries stale token 0 -> rejected with 409.
    assert.throws(
      () =>
        h.supervisor.recordWorkerProgress(receipt.runId, 0, {
          lastToolSummary: 'stale write',
        }),
      (err) => err instanceof RunControlConflictError && err.statusCode === 409,
    )

    // Simulate worker-2 acquiring a newer fencing token.
    h.runStore.updateRun(receipt.runId, { leaseFencingToken: 2, leaseOwner: 'worker-2' })

    // Worker 1 tries old token 1 -> rejected with 409.
    assert.throws(
      () =>
        h.supervisor.recordWorkerProgress(receipt.runId, 1, {
          lastToolSummary: 'worker-1 late write',
        }),
      (err) => err instanceof RunControlConflictError && err.statusCode === 409,
    )

    // Worker 2 with token 2 succeeds before expiry.
    const updated = h.supervisor.recordWorkerProgress(receipt.runId, 2, {
      lastToolSummary: 'worker-2 valid write',
    })
    assert.equal(updated.lastToolSummary, 'worker-2 valid write')

    // After lease expiry, even token 2 is rejected.
    h.advance(25_000)
    assert.throws(
      () =>
        h.supervisor.recordWorkerProgress(receipt.runId, 2, {
          lastToolSummary: 'expired lease write',
        }),
      (err) => err instanceof RunControlConflictError && err.statusCode === 409,
    )
  } finally {
    h.close()
  }
})

test('delayed cancel timeout stays cancel_requested until provider confirms terminal state', async () => {
  let allowConfirm = false
  const h = createHarness({
    bindingOverrides: {
      'agent-atlas-ada': {
        flavour: {
          ...registryFixture().bindings.find((b) => b.bindingId === 'agent-atlas-ada').flavour,
          maxSpendUsd: 2,
          maxTokens: 100_000,
        },
      },
    },
    providerOverrides: {
      cancel: async () => ({
        confirmed: false,
        timedOut: true,
        summary: 'Cancel request timed out',
      }),
      reconcile: async (input) =>
        allowConfirm
          ? {
              found: true,
              damSessionId: input.damSessionId,
              state: 'cancelled',
              summary: 'Provider confirmed cancellation',
            }
          : {
              found: true,
              damSessionId: input.damSessionId,
              state: 'cancel_requested',
              summary: 'Still shutting down',
            },
    },
  })
  try {
    const disp = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Long cancel test',
      idempotencyKey: 'disp-cancel-1',
    })
    await h.supervisor.claimAndExecuteNext('worker-1')

    // Cancel without confirmed: true is rejected (422).
    await assert.rejects(
      () =>
        h.supervisor.executeRunCommand(disp.runId, {
          command: 'cancel',
          reason: 'Stop',
          confirmed: false,
          idempotencyKey: 'cancel-unconfirmed',
        }),
      (err) => err instanceof RunControlPolicyError && err.statusCode === 422,
    )

    // Confirmed cancel times out -> stays cancel_requested with terminalConfirmedAt: null.
    const cancelRes = await h.supervisor.executeRunCommand(disp.runId, {
      command: 'cancel',
      reason: 'Operator abort',
      confirmed: true,
      idempotencyKey: 'cancel-confirmed-1',
    })
    assert.equal(cancelRes.state, 'cancel_requested')

    // Even after advancing the fake clock, never infer cancellation from elapsed time.
    h.advance(300_000)
    const stillPending = h.runStore.getRun(disp.runId)
    assert.equal(stillPending.state, 'cancel_requested')
    assert.equal(stillPending.terminalConfirmedAt, null)

    // Provider finally confirms cancellation on reconcile.
    allowConfirm = true
    const reconRes = await h.supervisor.executeRunCommand(disp.runId, {
      command: 'reconcile',
      reason: 'Poll final state',
      idempotencyKey: 'recon-cancel-1',
    })
    assert.equal(reconRes.state, 'cancelled')
    const finalRun = h.runStore.getRun(disp.runId)
    assert.equal(finalRun.state, 'cancelled')
    assert.ok(finalRun.terminalConfirmedAt)
  } finally {
    h.close()
  }
})

test('hybrid budgets enforce both dollar cap and zero-cost internal model token cap', async () => {
  const h = createHarness({
    projectOverrides: {
      atlas: {
        id: 'atlas',
        name: 'Atlas',
        revision: 3,
        autonomyLevel: 1,
        riskTier: 'high',
        limits: {
          maxSpendUsd: 2,
          maxTokens: 100_000,
          maxConcurrentRuns: 2,
          requiredEvidence: ['unit_tests', 'scenario_map'],
          allowedActions: ['observe', 'read_repo', 'propose_patch'],
        },
        credentialRefs: [
          {
            id: 'cred-atlas-dam',
            kind: 'dam_connection',
            providerRef: 'dam://conn/atlas-observer',
            scope: 'read:atlas',
          },
        ],
      },
      beacon: {
        id: 'beacon',
        name: 'Beacon',
        revision: 2,
        autonomyLevel: 1,
        riskTier: 'medium',
        limits: {
          maxSpendUsd: 8,
          maxTokens: 50_000,
          maxConcurrentRuns: 2,
          requiredEvidence: ['unit_tests', 'scenario_map'],
          allowedActions: ['observe', 'read_repo', 'propose_patch'],
        },
        credentialRefs: [
          {
            id: 'cred-beacon-dam',
            kind: 'dam_connection',
            providerRef: 'dam://conn/beacon-observer',
            scope: 'read:beacon',
          },
        ],
      },
    },
    bindingOverrides: {
      'agent-atlas-ada': {
        flavour: {
          ...registryFixture().bindings.find((b) => b.bindingId === 'agent-atlas-ada').flavour,
          maxSpendUsd: 2,
          maxTokens: 100_000,
        },
      },
    },
    providerOverrides: {
      submit: async (input) => {
        if (input.projectId === 'beacon') {
          return {
            accepted: true,
            damSessionId: 'sess-zero-cost',
            usage: { costMicros: 0, tokensUsed: 50_000, zeroCostModel: true },
            summary: 'Zero-cost internal model used full token budget',
          }
        }
        return {
          accepted: true,
          damSessionId: 'sess-paid',
          usage: { costMicros: 2_000_000, tokensUsed: 10_000, zeroCostModel: false },
          summary: 'Paid model hit dollar cap',
        }
      },
    },
  })
  try {
    h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Paid run',
      idempotencyKey: 'disp-paid-1',
    })
    await h.supervisor.claimAndExecuteNext('worker-1')

    // Atlas dollar cap exhausted -> rejected with 422.
    assert.throws(
      () =>
        h.supervisor.dispatch({
          projectId: 'atlas',
          bindingId: 'agent-atlas-nova',
          taskLabel: 'Over dollar cap',
          idempotencyKey: 'disp-paid-2',
        }),
      (err) => err instanceof RunControlPolicyError && err.statusCode === 422,
    )

    // Beacon zero-cost internal model hits token cap (costMicros === 0).
    h.supervisor.dispatch({
      projectId: 'beacon',
      bindingId: 'agent-beacon-ada',
      taskLabel: 'Zero-cost run',
      idempotencyKey: 'disp-zero-1',
    })
    await h.supervisor.claimAndExecuteNext('worker-2')

    const snap = h.supervisor.getSnapshot()
    const beacon = snap.projects.find((p) => p.projectId === 'beacon')
    assert.equal(beacon.budget.zeroCostModel, true)
    assert.equal(beacon.budget.spendUsd, 0)
    assert.equal(beacon.budget.tokensUsed, 50_000)
    assert.equal(beacon.budget.budgetExhausted, true)

    assert.throws(
      () =>
        h.supervisor.dispatch({
          projectId: 'beacon',
          bindingId: 'agent-beacon-ada',
          taskLabel: 'Over token cap',
          idempotencyKey: 'disp-zero-2',
        }),
      (err) => err instanceof RunControlPolicyError && err.statusCode === 422,
    )
  } finally {
    h.close()
  }
})

test('cross-project profile capacity queues third assignment without blocking eligible profiles', async () => {
  const h = createHarness()
  try {
    // Ada has maxConcurrentRuns: 2 across Atlas + Beacon.
    const r1 = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Ada task 1',
      idempotencyKey: 'disp-cap-1',
    })
    const r2 = h.supervisor.dispatch({
      projectId: 'beacon',
      bindingId: 'agent-beacon-ada',
      taskLabel: 'Ada task 2',
      idempotencyKey: 'disp-cap-2',
    })
    await h.supervisor.claimAndExecuteNext('worker-1')
    await h.supervisor.claimAndExecuteNext('worker-2')

    // Third assignment for Ada queues at 2/2 capacity.
    const r3 = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Ada task 3 (queued)',
      room: 'review',
      isReviewTask: true,
      idempotencyKey: 'disp-cap-3',
    })
    assert.equal(r3.state, 'queued')
    assert.match(h.runStore.getRun(r3.runId).blocker ?? '', /capacity/i)

    // Meanwhile Nova (different profile) proceeds immediately.
    const rNova = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-nova',
      taskLabel: 'Nova independent task',
      room: 'research',
      idempotencyKey: 'disp-cap-nova',
    })
    const claimNova = await h.supervisor.claimAndExecuteNext('worker-1')
    assert.equal(claimNova.claimed, true)
    assert.equal(claimNova.run.runId, rNova.runId)

    // Ada's 3rd assignment stays queued while r1 and r2 are active.
    assert.equal(h.runStore.getRun(r1.runId).state, 'running')
    assert.equal(h.runStore.getRun(r2.runId).state, 'running')
    assert.equal(h.runStore.getRun(r3.runId).state, 'queued')
  } finally {
    h.close()
  }
})

test('pause stops new dispatches keeping active runs running; freeze requires confirmation and parks active runs', async () => {
  const h = createHarness()
  try {
    const r1 = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Active run during pause',
      idempotencyKey: 'disp-pause-1',
    })
    await h.supervisor.claimAndExecuteNext('worker-1')

    const rQueued = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-nova',
      taskLabel: 'Queued run during pause',
      idempotencyKey: 'disp-pause-2',
    })

    const pauseRes = h.supervisor.executeProjectCommand('atlas', {
      command: 'pause',
      reason: 'Check active run before more work',
      idempotencyKey: 'cmd-pause-1',
    })
    assert.equal(pauseRes.state, 'paused')
    assert.equal(h.runStore.getRun(r1.runId).state, 'running')
    assert.equal(h.runStore.getRun(rQueued.runId).state, 'paused')

    assert.throws(
      () =>
        h.supervisor.dispatch({
          projectId: 'atlas',
          bindingId: 'agent-atlas-ada',
          taskLabel: 'Blocked while paused',
          idempotencyKey: 'disp-pause-3',
        }),
      (err) => err instanceof RunControlPolicyError && err.statusCode === 422,
    )

    // Freeze without confirmed: true is rejected.
    assert.throws(
      () =>
        h.supervisor.executeProjectCommand('atlas', {
          command: 'freeze',
          reason: 'Emergency',
          idempotencyKey: 'cmd-freeze-unconfirmed',
        }),
      (err) => err instanceof RunControlPolicyError && err.statusCode === 422,
    )

    // Confirmed freeze halts writes and moves running run to reconciling.
    const freezeRes = h.supervisor.executeProjectCommand('atlas', {
      command: 'freeze',
      reason: 'Emergency freeze',
      confirmed: true,
      idempotencyKey: 'cmd-freeze-confirmed',
    })
    assert.equal(freezeRes.state, 'frozen')
    assert.equal(h.runStore.getRun(r1.runId).state, 'reconciling')
    assert.equal(h.runStore.getRun(r1.runId).requiresReconciliation, true)
  } finally {
    h.close()
  }
})

test('scoped MCP handoff enforces active bindingId, leaseFencingToken, idempotency, and summary sanitization', async () => {
  const h = createHarness()
  try {
    const disp = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-nova',
      taskLabel: 'MCP handoff test',
      room: 'research',
      idempotencyKey: 'disp-mcp-1',
    })
    const claim = await h.supervisor.claimAndExecuteNext('worker-1')
    assert.equal(claim.claimed, true)

    const validPayload = {
      runId: disp.runId,
      assignmentId: claim.run.assignmentId,
      bindingId: 'agent-atlas-nova',
      leaseFencingToken: claim.leaseFencingToken,
      status: 'progress',
      verifiedProgress: 'Drafted brief; secret sk-leakedsecret123456789 stripped.',
      artifacts: ['docs/brief.md'],
      rejectedPaths: ['unverified blog'],
      openQuestions: ['check license'],
      nextCheck: 'verify counterexample',
      idempotencyKey: 'mcp-evt-1',
    }

    // Wrong scoped bindingId -> 403
    assert.throws(
      () => h.mcp.submitHandoff(validPayload, 'agent-beacon-ada'),
      (err) => err instanceof RunControlForbiddenError && err.statusCode === 403,
    )

    // Stale fencing token -> 409
    assert.throws(
      () =>
        h.mcp.submitHandoff(
          {
            ...validPayload,
            leaseFencingToken: claim.leaseFencingToken + 99,
            idempotencyKey: 'mcp-evt-stale',
          },
          'agent-atlas-nova',
        ),
      (err) => err instanceof RunControlConflictError && err.statusCode === 409,
    )

    // Valid scoped handoff -> 200 sanitized
    const receipt = h.mcp.submitHandoff(validPayload, 'agent-atlas-nova')
    assert.equal(receipt.accepted, true)
    assert.equal(receipt.noOp, false)
    assert.equal(receipt.summary.includes('sk-leakedsecret'), false)
    assert.equal(receipt.summary.includes('[redacted]'), true)

    // Duplicate idempotencyKey -> noOp: true
    const replay = h.mcp.submitHandoff(validPayload, 'agent-atlas-nova')
    assert.equal(replay.accepted, true)
    assert.equal(replay.noOp, true)
  } finally {
    h.close()
  }
})

test('reservedReviewPercent reserves slot for review tasks on multi-slot profiles', async () => {
  const h = createHarness({
    profileOverrides: {
      ada: {
        ...registryFixture().profiles.find((p) => p.id === 'ada'),
        maxConcurrentRuns: 4,
        reservedReviewPercent: 25, // 1 slot reserved for review
      },
    },
  })
  try {
    // 3 non-review tasks fill the 3 non-review slots (4 - 1 = 3).
    for (let i = 1; i <= 3; i += 1) {
      h.supervisor.dispatch({
        projectId: 'atlas',
        bindingId: 'agent-atlas-ada',
        taskLabel: `Build task ${i}`,
        idempotencyKey: `disp-rev-build-${i}`,
      })
      await h.supervisor.claimAndExecuteNext('worker-1')
    }

    // 4th non-review task queues due to reserved review slot.
    const nonReview4 = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Build task 4 (should wait)',
      isReviewTask: false,
      idempotencyKey: 'disp-rev-build-4',
    })
    assert.match(h.runStore.getRun(nonReview4.runId).blocker ?? '', /review/i)

    // Review task claims the reserved 4th slot ahead of nonReview4!
    const reviewTask = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Review task (uses reserved slot)',
      room: 'review',
      isReviewTask: true,
      idempotencyKey: 'disp-rev-task-1',
    })
    const claimed = await h.supervisor.claimAndExecuteNext('worker-2')
    assert.equal(claimed.claimed, true)
    assert.equal(claimed.run.runId, reviewTask.runId)
    assert.equal(h.runStore.getRun(nonReview4.runId).state, 'queued')
  } finally {
    h.close()
  }
})

test('getRunDetail redacts secrets while preserving newlines, preserves inputSummary on upsert, handles malformed JSON, and keeps newest 200 events', async () => {
  const h = createHarness({
    isOwnerAuthorizedForProject: (ownerId, projectId) =>
      ownerId === 'local-owner' || projectId !== 'beacon',
    providerOverrides: {
      reconcile: async (input) => ({
        found: true,
        damSessionId: input.damSessionId ?? 'sess-detail-1',
        state: 'completed',
        summary: 'Reconciled with output',
        finalText:
          'Line 1: summary\n  Line 2: Bearer super-secret-jwt-token\nLine 3: ghp_1234567890abcdef1234\nLine 4: done',
      }),
    },
  })
  try {
    const disp = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Detail view test',
      room: 'backend',
      isReviewTask: true,
      idempotencyKey: 'disp-detail-1',
    })
    const claim = await h.supervisor.claimAndExecuteNext('worker-detail')
    assert.equal(claim.claimed, true)

    // Pre-populate non-empty input_summary_json (e.g. from dispatch metadata)
    h.runStore.upsertRunOutput({
      runId: disp.runId,
      finalText: 'initial',
      outputTruncated: false,
      inputSummaryJson: JSON.stringify({ promptBytes: 512, mode: 'review' }),
    })

    // Worker progress update with multiline secret should redact without collapsing newlines
    // and must NOT overwrite existing input_summary_json with '{}'.
    h.supervisor.recordWorkerProgress(disp.runId, claim.leaseFencingToken, {
      state: 'running',
      finalText:
        'Step 1:\n  token=sk-secretvalue12345678\n  key=AIzaSyDummyKeyValue12345\nStep 2:\n  ok',
    })

    let detail = h.supervisor.getRunDetail(disp.runId)
    assert.equal(detail.run.isReviewTask, true)
    assert.deepEqual(detail.inputSummary, { promptBytes: 512, mode: 'review' })
    assert.equal(detail.finalText?.includes('sk-secretvalue'), false)
    assert.equal(detail.finalText?.includes('AIzaSyDummyKeyValue'), false)
    assert.equal(
      detail.finalText,
      'Step 1:\n  token=[redacted]\n  key=[redacted]\nStep 2:\n  ok',
    )

    // Passing explicit '{}' to upsertRunOutput also must not clobber existing non-empty input_summary_json.
    h.runStore.upsertRunOutput({
      runId: disp.runId,
      finalText: 'kept summary',
      outputTruncated: false,
      inputSummaryJson: '{}',
    })
    assert.deepEqual(h.supervisor.getRunDetail(disp.runId).inputSummary, {
      promptBytes: 512,
      mode: 'review',
    })

    // Submit MCP handoff and verify details_json is persisted & parsed.
    h.mcp.submitHandoff(
      {
        runId: disp.runId,
        assignmentId: claim.run.assignmentId,
        bindingId: 'agent-atlas-ada',
        leaseFencingToken: claim.leaseFencingToken,
        status: 'progress',
        verifiedProgress: 'Verified intermediate step',
        artifacts: ['server/runs/supervisor.ts'],
        rejectedPaths: ['legacy-path'],
        openQuestions: ['none'],
        nextCheck: 'final reconcile',
        idempotencyKey: 'mcp-detail-1',
      },
      'agent-atlas-ada',
    )

    // Reconcile to terminal state with multiline finalText containing Bearer + ghp_ secrets.
    await h.supervisor.executeRunCommand(disp.runId, {
      command: 'reconcile',
      reason: 'Fetch final output',
      idempotencyKey: 'recon-detail-1',
    })

    detail = h.supervisor.getRunDetail(disp.runId)
    assert.equal(detail.run.state, 'completed')
    assert.deepEqual(detail.inputSummary, { promptBytes: 512, mode: 'review' })
    assert.equal(
      detail.finalText,
      'Line 1: summary\n  Line 2: [redacted]\nLine 3: [redacted]\nLine 4: done',
    )
    assert.equal(detail.handoffs.length, 1)
    assert.deepEqual(detail.handoffs[0].details, {
      artifacts: ['server/runs/supervisor.ts'],
      rejectedPaths: ['legacy-path'],
      openQuestions: ['none'],
      nextCheck: 'final reconcile',
    })

    // Malformed JSON resilience + read-time secret redaction for legacy rows.
    h.registryStore.db
      .prepare('UPDATE mcp_handoffs SET details_json = ? WHERE idempotency_key = ?')
      .run('{broken-json', 'mcp-detail-1')
    h.registryStore.db
      .prepare('UPDATE run_outputs SET input_summary_json = ?, final_text = ? WHERE run_id = ?')
      .run('{broken-summary', 'legacy\nsk-legacysecret123456', disp.runId)

    const resilient = h.supervisor.getRunDetail(disp.runId)
    assert.equal(resilient.handoffs[0].details, null)
    assert.deepEqual(resilient.inputSummary, {})
    assert.equal(resilient.finalText, 'legacy\n[redacted]')

    // Activity events: when >200 events exist, listActivityEvents(200, runId) returns the NEWEST 200 in ascending order.
    for (let i = 0; i < 205; i += 1) {
      h.advance(1000)
      h.runStore.appendActivityEvent({
        projectId: 'atlas',
        kind: 'mcp_handoff',
        actor: 'agent_mcp',
        runId: disp.runId,
        bindingId: 'agent-atlas-ada',
        summary: `Event #${i}`,
      })
    }
    const detailAfterMany = h.supervisor.getRunDetail(disp.runId)
    assert.equal(detailAfterMany.activityEvents.length, 200)
    assert.equal(detailAfterMany.activityEvents[0].summary, 'Event #5')
    assert.equal(detailAfterMany.activityEvents[199].summary, 'Event #204')

    // Missing run -> 404; unauthorized project -> 403.
    assert.throws(
      () => h.supervisor.getRunDetail('nonexistent-run'),
      (err) => err.statusCode === 404,
    )
    const beaconDisp = h.supervisor.dispatch({
      projectId: 'beacon',
      bindingId: 'agent-beacon-ada',
      taskLabel: 'Beacon run',
      idempotencyKey: 'disp-beacon-detail',
    })
    assert.throws(
      () => h.supervisor.getRunDetail(beaconDisp.runId, 'other-owner'),
      (err) => err instanceof RunControlForbiddenError && err.statusCode === 403,
    )
  } finally {
    h.close()
  }
})

test('reconcileRunInternal only appends supervisor activity events on state/usage change and writes zero run_inbox rows on periodic ticks', async () => {
  let currentState = 'running'
  let currentUsage = { costMicros: 500_000, tokensUsed: 10_000, zeroCostModel: false }
  const h = createHarness({
    providerOverrides: {
      reconcile: async (input) => ({
        found: true,
        damSessionId: input.damSessionId ?? 'sess-1',
        state: currentState,
        usage: currentUsage,
        summary: 'Provider status check',
      }),
    },
  })
  try {
    const disp = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Reconcile spam check',
      idempotencyKey: 'disp-recon-spam-1',
    })
    await h.supervisor.claimAndExecuteNext('worker-1')

    const countInbox = () =>
      h.registryStore.db.prepare("SELECT count(*) as c FROM run_inbox WHERE kind LIKE 'run_command:%'").get().c
    const countActivity = () =>
      h.registryStore.db.prepare("SELECT count(*) as c FROM activity_events WHERE kind = 'reconciled'").get().c

    const initialInbox = countInbox()
    const initialActivity = countActivity()

    // 1st tick: state and usage unchanged ('running', 10_000 tokens) -> 0 activity events, 0 inbox rows
    await h.supervisor.reconcileRunInternal(disp.runId)
    assert.equal(countInbox(), initialInbox)
    assert.equal(countActivity(), initialActivity)

    // Repeat 5 periodic ticks with unchanged state -> 0 inbox rows, 0 activity events added
    for (let i = 0; i < 5; i++) {
      await h.supervisor.reconcileRunInternal(disp.runId)
    }
    assert.equal(countInbox(), initialInbox)
    assert.equal(countActivity(), initialActivity)

    // Usage changes -> appends 1 supervisor activity event, 0 inbox rows
    currentUsage = { costMicros: 800_000, tokensUsed: 15_000, zeroCostModel: false }
    await h.supervisor.reconcileRunInternal(disp.runId)
    assert.equal(countInbox(), initialInbox)
    assert.equal(countActivity(), initialActivity + 1)
    const latestEvent = h.runStore.listActivityEvents(1)[0]
    assert.equal(latestEvent.actor, 'supervisor')
    assert.equal(latestEvent.kind, 'reconciled')

    // Another tick with same usage -> 0 added
    await h.supervisor.reconcileRunInternal(disp.runId)
    assert.equal(countInbox(), initialInbox)
    assert.equal(countActivity(), initialActivity + 1)

    // State changes to completed -> appends 1 supervisor activity event, 0 inbox rows
    currentState = 'completed'
    await h.supervisor.reconcileRunInternal(disp.runId)
    assert.equal(countInbox(), initialInbox)
    assert.equal(countActivity(), initialActivity + 2)

    // Another tick after completion -> 0 added
    await h.supervisor.reconcileRunInternal(disp.runId)
    assert.equal(countInbox(), initialInbox)
    assert.equal(countActivity(), initialActivity + 2)
  } finally {
    h.close()
  }
})

test('dynamic capabilities getter and mcpHandoff enabled getter reflect runtime state changes', async () => {
  let runtimeEnabled = false
  let mcpEnabled = false
  const h = createHarness({
    capabilities: () =>
      runtimeEnabled
        ? { ...fullRunControlCapabilities(), mcpCallbacks: mcpEnabled }
        : observerOnlyCapabilities(),
    mcpEnabled: () => mcpEnabled,
  })
  try {
    // Disabled initially
    assert.equal(h.supervisor.getSnapshot().capabilities.runControl, false)
    assert.throws(
      () =>
        h.supervisor.dispatch({
          idempotencyKey: 'dyn-1',
          projectId: 'atlas',
          bindingId: 'agent-atlas-ada',
          taskLabel: 'Blocked while disabled',
        }),
      RunControlForbiddenError,
    )
    assert.throws(
      () =>
        h.mcp.submitHandoff({
          idempotencyKey: 'mcp-dyn-1',
          runId: 'run-missing',
          assignmentId: 'asgn-missing',
          bindingId: 'agent-atlas-ada',
          leaseFencingToken: 1,
          status: 'progress',
          verifiedProgress: 'hello',
          artifacts: [],
          rejectedPaths: [],
          openQuestions: [],
          nextCheck: 'next',
        }),
      RunControlForbiddenError,
    )

    // Enable runtime dynamically
    runtimeEnabled = true
    assert.equal(h.supervisor.getSnapshot().capabilities.runControl, true)
    assert.equal(h.supervisor.getSnapshot().capabilities.mcpCallbacks, false)
    const disp = h.supervisor.dispatch({
      idempotencyKey: 'dyn-2',
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Allowed after switch',
    })
    assert.equal(disp.accepted, true)

    // Enable MCP dynamically
    mcpEnabled = true
    assert.equal(h.supervisor.getSnapshot().capabilities.mcpCallbacks, true)
    const claimed = await h.supervisor.claimAndExecuteNext('w-1')
    assert.equal(claimed.claimed, true)
    const handoff = h.mcp.submitHandoff({
      idempotencyKey: 'mcp-dyn-2',
      runId: claimed.run.runId,
      assignmentId: claimed.run.assignmentId,
      bindingId: claimed.run.bindingId,
      leaseFencingToken: claimed.leaseFencingToken,
      status: 'progress',
      verifiedProgress: 'Dynamic MCP enabled',
      artifacts: [],
      rejectedPaths: [],
      openQuestions: [],
      nextCheck: 'done',
    })
    assert.equal(handoff.accepted, true)
  } finally {
    h.close()
  }
})
