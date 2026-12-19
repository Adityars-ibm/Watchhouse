import type {
  BlindSubmissionStatus,
  DemoFeedbackItem,
  DemoFeedbackKind,
  DesignRoomsSnapshot,
  DesignRoomView,
  EvidenceLink,
  IssueIntentRecord,
  MeetingDecision,
  MeetingPhase,
  MeetingRoomKind,
  PositionStance,
  RevealedPosition,
} from '../../contracts/rooms-v1.ts'
import {
  array,
  bool,
  choice,
  httpsUrl,
  id,
  nullable,
  shape,
  text,
  utc,
} from '../memory/shared.ts'

export const ROOM_KINDS = [
  'planning',
  'architecture',
  'demo',
  'retrospective',
] as const satisfies readonly MeetingRoomKind[]

export const ROOM_PHASES = [
  'blind_round_1',
  'revealed_round_1',
  'rebuttal_round_2',
  'decided',
  'deadlocked_escalated',
] as const satisfies readonly MeetingPhase[]

export const roomKindLabels: Record<MeetingRoomKind, string> = {
  planning: 'Planning',
  architecture: 'Architecture',
  demo: 'Demo',
  retrospective: 'Retrospective',
}

export const phaseLabels: Record<MeetingPhase, string> = {
  blind_round_1: 'Blind Round 1',
  revealed_round_1: 'Revealed Round 1',
  rebuttal_round_2: 'Round 2 Rebuttal',
  decided: 'Decided',
  deadlocked_escalated: 'Deadlocked · Escalated',
}

export const stanceLabels: Record<PositionStance, string> = {
  accept: 'Accept',
  revise: 'Revise',
  defer: 'Defer',
  decline: 'Decline',
  veto: 'Veto',
}

export const demoFeedbackLabels: Record<DemoFeedbackKind, string> = {
  blocker: 'Blocker',
  task: 'Task',
  follow_up: 'Follow-up',
  declined: 'Declined',
  scope_change: 'Scope change',
}

const evidenceLinkShape = shape<EvidenceLink>({
  label: text,
  kind: choice('spec', 'preview', 'commit', 'research', 'metric', 'issue'),
  uri: nullable(httpsUrl),
})

const submissionStatusShape = shape<BlindSubmissionStatus>({
  participantId: id,
  role: text,
  submitted: bool,
  submittedAt: nullable(utc),
  isChallenger: bool,
})

const revealedPositionShape = shape<RevealedPosition>({
  id,
  round: choice(1, 2),
  participantId: id,
  role: text,
  isChallenger: bool,
  stance: choice('accept', 'revise', 'defer', 'decline', 'veto'),
  severity: choice('info', 'concern', 'blocker'),
  summary: text,
  evidence: array(evidenceLinkShape),
  proposedAction: nullable(text),
  submittedAt: utc,
})

const demoFeedbackShape = shape<DemoFeedbackItem>({
  id,
  authorId: id,
  role: text,
  kind: choice('blocker', 'task', 'follow_up', 'declined', 'scope_change'),
  summary: text,
  evidence: array(evidenceLinkShape),
  reopensSpecGate: bool,
  createdAt: utc,
})

const actionItemShape = shape<MeetingDecision['actionItems'][number]>({
  owner: text,
  summary: text,
  dueCondition: text,
})

const meetingDecisionShape = shape<MeetingDecision>({
  decisionId: id,
  outcome: choice('accept', 'revise', 'defer', 'decline'),
  rationale: text,
  dissent: array(text),
  revisitTrigger: nullable(text),
  decidedBy: text,
  decidedAt: utc,
  actionItems: array(actionItemShape),
  prVoteAuthority: choice(false),
})

const issueIntentShape = shape<IssueIntentRecord>({
  intentId: id,
  decisionId: id,
  projectId: id,
  roomId: id,
  title: text,
  summary: text,
  status: choice('queued_for_08'),
  createdAt: utc,
})

const projectSummaryShape = shape<DesignRoomsSnapshot['projects'][number]>({
  id,
  name: text,
})

const roomShape = shape<DesignRoomView>({
  id,
  projectId: id,
  projectName: text,
  workRef: id,
  kind: choice(...ROOM_KINDS),
  title: text,
  question: text,
  presenterId: id,
  presenterEvidence: array(evidenceLinkShape),
  requiredRoles: array(text),
  challengerId: id,
  deadlineAt: utc,
  outcomeRule: text,
  phase: choice(...ROOM_PHASES),
  round: choice(1, 2),
  submissionStatuses: array(submissionStatusShape),
  revealedPositions: array(revealedPositionShape),
  demoFeedback: array(demoFeedbackShape),
  decision: nullable(meetingDecisionShape),
  issueIntents: array(issueIntentShape),
  escalatedInboxRequestId: nullable(id),
  implementationPausedForSpec: bool,
  specAmendmentRequested: bool,
  requiresReDemo: bool,
  createdAt: utc,
  updatedAt: utc,
})

const snapshotShape = shape<DesignRoomsSnapshot>({
  schemaVersion: choice(1),
  source: choice('fixture', 'live'),
  snapshotAt: utc,
  projects: array(projectSummaryShape),
  rooms: array(roomShape),
  issueIntents: array(issueIntentShape),
})

function hasUnique<T>(items: T[], getKey: (item: T) => string): boolean {
  const seen = new Set<string>()
  for (const item of items) {
    const k = getKey(item)
    if (seen.has(k)) return false
    seen.add(k)
  }
  return true
}

function validRoomInvariants(room: DesignRoomView): boolean {
  if (!hasUnique(room.submissionStatuses, (s) => s.participantId)) return false
  if (!hasUnique(room.revealedPositions, (p) => p.id)) return false
  if (!hasUnique(room.demoFeedback, (f) => f.id)) return false
  if (!hasUnique(room.issueIntents, (i) => i.intentId)) return false
  if (!hasUnique(room.issueIntents, (i) => i.decisionId)) return false

  for (const s of room.submissionStatuses) {
    if (s.submitted !== (s.submittedAt !== null)) return false
  }

  // Blind Round 1: unrevealed positions MUST never appear before reveal.
  if (room.phase === 'blind_round_1') {
    if (room.revealedPositions.length > 0) return false
    if (room.decision !== null) return false
    if (room.issueIntents.length > 0) return false
  }

  if (room.phase === 'deadlocked_escalated' && room.decision !== null) {
    return false
  }

  if (room.decision !== null && room.decision.prVoteAuthority !== false) {
    return false
  }

  // Only accepted planning decisions may carry queued issue intents.
  for (const intent of room.issueIntents) {
    if (
      room.kind !== 'planning' ||
      room.decision === null ||
      room.decision.outcome !== 'accept' ||
      intent.roomId !== room.id ||
      intent.projectId !== room.projectId ||
      intent.decisionId !== room.decision.decisionId
    ) {
      return false
    }
  }

  return true
}

export function validateDesignRoomsSnapshot(
  value: unknown,
  source?: DesignRoomsSnapshot['source'],
): value is DesignRoomsSnapshot {
  if (!snapshotShape(value)) return false
  if (source !== undefined && value.source !== source) return false

  if (!hasUnique(value.projects, (p) => p.id)) return false
  if (!hasUnique(value.rooms, (r) => r.id)) return false
  if (!hasUnique(value.issueIntents, (i) => i.intentId)) return false
  if (!hasUnique(value.issueIntents, (i) => i.decisionId)) return false

  for (const room of value.rooms) {
    if (!validRoomInvariants(room)) return false
  }

  const roomById = new Map(value.rooms.map((r) => [r.id, r]))
  for (const intent of value.issueIntents) {
    const room = roomById.get(intent.roomId)
    if (
      !room ||
      room.kind !== 'planning' ||
      room.projectId !== intent.projectId ||
      room.decision === null ||
      room.decision.outcome !== 'accept' ||
      room.decision.decisionId !== intent.decisionId
    ) {
      return false
    }
  }

  return true
}

export function safeEvidenceHref(uri: string | null): string | null {
  return uri !== null && httpsUrl(uri) ? uri : null
}

export function isBlindRound(room: DesignRoomView): boolean {
  return room.phase === 'blind_round_1'
}

export function isDeadlocked(room: DesignRoomView): boolean {
  return room.phase === 'deadlocked_escalated'
}

export function hasScopeChangePause(room: DesignRoomView): boolean {
  return room.implementationPausedForSpec === true
}

// Defense-in-depth helper: never expose positions while Blind Round 1 is active.
export function visiblePositions(room: DesignRoomView): RevealedPosition[] {
  if (room.phase === 'blind_round_1') return []
  return room.revealedPositions
}

export function positionsByRound(room: DesignRoomView): {
  round1: RevealedPosition[]
  round2: RevealedPosition[]
} {
  const list = visiblePositions(room)
  return {
    round1: list.filter((p) => p.round === 1),
    round2: list.filter((p) => p.round === 2),
  }
}

export function submissionSummary(room: DesignRoomView): {
  submitted: number
  waiting: number
  total: number
} {
  const total = room.submissionStatuses.length
  const submitted = room.submissionStatuses.filter((s) => s.submitted).length
  return { submitted, waiting: total - submitted, total }
}

export function hasUnresolvedVeto(room: DesignRoomView): boolean {
  return visiblePositions(room).some((p) => p.stance === 'veto')
}

export function deduplicatedIntents(
  intents: IssueIntentRecord[],
): IssueIntentRecord[] {
  const seen = new Set<string>()
  const out: IssueIntentRecord[] = []
  for (const intent of intents) {
    if (!seen.has(intent.decisionId)) {
      seen.add(intent.decisionId)
      out.push(intent)
    }
  }
  return out
}

export function filterRooms(
  snapshot: DesignRoomsSnapshot,
  projectId: string,
  kind: MeetingRoomKind | 'all',
): DesignRoomView[] {
  return snapshot.rooms.filter(
    (room) =>
      (!projectId || room.projectId === projectId) &&
      (kind === 'all' || room.kind === kind),
  )
}
