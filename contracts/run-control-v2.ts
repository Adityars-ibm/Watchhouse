// Shared v2 contract for 04 add-run-control.
// Introduces hybrid dollar+token budgets, explicit control states, server
// capabilities, fenced leases, live activity feed, and scoped MCP handoffs.
// Zero raw credentials, prompts, or full transcripts.

export type ServerCapabilities = {
  appsCli: boolean
  agentKept: boolean
  runControl: boolean
  canDispatch: boolean
  canPause: boolean
  canCancel: boolean
  canFreeze: boolean
  mcpCallbacks: boolean
}

export type BudgetUsage = {
  spendUsd: number
  spendCapUsd: number
  tokensUsed: number
  tokenCap: number
  zeroCostModel: boolean
  budgetExhausted: boolean
}

export type ControlRunState =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'blocked'
  | 'paused'
  | 'cancel_requested'
  | 'cancelled'
  | 'reconciling'
  | 'stalled'
  | 'unknown'
  | 'completed'
  | 'failed'

export type ProjectDispatchState = 'active' | 'paused' | 'frozen'

export type ControlRoomId =
  | 'management'
  | 'research'
  | 'design'
  | 'backend'
  | 'ui'
  | 'review'

export type ProjectControlStatus = {
  projectId: string
  projectName: string
  autonomyLevel: 0 | 1 | 2 | 3 | 4
  dispatchState: ProjectDispatchState
  budget: BudgetUsage
  queuedCount: number
  activeCount: number
  reconcilingCount: number
  sequence: number
}

export type ProfileCapacityView = {
  profileId: string
  name: string
  activeRuns: number
  maxConcurrentRuns: number
  reservedReviewPercent: number
  queuedAssignments: number
  exhausted: boolean
}

export type SupervisedRunView = {
  runId: string
  assignmentId: string
  projectId: string
  profileId: string
  bindingId: string
  damSessionId: string | null
  taskLabel: string
  room: ControlRoomId | null
  isReviewTask: boolean
  state: ControlRunState
  blocker: string | null
  leaseFencingToken: number | null
  leaseExpiresAt: string | null
  pinnedRevision: number
  startedAt: string | null
  updatedAt: string
  lastToolSummary: string | null
  usage: BudgetUsage
  requiresReconciliation: boolean
  cancelRequestedAt: string | null
  terminalConfirmedAt: string | null
  handoffSummary: string | null
}

export type ActivityEventKind =
  | 'dispatched'
  | 'paused'
  | 'resumed'
  | 'frozen'
  | 'unfrozen'
  | 'cancel_requested'
  | 'cancelled'
  | 'reconciling'
  | 'reconciled'
  | 'budget_exhausted'
  | 'capacity_queued'
  | 'mcp_handoff'
  | 'completed'
  | 'failed'

export type ActivityFeedItem = {
  id: string
  projectId: string
  sequence: number
  timestamp: string
  kind: ActivityEventKind
  actor: 'owner' | 'supervisor' | 'agent_mcp'
  runId: string | null
  bindingId: string | null
  summary: string
}

export type RunControlSnapshot = {
  schemaVersion: 2
  source: 'fixture' | 'live'
  snapshotAt: string
  capabilities: ServerCapabilities
  projects: ProjectControlStatus[]
  profiles: ProfileCapacityView[]
  runs: SupervisedRunView[]
  activity: ActivityFeedItem[]
}

export type DispatchRunRequest = {
  projectId: string
  bindingId: string
  taskLabel: string
  room?: ControlRoomId | null
  isReviewTask?: boolean
  estimatedSpendUsd?: number
  estimatedTokens?: number
  idempotencyKey: string
}

export type ProjectControlCommand = 'pause' | 'resume' | 'freeze' | 'unfreeze'

export type ProjectControlCommandRequest = {
  command: ProjectControlCommand
  reason: string
  confirmed?: boolean
  idempotencyKey: string
}

export type RunCommand = 'cancel' | 'reconcile'

export type RunCommandRequest = {
  command: RunCommand
  reason: string
  confirmed?: boolean
  idempotencyKey: string
}

export type CommandReceipt = {
  schemaVersion: 2
  receiptId: string
  idempotencyKey: string
  accepted: boolean
  noOp: boolean
  projectId: string
  sequence: number
  runId: string | null
  state: ControlRunState | ProjectDispatchState
  requiresReconciliation: boolean
  confirmedAt: string
  summary: string
}

export type RunDetailHandoff = {
  idempotencyKey: string
  status: string
  summary: string
  createdAt: string
  details: Record<string, unknown> | null
}

export type RunDetail = {
  run: SupervisedRunView
  finalText: string | null
  outputTruncated: boolean
  inputSummary: Record<string, unknown>
  activityEvents: ActivityFeedItem[]
  handoffs: RunDetailHandoff[]
}

// Structured callback submitted by an agent over its per-agent scoped MCP connection.
export type McpHandoffPayload = {
  runId: string
  assignmentId: string
  bindingId: string
  leaseFencingToken: number
  status: 'progress' | 'blocked' | 'completed' | 'failed'
  verifiedProgress: string
  artifacts: string[]
  rejectedPaths: string[]
  openQuestions: string[]
  nextCheck: string | null
  idempotencyKey: string
}
