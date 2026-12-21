import type { RunControlSnapshot, ServerCapabilities } from './run-control-v2.ts'

const DEFAULT_NOW = Date.parse('2026-12-19T12:00:00Z')

function fullCapabilities(): ServerCapabilities {
  return {
    appsCli: false,
    agentKept: false,
    runControl: true,
    canDispatch: true,
    canPause: true,
    canCancel: true,
    canFreeze: true,
    mcpCallbacks: true,
  }
}

export function runControlFixture(now = DEFAULT_NOW): RunControlSnapshot {
  const ago = (s: number) => new Date(now - s * 1000).toISOString()
  const ahead = (s: number) => new Date(now + s * 1000).toISOString()
  return {
    schemaVersion: 2,
    source: 'fixture',
    snapshotAt: ago(0),
    capabilities: fullCapabilities(),
    projects: [
      {
        projectId: 'atlas',
        projectName: 'Atlas',
        autonomyLevel: 1,
        dispatchState: 'active',
        budget: {
          spendUsd: 4.2,
          spendCapUsd: 10,
          tokensUsed: 185_000,
          tokenCap: 400_000,
          zeroCostModel: false,
          budgetExhausted: false,
        },
        queuedCount: 1,
        activeCount: 3,
        reconcilingCount: 0,
        sequence: 14,
      },
      {
        projectId: 'beacon',
        projectName: 'Beacon',
        autonomyLevel: 1,
        dispatchState: 'active',
        budget: {
          spendUsd: 0,
          spendCapUsd: 8,
          tokensUsed: 112_000,
          tokenCap: 300_000,
          zeroCostModel: true,
          budgetExhausted: false,
        },
        queuedCount: 0,
        activeCount: 1,
        reconcilingCount: 0,
        sequence: 7,
      },
    ],
    profiles: [
      {
        profileId: 'ada',
        name: 'Ada',
        activeRuns: 2,
        maxConcurrentRuns: 2,
        reservedReviewPercent: 25,
        queuedAssignments: 1,
        exhausted: true,
      },
      {
        profileId: 'nova',
        name: 'Nova',
        activeRuns: 1,
        maxConcurrentRuns: 2,
        reservedReviewPercent: 20,
        queuedAssignments: 0,
        exhausted: false,
      },
    ],
    runs: [
      {
        runId: 'run-atlas-ada-1',
        assignmentId: 'asgn-atlas-1',
        projectId: 'atlas',
        profileId: 'ada',
        bindingId: 'agent-atlas-ada',
        damSessionId: 'sess-atlas-01',
        taskLabel: 'Add idempotency key check',
        room: 'backend',
        isReviewTask: false,
        state: 'running',
        blocker: null,
        leaseFencingToken: 7,
        leaseExpiresAt: ahead(90),
        pinnedRevision: 3,
        startedAt: ago(180),
        updatedAt: ago(5),
        lastToolSummary: 'Ran unit tests (12 passed)',
        usage: {
          spendUsd: 2.1,
          spendCapUsd: 5,
          tokensUsed: 84_000,
          tokenCap: 200_000,
          zeroCostModel: false,
          budgetExhausted: false,
        },
        requiresReconciliation: false,
        cancelRequestedAt: null,
        terminalConfirmedAt: null,
        handoffSummary: null,
      },
      {
        runId: 'run-beacon-ada-1',
        assignmentId: 'asgn-beacon-1',
        projectId: 'beacon',
        profileId: 'ada',
        bindingId: 'agent-beacon-ada',
        damSessionId: 'sess-beacon-01',
        taskLabel: 'Compare query latency baseline',
        room: 'backend',
        isReviewTask: false,
        state: 'running',
        blocker: null,
        leaseFencingToken: 3,
        leaseExpiresAt: ahead(75),
        pinnedRevision: 3,
        startedAt: ago(120),
        updatedAt: ago(8),
        lastToolSummary: 'Collected read-only metrics',
        usage: {
          spendUsd: 0,
          spendCapUsd: 8,
          tokensUsed: 112_000,
          tokenCap: 300_000,
          zeroCostModel: true,
          budgetExhausted: false,
        },
        requiresReconciliation: false,
        cancelRequestedAt: null,
        terminalConfirmedAt: null,
        handoffSummary: null,
      },
      {
        runId: 'run-atlas-ada-2',
        assignmentId: 'asgn-atlas-2',
        projectId: 'atlas',
        profileId: 'ada',
        bindingId: 'agent-atlas-ada',
        damSessionId: null,
        taskLabel: 'Audit rollback checklist',
        room: 'review',
        isReviewTask: true,
        state: 'queued',
        blocker: 'Profile at capacity (2/2 active runs)',
        leaseFencingToken: null,
        leaseExpiresAt: null,
        pinnedRevision: 3,
        startedAt: null,
        updatedAt: ago(20),
        lastToolSummary: null,
        usage: {
          spendUsd: 0,
          spendCapUsd: 5,
          tokensUsed: 0,
          tokenCap: 200_000,
          zeroCostModel: false,
          budgetExhausted: false,
        },
        requiresReconciliation: false,
        cancelRequestedAt: null,
        terminalConfirmedAt: null,
        handoffSummary: null,
      },
      {
        runId: 'run-atlas-nova-1',
        assignmentId: 'asgn-atlas-3',
        projectId: 'atlas',
        profileId: 'nova',
        bindingId: 'agent-atlas-nova',
        damSessionId: 'sess-atlas-02',
        taskLabel: 'Synthesize competitive research brief',
        room: 'research',
        isReviewTask: false,
        state: 'running',
        blocker: null,
        leaseFencingToken: 9,
        leaseExpiresAt: ahead(110),
        pinnedRevision: 3,
        startedAt: ago(95),
        updatedAt: ago(3),
        lastToolSummary: 'Submitted MCP progress handoff',
        usage: {
          spendUsd: 2.1,
          spendCapUsd: 4,
          tokensUsed: 101_000,
          tokenCap: 150_000,
          zeroCostModel: false,
          budgetExhausted: false,
        },
        requiresReconciliation: false,
        cancelRequestedAt: null,
        terminalConfirmedAt: null,
        handoffSummary: 'Drafted 3 source-cited comparisons; verifying counterexample.',
      },
    ],
    activity: [
      {
        id: 'evt-14',
        projectId: 'atlas',
        sequence: 14,
        timestamp: ago(3),
        kind: 'mcp_handoff',
        actor: 'agent_mcp',
        runId: 'run-atlas-nova-1',
        bindingId: 'agent-atlas-nova',
        summary: 'Nova recorded structured progress handoff via scoped MCP.',
      },
      {
        id: 'evt-13',
        projectId: 'atlas',
        sequence: 13,
        timestamp: ago(20),
        kind: 'capacity_queued',
        actor: 'supervisor',
        runId: 'run-atlas-ada-2',
        bindingId: 'agent-atlas-ada',
        summary: 'Ada at 2/2 capacity; third assignment queued without blocking Nova.',
      },
      {
        id: 'evt-7',
        projectId: 'beacon',
        sequence: 7,
        timestamp: ago(120),
        kind: 'dispatched',
        actor: 'owner',
        runId: 'run-beacon-ada-1',
        bindingId: 'agent-beacon-ada',
        summary: 'Dispatched Beacon task on zero-cost internal model (token cap active).',
      },
    ],
  }
}

export function crashAfterSubmitFixture(now = DEFAULT_NOW): RunControlSnapshot {
  const snap = runControlFixture(now)
  const ago = (s: number) => new Date(now - s * 1000).toISOString()
  snap.projects[0].reconcilingCount = 1
  snap.runs[0] = {
    ...snap.runs[0],
    damSessionId: null,
    state: 'reconciling',
    blocker: 'Provider submission outcome unknown after worker restart; reconciling before retry.',
    requiresReconciliation: true,
    leaseExpiresAt: ago(15),
    updatedAt: ago(5),
  }
  snap.activity.unshift({
    id: 'evt-15',
    projectId: 'atlas',
    sequence: 15,
    timestamp: ago(5),
    kind: 'reconciling',
    actor: 'supervisor',
    runId: snap.runs[0].runId,
    bindingId: snap.runs[0].bindingId,
    summary: 'Worker restarted after submit; parked for reconciliation without duplicate dispatch.',
  })
  return snap
}

export function pauseDuringWorkFixture(now = DEFAULT_NOW): RunControlSnapshot {
  const snap = runControlFixture(now)
  const ago = (s: number) => new Date(now - s * 1000).toISOString()
  snap.projects[0].dispatchState = 'paused'
  snap.runs[2] = {
    ...snap.runs[2],
    state: 'paused',
    blocker: 'Project dispatches paused by owner',
    updatedAt: ago(2),
  }
  snap.activity.unshift({
    id: 'evt-15',
    projectId: 'atlas',
    sequence: 15,
    timestamp: ago(2),
    kind: 'paused',
    actor: 'owner',
    runId: null,
    bindingId: null,
    summary: 'Owner paused new Atlas dispatches; existing active runs continue visibly.',
  })
  return snap
}

export function delayedCancelFixture(now = DEFAULT_NOW): RunControlSnapshot {
  const snap = runControlFixture(now)
  const ago = (s: number) => new Date(now - s * 1000).toISOString()
  snap.runs[0] = {
    ...snap.runs[0],
    state: 'cancel_requested',
    blocker: 'Cancel request timed out; awaiting provider confirmation of terminal state.',
    cancelRequestedAt: ago(30),
    terminalConfirmedAt: null,
    updatedAt: ago(2),
  }
  snap.activity.unshift({
    id: 'evt-15',
    projectId: 'atlas',
    sequence: 15,
    timestamp: ago(2),
    kind: 'cancel_requested',
    actor: 'owner',
    runId: snap.runs[0].runId,
    bindingId: snap.runs[0].bindingId,
    summary: 'Cancellation requested; provider confirmation still pending.',
  })
  return snap
}

export function budgetExhaustedFixture(now = DEFAULT_NOW): RunControlSnapshot {
  const snap = runControlFixture(now)
  const ago = (s: number) => new Date(now - s * 1000).toISOString()
  snap.projects[1].budget = {
    spendUsd: 0,
    spendCapUsd: 8,
    tokensUsed: 300_000,
    tokenCap: 300_000,
    zeroCostModel: true,
    budgetExhausted: true,
  }
  snap.runs[1] = {
    ...snap.runs[1],
    state: 'blocked',
    blocker: 'Token budget exhausted (300,000 / 300,000 tokens on zero-cost model)',
    usage: {
      spendUsd: 0,
      spendCapUsd: 8,
      tokensUsed: 300_000,
      tokenCap: 300_000,
      zeroCostModel: true,
      budgetExhausted: true,
    },
    updatedAt: ago(4),
  }
  snap.activity.unshift({
    id: 'evt-8',
    projectId: 'beacon',
    sequence: 8,
    timestamp: ago(4),
    kind: 'budget_exhausted',
    actor: 'supervisor',
    runId: snap.runs[1].runId,
    bindingId: snap.runs[1].bindingId,
    summary: 'Beacon token cap reached on zero-cost model; new dispatches halted.',
  })
  return snap
}

export function observerOnlyReadOnlyFixture(now = DEFAULT_NOW): RunControlSnapshot {
  const snap = runControlFixture(now)
  snap.capabilities = {
    appsCli: false,
    agentKept: false,
    runControl: false,
    canDispatch: false,
    canPause: false,
    canCancel: false,
    canFreeze: false,
    mcpCallbacks: false,
  }
  snap.projects = snap.projects.map((p) => ({ ...p, autonomyLevel: 0 }))
  return snap
}
