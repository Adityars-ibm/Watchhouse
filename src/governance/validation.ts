// Runtime validation and display helpers for Issue #1 Wave A Governance UI.
// Matches contracts/governance-v1.ts strictly with zero runtime dependencies.

import {
  ALL_REGISTRY_ROLES,
  DEFAULT_EVALUATION_WEIGHTS,
  DEFAULT_RETENTION_DAYS,
  GOVERNANCE_SCHEMA_VERSION,
  MIN_EVIDENCE_WEIGHT_PERCENT,
  type CriticalGovernanceIncident,
  type EvaluationCorrection,
  type EvaluationDimensionDelta,
  type EvaluationDimensionKey,
  type EvaluationDimensionScore,
  type EvaluationDimensionStatus,
  type EvaluationDispute,
  type EvaluationDisputeStatus,
  type EvaluationExcludedDimension,
  type EvaluationOutcomeVerification,
  type EvaluationRecord,
  type EvaluationRubric,
  type EvaluationRubricDimension,
  type EvaluationRubricStatus,
  type EvaluationSnapshot,
  type EvaluationStatus,
  type GovernanceControlKind,
  type GovernanceControlRecord,
  type GovernanceControlStatus,
  type GovernanceControlTargetKind,
  type GovernanceDataSource,
  type GovernanceExportFormat,
  type GovernanceExportMimeType,
  type GovernanceExportReceipt,
  type GovernanceSnapshot,
  type GovernanceSubTab,
  type GovernanceTimelineEntry,
  type GovernanceVerificationStatus,
  type LedgerActor,
  type LedgerActorKind,
  type LedgerChainVerification,
  type LedgerCorrection,
  type LedgerEvent,
  type LedgerEventType,
  type LedgerEvidenceRef,
  type LedgerGapCode,
  type LedgerGapMarker,
  type LedgerPinnedVersions,
  type LedgerResult,
  type LedgerRetentionPolicy,
  type LedgerRetentionSweepResult,
  type LedgerSource,
  type ReviewApprovalPolicy,
  type ViewerGrant,
  type ViewerGrantIssueResponse,
  type ViewerGrantScope,
  type ViewerGrantStatus,
} from '../../contracts/governance-v1.ts'
import type { RegistryRole } from '../../contracts/registry-v1.ts'
import {
  array,
  bool,
  choice,
  count,
  id,
  nullable,
  text,
  utc,
  type Check,
} from '../memory/shared.ts'

export const GOVERNANCE_SUB_TABS: readonly {
  id: GovernanceSubTab
  label: string
}[] = [
  { id: 'timeline', label: 'Timeline & Audit' },
  { id: 'controls', label: 'Controls & Exports' },
  { id: 'access', label: 'Access & Retention' },
  { id: 'evaluations', label: 'Evaluations & Rubrics' },
] as const

export const LEDGER_ACTOR_KINDS = [
  'owner',
  'agent',
  'supervisor',
  'system',
  'viewer',
] as const satisfies readonly LedgerActorKind[]

export const LEDGER_SOURCES = [
  'registry',
  'runs',
  'memory',
  'inbox',
  'rooms',
  'delivery',
  'manager',
  'governance',
  'evaluations',
  'system',
] as const satisfies readonly LedgerSource[]

export const LEDGER_EVENT_TYPES = [
  'assignment',
  'delegation',
  'tool_attempt',
  'policy_check',
  'approval',
  'denial',
  'memory_read',
  'memory_change',
  'handoff',
  'review',
  'cost',
  'retry',
  'release',
  'incident',
  'outcome',
  'export',
  'human_intervention',
  'rubric_change',
  'override',
  'viewer_grant',
  'retention_tombstone',
  'correction',
] as const satisfies readonly LedgerEventType[]

export const LEDGER_RESULTS = [
  'allowed',
  'denied',
  'succeeded',
  'failed',
  'unknown',
  'blocked',
  'recorded',
] as const satisfies readonly LedgerResult[]

export const LEDGER_GAP_CODES = [
  'missing_upstream',
  'redacted_secret',
  'unreported_metric',
  'retention_tombstone',
  'provider_unavailable',
  'clock_skew',
  'unknown',
] as const satisfies readonly LedgerGapCode[]

export const CONTROL_KINDS = [
  'approve',
  'freeze',
  'unfreeze',
  'revoke',
  'rollback',
  'pause',
  'resume',
] as const satisfies readonly GovernanceControlKind[]

export const CONTROL_TARGET_KINDS = [
  'project',
  'run',
  'binding',
  'grant',
  'pr',
  'trace',
  'inbox_request',
] as const satisfies readonly GovernanceControlTargetKind[]

export const CONTROL_VERIFICATION_STATUSES = [
  'verified',
  'pending',
  'failed',
  'unverified',
] as const satisfies readonly GovernanceVerificationStatus[]

export const CONTROL_STATUSES = [
  'applied',
  'denied',
  'rolled_back',
  'pending',
] as const satisfies readonly GovernanceControlStatus[]

export const EXPORT_FORMATS = [
  'md',
  'html',
  'pdf',
] as const satisfies readonly GovernanceExportFormat[]

export const EXPORT_MIME_TYPES = [
  'text/markdown',
  'text/html',
  'application/pdf',
] as const satisfies readonly GovernanceExportMimeType[]

export const VIEWER_GRANT_SCOPES = [
  'timeline:read',
  'audit:read',
  'controls:read',
  'export:read',
] as const satisfies readonly ViewerGrantScope[]

export const VIEWER_GRANT_STATUSES = [
  'active',
  'revoked',
  'expired',
] as const satisfies readonly ViewerGrantStatus[]

export const EVALUATION_DIMENSION_KEYS = [
  'task_success',
  'quality',
  'learning_and_memory',
  'decision_quality',
  'collaboration',
  'efficiency',
  'governance',
] as const satisfies readonly EvaluationDimensionKey[]

export const EVALUATION_RUBRIC_STATUSES = [
  'draft',
  'published',
  'superseded',
] as const satisfies readonly EvaluationRubricStatus[]

export const EVALUATION_DIMENSION_STATUSES = [
  'scored',
  'missing_evidence',
  'not_applicable',
] as const satisfies readonly EvaluationDimensionStatus[]

export const EVALUATION_STATUSES = [
  'scored',
  'insufficient_evidence',
  'disputed',
  'corrected',
] as const satisfies readonly EvaluationStatus[]

export const EVALUATION_OUTCOME_VERIFICATIONS = [
  'verified',
  'unverified',
  'failed',
] as const satisfies readonly EvaluationOutcomeVerification[]

export const EVALUATION_DISPUTE_STATUSES = [
  'open',
  'upheld',
  'rejected',
] as const satisfies readonly EvaluationDisputeStatus[]

export const ROLE_LABELS: Record<RegistryRole, string> = {
  manager: 'Manager',
  research_lead: 'Research Lead',
  research: 'Research',
  architect: 'Architect',
  backend: 'Backend',
  ui: 'UI',
  qa: 'QA',
  security: 'Security',
}

export const EVENT_TYPE_LABELS: Record<LedgerEventType, string> = {
  assignment: 'Assignment',
  delegation: 'Delegation',
  tool_attempt: 'Tool attempt',
  policy_check: 'Policy check',
  approval: 'Approval',
  denial: 'Denial',
  memory_read: 'Memory read',
  memory_change: 'Memory change',
  handoff: 'Handoff',
  review: 'Review',
  cost: 'Cost',
  retry: 'Retry',
  release: 'Release',
  incident: 'Incident',
  outcome: 'Outcome',
  export: 'Export',
  human_intervention: 'Human intervention',
  rubric_change: 'Rubric change',
  override: 'Override',
  viewer_grant: 'Viewer grant',
  retention_tombstone: 'Retention tombstone',
  correction: 'Correction',
}

export const SOURCE_LABELS: Record<LedgerSource, string> = {
  registry: 'Registry',
  runs: 'Runs',
  memory: 'Memory',
  inbox: 'Needs You',
  rooms: 'Rooms',
  delivery: 'Delivery',
  manager: 'Manager',
  governance: 'Governance',
  evaluations: 'Evaluations',
  system: 'System',
}

export const RESULT_LABELS: Record<LedgerResult, string> = {
  allowed: 'Allowed',
  denied: 'Denied',
  succeeded: 'Succeeded',
  failed: 'Failed',
  unknown: 'Unknown',
  blocked: 'Blocked',
  recorded: 'Recorded',
}

export const CONTROL_KIND_LABELS: Record<GovernanceControlKind, string> = {
  approve: 'Approve',
  freeze: 'Freeze',
  unfreeze: 'Unfreeze',
  revoke: 'Revoke',
  rollback: 'Rollback',
  pause: 'Pause',
  resume: 'Resume',
}

export const SCOPE_LABELS: Record<ViewerGrantScope, string> = {
  'timeline:read': 'Read timeline',
  'audit:read': 'Read audit & verify',
  'controls:read': 'Read controls',
  'export:read': 'Download exports',
}

export const DIMENSION_LABELS: Record<EvaluationDimensionKey, string> = {
  task_success: 'Task success',
  quality: 'Quality',
  learning_and_memory: 'Learning & memory',
  decision_quality: 'Decision quality',
  collaboration: 'Collaboration',
  efficiency: 'Efficiency',
  governance: 'Governance',
}

// ---------------------------------------------------------------------------
// Primitive helpers
// ---------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const optional =
  (check: Check): Check =>
  (v) =>
    v === undefined || check(v)

const posInt: Check = (v) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1

const finiteNonNeg: Check = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0

const percent: Check = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100

const anyText: Check = (v) => typeof v === 'string'

const stringRecord: Check = (v) =>
  isRecord(v) && Object.values(v).every((item) => typeof item === 'string')

const recordOrNull: Check = (v) => v === null || isRecord(v)

function obj<T extends object>(fields: Record<keyof T, Check>) {
  const keys = Object.keys(fields) as (keyof T)[]
  return (v: unknown): v is T => {
    if (!isRecord(v)) return false
    return keys.every((k) => fields[k](v[k as string]))
  }
}

// ---------------------------------------------------------------------------
// Validators matching contracts/governance-v1.ts
// ---------------------------------------------------------------------------

export const isLedgerActor = obj<LedgerActor>({
  actorId: text,
  actorKind: choice(...LEDGER_ACTOR_KINDS),
  displayName: optional(anyText),
})

export const isLedgerEvidenceRef = obj<LedgerEvidenceRef>({
  kind: text,
  id: text,
  label: optional(anyText),
  digest: optional(nullable(anyText)),
  uri: optional(nullable(anyText)),
})

export const isLedgerPinnedVersions = obj<LedgerPinnedVersions>({
  profile: optional(nullable(anyText)),
  personality: optional(nullable(anyText)),
  preset: optional(nullable(anyText)),
  assignmentFlavour: optional(nullable(anyText)),
  skills: optional(nullable(stringRecord)),
  model: optional(nullable(anyText)),
  policy: optional(nullable(anyText)),
  memorySnapshot: optional(nullable(anyText)),
  rubric: optional(nullable(anyText)),
})

export const isLedgerGapMarker = obj<LedgerGapMarker>({
  code: choice(...LEDGER_GAP_CODES),
  field: text,
  message: text,
})

const ledgerEventShape = obj<LedgerEvent>({
  id,
  projectId: id,
  sequence: posInt,
  prevHash: text,
  eventHash: text,
  idempotencyKey: text,
  timestamp: utc,
  actor: isLedgerActor,
  correlationId: nullable(text),
  source: choice(...LEDGER_SOURCES),
  action: text,
  eventType: choice(...LEDGER_EVENT_TYPES),
  summary: anyText,
  statedRationale: nullable(anyText),
  result: choice(...LEDGER_RESULTS),
  evidenceRefs: array(isLedgerEvidenceRef),
  highRisk: bool,
  gap: nullable(isLedgerGapMarker),
  isTombstoned: bool,
  tombstonedAt: nullable(utc),
  pinnedVersions: isLedgerPinnedVersions,
  payload: recordOrNull,
  redactedFields: array(anyText),
})

export function isLedgerEvent(value: unknown): value is LedgerEvent {
  if (!ledgerEventShape(value)) return false
  // Tombstoned events MUST redact their payload to null and carry a timestamp
  // while keeping sequence, prevHash, and eventHash intact.
  if (value.isTombstoned) {
    if (value.payload !== null) return false
    if (value.tombstonedAt === null) return false
  }
  return true
}

export const isLedgerCorrection = obj<LedgerCorrection>({
  id,
  projectId: id,
  eventId: id,
  idempotencyKey: text,
  timestamp: utc,
  actor: isLedgerActor,
  reason: text,
  correctedFields: isRecord,
  evidenceRefs: array(isLedgerEvidenceRef),
})

export const isLedgerChainVerification = obj<LedgerChainVerification>({
  projectId: id,
  valid: bool,
  checkedCount: count,
  firstSequence: nullable(posInt),
  lastSequence: nullable(posInt),
  headHash: nullable(text),
  tombstonedCount: count,
  brokenAtSequence: nullable(posInt),
  failureReason: nullable(anyText),
  verifiedAt: utc,
})

export const isLedgerRetentionPolicy = obj<LedgerRetentionPolicy>({
  projectId: id,
  retentionDays: posInt,
  updatedBy: text,
  updatedAt: utc,
  lastPrunedAt: nullable(utc),
  tombstonedEventCount: count,
})

export const isLedgerRetentionSweepResult = obj<LedgerRetentionSweepResult>({
  projectId: id,
  cutoffTimestamp: utc,
  tombstonedCount: count,
  verifiedAfterSweep: bool,
  sweptAt: utc,
})

export const isGovernanceTimelineEntry = obj<GovernanceTimelineEntry>({
  event: isLedgerEvent,
  corrections: array(isLedgerCorrection),
  blindMasked: bool,
})

export const isGovernanceControlRecord = obj<GovernanceControlRecord>({
  id,
  projectId: id,
  kind: choice(...CONTROL_KINDS),
  targetKind: choice(...CONTROL_TARGET_KINDS),
  targetId: text,
  scope: text,
  impact: text,
  verificationStatus: choice(...CONTROL_VERIFICATION_STATUSES),
  status: choice(...CONTROL_STATUSES),
  actor: isLedgerActor,
  rationale: anyText,
  correlationId: nullable(text),
  ledgerEventId: nullable(text),
  createdAt: utc,
})

export const isGovernanceExportReceipt = obj<GovernanceExportReceipt>({
  exportId: id,
  projectId: id,
  format: choice(...EXPORT_FORMATS),
  mimeType: choice(...EXPORT_MIME_TYPES),
  fileName: text,
  byteLength: count,
  sha256: text,
  includedEventCount: count,
  includedEvaluationCount: count,
  redacted: choice(true),
  generatedBy: isLedgerActor,
  generatedAt: utc,
  ledgerEventId: text,
})

const viewerGrantShape = obj<ViewerGrant>({
  id,
  projectId: id,
  label: text,
  tokenPrefix: text,
  scopes: array(choice(...VIEWER_GRANT_SCOPES)),
  status: choice(...VIEWER_GRANT_STATUSES),
  issuedBy: text,
  issuedAt: utc,
  expiresAt: nullable(utc),
  revokedAt: nullable(utc),
  revokedBy: nullable(text),
  revokeReason: nullable(anyText),
  lastUsedAt: nullable(utc),
})

export function isViewerGrant(value: unknown): value is ViewerGrant {
  if (!viewerGrantShape(value)) return false
  // Read/list viewer grants MUST never expose plaintext tokens or hashes.
  const raw = value as Record<string, unknown>
  if ('token' in raw || 'tokenHash' in raw || 'secret' in raw) return false
  if (value.scopes.length === 0) return false
  if (value.status === 'revoked' && value.revokedAt === null) return false
  return true
}

export const isViewerGrantIssueResponse = obj<ViewerGrantIssueResponse>({
  grant: isViewerGrant,
  token: text,
  ledgerEventId: text,
})

export const isReviewApprovalPolicy = obj<ReviewApprovalPolicy>({
  fastPathRequiredApprovals: choice(1),
  functionalRequiredApprovals: choice(2),
  fastPathAllowedOnlyForNonFunctionalLowRisk: choice(true),
  eligibleSecondReviewerRoles: array(choice(...ALL_REGISTRY_ROLES)),
  summary: text,
})

const governanceSnapshotShape = obj<GovernanceSnapshot>({
  schemaVersion: choice(GOVERNANCE_SCHEMA_VERSION),
  source: choice('fixture', 'live'),
  snapshotAt: utc,
  projectId: id,
  timeline: array(isGovernanceTimelineEntry),
  verification: isLedgerChainVerification,
  controls: array(isGovernanceControlRecord),
  retention: isLedgerRetentionPolicy,
  grants: array(isViewerGrant),
  exports: array(isGovernanceExportReceipt),
  reviewPolicy: isReviewApprovalPolicy,
})

export function validateGovernanceSnapshot(
  value: unknown,
  source?: GovernanceDataSource,
): value is GovernanceSnapshot {
  if (!governanceSnapshotShape(value)) return false
  if (source !== undefined && value.source !== source) return false
  // Ensure monotonic unique sequences per timeline snapshot.
  let lastSeq = 0
  for (const entry of value.timeline) {
    if (entry.event.sequence <= lastSeq) return false
    lastSeq = entry.event.sequence
  }
  return true
}

// Evaluations & Rubrics validators ------------------------------------------

export const isRubricDimension = obj<EvaluationRubricDimension>({
  key: choice(...EVALUATION_DIMENSION_KEYS),
  label: text,
  weight: finiteNonNeg,
  criteria: text,
  requiredEvidenceKinds: array(text),
  allowNotApplicable: bool,
})

const rubricShape = obj<EvaluationRubric>({
  id,
  projectId: id,
  role: choice(...ALL_REGISTRY_ROLES),
  version: posInt,
  status: choice(...EVALUATION_RUBRIC_STATUSES),
  dimensions: array(isRubricDimension),
  minEvidenceWeightPercent: percent,
  requireVerifiedOutcome: bool,
  createdBy: text,
  createdAt: utc,
  updatedAt: utc,
  approvedBy: nullable(text),
  publishedAt: nullable(utc),
  ledgerEventId: nullable(text),
})

export function isEvaluationRubric(value: unknown): value is EvaluationRubric {
  if (!rubricShape(value)) return false
  if (value.dimensions.length !== EVALUATION_DIMENSION_KEYS.length) return false
  const keys = new Set<string>()
  let sum = 0
  for (const dim of value.dimensions) {
    if (keys.has(dim.key)) return false
    keys.add(dim.key)
    sum += dim.weight
  }
  if (Math.round(sum * 100) / 100 !== 100) return false
  return true
}

export const isDimensionScore = obj<EvaluationDimensionScore>({
  key: choice(...EVALUATION_DIMENSION_KEYS),
  label: text,
  baseWeight: finiteNonNeg,
  normalizedWeight: nullable(finiteNonNeg),
  status: choice(...EVALUATION_DIMENSION_STATUSES),
  rawScore: nullable(percent),
  weightedScore: nullable(finiteNonNeg),
  exclusionReason: nullable(anyText),
  evidenceRefs: array(isLedgerEvidenceRef),
  notes: nullable(anyText),
})

export const isExcludedDimension = obj<EvaluationExcludedDimension>({
  key: choice(...EVALUATION_DIMENSION_KEYS),
  baseWeight: finiteNonNeg,
  reason: text,
})

export const isCriticalIncident = obj<CriticalGovernanceIncident>({
  incidentId: text,
  ledgerEventId: text,
  severity: choice('critical', 'high'),
  title: text,
  summary: text,
  occurredAt: utc,
  resolved: bool,
})

export const isEvaluationDispute = obj<EvaluationDispute>({
  id,
  evaluationId: id,
  projectId: id,
  raisedBy: isLedgerActor,
  reason: text,
  contestedDimensions: array(choice(...EVALUATION_DIMENSION_KEYS)),
  evidenceRefs: array(isLedgerEvidenceRef),
  status: choice(...EVALUATION_DISPUTE_STATUSES),
  createdAt: utc,
  resolvedAt: nullable(utc),
  resolvedBy: nullable(text),
  resolutionNote: nullable(anyText),
})

export const isEvaluationDimensionDelta = obj<EvaluationDimensionDelta>({
  key: choice(...EVALUATION_DIMENSION_KEYS),
  previousRawScore: nullable(percent),
  correctedRawScore: nullable(percent),
  previousStatus: choice(...EVALUATION_DIMENSION_STATUSES),
  correctedStatus: choice(...EVALUATION_DIMENSION_STATUSES),
})

export const isEvaluationCorrection = obj<EvaluationCorrection>({
  id,
  evaluationId: id,
  projectId: id,
  idempotencyKey: text,
  previousTotalScore: nullable(percent),
  correctedTotalScore: nullable(percent),
  previousStatus: choice(...EVALUATION_STATUSES),
  correctedStatus: choice(...EVALUATION_STATUSES),
  changedDimensions: array(isEvaluationDimensionDelta),
  reason: text,
  actor: isLedgerActor,
  evidenceRefs: array(isLedgerEvidenceRef),
  ledgerEventId: nullable(text),
  createdAt: utc,
})

const evaluationRecordShape = obj<EvaluationRecord>({
  id,
  projectId: id,
  agentProfileId: text,
  agentDisplayName: text,
  bindingId: nullable(text),
  role: choice(...ALL_REGISTRY_ROLES),
  rubricId: id,
  rubricVersion: posInt,
  periodStart: utc,
  periodEnd: utc,
  status: choice(...EVALUATION_STATUSES),
  outcomeVerification: choice(...EVALUATION_OUTCOME_VERIFICATIONS),
  evidenceCoveragePercent: percent,
  minRequiredCoveragePercent: percent,
  excludedDimensions: array(isExcludedDimension),
  rawWeightedTotal: nullable(percent),
  normalizedTotalScore: nullable(percent),
  scoreWithheldReason: nullable(anyText),
  dimensions: array(isDimensionScore),
  criticalIncidents: array(isCriticalIncident),
  scoringMode: choice('deterministic', 'human_calibrated'),
  calibrationNote: nullable(anyText),
  disputes: array(isEvaluationDispute),
  corrections: array(isEvaluationCorrection),
  pinnedVersions: isLedgerPinnedVersions,
  autoPermissionGrant: choice(false),
  autoReviewerPromotion: choice(false),
  autoPersonalityRewrite: choice(false),
  visibility: choice('owner_only'),
  evaluatedAt: utc,
  ledgerEventId: nullable(text),
})

export function isEvaluationRecord(value: unknown): value is EvaluationRecord {
  if (!evaluationRecordShape(value)) return false
  // Wave A locked invariant: withheld evaluations MUST have null total scores.
  if (
    value.status === 'insufficient_evidence' &&
    value.normalizedTotalScore !== null
  ) {
    return false
  }
  return true
}

const evaluationSnapshotShape = obj<EvaluationSnapshot>({
  schemaVersion: choice(GOVERNANCE_SCHEMA_VERSION),
  source: choice('fixture', 'live'),
  snapshotAt: utc,
  projectId: id,
  rubrics: array(isEvaluationRubric),
  evaluations: array(isEvaluationRecord),
  disputes: array(isEvaluationDispute),
  corrections: array(isEvaluationCorrection),
})

export function validateEvaluationSnapshot(
  value: unknown,
  source?: GovernanceDataSource,
): value is EvaluationSnapshot {
  return (
    evaluationSnapshotShape(value) &&
    (source === undefined || value.source === source)
  )
}

// ---------------------------------------------------------------------------
// Flexible REST envelope parsers (strict inner item validation)
// ---------------------------------------------------------------------------

function unwrapArray(value: unknown, key: string): unknown[] | null {
  if (Array.isArray(value)) return value
  if (isRecord(value) && Array.isArray(value[key])) return value[key] as unknown[]
  return null
}

function unwrapObject(value: unknown, key: string): unknown {
  if (isRecord(value) && key in value && isRecord(value[key])) {
    return value[key]
  }
  return value
}

export function parseTimelineResponse(
  value: unknown,
): GovernanceTimelineEntry[] | null {
  const arr = unwrapArray(value, 'timeline') ?? unwrapArray(value, 'entries')
  if (!arr || !arr.every(isGovernanceTimelineEntry)) return null
  return arr
}

export function parseEventsResponse(value: unknown): LedgerEvent[] | null {
  const arr = unwrapArray(value, 'events')
  if (!arr || !arr.every(isLedgerEvent)) return null
  return arr
}

export function parseVerificationResponse(
  value: unknown,
): LedgerChainVerification | null {
  const candidate = unwrapObject(value, 'verification')
  return isLedgerChainVerification(candidate) ? candidate : null
}

export function parseControlsResponse(
  value: unknown,
): GovernanceControlRecord[] | null {
  const arr = unwrapArray(value, 'controls')
  if (!arr || !arr.every(isGovernanceControlRecord)) return null
  return arr
}

export function parseRetentionResponse(
  value: unknown,
): LedgerRetentionPolicy | null {
  if (isRecord(value)) {
    if (isRecord(value.retention) && isLedgerRetentionPolicy(value.retention)) {
      return value.retention
    }
    if (isRecord(value.policy) && isLedgerRetentionPolicy(value.policy)) {
      return value.policy
    }
  }
  return isLedgerRetentionPolicy(value) ? value : null
}

export function parseGrantsResponse(value: unknown): ViewerGrant[] | null {
  const arr = unwrapArray(value, 'grants')
  if (!arr || !arr.every(isViewerGrant)) return null
  return arr
}

export function parseRubricsResponse(
  value: unknown,
): EvaluationRubric[] | null {
  const arr = unwrapArray(value, 'rubrics')
  if (!arr || !arr.every(isEvaluationRubric)) return null
  return arr
}

export function parseEvaluationsResponse(
  value: unknown,
): EvaluationRecord[] | null {
  const arr = unwrapArray(value, 'evaluations')
  if (!arr || !arr.every(isEvaluationRecord)) return null
  return arr
}

// ---------------------------------------------------------------------------
// Filtering & summary helpers
// ---------------------------------------------------------------------------

export type TimelineFilters = {
  search: string
  eventType: '' | LedgerEventType
  source: '' | LedgerSource
  actorKind: '' | LedgerActorKind
  result: '' | LedgerResult
  correlationId: string
  highRiskOnly: boolean
  includeTombstoned: boolean
}

export const EMPTY_TIMELINE_FILTERS: TimelineFilters = {
  search: '',
  eventType: '',
  source: '',
  actorKind: '',
  result: '',
  correlationId: '',
  highRiskOnly: false,
  includeTombstoned: true,
}

export function filterTimelineEntries(
  entries: readonly GovernanceTimelineEntry[],
  filters: TimelineFilters,
): GovernanceTimelineEntry[] {
  const needle = filters.search.trim().toLowerCase()
  const corr = filters.correlationId.trim().toLowerCase()

  return entries.filter((entry) => {
    const ev = entry.event
    if (!filters.includeTombstoned && ev.isTombstoned) return false
    if (filters.highRiskOnly && !ev.highRisk) return false
    if (filters.eventType && ev.eventType !== filters.eventType) return false
    if (filters.source && ev.source !== filters.source) return false
    if (filters.actorKind && ev.actor.actorKind !== filters.actorKind) {
      return false
    }
    if (filters.result && ev.result !== filters.result) return false
    if (corr && !(ev.correlationId ?? '').toLowerCase().includes(corr)) {
      return false
    }
    if (needle) {
      const hay = [
        ev.id,
        ev.action,
        ev.summary,
        ev.statedRationale ?? '',
        ev.actor.actorId,
        ev.actor.displayName ?? '',
        ev.correlationId ?? '',
        ev.source,
        ev.eventType,
        ev.result,
        ...ev.evidenceRefs.map((r) => `${r.kind} ${r.id} ${r.label ?? ''}`),
      ]
        .join(' ')
        .toLowerCase()
      if (!hay.includes(needle)) return false
    }
    return true
  })
}

export function hasCriticalIncident(ev: EvaluationRecord): boolean {
  return ev.criticalIncidents.length > 0
}

export function summarizeGovernanceMetrics(
  timeline: readonly GovernanceTimelineEntry[],
  grants: readonly ViewerGrant[],
  evaluations: readonly EvaluationRecord[],
  rubrics: readonly EvaluationRubric[],
) {
  let highRiskCount = 0
  let tombstonedCount = 0
  let blindCount = 0
  let unknownOrGapCount = 0
  for (const entry of timeline) {
    if (entry.event.highRisk) highRiskCount += 1
    if (entry.event.isTombstoned) tombstonedCount += 1
    if (entry.blindMasked) blindCount += 1
    if (entry.event.gap !== null || entry.event.result === 'unknown') {
      unknownOrGapCount += 1
    }
  }
  const activeGrants = grants.filter((g) => g.status === 'active').length
  const revokedGrants = grants.filter((g) => g.status === 'revoked').length
  const publishedRubrics = rubrics.filter((r) => r.status === 'published').length
  const draftRubrics = rubrics.filter((r) => r.status === 'draft').length
  const insufficientEvalCount = evaluations.filter(
    (e) => e.status === 'insufficient_evidence',
  ).length
  const incidentEvalCount = evaluations.filter(
    (e) => e.criticalIncidents.length > 0,
  ).length
  const correctedEvalCount = evaluations.filter(
    (e) => e.corrections.length > 0 || e.status === 'corrected',
  ).length

  return {
    totalEvents: timeline.length,
    highRiskCount,
    tombstonedCount,
    blindCount,
    unknownOrGapCount,
    activeGrants,
    revokedGrants,
    publishedRubrics,
    draftRubrics,
    totalEvaluations: evaluations.length,
    insufficientEvalCount,
    incidentEvalCount,
    correctedEvalCount,
  }
}

export function computeApplicableWeightSummary(dimensions: readonly EvaluationDimensionScore[]) {
  let baseTotal = 0
  let applicableTotal = 0
  let excludedTotal = 0
  let scoredWeight = 0

  for (const d of dimensions) {
    baseTotal += d.baseWeight
    if (d.status === 'not_applicable') {
      excludedTotal += d.baseWeight
    } else {
      applicableTotal += d.baseWeight
      if (d.status === 'scored' && d.rawScore !== null) {
        scoredWeight += d.baseWeight
      }
    }
  }

  return {
    baseTotal: Math.round(baseTotal * 10) / 10,
    applicableTotal: Math.round(applicableTotal * 10) / 10,
    excludedTotal: Math.round(excludedTotal * 10) / 10,
    scoredWeight: Math.round(scoredWeight * 10) / 10,
  }
}

export function defaultWeightSum(): number {
  return Object.values(DEFAULT_EVALUATION_WEIGHTS).reduce((a, b) => a + b, 0)
}

export function formatActorLabel(actor: LedgerActor): string {
  const name = actor.displayName?.trim() || actor.actorId
  return `${name} (${actor.actorKind})`
}

export function truncateDigest(value: string | null | undefined, keep = 10): string {
  if (!value) return '—'
  if (value.length <= keep * 2 + 1) return value
  return `${value.slice(0, keep)}…${value.slice(-6)}`
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function makeIdempotencyKey(prefix: string): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export { DEFAULT_RETENTION_DAYS, MIN_EVIDENCE_WEIGHT_PERCENT }
