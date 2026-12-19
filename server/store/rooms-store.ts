import type { DatabaseSync } from 'node:sqlite'
import type {
  DemoFeedbackItem,
  EvidenceLink,
  IssueIntentRecord,
  MeetingDecision,
  MeetingPhase,
  MeetingRoomKind,
  PositionStance,
  RevealedPosition,
} from '../../contracts/rooms-v1.ts'

export type StoredDesignRoom = {
  id: string
  projectId: string
  projectName: string
  workRef: string
  kind: MeetingRoomKind
  title: string
  question: string
  presenterId: string
  presenterEvidence: EvidenceLink[]
  requiredRoles: string[]
  challengerId: string
  deadlineAt: string
  outcomeRule: string
  phase: MeetingPhase
  round: 1 | 2
  escalatedInboxRequestId: string | null
  implementationPausedForSpec: boolean
  specAmendmentRequested: boolean
  requiresReDemo: boolean
  createdAt: string
  updatedAt: string
}

export type StoredPositionMeta = {
  id: string
  round: 1 | 2
  participantId: string
  role: string
  isChallenger: boolean
  submittedAt: string
}

export type RoomIdempotencyRecord = {
  idempotencyKey: string
  operation: string
  payloadHash: string
  responseJson: string
  createdAt: string
}

export type RoomsStoreOptions = {
  db: DatabaseSync
  transaction: <T>(fn: () => T) => T
  clock?: () => number
}

export type RoomsStore = {
  transaction<T>(fn: () => T): T
  insertRoom(room: StoredDesignRoom): void
  updateRoom(room: StoredDesignRoom): void
  getRoom(id: string): StoredDesignRoom | null
  listRooms(projectId?: string): StoredDesignRoom[]
  insertPosition(roomId: string, position: RevealedPosition): void
  getPositionByParticipant(
    roomId: string,
    round: 1 | 2,
    participantId: string,
  ): StoredPositionMeta | null
  listPositionMetadata(roomId: string, round?: 1 | 2): StoredPositionMeta[]
  listPositions(roomId: string): RevealedPosition[]
  insertDemoFeedback(roomId: string, item: DemoFeedbackItem): void
  listDemoFeedback(roomId: string): DemoFeedbackItem[]
  insertDecision(roomId: string, decision: MeetingDecision): void
  getDecisionByRoom(roomId: string): MeetingDecision | null
  insertIssueIntent(intent: IssueIntentRecord): void
  getIssueIntentByDecision(decisionId: string): IssueIntentRecord | null
  listIssueIntentsByRoom(roomId: string): IssueIntentRecord[]
  listIssueIntents(projectId?: string): IssueIntentRecord[]
  getIdempotency(key: string): RoomIdempotencyRecord | null
  saveIdempotency(
    key: string,
    operation: string,
    payloadHash: string,
    response: unknown,
  ): void
}

type DesignRoomRow = {
  id: string
  project_id: string
  project_name: string
  work_ref: string
  kind: MeetingRoomKind
  title: string
  question: string
  presenter_id: string
  presenter_evidence_json: string
  required_roles_json: string
  challenger_id: string
  deadline_at: string
  outcome_rule: string
  phase: MeetingPhase
  round: number
  escalated_inbox_request_id: string | null
  implementation_paused_for_spec: number
  spec_amendment_requested: number
  requires_re_demo: number
  created_at: string
  updated_at: string
}

type PositionMetaRow = {
  id: string
  round: number
  participant_id: string
  role: string
  is_challenger: number
  submitted_at: string
}

type PositionRow = PositionMetaRow & {
  stance: PositionStance
  severity: RevealedPosition['severity']
  summary: string
  evidence_json: string
  proposed_action: string | null
}

type DemoFeedbackRow = {
  id: string
  author_id: string
  role: string
  kind: DemoFeedbackItem['kind']
  summary: string
  evidence_json: string
  reopens_spec_gate: number
  created_at: string
}

type DecisionRow = {
  decision_id: string
  outcome: MeetingDecision['outcome']
  rationale: string
  dissent_json: string
  revisit_trigger: string | null
  decided_by: string
  decided_at: string
  action_items_json: string
  pr_vote_authority: number
}

type IssueIntentRow = {
  intent_id: string
  decision_id: string
  project_id: string
  room_id: string
  title: string
  summary: string
  status: 'queued_for_08'
  created_at: string
}

type IdempotencyRow = {
  idempotency_key: string
  operation: string
  payload_hash: string
  response_json: string
  created_at: string
}

function rowToRoom(row: DesignRoomRow): StoredDesignRoom {
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    workRef: row.work_ref,
    kind: row.kind,
    title: row.title,
    question: row.question,
    presenterId: row.presenter_id,
    presenterEvidence: JSON.parse(row.presenter_evidence_json) as EvidenceLink[],
    requiredRoles: JSON.parse(row.required_roles_json) as string[],
    challengerId: row.challenger_id,
    deadlineAt: row.deadline_at,
    outcomeRule: row.outcome_rule,
    phase: row.phase,
    round: row.round === 2 ? 2 : 1,
    escalatedInboxRequestId: row.escalated_inbox_request_id,
    implementationPausedForSpec: row.implementation_paused_for_spec === 1,
    specAmendmentRequested: row.spec_amendment_requested === 1,
    requiresReDemo: row.requires_re_demo === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToPositionMeta(row: PositionMetaRow): StoredPositionMeta {
  return {
    id: row.id,
    round: row.round === 2 ? 2 : 1,
    participantId: row.participant_id,
    role: row.role,
    isChallenger: row.is_challenger === 1,
    submittedAt: row.submitted_at,
  }
}

function rowToPosition(row: PositionRow): RevealedPosition {
  return {
    id: row.id,
    round: row.round === 2 ? 2 : 1,
    participantId: row.participant_id,
    role: row.role,
    isChallenger: row.is_challenger === 1,
    stance: row.stance,
    severity: row.severity,
    summary: row.summary,
    evidence: JSON.parse(row.evidence_json) as EvidenceLink[],
    proposedAction: row.proposed_action,
    submittedAt: row.submitted_at,
  }
}

function rowToDemoFeedback(row: DemoFeedbackRow): DemoFeedbackItem {
  return {
    id: row.id,
    authorId: row.author_id,
    role: row.role,
    kind: row.kind,
    summary: row.summary,
    evidence: JSON.parse(row.evidence_json) as EvidenceLink[],
    reopensSpecGate: row.reopens_spec_gate === 1,
    createdAt: row.created_at,
  }
}

function rowToDecision(row: DecisionRow): MeetingDecision {
  return {
    decisionId: row.decision_id,
    outcome: row.outcome,
    rationale: row.rationale,
    dissent: JSON.parse(row.dissent_json) as string[],
    revisitTrigger: row.revisit_trigger,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    actionItems: JSON.parse(row.action_items_json) as MeetingDecision['actionItems'],
    // Always false: meetings can never issue a PR approval vote.
    prVoteAuthority: false,
  }
}

function rowToIssueIntent(row: IssueIntentRow): IssueIntentRecord {
  return {
    intentId: row.intent_id,
    decisionId: row.decision_id,
    projectId: row.project_id,
    roomId: row.room_id,
    title: row.title,
    summary: row.summary,
    status: 'queued_for_08',
    createdAt: row.created_at,
  }
}

export function createRoomsStore(options: RoomsStoreOptions): RoomsStore {
  const { db, transaction, clock = Date.now } = options

  return {
    transaction,

    insertRoom(room: StoredDesignRoom): void {
      db.prepare(
        `INSERT INTO design_rooms (
          id, project_id, project_name, work_ref, kind, title, question,
          presenter_id, presenter_evidence_json, required_roles_json, challenger_id,
          deadline_at, outcome_rule, phase, round, escalated_inbox_request_id,
          implementation_paused_for_spec, spec_amendment_requested, requires_re_demo,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        room.id,
        room.projectId,
        room.projectName,
        room.workRef,
        room.kind,
        room.title,
        room.question,
        room.presenterId,
        JSON.stringify(room.presenterEvidence),
        JSON.stringify(room.requiredRoles),
        room.challengerId,
        room.deadlineAt,
        room.outcomeRule,
        room.phase,
        room.round,
        room.escalatedInboxRequestId,
        room.implementationPausedForSpec ? 1 : 0,
        room.specAmendmentRequested ? 1 : 0,
        room.requiresReDemo ? 1 : 0,
        room.createdAt,
        room.updatedAt,
      )
    },

    updateRoom(room: StoredDesignRoom): void {
      db.prepare(
        `UPDATE design_rooms SET
          phase = ?,
          round = ?,
          escalated_inbox_request_id = ?,
          implementation_paused_for_spec = ?,
          spec_amendment_requested = ?,
          requires_re_demo = ?,
          updated_at = ?
        WHERE id = ?`,
      ).run(
        room.phase,
        room.round,
        room.escalatedInboxRequestId,
        room.implementationPausedForSpec ? 1 : 0,
        room.specAmendmentRequested ? 1 : 0,
        room.requiresReDemo ? 1 : 0,
        room.updatedAt,
        room.id,
      )
    },

    getRoom(id: string): StoredDesignRoom | null {
      const row = db
        .prepare('SELECT * FROM design_rooms WHERE id = ?')
        .get(id) as DesignRoomRow | undefined
      return row ? rowToRoom(row) : null
    },

    listRooms(projectId?: string): StoredDesignRoom[] {
      const rows = projectId
        ? (db
            .prepare(
              'SELECT * FROM design_rooms WHERE project_id = ? ORDER BY updated_at DESC, id ASC',
            )
            .all(projectId) as DesignRoomRow[])
        : (db
            .prepare('SELECT * FROM design_rooms ORDER BY updated_at DESC, id ASC')
            .all() as DesignRoomRow[])
      return rows.map(rowToRoom)
    },

    insertPosition(roomId: string, position: RevealedPosition): void {
      db.prepare(
        `INSERT INTO room_positions (
          id, room_id, round, participant_id, role, is_challenger,
          stance, severity, summary, evidence_json, proposed_action, submitted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        position.id,
        roomId,
        position.round,
        position.participantId,
        position.role,
        position.isChallenger ? 1 : 0,
        position.stance,
        position.severity,
        position.summary,
        JSON.stringify(position.evidence),
        position.proposedAction,
        position.submittedAt,
      )
    },

    getPositionByParticipant(
      roomId: string,
      round: 1 | 2,
      participantId: string,
    ): StoredPositionMeta | null {
      const row = db
        .prepare(
          `SELECT id, round, participant_id, role, is_challenger, submitted_at
           FROM room_positions
           WHERE room_id = ? AND round = ? AND participant_id = ?`,
        )
        .get(roomId, round, participantId) as PositionMetaRow | undefined
      return row ? rowToPositionMeta(row) : null
    },

    listPositionMetadata(roomId: string, round?: 1 | 2): StoredPositionMeta[] {
      const rows = round
        ? (db
            .prepare(
              `SELECT id, round, participant_id, role, is_challenger, submitted_at
               FROM room_positions
               WHERE room_id = ? AND round = ?
               ORDER BY submitted_at ASC, rowid ASC`,
            )
            .all(roomId, round) as PositionMetaRow[])
        : (db
            .prepare(
              `SELECT id, round, participant_id, role, is_challenger, submitted_at
               FROM room_positions
               WHERE room_id = ?
               ORDER BY round ASC, submitted_at ASC, rowid ASC`,
            )
            .all(roomId) as PositionMetaRow[])
      return rows.map(rowToPositionMeta)
    },

    listPositions(roomId: string): RevealedPosition[] {
      const rows = db
        .prepare(
          `SELECT * FROM room_positions
           WHERE room_id = ?
           ORDER BY round ASC, submitted_at ASC, id ASC`,
        )
        .all(roomId) as PositionRow[]
      return rows.map(rowToPosition)
    },

    insertDemoFeedback(roomId: string, item: DemoFeedbackItem): void {
      db.prepare(
        `INSERT INTO room_demo_feedback (
          id, room_id, author_id, role, kind, summary, evidence_json, reopens_spec_gate, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        item.id,
        roomId,
        item.authorId,
        item.role,
        item.kind,
        item.summary,
        JSON.stringify(item.evidence),
        item.reopensSpecGate ? 1 : 0,
        item.createdAt,
      )
    },

    listDemoFeedback(roomId: string): DemoFeedbackItem[] {
      const rows = db
        .prepare(
          `SELECT id, author_id, role, kind, summary, evidence_json, reopens_spec_gate, created_at
           FROM room_demo_feedback
           WHERE room_id = ?
           ORDER BY created_at ASC, rowid ASC`,
        )
        .all(roomId) as DemoFeedbackRow[]
      return rows.map(rowToDemoFeedback)
    },

    insertDecision(roomId: string, decision: MeetingDecision): void {
      db.prepare(
        `INSERT INTO room_decisions (
          decision_id, room_id, outcome, rationale, dissent_json,
          revisit_trigger, decided_by, decided_at, action_items_json, pr_vote_authority
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      ).run(
        decision.decisionId,
        roomId,
        decision.outcome,
        decision.rationale,
        JSON.stringify(decision.dissent),
        decision.revisitTrigger,
        decision.decidedBy,
        decision.decidedAt,
        JSON.stringify(decision.actionItems),
      )
    },

    getDecisionByRoom(roomId: string): MeetingDecision | null {
      const row = db
        .prepare(
          `SELECT decision_id, outcome, rationale, dissent_json,
                  revisit_trigger, decided_by, decided_at, action_items_json, pr_vote_authority
           FROM room_decisions
           WHERE room_id = ?`,
        )
        .get(roomId) as DecisionRow | undefined
      return row ? rowToDecision(row) : null
    },

    insertIssueIntent(intent: IssueIntentRecord): void {
      db.prepare(
        `INSERT INTO room_issue_intents (
          intent_id, decision_id, project_id, room_id, title, summary, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'queued_for_08', ?)`,
      ).run(
        intent.intentId,
        intent.decisionId,
        intent.projectId,
        intent.roomId,
        intent.title,
        intent.summary,
        intent.createdAt,
      )
    },

    getIssueIntentByDecision(decisionId: string): IssueIntentRecord | null {
      const row = db
        .prepare('SELECT * FROM room_issue_intents WHERE decision_id = ?')
        .get(decisionId) as IssueIntentRow | undefined
      return row ? rowToIssueIntent(row) : null
    },

    listIssueIntentsByRoom(roomId: string): IssueIntentRecord[] {
      const rows = db
        .prepare(
          'SELECT * FROM room_issue_intents WHERE room_id = ? ORDER BY created_at ASC, rowid ASC',
        )
        .all(roomId) as IssueIntentRow[]
      return rows.map(rowToIssueIntent)
    },

    listIssueIntents(projectId?: string): IssueIntentRecord[] {
      const rows = projectId
        ? (db
            .prepare(
              'SELECT * FROM room_issue_intents WHERE project_id = ? ORDER BY created_at DESC, intent_id ASC',
            )
            .all(projectId) as IssueIntentRow[])
        : (db
            .prepare(
              'SELECT * FROM room_issue_intents ORDER BY created_at DESC, intent_id ASC',
            )
            .all() as IssueIntentRow[])
      return rows.map(rowToIssueIntent)
    },

    getIdempotency(key: string): RoomIdempotencyRecord | null {
      const row = db
        .prepare('SELECT * FROM room_idempotency_keys WHERE idempotency_key = ?')
        .get(key) as IdempotencyRow | undefined
      if (!row) return null
      return {
        idempotencyKey: row.idempotency_key,
        operation: row.operation,
        payloadHash: row.payload_hash,
        responseJson: row.response_json,
        createdAt: row.created_at,
      }
    },

    saveIdempotency(
      key: string,
      operation: string,
      payloadHash: string,
      response: unknown,
    ): void {
      db.prepare(
        `INSERT INTO room_idempotency_keys (idempotency_key, operation, payload_hash, response_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        key,
        operation,
        payloadHash,
        JSON.stringify(response),
        new Date(clock()).toISOString(),
      )
    },
  }
}
