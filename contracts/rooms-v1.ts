// Shared v1 contract for 07 add-design-rooms.
// Enforces blind round-1 visibility, two-round deadlock escalation,
// deduplicated planning issue intents (queued for 08), demo scope-change
// reopening of the spec gate, and zero conversion into PR approval votes.

export type MeetingRoomKind =
  | 'planning'
  | 'architecture'
  | 'demo'
  | 'retrospective'

export type MeetingPhase =
  | 'blind_round_1'
  | 'revealed_round_1'
  | 'rebuttal_round_2'
  | 'decided'
  | 'deadlocked_escalated'

export type PositionStance =
  | 'accept'
  | 'revise'
  | 'defer'
  | 'decline'
  | 'veto'

export type DemoFeedbackKind =
  | 'blocker'
  | 'task'
  | 'follow_up'
  | 'declined'
  | 'scope_change'

export type EvidenceLink = {
  label: string
  kind: 'spec' | 'preview' | 'commit' | 'research' | 'metric' | 'issue'
  uri: string | null
}

export type BlindSubmissionStatus = {
  participantId: string
  role: string
  submitted: boolean
  submittedAt: string | null
  isChallenger: boolean
}

export type RevealedPosition = {
  id: string
  round: 1 | 2
  participantId: string
  role: string
  isChallenger: boolean
  stance: PositionStance
  severity: 'info' | 'concern' | 'blocker'
  summary: string
  evidence: EvidenceLink[]
  proposedAction: string | null
  submittedAt: string
}

export type DemoFeedbackItem = {
  id: string
  authorId: string
  role: string
  kind: DemoFeedbackKind
  summary: string
  evidence: EvidenceLink[]
  reopensSpecGate: boolean
  createdAt: string
}

export type MeetingDecision = {
  decisionId: string
  outcome: 'accept' | 'revise' | 'defer' | 'decline'
  rationale: string
  dissent: string[]
  revisitTrigger: string | null
  decidedBy: string
  decidedAt: string
  actionItems: Array<{ owner: string; summary: string; dueCondition: string }>
  prVoteAuthority: false // meetings can never issue a PR approval vote
}

export type IssueIntentRecord = {
  intentId: string
  decisionId: string // unique key ensuring deduplicated issue creation
  projectId: string
  roomId: string
  title: string
  summary: string
  status: 'queued_for_08' // GitHub writes remain stubbed until Package 08
  createdAt: string
}

export type DesignRoomView = {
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
  submissionStatuses: BlindSubmissionStatus[]
  // Always empty during `blind_round_1` so peers cannot infer unrevealed votes.
  revealedPositions: RevealedPosition[]
  demoFeedback: DemoFeedbackItem[]
  decision: MeetingDecision | null
  issueIntents: IssueIntentRecord[]
  escalatedInboxRequestId: string | null
  implementationPausedForSpec: boolean
  specAmendmentRequested: boolean
  requiresReDemo: boolean
  createdAt: string
  updatedAt: string
}

export type DesignRoomsSnapshot = {
  schemaVersion: 1
  source: 'fixture' | 'live'
  snapshotAt: string
  projects: Array<{ id: string; name: string }>
  rooms: DesignRoomView[]
  issueIntents: IssueIntentRecord[]
}

export type CreateRoomRequest = {
  projectId: string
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
  idempotencyKey: string
}

export type SubmitPositionRequest = {
  round: 1 | 2
  participantId: string
  role: string
  stance: PositionStance
  severity: 'info' | 'concern' | 'blocker'
  summary: string
  evidence: EvidenceLink[]
  proposedAction?: string | null
  idempotencyKey: string
}

export type RecordDecisionRequest = {
  outcome: 'accept' | 'revise' | 'defer' | 'decline'
  rationale: string
  dissent: string[]
  revisitTrigger?: string | null
  actionItems: Array<{ owner: string; summary: string; dueCondition: string }>
  issueTitle?: string
  issueSummary?: string
  idempotencyKey: string
}

export type SubmitDemoFeedbackRequest = {
  authorId: string
  role: string
  kind: DemoFeedbackKind
  summary: string
  evidence: EvidenceLink[]
  idempotencyKey: string
}
