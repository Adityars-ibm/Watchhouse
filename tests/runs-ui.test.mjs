import test from 'node:test'
import assert from 'node:assert/strict'
import {
  runControlFixture,
  crashAfterSubmitFixture,
  pauseDuringWorkFixture,
  delayedCancelFixture,
  budgetExhaustedFixture,
  observerOnlyReadOnlyFixture,
} from '../contracts/run-control-fixtures.ts'
import {
  isRunControlSnapshot,
  isCommandReceipt,
  canProjectControl,
  canRunControl,
  requiresConfirmation,
  orderedActivity,
  budgetReached,
} from '../src/runs/validation.ts'
import { runsClient, validSubmission } from '../src/runs/client.ts'
import { simulate } from '../src/runs/fixtures.ts'

const at = '2026-12-19T12:01:00Z'
const commands = [
  'pause',
  'resume',
  'freeze',
  'unfreeze',
  'cancel',
  'reconcile',
  'dispatch',
]
function action(command, confirmed = false) {
  const body = {
    command,
    reason: 'Example',
    idempotencyKey: 'key-1',
    confirmed,
  }
  return ['cancel', 'reconcile'].includes(command)
    ? { kind: 'run', runId: 'run-atlas-ada-1', projectId: 'atlas', body }
    : { kind: 'project', projectId: 'atlas', body }
}
const dispatch = (bindingId) => ({
  kind: 'dispatch',
  projectId: 'atlas',
  body: {
    bindingId,
    projectId: 'atlas',
    taskLabel: 'Example task',
    idempotencyKey: 'key-2',
  },
})

test('all six snapshots validate with their exact version and source', () => {
  for (const make of [
    runControlFixture,
    crashAfterSubmitFixture,
    pauseDuringWorkFixture,
    delayedCancelFixture,
    budgetExhaustedFixture,
    observerOnlyReadOnlyFixture,
  ]) {
    const data = make()
    assert.ok(isRunControlSnapshot(data, 'fixture'))
    assert.equal(isRunControlSnapshot(data, 'live'), false)
    assert.ok(isRunControlSnapshot({ ...data, source: 'live' }, 'live'))
    assert.equal(
      isRunControlSnapshot({ ...data, schemaVersion: 1 }, 'fixture'),
      false,
    )
  }
})
test('rejects malformed records, missing blockers, invalid times and unsafe fields', () => {
  for (const edit of [
    (s) => (s.capabilities.canPause = 1),
    (s) => (s.projects[0].autonomyLevel = 5),
    (s) => (s.projects[0].dispatchState = 'running'),
    (s) => (s.profiles[0].reservedReviewPercent = 101),
    (s) => (s.profiles[0].activeRuns = -1),
    (s) => (s.runs[0].state = 'blocked'),
    (s) => (s.runs[0].state = 'done'),
    (s) => (s.runs[0].leaseFencingToken = -1),
    (s) => (s.runs[0].state = 'reconciling'),
    (s) => (s.runs[0].room = 'server'),
    (s) => (s.runs[0].updatedAt = '2026-02-30T08:00:00Z'),
    (s) => (s.runs[0].terminalConfirmedAt = at),
    (s) => (s.runs[0].prompt = 'hidden'),
    (s) => s.runs.push(s.runs[0]),
    (s) => (s.activity[0].kind = 'submit'),
    (s) => (s.activity[0].actor = 'admin'),
    (s) => (s.activity[0].sequence = -1),
    (s) => (s.runs[0].projectId = 'missing'),
    (s) => (s.activity = null),
  ]) {
    const s = runControlFixture()
    edit(s)
    assert.equal(isRunControlSnapshot(s, 'fixture'), false, String(edit))
  }
})
test('hybrid budgets reject invalid amounts and enforce either cap including zero cost', () => {
  for (const key of ['spendUsd', 'spendCapUsd', 'tokensUsed', 'tokenCap']) {
    for (const invalid of [-1, null, Infinity, NaN, '0']) {
      for (const get of [(s) => s.projects[0].budget, (s) => s.runs[0].usage]) {
        const data = runControlFixture()
        get(data)[key] = invalid
        assert.equal(isRunControlSnapshot(data, 'fixture'), false)
      }
    }
  }
  const s = budgetExhaustedFixture(),
    p = s.projects[1]
  assert.equal(p.budget.spendUsd, 0)
  assert.ok(budgetReached(p.budget))
  assert.equal(canProjectControl(p, s.capabilities, 'dispatch'), false)
  assert.ok(budgetReached({ ...p.budget, budgetExhausted: false }))
  assert.ok(
    budgetReached({
      ...p.budget,
      budgetExhausted: false,
      tokensUsed: 0,
      spendUsd: 8,
    }),
  )
})
test('observer-only, missing capabilities and autonomy zero prohibit mutations independently', () => {
  const data = runControlFixture(),
    c = data.capabilities,
    p = data.projects[0],
    observer = observerOnlyReadOnlyFixture()
  for (const cmd of commands) {
    assert.equal(canProjectControl(p, { ...c, runControl: false }, cmd), false)
    assert.equal(canProjectControl({ ...p, autonomyLevel: 0 }, c, cmd), false)
    assert.equal(
      canProjectControl(observer.projects[0], observer.capabilities, cmd),
      false,
    )
  }
  for (const [cmd, flag] of [
    ['pause', 'canPause'],
    ['cancel', 'canCancel'],
    ['freeze', 'canFreeze'],
    ['dispatch', 'canDispatch'],
  ]) {
    assert.equal(canProjectControl(p, c, cmd), true)
    assert.equal(canProjectControl(p, { ...c, [flag]: false }, cmd), false)
  }
  assert.equal(simulate(observer, action('freeze', true), at), null)
})
test('freeze and cancel require explicit confirmation at the transport boundary', async () => {
  assert.deepEqual(commands.filter(requiresConfirmation), ['freeze', 'cancel'])
  const data = runControlFixture()
  const api = runsClient(() => assert.fail('no HTTP expected'))
  for (const cmd of ['freeze', 'cancel']) {
    assert.equal(simulate(data, action(cmd), at), null)
    await assert.rejects(
      api.submit(
        { ...data, source: 'live' },
        action(cmd),
        new AbortController().signal,
      ),
      { status: 422 },
    )
    assert.ok(isCommandReceipt(simulate(data, action(cmd, true), at).receipt))
  }
  const frozen = simulate(data, action('freeze', true), at).snapshot
  assert.ok(
    canProjectControl(frozen.projects[0], data.capabilities, 'unfreeze'),
  )
  assert.equal(
    canProjectControl(frozen.projects[0], data.capabilities, 'resume'),
    false,
  )
  assert.equal(validSubmission(frozen, dispatch('agent-atlas-ada')), false)
})
test('paused dispatch preserves active runs, prevents new work and permits resume', () => {
  const s = pauseDuringWorkFixture()
  assert.equal(s.runs[0].state, 'running')
  assert.equal(validSubmission(s, dispatch('agent-atlas-ada')), false)
  const next = simulate(s, action('resume'), at)
  assert.equal(next.snapshot.projects[0].dispatchState, 'active')
  assert.equal(next.snapshot.runs[0].state, 'running')
  assert.equal(s.projects[0].dispatchState, 'paused')
  assert.equal(next.snapshot.activity[0].sequence, 16)
})
test('reconciling, stalled, unknown, and delayed cancellation never imply a terminal state', () => {
  for (const state of [
    'reconciling',
    'stalled',
    'unknown',
    'cancel_requested',
  ]) {
    const data =
      state === 'cancel_requested'
        ? delayedCancelFixture()
        : state === 'reconciling'
          ? crashAfterSubmitFixture()
          : runControlFixture()
    data.runs[0].state = state
    assert.ok(isRunControlSnapshot(data, 'fixture'))
    assert.equal(
      canRunControl(
        data.projects[0],
        data.capabilities,
        data.runs[0],
        'cancel',
      ),
      false,
    )
    const { snapshot, receipt } = simulate(
      data,
      action('reconcile'),
      '2027-01-01T00:00:00Z',
    )
    assert.ok(receipt.requiresReconciliation)
    assert.equal(snapshot.runs.length, data.runs.length)
    assert.equal(snapshot.runs[0].terminalConfirmedAt, null)
    assert.equal(
      snapshot.runs[0].state,
      state === 'cancel_requested' ? state : 'reconciling',
    )
  }
  const s = runControlFixture()
  for (const state of ['cancelled', 'completed', 'failed']) {
    const row = { ...s.runs[0], state, terminalConfirmedAt: at }
    for (const cmd of ['cancel', 'reconcile'])
      assert.equal(
        canRunControl(s.projects[0], s.capabilities, row, cmd),
        false,
      )
  }
})
test('capacity across projects queues Ada while Nova stays eligible', () => {
  const data = runControlFixture()
  const first = simulate(data, dispatch('agent-atlas-ada'), at)
  assert.equal(first.receipt.state, 'queued')
  assert.equal(first.snapshot.profiles[0].queuedAssignments, 2)
  assert.equal(first.snapshot.profiles[0].activeRuns, 2)
  const second = simulate(first.snapshot, dispatch('agent-atlas-nova'), at)
  assert.equal(second.receipt.state, 'running')
  assert.equal(second.snapshot.profiles[1].activeRuns, 2)
  assert.ok(isRunControlSnapshot(second.snapshot, 'fixture'))
  const over = dispatch('agent-atlas-ada')
  over.body.estimatedTokens = 400001
  assert.equal(validSubmission(data, over), false)
})
test('activity respects project sequence even when an earlier event timestamp is newer', () => {
  const { activity } = crashAfterSubmitFixture()
  const reversed = activity.slice().reverse()
  assert.deepEqual(
    orderedActivity(reversed).map((e) => e.sequence),
    [15, 14, 13, 7],
  )
  assert.equal(reversed[0].sequence, 7)
})
test('receipts validate versions, fields, target state and request correlation', async () => {
  const data = runControlFixture(),
    request = action('cancel', true)
  const { receipt } = simulate(data, request, at)
  assert.ok(isCommandReceipt(receipt))
  for (const patch of [
    { schemaVersion: 1 },
    { state: 'active' },
    { sequence: -1 },
    { confirmedAt: null },
    { accepted: 0 },
    { summary: '' },
    { source: 'fixture' },
  ]) {
    assert.equal(isCommandReceipt({ ...receipt, ...patch }), false)
  }
  for (const patch of [
    { idempotencyKey: 'other' },
    { runId: 'other' },
    { projectId: 'other' },
  ]) {
    const api = runsClient(async () => Response.json({ ...receipt, ...patch }))
    await assert.rejects(
      api.submit(
        { ...data, source: 'live' },
        request,
        new AbortController().signal,
      ),
      { status: 200 },
    )
  }
})
test('live loader rejects fixture fallback and treats server errors as opaque', async () => {
  for (const status of [200, 401, 403, 503]) {
    const api = runsClient(async () =>
      Response.json(
        status === 200 ? runControlFixture() : { error: 'private' },
        { status },
      ),
    )
    await assert.rejects(
      api.load(new AbortController().signal),
      (e) => e.status === status && !e.message.includes('private'),
    )
  }
})
test('same-origin controls and bootstrap send only the intended body and authorization', async () => {
  const s = runControlFixture(),
    signal = new AbortController().signal
  const calls = []
  let response
  const api = runsClient(async (path, options) => {
    calls.push({ path, ...options })
    return Response.json(response ?? {})
  })
  await api.session('synthetic', signal)
  assert.equal(calls[0].headers.Authorization, 'Bearer synthetic')
  assert.equal(calls[0].body, undefined)
  for (const req of [
    action('freeze', true),
    action('cancel', true),
    dispatch('agent-atlas-nova'),
  ]) {
    response = simulate(s, req, at).receipt
    await api.submit({ ...s, source: 'live' }, req, signal)
    assert.deepEqual(JSON.parse(calls.at(-1).body), req.body)
    assert.equal(calls.at(-1).headers.Authorization, undefined)
  }
  assert.deepEqual(
    calls.map((x) => x.path),
    [
      '/api/v1/auth/session',
      '/api/v1/runs/projects/atlas/command',
      '/api/v1/runs/run-atlas-ada-1/command',
      '/api/v1/runs/dispatch',
    ],
  )
  assert.ok(
    calls.every(
      (x) =>
        x.method === 'POST' && x.cache === 'no-store' && x.redirect === 'error',
    ),
  )
})

test('freezing parks in-flight work in the selected project without resolving other outcomes', () => {
  const { snapshot: s, receipt } = simulate(
    runControlFixture(),
    action('freeze', true),
    at,
  )
  assert.ok(receipt.requiresReconciliation)
  assert.ok(isRunControlSnapshot(s, 'fixture'))
  assert.equal(s.projects[0].reconcilingCount, 2)
  assert.equal(s.runs[0].state, 'reconciling')
  assert.equal(s.runs[1].state, 'running')
  const thawed = simulate(s, action('unfreeze'), at)
  assert.equal(thawed.snapshot.runs[0].state, 'reconciling')
  assert.equal(thawed.snapshot.runs[0].terminalConfirmedAt, null)
})
test('repeated checks of a pending cancellation do not double-count or imply completion', () => {
  const first = simulate(delayedCancelFixture(), action('reconcile'), at)
  const next = simulate(first.snapshot, action('reconcile'), at)
  assert.equal(next.snapshot.projects[0].reconcilingCount, 1)
  assert.equal(next.snapshot.runs[0].state, 'cancel_requested')
  assert.equal(next.snapshot.runs[0].terminalConfirmedAt, null)
})
test('unlimited zero caps allow dispatch even after nonzero token usage', () => {
  const s = runControlFixture()
  s.projects[0].budget = {
    spendUsd: 0,
    spendCapUsd: 0,
    tokensUsed: 202333,
    tokenCap: 0,
    zeroCostModel: true,
    budgetExhausted: false,
  }
  assert.equal(budgetReached(s.projects[0].budget), false)
  assert.equal(validSubmission(s, dispatch('agent-atlas-ada')), true)
})
