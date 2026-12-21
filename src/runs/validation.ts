import type {
  ActivityFeedItem,
  ActivityEventKind,
  BudgetUsage,
  CommandReceipt,
  ControlRoomId,
  ControlRunState,
  ProjectControlCommand,
  ProjectControlStatus,
  ProjectDispatchState,
  RunCommand,
  RunControlSnapshot,
  RunDetail,
  RunDetailHandoff,
  ServerCapabilities,
  SupervisedRunView,
  ProfileCapacityView,
} from '../../contracts/run-control-v2.ts'

export const rooms = [
  'management',
  'research',
  'design',
  'backend',
  'ui',
  'review',
] as const satisfies readonly ControlRoomId[]
const states = [
  'queued',
  'running',
  'waiting',
  'blocked',
  'paused',
  'cancel_requested',
  'cancelled',
  'reconciling',
  'stalled',
  'unknown',
  'completed',
  'failed',
] satisfies ControlRunState[]
const dispatchStates = [
  'active',
  'paused',
  'frozen',
] satisfies ProjectDispatchState[]
const kinds = [
  'dispatched',
  'paused',
  'resumed',
  'frozen',
  'unfrozen',
  'cancel_requested',
  'cancelled',
  'reconciling',
  'reconciled',
  'budget_exhausted',
  'capacity_queued',
  'mcp_handoff',
  'completed',
  'failed',
] satisfies ActivityEventKind[]

type Check = (value: unknown) => boolean
function shape<T extends object>(fields: Record<keyof T, Check>) {
  const entries = Object.entries<Check>(fields)
  return (value: unknown): value is T => {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).length !== entries.length
    )
      return false
    const row = value as Record<string, unknown>
    return entries.every(
      ([key, check]) => Object.hasOwn(row, key) && check(row[key]),
    )
  }
}
const choice =
  (...values: unknown[]): Check =>
  (v) =>
    values.includes(v)
const nullable =
  (check: Check): Check =>
  (v) =>
    v === null || check(v)
const array =
  (check: Check): Check =>
  (v) =>
    Array.isArray(v) && Array.from(v).every(check)
const bool: Check = (v) => typeof v === 'boolean'
const amount: Check = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0
const count: Check = (v) => Number.isSafeInteger(v) && amount(v)
const text: Check = (v) => typeof v === 'string' && !!v.trim()
const id: Check = (v) =>
  typeof v === 'string' &&
  !!v &&
  v !== '.' &&
  v !== '..' &&
  !/[\s\p{Cc}]/u.test(v)
function utc(v: unknown) {
  if (
    typeof v !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v)
  )
    return false
  const ms = Date.parse(v)
  return (
    Number.isFinite(ms) &&
    new Date(ms).toISOString().slice(0, 19) === v.slice(0, 19)
  )
}
const capabilities = shape<ServerCapabilities>({
  appsCli: bool,
  agentKept: bool,
  runControl: bool,
  canDispatch: bool,
  canPause: bool,
  canCancel: bool,
  canFreeze: bool,
  mcpCallbacks: bool,
})
const budget = shape<BudgetUsage>({
  spendUsd: amount,
  spendCapUsd: amount,
  tokensUsed: count,
  tokenCap: count,
  zeroCostModel: bool,
  budgetExhausted: bool,
})
const project = shape<ProjectControlStatus>({
  projectId: id,
  projectName: text,
  autonomyLevel: choice(0, 1, 2, 3, 4),
  dispatchState: choice(...dispatchStates),
  budget,
  queuedCount: count,
  activeCount: count,
  reconcilingCount: count,
  sequence: count,
})
const profile = shape<ProfileCapacityView>({
  profileId: id,
  name: text,
  activeRuns: count,
  maxConcurrentRuns: count,
  reservedReviewPercent: (v) => amount(v) && Number(v) <= 100,
  queuedAssignments: count,
  exhausted: bool,
})
const run = shape<SupervisedRunView>({
  runId: id,
  assignmentId: id,
  projectId: id,
  profileId: id,
  bindingId: id,
  damSessionId: nullable(id),
  taskLabel: text,
  room: nullable(choice(...rooms)),
  isReviewTask: bool,
  state: choice(...states),
  blocker: nullable(text),
  leaseFencingToken: nullable(count),
  leaseExpiresAt: nullable(utc),
  pinnedRevision: count,
  startedAt: nullable(utc),
  updatedAt: utc,
  lastToolSummary: nullable(text),
  usage: budget,
  requiresReconciliation: bool,
  cancelRequestedAt: nullable(utc),
  terminalConfirmedAt: nullable(utc),
  handoffSummary: nullable(text),
})
const event = shape<ActivityFeedItem>({
  id,
  projectId: id,
  sequence: count,
  timestamp: utc,
  kind: choice(...kinds),
  actor: choice('owner', 'supervisor', 'agent_mcp'),
  runId: nullable(id),
  bindingId: nullable(id),
  summary: text,
})
const snapshot = shape<RunControlSnapshot>({
  schemaVersion: choice(2),
  source: choice('fixture', 'live'),
  snapshotAt: utc,
  capabilities,
  projects: array(project),
  profiles: array(profile),
  runs: array(run),
  activity: array(event),
})
function distinct(ids: string[]) {
  return new Set(ids).size === ids.length
}
const terminal = (state: ControlRunState) =>
  state === 'completed' || state === 'failed' || state === 'cancelled'

export function isRunControlSnapshot(
  value: unknown,
  source: RunControlSnapshot['source'],
): value is RunControlSnapshot {
  if (!snapshot(value) || value.source !== source) return false
  const projects = new Set(value.projects.map((p) => p.projectId))
  return (
    projects.size === value.projects.length &&
    distinct(value.profiles.map((p) => p.profileId)) &&
    distinct(value.runs.map((r) => r.runId)) &&
    value.activity.every((e) => projects.has(e.projectId)) &&
    value.runs.every(
      (r) =>
        projects.has(r.projectId) &&
        (r.state !== 'blocked' || !!r.blocker) &&
        (r.state !== 'reconciling' || r.requiresReconciliation) &&
        (r.state !== 'cancel_requested' || !!r.cancelRequestedAt) &&
        (r.terminalConfirmedAt === null || terminal(r.state)),
    )
  )
}
const receipt = shape<CommandReceipt>({
  schemaVersion: choice(2),
  receiptId: id,
  idempotencyKey: id,
  accepted: bool,
  noOp: bool,
  projectId: id,
  sequence: count,
  runId: nullable(id),
  state: choice(...states, ...dispatchStates),
  requiresReconciliation: bool,
  confirmedAt: utc,
  summary: text,
})
// Loose validator: checks required fields without requiring an exact key set,
// since the server may add fields in future.
function has<T extends object>(fields: Record<keyof T, Check>) {
  const entries = Object.entries<Check>(fields)
  return (value: unknown): value is T => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const row = value as Record<string, unknown>
    return entries.every(([key, check]) => Object.hasOwn(row, key) && check(row[key]))
  }
}
const runDetail = has<RunDetail>({
  run,
  finalText: (v) => v === null || typeof v === 'string',
  outputTruncated: bool,
  inputSummary: (v) => !!v && typeof v === 'object' && !Array.isArray(v),
  activityEvents: array(event),
  handoffs: array(
    has<RunDetailHandoff>({
      idempotencyKey: id,
      status: text,
      summary: text,
      createdAt: utc,
      details: (v) => v === null || (!!v && typeof v === 'object' && !Array.isArray(v)),
    }),
  ),
})
export function isRunDetail(value: unknown): value is RunDetail {
  return runDetail(value)
}
export function isTerminalRun(state: ControlRunState): boolean {
  return terminal(state)
}
/**
 * Format elapsed run duration. Only active (non-terminal) runs fall back to
 * `nowMs` when `endIso` is absent; terminal runs without `terminalConfirmedAt`
 * return `fallback` instead of ticking indefinitely.
 */
export function formatRunDuration(
  startIso: string | null,
  endIso: string | null | undefined,
  isTerminal: boolean,
  fallback = '—',
  nowMs = Date.now(),
): string {
  if (!startIso) return fallback
  if (isTerminal && !endIso) return fallback
  const start = Date.parse(startIso)
  const end = endIso ? Date.parse(endIso) : nowMs
  const ms = end - start
  if (Number.isNaN(ms) || ms < 0) return fallback
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}
export function isCommandReceipt(value: unknown): value is CommandReceipt {
  return (
    receipt(value) &&
    (value.runId === null
      ? dispatchStates.some((s) => s === value.state)
      : states.some((s) => s === value.state))
  )
}

export type Command = ProjectControlCommand | RunCommand | 'dispatch'
export function requiresConfirmation(command: Command) {
  return command === 'freeze' || command === 'cancel'
}
export function budgetReached(b: BudgetUsage) {
  return (
    b.budgetExhausted ||
    (b.tokenCap > 0 && b.tokensUsed >= b.tokenCap) ||
    (b.spendCapUsd > 0 && b.spendUsd >= b.spendCapUsd)
  )
}
export function canProjectControl(
  p: ProjectControlStatus,
  c: ServerCapabilities,
  command: Command,
): boolean {
  if (!c.runControl || p.autonomyLevel < 1) return false
  switch (command) {
    case 'dispatch':
      return (
        c.canDispatch &&
        p.dispatchState === 'active' &&
        !budgetReached(p.budget)
      )
    case 'pause':
      return c.canPause && p.dispatchState === 'active'
    case 'resume':
      return c.canPause && p.dispatchState === 'paused'
    case 'freeze':
      return c.canFreeze && p.dispatchState !== 'frozen'
    case 'unfreeze':
      return c.canFreeze && p.dispatchState === 'frozen'
    case 'cancel':
      return c.canCancel
    case 'reconcile':
      return true // v2 has no separate reconciliation capability.
    default:
      return false
  }
}
export function canRunControl(
  p: ProjectControlStatus,
  c: ServerCapabilities,
  r: SupervisedRunView,
  command: RunCommand,
) {
  if (
    r.projectId !== p.projectId ||
    terminal(r.state) ||
    !canProjectControl(p, c, command)
  )
    return false
  const uncertain =
    r.requiresReconciliation ||
    ['reconciling', 'unknown', 'stalled', 'cancel_requested'].includes(r.state)
  return command === 'reconcile'
    ? uncertain
    : !uncertain && !r.cancelRequestedAt
}

// Sequences are local to each project. Merge the heads by time so clock skew
// cannot invert two events within the same project's sequence.
export function orderedActivity(events: ActivityFeedItem[]) {
  const groups = new Map<string, ActivityFeedItem[]>()
  for (const e of events) {
    const items = groups.get(e.projectId) ?? []
    items.push(e)
    groups.set(e.projectId, items)
  }
  const time = (e: ActivityFeedItem) => Date.parse(e.timestamp)
  for (const items of groups.values())
    items.sort((a, b) => a.sequence - b.sequence || time(a) - time(b))
  const result: ActivityFeedItem[] = []
  while (groups.size) {
    let newest: ActivityFeedItem | undefined
    for (const items of groups.values()) {
      const candidate = items[items.length - 1]
      if (!newest || time(candidate) > time(newest)) newest = candidate
    }
    if (!newest) break
    result.push(newest)
    const items = groups.get(newest.projectId)!
    items.pop()
    if (!items.length) groups.delete(newest.projectId)
  }
  return result
}
