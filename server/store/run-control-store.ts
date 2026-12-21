import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type {
  ActivityEventKind,
  ActivityFeedItem,
  ControlRoomId,
  ControlRunState,
  ProjectDispatchState,
} from '../../contracts/run-control-v2.ts'

export type ProjectControlStateRecord = {
  projectId: string
  dispatchState: ProjectDispatchState
  sequence: number
  spendUsd: number
  tokensUsed: number
  zeroCostModel: boolean
  updatedAt: string
}

export type RunAssignmentRecord = {
  assignmentId: string
  projectId: string
  profileId: string
  bindingId: string
  taskLabel: string
  room: ControlRoomId | null
  isReviewTask: boolean
  estimatedSpendUsd: number
  estimatedTokens: number
  pinnedRevision: number
  status: string
  idempotencyKey: string
  createdAt: string
  updatedAt: string
}

export type RunRecord = {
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
  pinnedRevision: number
  leaseOwner: string | null
  leaseFencingToken: number | null
  leaseExpiresAt: string | null
  requiresReconciliation: boolean
  cancelRequestedAt: string | null
  terminalConfirmedAt: string | null
  lastToolSummary: string | null
  handoffSummary: string | null
  spendUsd: number
  spendCapUsd: number
  tokensUsed: number
  tokenCap: number
  zeroCostModel: boolean
  startedAt: string | null
  updatedAt: string
}

export type OutboxStatus = 'pending' | 'in_flight' | 'acknowledged' | 'reconciling' | 'failed'

export type OutboxRecord = {
  outboxId: string
  runId: string
  projectId: string
  kind: string
  status: OutboxStatus
  leaseFencingToken: number | null
  attempts: number
  payload: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export type InboxRecord = {
  inboxId: string
  idempotencyKey: string
  kind: string
  projectId: string | null
  runId: string | null
  payloadHash: string
  receiptJson: string
  createdAt: string
}

export type McpHandoffRecord = {
  idempotencyKey: string
  runId: string
  assignmentId: string
  bindingId: string
  leaseFencingToken: number
  status: string
  payloadHash: string
  summary: string
  createdAt: string
  detailsJson: string | null
}

export type RunOutputRecord = {
  runId: string
  finalText: string
  outputTruncated: boolean
  inputSummaryJson: string
  createdAt: string
  updatedAt: string
}

export type RunReservationTotals = {
  reservedSpendUsd: number
  reservedTokens: number
}

export type CreateAssignmentAndRunInput = {
  assignment: Omit<RunAssignmentRecord, 'createdAt' | 'updatedAt'>
  run: Omit<RunRecord, 'updatedAt'>
  reservedSpendUsd: number
  reservedTokens: number
  outboxKind: string
  outboxPayload: Record<string, unknown>
}

export type RunControlStoreOptions = {
  db: DatabaseSync
  transaction: <T>(fn: () => T) => T
  clock?: () => number
}

export type RunControlStore = {
  transaction<T>(fn: () => T): T
  getProjectControlState(projectId: string): ProjectControlStateRecord
  setProjectDispatchState(projectId: string, state: ProjectDispatchState): ProjectControlStateRecord
  nextProjectSequence(projectId: string): number
  getUnsettledReservations(projectId: string): RunReservationTotals
  createAssignmentAndRun(input: CreateAssignmentAndRunInput): {
    assignment: RunAssignmentRecord
    run: RunRecord
    outbox: OutboxRecord
  }
  getRun(runId: string): RunRecord | null
  listRuns(filter?: { projectId?: string; profileId?: string; states?: ControlRunState[] }): RunRecord[]
  updateRun(runId: string, patch: Partial<Omit<RunRecord, 'runId' | 'assignmentId'>>): RunRecord
  settleReservation(runId: string): void
  recordUsage(params: {
    runId: string
    projectId: string
    spendUsd: number
    tokensUsed: number
    zeroCostModel: boolean
  }): void
  getOutboxForRun(runId: string, kind?: string): OutboxRecord | null
  upsertOutbox(input: {
    outboxId?: string
    runId: string
    projectId: string
    kind: string
    status: OutboxStatus
    leaseFencingToken: number | null
    attempts: number
    payload: Record<string, unknown>
  }): OutboxRecord
  listPendingOrInFlightOutbox(): OutboxRecord[]
  getInboxRecord(idempotencyKey: string): InboxRecord | null
  saveInboxRecord(input: {
    idempotencyKey: string
    kind: string
    projectId: string | null
    runId: string | null
    payloadHash: string
    receipt: unknown
  }): void
  appendActivityEvent(input: {
    projectId: string
    sequence?: number
    kind: ActivityEventKind
    actor: ActivityFeedItem['actor']
    runId: string | null
    bindingId: string | null
    summary: string
  }): ActivityFeedItem
  listActivityEvents(limit?: number, runId?: string): ActivityFeedItem[]
  getMcpHandoff(idempotencyKey: string): McpHandoffRecord | null
  saveMcpHandoff(input: Omit<McpHandoffRecord, 'createdAt'>): McpHandoffRecord
  getRunOutput(runId: string): RunOutputRecord | null
  upsertRunOutput(input: {
    runId: string
    finalText: string
    outputTruncated: boolean
    inputSummaryJson?: string
  }): RunOutputRecord
  listRunHandoffs(runId: string): McpHandoffRecord[]
}

type ProjectStateRow = {
  project_id: string
  dispatch_state: ProjectDispatchState
  sequence: number
  spend_usd: number
  tokens_used: number
  zero_cost_model: number
  updated_at: string
}

type RunRow = {
  run_id: string
  assignment_id: string
  project_id: string
  profile_id: string
  binding_id: string
  dam_session_id: string | null
  task_label: string
  room: ControlRoomId | null
  is_review_task: number
  state: ControlRunState
  blocker: string | null
  pinned_revision: number
  lease_owner: string | null
  lease_fencing_token: number | null
  lease_expires_at: string | null
  requires_reconciliation: number
  cancel_requested_at: string | null
  terminal_confirmed_at: string | null
  last_tool_summary: string | null
  handoff_summary: string | null
  spend_usd: number
  spend_cap_usd: number
  tokens_used: number
  token_cap: number
  zero_cost_model: number
  started_at: string | null
  updated_at: string
}

type OutboxRow = {
  outbox_id: string
  run_id: string
  project_id: string
  kind: string
  status: OutboxStatus
  lease_fencing_token: number | null
  attempts: number
  payload_json: string
  created_at: string
  updated_at: string
}

type InboxRow = {
  inbox_id: string
  idempotency_key: string
  kind: string
  project_id: string | null
  run_id: string | null
  payload_hash: string
  receipt_json: string
  created_at: string
}

type ActivityRow = {
  id: string
  project_id: string
  sequence: number
  timestamp: string
  kind: ActivityEventKind
  actor: ActivityFeedItem['actor']
  run_id: string | null
  binding_id: string | null
  summary: string
}

type McpHandoffRow = {
  idempotency_key: string
  run_id: string
  assignment_id: string
  binding_id: string
  lease_fencing_token: number
  status: string
  payload_hash: string
  summary: string
  created_at: string
  details_json: string | null
}

type RunOutputRow = {
  run_id: string
  final_text: string
  output_truncated: number
  input_summary_json: string
  created_at: string
  updated_at: string
}

function rowToProjectState(row: ProjectStateRow): ProjectControlStateRecord {
  return {
    projectId: row.project_id,
    dispatchState: row.dispatch_state,
    sequence: row.sequence,
    spendUsd: row.spend_usd,
    tokensUsed: row.tokens_used,
    zeroCostModel: row.zero_cost_model === 1,
    updatedAt: row.updated_at,
  }
}

function rowToRun(row: RunRow): RunRecord {
  return {
    runId: row.run_id,
    assignmentId: row.assignment_id,
    projectId: row.project_id,
    profileId: row.profile_id,
    bindingId: row.binding_id,
    damSessionId: row.dam_session_id,
    taskLabel: row.task_label,
    room: row.room,
    isReviewTask: row.is_review_task === 1,
    state: row.state,
    blocker: row.blocker,
    pinnedRevision: row.pinned_revision,
    leaseOwner: row.lease_owner,
    leaseFencingToken: row.lease_fencing_token,
    leaseExpiresAt: row.lease_expires_at,
    requiresReconciliation: row.requires_reconciliation === 1,
    cancelRequestedAt: row.cancel_requested_at,
    terminalConfirmedAt: row.terminal_confirmed_at,
    lastToolSummary: row.last_tool_summary,
    handoffSummary: row.handoff_summary,
    spendUsd: row.spend_usd,
    spendCapUsd: row.spend_cap_usd,
    tokensUsed: row.tokens_used,
    tokenCap: row.token_cap,
    zeroCostModel: row.zero_cost_model === 1,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
  }
}

function rowToOutbox(row: OutboxRow): OutboxRecord {
  return {
    outboxId: row.outbox_id,
    runId: row.run_id,
    projectId: row.project_id,
    kind: row.kind,
    status: row.status,
    leaseFencingToken: row.lease_fencing_token,
    attempts: row.attempts,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToActivity(row: ActivityRow): ActivityFeedItem {
  return {
    id: row.id,
    projectId: row.project_id,
    sequence: row.sequence,
    timestamp: row.timestamp,
    kind: row.kind,
    actor: row.actor,
    runId: row.run_id,
    bindingId: row.binding_id,
    summary: row.summary,
  }
}

function rowToMcpHandoff(row: McpHandoffRow): McpHandoffRecord {
  return {
    idempotencyKey: row.idempotency_key,
    runId: row.run_id,
    assignmentId: row.assignment_id,
    bindingId: row.binding_id,
    leaseFencingToken: row.lease_fencing_token,
    status: row.status,
    payloadHash: row.payload_hash,
    summary: row.summary,
    createdAt: row.created_at,
    detailsJson: row.details_json ?? null,
  }
}

export function createRunControlStore(options: RunControlStoreOptions): RunControlStore {
  const { db, transaction, clock = Date.now } = options

  function ensureProjectState(projectId: string): ProjectControlStateRecord {
    const existing = db
      .prepare('SELECT * FROM project_control_state WHERE project_id = ?')
      .get(projectId) as ProjectStateRow | undefined
    if (existing) {
      return rowToProjectState(existing)
    }
    const nowIso = new Date(clock()).toISOString()
    db.prepare(
      `INSERT OR IGNORE INTO project_control_state (
        project_id, dispatch_state, sequence, spend_usd, tokens_used, zero_cost_model, updated_at
      ) VALUES (?, 'active', 0, 0, 0, 0, ?)`,
    ).run(projectId, nowIso)
    const row = db
      .prepare('SELECT * FROM project_control_state WHERE project_id = ?')
      .get(projectId) as ProjectStateRow
    return rowToProjectState(row)
  }

  function getProjectControlState(projectId: string): ProjectControlStateRecord {
    return ensureProjectState(projectId)
  }

  function setProjectDispatchState(
    projectId: string,
    state: ProjectDispatchState,
  ): ProjectControlStateRecord {
    ensureProjectState(projectId)
    const nowIso = new Date(clock()).toISOString()
    db.prepare(
      'UPDATE project_control_state SET dispatch_state = ?, updated_at = ? WHERE project_id = ?',
    ).run(state, nowIso, projectId)
    return ensureProjectState(projectId)
  }

  function nextProjectSequence(projectId: string): number {
    return transaction(() => {
      ensureProjectState(projectId)
      const nowIso = new Date(clock()).toISOString()
      db.prepare(
        'UPDATE project_control_state SET sequence = sequence + 1, updated_at = ? WHERE project_id = ?',
      ).run(nowIso, projectId)
      const row = db
        .prepare('SELECT sequence FROM project_control_state WHERE project_id = ?')
        .get(projectId) as { sequence: number }
      return row.sequence
    })
  }

  function getUnsettledReservations(projectId: string): RunReservationTotals {
    const row = db
      .prepare(
        `SELECT
          COALESCE(SUM(reserved_spend_usd), 0) AS reserved_spend_usd,
          COALESCE(SUM(reserved_tokens), 0) AS reserved_tokens
         FROM run_budget_reservations
         WHERE project_id = ? AND settled = 0`,
      )
      .get(projectId) as { reserved_spend_usd: number; reserved_tokens: number }
    return {
      reservedSpendUsd: Number(row?.reserved_spend_usd ?? 0),
      reservedTokens: Number(row?.reserved_tokens ?? 0),
    }
  }

  function createAssignmentAndRun(input: CreateAssignmentAndRunInput): {
    assignment: RunAssignmentRecord
    run: RunRecord
    outbox: OutboxRecord
  } {
    return transaction(() => {
      const nowIso = new Date(clock()).toISOString()
      const a = input.assignment
      const r = input.run

      db.prepare(
        `INSERT INTO run_assignments (
          assignment_id, project_id, profile_id, binding_id, task_label, room,
          is_review_task, estimated_spend_usd, estimated_tokens, pinned_revision,
          status, idempotency_key, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        a.assignmentId,
        a.projectId,
        a.profileId,
        a.bindingId,
        a.taskLabel,
        a.room,
        a.isReviewTask ? 1 : 0,
        a.estimatedSpendUsd,
        a.estimatedTokens,
        a.pinnedRevision,
        a.status,
        a.idempotencyKey,
        nowIso,
        nowIso,
      )

      db.prepare(
        `INSERT INTO runs (
          run_id, assignment_id, project_id, profile_id, binding_id, dam_session_id,
          task_label, room, is_review_task, state, blocker, pinned_revision,
          lease_owner, lease_fencing_token, lease_expires_at, requires_reconciliation,
          cancel_requested_at, terminal_confirmed_at, last_tool_summary, handoff_summary,
          spend_usd, spend_cap_usd, tokens_used, token_cap, zero_cost_model,
          started_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        r.runId,
        r.assignmentId,
        r.projectId,
        r.profileId,
        r.bindingId,
        r.damSessionId,
        r.taskLabel,
        r.room,
        r.isReviewTask ? 1 : 0,
        r.state,
        r.blocker,
        r.pinnedRevision,
        r.leaseOwner,
        r.leaseFencingToken,
        r.leaseExpiresAt,
        r.requiresReconciliation ? 1 : 0,
        r.cancelRequestedAt,
        r.terminalConfirmedAt,
        r.lastToolSummary,
        r.handoffSummary,
        r.spendUsd,
        r.spendCapUsd,
        r.tokensUsed,
        r.tokenCap,
        r.zeroCostModel ? 1 : 0,
        r.startedAt,
        nowIso,
      )

      db.prepare(
        `INSERT INTO run_budget_reservations (
          reservation_id, run_id, project_id, reserved_spend_usd, reserved_tokens,
          settled, created_at, settled_at
        ) VALUES (?, ?, ?, ?, ?, 0, ?, NULL)`,
      ).run(
        `res-${randomUUID()}`,
        r.runId,
        r.projectId,
        input.reservedSpendUsd,
        input.reservedTokens,
        nowIso,
      )

      const outbox = upsertOutbox({
        runId: r.runId,
        projectId: r.projectId,
        kind: input.outboxKind,
        status: 'pending',
        leaseFencingToken: r.leaseFencingToken,
        attempts: 0,
        payload: input.outboxPayload,
      })

      return {
        assignment: { ...a, createdAt: nowIso, updatedAt: nowIso },
        run: { ...r, updatedAt: nowIso },
        outbox,
      }
    })
  }

  function getRun(runId: string): RunRecord | null {
    const row = db.prepare('SELECT * FROM runs WHERE run_id = ?').get(runId) as RunRow | undefined
    return row ? rowToRun(row) : null
  }

  function listRuns(filter?: {
    projectId?: string
    profileId?: string
    states?: ControlRunState[]
  }): RunRecord[] {
    const clauses: string[] = []
    const params: Array<string | number | null> = []

    if (filter?.projectId) {
      clauses.push('project_id = ?')
      params.push(filter.projectId)
    }
    if (filter?.profileId) {
      clauses.push('profile_id = ?')
      params.push(filter.profileId)
    }
    if (filter?.states && filter.states.length > 0) {
      clauses.push(`state IN (${filter.states.map(() => '?').join(', ')})`)
      params.push(...filter.states)
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = db
      .prepare(`SELECT * FROM runs ${where} ORDER BY updated_at DESC, run_id ASC`)
      .all(...params) as RunRow[]
    return rows.map(rowToRun)
  }

  function updateRun(
    runId: string,
    patch: Partial<Omit<RunRecord, 'runId' | 'assignmentId'>>,
  ): RunRecord {
    const existing = getRun(runId)
    if (!existing) {
      throw new Error(`Run not found: ${runId}`)
    }
    const next: RunRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date(clock()).toISOString(),
    }
    db.prepare(
      `UPDATE runs SET
        project_id = ?,
        profile_id = ?,
        binding_id = ?,
        dam_session_id = ?,
        task_label = ?,
        room = ?,
        is_review_task = ?,
        state = ?,
        blocker = ?,
        pinned_revision = ?,
        lease_owner = ?,
        lease_fencing_token = ?,
        lease_expires_at = ?,
        requires_reconciliation = ?,
        cancel_requested_at = ?,
        terminal_confirmed_at = ?,
        last_tool_summary = ?,
        handoff_summary = ?,
        spend_usd = ?,
        spend_cap_usd = ?,
        tokens_used = ?,
        token_cap = ?,
        zero_cost_model = ?,
        started_at = ?,
        updated_at = ?
       WHERE run_id = ?`,
    ).run(
      next.projectId,
      next.profileId,
      next.bindingId,
      next.damSessionId,
      next.taskLabel,
      next.room,
      next.isReviewTask ? 1 : 0,
      next.state,
      next.blocker,
      next.pinnedRevision,
      next.leaseOwner,
      next.leaseFencingToken,
      next.leaseExpiresAt,
      next.requiresReconciliation ? 1 : 0,
      next.cancelRequestedAt,
      next.terminalConfirmedAt,
      next.lastToolSummary,
      next.handoffSummary,
      next.spendUsd,
      next.spendCapUsd,
      next.tokensUsed,
      next.tokenCap,
      next.zeroCostModel ? 1 : 0,
      next.startedAt,
      next.updatedAt,
      runId,
    )
    return next
  }

  function settleReservation(runId: string): void {
    const nowIso = new Date(clock()).toISOString()
    db.prepare(
      'UPDATE run_budget_reservations SET settled = 1, settled_at = ? WHERE run_id = ? AND settled = 0',
    ).run(nowIso, runId)
  }

  function recordUsage(params: {
    runId: string
    projectId: string
    spendUsd: number
    tokensUsed: number
    zeroCostModel: boolean
  }): void {
    transaction(() => {
      ensureProjectState(params.projectId)
      const existingRun = getRun(params.runId)
      if (!existingRun) return

      const spendDelta = Math.max(0, params.spendUsd - existingRun.spendUsd)
      const tokenDelta = Math.max(0, params.tokensUsed - existingRun.tokensUsed)
      const nowIso = new Date(clock()).toISOString()

      updateRun(params.runId, {
        spendUsd: Math.max(existingRun.spendUsd, params.spendUsd),
        tokensUsed: Math.max(existingRun.tokensUsed, params.tokensUsed),
        zeroCostModel: existingRun.zeroCostModel || params.zeroCostModel,
      })

      db.prepare(
        `UPDATE project_control_state
         SET spend_usd = spend_usd + ?,
             tokens_used = tokens_used + ?,
             zero_cost_model = CASE WHEN ? = 1 THEN 1 ELSE zero_cost_model END,
             updated_at = ?
         WHERE project_id = ?`,
      ).run(
        spendDelta,
        tokenDelta,
        params.zeroCostModel ? 1 : 0,
        nowIso,
        params.projectId,
      )
    })
  }

  function getOutboxForRun(runId: string, kind?: string): OutboxRecord | null {
    const row = kind
      ? (db
          .prepare(
            'SELECT * FROM run_outbox WHERE run_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1',
          )
          .get(runId, kind) as OutboxRow | undefined)
      : (db
          .prepare('SELECT * FROM run_outbox WHERE run_id = ? ORDER BY created_at DESC LIMIT 1')
          .get(runId) as OutboxRow | undefined)
    return row ? rowToOutbox(row) : null
  }

  function upsertOutbox(input: {
    outboxId?: string
    runId: string
    projectId: string
    kind: string
    status: OutboxStatus
    leaseFencingToken: number | null
    attempts: number
    payload: Record<string, unknown>
  }): OutboxRecord {
    const nowIso = new Date(clock()).toISOString()
    const id = input.outboxId ?? `out-${randomUUID()}`
    db.prepare(
      `INSERT INTO run_outbox (
        outbox_id, run_id, project_id, kind, status, lease_fencing_token,
        attempts, payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(outbox_id) DO UPDATE SET
        status = excluded.status,
        lease_fencing_token = excluded.lease_fencing_token,
        attempts = excluded.attempts,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at`,
    ).run(
      id,
      input.runId,
      input.projectId,
      input.kind,
      input.status,
      input.leaseFencingToken,
      input.attempts,
      JSON.stringify(input.payload),
      nowIso,
      nowIso,
    )
    const row = db
      .prepare('SELECT * FROM run_outbox WHERE outbox_id = ?')
      .get(id) as OutboxRow
    return rowToOutbox(row)
  }

  function listPendingOrInFlightOutbox(): OutboxRecord[] {
    const rows = db
      .prepare(
        `SELECT * FROM run_outbox
         WHERE status IN ('pending', 'in_flight')
         ORDER BY created_at ASC`,
      )
      .all() as OutboxRow[]
    return rows.map(rowToOutbox)
  }

  function getInboxRecord(idempotencyKey: string): InboxRecord | null {
    const row = db
      .prepare('SELECT * FROM run_inbox WHERE idempotency_key = ?')
      .get(idempotencyKey) as InboxRow | undefined
    if (!row) return null
    return {
      inboxId: row.inbox_id,
      idempotencyKey: row.idempotency_key,
      kind: row.kind,
      projectId: row.project_id,
      runId: row.run_id,
      payloadHash: row.payload_hash,
      receiptJson: row.receipt_json,
      createdAt: row.created_at,
    }
  }

  function saveInboxRecord(input: {
    idempotencyKey: string
    kind: string
    projectId: string | null
    runId: string | null
    payloadHash: string
    receipt: unknown
  }): void {
    db.prepare(
      `INSERT INTO run_inbox (
        inbox_id, idempotency_key, kind, project_id, run_id, payload_hash, receipt_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `in-${randomUUID()}`,
      input.idempotencyKey,
      input.kind,
      input.projectId,
      input.runId,
      input.payloadHash,
      JSON.stringify(input.receipt),
      new Date(clock()).toISOString(),
    )
  }

  function appendActivityEvent(input: {
    projectId: string
    sequence?: number
    kind: ActivityEventKind
    actor: ActivityFeedItem['actor']
    runId: string | null
    bindingId: string | null
    summary: string
  }): ActivityFeedItem {
    return transaction(() => {
      const sequence = input.sequence ?? nextProjectSequence(input.projectId)
      const id = `evt-${input.projectId}-${sequence}`
      const timestamp = new Date(clock()).toISOString()
      db.prepare(
        `INSERT INTO activity_events (
          id, project_id, sequence, timestamp, kind, actor, run_id, binding_id, summary
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.projectId,
        sequence,
        timestamp,
        input.kind,
        input.actor,
        input.runId,
        input.bindingId,
        input.summary,
      )
      return {
        id,
        projectId: input.projectId,
        sequence,
        timestamp,
        kind: input.kind,
        actor: input.actor,
        runId: input.runId,
        bindingId: input.bindingId,
        summary: input.summary,
      }
    })
  }

  function listActivityEvents(limit = 50, runId?: string): ActivityFeedItem[] {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)))
    if (runId) {
      const rows = db
        .prepare(
          'SELECT * FROM activity_events WHERE run_id = ? ORDER BY timestamp DESC, sequence DESC LIMIT ?',
        )
        .all(runId, safeLimit) as ActivityRow[]
      return rows.reverse().map(rowToActivity)
    }
    const rows = db
      .prepare(
        'SELECT * FROM activity_events ORDER BY timestamp DESC, sequence DESC LIMIT ?',
      )
      .all(safeLimit) as ActivityRow[]
    return rows.map(rowToActivity)
  }

  function getMcpHandoff(idempotencyKey: string): McpHandoffRecord | null {
    const row = db
      .prepare('SELECT * FROM mcp_handoffs WHERE idempotency_key = ?')
      .get(idempotencyKey) as McpHandoffRow | undefined
    if (!row) return null
    return rowToMcpHandoff(row)
  }

  function saveMcpHandoff(input: Omit<McpHandoffRecord, 'createdAt'>): McpHandoffRecord {
    const createdAt = new Date(clock()).toISOString()
    db.prepare(
      `INSERT INTO mcp_handoffs (
        idempotency_key, run_id, assignment_id, binding_id, lease_fencing_token,
        status, payload_hash, summary, created_at, details_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.idempotencyKey,
      input.runId,
      input.assignmentId,
      input.bindingId,
      input.leaseFencingToken,
      input.status,
      input.payloadHash,
      input.summary,
      createdAt,
      input.detailsJson ?? null,
    )
    return { ...input, createdAt }
  }

  function getRunOutput(runId: string): RunOutputRecord | null {
    const row = db
      .prepare('SELECT * FROM run_outputs WHERE run_id = ?')
      .get(runId) as RunOutputRow | undefined
    if (!row) return null
    return {
      runId: row.run_id,
      finalText: row.final_text,
      outputTruncated: row.output_truncated === 1,
      inputSummaryJson: row.input_summary_json,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  function upsertRunOutput(input: {
    runId: string
    finalText: string
    outputTruncated: boolean
    inputSummaryJson?: string
  }): RunOutputRecord {
    const nowIso = new Date(clock()).toISOString()
    const hasExplicitSummary = input.inputSummaryJson !== undefined
    const summaryForInsert = input.inputSummaryJson ?? '{}'
    db.prepare(
      `INSERT INTO run_outputs (
        run_id, final_text, output_truncated, input_summary_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET
        final_text = excluded.final_text,
        output_truncated = excluded.output_truncated,
        input_summary_json = CASE
          WHEN ? = 0 THEN run_outputs.input_summary_json
          WHEN excluded.input_summary_json = '{}' AND run_outputs.input_summary_json NOT IN ('', '{}')
            THEN run_outputs.input_summary_json
          ELSE excluded.input_summary_json
        END,
        updated_at = excluded.updated_at`,
    ).run(
      input.runId,
      input.finalText,
      input.outputTruncated ? 1 : 0,
      summaryForInsert,
      nowIso,
      nowIso,
      hasExplicitSummary ? 1 : 0,
    )
    return getRunOutput(input.runId)!
  }

  function listRunHandoffs(runId: string): McpHandoffRecord[] {
    const rows = db
      .prepare('SELECT * FROM mcp_handoffs WHERE run_id = ? ORDER BY created_at ASC')
      .all(runId) as McpHandoffRow[]
    return rows.map(rowToMcpHandoff)
  }

  return {
    transaction,
    getProjectControlState,
    setProjectDispatchState,
    nextProjectSequence,
    getUnsettledReservations,
    createAssignmentAndRun,
    getRun,
    listRuns,
    updateRun,
    settleReservation,
    recordUsage,
    getOutboxForRun,
    upsertOutbox,
    listPendingOrInFlightOutbox,
    getInboxRecord,
    saveInboxRecord,
    appendActivityEvent,
    listActivityEvents,
    getMcpHandoff,
    saveMcpHandoff,
    getRunOutput,
    upsertRunOutput,
    listRunHandoffs,
  }
}
