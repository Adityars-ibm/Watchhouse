import test from 'node:test'
import assert from 'node:assert/strict'
import { DamAdapterError } from '../server/dam/cli-adapter.ts'
import { createDamPoller } from '../server/dam/poller.ts'

function makeDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const BINDINGS = [
  {
    projectId: 'alpha',
    projectName: 'Alpha',
    profileId: 'dammy',
    bindingId: 'agent-alpha-1',
    displayName: 'Dammy',
    role: 'research',
    defaultRoom: null,
    allowedOwnerIds: ['owner-1'],
  },
  {
    projectId: 'beta',
    projectName: 'Beta',
    profileId: 'nova',
    bindingId: 'agent-beta-1',
    displayName: 'Nova',
    role: 'backend',
    defaultRoom: null,
    allowedOwnerIds: ['owner-2'],
  },
]

test('poller transitions ok -> unavailable (retaining observedAt) -> ok -> forbidden (purged)', async () => {
  let nowMs = Date.parse('2026-12-19T10:00:00.000Z')
  let state = 'ok'
  const logs = []

  const adapter = {
    async listAgents() {
      if (state === 'timeout') throw new DamAdapterError('timeout', 'timed out')
      if (state === 'revoked') throw new DamAdapterError('forbidden', 'revoked')
      return [
        { id: 'agent-alpha-1', name: 'Dammy', disabled: false, overBudget: false },
        { id: 'agent-beta-1', name: 'Nova', disabled: false, overBudget: false },
        { id: 'agent-unbound-99', name: 'Unbound', disabled: false, overBudget: false },
      ]
    },
    async listPendingApprovals() {
      if (state === 'timeout') throw new DamAdapterError('timeout', 'timed out')
      if (state === 'revoked') throw new DamAdapterError('forbidden', 'revoked')
      return []
    },
    async listSessions(agentId) {
      assert.notEqual(agentId, 'agent-unbound-99', 'must never poll unbound agents')
      return [
        {
          sessionId: `run-${agentId}`,
          running: true,
          runStartedAt: '2026-12-19T09:59:00.000Z',
          title: 'CONFIDENTIAL_PROMPT_TEXT',
        },
      ]
    },
    async getCliVersion() {
      return '0.3.5'
    },
    getDetectedVersions() {
      return { cliVersion: '0.3.5', serverVersion: '0.3.7' }
    },
  }

  const poller = createDamPoller({
    adapter,
    bindings: BINDINGS,
    clock: () => nowMs,
    logger: (e) => logs.push(e),
  })

  await poller.pollOnce()
  const okSnap = poller.getSnapshotForOwner('owner-1')
  assert.equal(okSnap.source, 'dam')
  // owner-1 must NOT see project 'beta' at all (omitted, not forbidden).
  assert.equal(okSnap.projects.length, 1)
  assert.equal(okSnap.projects[0].id, 'alpha')
  assert.equal(okSnap.projects[0].status, 'ok')
  const firstObservedAt = okSnap.projects[0].observedAt
  assert.equal(firstObservedAt, '2026-12-19T10:00:00.000Z')
  assert.ok(!JSON.stringify(okSnap).includes('CONFIDENTIAL_PROMPT_TEXT'))

  // Transient outage: keep last confirmed agents + original observedAt.
  nowMs += 40_000
  state = 'timeout'
  await poller.pollOnce()
  const staleSnap = poller.getSnapshotForOwner('owner-1')
  assert.equal(staleSnap.projects[0].status, 'unavailable')
  assert.equal(staleSnap.projects[0].observedAt, firstObservedAt)
  assert.equal(staleSnap.projects[0].agents.length, 1)
  assert.equal(staleSnap.projects[0].agents[0].runs[0].id, 'run-agent-alpha-1')

  // Recovery: advance observedAt and update existing run without duplicating.
  nowMs += 15_000
  state = 'ok'
  await poller.pollOnce()
  const recoveredSnap = poller.getSnapshotForOwner('owner-1')
  assert.equal(recoveredSnap.projects[0].status, 'ok')
  assert.equal(recoveredSnap.projects[0].observedAt, new Date(nowMs).toISOString())
  assert.equal(recoveredSnap.projects[0].agents[0].runs.length, 1)

  // Provider revocation: purge agents and null observedAt immediately.
  nowMs += 5_000
  state = 'revoked'
  await poller.pollOnce()
  const forbiddenSnap = poller.getSnapshotForOwner('owner-1')
  assert.equal(forbiddenSnap.projects[0].status, 'forbidden')
  assert.equal(forbiddenSnap.projects[0].observedAt, null)
  assert.deepEqual(forbiddenSnap.projects[0].agents, [])

  assert.ok(!JSON.stringify(logs).includes('CONFIDENTIAL_PROMPT_TEXT'))
})

test('poller enforces single-flight guard and bounded session concurrency', async () => {
  const gate = makeDeferred()
  let agentListCalls = 0
  let inFlightSessions = 0
  let maxInFlightSessions = 0

  const manyBindings = Array.from({ length: 6 }, (_, i) => ({
    projectId: 'team',
    projectName: 'Team',
    profileId: `p-${i}`,
    bindingId: `agent-${i}`,
    displayName: `Agent ${i}`,
    role: 'backend',
  }))

  const adapter = {
    async listAgents() {
      agentListCalls += 1
      await gate.promise
      return manyBindings.map((b) => ({ id: b.bindingId, name: b.displayName }))
    },
    async listPendingApprovals() {
      return []
    },
    async listSessions() {
      inFlightSessions += 1
      if (inFlightSessions > maxInFlightSessions) {
        maxInFlightSessions = inFlightSessions
      }
      await new Promise((r) => setTimeout(r, 15))
      inFlightSessions -= 1
      return []
    },
    async getCliVersion() {
      return '0.3.5'
    },
    getDetectedVersions() {
      return { cliVersion: '0.3.5', serverVersion: '0.3.7' }
    },
  }

  const poller = createDamPoller({
    adapter,
    bindings: manyBindings,
    sessionConcurrency: 2,
  })

  const p1 = poller.pollOnce()
  const p2 = poller.pollOnce()
  const p3 = poller.pollOnce()
  gate.resolve()
  await Promise.all([p1, p2, p3])

  assert.equal(agentListCalls, 1)
  assert.ok(maxInFlightSessions <= 2, `expected <= 2 concurrent session calls, got ${maxInFlightSessions}`)
  assert.ok(maxInFlightSessions >= 2, `expected parallel session calls, got ${maxInFlightSessions}`)
})

test('poller marks only the failing project unavailable on single-agent session error', async () => {
  const adapter = {
    async listAgents() {
      return [
        { id: 'agent-alpha-1', name: 'Dammy' },
        { id: 'agent-beta-1', name: 'Nova' },
      ]
    },
    async listPendingApprovals() {
      return []
    },
    async listSessions(agentId) {
      if (agentId === 'agent-beta-1') {
        throw new DamAdapterError('forbidden', 'denied')
      }
      return []
    },
    async getCliVersion() {
      return '0.3.5'
    },
    getDetectedVersions() {
      return { cliVersion: '0.3.5', serverVersion: '0.3.7' }
    },
  }

  const poller = createDamPoller({
    adapter,
    bindings: BINDINGS,
  })

  await poller.pollOnce()
  const alphaSnap = poller.getSnapshotForOwner('owner-1')
  const betaSnap = poller.getSnapshotForOwner('owner-2')
  assert.equal(alphaSnap.projects[0].status, 'ok')
  assert.equal(betaSnap.projects[0].status, 'forbidden')
  assert.equal(betaSnap.projects[0].observedAt, null)
  assert.deepEqual(betaSnap.projects[0].agents, [])
})

test('poller populates optional agent state and triggers immediate poll on replaceBindings when running', async () => {
  let listCalls = 0
  const adapter = {
    async listAgents() {
      listCalls += 1
      return [
        { id: 'agent-alpha-1', name: 'Dammy', state: ' running ' },
        { id: 'agent-beta-1', name: 'Nova', state: 'hibernated' },
        { id: 'agent-unknown-1', name: 'Echo', state: '   ' },
        { id: 'agent-missing-1', name: 'Ghost' },
      ]
    },
    async listPendingApprovals() {
      return []
    },
    async listSessions() {
      return []
    },
    async getCliVersion() {
      return '0.3.5'
    },
    getDetectedVersions() {
      return { cliVersion: '0.3.5', serverVersion: '0.3.7' }
    },
  }

  const poller = createDamPoller({
    adapter,
    bindings: [BINDINGS[0]],
    pollIntervalMs: 60_000,
  })
  try {
    poller.start()
    await poller.pollOnce()
    const discovered = poller.getDiscoveredAgents()
    assert.equal(discovered.find((a) => a.damAgentId === 'agent-alpha-1')?.state, 'running')
    assert.equal(discovered.find((a) => a.damAgentId === 'agent-beta-1')?.state, 'hibernated')
    assert.equal('state' in discovered.find((a) => a.damAgentId === 'agent-unknown-1'), false)
    assert.equal('state' in discovered.find((a) => a.damAgentId === 'agent-missing-1'), false)
    assert.equal(listCalls, 1)

    poller.replaceBindings(BINDINGS)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(listCalls, 2)
    assert.equal(poller.getSnapshotForOwner('owner-2').projects[0].agents.length, 1)
  } finally {
    poller.stop()
  }

  let disabledCalls = 0
  const disabledPoller = createDamPoller({
    disabled: true,
    adapter: {
      ...adapter,
      async listAgents() {
        disabledCalls += 1
        return []
      },
    },
    bindings: [BINDINGS[0]],
  })
  disabledPoller.start()
  disabledPoller.replaceBindings(BINDINGS)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(disabledCalls, 0)
})

test('poller.resetForProviderSwitch always clears cache, aborts stale poll, increments generation, and polls when enabled', async () => {
  let providerMode = 'dam'
  let listCalls = 0
  const staleGate = makeDeferred()
  let staleSignal = null

  const adapter = {
    async listAgents(opts) {
      listCalls += 1
      if (listCalls === 2) {
        staleSignal = opts?.signal ?? null
        await staleGate.promise
        return [{ id: 'agent-alpha-1', name: 'StaleDamAgent' }]
      }
      return providerMode === 'bob'
        ? [{ id: 'agent-alpha-1', name: 'BobManager' }]
        : [{ id: 'agent-alpha-1', name: 'DamAgent' }]
    },
    async listPendingApprovals() {
      return []
    },
    async listSessions() {
      return []
    },
    async getCliVersion() {
      return '0.3.5'
    },
    getDetectedVersions() {
      return { cliVersion: '0.3.5', serverVersion: '0.3.7' }
    },
  }

  const poller = createDamPoller({
    adapter,
    bindings: [BINDINGS[0]],
    pollIntervalMs: 60_000,
  })
  try {
    await poller.pollOnce()
    assert.equal(poller.getDiscoveredAgents()[0]?.displayLabel, 'DamAgent')

    // Start an in-flight stale DAM poll
    const stalePoll = poller.pollOnce()
    await new Promise((r) => setTimeout(r, 10))

    // Switch to Bob while disabled is already false: MUST clear cache, abort stale poll, and re-poll
    providerMode = 'bob'
    poller.resetForProviderSwitch(false)
    assert.equal(staleSignal?.aborted, true)
    assert.deepEqual(poller.getDiscoveredAgents(), [])
    assert.equal(poller.getSnapshotForOwner('owner-1').projects[0].status, 'unavailable')

    await new Promise((r) => setTimeout(r, 20))
    assert.equal(poller.getDiscoveredAgents()[0]?.displayLabel, 'BobManager')

    // Resolving the aborted stale poll must NOT overwrite the Bob cache
    staleGate.resolve()
    await stalePoll
    assert.equal(poller.getDiscoveredAgents()[0]?.displayLabel, 'BobManager')

    // Switching to disabled DAM clears cache immediately without polling
    const beforeDisabledCalls = listCalls
    poller.resetForProviderSwitch(true)
    assert.deepEqual(poller.getDiscoveredAgents(), [])
    assert.equal(poller.getSnapshotForOwner('owner-1').projects[0].status, 'unavailable')
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(listCalls, beforeDisabledCalls)
  } finally {
    poller.stop()
  }
})
