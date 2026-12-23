import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DamAdapterError } from '../server/dam/cli-adapter.ts'
import { createBobCliAdapter } from '../server/dam/bob-cli-adapter.ts'
import {
  DEFAULT_BOB_AGENTS,
  createBobRunProvider,
  defaultBobProcessStarter,
  formatBobAgentLabel,
  sweepStaleGoalWorkspaces,
} from '../server/runs/bob-run-provider.ts'
import { createRuntimeController } from '../server/runtime-provider.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

function createMockProcess() {
  const stdoutCbs = []
  const stderrCbs = []
  const exitCbs = []
  const signals = []

  const handle = {
    kill(signal) {
      signals.push(signal ?? 'SIGTERM')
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
    signals,
    emitStdout(chunk) {
      for (const cb of stdoutCbs) cb(chunk)
    },
    emitStderr(chunk) {
      for (const cb of stderrCbs) cb(chunk)
    },
    emitExit(code, signal = null) {
      for (const cb of exitCbs) cb(code, signal)
    },
  }
}

function makeSubmitInput(overrides = {}) {
  return {
    runId: 'run-1',
    assignmentId: 'assign-1',
    projectId: 'proj-1',
    bindingId: 'bob-manager',
    damAgentId: 'bob-manager',
    taskLabel: 'Inspect repository status',
    room: 'management',
    pinnedRevision: 1,
    leaseFencingToken: 1,
    idempotencyKey: 'idem-1',
    ...overrides,
  }
}

test('formatBobAgentLabel formats Bob agent identifiers cleanly', () => {
  assert.equal(formatBobAgentLabel('bob-manager'), 'Bob Manager')
  assert.equal(formatBobAgentLabel('bob-researcher'), 'Bob Researcher')
  assert.equal(formatBobAgentLabel('bob_qa_lead'), 'Bob QA Lead')
  assert.equal(formatBobAgentLabel('bob-ui'), 'Bob UI')
  assert.equal(formatBobAgentLabel('bob-api-cli-pr-db'), 'Bob API CLI PR DB')
  assert.deepEqual(DEFAULT_BOB_AGENTS, [
    'bob-manager',
    'bob-researcher',
    'bob-builder',
    'bob-reviewer',
  ])
})

test('BobRunProvider omits --max-turns when maxTurns is not configured', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-provider-default-turns-'))
  try {
    let spawnCall = null
    const provider = createBobRunProvider({
      allowedAgentIds: DEFAULT_BOB_AGENTS,
      workspaceRoot,
      starter: (command, args, options) => {
        spawnCall = { command, args, options }
        return createMockProcess().handle
      },
    })

    const submitted = await provider.submit(makeSubmitInput({ runId: 'r-default-turns' }))
    assert.equal(submitted.accepted, true)
    assert.equal(spawnCall.args.includes('--max-turns'), false)
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('BobRunProvider submit and reconcile transition running -> completed with parsed result and costMicros', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-provider-test-'))
  try {
    let mockProc = null
    let spawnCall = null

    const provider = createBobRunProvider({
      allowedAgentIds: DEFAULT_BOB_AGENTS,
      workspaceRoot,
      maxTurns: 4,
      starter: (command, args, options) => {
        spawnCall = { command, args, options }
        mockProc = createMockProcess()
        return mockProc.handle
      },
    })

    const submitted = await provider.submit(makeSubmitInput({ runId: 'r-ok' }))
    assert.equal(submitted.accepted, true)
    assert.equal(submitted.damSessionId, 'bob-r-ok')
    assert.equal(spawnCall.command, 'bob')
    assert.ok(spawnCall.args.includes('--format'))
    assert.ok(spawnCall.args.includes('json'))
    assert.ok(spawnCall.args.includes('--trust'))
    assert.equal(
      spawnCall.args[spawnCall.args.indexOf('--disable-tool-groups') + 1],
      'subagent,mcp',
    )
    assert.ok(spawnCall.args.includes('--disable-mcp'))
    assert.ok(spawnCall.args.includes('--disable-subagents'))
    assert.equal(spawnCall.args[spawnCall.args.indexOf('--max-turns') + 1], '4')
    assert.equal(spawnCall.options.cwd, join(workspaceRoot, 'proj-1', 'bob-manager'))
    assert.equal(provider.hasSession('bob-r-ok'), true)

    // Still running before exit
    const running = await provider.reconcile({
      runId: 'r-ok',
      assignmentId: 'assign-1',
      projectId: 'proj-1',
      bindingId: 'bob-manager',
      damSessionId: 'bob-r-ok',
    })
    assert.equal(running.found, true)
    assert.equal(running.state, 'running')
    assert.equal(running.damSessionId, 'bob-r-ok')

    // Emit partial log noise + final result line
    mockProc.emitStdout('{"type":"progress","msg":"thinking"}\n')
    mockProc.emitStdout(
      `${JSON.stringify({
        type: 'result',
        timestamp: '2026-12-21T04:01:55.824Z',
        status: 'success',
        stats: {
          task_id: 'task-1',
          duration_ms: 5540,
          session_costs: 0.025516,
          max_cost: 0,
          tool_calls: 0,
        },
        last_message: 'OK',
      })}\n`,
    )
    mockProc.emitExit(0)

    const completed = await provider.reconcile({
      runId: 'r-ok',
      assignmentId: 'assign-1',
      projectId: 'proj-1',
      bindingId: 'bob-manager',
      damSessionId: 'bob-r-ok',
    })
    assert.equal(completed.found, true)
    assert.equal(completed.state, 'completed')
    assert.equal(completed.finalText, 'OK')
    assert.deepEqual(completed.usage, {
      costMicros: 25516,
      tokensUsed: 0,
      zeroCostModel: false,
    })

    const usage = await provider.getUsage({
      runId: 'r-ok',
      projectId: 'proj-1',
      bindingId: 'bob-manager',
      damSessionId: 'bob-r-ok',
    })
    assert.deepEqual(usage, completed.usage)

    const missing = await provider.reconcile({
      runId: 'r-missing',
      assignmentId: 'assign-x',
      projectId: 'proj-1',
      bindingId: 'bob-manager',
      damSessionId: 'bob-r-missing',
    })
    assert.deepEqual(missing, { found: false, damSessionId: null, state: 'unknown' })
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('BobRunProvider marks non-zero exit and malformed output as failed without leaking prompts', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-provider-fail-'))
  try {
    const procs = []
    const provider = createBobRunProvider({
      allowedAgentIds: ['bob-builder'],
      workspaceRoot,
      starter: () => {
        const proc = createMockProcess()
        procs.push(proc)
        return proc.handle
      },
    })

    // Case 1: non-zero exit
    await provider.submit(
      makeSubmitInput({
        runId: 'r-exit-fail',
        bindingId: 'bob-builder',
        damAgentId: 'bob-builder',
        taskLabel: 'TOP_SECRET_TASK_LABEL',
      }),
    )
    procs[0].emitStderr('TOP_SECRET_STDERR_DATA')
    procs[0].emitExit(2)

    const exitFail = await provider.reconcile({
      runId: 'r-exit-fail',
      assignmentId: 'assign-1',
      projectId: 'proj-1',
      bindingId: 'bob-builder',
      damSessionId: 'bob-r-exit-fail',
    })
    assert.equal(exitFail.state, 'failed')
    assert.ok(exitFail.summary?.includes('exit 2'))
    assert.ok(!exitFail.summary?.includes('TOP_SECRET'))

    // Case 2: zero exit with malformed output
    await provider.submit(
      makeSubmitInput({
        runId: 'r-malformed',
        bindingId: 'bob-builder',
        damAgentId: 'bob-builder',
      }),
    )
    procs[1].emitStdout('not valid json\n{"type":"log","message":"still not result"}\n')
    procs[1].emitExit(0)

    const malformed = await provider.reconcile({
      runId: 'r-malformed',
      assignmentId: 'assign-1',
      projectId: 'proj-1',
      bindingId: 'bob-builder',
      damSessionId: 'bob-r-malformed',
    })
    assert.equal(malformed.state, 'failed')
    assert.equal(malformed.finalText, undefined)
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('BobRunProvider classifies empty output as failed, max_turns/blocked replies as blocked, and uses real summary', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-provider-states-'))
  try {
    const procs = []
    const provider = createBobRunProvider({
      allowedAgentIds: ['bob-builder'],
      workspaceRoot,
      starter: () => {
        const proc = createMockProcess()
        procs.push(proc)
        return proc.handle
      },
    })

    // Case 1: empty last_message -> failed
    await provider.submit(makeSubmitInput({ runId: 'r-empty', bindingId: 'bob-builder', damAgentId: 'bob-builder' }))
    procs[0].emitStdout(`${JSON.stringify({ type: 'result', status: 'success', last_message: '   ' })}\n`)
    procs[0].emitExit(0)
    const emptyRes = await provider.reconcile({
      runId: 'r-empty',
      assignmentId: 'assign-1',
      projectId: 'proj-1',
      bindingId: 'bob-builder',
      damSessionId: 'bob-r-empty',
    })
    assert.equal(emptyRes.state, 'failed')
    assert.match(emptyRes.summary ?? '', /empty output/i)

    // Case 2: max_turns status -> blocked
    await provider.submit(makeSubmitInput({ runId: 'r-maxturns', bindingId: 'bob-builder', damAgentId: 'bob-builder' }))
    procs[1].emitStdout(`${JSON.stringify({ type: 'result', status: 'max_turns', last_message: 'Stopped halfway' })}\n`)
    procs[1].emitExit(0)
    const maxTurnsRes = await provider.reconcile({
      runId: 'r-maxturns',
      assignmentId: 'assign-1',
      projectId: 'proj-1',
      bindingId: 'bob-builder',
      damSessionId: 'bob-r-maxturns',
    })
    assert.equal(maxTurnsRes.state, 'blocked')
    assert.match(maxTurnsRes.summary ?? '', /max_turns/i)

    // Case 3: blocked headless reply -> blocked
    const blockedMsg = 'I cannot proceed because the workspace is empty. Please provide the repository.'
    await provider.submit(makeSubmitInput({ runId: 'r-blocked', bindingId: 'bob-builder', damAgentId: 'bob-builder' }))
    procs[2].emitStdout(`${JSON.stringify({ type: 'result', status: 'success', last_message: blockedMsg })}\n`)
    procs[2].emitExit(0)
    const blockedRes = await provider.reconcile({
      runId: 'r-blocked',
      assignmentId: 'assign-1',
      projectId: 'proj-1',
      bindingId: 'bob-builder',
      damSessionId: 'bob-r-blocked',
    })
    assert.equal(blockedRes.state, 'blocked')
    assert.match(blockedRes.summary ?? '', /cannot proceed/i)

    // Case 4: genuine completion surfaces real excerpt in summary
    const okMsg = 'Added sin, cos, and sqrt operations to calculator engine.'
    await provider.submit(makeSubmitInput({ runId: 'r-summary', bindingId: 'bob-builder', damAgentId: 'bob-builder' }))
    procs[3].emitStdout(`${JSON.stringify({ type: 'result', status: 'success', last_message: okMsg })}\n`)
    procs[3].emitExit(0)
    const okRes = await provider.reconcile({
      runId: 'r-summary',
      assignmentId: 'assign-1',
      projectId: 'proj-1',
      bindingId: 'bob-builder',
      damSessionId: 'bob-r-summary',
    })
    assert.equal(okRes.state, 'completed')
    assert.equal(okRes.summary, okMsg)
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('BobRunProvider cancel sends SIGTERM and keeps cancelled terminal state', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-provider-cancel-'))
  try {
    let mockProc = null
    let now = 1_700_000_000_000
    const provider = createBobRunProvider({
      allowedAgentIds: ['bob-reviewer'],
      workspaceRoot,
      clock: () => now,
      starter: () => {
        mockProc = createMockProcess()
        return mockProc.handle
      },
    })

    const unknownCancel = await provider.cancel({
      runId: 'missing',
      projectId: 'proj-1',
      bindingId: 'bob-reviewer',
      damSessionId: 'bob-missing',
      leaseFencingToken: 1,
      reason: 'stop',
    })
    assert.equal(unknownCancel.confirmed, false)
    assert.equal(unknownCancel.timedOut, false)

    await provider.submit(
      makeSubmitInput({
        runId: 'r-cancel',
        bindingId: 'bob-reviewer',
        damAgentId: 'bob-reviewer',
      }),
    )

    const cancelResult = await provider.cancel({
      runId: 'r-cancel',
      projectId: 'proj-1',
      bindingId: 'bob-reviewer',
      damSessionId: 'bob-r-cancel',
      leaseFencingToken: 1,
      reason: 'owner stop',
    })
    assert.equal(cancelResult.confirmed, true)
    assert.equal(cancelResult.terminalState, 'cancelled')
    assert.equal(cancelResult.confirmedAt, new Date(now).toISOString())
    assert.deepEqual(mockProc.signals, ['SIGTERM'])

    // Even if process later exits 0 with success result, cancelled stays cancelled
    mockProc.emitStdout(
      `${JSON.stringify({
        type: 'result',
        status: 'success',
        last_message: 'late output',
        stats: { session_costs: 0 },
      })}\n`,
    )
    mockProc.emitExit(0)

    const afterExit = await provider.reconcile({
      runId: 'r-cancel',
      assignmentId: 'assign-1',
      projectId: 'proj-1',
      bindingId: 'bob-reviewer',
      damSessionId: 'bob-r-cancel',
    })
    assert.equal(afterExit.state, 'cancelled')
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('BobRunProvider enforces allowlist and supports bindingToAgentId resolution', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-provider-allow-'))
  try {
    const provider = createBobRunProvider({
      allowedAgentIds: ['bob-researcher'],
      bindingToAgentId: { 'binding-res': 'bob-researcher' },
      workspaceRoot,
      starter: () => createMockProcess().handle,
    })

    assert.equal(provider.isAllowedAgent('bob-researcher'), true)
    assert.equal(provider.isAllowedAgent('bob-unknown'), false)

    await assert.rejects(
      () =>
        provider.submit(
          makeSubmitInput({
            runId: 'r-forbidden',
            bindingId: 'unknown-binding',
            damAgentId: 'bob-evil',
          }),
        ),
      (err) => err instanceof DamAdapterError && err.code === 'forbidden',
    )

    const resolved = await provider.submit(
      makeSubmitInput({
        runId: 'r-mapped',
        bindingId: 'binding-res',
        damAgentId: '',
      }),
    )
    assert.equal(resolved.accepted, true)
    assert.equal(provider.getObservedSessions('bob-researcher').length, 1)
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('createBobCliAdapter discovers agents, sessions, pending approvals, and caches version', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-cli-adapter-'))
  try {
    const procs = []
    const provider = createBobRunProvider({
      allowedAgentIds: ['bob-manager', 'bob-builder'],
      workspaceRoot,
      starter: () => {
        const p = createMockProcess()
        procs.push(p)
        return p.handle
      },
    })

    let versionCalls = 0
    const adapter = createBobCliAdapter({
      provider,
      getVersion: async () => {
        versionCalls += 1
        return '1.2.3'
      },
    })

    const initialAgents = await adapter.listAgents()
    assert.deepEqual(initialAgents, [
      { id: 'bob-manager', name: 'Bob Manager', state: 'idle', disabled: false, overBudget: false },
      { id: 'bob-builder', name: 'Bob Builder', state: 'idle', disabled: false, overBudget: false },
    ])
    assert.deepEqual(await adapter.listPendingApprovals(), [])

    await provider.submit(makeSubmitInput({ runId: 'r-live' }))
    const activeAgents = await adapter.listAgents()
    assert.equal(activeAgents[0].state, 'running')
    assert.equal(activeAgents[1].state, 'idle')

    const sessions = await adapter.listSessions('bob-manager')
    assert.equal(sessions.length, 1)
    assert.equal(sessions[0].sessionId, 'bob-r-live')
    assert.equal(sessions[0].title, null)
    assert.equal(sessions[0].running, true)

    assert.equal(await adapter.getCliVersion(), '1.2.3')
    assert.equal(await adapter.getCliVersion(), '1.2.3')
    assert.equal(versionCalls, 1)
    assert.deepEqual(adapter.getDetectedVersions(), {
      cliVersion: '1.2.3',
      serverVersion: 'bob-local',
    })
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('createRuntimeController persists provider in SQLite, routes adapters/runs, and rejects unavailable Bob', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'runtime-controller-'))
  const dbPath = join(tempDir, 'watchhouse.sqlite')
  const workspaceRoot = join(tempDir, 'bob-ws')

  const makeMocks = () => {
    const bobProvider = createBobRunProvider({
      allowedAgentIds: ['bob-manager'],
      workspaceRoot,
      starter: () => createMockProcess().handle,
    })
    const bobCliAdapter = createBobCliAdapter({
      provider: bobProvider,
      getVersion: async () => '2.0.0',
    })

    const damCalls = []
    const damCliAdapter = {
      listAgents: async () => {
        damCalls.push('listAgents')
        return [{ id: 'agent-dam-1', name: 'DAM Agent', state: 'idle' }]
      },
      listPendingApprovals: async () => {
        damCalls.push('listPendingApprovals')
        return []
      },
      listSessions: async (agentId) => {
        damCalls.push(`listSessions:${agentId}`)
        return []
      },
      getCliVersion: async () => '0.3.7',
      getDetectedVersions: () => ({ cliVersion: '0.3.7', serverVersion: '0.3.7' }),
    }
    const damRunProvider = {
      submit: async (input) => {
        damCalls.push(`submit:${input.runId}`)
        return { accepted: true, damSessionId: `dam-${input.runId}` }
      },
      cancel: async (input) => {
        damCalls.push(`cancel:${input.damSessionId}`)
        return { confirmed: true, terminalState: 'cancelled' }
      },
      reconcile: async (input) => {
        damCalls.push(`reconcile:${input.damSessionId}`)
        return { found: true, damSessionId: input.damSessionId, state: 'completed' }
      },
      getUsage: async (input) => {
        damCalls.push(`getUsage:${input.damSessionId}`)
        return { costMicros: 500, tokensUsed: 100, zeroCostModel: false }
      },
    }

    return { bobProvider, bobCliAdapter, damCliAdapter, damRunProvider, damCalls }
  }

  try {
    const store1 = openRegistryStore({ dbPath })
    const mocks1 = makeMocks()
    const controller1 = createRuntimeController({
      store: store1,
      initialProvider: 'dam',
      bobAvailable: true,
      damConfigured: true,
      bobCliAdapter: mocks1.bobCliAdapter,
      damCliAdapter: mocks1.damCliAdapter,
      bobRunProvider: mocks1.bobProvider,
      damRunProvider: mocks1.damRunProvider,
    })

    assert.deepEqual(controller1.getState(), {
      provider: 'dam',
      bobAvailable: true,
      damConfigured: true,
    })
    assert.equal((await controller1.cliAdapter.listAgents())[0].id, 'agent-dam-1')

    // Switch to bob and submit a Bob run
    const updated = controller1.setProvider('bob')
    assert.equal(updated.provider, 'bob')
    assert.equal((await controller1.cliAdapter.listAgents())[0].id, 'bob-manager')
    const bobSubmit = await controller1.runProvider.submit(makeSubmitInput({ runId: 'r-bob-1' }))
    assert.equal(bobSubmit.damSessionId, 'bob-r-bob-1')

    const earlierDam = { runId:'old-dam', projectId:'proj-1', bindingId:'agent-dam-1', assignmentId:'a', damSessionId:'dam-before-bob' }
    await controller1.runProvider.reconcile(earlierDam)
    await controller1.runProvider.getUsage(earlierDam)
    await controller1.runProvider.cancel(earlierDam)
    assert.deepEqual(mocks1.damCalls.slice(-3), [
      'reconcile:dam-before-bob', 'getUsage:dam-before-bob', 'cancel:dam-before-bob',
    ])

    // Switch back to dam; existing bob-* session still routes reconcile/cancel to Bob
    controller1.setProvider('dam')
    const bobReconcile = await controller1.runProvider.reconcile({
      runId: 'r-bob-1',
      assignmentId: 'assign-1',
      projectId: 'proj-1',
      bindingId: 'bob-manager',
      damSessionId: 'bob-r-bob-1',
    })
    assert.equal(bobReconcile.found, true)
    assert.equal(bobReconcile.damSessionId, 'bob-r-bob-1')
    assert.ok(!mocks1.damCalls.includes('reconcile:bob-r-bob-1'))

    // Persist bob before reopening
    controller1.setProvider('bob')
    store1.close()

    // Reopen store and verify persistence
    const store2 = openRegistryStore({ dbPath })
    const mocks2 = makeMocks()
    const controller2 = createRuntimeController({
      store: store2,
      initialProvider: 'dam',
      bobAvailable: true,
      damConfigured: true,
      bobCliAdapter: mocks2.bobCliAdapter,
      damCliAdapter: mocks2.damCliAdapter,
      bobRunProvider: mocks2.bobProvider,
      damRunProvider: mocks2.damRunProvider,
    })
    assert.equal(controller2.getState().provider, 'bob')
    store2.close()

    // Reject bob when bobAvailable is false
    const store3 = openRegistryStore({ dbPath: ':memory:' })
    const mocks3 = makeMocks()
    const controller3 = createRuntimeController({
      store: store3,
      initialProvider: 'dam',
      bobAvailable: false,
      damConfigured: true,
      bobCliAdapter: mocks3.bobCliAdapter,
      damCliAdapter: mocks3.damCliAdapter,
      bobRunProvider: mocks3.bobProvider,
      damRunProvider: mocks3.damRunProvider,
    })
    assert.throws(() => controller3.setProvider('bob'), /not available/i)
    store3.close()
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('persistent Bob workspace survives across all terminal paths and syncs governed files', async (t) => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-goal-test-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  let prevCwd
  for (const mode of ['success', 'failure', 'cancel', 'throw']) {
    const proc = createMockProcess()
    let cwd
    const provider = createBobRunProvider({
      workspaceRoot,
      allowedAgentIds: DEFAULT_BOB_AGENTS,
      starter: (_cmd, _args, options) => {
        cwd = options.cwd
        if (mode === 'throw') throw Error('failed')
        return proc.handle
      },
    })
    const input = makeSubmitInput({ planning: { managerId: 'g', stage: 'manage', evidence: [] } })
    if (mode === 'throw') await assert.rejects(provider.submit(input))
    else {
      const submitted = await provider.submit(input)
      if (mode === 'cancel')
        await provider.cancel({ ...input, damSessionId: submitted.damSessionId, reason: 'stop' })
      assert.ok(existsSync(cwd))
      proc.emitExit(mode === 'success' ? 0 : 1)
    }
    assert.equal(cwd, join(workspaceRoot, 'proj-1', 'bob-manager'))
    if (prevCwd) assert.equal(cwd, prevCwd)
    prevCwd = cwd
    assert.equal(existsSync(cwd), true)
    assert.equal(existsSync(join(cwd, 'IDENTITY.md')), true)
    assert.equal(existsSync(join(cwd, 'AGENTS.md')), true)
    assert.equal(existsSync(join(cwd, '.bob', 'memory', 'watchhouse-recall.md')), true)
  }
})

test('BobRunProvider supports configured project/binding workspaces with boundary checks and enableMcp opt-in', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'bob-ws-config-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const workspaceRoot = join(base, 'bob-root')
  const allowedRoot = join(base, 'repos')
  const projectRepo = join(allowedRoot, 'proj-a')
  const bindingRepo = join(allowedRoot, 'binding-a')
  const outsideRepo = join(base, 'outside')
  mkdirSync(projectRepo, { recursive: true })
  mkdirSync(bindingRepo, { recursive: true })
  mkdirSync(outsideRepo, { recursive: true })

  const spawns = []
  const procs = []
  const provider = createBobRunProvider({
    allowedAgentIds: DEFAULT_BOB_AGENTS,
    workspaceRoot,
    projectWorkspaces: { 'proj-1': projectRepo, 'proj-outside': outsideRepo },
    bindingWorkspaces: { 'bob-builder': bindingRepo },
    allowedWorkspaceRoots: [allowedRoot],
    enableMcp: true,
    starter: (cmd, args, opts) => {
      spawns.push({ cmd, args, opts })
      const p = createMockProcess()
      procs.push(p)
      return p.handle
    },
  })

  // Project workspace used, --disable-mcp omitted, --disable-tool-groups subagent only, directory preserved on exit
  await provider.submit(makeSubmitInput({ runId: 'r-proj', projectId: 'proj-1' }))
  assert.equal(spawns[0].opts.cwd, realpathSync(projectRepo))
  assert.ok(spawns[0].args.includes('--trust'))
  assert.equal(
    spawns[0].args[spawns[0].args.indexOf('--disable-tool-groups') + 1],
    'subagent',
  )
  assert.equal(spawns[0].args.includes('--disable-mcp'), false)
  procs[0].emitStdout(`${JSON.stringify({ type: 'result', status: 'success', last_message: 'Done' })}\n`)
  procs[0].emitExit(0)
  assert.equal(existsSync(projectRepo), true)

  // Binding workspace overrides project workspace
  await provider.submit(
    makeSubmitInput({
      runId: 'r-bind',
      projectId: 'proj-1',
      bindingId: 'bob-builder',
      damAgentId: 'bob-builder',
    }),
  )
  assert.equal(spawns[1].opts.cwd, realpathSync(bindingRepo))

  // Outside allowedWorkspaceRoots rejected with forbidden
  await assert.rejects(
    () => provider.submit(makeSubmitInput({ runId: 'r-out', projectId: 'proj-outside' })),
    (err) => err instanceof DamAdapterError && err.code === 'forbidden',
  )
})

test('BobRunProvider persists session metadata and recovers orphaned running runs on restart', async (t) => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-persist-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  const procs = []
  const provider1 = createBobRunProvider({
    allowedAgentIds: DEFAULT_BOB_AGENTS,
    workspaceRoot,
    starter: () => {
      const p = createMockProcess()
      procs.push(p)
      return p.handle
    },
  })

  await provider1.submit(makeSubmitInput({ runId: 'r-done' }))
  procs[0].emitStdout(
    `${JSON.stringify({
      type: 'result',
      status: 'success',
      last_message: 'Finished cleanly',
      stats: { session_costs: 0.01 },
    })}\n`,
  )
  procs[0].emitExit(0)

  // Submit another run and simulate hard crash before exit
  await provider1.submit(makeSubmitInput({ runId: 'r-orphan' }))

  // Restart with a fresh provider instance sharing workspaceRoot
  const provider2 = createBobRunProvider({
    allowedAgentIds: DEFAULT_BOB_AGENTS,
    workspaceRoot,
    starter: () => createMockProcess().handle,
  })

  const doneRec = await provider2.reconcile({
    runId: 'r-done',
    assignmentId: 'assign-1',
    projectId: 'proj-1',
    bindingId: 'bob-manager',
    damSessionId: 'bob-r-done',
  })
  assert.equal(doneRec.found, true)
  assert.equal(doneRec.state, 'completed')
  assert.equal(doneRec.finalText, 'Finished cleanly')

  const orphanRec = await provider2.reconcile({
    runId: 'r-orphan',
    assignmentId: 'assign-1',
    projectId: 'proj-1',
    bindingId: 'bob-manager',
    damSessionId: 'bob-r-orphan',
  })
  assert.equal(orphanRec.found, true)
  assert.equal(orphanRec.state, 'failed')
  assert.match(orphanRec.summary ?? '', /interrupted by server restart/i)

  // Never-started session still returns not found
  const missingRec = await provider2.reconcile({
    runId: 'r-never',
    assignmentId: 'assign-1',
    projectId: 'proj-1',
    bindingId: 'bob-manager',
    damSessionId: 'bob-r-never',
  })
  assert.deepEqual(missingRec, { found: false, damSessionId: null, state: 'unknown' })
})

test('sweepStaleGoalWorkspaces removes stale goal-* dirs, preserves fresh dirs, and skips symlinks', (t) => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-sweep-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  const agentDir = join(workspaceRoot, 'bob-manager')
  const staleDir = join(agentDir, 'goal-stale1')
  const freshDir = join(agentDir, 'goal-fresh1')
  const keepDir = join(agentDir, 'other-dir')
  const externalDir = join(workspaceRoot, 'external-target')
  const symlinkDir = join(agentDir, 'goal-symlink')
  mkdirSync(staleDir, { recursive: true })
  mkdirSync(freshDir, { recursive: true })
  mkdirSync(keepDir, { recursive: true })
  mkdirSync(externalDir, { recursive: true })
  symlinkSync(externalDir, symlinkDir)

  const nowMs = Date.now()
  const twoHoursAgo = new Date(nowMs - 2 * 60 * 60 * 1000)
  utimesSync(staleDir, twoHoursAgo, twoHoursAgo)

  const removed = sweepStaleGoalWorkspaces(workspaceRoot, {
    maxAgeMs: 60 * 60 * 1000,
    clock: () => nowMs,
  })
  assert.equal(removed, 1)
  assert.equal(existsSync(staleDir), false)
  assert.equal(existsSync(freshDir), true)
  assert.equal(existsSync(keepDir), true)
  assert.equal(existsSync(externalDir), true)
})

test('BobRunProvider fires onSessionStateChange immediately on subprocess exit', async (t) => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-exit-cb-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  const events = []
  const procs = []
  const provider = createBobRunProvider({
    allowedAgentIds: DEFAULT_BOB_AGENTS,
    workspaceRoot,
    onSessionStateChange: (ev) => events.push(ev),
    starter: () => {
      const p = createMockProcess()
      procs.push(p)
      return p.handle
    },
  })

  await provider.submit(makeSubmitInput({ runId: 'r-cb-ok' }))
  procs[0].emitStdout(`${JSON.stringify({ type: 'result', status: 'success', last_message: 'Done' })}\n`)
  procs[0].emitExit(0)

  await provider.submit(makeSubmitInput({ runId: 'r-cb-fail' }))
  procs[1].emitExit(1)

  assert.deepEqual(events, [
    { runId: 'r-cb-ok', sessionId: 'bob-r-cb-ok', agentId: 'bob-manager', state: 'completed' },
    { runId: 'r-cb-fail', sessionId: 'bob-r-cb-fail', agentId: 'bob-manager', state: 'failed' },
  ])
})

test('createRuntimeController routes mid-flight dam -> bob -> dam strictly by session ID', async (t) => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'runtime-switch-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  const store = openRegistryStore({ dbPath: ':memory:' })
  t.after(() => store.close())

  const damCalls = []
  const bobProvider = createBobRunProvider({
    allowedAgentIds: ['bob-manager'],
    workspaceRoot,
    starter: () => createMockProcess().handle,
  })
  const bobCliAdapter = createBobCliAdapter({ provider: bobProvider, getVersion: async () => '2.0.0' })
  const damCliAdapter = {
    listAgents: async () => [{ id: 'dam-1', name: 'DAM', state: 'idle' }],
    listPendingApprovals: async () => [],
    listSessions: async () => [],
    getCliVersion: async () => '0.3.7',
    getDetectedVersions: () => ({ cliVersion: '0.3.7', serverVersion: '0.3.7' }),
  }
  const damRunProvider = {
    submit: async (input) => {
      damCalls.push(`submit:${input.runId}`)
      return { accepted: true, damSessionId: `dam-sess-${input.runId}` }
    },
    cancel: async (input) => {
      damCalls.push(`cancel:${input.damSessionId}`)
      return { confirmed: true, terminalState: 'cancelled' }
    },
    reconcile: async (input) => {
      damCalls.push(`reconcile:${input.damSessionId}`)
      return { found: true, damSessionId: input.damSessionId, state: 'running' }
    },
    getUsage: async (input) => {
      damCalls.push(`getUsage:${input.damSessionId}`)
      return { costMicros: 10, tokensUsed: 5, zeroCostModel: false }
    },
  }

  const controller = createRuntimeController({
    store,
    initialProvider: 'dam',
    bobAvailable: true,
    damConfigured: true,
    bobCliAdapter,
    damCliAdapter,
    bobRunProvider: bobProvider,
    damRunProvider,
  })

  // Start on DAM, submit a DAM run
  await controller.runProvider.submit(makeSubmitInput({ runId: 'd-1' }))
  // Switch DAM -> Bob, submit a Bob run
  controller.setProvider('bob')
  await controller.runProvider.submit(makeSubmitInput({ runId: 'b-1' }))

  // While on Bob: non-Bob session ID routes to DAM; null routes to active (Bob)
  await controller.runProvider.reconcile({
    runId: 'd-1',
    assignmentId: 'a',
    projectId: 'proj-1',
    bindingId: 'dam-1',
    damSessionId: 'dam-sess-d-1',
  })
  assert.ok(damCalls.includes('reconcile:dam-sess-d-1'))

  const nullOnBob = await controller.runProvider.reconcile({
    runId: 'b-1',
    assignmentId: 'a',
    projectId: 'proj-1',
    bindingId: 'bob-manager',
    damSessionId: null,
  })
  assert.equal(nullOnBob.damSessionId, 'bob-b-1')

  // Switch Bob -> DAM: bob-* session ID still routes to Bob; null routes to active (DAM)
  controller.setProvider('dam')
  const bobOnDam = await controller.runProvider.reconcile({
    runId: 'b-1',
    assignmentId: 'a',
    projectId: 'proj-1',
    bindingId: 'bob-manager',
    damSessionId: 'bob-b-1',
  })
  assert.equal(bobOnDam.damSessionId, 'bob-b-1')
  assert.equal(damCalls.includes('reconcile:bob-b-1'), false)

  await controller.runProvider.reconcile({
    runId: 'd-null',
    assignmentId: 'a',
    projectId: 'proj-1',
    bindingId: 'dam-1',
    damSessionId: null,
  })
  assert.ok(damCalls.includes('reconcile:null'))
})

test('defaultBobProcessStarter ignores stdin so child processes receive immediate EOF', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'bob-stdin-eof-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))

  const handle = defaultBobProcessStarter(
    process.execPath,
    [
      '-e',
      'let data = ""; process.stdin.on("data", (c) => { data += c; }); process.stdin.on("end", () => { process.stdout.write("EOF:" + data.length); }); process.stdin.resume();',
    ],
    { cwd },
  )

  let stdout = ''
  handle.onStdout((chunk) => {
    stdout += chunk
  })

  const exit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      handle.kill('SIGKILL')
      reject(new Error('Child process hung waiting on stdin'))
    }, 3_000)
    handle.onExit((code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal })
    })
  })

  assert.equal(exit.code, 0)
  assert.equal(exit.signal, null)
  assert.equal(stdout, 'EOF:0')
})

test('BobRunProvider registerAgent validates IDs, enables discovery and execution, and preserves static allowlist', async (t) => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-provider-register-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))

  const provider = createBobRunProvider({
    allowedAgentIds: ['bob-manager'],
    workspaceRoot,
    starter: () => createMockProcess().handle,
  })

  // Unregistered agents remain rejected
  assert.equal(provider.isAllowedAgent('bob-ui-abc123'), false)
  assert.equal(provider.isAllowedAgent('bob-unregistered'), false)
  await assert.rejects(
    () =>
      provider.submit(
        makeSubmitInput({
          runId: 'r-before-register',
          bindingId: 'bob-ui-abc123',
          damAgentId: 'bob-ui-abc123',
        }),
      ),
    (err) => err instanceof DamAdapterError && err.code === 'forbidden',
  )

  // Invalid IDs are rejected by validateAgentId
  for (const badId of ['', '   ', '-flag', 'bob bad', 'bob\nnewline']) {
    assert.throws(
      () => provider.registerAgent(badId),
      (err) => err instanceof DamAdapterError && err.code === 'invalid_input',
    )
  }

  // Registering a trimmed valid ID makes it discoverable and runnable
  provider.registerAgent('  bob-ui-abc123  ')
  assert.equal(provider.isAllowedAgent('bob-ui-abc123'), true)
  const observedIds = provider.getObservedAgents().map((a) => a.id)
  assert.deepEqual(observedIds, ['bob-manager', 'bob-ui-abc123'])
  const uiAgent = provider.getObservedAgents().find((a) => a.id === 'bob-ui-abc123')
  assert.equal(uiAgent?.name, 'Bob UI Abc123')
  assert.equal(uiAgent?.state, 'idle')

  const submitted = await provider.submit(
    makeSubmitInput({
      runId: 'r-after-register',
      bindingId: 'bob-ui-abc123',
      damAgentId: 'bob-ui-abc123',
    }),
  )
  assert.equal(submitted.accepted, true)
  assert.equal(submitted.damSessionId, 'bob-r-after-register')

  // Unregistered agents remain rejected after registering another agent
  assert.equal(provider.isAllowedAgent('bob-still-blocked'), false)
  await assert.rejects(
    () =>
      provider.submit(
        makeSubmitInput({
          runId: 'r-still-blocked',
          bindingId: 'bob-still-blocked',
          damAgentId: 'bob-still-blocked',
        }),
      ),
    (err) => err instanceof DamAdapterError && err.code === 'forbidden',
  )
})

test('BobRunProvider logs sanitized stderr diagnostics and classifies known CLI failures', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-provider-diag-'))
  const originalError = console.error
  const originalLog = console.log
  const errorLines = []
  console.error = (line) => errorLines.push(String(line))
  console.log = () => {}

  try {
    const procs = []
    const provider = createBobRunProvider({
      allowedAgentIds: ['bob-builder'],
      workspaceRoot,
      starter: () => {
        const proc = createMockProcess()
        procs.push(proc)
        return proc.handle
      },
    })

    // Case 1: missing BOB_API_KEY emits clean summary + structured bob_run_failed log without ExperimentalWarning noise
    await provider.submit(
      makeSubmitInput({
        runId: 'r-no-key',
        bindingId: 'bob-builder',
        damAgentId: 'bob-builder',
      }),
    )
    procs[0].emitStderr(
      '(node:12345) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n' +
        '(Use `node --trace-warnings ...` to show where the warning was created)\n' +
        'Error: Bob API key is required. Set BOB_API_KEY environment variable.\n',
    )
    procs[0].emitExit(1)

    const noKeyResult = await provider.reconcile({
      runId: 'r-no-key',
      assignmentId: 'assign-1',
      projectId: 'proj-1',
      bindingId: 'bob-builder',
      damSessionId: 'bob-r-no-key',
    })
    assert.equal(noKeyResult.state, 'failed')
    assert.ok(noKeyResult.summary?.includes('BOB_API_KEY is required'))
    assert.ok(!noKeyResult.summary?.includes('ExperimentalWarning'))

    const noKeyEvent = errorLines
      .map((line) => JSON.parse(line))
      .find((entry) => entry.event === 'bob_run_failed' && entry.runId === 'r-no-key')
    assert.ok(noKeyEvent)
    assert.equal(noKeyEvent.exitCode, 1)
    assert.ok(String(noKeyEvent.stderr).includes('Bob API key is required'))
    assert.ok(!String(noKeyEvent.stderr).includes('ExperimentalWarning'))

    // Case 2: secret-like token in stderr is redacted in logs and omitted from summary
    errorLines.length = 0
    await provider.submit(
      makeSubmitInput({
        runId: 'r-secret-stderr',
        bindingId: 'bob-builder',
        damAgentId: 'bob-builder',
      }),
    )
    procs[1].emitStderr('request failed with sk-secret1234567890abcdef\n')
    procs[1].emitExit(2)

    const secretResult = await provider.reconcile({
      runId: 'r-secret-stderr',
      assignmentId: 'assign-2',
      projectId: 'proj-1',
      bindingId: 'bob-builder',
      damSessionId: 'bob-r-secret-stderr',
    })
    assert.equal(secretResult.state, 'failed')
    assert.equal(secretResult.summary, 'Bob run failed (exit 2)')
    assert.ok(!secretResult.summary?.includes('sk-secret1234567890abcdef'))

    const secretEvent = errorLines
      .map((line) => JSON.parse(line))
      .find((entry) => entry.event === 'bob_run_failed' && entry.runId === 'r-secret-stderr')
    assert.ok(secretEvent)
    assert.ok(!String(secretEvent.stderr).includes('sk-secret1234567890abcdef'))
    assert.ok(String(secretEvent.stderr).includes('[redacted]'))
  } finally {
    console.error = originalError
    console.log = originalLog
    rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('BobRunProvider marks run failed with cost-limit hint when exiting at --max-cost with raw tool output', async (t) => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-max-cost-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  const procs = []
  const provider = createBobRunProvider({
    allowedAgentIds: DEFAULT_BOB_AGENTS,
    workspaceRoot,
    starter: () => {
      const p = createMockProcess()
      procs.push(p)
      return p.handle
    },
  })

  await provider.submit(
    makeSubmitInput({
      runId: 'r-max-cost-cutoff',
      maxCostUsd: 0.1,
      planning: {
        roomId: 'goal-1',
        role: 'architect',
        goal: 'Draft spec',
        evidence: [],
        managerId: 'goal-1',
        stage: 'spec',
      },
    }),
  )
  procs[0].emitStdout(
    JSON.stringify({
      type: 'result',
      status: 'success',
      last_message: 'Contents of file package.json:\n\n1 | {"name":"watchhouse"}',
      stats: { session_costs: 0.11 },
    }) + '\n',
  )
  procs[0].emitExit(0)

  const rec = await provider.reconcile({
    runId: 'r-max-cost-cutoff',
    assignmentId: 'assign-1',
    projectId: 'proj-1',
    bindingId: 'bob-manager',
    damSessionId: 'bob-r-max-cost-cutoff',
  })
  assert.equal(rec.state, 'failed')
  assert.match(rec.summary ?? '', /per-run cost limit \(\$0\.10\)/)
})
