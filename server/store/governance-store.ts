import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_RETENTION_DAYS,
  GENESIS_PREV_HASH,
  type CriticalGovernanceIncident,
  type EvaluationCorrection,
  type EvaluationDimensionDelta,
  type EvaluationDimensionScore,
  type EvaluationDispute,
  type EvaluationExcludedDimension,
  type EvaluationOutcomeVerification,
  type EvaluationRecord,
  type EvaluationRubric,
  type EvaluationRubricDimension,
  type EvaluationRubricStatus,
  type EvaluationStatus,
  type GovernanceLedgerStore,
  type LedgerActor,
  type LedgerActorKind,
  type LedgerChainVerification,
  type LedgerCorrection,
  type LedgerCorrectionInput,
  type LedgerEvent,
  type LedgerEventAppendInput,
  type LedgerEventType,
  type LedgerEvidenceRef,
  type LedgerGapMarker,
  type LedgerPinnedVersions,
  type LedgerResult,
  type LedgerRetentionPolicy,
  type LedgerRetentionSweepResult,
  type LedgerSource,
  type LedgerTimelineQuery,
  type ViewerGrant,
  type ViewerGrantScope,
  type ViewerGrantStatus,
} from '../../contracts/governance-v1.ts'
import type { RegistryRole } from '../../contracts/registry-v1.ts'

// ---------------------------------------------------------------------------
// Public input / option types
// ---------------------------------------------------------------------------

export type GovernanceStoreOptions = {
  db: DatabaseSync
  transaction?: <T>(fn: () => T) => T
  clock?: () => number
}

export type ViewerGrantInsertInput = {
  id?: string
  projectId: string
  label: string
  tokenHash: string
  tokenPrefix: string
  scopes: ViewerGrantScope[]
  issuedBy: string
  issuedAt?: string
  expiresAt?: string | null
  idempotencyKey?: string | null
}

export type ViewerGrantRevokeInput = {
  projectId: string
  grantId: string
  revokedBy: string
  reason: string
  revokedAt?: string
}

export type EvaluationRubricInsertInput = {
  id?: string
  projectId: string
  role: RegistryRole
  version: number
  status?: 'draft'
  dimensions: EvaluationRubricDimension[]
  minEvidenceWeightPercent: number
  requireVerifiedOutcome: boolean
  createdBy: string
  createdAt?: string
}

export type EvaluationRubricUpdateDraftInput = {
  projectId: string
  rubricId: string
  dimensions?: EvaluationRubricDimension[]
  minEvidenceWeightPercent?: number
  requireVerifiedOutcome?: boolean
  updatedAt?: string
}

export type EvaluationRubricPublishInput = {
  projectId: string
  rubricId: string
  approvedBy: string
  publishedAt?: string
  ledgerEventId?: string | null
}

export type EvaluationInsertInput = {
  id?: string
  projectId: string
  agentProfileId: string
  agentDisplayName: string
  bindingId?: string | null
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
  calibrationNote?: string | null
  disputes?: EvaluationDispute[]
  pinnedVersions?: LedgerPinnedVersions
  autoPermissionGrant?: false
  autoReviewerPromotion?: false
  autoPersonalityRewrite?: false
  visibility?: 'owner_only'
  evaluatedAt?: string
  ledgerEventId?: string | null
  idempotencyKey?: string | null
}

export type EvaluationCorrectionInsertInput = {
  id?: string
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
  evidenceRefs?: LedgerEvidenceRef[]
  ledgerEventId?: string | null
  createdAt?: string
}

export type GovernanceStore = GovernanceLedgerStore & {
  transaction<T>(fn: () => T): T

  // Viewer grants (hashed token storage only)
  insertViewerGrant(input: ViewerGrantInsertInput): ViewerGrant
  getViewerGrant(projectId: string, grantId: string): ViewerGrant | null
  listViewerGrants(projectId: string): ViewerGrant[]
  findViewerGrantByTokenHash(tokenHash: string, projectId?: string): ViewerGrant | null
  findViewerGrantByToken(
    token: string,
    projectId?: string,
    nowIso?: string,
  ): ViewerGrant | null
  touchViewerGrantLastUsed(grantId: string, nowIso?: string): void
  revokeViewerGrant(input: ViewerGrantRevokeInput): ViewerGrant | null

  // Evaluation rubrics
  createRubric(input: EvaluationRubricInsertInput): EvaluationRubric
  getRubric(projectId: string, rubricId: string): EvaluationRubric | null
  listRubrics(
    projectId: string,
    filter?: { role?: RegistryRole; status?: EvaluationRubricStatus },
  ): EvaluationRubric[]
  updateDraftRubric(input: EvaluationRubricUpdateDraftInput): EvaluationRubric
  publishRubric(input: EvaluationRubricPublishInput): EvaluationRubric

  // Agent evaluations & append-only corrections
  insertEvaluation(input: EvaluationInsertInput): EvaluationRecord
  getEvaluation(projectId: string, evaluationId: string): EvaluationRecord | null
  listEvaluations(
    projectId: string,
    filter?: {
      agentProfileId?: string
      role?: RegistryRole
      status?: EvaluationStatus
    },
  ): EvaluationRecord[]
  appendEvaluationDispute(
    projectId: string,
    evaluationId: string,
    dispute: EvaluationDispute,
  ): EvaluationRecord
  appendEvaluationCorrection(input: EvaluationCorrectionInsertInput): EvaluationCorrection
  listEvaluationCorrections(projectId: string, evaluationId?: string): EvaluationCorrection[]
}

// ---------------------------------------------------------------------------
// Canonical JSON & SHA-256 helpers
// ---------------------------------------------------------------------------

function normalizeForCanonicalJson(value: unknown): unknown {
  if (value === undefined) return undefined
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return null
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => {
      const normalized = normalizeForCanonicalJson(item)
      return normalized === undefined ? null : normalized
    })
  }
  const obj = value as Record<string, unknown>
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(obj).sort()) {
    const normalized = normalizeForCanonicalJson(obj[key])
    if (normalized !== undefined) {
      sorted[key] = normalized
    }
  }
  return sorted
}

export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(normalizeForCanonicalJson(value))
}

export function computeSha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function hashViewerToken(token: string): string {
  if (!token || typeof token !== 'string') {
    throw new Error('Viewer token must be a non-empty string')
  }
  return computeSha256(token)
}

function toUtcIso(value: string | undefined, clock: () => number): string {
  if (!value) return new Date(clock()).toISOString()
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid ISO timestamp: ${value}`)
  }
  return new Date(ms).toISOString()
}

// ---------------------------------------------------------------------------
// Strict redaction guard (secrets, raw prompts, private reasoning, private notes)
// ---------------------------------------------------------------------------

const REDACTED_MARKER = '[REDACTED]'

const FORBIDDEN_KEY_NAMES = new Set([
  'secret',
  'secrets',
  'token',
  'accesstoken',
  'refreshtoken',
  'authtoken',
  'bearertoken',
  'apitoken',
  'viewertoken',
  'sessiontoken',
  'password',
  'passwd',
  'pwd',
  'apikey',
  'clientsecret',
  'privatekey',
  'signingkey',
  'sessionkey',
  'authorization',
  'authheader',
  'cookie',
  'setcookie',
  'credential',
  'credentials',
  'prompt',
  'rawprompt',
  'systemprompt',
  'userprompt',
  'fullprompt',
  'prompttext',
  'promptbody',
  'reasoning',
  'privatereasoning',
  'internalreasoning',
  'chainofthought',
  'thoughtprocess',
  'thinking',
  'scratchpad',
  'privatenote',
  'privatenotes',
  'internalnote',
  'internalnotes',
  'hiddennote',
  'hiddennotes',
  'privatebody',
  'notebody',
  'notecontent',
  'rawbody',
  'rawcontent',
  'rawtext',
  'finaltext',
  'rawoutput',
  'rawinput',
  'submissioncontent',
  'thought',
  'thoughts',
  'rawreasoning',
])

const FORBIDDEN_KEY_SUFFIXES = [
  'secret',
  'password',
  'passwd',
  'apikey',
  'privatekey',
  'accesstoken',
  'refreshtoken',
  'authtoken',
  'bearertoken',
  'viewertoken',
  'sessiontoken',
  'clientsecret',
  'signingkey',
  'authheader',
  'rawprompt',
  'systemprompt',
  'userprompt',
  'privatereasoning',
  'chainofthought',
  'privatenote',
  'privatenotes',
  'internalnote',
  'internalnotes',
  'hiddennote',
  'hiddennotes',
  'notebody',
  'notecontent',
  'rawbody',
  'rawcontent',
  'rawtext',
  'finaltext',
  'rawoutput',
  'rawinput',
  'submissioncontent',
]

const SECRET_VALUE_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bwhv_[A-Za-z0-9_-]{16,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
]

const INLINE_SECRET_ASSIGNMENT_PATTERN =
  /\b(api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token|client[_-]?secret|viewer[_-]?token)(\s*[:=]\s*['"]?)([^\s'",;}{]{8,})/gi

function normalizeKeyName(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function isForbiddenKey(key: string): boolean {
  const normalized = normalizeKeyName(key)
  if (FORBIDDEN_KEY_NAMES.has(normalized)) return true
  if (FORBIDDEN_KEY_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) return true
  return false
}

function scrubString(input: string): { text: string; redacted: boolean } {
  let text = input
  let redacted = false
  for (const pattern of SECRET_VALUE_PATTERNS) {
    pattern.lastIndex = 0
    const next = text.replace(pattern, () => {
      redacted = true
      return REDACTED_MARKER
    })
    text = next
  }
  INLINE_SECRET_ASSIGNMENT_PATTERN.lastIndex = 0
  text = text.replace(INLINE_SECRET_ASSIGNMENT_PATTERN, (_match, key: string, sep: string) => {
    redacted = true
    return `${key}${sep}${REDACTED_MARKER}`
  })
  return { text, redacted }
}

export type RedactionResult<T> = {
  value: T
  redactedFields: string[]
  hadSecret: boolean
}

export function redactSensitiveValue<T>(value: T, fieldPath = ''): RedactionResult<T> {
  const redactedFields = new Set<string>()
  let hadSecret = false

  function walk(node: unknown, path: string): unknown {
    if (node === null || node === undefined) return node
    if (typeof node === 'string') {
      const scrubbed = scrubString(node)
      if (scrubbed.redacted) {
        hadSecret = true
        if (path) redactedFields.add(path)
      }
      return scrubbed.text
    }
    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, `${path}[${idx}]`))
    }
    if (typeof node === 'object') {
      const input = node as Record<string, unknown>
      const out: Record<string, unknown> = {}
      for (const [key, val] of Object.entries(input)) {
        const childPath = path ? `${path}.${key}` : key
        if (isForbiddenKey(key)) {
          // Strip forbidden sensitive fields completely and record the path.
          redactedFields.add(childPath)
          hadSecret = true
          continue
        }
        out[key] = walk(val, childPath)
      }
      return out
    }
    return node
  }

  return {
    value: walk(value, fieldPath) as T,
    redactedFields: Array.from(redactedFields).sort(),
    hadSecret,
  }
}

function redactEvidenceRefs(refs: LedgerEvidenceRef[]): RedactionResult<LedgerEvidenceRef[]> {
  return redactSensitiveValue(refs, 'evidenceRefs')
}

function redactPinnedVersions(pinned: LedgerPinnedVersions): RedactionResult<LedgerPinnedVersions> {
  return redactSensitiveValue(pinned, 'pinnedVersions')
}

function computePayloadHash(fields: {
  summary: string
  statedRationale: string | null
  evidenceRefs: LedgerEvidenceRef[]
  payload: Record<string, unknown> | null
}): string {
  return computeSha256(
    canonicalizeJson({
      summary: fields.summary,
      statedRationale: fields.statedRationale,
      evidenceRefs: fields.evidenceRefs,
      payload: fields.payload,
    }),
  )
}

function computeEventHash(fields: {
  id: string
  projectId: string
  sequence: number
  prevHash: string
  idempotencyKey: string
  timestamp: string
  actor: LedgerActor
  correlationId: string | null
  source: LedgerSource
  action: string
  eventType: LedgerEventType
  result: LedgerResult
  highRisk: boolean
  pinnedVersions: LedgerPinnedVersions
  payloadHash: string
}): string {
  return computeSha256(
    canonicalizeJson({
      id: fields.id,
      projectId: fields.projectId,
      sequence: fields.sequence,
      prevHash: fields.prevHash,
      idempotencyKey: fields.idempotencyKey,
      timestamp: fields.timestamp,
      actor: {
        actorId: fields.actor.actorId,
        actorKind: fields.actor.actorKind,
        ...(fields.actor.displayName !== undefined && fields.actor.displayName !== null
          ? { displayName: fields.actor.displayName }
          : {}),
      },
      correlationId: fields.correlationId,
      source: fields.source,
      action: fields.action,
      eventType: fields.eventType,
      result: fields.result,
      highRisk: fields.highRisk,
      pinnedVersions: fields.pinnedVersions,
      payloadHash: fields.payloadHash,
    }),
  )
}

// ---------------------------------------------------------------------------
// Internal SQLite row types & mappers
// ---------------------------------------------------------------------------

type LedgerEventRow = {
  id: string
  project_id: string
  sequence: number
  prev_hash: string
  event_hash: string
  payload_hash: string
  idempotency_key: string
  timestamp: string
  actor_id: string
  actor_kind: LedgerActorKind
  actor_display_name: string | null
  correlation_id: string | null
  source: LedgerSource
  action: string
  event_type: LedgerEventType
  summary: string
  stated_rationale: string | null
  result: LedgerResult
  evidence_refs_json: string
  high_risk: number
  gap_json: string | null
  is_tombstoned: number
  tombstoned_at: string | null
  pinned_versions_json: string
  payload_json: string | null
  redacted_fields_json: string
}

type LedgerCorrectionRow = {
  id: string
  project_id: string
  event_id: string
  idempotency_key: string
  timestamp: string
  actor_id: string
  actor_kind: LedgerActorKind
  actor_display_name: string | null
  reason: string
  corrected_fields_json: string
  evidence_refs_json: string
}

type LedgerRetentionPolicyRow = {
  project_id: string
  retention_days: number
  updated_by: string
  updated_at: string
  last_pruned_at: string | null
  tombstoned_event_count: number
}

type ViewerGrantRow = {
  id: string
  project_id: string
  label: string
  token_hash: string
  token_prefix: string
  scopes_json: string
  status: ViewerGrantStatus
  issued_by: string
  issued_at: string
  expires_at: string | null
  revoked_at: string | null
  revoked_by: string | null
  revoke_reason: string | null
  last_used_at: string | null
  idempotency_key: string | null
}

type EvaluationRubricRow = {
  id: string
  project_id: string
  role: RegistryRole
  version: number
  status: EvaluationRubricStatus
  dimensions_json: string
  min_evidence_weight_percent: number
  require_verified_outcome: number
  created_by: string
  created_at: string
  updated_at: string
  approved_by: string | null
  published_at: string | null
  ledger_event_id: string | null
}

type AgentEvaluationRow = {
  id: string
  project_id: string
  agent_profile_id: string
  agent_display_name: string
  binding_id: string | null
  role: RegistryRole
  rubric_id: string
  rubric_version: number
  period_start: string
  period_end: string
  status: EvaluationStatus
  outcome_verification: EvaluationOutcomeVerification
  evidence_coverage_percent: number
  min_required_coverage_percent: number
  excluded_dimensions_json: string
  raw_weighted_total: number | null
  normalized_total_score: number | null
  score_withheld_reason: string | null
  dimensions_json: string
  critical_incidents_json: string
  scoring_mode: 'deterministic' | 'human_calibrated'
  calibration_note: string | null
  disputes_json: string
  pinned_versions_json: string
  auto_permission_grant: number
  auto_reviewer_promotion: number
  auto_personality_rewrite: number
  visibility: 'owner_only'
  evaluated_at: string
  ledger_event_id: string | null
  idempotency_key: string | null
}

type EvaluationCorrectionRow = {
  id: string
  evaluation_id: string
  project_id: string
  idempotency_key: string
  previous_total_score: number | null
  corrected_total_score: number | null
  previous_status: EvaluationStatus
  corrected_status: EvaluationStatus
  changed_dimensions_json: string
  reason: string
  actor_id: string
  actor_kind: LedgerActorKind
  actor_display_name: string | null
  evidence_refs_json: string
  ledger_event_id: string | null
  created_at: string
}

function rowToActor(
  actorId: string,
  actorKind: LedgerActorKind,
  displayName: string | null,
): LedgerActor {
  return displayName !== null
    ? { actorId, actorKind, displayName }
    : { actorId, actorKind }
}

function rowToLedgerEvent(row: LedgerEventRow): LedgerEvent {
  return {
    id: row.id,
    projectId: row.project_id,
    sequence: row.sequence,
    prevHash: row.prev_hash,
    eventHash: row.event_hash,
    idempotencyKey: row.idempotency_key,
    timestamp: row.timestamp,
    actor: rowToActor(row.actor_id, row.actor_kind, row.actor_display_name),
    correlationId: row.correlation_id,
    source: row.source,
    action: row.action,
    eventType: row.event_type,
    summary: row.summary,
    statedRationale: row.stated_rationale,
    result: row.result,
    evidenceRefs: JSON.parse(row.evidence_refs_json) as LedgerEvidenceRef[],
    highRisk: row.high_risk === 1,
    gap: row.gap_json ? (JSON.parse(row.gap_json) as LedgerGapMarker) : null,
    isTombstoned: row.is_tombstoned === 1,
    tombstonedAt: row.tombstoned_at,
    pinnedVersions: JSON.parse(row.pinned_versions_json) as LedgerPinnedVersions,
    payload: row.payload_json
      ? (JSON.parse(row.payload_json) as Record<string, unknown>)
      : null,
    redactedFields: JSON.parse(row.redacted_fields_json) as string[],
  }
}

function rowToLedgerCorrection(row: LedgerCorrectionRow): LedgerCorrection {
  return {
    id: row.id,
    projectId: row.project_id,
    eventId: row.event_id,
    idempotencyKey: row.idempotency_key,
    timestamp: row.timestamp,
    actor: rowToActor(row.actor_id, row.actor_kind, row.actor_display_name),
    reason: row.reason,
    correctedFields: JSON.parse(row.corrected_fields_json) as Record<string, unknown>,
    evidenceRefs: JSON.parse(row.evidence_refs_json) as LedgerEvidenceRef[],
  }
}

function rowToRetentionPolicy(row: LedgerRetentionPolicyRow): LedgerRetentionPolicy {
  return {
    projectId: row.project_id,
    retentionDays: row.retention_days,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
    lastPrunedAt: row.last_pruned_at,
    tombstonedEventCount: row.tombstoned_event_count,
  }
}

function rowToViewerGrant(row: ViewerGrantRow, nowIso?: string): ViewerGrant {
  let status: ViewerGrantStatus = row.status
  if (status === 'active' && row.expires_at && nowIso) {
    if (Date.parse(row.expires_at) <= Date.parse(nowIso)) {
      status = 'expired'
    }
  }
  return {
    id: row.id,
    projectId: row.project_id,
    label: row.label,
    tokenPrefix: row.token_prefix,
    scopes: JSON.parse(row.scopes_json) as ViewerGrantScope[],
    status,
    issuedBy: row.issued_by,
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    revokedBy: row.revoked_by,
    revokeReason: row.revoke_reason,
    lastUsedAt: row.last_used_at,
  }
}

function rowToRubric(row: EvaluationRubricRow): EvaluationRubric {
  return {
    id: row.id,
    projectId: row.project_id,
    role: row.role,
    version: row.version,
    status: row.status,
    dimensions: JSON.parse(row.dimensions_json) as EvaluationRubricDimension[],
    minEvidenceWeightPercent: row.min_evidence_weight_percent,
    requireVerifiedOutcome: row.require_verified_outcome === 1,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    approvedBy: row.approved_by,
    publishedAt: row.published_at,
    ledgerEventId: row.ledger_event_id,
  }
}

function rowToEvaluationCorrection(row: EvaluationCorrectionRow): EvaluationCorrection {
  return {
    id: row.id,
    evaluationId: row.evaluation_id,
    projectId: row.project_id,
    idempotencyKey: row.idempotency_key,
    previousTotalScore: row.previous_total_score,
    correctedTotalScore: row.corrected_total_score,
    previousStatus: row.previous_status,
    correctedStatus: row.corrected_status,
    changedDimensions: JSON.parse(row.changed_dimensions_json) as EvaluationDimensionDelta[],
    reason: row.reason,
    actor: rowToActor(row.actor_id, row.actor_kind, row.actor_display_name),
    evidenceRefs: JSON.parse(row.evidence_refs_json) as LedgerEvidenceRef[],
    ledgerEventId: row.ledger_event_id,
    createdAt: row.created_at,
  }
}

function rowToEvaluation(
  row: AgentEvaluationRow,
  corrections: EvaluationCorrection[],
): EvaluationRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    agentProfileId: row.agent_profile_id,
    agentDisplayName: row.agent_display_name,
    bindingId: row.binding_id,
    role: row.role,
    rubricId: row.rubric_id,
    rubricVersion: row.rubric_version,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    status: row.status,
    outcomeVerification: row.outcome_verification,
    evidenceCoveragePercent: row.evidence_coverage_percent,
    minRequiredCoveragePercent: row.min_required_coverage_percent,
    excludedDimensions: JSON.parse(
      row.excluded_dimensions_json,
    ) as EvaluationExcludedDimension[],
    rawWeightedTotal: row.raw_weighted_total,
    normalizedTotalScore: row.normalized_total_score,
    scoreWithheldReason: row.score_withheld_reason,
    dimensions: JSON.parse(row.dimensions_json) as EvaluationDimensionScore[],
    criticalIncidents: JSON.parse(
      row.critical_incidents_json,
    ) as CriticalGovernanceIncident[],
    scoringMode: row.scoring_mode,
    calibrationNote: row.calibration_note,
    disputes: JSON.parse(row.disputes_json) as EvaluationDispute[],
    corrections,
    pinnedVersions: JSON.parse(row.pinned_versions_json) as LedgerPinnedVersions,
    autoPermissionGrant: false,
    autoReviewerPromotion: false,
    autoPersonalityRewrite: false,
    visibility: 'owner_only',
    evaluatedAt: row.evaluated_at,
    ledgerEventId: row.ledger_event_id,
  }
}

function validateRubricDimensions(dimensions: EvaluationRubricDimension[]): void {
  if (!Array.isArray(dimensions) || dimensions.length === 0) {
    throw new Error('Rubric dimensions must be a non-empty array')
  }
  const seenKeys = new Set<string>()
  let weightSum = 0
  for (const dim of dimensions) {
    if (seenKeys.has(dim.key)) {
      throw new Error(`Duplicate rubric dimension key: ${dim.key}`)
    }
    seenKeys.add(dim.key)
    if (!Number.isFinite(dim.weight) || dim.weight <= 0) {
      throw new Error(`Rubric dimension ${dim.key} must have a positive finite weight`)
    }
    weightSum += dim.weight
  }
  if (Math.abs(weightSum - 100) > 1e-6) {
    throw new Error(`Rubric dimension weights must sum to 100 (got ${weightSum})`)
  }
}

function assertNonEmptyString(value: string, fieldName: string): void {
  if (!value || typeof value !== 'string' || !value.trim()) {
    throw new Error(`${fieldName} must be a non-empty string`)
  }
}

function createDefaultTransaction(db: DatabaseSync): <T>(fn: () => T) => T {
  let depth = 0
  return <T>(fn: () => T): T => {
    const isOuter = depth === 0
    const savepoint = `gov_sp_${depth}`
    db.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`)
    depth += 1
    try {
      const result = fn()
      db.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`)
      return result
    } catch (err) {
      db.exec(
        isOuter
          ? 'ROLLBACK'
          : `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`,
      )
      throw err
    } finally {
      depth -= 1
    }
  }
}

// ---------------------------------------------------------------------------
// Store factory
// ---------------------------------------------------------------------------

export function createGovernanceStore(options: GovernanceStoreOptions): GovernanceStore {
  const { db } = options
  const clock = options.clock ?? Date.now
  const transaction = options.transaction ?? createDefaultTransaction(db)

  function countTombstonedEvents(projectId: string): number {
    const row = db
      .prepare(
        'SELECT COUNT(*) AS count FROM ledger_events WHERE project_id = ? AND is_tombstoned = 1',
      )
      .get(projectId) as { count: number }
    return row.count
  }

  function appendEvent(input: LedgerEventAppendInput): LedgerEvent {
    assertNonEmptyString(input.projectId, 'projectId')
    assertNonEmptyString(input.idempotencyKey, 'idempotencyKey')
    assertNonEmptyString(input.action, 'action')
    assertNonEmptyString(input.actor?.actorId, 'actor.actorId')

    return transaction(() => {
      const existing = db
        .prepare(
          'SELECT * FROM ledger_events WHERE project_id = ? AND idempotency_key = ?',
        )
        .get(input.projectId, input.idempotencyKey) as LedgerEventRow | undefined
      if (existing) {
        return rowToLedgerEvent(existing)
      }

      const prevRow = db
        .prepare(
          'SELECT sequence, event_hash FROM ledger_events WHERE project_id = ? ORDER BY sequence DESC LIMIT 1',
        )
        .get(input.projectId) as { sequence: number; event_hash: string } | undefined

      const sequence = prevRow ? prevRow.sequence + 1 : 1
      const prevHash = prevRow ? prevRow.event_hash : GENESIS_PREV_HASH
      const id = `evt-${randomUUID()}`
      const timestamp = toUtcIso(input.timestamp, clock)

      // Strict redaction before persistence.
      const redactedFields = new Set<string>()
      let hadSecret = false
      if (Array.isArray(input.redactedFields)) {
        for (const field of input.redactedFields) {
          if (typeof field === 'string' && field.trim().length > 0) {
            redactedFields.add(field.trim())
            hadSecret = true
          }
        }
      }

      const summaryRes = redactSensitiveValue(input.summary, 'summary')
      summaryRes.redactedFields.forEach((f) => redactedFields.add(f))
      hadSecret = hadSecret || summaryRes.hadSecret

      const rationaleRes =
        input.statedRationale !== undefined && input.statedRationale !== null
          ? redactSensitiveValue(input.statedRationale, 'statedRationale')
          : null
      if (rationaleRes) {
        rationaleRes.redactedFields.forEach((f) => redactedFields.add(f))
        hadSecret = hadSecret || rationaleRes.hadSecret
      }

      const evidenceRes = redactEvidenceRefs(input.evidenceRefs ?? [])
      evidenceRes.redactedFields.forEach((f) => redactedFields.add(f))
      hadSecret = hadSecret || evidenceRes.hadSecret

      const pinnedRes = redactPinnedVersions(input.pinnedVersions ?? {})
      pinnedRes.redactedFields.forEach((f) => redactedFields.add(f))
      hadSecret = hadSecret || pinnedRes.hadSecret

      const payloadRes =
        input.payload !== undefined && input.payload !== null
          ? redactSensitiveValue(input.payload, 'payload')
          : null
      if (payloadRes) {
        payloadRes.redactedFields.forEach((f) => redactedFields.add(f))
        hadSecret = hadSecret || payloadRes.hadSecret
      }

      const sortedRedactedFields = Array.from(redactedFields).sort()
      const gap: LedgerGapMarker | null =
        input.gap ??
        (hadSecret
          ? {
              code: 'redacted_secret',
              field: sortedRedactedFields[0] ?? 'payload',
              message: 'Sensitive content or secret pattern redacted before ledger persistence.',
            }
          : null)

      const summary = summaryRes.value
      const statedRationale = rationaleRes ? rationaleRes.value : null
      const evidenceRefs = evidenceRes.value
      const pinnedVersions = pinnedRes.value
      const payload = payloadRes ? payloadRes.value : null
      const correlationId = input.correlationId ?? null
      const highRisk = Boolean(input.highRisk)

      const payloadHash = computePayloadHash({
        summary,
        statedRationale,
        evidenceRefs,
        payload,
      })

      const eventHash = computeEventHash({
        id,
        projectId: input.projectId,
        sequence,
        prevHash,
        idempotencyKey: input.idempotencyKey,
        timestamp,
        actor: input.actor,
        correlationId,
        source: input.source,
        action: input.action,
        eventType: input.eventType,
        result: input.result,
        highRisk,
        pinnedVersions,
        payloadHash,
      })

      db.prepare(
        `INSERT INTO ledger_events (
          id, project_id, sequence, prev_hash, event_hash, payload_hash,
          idempotency_key, timestamp, actor_id, actor_kind, actor_display_name,
          correlation_id, source, action, event_type, summary, stated_rationale,
          result, evidence_refs_json, high_risk, gap_json, is_tombstoned,
          tombstoned_at, pinned_versions_json, payload_json, redacted_fields_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)`,
      ).run(
        id,
        input.projectId,
        sequence,
        prevHash,
        eventHash,
        payloadHash,
        input.idempotencyKey,
        timestamp,
        input.actor.actorId,
        input.actor.actorKind,
        input.actor.displayName ?? null,
        correlationId,
        input.source,
        input.action,
        input.eventType,
        summary,
        statedRationale,
        input.result,
        JSON.stringify(evidenceRefs),
        highRisk ? 1 : 0,
        gap ? JSON.stringify(gap) : null,
        JSON.stringify(pinnedVersions),
        payload !== null ? JSON.stringify(payload) : null,
        JSON.stringify(sortedRedactedFields),
      )

      return {
        id,
        projectId: input.projectId,
        sequence,
        prevHash,
        eventHash,
        idempotencyKey: input.idempotencyKey,
        timestamp,
        actor:
          input.actor.displayName !== undefined && input.actor.displayName !== null
            ? {
                actorId: input.actor.actorId,
                actorKind: input.actor.actorKind,
                displayName: input.actor.displayName,
              }
            : { actorId: input.actor.actorId, actorKind: input.actor.actorKind },
        correlationId,
        source: input.source,
        action: input.action,
        eventType: input.eventType,
        summary,
        statedRationale,
        result: input.result,
        evidenceRefs,
        highRisk,
        gap,
        isTombstoned: false,
        tombstonedAt: null,
        pinnedVersions,
        payload,
        redactedFields: sortedRedactedFields,
      }
    })
  }

  function appendCorrection(input: LedgerCorrectionInput): LedgerCorrection {
    assertNonEmptyString(input.projectId, 'projectId')
    assertNonEmptyString(input.eventId, 'eventId')
    assertNonEmptyString(input.idempotencyKey, 'idempotencyKey')
    assertNonEmptyString(input.reason, 'reason')
    assertNonEmptyString(input.actor?.actorId, 'actor.actorId')

    return transaction(() => {
      const existing = db
        .prepare(
          'SELECT * FROM ledger_corrections WHERE project_id = ? AND idempotency_key = ?',
        )
        .get(input.projectId, input.idempotencyKey) as LedgerCorrectionRow | undefined
      if (existing) {
        return rowToLedgerCorrection(existing)
      }

      const targetEvent = db
        .prepare('SELECT id FROM ledger_events WHERE id = ? AND project_id = ?')
        .get(input.eventId, input.projectId) as { id: string } | undefined
      if (!targetEvent) {
        throw new Error(
          `Cannot append correction: event ${input.eventId} not found in project ${input.projectId}`,
        )
      }

      const id = `cor-${randomUUID()}`
      const timestamp = toUtcIso(input.timestamp, clock)
      const reason = redactSensitiveValue(input.reason, 'reason').value
      const correctedFields = redactSensitiveValue(
        input.correctedFields,
        'correctedFields',
      ).value
      const evidenceRefs = redactEvidenceRefs(input.evidenceRefs ?? []).value

      db.prepare(
        `INSERT INTO ledger_corrections (
          id, project_id, event_id, idempotency_key, timestamp,
          actor_id, actor_kind, actor_display_name, reason,
          corrected_fields_json, evidence_refs_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.projectId,
        input.eventId,
        input.idempotencyKey,
        timestamp,
        input.actor.actorId,
        input.actor.actorKind,
        input.actor.displayName ?? null,
        reason,
        JSON.stringify(correctedFields),
        JSON.stringify(evidenceRefs),
      )

      return {
        id,
        projectId: input.projectId,
        eventId: input.eventId,
        idempotencyKey: input.idempotencyKey,
        timestamp,
        actor:
          input.actor.displayName !== undefined && input.actor.displayName !== null
            ? {
                actorId: input.actor.actorId,
                actorKind: input.actor.actorKind,
                displayName: input.actor.displayName,
              }
            : { actorId: input.actor.actorId, actorKind: input.actor.actorKind },
        reason,
        correctedFields,
        evidenceRefs,
      }
    })
  }

  function getEvent(projectId: string, eventId: string): LedgerEvent | null {
    const row = db
      .prepare('SELECT * FROM ledger_events WHERE project_id = ? AND id = ?')
      .get(projectId, eventId) as LedgerEventRow | undefined
    return row ? rowToLedgerEvent(row) : null
  }

  function listEvents(query: LedgerTimelineQuery): LedgerEvent[] {
    const clauses: string[] = ['project_id = ?']
    const params: Array<string | number> = [query.projectId]

    if (query.source) {
      clauses.push('source = ?')
      params.push(query.source)
    }
    if (query.eventType) {
      clauses.push('event_type = ?')
      params.push(query.eventType)
    }
    if (query.result) {
      clauses.push('result = ?')
      params.push(query.result)
    }
    if (query.actorKind) {
      clauses.push('actor_kind = ?')
      params.push(query.actorKind)
    }
    if (query.correlationId) {
      clauses.push('correlation_id = ?')
      params.push(query.correlationId)
    }
    if (query.highRiskOnly) {
      clauses.push('high_risk = 1')
    }
    if (query.includeTombstoned === false) {
      clauses.push('is_tombstoned = 0')
    }
    if (query.from) {
      clauses.push('timestamp >= ?')
      params.push(toUtcIso(query.from, clock))
    }
    if (query.to) {
      clauses.push('timestamp <= ?')
      params.push(toUtcIso(query.to, clock))
    }
    if (query.afterSequence !== undefined) {
      clauses.push('sequence > ?')
      params.push(query.afterSequence)
    }

    const sql = `SELECT * FROM ledger_events WHERE ${clauses.join(' AND ')} ORDER BY sequence ASC`
    const rows = db.prepare(sql).all(...params) as LedgerEventRow[]
    let events = rows.map(rowToLedgerEvent)

    if (query.search && query.search.trim()) {
      const term = query.search.trim().toLowerCase()
      events = events.filter((event) => {
        const haystack = [
          event.id,
          event.summary,
          event.action,
          event.statedRationale ?? '',
          event.actor.actorId,
          event.actor.displayName ?? '',
          event.correlationId ?? '',
          event.source,
          event.eventType,
        ]
          .join(' ')
          .toLowerCase()
        return haystack.includes(term)
      })
    }

    if (query.limit !== undefined && query.limit >= 0) {
      events = events.slice(0, query.limit)
    }

    return events
  }

  function listCorrections(projectId: string, eventId?: string): LedgerCorrection[] {
    const rows = eventId
      ? (db
          .prepare(
            'SELECT * FROM ledger_corrections WHERE project_id = ? AND event_id = ? ORDER BY timestamp ASC, id ASC',
          )
          .all(projectId, eventId) as LedgerCorrectionRow[])
      : (db
          .prepare(
            'SELECT * FROM ledger_corrections WHERE project_id = ? ORDER BY timestamp ASC, id ASC',
          )
          .all(projectId) as LedgerCorrectionRow[])
    return rows.map(rowToLedgerCorrection)
  }

  function verifyChain(projectId: string): LedgerChainVerification {
    const verifiedAt = new Date(clock()).toISOString()
    const rows = db
      .prepare('SELECT * FROM ledger_events WHERE project_id = ? ORDER BY sequence ASC')
      .all(projectId) as LedgerEventRow[]

    if (rows.length === 0) {
      return {
        projectId,
        valid: true,
        checkedCount: 0,
        firstSequence: null,
        lastSequence: null,
        headHash: null,
        tombstonedCount: 0,
        brokenAtSequence: null,
        failureReason: null,
        verifiedAt,
      }
    }

    let expectedSequence = 1
    let expectedPrevHash: string = GENESIS_PREV_HASH
    let tombstonedCount = 0

    for (const row of rows) {
      if (row.sequence !== expectedSequence) {
        return {
          projectId,
          valid: false,
          checkedCount: expectedSequence - 1,
          firstSequence: rows[0]!.sequence,
          lastSequence: rows[rows.length - 1]!.sequence,
          headHash: rows[rows.length - 1]!.event_hash,
          tombstonedCount,
          brokenAtSequence: expectedSequence,
          failureReason: `Sequence gap or mismatch: expected sequence ${expectedSequence}, found ${row.sequence}`,
          verifiedAt,
        }
      }

      if (row.prev_hash !== expectedPrevHash) {
        return {
          projectId,
          valid: false,
          checkedCount: expectedSequence - 1,
          firstSequence: rows[0]!.sequence,
          lastSequence: rows[rows.length - 1]!.sequence,
          headHash: rows[rows.length - 1]!.event_hash,
          tombstonedCount,
          brokenAtSequence: row.sequence,
          failureReason: `Broken prev_hash link at sequence ${row.sequence}: expected ${expectedPrevHash}, found ${row.prev_hash}`,
          verifiedAt,
        }
      }

      let evidenceRefs: LedgerEvidenceRef[]
      let pinnedVersions: LedgerPinnedVersions
      let payload: Record<string, unknown> | null
      try {
        evidenceRefs = JSON.parse(row.evidence_refs_json) as LedgerEvidenceRef[]
        pinnedVersions = JSON.parse(row.pinned_versions_json) as LedgerPinnedVersions
        payload = row.payload_json
          ? (JSON.parse(row.payload_json) as Record<string, unknown>)
          : null
      } catch (err) {
        return {
          projectId,
          valid: false,
          checkedCount: expectedSequence - 1,
          firstSequence: rows[0]!.sequence,
          lastSequence: rows[rows.length - 1]!.sequence,
          headHash: rows[rows.length - 1]!.event_hash,
          tombstonedCount,
          brokenAtSequence: row.sequence,
          failureReason: `Corrupt JSON column at sequence ${row.sequence}: ${err instanceof Error ? err.message : String(err)}`,
          verifiedAt,
        }
      }

      const isTombstoned = row.is_tombstoned === 1
      if (isTombstoned) {
        if (
          row.tombstoned_at === null ||
          payload !== null ||
          row.stated_rationale !== null ||
          evidenceRefs.length !== 0
        ) {
          return {
            projectId,
            valid: false,
            checkedCount: expectedSequence - 1,
            firstSequence: rows[0]!.sequence,
            lastSequence: rows[rows.length - 1]!.sequence,
            headHash: rows[rows.length - 1]!.event_hash,
            tombstonedCount,
            brokenAtSequence: row.sequence,
            failureReason: `Invalid tombstone state at sequence ${row.sequence}: redacted payload fields must be empty/null and tombstoned_at must be set`,
            verifiedAt,
          }
        }
        tombstonedCount += 1
      } else {
        const recomputedPayloadHash = computePayloadHash({
          summary: row.summary,
          statedRationale: row.stated_rationale,
          evidenceRefs,
          payload,
        })
        if (recomputedPayloadHash !== row.payload_hash) {
          return {
            projectId,
            valid: false,
            checkedCount: expectedSequence - 1,
            firstSequence: rows[0]!.sequence,
            lastSequence: rows[rows.length - 1]!.sequence,
            headHash: rows[rows.length - 1]!.event_hash,
            tombstonedCount,
            brokenAtSequence: row.sequence,
            failureReason: `Payload hash mismatch at sequence ${row.sequence}: content modified out-of-band`,
            verifiedAt,
          }
        }
      }

      const recomputedEventHash = computeEventHash({
        id: row.id,
        projectId: row.project_id,
        sequence: row.sequence,
        prevHash: row.prev_hash,
        idempotencyKey: row.idempotency_key,
        timestamp: row.timestamp,
        actor: rowToActor(row.actor_id, row.actor_kind, row.actor_display_name),
        correlationId: row.correlation_id,
        source: row.source,
        action: row.action,
        eventType: row.event_type,
        result: row.result,
        highRisk: row.high_risk === 1,
        pinnedVersions,
        payloadHash: row.payload_hash,
      })

      if (recomputedEventHash !== row.event_hash) {
        return {
          projectId,
          valid: false,
          checkedCount: expectedSequence - 1,
          firstSequence: rows[0]!.sequence,
          lastSequence: rows[rows.length - 1]!.sequence,
          headHash: rows[rows.length - 1]!.event_hash,
          tombstonedCount,
          brokenAtSequence: row.sequence,
          failureReason: `Event hash mismatch at sequence ${row.sequence}: expected ${recomputedEventHash}, found ${row.event_hash}`,
          verifiedAt,
        }
      }

      expectedPrevHash = row.event_hash
      expectedSequence += 1
    }

    return {
      projectId,
      valid: true,
      checkedCount: rows.length,
      firstSequence: rows[0]!.sequence,
      lastSequence: rows[rows.length - 1]!.sequence,
      headHash: rows[rows.length - 1]!.event_hash,
      tombstonedCount,
      brokenAtSequence: null,
      failureReason: null,
      verifiedAt,
    }
  }

  function getRetentionPolicy(projectId: string): LedgerRetentionPolicy {
    assertNonEmptyString(projectId, 'projectId')
    const row = db
      .prepare('SELECT * FROM ledger_retention_policies WHERE project_id = ?')
      .get(projectId) as LedgerRetentionPolicyRow | undefined
    const tombstonedEventCount = countTombstonedEvents(projectId)
    if (row) {
      return {
        ...rowToRetentionPolicy(row),
        tombstonedEventCount,
      }
    }
    return {
      projectId,
      retentionDays: DEFAULT_RETENTION_DAYS,
      updatedBy: 'system',
      updatedAt: new Date(clock()).toISOString(),
      lastPrunedAt: null,
      tombstonedEventCount,
    }
  }

  function setRetentionPolicy(
    projectId: string,
    retentionDays: number,
    updatedBy: string,
    nowIso?: string,
  ): LedgerRetentionPolicy {
    assertNonEmptyString(projectId, 'projectId')
    assertNonEmptyString(updatedBy, 'updatedBy')
    if (!Number.isInteger(retentionDays) || retentionDays <= 0) {
      throw new Error('retentionDays must be a positive integer')
    }
    const updatedAt = toUtcIso(nowIso, clock)

    return transaction(() => {
      const tombstonedEventCount = countTombstonedEvents(projectId)
      db.prepare(
        `INSERT INTO ledger_retention_policies (
          project_id, retention_days, updated_by, updated_at, last_pruned_at, tombstoned_event_count
        ) VALUES (?, ?, ?, ?, NULL, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          retention_days = excluded.retention_days,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at,
          tombstoned_event_count = excluded.tombstoned_event_count`,
      ).run(projectId, retentionDays, updatedBy, updatedAt, tombstonedEventCount)

      const row = db
        .prepare('SELECT * FROM ledger_retention_policies WHERE project_id = ?')
        .get(projectId) as LedgerRetentionPolicyRow
      return rowToRetentionPolicy(row)
    })
  }

  function applyRetentionSweep(
    projectId: string,
    nowIso?: string,
  ): LedgerRetentionSweepResult {
    assertNonEmptyString(projectId, 'projectId')
    const sweptAt = toUtcIso(nowIso, clock)

    return transaction(() => {
      const policy = getRetentionPolicy(projectId)
      const cutoffTimestamp = new Date(
        Date.parse(sweptAt) - policy.retentionDays * 86_400_000,
      ).toISOString()

      const candidates = db
        .prepare(
          `SELECT id, redacted_fields_json FROM ledger_events
           WHERE project_id = ? AND is_tombstoned = 0 AND timestamp <= ?
           ORDER BY sequence ASC`,
        )
        .all(projectId, cutoffTimestamp) as Array<{
        id: string
        redacted_fields_json: string
      }>

      const tombstoneSummary = `[Retention tombstoned] Payload redacted after ${policy.retentionDays}-day retention expiry.`
      const tombstoneGap: LedgerGapMarker = {
        code: 'retention_tombstone',
        field: 'payload',
        message: `Payload redacted under ${policy.retentionDays}-day retention policy; hash chain metadata preserved.`,
      }
      const tombstoneGapJson = JSON.stringify(tombstoneGap)

      const updateStmt = db.prepare(
        `UPDATE ledger_events
         SET summary = ?,
             stated_rationale = NULL,
             evidence_refs_json = '[]',
             payload_json = NULL,
             is_tombstoned = 1,
             tombstoned_at = ?,
             gap_json = ?,
             redacted_fields_json = ?
         WHERE id = ? AND project_id = ?`,
      )

      for (const candidate of candidates) {
        const existingRedacted = JSON.parse(candidate.redacted_fields_json) as string[]
        const mergedRedacted = Array.from(
          new Set([...existingRedacted, 'evidenceRefs', 'payload', 'statedRationale', 'summary']),
        ).sort()
        updateStmt.run(
          tombstoneSummary,
          sweptAt,
          tombstoneGapJson,
          JSON.stringify(mergedRedacted),
          candidate.id,
          projectId,
        )
      }

      const totalTombstoned = countTombstonedEvents(projectId)
      db.prepare(
        `INSERT INTO ledger_retention_policies (
          project_id, retention_days, updated_by, updated_at, last_pruned_at, tombstoned_event_count
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          last_pruned_at = excluded.last_pruned_at,
          tombstoned_event_count = excluded.tombstoned_event_count`,
      ).run(
        projectId,
        policy.retentionDays,
        policy.updatedBy,
        policy.updatedAt,
        sweptAt,
        totalTombstoned,
      )

      const verification = verifyChain(projectId)
      return {
        projectId,
        cutoffTimestamp,
        tombstonedCount: candidates.length,
        verifiedAfterSweep: verification.valid,
        sweptAt,
      }
    })
  }

  // -------------------------------------------------------------------------
  // Viewer grants (SHA-256 hashed tokens only — never store plaintext tokens)
  // -------------------------------------------------------------------------

  function insertViewerGrant(input: ViewerGrantInsertInput): ViewerGrant {
    assertNonEmptyString(input.projectId, 'projectId')
    assertNonEmptyString(input.label, 'label')
    assertNonEmptyString(input.tokenHash, 'tokenHash')
    assertNonEmptyString(input.tokenPrefix, 'tokenPrefix')
    assertNonEmptyString(input.issuedBy, 'issuedBy')
    if (!/^[0-9a-f]{64}$/i.test(input.tokenHash)) {
      throw new Error('tokenHash must be a 64-character SHA-256 hex digest')
    }
    if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
      throw new Error('Viewer grant must include at least one scope')
    }

    const id = input.id ?? `grant-${randomUUID()}`
    const issuedAt = toUtcIso(input.issuedAt, clock)
    const expiresAt = input.expiresAt ? toUtcIso(input.expiresAt, clock) : null
    const idempotencyKey = input.idempotencyKey ?? null
    const label = redactSensitiveValue(input.label, 'label').value
    const normalizedHash = input.tokenHash.toLowerCase()
    const uniqueScopes = Array.from(new Set(input.scopes))

    return transaction(() => {
      if (idempotencyKey) {
        const existing = db
          .prepare(
            'SELECT * FROM viewer_grants WHERE project_id = ? AND idempotency_key = ?',
          )
          .get(input.projectId, idempotencyKey) as ViewerGrantRow | undefined
        if (existing) {
          return rowToViewerGrant(existing, new Date(clock()).toISOString())
        }
      }

      db.prepare(
        `INSERT INTO viewer_grants (
          id, project_id, label, token_hash, token_prefix, scopes_json,
          status, issued_by, issued_at, expires_at, revoked_at, revoked_by,
          revoke_reason, last_used_at, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL, NULL, NULL, NULL, ?)`,
      ).run(
        id,
        input.projectId,
        label,
        normalizedHash,
        input.tokenPrefix.slice(0, 16),
        JSON.stringify(uniqueScopes),
        input.issuedBy,
        issuedAt,
        expiresAt,
        idempotencyKey,
      )

      return {
        id,
        projectId: input.projectId,
        label,
        tokenPrefix: input.tokenPrefix.slice(0, 16),
        scopes: uniqueScopes,
        status: 'active',
        issuedBy: input.issuedBy,
        issuedAt,
        expiresAt,
        revokedAt: null,
        revokedBy: null,
        revokeReason: null,
        lastUsedAt: null,
      }
    })
  }

  function getViewerGrant(projectId: string, grantId: string): ViewerGrant | null {
    const row = db
      .prepare('SELECT * FROM viewer_grants WHERE project_id = ? AND id = ?')
      .get(projectId, grantId) as ViewerGrantRow | undefined
    return row ? rowToViewerGrant(row, new Date(clock()).toISOString()) : null
  }

  function listViewerGrants(projectId: string): ViewerGrant[] {
    const nowIso = new Date(clock()).toISOString()
    const rows = db
      .prepare(
        'SELECT * FROM viewer_grants WHERE project_id = ? ORDER BY issued_at DESC, id ASC',
      )
      .all(projectId) as ViewerGrantRow[]
    return rows.map((row) => rowToViewerGrant(row, nowIso))
  }

  function findViewerGrantByTokenHash(
    tokenHash: string,
    projectId?: string,
  ): ViewerGrant | null {
    const normalizedHash = tokenHash.toLowerCase()
    const row = projectId
      ? (db
          .prepare('SELECT * FROM viewer_grants WHERE token_hash = ? AND project_id = ?')
          .get(normalizedHash, projectId) as ViewerGrantRow | undefined)
      : (db
          .prepare('SELECT * FROM viewer_grants WHERE token_hash = ?')
          .get(normalizedHash) as ViewerGrantRow | undefined)
    return row ? rowToViewerGrant(row, new Date(clock()).toISOString()) : null
  }

  function findViewerGrantByToken(
    token: string,
    projectId?: string,
    nowIso?: string,
  ): ViewerGrant | null {
    if (!token || typeof token !== 'string') return null
    const tokenHash = hashViewerToken(token)
    const row = projectId
      ? (db
          .prepare('SELECT * FROM viewer_grants WHERE token_hash = ? AND project_id = ?')
          .get(tokenHash, projectId) as ViewerGrantRow | undefined)
      : (db
          .prepare('SELECT * FROM viewer_grants WHERE token_hash = ?')
          .get(tokenHash) as ViewerGrantRow | undefined)
    if (!row) return null
    return rowToViewerGrant(row, toUtcIso(nowIso, clock))
  }

  function touchViewerGrantLastUsed(grantId: string, nowIso?: string): void {
    db.prepare('UPDATE viewer_grants SET last_used_at = ? WHERE id = ?').run(
      toUtcIso(nowIso, clock),
      grantId,
    )
  }

  function revokeViewerGrant(input: ViewerGrantRevokeInput): ViewerGrant | null {
    assertNonEmptyString(input.projectId, 'projectId')
    assertNonEmptyString(input.grantId, 'grantId')
    assertNonEmptyString(input.revokedBy, 'revokedBy')
    assertNonEmptyString(input.reason, 'reason')
    const revokedAt = toUtcIso(input.revokedAt, clock)
    const reason = redactSensitiveValue(input.reason, 'reason').value

    return transaction(() => {
      const existing = db
        .prepare('SELECT * FROM viewer_grants WHERE project_id = ? AND id = ?')
        .get(input.projectId, input.grantId) as ViewerGrantRow | undefined
      if (!existing) return null
      if (existing.status === 'revoked') {
        return rowToViewerGrant(existing, revokedAt)
      }

      db.prepare(
        `UPDATE viewer_grants
         SET status = 'revoked',
             revoked_at = ?,
             revoked_by = ?,
             revoke_reason = ?
         WHERE project_id = ? AND id = ?`,
      ).run(revokedAt, input.revokedBy, reason, input.projectId, input.grantId)

      const updated = db
        .prepare('SELECT * FROM viewer_grants WHERE project_id = ? AND id = ?')
        .get(input.projectId, input.grantId) as ViewerGrantRow
      return rowToViewerGrant(updated, revokedAt)
    })
  }

  // -------------------------------------------------------------------------
  // Evaluation rubrics
  // -------------------------------------------------------------------------

  function createRubric(input: EvaluationRubricInsertInput): EvaluationRubric {
    assertNonEmptyString(input.projectId, 'projectId')
    assertNonEmptyString(input.role, 'role')
    assertNonEmptyString(input.createdBy, 'createdBy')
    if (!Number.isInteger(input.version) || input.version < 1) {
      throw new Error('Rubric version must be a positive integer')
    }
    if (input.status !== undefined && input.status !== 'draft') {
      throw new Error('New rubrics must start in draft status')
    }
    validateRubricDimensions(input.dimensions)

    const id = input.id ?? `rubric-${input.projectId}-${input.role}-v${input.version}`
    const createdAt = toUtcIso(input.createdAt, clock)

    db.prepare(
      `INSERT INTO evaluation_rubrics (
        id, project_id, role, version, status, dimensions_json,
        min_evidence_weight_percent, require_verified_outcome,
        created_by, created_at, updated_at, approved_by, published_at, ledger_event_id
      ) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
    ).run(
      id,
      input.projectId,
      input.role,
      input.version,
      JSON.stringify(input.dimensions),
      input.minEvidenceWeightPercent,
      input.requireVerifiedOutcome ? 1 : 0,
      input.createdBy,
      createdAt,
      createdAt,
    )

    return {
      id,
      projectId: input.projectId,
      role: input.role,
      version: input.version,
      status: 'draft',
      dimensions: input.dimensions,
      minEvidenceWeightPercent: input.minEvidenceWeightPercent,
      requireVerifiedOutcome: input.requireVerifiedOutcome,
      createdBy: input.createdBy,
      createdAt,
      updatedAt: createdAt,
      approvedBy: null,
      publishedAt: null,
      ledgerEventId: null,
    }
  }

  function getRubric(projectId: string, rubricId: string): EvaluationRubric | null {
    const row = db
      .prepare('SELECT * FROM evaluation_rubrics WHERE project_id = ? AND id = ?')
      .get(projectId, rubricId) as EvaluationRubricRow | undefined
    return row ? rowToRubric(row) : null
  }

  function listRubrics(
    projectId: string,
    filter?: { role?: RegistryRole; status?: EvaluationRubricStatus },
  ): EvaluationRubric[] {
    const clauses: string[] = ['project_id = ?']
    const params: string[] = [projectId]
    if (filter?.role) {
      clauses.push('role = ?')
      params.push(filter.role)
    }
    if (filter?.status) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    const rows = db
      .prepare(
        `SELECT * FROM evaluation_rubrics WHERE ${clauses.join(' AND ')} ORDER BY role ASC, version DESC`,
      )
      .all(...params) as EvaluationRubricRow[]
    return rows.map(rowToRubric)
  }

  function updateDraftRubric(input: EvaluationRubricUpdateDraftInput): EvaluationRubric {
    assertNonEmptyString(input.projectId, 'projectId')
    assertNonEmptyString(input.rubricId, 'rubricId')

    return transaction(() => {
      const existing = db
        .prepare('SELECT * FROM evaluation_rubrics WHERE project_id = ? AND id = ?')
        .get(input.projectId, input.rubricId) as EvaluationRubricRow | undefined
      if (!existing) {
        throw new Error(
          `Rubric ${input.rubricId} not found in project ${input.projectId}`,
        )
      }
      if (existing.status !== 'draft') {
        throw new Error(
          `Rubric ${input.rubricId} is ${existing.status} and cannot be mutated`,
        )
      }

      const dimensions = input.dimensions ?? (JSON.parse(existing.dimensions_json) as EvaluationRubricDimension[])
      if (input.dimensions) {
        validateRubricDimensions(dimensions)
      }
      const minEvidenceWeightPercent =
        input.minEvidenceWeightPercent ?? existing.min_evidence_weight_percent
      const requireVerifiedOutcome =
        input.requireVerifiedOutcome !== undefined
          ? input.requireVerifiedOutcome
          : existing.require_verified_outcome === 1
      const updatedAt = toUtcIso(input.updatedAt, clock)

      db.prepare(
        `UPDATE evaluation_rubrics
         SET dimensions_json = ?,
             min_evidence_weight_percent = ?,
             require_verified_outcome = ?,
             updated_at = ?
         WHERE project_id = ? AND id = ?`,
      ).run(
        JSON.stringify(dimensions),
        minEvidenceWeightPercent,
        requireVerifiedOutcome ? 1 : 0,
        updatedAt,
        input.projectId,
        input.rubricId,
      )

      const updated = db
        .prepare('SELECT * FROM evaluation_rubrics WHERE project_id = ? AND id = ?')
        .get(input.projectId, input.rubricId) as EvaluationRubricRow
      return rowToRubric(updated)
    })
  }

  function publishRubric(input: EvaluationRubricPublishInput): EvaluationRubric {
    assertNonEmptyString(input.projectId, 'projectId')
    assertNonEmptyString(input.rubricId, 'rubricId')
    assertNonEmptyString(input.approvedBy, 'approvedBy')
    const publishedAt = toUtcIso(input.publishedAt, clock)

    return transaction(() => {
      const existing = db
        .prepare('SELECT * FROM evaluation_rubrics WHERE project_id = ? AND id = ?')
        .get(input.projectId, input.rubricId) as EvaluationRubricRow | undefined
      if (!existing) {
        throw new Error(
          `Rubric ${input.rubricId} not found in project ${input.projectId}`,
        )
      }
      if (existing.status !== 'draft') {
        throw new Error(
          `Only draft rubrics can be published (rubric ${input.rubricId} is ${existing.status})`,
        )
      }

      // Supersede any previously published rubric for this (project, role).
      db.prepare(
        `UPDATE evaluation_rubrics
         SET status = 'superseded', updated_at = ?
         WHERE project_id = ? AND role = ? AND status = 'published' AND id != ?`,
      ).run(publishedAt, input.projectId, existing.role, input.rubricId)

      db.prepare(
        `UPDATE evaluation_rubrics
         SET status = 'published',
             approved_by = ?,
             published_at = ?,
             updated_at = ?,
             ledger_event_id = ?
         WHERE project_id = ? AND id = ?`,
      ).run(
        input.approvedBy,
        publishedAt,
        publishedAt,
        input.ledgerEventId ?? null,
        input.projectId,
        input.rubricId,
      )

      const updated = db
        .prepare('SELECT * FROM evaluation_rubrics WHERE project_id = ? AND id = ?')
        .get(input.projectId, input.rubricId) as EvaluationRubricRow
      return rowToRubric(updated)
    })
  }

  // -------------------------------------------------------------------------
  // Agent evaluations & append-only corrections
  // -------------------------------------------------------------------------

  function listEvaluationCorrections(
    projectId: string,
    evaluationId?: string,
  ): EvaluationCorrection[] {
    const rows = evaluationId
      ? (db
          .prepare(
            `SELECT * FROM evaluation_corrections
             WHERE project_id = ? AND evaluation_id = ?
             ORDER BY created_at ASC, id ASC`,
          )
          .all(projectId, evaluationId) as EvaluationCorrectionRow[])
      : (db
          .prepare(
            `SELECT * FROM evaluation_corrections
             WHERE project_id = ?
             ORDER BY created_at ASC, id ASC`,
          )
          .all(projectId) as EvaluationCorrectionRow[])
    return rows.map(rowToEvaluationCorrection)
  }

  function insertEvaluation(input: EvaluationInsertInput): EvaluationRecord {
    assertNonEmptyString(input.projectId, 'projectId')
    assertNonEmptyString(input.agentProfileId, 'agentProfileId')
    assertNonEmptyString(input.agentDisplayName, 'agentDisplayName')
    assertNonEmptyString(input.rubricId, 'rubricId')
    if (
      input.autoPermissionGrant === (true as unknown) ||
      input.autoReviewerPromotion === (true as unknown) ||
      input.autoPersonalityRewrite === (true as unknown)
    ) {
      throw new Error('Evaluations must never trigger automatic consequences')
    }
    if (input.visibility !== undefined && input.visibility !== 'owner_only') {
      throw new Error('Evaluations must be owner_only in Wave A')
    }

    const id = input.id ?? `eval-${randomUUID()}`
    const evaluatedAt = toUtcIso(input.evaluatedAt, clock)
    const periodStart = toUtcIso(input.periodStart, clock)
    const periodEnd = toUtcIso(input.periodEnd, clock)
    const idempotencyKey = input.idempotencyKey ?? null

    const calibrationNote =
      input.calibrationNote !== undefined && input.calibrationNote !== null
        ? redactSensitiveValue(input.calibrationNote, 'calibrationNote').value
        : null
    const scoreWithheldReason =
      input.scoreWithheldReason !== undefined && input.scoreWithheldReason !== null
        ? redactSensitiveValue(input.scoreWithheldReason, 'scoreWithheldReason').value
        : null
    const dimensions = redactSensitiveValue(input.dimensions, 'dimensions').value
    const excludedDimensions = redactSensitiveValue(
      input.excludedDimensions,
      'excludedDimensions',
    ).value
    const criticalIncidents = redactSensitiveValue(
      input.criticalIncidents,
      'criticalIncidents',
    ).value
    const disputes = redactSensitiveValue(input.disputes ?? [], 'disputes').value
    const pinnedVersions = redactPinnedVersions(input.pinnedVersions ?? {}).value

    return transaction(() => {
      if (idempotencyKey) {
        const existing = db
          .prepare(
            'SELECT * FROM agent_evaluations WHERE project_id = ? AND idempotency_key = ?',
          )
          .get(input.projectId, idempotencyKey) as AgentEvaluationRow | undefined
        if (existing) {
          return rowToEvaluation(
            existing,
            listEvaluationCorrections(input.projectId, existing.id),
          )
        }
      }

      db.prepare(
        `INSERT INTO agent_evaluations (
          id, project_id, agent_profile_id, agent_display_name, binding_id,
          role, rubric_id, rubric_version, period_start, period_end,
          status, outcome_verification, evidence_coverage_percent,
          min_required_coverage_percent, excluded_dimensions_json,
          raw_weighted_total, normalized_total_score, score_withheld_reason,
          dimensions_json, critical_incidents_json, scoring_mode,
          calibration_note, disputes_json, pinned_versions_json,
          auto_permission_grant, auto_reviewer_promotion, auto_personality_rewrite,
          visibility, evaluated_at, ledger_event_id, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 'owner_only', ?, ?, ?)`,
      ).run(
        id,
        input.projectId,
        input.agentProfileId,
        input.agentDisplayName,
        input.bindingId ?? null,
        input.role,
        input.rubricId,
        input.rubricVersion,
        periodStart,
        periodEnd,
        input.status,
        input.outcomeVerification,
        input.evidenceCoveragePercent,
        input.minRequiredCoveragePercent,
        JSON.stringify(excludedDimensions),
        input.rawWeightedTotal,
        input.normalizedTotalScore,
        scoreWithheldReason,
        JSON.stringify(dimensions),
        JSON.stringify(criticalIncidents),
        input.scoringMode,
        calibrationNote,
        JSON.stringify(disputes),
        JSON.stringify(pinnedVersions),
        evaluatedAt,
        input.ledgerEventId ?? null,
        idempotencyKey,
      )

      return {
        id,
        projectId: input.projectId,
        agentProfileId: input.agentProfileId,
        agentDisplayName: input.agentDisplayName,
        bindingId: input.bindingId ?? null,
        role: input.role,
        rubricId: input.rubricId,
        rubricVersion: input.rubricVersion,
        periodStart,
        periodEnd,
        status: input.status,
        outcomeVerification: input.outcomeVerification,
        evidenceCoveragePercent: input.evidenceCoveragePercent,
        minRequiredCoveragePercent: input.minRequiredCoveragePercent,
        excludedDimensions,
        rawWeightedTotal: input.rawWeightedTotal,
        normalizedTotalScore: input.normalizedTotalScore,
        scoreWithheldReason,
        dimensions,
        criticalIncidents,
        scoringMode: input.scoringMode,
        calibrationNote,
        disputes,
        corrections: [],
        pinnedVersions,
        autoPermissionGrant: false,
        autoReviewerPromotion: false,
        autoPersonalityRewrite: false,
        visibility: 'owner_only',
        evaluatedAt,
        ledgerEventId: input.ledgerEventId ?? null,
      }
    })
  }

  function getEvaluation(projectId: string, evaluationId: string): EvaluationRecord | null {
    const row = db
      .prepare('SELECT * FROM agent_evaluations WHERE project_id = ? AND id = ?')
      .get(projectId, evaluationId) as AgentEvaluationRow | undefined
    if (!row) return null
    return rowToEvaluation(row, listEvaluationCorrections(projectId, evaluationId))
  }

  function listEvaluations(
    projectId: string,
    filter?: {
      agentProfileId?: string
      role?: RegistryRole
      status?: EvaluationStatus
    },
  ): EvaluationRecord[] {
    const clauses: string[] = ['project_id = ?']
    const params: string[] = [projectId]
    if (filter?.agentProfileId) {
      clauses.push('agent_profile_id = ?')
      params.push(filter.agentProfileId)
    }
    if (filter?.role) {
      clauses.push('role = ?')
      params.push(filter.role)
    }
    if (filter?.status) {
      clauses.push('status = ?')
      params.push(filter.status)
    }

    const rows = db
      .prepare(
        `SELECT * FROM agent_evaluations WHERE ${clauses.join(' AND ')} ORDER BY evaluated_at DESC, id ASC`,
      )
      .all(...params) as AgentEvaluationRow[]

    const correctionsByEval = new Map<string, EvaluationCorrection[]>()
    for (const cor of listEvaluationCorrections(projectId)) {
      const bucket = correctionsByEval.get(cor.evaluationId) ?? []
      bucket.push(cor)
      correctionsByEval.set(cor.evaluationId, bucket)
    }

    return rows.map((row) =>
      rowToEvaluation(row, correctionsByEval.get(row.id) ?? []),
    )
  }

  function appendEvaluationDispute(
    projectId: string,
    evaluationId: string,
    dispute: EvaluationDispute,
  ): EvaluationRecord {
    assertNonEmptyString(projectId, 'projectId')
    assertNonEmptyString(evaluationId, 'evaluationId')
    return transaction(() => {
      const row = db
        .prepare('SELECT * FROM agent_evaluations WHERE project_id = ? AND id = ?')
        .get(projectId, evaluationId) as AgentEvaluationRow | undefined
      if (!row) {
        throw new Error(`Evaluation ${evaluationId} not found in project ${projectId}`)
      }
      const existing = JSON.parse(row.disputes_json) as EvaluationDispute[]
      if (existing.some((d) => d.id === dispute.id)) {
        return rowToEvaluation(row, listEvaluationCorrections(projectId, evaluationId))
      }
      const sanitizedDispute = redactSensitiveValue(dispute, 'dispute').value
      const nextDisputes = [...existing, sanitizedDispute]
      db.prepare(
        'UPDATE agent_evaluations SET disputes_json = ? WHERE project_id = ? AND id = ?',
      ).run(JSON.stringify(nextDisputes), projectId, evaluationId)
      const updated = db
        .prepare('SELECT * FROM agent_evaluations WHERE project_id = ? AND id = ?')
        .get(projectId, evaluationId) as AgentEvaluationRow
      return rowToEvaluation(updated, listEvaluationCorrections(projectId, evaluationId))
    })
  }

  function appendEvaluationCorrection(
    input: EvaluationCorrectionInsertInput,
  ): EvaluationCorrection {
    assertNonEmptyString(input.projectId, 'projectId')
    assertNonEmptyString(input.evaluationId, 'evaluationId')
    assertNonEmptyString(input.idempotencyKey, 'idempotencyKey')
    assertNonEmptyString(input.reason, 'reason')
    assertNonEmptyString(input.actor?.actorId, 'actor.actorId')

    return transaction(() => {
      const existing = db
        .prepare(
          'SELECT * FROM evaluation_corrections WHERE project_id = ? AND idempotency_key = ?',
        )
        .get(input.projectId, input.idempotencyKey) as EvaluationCorrectionRow | undefined
      if (existing) {
        return rowToEvaluationCorrection(existing)
      }

      const targetEval = db
        .prepare('SELECT id FROM agent_evaluations WHERE id = ? AND project_id = ?')
        .get(input.evaluationId, input.projectId) as { id: string } | undefined
      if (!targetEval) {
        throw new Error(
          `Cannot append evaluation correction: evaluation ${input.evaluationId} not found in project ${input.projectId}`,
        )
      }

      // Note: Intentionally does NOT mutate the original `agent_evaluations` row.
      const id = input.id ?? `ecor-${randomUUID()}`
      const createdAt = toUtcIso(input.createdAt, clock)
      const reason = redactSensitiveValue(input.reason, 'reason').value
      const evidenceRefs = redactEvidenceRefs(input.evidenceRefs ?? []).value

      db.prepare(
        `INSERT INTO evaluation_corrections (
          id, evaluation_id, project_id, idempotency_key,
          previous_total_score, corrected_total_score,
          previous_status, corrected_status, changed_dimensions_json,
          reason, actor_id, actor_kind, actor_display_name,
          evidence_refs_json, ledger_event_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.evaluationId,
        input.projectId,
        input.idempotencyKey,
        input.previousTotalScore,
        input.correctedTotalScore,
        input.previousStatus,
        input.correctedStatus,
        JSON.stringify(input.changedDimensions),
        reason,
        input.actor.actorId,
        input.actor.actorKind,
        input.actor.displayName ?? null,
        JSON.stringify(evidenceRefs),
        input.ledgerEventId ?? null,
        createdAt,
      )

      return {
        id,
        evaluationId: input.evaluationId,
        projectId: input.projectId,
        idempotencyKey: input.idempotencyKey,
        previousTotalScore: input.previousTotalScore,
        correctedTotalScore: input.correctedTotalScore,
        previousStatus: input.previousStatus,
        correctedStatus: input.correctedStatus,
        changedDimensions: input.changedDimensions,
        reason,
        actor:
          input.actor.displayName !== undefined && input.actor.displayName !== null
            ? {
                actorId: input.actor.actorId,
                actorKind: input.actor.actorKind,
                displayName: input.actor.displayName,
              }
            : { actorId: input.actor.actorId, actorKind: input.actor.actorKind },
        evidenceRefs,
        ledgerEventId: input.ledgerEventId ?? null,
        createdAt,
      }
    })
  }

  return {
    transaction,
    appendEvent,
    appendCorrection,
    getEvent,
    listEvents,
    listCorrections,
    verifyChain,
    getRetentionPolicy,
    setRetentionPolicy,
    applyRetentionSweep,
    insertViewerGrant,
    getViewerGrant,
    listViewerGrants,
    findViewerGrantByTokenHash,
    findViewerGrantByToken,
    touchViewerGrantLastUsed,
    revokeViewerGrant,
    createRubric,
    getRubric,
    listRubrics,
    updateDraftRubric,
    publishRubric,
    insertEvaluation,
    getEvaluation,
    listEvaluations,
    appendEvaluationDispute,
    appendEvaluationCorrection,
    listEvaluationCorrections,
  }
}
