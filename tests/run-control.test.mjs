import assert from 'node:assert/strict'
import test from 'node:test'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { DamAdapterError } from '../server/dam/cli-adapter.ts'
import { createRegistryService } from '../server/registry/service.ts'
import {
  createRunSupervisor,
  fullRunControlCapabilities,
} from '../server/runs/supervisor.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

function createHarness(options = {}) {
  let now = options.startMs ?? Date.parse('2026-12-20T06:00:00Z')
  const clock = () => now
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  const registryService = createRegistryService({ store: registryStore, clock })
  const fx = registryFixture(now)
  const projects = fx.projects.map((p) => ({
    ...p,
    autonomyLevel: 1,
    ...(options.projectOverrides?.[p.id] ?? {}),
  }))
  const profiles = fx.profiles.map((p) => ({
    ...p,
    ...(options.profileOverrides?.[p.id] ?? {}),
  }))
  registryService.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-run-control-1',
    projects,
    profiles,
    bindings: fx.bindings,
  })

  const runStore = createRunControlStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock,
  })
  const inboxStore = createMemoryInboxStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock,
  })

  const submits = []
  let seq = 0
  const provider = {
    async submit(input) {
      submits.push(input)
      if (options.submit) return options.submit(input, submits.length)
      seq += 1
      return {
        accepted: true,
        damSessionId: `sess-ok-${seq}`,
        summary: 'Submitted cleanly',
      }
    },
    async cancel() {
      return { confirmed: true, terminalState: 'cancelled', summary: 'Cancelled' }
    },
    async reconcile(input) {
      return {
        found: true,
        damSessionId: input.damSessionId ?? 'sess-rec-1',
        state: 'running',
        summary: 'Running',
      }
    },
    async getUsage() {
      return { costMicros: 0, tokensUsed: 0, zeroCostModel: true }
    },
  }

  const supervisor = createRunSupervisor({
    registryStore,
    runStore,
    provider,
    inboxStore: options.withInboxStore === false ? undefined : inboxStore,
    capabilities: fullRunControlCapabilities(),
    clock,
    leaseTtlMs: options.leaseTtlMs ?? 30_000,
  })

  return {
    registryStore,
    runStore,
    inboxStore,
    supervisor,
    submits,
    advance(ms) {
      now += ms
    },
    close() {
      registryStore.close()
    },
  }
}

test('non-timeout DamAdapterError from submit fails cleanly, settles reservation, marks outbox failed, and frees capacity', async () => {
  let attempt = 0
  const h = createHarness({
    submit: async () => {
      attempt += 1
      if (attempt === 1) {
        throw new DamAdapterError(
          'cli_error',
          'DAM CLI run submission failed: Bearer tok-secret-9999 bad request',
        )
      }
      return {
        accepted: true,
        damSessionId: 'sess-after-fail',
        summary: 'Recovered capacity',
      }
    },
  })

  try {
    const r1 = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-nova',
      taskLabel: 'First run fails on submit',
      estimatedSpendUsd: 2.5,
      estimatedTokens: 50_000,
      idempotencyKey: 'disp-fail-1',
    })

    const claim1 = await h.supervisor.claimAndExecuteNext('worker-1')
    assert.equal(claim1.claimed, true)
    assert.equal(claim1.run.state, 'failed')
    assert.ok(claim1.run.terminalConfirmedAt)
    assert.ok(claim1.run.blocker?.includes('[redacted]'))
    assert.ok(!claim1.run.blocker?.includes('tok-secret-9999'))

    const outbox1 = h.runStore.getOutboxForRun(r1.runId, 'submit_run')
    assert.equal(outbox1?.status, 'failed')

    const reservations = h.runStore.getUnsettledReservations('atlas')
    assert.equal(reservations.reservedSpendUsd, 0)
    assert.equal(reservations.reservedTokens, 0)

    const novaProfile = h.supervisor.getSnapshot().profiles.find((p) => p.profileId === 'nova')
    assert.equal(novaProfile?.activeRuns, 0)
    assert.equal(novaProfile?.exhausted, false)

    const events = h.runStore.listActivityEvents(20).filter((e) => e.runId === r1.runId)
    assert.ok(events.some((e) => e.kind === 'failed'))

    // Capacity is immediately freed so the next run on the 1-slot profile can be claimed.
    const r2 = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-nova',
      taskLabel: 'Second run uses freed slot',
      idempotencyKey: 'disp-fail-2',
    })
    const claim2 = await h.supervisor.claimAndExecuteNext('worker-1')
    assert.equal(claim2.claimed, true)
    assert.equal(claim2.run.runId, r2.runId)
    assert.equal(claim2.run.state, 'running')
    assert.equal(claim2.run.damSessionId, 'sess-after-fail')
  } finally {
    h.close()
  }
})

test('timeout DamAdapterError from submit parks run in reconciling without settling reservation', async () => {
  const h = createHarness({
    submit: async () => {
      throw new DamAdapterError('timeout', 'DAM CLI run submission timed out')
    },
  })

  try {
    const r1 = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Ambiguous timeout run',
      estimatedSpendUsd: 1.5,
      estimatedTokens: 20_000,
      idempotencyKey: 'disp-timeout-1',
    })

    const claim = await h.supervisor.claimAndExecuteNext('worker-1')
    assert.equal(claim.claimed, true)
    assert.equal(claim.run.state, 'reconciling')
    assert.equal(claim.run.requiresReconciliation, true)
    assert.equal(claim.run.terminalConfirmedAt, null)
    assert.ok(claim.run.blocker?.toLowerCase().includes('timed out'))

    const outbox = h.runStore.getOutboxForRun(r1.runId, 'submit_run')
    assert.equal(outbox?.status, 'reconciling')

    const reservations = h.runStore.getUnsettledReservations('atlas')
    assert.equal(reservations.reservedSpendUsd, 1.5)
    assert.equal(reservations.reservedTokens, 20_000)

    const events = h.runStore.listActivityEvents(20).filter((e) => e.runId === r1.runId)
    assert.ok(events.some((e) => e.kind === 'reconciling'))
  } finally {
    h.close()
  }
})

test('recoverOrphanedWork emits deduplicated inbox request and is idempotent across repeated calls', async () => {
  const h = createHarness({ leaseTtlMs: 30_000 })
  try {
    const rExpired = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Orphaned lease run',
      idempotencyKey: 'disp-orphan-1',
    })
    await h.supervisor.claimAndExecuteNext('worker-1', { simulateCrashAfterSubmit: true })

    // Lease has not expired yet; recoverOrphanedWork must be a no-op.
    assert.equal(h.supervisor.recoverOrphanedWork().length, 0)
    assert.equal(h.inboxStore.listInboxRequests().length, 0)

    // Advance past lease expiry.
    h.advance(31_000)
    const recovered1 = h.supervisor.recoverOrphanedWork()
    assert.equal(recovered1.length, 1)
    assert.equal(recovered1[0].runId, rExpired.runId)
    assert.equal(recovered1[0].state, 'reconciling')
    assert.equal(recovered1[0].requiresReconciliation, true)

    const inbox1 = h.inboxStore.listInboxRequests()
    assert.equal(inbox1.length, 1)
    assert.equal(inbox1[0].projectId, 'atlas')
    assert.equal(inbox1[0].status, 'waiting_owner')
    assert.equal(inbox1[0].preAuthorizedReversibleFallback, null)
    assert.deepEqual(inbox1[0].linkedRunIds, [rExpired.runId])

    // Calling recoverOrphanedWork repeatedly must not re-park or duplicate inbox requests.
    h.advance(60_000)
    const recovered2 = h.supervisor.recoverOrphanedWork()
    assert.equal(recovered2.length, 0)
    assert.equal(h.inboxStore.listInboxRequests().length, 1)
  } finally {
    h.close()
  }
})

test('reconcile renews leaseExpiresAt when run remains active and running', async () => {
  const h = createHarness({
    leaseTtlMs: 60_000,
    reconcile: async (input) => ({
      found: true,
      damSessionId: input.damSessionId ?? 'dam-sess-active',
      state: 'running',
      summary: 'Still executing',
    }),
  })
  try {
    const r = h.supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Long running prototype',
      idempotencyKey: 'disp-renew-1',
    })
    const claim = await h.supervisor.claimAndExecuteNext('worker-1')
    const initialExpiryMs = Date.parse(claim.run.leaseExpiresAt)

    // Advance 45s (still within initial 60s lease) and reconcile
    h.advance(45_000)
    await h.supervisor.executeRunCommand(r.runId, {
      command: 'reconcile',
      reason: 'Periodic check',
      idempotencyKey: 'reconcile-renew-1',
    })

    const updated = h.runStore.getRun(r.runId)
    assert.equal(updated.state, 'running')
    const renewedExpiryMs = Date.parse(updated.leaseExpiresAt)
    assert.ok(
      renewedExpiryMs > initialExpiryMs,
      `Expected renewed lease ${renewedExpiryMs} > initial ${initialExpiryMs}`,
    )

    // Advancing another 45s (90s total, past initial 60s lease) must not expire it
    h.advance(45_000)
    assert.equal(h.supervisor.recoverOrphanedWork().length, 0)
  } finally {
    h.close()
  }
})
