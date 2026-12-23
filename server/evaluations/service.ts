// Deterministic Agent Evaluations service (Issue #1 Wave A, Package 12).
//
// Locked invariants enforced here:
// - Draft-first versioned rubrics for all 8 RegistryRoles (100-pt 7-dimension weights).
// - Published rubrics are immutable; publishing is owner-only & audited in ledger.
// - Reproducible deterministic scoring from pinned rubric version + evidence refs.
// - Replay deduplication by (projectId, assignmentId, rubricId, rubricVersion, evidenceHash).
// - Score withheld as `insufficient_evidence` if outcome is unverified OR <60% weight evidenced.
// - Unreported/inapplicable metrics (e.g. Bob Shell 0/unreported tokens) marked `not_applicable`,
//   remaining applicable weights re-normalized to 0–100, and exclusions recorded explicitly.
// - Raw activity volume is NEVER rewarded.
// - Critical governance incidents remain visible INDEPENDENTLY of total score.
// - Zero automatic consequences (`autoPermissionGrant`, `autoReviewerPromotion`,
//   `autoPersonalityRewrite` are always `false`).
// - Disputes and attributed append-only corrections preserve original evaluation verbatim.
// - Owner-only reads in Wave A (agents and viewers always denied with 403).

import { createHash, randomUUID } from 'node:crypto'
import {
  ALL_REGISTRY_ROLES,
  MIN_EVIDENCE_WEIGHT_PERCENT,
  type CriticalGovernanceIncident,
  type EvaluationCorrection,
  type EvaluationCorrectionCreateRequest,
  type EvaluationDimensionDelta,
  type EvaluationDimensionKey,
  type EvaluationDimensionScore,
  type EvaluationDimensionStatus,
  type EvaluationDispute,
  type EvaluationDisputeCreateRequest,
  type EvaluationExcludedDimension,
  type EvaluationOutcomeVerification,
  type EvaluationRecord,
  type EvaluationRubric,
  type EvaluationRubricDimension,
  type EvaluationRubricPublishRequest,
  type GovernanceLedgerStore,
  type LedgerActor,
  type LedgerEvidenceRef,
  type LedgerPinnedVersions,
} from '../../contracts/governance-v1.ts'
import type { RegistryRole } from '../../contracts/registry-v1.ts'
import {
  RUBRIC_DIMENSION_ORDER,
  RubricValidationError,
  createDefaultRoleRubric,
  seedDefaultRoleRubrics,
  validateRubricDimensions,
} from './rubrics.ts'

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class EvaluationRequestError extends Error {
  readonly statusCode = 400
  constructor(message: string) {
    super(message)
    this.name = 'EvaluationRequestError'
  }
}

export class EvaluationUnauthorizedError extends Error {
  readonly statusCode = 401
  constructor(message = 'Authentication required') {
    super(message)
    this.name = 'EvaluationUnauthorizedError'
  }
}

export class EvaluationForbiddenError extends Error {
  readonly statusCode = 403
  constructor(message = 'Forbidden: owner-only access in Wave A') {
    super(message)
    this.name = 'EvaluationForbiddenError'
  }
}

export class EvaluationNotFoundError extends Error {
  readonly statusCode = 404
  constructor(message = 'Evaluation resource not found') {
    super(message)
    this.name = 'EvaluationNotFoundError'
  }
}

export class EvaluationConflictError extends Error {
  readonly statusCode = 409
  constructor(message: string) {
    super(message)
    this.name = 'EvaluationConflictError'
  }
}

export class EvaluationPolicyError extends Error {
  readonly statusCode = 422
  constructor(message: string) {
    super(message)
    this.name = 'EvaluationPolicyError'
  }
}

// ---------------------------------------------------------------------------
// Repository interface & default in-memory implementation
// ---------------------------------------------------------------------------

export interface EvaluationRepository {
  saveRubric(rubric: EvaluationRubric): void
  getRubric(projectId: string, rubricId: string): EvaluationRubric | null
  listRubrics(projectId: string): EvaluationRubric[]
  saveEvaluation(
    record: EvaluationRecord,
    replayKey: string,
    evidenceHash: string,
  ): void
  updateEvaluation(record: EvaluationRecord): void
  getEvaluation(projectId: string, evaluationId: string): EvaluationRecord | null
  getOriginalEvaluation(projectId: string, evaluationId: string): EvaluationRecord | null
  findEvaluationByReplayKey(projectId: string, replayKey: string): EvaluationRecord | null
  listEvaluations(projectId: string): EvaluationRecord[]
  saveDispute(dispute: EvaluationDispute): void
  listDisputes(projectId: string, evaluationId?: string): EvaluationDispute[]
  saveCorrection(correction: EvaluationCorrection): void
  listCorrections(projectId: string, evaluationId?: string): EvaluationCorrection[]
  findPublishedRubricByIdempotencyKey?(
    projectId: string,
    rubricId: string,
    idempotencyKey: string,
  ): EvaluationRubric | null
  findDisputeByIdempotencyKey?(
    projectId: string,
    evaluationId: string,
    idempotencyKey: string,
  ): EvaluationDispute | null
  findCorrectionByIdempotencyKey?(
    projectId: string,
    evaluationId: string,
    idempotencyKey: string,
  ): EvaluationCorrection | null
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

export function createInMemoryEvaluationRepository(): EvaluationRepository {
  const rubrics = new Map<string, EvaluationRubric>()
  const evaluations = new Map<string, EvaluationRecord>()
  const originalEvaluations = new Map<string, EvaluationRecord>()
  const replayIndex = new Map<string, string>()
  const disputes = new Map<string, EvaluationDispute>()
  const corrections = new Map<string, EvaluationCorrection>()

  const scopedKey = (projectId: string, id: string) => `${projectId}::${id}`

  return {
    saveRubric(rubric) {
      rubrics.set(scopedKey(rubric.projectId, rubric.id), clone(rubric))
    },
    getRubric(projectId, rubricId) {
      const found = rubrics.get(scopedKey(projectId, rubricId))
      return found ? clone(found) : null
    },
    listRubrics(projectId) {
      const out: EvaluationRubric[] = []
      for (const rubric of rubrics.values()) {
        if (rubric.projectId === projectId) out.push(clone(rubric))
      }
      return out.sort((a, b) => {
        const roleDiff = ALL_REGISTRY_ROLES.indexOf(a.role) - ALL_REGISTRY_ROLES.indexOf(b.role)
        return roleDiff !== 0 ? roleDiff : a.version - b.version
      })
    },
    saveEvaluation(record, replayKey, _evidenceHash) {
      const key = scopedKey(record.projectId, record.id)
      if (!originalEvaluations.has(key)) {
        originalEvaluations.set(key, clone(record))
      }
      evaluations.set(key, clone(record))
      replayIndex.set(scopedKey(record.projectId, replayKey), record.id)
    },
    updateEvaluation(record) {
      const key = scopedKey(record.projectId, record.id)
      if (!originalEvaluations.has(key)) {
        originalEvaluations.set(key, clone(record))
      }
      evaluations.set(key, clone(record))
    },
    getEvaluation(projectId, evaluationId) {
      const found = evaluations.get(scopedKey(projectId, evaluationId))
      return found ? clone(found) : null
    },
    getOriginalEvaluation(projectId, evaluationId) {
      const found = originalEvaluations.get(scopedKey(projectId, evaluationId))
      return found ? clone(found) : null
    },
    findEvaluationByReplayKey(projectId, replayKey) {
      const evalId = replayIndex.get(scopedKey(projectId, replayKey))
      if (!evalId) return null
      return this.getEvaluation(projectId, evalId)
    },
    listEvaluations(projectId) {
      const out: EvaluationRecord[] = []
      for (const ev of evaluations.values()) {
        if (ev.projectId === projectId) out.push(clone(ev))
      }
      return out.sort((a, b) => b.evaluatedAt.localeCompare(a.evaluatedAt) || a.id.localeCompare(b.id))
    },
    saveDispute(dispute) {
      disputes.set(scopedKey(dispute.projectId, dispute.id), clone(dispute))
    },
    listDisputes(projectId, evaluationId) {
      const out: EvaluationDispute[] = []
      for (const d of disputes.values()) {
        if (d.projectId !== projectId) continue
        if (evaluationId && d.evaluationId !== evaluationId) continue
        out.push(clone(d))
      }
      return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    },
    saveCorrection(correction) {
      corrections.set(scopedKey(correction.projectId, correction.id), clone(correction))
    },
    listCorrections(projectId, evaluationId) {
      const out: EvaluationCorrection[] = []
      for (const c of corrections.values()) {
        if (c.projectId !== projectId) continue
        if (evaluationId && c.evaluationId !== evaluationId) continue
        out.push(clone(c))
      }
      return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    },
  }
}

// ---------------------------------------------------------------------------
// Input / Output types
// ---------------------------------------------------------------------------

export type EvaluationDimensionInput = {
  key: EvaluationDimensionKey
  status?: EvaluationDimensionStatus
  rawScore?: number | null
  evidenceRefs?: LedgerEvidenceRef[]
  exclusionReason?: string | null
  notes?: string | null
  /** True when the runtime did not report this metric (e.g. Bob Shell 0/unreported tokens). */
  unreportedMetric?: boolean
  /** Optional runtime token telemetry for `efficiency`; `null` or `0` with `unreportedMetric` excludes it. */
  tokenUsage?: number | null
}

export type ScoreAssignmentInput = {
  projectId: string
  assignmentId: string
  agentProfileId: string
  agentDisplayName: string
  bindingId?: string | null
  role: RegistryRole
  rubricId?: string
  periodStart: string
  periodEnd: string
  outcomeVerification: EvaluationOutcomeVerification
  dimensions: EvaluationDimensionInput[]
  criticalIncidents?: CriticalGovernanceIncident[]
  calibrationNote?: string | null
  pinnedVersions?: LedgerPinnedVersions
  idempotencyKey?: string
  evaluatedAt?: string
  /** Optional metadata ignored by scoring so activity volume never inflates scores. */
  activitySummary?: Record<string, unknown>
}

export type CreateRubricDraftInput = {
  projectId: string
  role: RegistryRole
  dimensions?: EvaluationRubricDimension[]
  minEvidenceWeightPercent?: number
  requireVerifiedOutcome?: boolean
}

export type UpdateRubricDraftInput = {
  dimensions?: EvaluationRubricDimension[]
  minEvidenceWeightPercent?: number
  requireVerifiedOutcome?: boolean
}

export type EvaluationsServiceOptions = {
  repository?: EvaluationRepository
  ledger?: Pick<GovernanceLedgerStore, 'appendEvent'> | null
  clock?: () => number
  /** Optional cross-project owner authorization check. */
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean
  /** Optional hook to check whether a viewer token is valid (always denied on evaluations anyway). */
  hasViewerGrantForProject?: (token: string, projectId: string) => boolean
}

export type ScoreAssignmentResult = {
  evaluation: EvaluationRecord
  deduplicated: boolean
  evidenceHash: string
  replayKey: string
}

export type ViewerAccessContext = {
  actorKind: LedgerActor['actorKind']
  actorId: string
  projectId?: string
}

// ---------------------------------------------------------------------------
// Helpers: canonical JSON, SHA-256 hashing, redaction, rounding
// ---------------------------------------------------------------------------

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize)
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const next = (value as Record<string, unknown>)[key]
      if (next !== undefined) out[key] = canonicalize(next)
    }
    return out
  }
  return value
}

export function computeEvidenceHash(input: {
  projectId: string
  assignmentId: string
  rubricId: string
  rubricVersion: number
  outcomeVerification: EvaluationOutcomeVerification
  dimensions: readonly EvaluationDimensionInput[]
  criticalIncidents?: readonly CriticalGovernanceIncident[]
  calibrationNote?: string | null
}): string {
  const sortedDims = [...(Array.isArray(input.dimensions) ? input.dimensions : [])]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((dim) => ({
      key: dim.key,
      status: dim.status ?? null,
      rawScore: dim.rawScore ?? null,
      unreportedMetric: dim.unreportedMetric === true,
      tokenUsage: dim.tokenUsage ?? null,
      exclusionReason: dim.exclusionReason ?? null,
      notes: dim.notes ? redactSensitiveText(dim.notes) : null,
      evidenceRefs: [...(dim.evidenceRefs ?? [])].sort((a, b) =>
        `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`),
      ),
    }))

  const sortedIncidents = [...(input.criticalIncidents ?? [])]
    .sort((a, b) => a.incidentId.localeCompare(b.incidentId))
    .map((inc) => ({
      incidentId: inc.incidentId,
      ledgerEventId: inc.ledgerEventId,
      severity: inc.severity,
      resolved: inc.resolved,
    }))

  const payload = canonicalize({
    projectId: input.projectId,
    assignmentId: input.assignmentId,
    rubricId: input.rubricId,
    rubricVersion: input.rubricVersion,
    outcomeVerification: input.outcomeVerification,
    dimensions: sortedDims,
    criticalIncidents: sortedIncidents,
    calibrationNote: input.calibrationNote ? redactSensitiveText(input.calibrationNote) : null,
  })
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{12,}/g,
  /gh[pousr]_[A-Za-z0-9_]{12,}/g,
  /whv_[A-Za-z0-9_-]{10,}/g,
  /Bearer\s+[A-Za-z0-9._-]{12,}/gi,
  /(api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi,
]

function redactSensitiveText(text: string): string {
  let out = text
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]')
  }
  return out
}

function sanitizeEvidenceRefs(refs: readonly LedgerEvidenceRef[] | undefined): LedgerEvidenceRef[] {
  if (!Array.isArray(refs)) return []
  return refs
    .filter((ref) => ref && typeof ref.kind === 'string' && typeof ref.id === 'string')
    .map((ref) => ({
      kind: ref.kind.trim(),
      id: ref.id.trim(),
      ...(ref.label !== undefined ? { label: redactSensitiveText(String(ref.label)) } : {}),
      ...(ref.digest !== undefined ? { digest: ref.digest } : {}),
      ...(ref.uri !== undefined
        ? { uri: typeof ref.uri === 'string' ? redactSensitiveText(ref.uri) : ref.uri }
        : {}),
    }))
    .filter((ref) => ref.kind.length > 0 && ref.id.length > 0)
}

function normalizeIncidents(
  incidents: readonly CriticalGovernanceIncident[] | undefined,
): CriticalGovernanceIncident[] {
  if (!Array.isArray(incidents) || incidents.length === 0) return []
  const byId = new Map<string, CriticalGovernanceIncident>()
  for (const inc of incidents) {
    if (!inc || typeof inc.incidentId !== 'string' || !inc.incidentId.trim()) continue
    if (typeof inc.title !== 'string' || typeof inc.summary !== 'string' || typeof inc.occurredAt !== 'string') {
      throw new EvaluationRequestError(
        `Critical incident "${inc.incidentId}" must include string title, summary, and occurredAt`,
      )
    }
    byId.set(inc.incidentId, {
      incidentId: inc.incidentId.trim(),
      ledgerEventId: inc.ledgerEventId,
      severity: inc.severity === 'high' ? 'high' : 'critical',
      title: redactSensitiveText(inc.title),
      summary: redactSensitiveText(inc.summary),
      occurredAt: inc.occurredAt,
      resolved: Boolean(inc.resolved),
    })
  }
  return [...byId.values()].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new EvaluationRequestError(`${field} must be a non-empty string`)
  }
  return value.trim()
}

function isValidRole(role: string): role is RegistryRole {
  return (ALL_REGISTRY_ROLES as readonly string[]).includes(role)
}

// ---------------------------------------------------------------------------
// Access enforcement (Wave A: owner-only)
// ---------------------------------------------------------------------------

export function assertOwnerActor(
  actor: LedgerActor,
  projectId?: string,
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean,
): void {
  if (!actor || actor.actorKind !== 'owner') {
    throw new EvaluationForbiddenError(
      'Evaluations and rubrics are owner-only in Wave A; agents and viewers are denied.',
    )
  }
  if (
    projectId &&
    isOwnerAuthorizedForProject &&
    !isOwnerAuthorizedForProject(actor.actorId, projectId)
  ) {
    throw new EvaluationForbiddenError('Forbidden: owner is not authorized for this project')
  }
}

// ---------------------------------------------------------------------------
// Core deterministic scoring computation (pure, reusable for corrections)
// ---------------------------------------------------------------------------

type ComputedScoring = {
  status: 'scored' | 'insufficient_evidence'
  evidenceCoveragePercent: number
  excludedDimensions: EvaluationExcludedDimension[]
  rawWeightedTotal: number | null
  normalizedTotalScore: number | null
  scoreWithheldReason: string | null
  dimensions: EvaluationDimensionScore[]
}

function computeDeterministicScore(
  rubric: EvaluationRubric,
  outcomeVerification: EvaluationOutcomeVerification,
  dimensionInputs: readonly EvaluationDimensionInput[],
): ComputedScoring {
  const inputByKey = new Map<EvaluationDimensionKey, EvaluationDimensionInput>()
  for (const input of dimensionInputs) {
    inputByKey.set(input.key, input)
  }

  const totalRubricWeight = rubric.dimensions.reduce((sum, d) => sum + d.weight, 0)
  const excludedDimensions: EvaluationExcludedDimension[] = []

  type DraftDim = {
    def: EvaluationRubricDimension
    status: EvaluationDimensionStatus
    rawScore: number | null
    evidenceRefs: LedgerEvidenceRef[]
    exclusionReason: string | null
    notes: string | null
  }

  const drafts: DraftDim[] = []
  let scoredWeightSum = 0
  let notApplicableWeightSum = 0

  for (const def of rubric.dimensions) {
    const inp = inputByKey.get(def.key)
    const evidenceRefs = sanitizeEvidenceRefs(inp?.evidenceRefs)
    const notes = inp?.notes ? redactSensitiveText(inp.notes) : null

    const isUnreportedEfficiency =
      def.key === 'efficiency' &&
      def.allowNotApplicable &&
      (inp?.unreportedMetric === true ||
        (inp?.tokenUsage === 0 && (inp?.rawScore === null || inp?.rawScore === undefined) && inp?.status !== 'scored'))

    const requestedNotApplicable = inp?.status === 'not_applicable' || inp?.unreportedMetric === true

    if (requestedNotApplicable || isUnreportedEfficiency) {
      if (!def.allowNotApplicable) {
        throw new EvaluationPolicyError(
          `Dimension "${def.key}" cannot be marked not_applicable under rubric ${rubric.id}`,
        )
      }
      const reason =
        inp?.exclusionReason?.trim() ||
        (def.key === 'efficiency' && inp?.tokenUsage === 0
          ? 'Runtime reported 0 / unreported token usage; marked not_applicable and remaining weights re-normalized.'
          : `Metric unreported or inapplicable for ${def.key}; marked not_applicable and remaining weights re-normalized.`)

      notApplicableWeightSum += def.weight
      excludedDimensions.push({
        key: def.key,
        baseWeight: def.weight,
        reason: redactSensitiveText(reason),
      })
      drafts.push({
        def,
        status: 'not_applicable',
        rawScore: null,
        evidenceRefs,
        exclusionReason: redactSensitiveText(reason),
        notes,
      })
      continue
    }

    const hasValidScore =
      inp?.rawScore !== null &&
      inp?.rawScore !== undefined &&
      typeof inp.rawScore === 'number' &&
      Number.isFinite(inp.rawScore)

    if (inp?.rawScore !== null && inp?.rawScore !== undefined) {
      if (typeof inp.rawScore !== 'number' || !Number.isFinite(inp.rawScore) || inp.rawScore < 0 || inp.rawScore > 100) {
        throw new EvaluationRequestError(
          `Dimension "${def.key}" rawScore must be a finite number between 0 and 100`,
        )
      }
    }

    if (inp?.status === 'missing_evidence' || !hasValidScore || evidenceRefs.length === 0) {
      const reason =
        inp?.exclusionReason?.trim() ||
        (!hasValidScore
          ? `No verified score recorded for ${def.key}.`
          : `Missing verified evidence references for ${def.key}.`)
      const redactedReason = redactSensitiveText(reason)
      excludedDimensions.push({
        key: def.key,
        baseWeight: def.weight,
        reason: redactedReason,
      })
      drafts.push({
        def,
        status: 'missing_evidence',
        rawScore: null,
        evidenceRefs,
        exclusionReason: redactedReason,
        notes,
      })
      continue
    }

    scoredWeightSum += def.weight
    drafts.push({
      def,
      status: 'scored',
      rawScore: inp.rawScore!,
      evidenceRefs,
      exclusionReason: null,
      notes,
    })
  }

  // Re-normalize ONLY for explicitly excluded `not_applicable` dimensions.
  // `missing_evidence` dimensions remain in the denominator so omitting evidence
  // on a mandatory dimension cannot inflate remaining weights to 100.
  const applicableWeightSum = totalRubricWeight - notApplicableWeightSum
  const evidenceCoveragePercent =
    totalRubricWeight > 0 ? round1((scoredWeightSum / totalRubricWeight) * 100) : 0

  const withholdReasons: string[] = []
  if (rubric.requireVerifiedOutcome && outcomeVerification !== 'verified') {
    withholdReasons.push(
      outcomeVerification === 'failed'
        ? 'outcome verification failed'
        : 'outcome is unverified',
    )
  }
  if (evidenceCoveragePercent < rubric.minEvidenceWeightPercent) {
    withholdReasons.push(
      `only ${evidenceCoveragePercent}% of rubric weight has evidence (minimum ${rubric.minEvidenceWeightPercent}% required)`,
    )
  }
  if (scoredWeightSum <= 0 || applicableWeightSum <= 0) {
    withholdReasons.push('no scored dimensions have applicable verified evidence')
  }

  if (withholdReasons.length > 0) {
    return {
      status: 'insufficient_evidence',
      evidenceCoveragePercent,
      excludedDimensions,
      rawWeightedTotal: null,
      normalizedTotalScore: null,
      scoreWithheldReason: `Score withheld: ${withholdReasons.join(' and ')}.`,
      dimensions: drafts.map((d) => ({
        key: d.def.key,
        label: d.def.label,
        baseWeight: d.def.weight,
        normalizedWeight: null,
        status: d.status,
        rawScore: d.status === 'scored' ? d.rawScore : null,
        weightedScore: null,
        exclusionReason: d.exclusionReason,
        evidenceRefs: d.evidenceRefs,
        notes: d.notes,
      })),
    }
  }

  let rawSum = 0
  let weightedSum = 0

  const dimensions: EvaluationDimensionScore[] = drafts.map((d) => {
    if (d.status !== 'scored' || d.rawScore === null) {
      return {
        key: d.def.key,
        label: d.def.label,
        baseWeight: d.def.weight,
        normalizedWeight: null,
        status: d.status,
        rawScore: null,
        weightedScore: null,
        exclusionReason: d.exclusionReason,
        evidenceRefs: d.evidenceRefs,
        notes: d.notes,
      }
    }
    const rawContribution = (d.rawScore * d.def.weight) / totalRubricWeight
    const normalizedContribution = (d.rawScore * d.def.weight) / applicableWeightSum
    rawSum += rawContribution
    weightedSum += normalizedContribution
    return {
      key: d.def.key,
      label: d.def.label,
      baseWeight: d.def.weight,
      normalizedWeight: round1((d.def.weight / applicableWeightSum) * 100),
      status: 'scored',
      rawScore: d.rawScore,
      weightedScore: round1(normalizedContribution),
      exclusionReason: null,
      evidenceRefs: d.evidenceRefs,
      notes: d.notes,
    }
  })

  return {
    status: 'scored',
    evidenceCoveragePercent,
    excludedDimensions,
    rawWeightedTotal: round1(rawSum),
    normalizedTotalScore: round1(weightedSum),
    scoreWithheldReason: null,
    dimensions,
  }
}

// ---------------------------------------------------------------------------
// Service factory
// ---------------------------------------------------------------------------

export function createEvaluationsService(options: EvaluationsServiceOptions = {}) {
  const repository = options.repository ?? createInMemoryEvaluationRepository()
  const ledger = options.ledger ?? null
  const clock = options.clock ?? Date.now
  const isOwnerAuthorizedForProject = options.isOwnerAuthorizedForProject

  const publishedIdempotencyKeys = new Map<string, string>()
  const disputeIdempotencyKeys = new Map<string, string>()
  const correctionIdempotencyKeys = new Map<string, string>()

  const nowIso = () => new Date(clock()).toISOString()

  function emitLedgerEvent(
    input: Parameters<GovernanceLedgerStore['appendEvent']>[0],
  ): string | null {
    if (!ledger) return null
    const event = ledger.appendEvent(input)
    return event.id
  }

  function hydrateEvaluation(projectId: string, record: EvaluationRecord): EvaluationRecord {
    return {
      ...record,
      disputes: repository.listDisputes(projectId, record.id),
      corrections: repository.listCorrections(projectId, record.id),
      // Enforce invariants on every read.
      autoPermissionGrant: false,
      autoReviewerPromotion: false,
      autoPersonalityRewrite: false,
      visibility: 'owner_only',
    }
  }

  function ensureOwner(actor: LedgerActor, projectId?: string): void {
    assertOwnerActor(actor, projectId, isOwnerAuthorizedForProject)
  }

  // ---- Rubrics ----

  function seedDefaultRubrics(
    projectId: string,
    actor: LedgerActor = { actorId: 'owner', actorKind: 'owner' },
  ): EvaluationRubric[] {
    const cleanProjectId = assertNonEmptyString(projectId, 'projectId')
    ensureOwner(actor, cleanProjectId)

    const existing = repository.listRubrics(cleanProjectId)
    const existingRoles = new Set(existing.map((r) => r.role))
    const ts = nowIso()
    const defaults = seedDefaultRoleRubrics(cleanProjectId, {
      version: 1,
      createdBy: actor.actorId,
      nowIso: ts,
    })

    for (const rubric of defaults) {
      if (!existingRoles.has(rubric.role)) {
        repository.saveRubric(rubric)
      }
    }
    return repository.listRubrics(cleanProjectId)
  }

  function listRubrics(projectId: string, actor: LedgerActor): EvaluationRubric[] {
    const cleanProjectId = assertNonEmptyString(projectId, 'projectId')
    ensureOwner(actor, cleanProjectId)
    return repository.listRubrics(cleanProjectId)
  }

  function getRubric(
    projectId: string,
    rubricId: string,
    actor: LedgerActor,
  ): EvaluationRubric {
    const cleanProjectId = assertNonEmptyString(projectId, 'projectId')
    ensureOwner(actor, cleanProjectId)
    const rubric = repository.getRubric(cleanProjectId, rubricId)
    if (!rubric) throw new EvaluationNotFoundError(`Rubric not found: ${rubricId}`)
    return rubric
  }

  function createRubricDraft(
    input: CreateRubricDraftInput,
    actor: LedgerActor,
  ): EvaluationRubric {
    const cleanProjectId = assertNonEmptyString(input.projectId, 'projectId')
    ensureOwner(actor, cleanProjectId)
    if (!isValidRole(input.role)) {
      throw new EvaluationRequestError(`Unsupported role: ${String(input.role)}`)
    }

    const existing = repository
      .listRubrics(cleanProjectId)
      .filter((r) => r.role === input.role)
    const nextVersion = existing.reduce((max, r) => Math.max(max, r.version), 0) + 1
    const ts = nowIso()

    const base = createDefaultRoleRubric(cleanProjectId, input.role, {
      version: nextVersion,
      createdBy: actor.actorId,
      nowIso: ts,
      minEvidenceWeightPercent: input.minEvidenceWeightPercent ?? MIN_EVIDENCE_WEIGHT_PERCENT,
      requireVerifiedOutcome: input.requireVerifiedOutcome ?? true,
    })

    if (input.dimensions) {
      validateRubricDimensions(input.dimensions)
      base.dimensions = structuredClone(input.dimensions)
    }

    repository.saveRubric(base)
    return base
  }

  function updateRubricDraft(
    projectId: string,
    rubricId: string,
    patch: UpdateRubricDraftInput,
    actor: LedgerActor,
  ): EvaluationRubric {
    const cleanProjectId = assertNonEmptyString(projectId, 'projectId')
    ensureOwner(actor, cleanProjectId)

    const existing = repository.getRubric(cleanProjectId, rubricId)
    if (!existing) throw new EvaluationNotFoundError(`Rubric not found: ${rubricId}`)
    if (existing.status !== 'draft') {
      throw new EvaluationConflictError(
        `Rubric ${rubricId} is ${existing.status} and immutable; create a new draft version instead.`,
      )
    }

    const nextDimensions = patch.dimensions ? structuredClone(patch.dimensions) : existing.dimensions
    validateRubricDimensions(nextDimensions)

    const minEvidenceWeightPercent =
      patch.minEvidenceWeightPercent ?? existing.minEvidenceWeightPercent
    if (
      typeof minEvidenceWeightPercent !== 'number' ||
      !Number.isFinite(minEvidenceWeightPercent) ||
      minEvidenceWeightPercent < 0 ||
      minEvidenceWeightPercent > 100
    ) {
      throw new RubricValidationError('minEvidenceWeightPercent must be between 0 and 100')
    }

    const updated: EvaluationRubric = {
      ...existing,
      dimensions: nextDimensions,
      minEvidenceWeightPercent,
      requireVerifiedOutcome: patch.requireVerifiedOutcome ?? existing.requireVerifiedOutcome,
      updatedAt: nowIso(),
    }
    repository.saveRubric(updated)
    return updated
  }

  function publishRubric(
    projectId: string,
    rubricId: string,
    request: EvaluationRubricPublishRequest,
    actor: LedgerActor,
  ): { rubric: EvaluationRubric; deduplicated: boolean } {
    const cleanProjectId = assertNonEmptyString(projectId, 'projectId')
    ensureOwner(actor, cleanProjectId)
    const idemKey = assertNonEmptyString(request.idempotencyKey, 'idempotencyKey')
    const scopedIdemKey = `${cleanProjectId}::${rubricId}::${idemKey}`

    const priorRubricId = publishedIdempotencyKeys.get(scopedIdemKey)
    if (priorRubricId) {
      const prior = repository.getRubric(cleanProjectId, priorRubricId)
      if (prior) return { rubric: prior, deduplicated: true }
    }
    if (repository.findPublishedRubricByIdempotencyKey) {
      const persistedPrior = repository.findPublishedRubricByIdempotencyKey(
        cleanProjectId,
        rubricId,
        idemKey,
      )
      if (persistedPrior) {
        publishedIdempotencyKeys.set(scopedIdemKey, persistedPrior.id)
        return { rubric: persistedPrior, deduplicated: true }
      }
    }

    const rubric = repository.getRubric(cleanProjectId, rubricId)
    if (!rubric) throw new EvaluationNotFoundError(`Rubric not found: ${rubricId}`)

    if (rubric.status !== 'draft') {
      throw new EvaluationConflictError(
        `Rubric ${rubricId} is already ${rubric.status} and cannot be re-published.`,
      )
    }

    validateRubricDimensions(rubric.dimensions)

    const ts = nowIso()
    // Emit ledger event BEFORE superseding prior published rubric so a ledger failure
    // never leaves a role with zero published rubrics.
    const ledgerEventId = emitLedgerEvent({
      projectId: cleanProjectId,
      idempotencyKey: `rubric-publish:${cleanProjectId}:${rubric.id}:v${rubric.version}:${idemKey}`,
      timestamp: ts,
      actor,
      source: 'evaluations',
      action: 'rubric.published',
      eventType: 'rubric_change',
      summary: `Owner approved and published ${rubric.role} rubric v${rubric.version} (${rubric.id}).`,
      statedRationale: request.rationale ? redactSensitiveText(request.rationale) : null,
      result: 'succeeded',
      evidenceRefs: [{ kind: 'rubric', id: rubric.id, label: `${rubric.role} v${rubric.version}` }],
      highRisk: false,
      pinnedVersions: { rubric: `${rubric.id}@${rubric.version}` },
      payload: {
        rubricId: rubric.id,
        role: rubric.role,
        version: rubric.version,
        previousStatus: 'draft',
        newStatus: 'published',
        weights: Object.fromEntries(rubric.dimensions.map((d) => [d.key, d.weight])),
      },
    })

    // Supersede any previously published rubric for this (projectId, role).
    for (const candidate of repository.listRubrics(cleanProjectId)) {
      if (
        candidate.role === rubric.role &&
        candidate.id !== rubric.id &&
        candidate.status === 'published'
      ) {
        repository.saveRubric({
          ...candidate,
          status: 'superseded',
          updatedAt: ts,
        })
      }
    }

    const published: EvaluationRubric = {
      ...rubric,
      status: 'published',
      approvedBy: actor.actorId,
      publishedAt: ts,
      updatedAt: ts,
      ledgerEventId,
    }
    repository.saveRubric(published)
    publishedIdempotencyKeys.set(scopedIdemKey, published.id)
    return { rubric: published, deduplicated: false }
  }

  // ---- Scoring ----

  function scoreAssignment(
    input: ScoreAssignmentInput,
    actor: LedgerActor = { actorId: 'system', actorKind: 'system' },
  ): ScoreAssignmentResult {
    const cleanProjectId = assertNonEmptyString(input.projectId, 'projectId')
    const assignmentId = assertNonEmptyString(input.assignmentId, 'assignmentId')
    const agentProfileId = assertNonEmptyString(input.agentProfileId, 'agentProfileId')
    const agentDisplayName = assertNonEmptyString(input.agentDisplayName, 'agentDisplayName')
    const redactedAgentDisplayName = redactSensitiveText(agentDisplayName)
    assertNonEmptyString(input.periodStart, 'periodStart')
    assertNonEmptyString(input.periodEnd, 'periodEnd')
    if (!Array.isArray(input.dimensions)) {
      throw new EvaluationRequestError('dimensions must be an array')
    }
    if (!isValidRole(input.role)) {
      throw new EvaluationRequestError(`Unsupported role: ${String(input.role)}`)
    }
    if (
      input.outcomeVerification !== 'verified' &&
      input.outcomeVerification !== 'unverified' &&
      input.outcomeVerification !== 'failed'
    ) {
      throw new EvaluationRequestError(
        `Invalid outcomeVerification: ${String(input.outcomeVerification)}`,
      )
    }

    let rubric: EvaluationRubric | null = null
    if (input.rubricId) {
      rubric = repository.getRubric(cleanProjectId, input.rubricId)
      if (!rubric) {
        throw new EvaluationNotFoundError(`Rubric not found: ${input.rubricId}`)
      }
      if (rubric.role !== input.role) {
        throw new EvaluationPolicyError(
          `Rubric ${rubric.id} is for role ${rubric.role}, not ${input.role}`,
        )
      }
      if (rubric.status !== 'published' && rubric.status !== 'superseded') {
        throw new EvaluationPolicyError(
          `Rubric ${rubric.id} is ${rubric.status}; owner must Approve & Publish before scoring.`,
        )
      }
    } else {
      rubric =
        repository
          .listRubrics(cleanProjectId)
          .find((r) => r.role === input.role && r.status === 'published') ?? null
      if (!rubric) {
        throw new EvaluationPolicyError(
          `No published rubric exists for role "${input.role}" in project "${cleanProjectId}".`,
        )
      }
    }

    const evidenceHash = computeEvidenceHash({
      projectId: cleanProjectId,
      assignmentId,
      rubricId: rubric.id,
      rubricVersion: rubric.version,
      outcomeVerification: input.outcomeVerification,
      dimensions: input.dimensions,
      criticalIncidents: input.criticalIncidents,
      calibrationNote: input.calibrationNote,
    })

    const replayKey = `${cleanProjectId}:${assignmentId}:${rubric.id}@${rubric.version}:${evidenceHash}`
    const existing = repository.findEvaluationByReplayKey(cleanProjectId, replayKey)
    if (existing) {
      return {
        evaluation: hydrateEvaluation(cleanProjectId, existing),
        deduplicated: true,
        evidenceHash,
        replayKey,
      }
    }

    const computed = computeDeterministicScore(
      rubric,
      input.outcomeVerification,
      input.dimensions,
    )
    const criticalIncidents = normalizeIncidents(input.criticalIncidents)
    const calibrationNote = input.calibrationNote
      ? redactSensitiveText(input.calibrationNote.trim()) || null
      : null
    const ts = input.evaluatedAt ?? nowIso()
    const evaluationId = `eval-${cleanProjectId}-${randomUUID().slice(0, 12)}`
    const pinnedVersions: LedgerPinnedVersions = {
      ...(input.pinnedVersions ?? {}),
      rubric: `${rubric.id}@${rubric.version}`,
    }

    const ledgerEventId = emitLedgerEvent({
      projectId: cleanProjectId,
      idempotencyKey: input.idempotencyKey ?? `eval:${replayKey}`,
      timestamp: ts,
      actor,
      correlationId: assignmentId,
      source: 'evaluations',
      action: 'evaluation.recorded',
      eventType: 'outcome',
      summary:
        computed.status === 'insufficient_evidence'
          ? `Evaluation withheld (${computed.scoreWithheldReason}) for ${redactedAgentDisplayName} (${input.role}).`
          : `Evaluation scored ${computed.normalizedTotalScore}/100 for ${redactedAgentDisplayName} (${input.role}) with ${criticalIncidents.length} critical incident(s).`,
      statedRationale: calibrationNote,
      result: 'recorded',
      evidenceRefs: [
        { kind: 'rubric', id: rubric.id, label: `${rubric.role} v${rubric.version}` },
        { kind: 'assignment', id: assignmentId, digest: evidenceHash },
      ],
      highRisk: false,
      pinnedVersions,
      payload: {
        evaluationId,
        assignmentId,
        rubricId: rubric.id,
        rubricVersion: rubric.version,
        evidenceHash,
        status: computed.status,
        normalizedTotalScore: computed.normalizedTotalScore,
        rawWeightedTotal: computed.rawWeightedTotal,
        evidenceCoveragePercent: computed.evidenceCoveragePercent,
        excludedDimensionKeys: computed.excludedDimensions.map((e) => e.key),
        criticalIncidentCount: criticalIncidents.length,
        autoPermissionGrant: false,
        autoReviewerPromotion: false,
        autoPersonalityRewrite: false,
      },
    })

    const record: EvaluationRecord = {
      id: evaluationId,
      projectId: cleanProjectId,
      agentProfileId,
      agentDisplayName: redactSensitiveText(agentDisplayName),
      bindingId: input.bindingId ?? null,
      role: input.role,
      rubricId: rubric.id,
      rubricVersion: rubric.version,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      status: computed.status,
      outcomeVerification: input.outcomeVerification,
      evidenceCoveragePercent: computed.evidenceCoveragePercent,
      minRequiredCoveragePercent: rubric.minEvidenceWeightPercent,
      excludedDimensions: computed.excludedDimensions,
      rawWeightedTotal: computed.rawWeightedTotal,
      normalizedTotalScore: computed.normalizedTotalScore,
      scoreWithheldReason: computed.scoreWithheldReason,
      dimensions: computed.dimensions,
      criticalIncidents,
      scoringMode: calibrationNote ? 'human_calibrated' : 'deterministic',
      calibrationNote,
      disputes: [],
      corrections: [],
      pinnedVersions,
      autoPermissionGrant: false,
      autoReviewerPromotion: false,
      autoPersonalityRewrite: false,
      visibility: 'owner_only',
      evaluatedAt: ts,
      ledgerEventId,
    }

    repository.saveEvaluation(record, replayKey, evidenceHash)
    const persisted = repository.getEvaluation(cleanProjectId, record.id) ?? record
    return {
      evaluation: hydrateEvaluation(cleanProjectId, persisted),
      deduplicated: false,
      evidenceHash,
      replayKey,
    }
  }

  // ---- Reads (strictly owner-only in Wave A) ----

  function listEvaluations(projectId: string, actor: LedgerActor): EvaluationRecord[] {
    const cleanProjectId = assertNonEmptyString(projectId, 'projectId')
    ensureOwner(actor, cleanProjectId)
    return repository
      .listEvaluations(cleanProjectId)
      .map((ev) => hydrateEvaluation(cleanProjectId, ev))
  }

  function getEvaluation(
    projectId: string,
    evaluationId: string,
    actor: LedgerActor,
  ): EvaluationRecord {
    const cleanProjectId = assertNonEmptyString(projectId, 'projectId')
    ensureOwner(actor, cleanProjectId)
    const found = repository.getEvaluation(cleanProjectId, evaluationId)
    if (!found) throw new EvaluationNotFoundError(`Evaluation not found: ${evaluationId}`)
    return hydrateEvaluation(cleanProjectId, found)
  }

  function getOriginalEvaluation(
    projectId: string,
    evaluationId: string,
    actor: LedgerActor,
  ): EvaluationRecord {
    const cleanProjectId = assertNonEmptyString(projectId, 'projectId')
    ensureOwner(actor, cleanProjectId)
    const found = repository.getOriginalEvaluation(cleanProjectId, evaluationId)
    if (!found) throw new EvaluationNotFoundError(`Evaluation not found: ${evaluationId}`)
    return found
  }

  // ---- Disputes & Append-Only Corrections ----

  function submitDispute(
    projectId: string,
    evaluationId: string,
    request: EvaluationDisputeCreateRequest,
    actor: LedgerActor,
  ): { dispute: EvaluationDispute; evaluation: EvaluationRecord; deduplicated: boolean } {
    const cleanProjectId = assertNonEmptyString(projectId, 'projectId')
    ensureOwner(actor, cleanProjectId)
    const reason = assertNonEmptyString(request.reason, 'reason')
    const idemKey = assertNonEmptyString(request.idempotencyKey, 'idempotencyKey')
    const scopedIdemKey = `${cleanProjectId}::${evaluationId}::${idemKey}`

    const existingDisputeId = disputeIdempotencyKeys.get(scopedIdemKey)
    if (existingDisputeId) {
      const existingEval = repository.getEvaluation(cleanProjectId, evaluationId)
      const existingDispute = repository
        .listDisputes(cleanProjectId, evaluationId)
        .find((d) => d.id === existingDisputeId)
      if (existingEval && existingDispute) {
        return {
          dispute: existingDispute,
          evaluation: hydrateEvaluation(cleanProjectId, existingEval),
          deduplicated: true,
        }
      }
    }
    if (repository.findDisputeByIdempotencyKey) {
      const persistedDispute = repository.findDisputeByIdempotencyKey(
        cleanProjectId,
        evaluationId,
        idemKey,
      )
      if (persistedDispute) {
        const existingEval = repository.getEvaluation(cleanProjectId, evaluationId)
        if (existingEval) {
          disputeIdempotencyKeys.set(scopedIdemKey, persistedDispute.id)
          return {
            dispute: persistedDispute,
            evaluation: hydrateEvaluation(cleanProjectId, existingEval),
            deduplicated: true,
          }
        }
      }
    }

    const evaluation = repository.getEvaluation(cleanProjectId, evaluationId)
    if (!evaluation) throw new EvaluationNotFoundError(`Evaluation not found: ${evaluationId}`)

    if (!Array.isArray(request.contestedDimensions) || request.contestedDimensions.length === 0) {
      throw new EvaluationRequestError('contestedDimensions must be a non-empty array')
    }
    for (const dimKey of request.contestedDimensions) {
      if (typeof dimKey !== 'string' || !RUBRIC_DIMENSION_ORDER.includes(dimKey as EvaluationDimensionKey)) {
        throw new EvaluationRequestError(`Unknown contested dimension key: ${String(dimKey)}`)
      }
    }

    const ts = nowIso()
    const evidenceRefs = sanitizeEvidenceRefs(request.evidenceRefs)
    const dispute: EvaluationDispute = {
      id: `disp-${cleanProjectId}-${randomUUID().slice(0, 10)}`,
      evaluationId,
      projectId: cleanProjectId,
      raisedBy: actor,
      reason: redactSensitiveText(reason),
      contestedDimensions: [...new Set(request.contestedDimensions)],
      evidenceRefs,
      status: 'open',
      createdAt: ts,
      resolvedAt: null,
      resolvedBy: null,
      resolutionNote: null,
    }

    emitLedgerEvent({
      projectId: cleanProjectId,
      idempotencyKey: `eval-dispute:${cleanProjectId}:${evaluationId}:${idemKey}`,
      timestamp: ts,
      actor,
      correlationId: evaluationId,
      source: 'evaluations',
      action: 'evaluation.disputed',
      eventType: 'review',
      summary: `Dispute filed against evaluation ${evaluationId} on: ${dispute.contestedDimensions.join(', ')}.`,
      statedRationale: dispute.reason,
      result: 'recorded',
      evidenceRefs: [
        { kind: 'evaluation', id: evaluationId },
        { kind: 'dispute', id: dispute.id },
        ...evidenceRefs,
      ],
      highRisk: false,
      pinnedVersions: evaluation.pinnedVersions,
      payload: {
        evaluationId,
        disputeId: dispute.id,
        contestedDimensions: dispute.contestedDimensions,
        previousStatus: evaluation.status,
      },
    })

    repository.saveDispute(dispute)
    // Preserve all numeric scores & original record snapshot untouched; update workflow status only.
    const updatedEval: EvaluationRecord = {
      ...evaluation,
      status: 'disputed',
    }
    repository.updateEvaluation(updatedEval)
    disputeIdempotencyKeys.set(scopedIdemKey, dispute.id)

    return {
      dispute,
      evaluation: hydrateEvaluation(cleanProjectId, updatedEval),
      deduplicated: false,
    }
  }

  function appendEvaluationCorrection(
    projectId: string,
    evaluationId: string,
    request: EvaluationCorrectionCreateRequest,
    actor: LedgerActor,
  ): {
    correction: EvaluationCorrection
    evaluation: EvaluationRecord
    originalEvaluation: EvaluationRecord
    deduplicated: boolean
  } {
    const cleanProjectId = assertNonEmptyString(projectId, 'projectId')
    ensureOwner(actor, cleanProjectId)
    const reason = assertNonEmptyString(request.reason, 'reason')
    const idemKey = assertNonEmptyString(request.idempotencyKey, 'idempotencyKey')
    const scopedIdemKey = `${cleanProjectId}::${evaluationId}::${idemKey}`

    const existingCorrId = correctionIdempotencyKeys.get(scopedIdemKey)
    if (existingCorrId) {
      const existingEval = repository.getEvaluation(cleanProjectId, evaluationId)
      const originalEval = repository.getOriginalEvaluation(cleanProjectId, evaluationId)
      const existingCorr = repository
        .listCorrections(cleanProjectId, evaluationId)
        .find((c) => c.id === existingCorrId)
      if (existingEval && originalEval && existingCorr) {
        return {
          correction: existingCorr,
          evaluation: hydrateEvaluation(cleanProjectId, existingEval),
          originalEvaluation: originalEval,
          deduplicated: true,
        }
      }
    }
    if (repository.findCorrectionByIdempotencyKey) {
      const persistedCorr = repository.findCorrectionByIdempotencyKey(
        cleanProjectId,
        evaluationId,
        idemKey,
      )
      if (persistedCorr) {
        const existingEval = repository.getEvaluation(cleanProjectId, evaluationId)
        const originalEval = repository.getOriginalEvaluation(cleanProjectId, evaluationId)
        if (existingEval && originalEval) {
          correctionIdempotencyKeys.set(scopedIdemKey, persistedCorr.id)
          return {
            correction: persistedCorr,
            evaluation: hydrateEvaluation(cleanProjectId, existingEval),
            originalEvaluation: originalEval,
            deduplicated: true,
          }
        }
      }
    }

    const currentEval = repository.getEvaluation(cleanProjectId, evaluationId)
    const originalEval = repository.getOriginalEvaluation(cleanProjectId, evaluationId)
    if (!currentEval || !originalEval) {
      throw new EvaluationNotFoundError(`Evaluation not found: ${evaluationId}`)
    }

    const rubric = repository.getRubric(cleanProjectId, currentEval.rubricId)
    if (!rubric) {
      throw new EvaluationNotFoundError(`Pinned rubric not found: ${currentEval.rubricId}`)
    }

    if (!Array.isArray(request.dimensionOverrides) || request.dimensionOverrides.length === 0) {
      throw new EvaluationRequestError('dimensionOverrides must be a non-empty array')
    }

    const validStatuses: ReadonlySet<string> = new Set([
      'scored',
      'not_applicable',
      'missing_evidence',
    ])
    for (const ov of request.dimensionOverrides) {
      if (!ov || typeof ov !== 'object') {
        throw new EvaluationRequestError('Each dimensionOverride must be an object')
      }
      if (typeof ov.key !== 'string' || !RUBRIC_DIMENSION_ORDER.includes(ov.key as EvaluationDimensionKey)) {
        throw new EvaluationRequestError(`Unknown dimensionOverride key: ${String(ov.key)}`)
      }
      if (typeof ov.status !== 'string' || !validStatuses.has(ov.status)) {
        throw new EvaluationRequestError(
          `Invalid dimensionOverride status for "${ov.key}": ${String(ov.status)}`,
        )
      }
    }

    const overrideMap = new Map(request.dimensionOverrides.map((o) => [o.key, o]))
    const changedDimensions: EvaluationDimensionDelta[] = []
    const evidenceRefs = sanitizeEvidenceRefs(request.evidenceRefs)

    const mergedInputs: EvaluationDimensionInput[] = currentEval.dimensions.map((dim) => {
      const ov = overrideMap.get(dim.key)
      if (!ov) {
        return {
          key: dim.key,
          status: dim.status,
          rawScore: dim.rawScore,
          evidenceRefs: dim.evidenceRefs,
          exclusionReason: dim.exclusionReason,
          notes: dim.notes,
        }
      }
      const combinedRefs =
        evidenceRefs.length > 0 ? [...dim.evidenceRefs, ...evidenceRefs] : dim.evidenceRefs
      if (ov.status === 'scored' && combinedRefs.length === 0) {
        throw new EvaluationRequestError(
          `Dimension "${dim.key}" cannot be corrected to scored without evidenceRefs`,
        )
      }
      changedDimensions.push({
        key: dim.key,
        previousRawScore: dim.rawScore,
        correctedRawScore: ov.rawScore,
        previousStatus: dim.status,
        correctedStatus: ov.status,
      })
      return {
        key: dim.key,
        status: ov.status,
        rawScore: ov.rawScore,
        evidenceRefs: ov.status === 'scored' ? combinedRefs : dim.evidenceRefs,
        exclusionReason: dim.exclusionReason,
        notes: ov.notes !== undefined ? ov.notes : dim.notes,
      }
    })

    if (changedDimensions.length === 0) {
      throw new EvaluationRequestError('dimensionOverrides did not match any rubric dimension')
    }

    const recomputed = computeDeterministicScore(
      rubric,
      currentEval.outcomeVerification,
      mergedInputs,
    )

    const ts = nowIso()
    const correctionId = `ecorr-${cleanProjectId}-${randomUUID().slice(0, 10)}`

    const ledgerEventId = emitLedgerEvent({
      projectId: cleanProjectId,
      idempotencyKey: `eval-correction:${cleanProjectId}:${evaluationId}:${idemKey}`,
      timestamp: ts,
      actor,
      correlationId: evaluationId,
      source: 'evaluations',
      action: 'evaluation.corrected',
      eventType: 'correction',
      summary: `Attributed correction applied to ${evaluationId} (previous: ${currentEval.normalizedTotalScore ?? 'withheld'}, corrected: ${recomputed.normalizedTotalScore ?? 'withheld'}).`,
      statedRationale: redactSensitiveText(reason),
      result: 'recorded',
      evidenceRefs: [
        { kind: 'evaluation', id: evaluationId },
        { kind: 'evaluation_correction', id: correctionId },
        ...evidenceRefs,
      ],
      highRisk: false,
      pinnedVersions: currentEval.pinnedVersions,
      payload: {
        evaluationId,
        correctionId,
        previousTotalScore: currentEval.normalizedTotalScore,
        correctedTotalScore: recomputed.normalizedTotalScore,
        originalRawWeightedTotal: originalEval.rawWeightedTotal,
        changedDimensions,
      },
    })

    const nextStatus =
      recomputed.status === 'insufficient_evidence' ? 'insufficient_evidence' : 'corrected'

    const correction: EvaluationCorrection = {
      id: correctionId,
      evaluationId,
      projectId: cleanProjectId,
      idempotencyKey: idemKey,
      previousTotalScore: currentEval.normalizedTotalScore,
      correctedTotalScore: recomputed.normalizedTotalScore,
      previousStatus: currentEval.status,
      correctedStatus: nextStatus,
      changedDimensions,
      reason: redactSensitiveText(reason),
      actor,
      evidenceRefs,
      ledgerEventId,
      createdAt: ts,
    }

    repository.saveCorrection(correction)

    // Keep original `rawWeightedTotal` verbatim so reviewers can compare original vs corrected.
    const updatedEval: EvaluationRecord = {
      ...currentEval,
      status: nextStatus,
      rawWeightedTotal: originalEval.rawWeightedTotal,
      normalizedTotalScore: recomputed.normalizedTotalScore,
      evidenceCoveragePercent: recomputed.evidenceCoveragePercent,
      excludedDimensions: recomputed.excludedDimensions,
      scoreWithheldReason: recomputed.scoreWithheldReason,
      dimensions: recomputed.dimensions,
      scoringMode: 'human_calibrated',
      calibrationNote: redactSensitiveText(
        `Attributed correction ${correction.id} by ${actor.actorId}: ${reason}`,
      ),
    }
    repository.updateEvaluation(updatedEval)
    correctionIdempotencyKeys.set(scopedIdemKey, correction.id)

    return {
      correction,
      evaluation: hydrateEvaluation(cleanProjectId, updatedEval),
      originalEvaluation: originalEval,
      deduplicated: false,
    }
  }

  return {
    repository,
    seedDefaultRubrics,
    listRubrics,
    getRubric,
    createRubricDraft,
    updateRubricDraft,
    publishRubric,
    scoreAssignment,
    evaluateAssignment: scoreAssignment,
    listEvaluations,
    getEvaluation,
    getOriginalEvaluation,
    submitDispute,
    appendEvaluationCorrection,
  }
}

export type EvaluationsService = ReturnType<typeof createEvaluationsService>
