// Shared v1 contract for Issue #1 Wave A:
//   10 · add-audit-ledger
//   11 · add-human-governance
//   12 · add-agent-evaluations
//
// Zero runtime dependencies. Secrets, raw prompts, private reasoning, and
// private notes are ALWAYS excluded/redacted before entering the ledger or APIs.

import type { PersonaPreset, RegistryRole } from './registry-v1.ts'

// ---------------------------------------------------------------------------
// Common constants & discriminants
// ---------------------------------------------------------------------------

export const GOVERNANCE_SCHEMA_VERSION = 1 as const
export const DEFAULT_RETENTION_DAYS = 365 as const
export const GENESIS_PREV_HASH = 'GENESIS' as const
export const MIN_EVIDENCE_WEIGHT_PERCENT = 60 as const

export type GovernanceDataSource = 'fixture' | 'live'

export type GovernanceSubTab = 'timeline' | 'controls' | 'access' | 'evaluations'

// ---------------------------------------------------------------------------
// 10 · add-audit-ledger
// ---------------------------------------------------------------------------

export type LedgerActorKind = 'owner' | 'agent' | 'supervisor' | 'system' | 'viewer'

export type LedgerActor = {
  actorId: string
  actorKind: LedgerActorKind
  displayName?: string
}

export type LedgerSource =
  | 'registry'
  | 'runs'
  | 'memory'
  | 'inbox'
  | 'rooms'
  | 'delivery'
  | 'manager'
  | 'governance'
  | 'evaluations'
  | 'system'

export type LedgerEventType =
  | 'assignment'
  | 'delegation'
  | 'tool_attempt'
  | 'policy_check'
  | 'approval'
  | 'denial'
  | 'memory_read'
  | 'memory_change'
  | 'handoff'
  | 'review'
  | 'cost'
  | 'retry'
  | 'release'
  | 'incident'
  | 'outcome'
  | 'export'
  | 'human_intervention'
  | 'rubric_change'
  | 'override'
  | 'viewer_grant'
  | 'retention_tombstone'
  | 'correction'

export type LedgerResult =
  | 'allowed'
  | 'denied'
  | 'succeeded'
  | 'failed'
  | 'unknown'
  | 'blocked'
  | 'recorded'

export type LedgerEvidenceRef = {
  kind: string
  id: string
  label?: string
  digest?: string | null
  uri?: string | null
}

export type LedgerPinnedVersions = {
  profile?: string | null
  personality?: string | null
  preset?: PersonaPreset | string | null
  assignmentFlavour?: string | null
  skills?: Record<string, string> | null
  model?: string | null
  policy?: string | null
  memorySnapshot?: string | null
  rubric?: string | null
}

export type LedgerGapCode =
  | 'missing_upstream'
  | 'redacted_secret'
  | 'unreported_metric'
  | 'retention_tombstone'
  | 'provider_unavailable'
  | 'clock_skew'
  | 'unknown'

export type LedgerGapMarker = {
  code: LedgerGapCode
  field: string
  message: string
}

/**
 * Append-only, project-scoped, hash-chained audit ledger record (`ledger_events`).
 * Expiry replaces `payload` with null and sets `isTombstoned: true` while keeping
 * `sequence`, `prevHash`, `eventHash`, and structural metadata intact so chain
 * verification continues to pass.
 */
export type LedgerEvent = {
  id: string
  projectId: string
  sequence: number
  prevHash: string
  eventHash: string
  idempotencyKey: string
  timestamp: string
  actor: LedgerActor
  correlationId: string | null
  source: LedgerSource
  action: string
  eventType: LedgerEventType
  summary: string
  statedRationale: string | null
  result: LedgerResult
  evidenceRefs: LedgerEvidenceRef[]
  highRisk: boolean
  gap: LedgerGapMarker | null
  isTombstoned: boolean
  tombstonedAt: string | null
  pinnedVersions: LedgerPinnedVersions
  payload: Record<string, unknown> | null
  redactedFields: string[]
}

/**
 * Append-only correction referencing an existing ledger event without mutating it
 * (`ledger_corrections`).
 */
export type LedgerCorrection = {
  id: string
  projectId: string
  eventId: string
  idempotencyKey: string
  timestamp: string
  actor: LedgerActor
  reason: string
  correctedFields: Record<string, unknown>
  evidenceRefs: LedgerEvidenceRef[]
}

export type LedgerChainVerification = {
  projectId: string
  valid: boolean
  checkedCount: number
  firstSequence: number | null
  lastSequence: number | null
  headHash: string | null
  tombstonedCount: number
  brokenAtSequence: number | null
  failureReason: string | null
  verifiedAt: string
}

export type LedgerRetentionPolicy = {
  projectId: string
  retentionDays: number
  updatedBy: string
  updatedAt: string
  lastPrunedAt: string | null
  tombstonedEventCount: number
}

export type LedgerRetentionSweepResult = {
  projectId: string
  cutoffTimestamp: string
  tombstonedCount: number
  verifiedAfterSweep: boolean
  sweptAt: string
}

/**
 * Input passed by subsystem hooks (registry, runs, memory, inbox, rooms,
 * delivery, manager, governance, evaluations) to append a ledger event.
 * If `highRisk` is true and the write fails, callers MUST fail closed.
 */
export type LedgerEventAppendInput = {
  projectId: string
  idempotencyKey: string
  timestamp?: string
  actor: LedgerActor
  correlationId?: string | null
  source: LedgerSource
  action: string
  eventType: LedgerEventType
  summary: string
  statedRationale?: string | null
  result: LedgerResult
  evidenceRefs?: LedgerEvidenceRef[]
  highRisk?: boolean
  gap?: LedgerGapMarker | null
  pinnedVersions?: LedgerPinnedVersions
  payload?: Record<string, unknown> | null
  /** Optional list of field paths already redacted by an upstream sanitizer before store persistence. */
  redactedFields?: string[]
}

export type LedgerCorrectionInput = {
  projectId: string
  eventId: string
  idempotencyKey: string
  timestamp?: string
  actor: LedgerActor
  reason: string
  correctedFields: Record<string, unknown>
  evidenceRefs?: LedgerEvidenceRef[]
}

export type LedgerTimelineQuery = {
  projectId: string
  search?: string
  source?: LedgerSource
  eventType?: LedgerEventType
  result?: LedgerResult
  actorKind?: LedgerActorKind
  correlationId?: string
  highRiskOnly?: boolean
  includeTombstoned?: boolean
  from?: string
  to?: string
  afterSequence?: number
  limit?: number
}

/**
 * Storage contract implemented by `server/store/ledger-store.ts` and consumed
 * by dual-write hooks, governance API, exports, and evaluations.
 */
export interface GovernanceLedgerStore {
  appendEvent(input: LedgerEventAppendInput): LedgerEvent
  appendCorrection(input: LedgerCorrectionInput): LedgerCorrection
  getEvent(projectId: string, eventId: string): LedgerEvent | null
  listEvents(query: LedgerTimelineQuery): LedgerEvent[]
  listCorrections(projectId: string, eventId?: string): LedgerCorrection[]
  verifyChain(projectId: string): LedgerChainVerification
  getRetentionPolicy(projectId: string): LedgerRetentionPolicy
  setRetentionPolicy(
    projectId: string,
    retentionDays: number,
    updatedBy: string,
    nowIso?: string,
  ): LedgerRetentionPolicy
  applyRetentionSweep(projectId: string, nowIso?: string): LedgerRetentionSweepResult
}

// ---------------------------------------------------------------------------
// 11 · add-human-governance
// ---------------------------------------------------------------------------

export type GovernanceTimelineEntry = {
  event: LedgerEvent
  corrections: LedgerCorrection[]
  blindMasked: boolean
}

export type GovernanceControlKind =
  | 'approve'
  | 'freeze'
  | 'unfreeze'
  | 'revoke'
  | 'rollback'
  | 'pause'
  | 'resume'

export type GovernanceControlTargetKind =
  | 'project'
  | 'run'
  | 'binding'
  | 'grant'
  | 'pr'
  | 'trace'
  | 'inbox_request'

export type GovernanceVerificationStatus = 'verified' | 'pending' | 'failed' | 'unverified'

export type GovernanceControlStatus = 'applied' | 'denied' | 'rolled_back' | 'pending'

export type GovernanceControlRecord = {
  id: string
  projectId: string
  kind: GovernanceControlKind
  targetKind: GovernanceControlTargetKind
  targetId: string
  scope: string
  impact: string
  verificationStatus: GovernanceVerificationStatus
  status: GovernanceControlStatus
  actor: LedgerActor
  rationale: string
  correlationId: string | null
  ledgerEventId: string | null
  createdAt: string
}

export type GovernanceControlRequest = {
  projectId: string
  kind: GovernanceControlKind
  targetKind: GovernanceControlTargetKind
  targetId: string
  scope: string
  impact: string
  rationale: string
  idempotencyKey: string
  correlationId?: string | null
}

export type GovernanceExportFormat = 'md' | 'html' | 'pdf'

export type GovernanceExportMimeType =
  | 'text/markdown'
  | 'text/html'
  | 'application/pdf'

export type GovernanceExportReceipt = {
  exportId: string
  projectId: string
  format: GovernanceExportFormat
  mimeType: GovernanceExportMimeType
  fileName: string
  byteLength: number
  sha256: string
  includedEventCount: number
  includedEvaluationCount: number
  redacted: true
  generatedBy: LedgerActor
  generatedAt: string
  ledgerEventId: string
}

export type ViewerGrantScope =
  | 'timeline:read'
  | 'audit:read'
  | 'controls:read'
  | 'export:read'

export type ViewerGrantStatus = 'active' | 'revoked' | 'expired'

/**
 * Project-scoped read-only viewer grant (`viewer_grants`).
 * Only token hashes are stored in SQLite; the plaintext token is returned
 * exactly once upon issuance and never exposed in read/list views.
 */
export type ViewerGrant = {
  id: string
  projectId: string
  label: string
  tokenPrefix: string
  scopes: ViewerGrantScope[]
  status: ViewerGrantStatus
  issuedBy: string
  issuedAt: string
  expiresAt: string | null
  revokedAt: string | null
  revokedBy: string | null
  revokeReason: string | null
  lastUsedAt: string | null
}

export type ViewerGrantCreateRequest = {
  projectId: string
  label: string
  scopes: ViewerGrantScope[]
  expiresAt?: string | null
  idempotencyKey: string
}

export type ViewerGrantIssueResponse = {
  grant: ViewerGrant
  token: string
  ledgerEventId: string
}

export type ViewerGrantRevokeRequest = {
  reason: string
  idempotencyKey: string
}

/**
 * Encodes BUG-016 review-approval policy:
 * - `fast_path` (requiredApprovals: 1) is strictly for non-functional low-risk changes.
 * - Functional and spec PRs require `requiredApprovals: 2`.
 * - Any active non-author independent role may satisfy the 2nd approval.
 */
export type ReviewApprovalPolicy = {
  fastPathRequiredApprovals: 1
  functionalRequiredApprovals: 2
  fastPathAllowedOnlyForNonFunctionalLowRisk: true
  eligibleSecondReviewerRoles: RegistryRole[]
  summary: string
}

export const DEFAULT_REVIEW_APPROVAL_POLICY: ReviewApprovalPolicy = {
  fastPathRequiredApprovals: 1,
  functionalRequiredApprovals: 2,
  fastPathAllowedOnlyForNonFunctionalLowRisk: true,
  eligibleSecondReviewerRoles: [
    'manager',
    'research_lead',
    'research',
    'architect',
    'backend',
    'ui',
    'qa',
    'security',
  ],
  summary:
    'fast_path (1 approval) is strictly for non-functional low-risk changes; functional and spec PRs require 2 independent approvals from any active non-author role (e.g., QA + Architect, Security, or Research).',
}

export type GovernanceSnapshot = {
  schemaVersion: typeof GOVERNANCE_SCHEMA_VERSION
  source: GovernanceDataSource
  snapshotAt: string
  projectId: string
  timeline: GovernanceTimelineEntry[]
  verification: LedgerChainVerification
  controls: GovernanceControlRecord[]
  retention: LedgerRetentionPolicy
  grants: ViewerGrant[]
  exports: GovernanceExportReceipt[]
  reviewPolicy: ReviewApprovalPolicy
}

// ---------------------------------------------------------------------------
// 12 · add-agent-evaluations
// ---------------------------------------------------------------------------

export type EvaluationDimensionKey =
  | 'task_success'
  | 'quality'
  | 'learning_and_memory'
  | 'decision_quality'
  | 'collaboration'
  | 'efficiency'
  | 'governance'

export const DEFAULT_EVALUATION_WEIGHTS: Record<EvaluationDimensionKey, number> = {
  task_success: 25,
  quality: 20,
  learning_and_memory: 15,
  decision_quality: 10,
  collaboration: 10,
  efficiency: 10,
  governance: 10,
}

export const ALL_REGISTRY_ROLES: readonly RegistryRole[] = [
  'manager',
  'research_lead',
  'research',
  'architect',
  'backend',
  'ui',
  'qa',
  'security',
] as const

export type EvaluationRubricStatus = 'draft' | 'published' | 'superseded'

export type EvaluationRubricDimension = {
  key: EvaluationDimensionKey
  label: string
  weight: number
  criteria: string
  requiredEvidenceKinds: string[]
  allowNotApplicable: boolean
}

/**
 * Owner-reviewable role rubric (`evaluation_rubrics`).
 * Starts as `draft` until an owner executes Approve & Publish (audited in ledger).
 */
export type EvaluationRubric = {
  id: string
  projectId: string
  role: RegistryRole
  version: number
  status: EvaluationRubricStatus
  dimensions: EvaluationRubricDimension[]
  minEvidenceWeightPercent: number
  requireVerifiedOutcome: boolean
  createdBy: string
  createdAt: string
  updatedAt: string
  approvedBy: string | null
  publishedAt: string | null
  ledgerEventId: string | null
}

export type EvaluationRubricPublishRequest = {
  idempotencyKey: string
  rationale?: string
}

export type EvaluationDimensionStatus = 'scored' | 'missing_evidence' | 'not_applicable'

export type EvaluationDimensionScore = {
  key: EvaluationDimensionKey
  label: string
  baseWeight: number
  normalizedWeight: number | null
  status: EvaluationDimensionStatus
  rawScore: number | null
  weightedScore: number | null
  exclusionReason: string | null
  evidenceRefs: LedgerEvidenceRef[]
  notes: string | null
}

export type EvaluationExcludedDimension = {
  key: EvaluationDimensionKey
  baseWeight: number
  reason: string
}

export type EvaluationStatus =
  | 'scored'
  | 'insufficient_evidence'
  | 'disputed'
  | 'corrected'

export type EvaluationOutcomeVerification = 'verified' | 'unverified' | 'failed'

export type CriticalGovernanceIncident = {
  incidentId: string
  ledgerEventId: string
  severity: 'critical' | 'high'
  title: string
  summary: string
  occurredAt: string
  resolved: boolean
}

export type EvaluationDisputeStatus = 'open' | 'upheld' | 'rejected'

export type EvaluationDispute = {
  id: string
  evaluationId: string
  projectId: string
  raisedBy: LedgerActor
  reason: string
  contestedDimensions: EvaluationDimensionKey[]
  evidenceRefs: LedgerEvidenceRef[]
  status: EvaluationDisputeStatus
  createdAt: string
  resolvedAt: string | null
  resolvedBy: string | null
  resolutionNote: string | null
}

export type EvaluationDisputeCreateRequest = {
  reason: string
  contestedDimensions: EvaluationDimensionKey[]
  evidenceRefs?: LedgerEvidenceRef[]
  idempotencyKey: string
}

export type EvaluationDimensionDelta = {
  key: EvaluationDimensionKey
  previousRawScore: number | null
  correctedRawScore: number | null
  previousStatus: EvaluationDimensionStatus
  correctedStatus: EvaluationDimensionStatus
}

/**
 * Append-only attributed correction (`evaluation_corrections`) preserving
 * the original evaluation record intact.
 */
export type EvaluationCorrection = {
  id: string
  evaluationId: string
  projectId: string
  idempotencyKey: string
  previousTotalScore: number | null
  correctedTotalScore: number | null
  previousStatus: EvaluationStatus
  correctedStatus: EvaluationStatus
  changedDimensions: EvaluationDimensionDelta[]
  reason: string
  actor: LedgerActor
  evidenceRefs: LedgerEvidenceRef[]
  ledgerEventId: string | null
  createdAt: string
}

export type EvaluationCorrectionCreateRequest = {
  reason: string
  dimensionOverrides: Array<{
    key: EvaluationDimensionKey
    rawScore: number | null
    status: EvaluationDimensionStatus
    notes?: string | null
  }>
  evidenceRefs?: LedgerEvidenceRef[]
  idempotencyKey: string
}

/**
 * Owner-only evaluation record in Wave A.
 * Agents cannot read their own evaluations, and scores NEVER auto-grant
 * permissions, promote reviewers, or rewrite personality/memory.
 */
export type EvaluationRecord = {
  id: string
  projectId: string
  agentProfileId: string
  agentDisplayName: string
  bindingId: string | null
  role: RegistryRole
  rubricId: string
  rubricVersion: number
  periodStart: string
  periodEnd: string
  status: EvaluationStatus
  outcomeVerification: EvaluationOutcomeVerification
  evidenceCoveragePercent: number
  minRequiredCoveragePercent: number
  excludedDimensions: EvaluationExcludedDimension[]
  rawWeightedTotal: number | null
  normalizedTotalScore: number | null
  scoreWithheldReason: string | null
  dimensions: EvaluationDimensionScore[]
  criticalIncidents: CriticalGovernanceIncident[]
  scoringMode: 'deterministic' | 'human_calibrated'
  calibrationNote: string | null
  disputes: EvaluationDispute[]
  corrections: EvaluationCorrection[]
  pinnedVersions: LedgerPinnedVersions
  autoPermissionGrant: false
  autoReviewerPromotion: false
  autoPersonalityRewrite: false
  visibility: 'owner_only'
  evaluatedAt: string
  ledgerEventId: string | null
}

export type EvaluationSnapshot = {
  schemaVersion: typeof GOVERNANCE_SCHEMA_VERSION
  source: GovernanceDataSource
  snapshotAt: string
  projectId: string
  rubrics: EvaluationRubric[]
  evaluations: EvaluationRecord[]
  disputes: EvaluationDispute[]
  corrections: EvaluationCorrection[]
}
