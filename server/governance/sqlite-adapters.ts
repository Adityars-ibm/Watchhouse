import type { DatabaseSync } from 'node:sqlite'
import {
  type CriticalGovernanceIncident,
  type EvaluationCorrection,
  type EvaluationDimensionScore,
  type EvaluationDispute,
  type EvaluationExcludedDimension,
  type EvaluationOutcomeVerification,
  type EvaluationRecord,
  type EvaluationRubric,
  type EvaluationRubricDimension,
  type EvaluationRubricStatus,
  type EvaluationStatus,
  type GovernanceControlKind,
  type GovernanceControlRecord,
  type GovernanceControlStatus,
  type GovernanceControlTargetKind,
  type GovernanceExportFormat,
  type GovernanceExportReceipt,
  type GovernanceVerificationStatus,
  type LedgerActor,
  type LedgerActorKind,
  type LedgerEvidenceRef,
  type LedgerPinnedVersions,
  type ViewerGrantScope,
  type ViewerGrantStatus,
} from '../../contracts/governance-v1.ts'
import type { RegistryRole } from '../../contracts/registry-v1.ts'
import type { EvaluationRepository } from '../evaluations/service.ts'
import { redactSensitiveValue, type GovernanceStore } from '../store/governance-store.ts'
import type {
  GovernanceControlStore,
  GovernanceExportStore,
  StoredViewerGrant,
  ViewerGrantStore,
} from './service.ts'

// ---------------------------------------------------------------------------
// ViewerGrantStore backed by SQLite `viewer_grants`
// ---------------------------------------------------------------------------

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

function rowToStoredGrant(row: ViewerGrantRow): StoredViewerGrant {
  return {
    id: row.id,
    projectId: row.project_id,
    label: row.label,
    tokenHash: row.token_hash,
    tokenPrefix: row.token_prefix,
    scopes: JSON.parse(row.scopes_json) as ViewerGrantScope[],
    status: row.status,
    issuedBy: row.issued_by,
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    revokedBy: row.revoked_by,
    revokeReason: row.revoke_reason,
    lastUsedAt: row.last_used_at,
    ...(row.idempotency_key !== null ? { idempotencyKey: row.idempotency_key } : {}),
  }
}

export function createSqliteViewerGrantStore(db: DatabaseSync): ViewerGrantStore {
  return {
    insert(record) {
      db.prepare(
        `INSERT INTO viewer_grants (
          id, project_id, label, token_hash, token_prefix, scopes_json,
          status, issued_by, issued_at, expires_at, revoked_at, revoked_by,
          revoke_reason, last_used_at, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        record.id,
        record.projectId,
        record.label,
        record.tokenHash,
        record.tokenPrefix,
        JSON.stringify(record.scopes),
        record.status,
        record.issuedBy,
        record.issuedAt,
        record.expiresAt,
        record.revokedAt,
        record.revokedBy,
        record.revokeReason,
        record.lastUsedAt,
        record.idempotencyKey ?? null,
      )
      return { ...record, scopes: [...record.scopes] }
    },

    getById(grantId) {
      const row = db
        .prepare('SELECT * FROM viewer_grants WHERE id = ?')
        .get(grantId) as ViewerGrantRow | undefined
      return row ? rowToStoredGrant(row) : null
    },

    getByTokenHash(tokenHash) {
      const row = db
        .prepare('SELECT * FROM viewer_grants WHERE token_hash = ?')
        .get(tokenHash) as ViewerGrantRow | undefined
      return row ? rowToStoredGrant(row) : null
    },

    findByIdempotencyKey(projectId, idempotencyKey) {
      const row = db
        .prepare('SELECT * FROM viewer_grants WHERE project_id = ? AND idempotency_key = ?')
        .get(projectId, idempotencyKey) as ViewerGrantRow | undefined
      return row ? rowToStoredGrant(row) : null
    },

    listByProject(projectId) {
      const rows = db
        .prepare('SELECT * FROM viewer_grants WHERE project_id = ? ORDER BY issued_at DESC, id DESC')
        .all(projectId) as ViewerGrantRow[]
      return rows.map(rowToStoredGrant)
    },

    updateStatus(grantId, patch) {
      const existing = db
        .prepare('SELECT * FROM viewer_grants WHERE id = ?')
        .get(grantId) as ViewerGrantRow | undefined
      if (!existing) return null

      const nextRevokedAt = patch.revokedAt !== undefined ? patch.revokedAt : existing.revoked_at
      const nextRevokedBy = patch.revokedBy !== undefined ? patch.revokedBy : existing.revoked_by
      const nextRevokeReason =
        patch.revokeReason !== undefined ? patch.revokeReason : existing.revoke_reason
      const nextLastUsedAt =
        patch.lastUsedAt !== undefined ? patch.lastUsedAt : existing.last_used_at

      db.prepare(
        `UPDATE viewer_grants
         SET status = ?,
             revoked_at = ?,
             revoked_by = ?,
             revoke_reason = ?,
             last_used_at = ?
         WHERE id = ?`,
      ).run(
        patch.status,
        nextRevokedAt,
        nextRevokedBy,
        nextRevokeReason,
        nextLastUsedAt,
        grantId,
      )

      const updated = db
        .prepare('SELECT * FROM viewer_grants WHERE id = ?')
        .get(grantId) as ViewerGrantRow
      return rowToStoredGrant(updated)
    },
  }
}

// ---------------------------------------------------------------------------
// Durable projections backed by SQLite `ledger_events` (zero schema changes)
// ---------------------------------------------------------------------------

type LedgerProjectionRow = {
  id: string
  project_id: string
  idempotency_key: string
  timestamp: string
  actor_id: string
  actor_kind: LedgerActorKind
  actor_display_name: string | null
  correlation_id: string | null
  action: string
  stated_rationale: string | null
  payload_json: string | null
}

function rowToActor(row: LedgerProjectionRow): LedgerActor {
  return row.actor_display_name !== null
    ? {
        actorId: row.actor_id,
        actorKind: row.actor_kind,
        displayName: row.actor_display_name,
      }
    : {
        actorId: row.actor_id,
        actorKind: row.actor_kind,
      }
}

type FailedControlOutcome = {
  status?: GovernanceControlStatus
  verificationStatus?: GovernanceVerificationStatus
}

const VALID_CONTROL_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'applied',
  'denied',
  'rolled_back',
])
const VALID_VERIFICATION_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'verified',
  'unverified',
  'failed',
])

function parseFailedControlOutcome(payloadJson: string | null): FailedControlOutcome {
  if (!payloadJson) return {}
  try {
    const parsed = JSON.parse(payloadJson) as Record<string, unknown>
    const out: FailedControlOutcome = {}
    if (typeof parsed.status === 'string' && VALID_CONTROL_STATUSES.has(parsed.status)) {
      out.status = parsed.status as GovernanceControlStatus
    }
    if (
      typeof parsed.verificationStatus === 'string' &&
      VALID_VERIFICATION_STATUSES.has(parsed.verificationStatus)
    ) {
      out.verificationStatus = parsed.verificationStatus as GovernanceVerificationStatus
    }
    return out
  } catch {
    return {}
  }
}

function projectControlRow(
  row: LedgerProjectionRow,
  failedOutcomes?: ReadonlyMap<string, FailedControlOutcome>,
): GovernanceControlRecord | null {
  if (!row.payload_json) return null
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(row.payload_json) as Record<string, unknown>
  } catch {
    return null
  }
  const kind = payload.controlKind as GovernanceControlKind | undefined
  const targetKind = payload.targetKind as GovernanceControlTargetKind | undefined
  const targetId = typeof payload.targetId === 'string' ? payload.targetId : ''
  const scope = typeof payload.scope === 'string' ? payload.scope : ''
  const impact = typeof payload.impact === 'string' ? payload.impact : ''
  if (!kind || !targetKind || !targetId) return null

  const rawIdempotencyKey = row.idempotency_key.startsWith('control:')
    ? row.idempotency_key.slice('control:'.length)
    : row.idempotency_key
  const failure = failedOutcomes?.get(`control-fail:${rawIdempotencyKey}`)
  const defaultStatus: GovernanceControlStatus = failure
    ? (failure.status ?? 'denied')
    : kind === 'rollback'
      ? 'rolled_back'
      : 'applied'
  const defaultVerification: GovernanceVerificationStatus = failure
    ? (failure.verificationStatus ?? 'unverified')
    : 'verified'

  return {
    id: `ctrl-${row.id}`,
    projectId: row.project_id,
    kind,
    targetKind,
    targetId,
    scope,
    impact,
    verificationStatus: defaultVerification,
    status: defaultStatus,
    actor: rowToActor(row),
    rationale: row.stated_rationale ?? '',
    correlationId: row.correlation_id,
    ledgerEventId: row.id,
    createdAt: row.timestamp,
  }
}

function loadFailedControlOutcomes(
  db: DatabaseSync,
  projectId: string,
): Map<string, FailedControlOutcome> {
  const rows = db
    .prepare(
      `SELECT idempotency_key, payload_json
       FROM ledger_events
       WHERE project_id = ? AND source = 'governance'
         AND idempotency_key LIKE 'control-fail:%'
         AND action LIKE 'governance.control.%.failed'`,
    )
    .all(projectId) as Array<{ idempotency_key: string; payload_json: string | null }>
  const out = new Map<string, FailedControlOutcome>()
  for (const r of rows) {
    out.set(r.idempotency_key, parseFailedControlOutcome(r.payload_json))
  }
  return out
}

export function createSqliteGovernanceControlStore(db: DatabaseSync): GovernanceControlStore {
  // Overlay stores the exact in-process record (adapter status/verificationStatus)
  // keyed by `projectId::idempotencyKey`, while `ledger_events` provides restart durability.
  const overlayByKey = new Map<string, GovernanceControlRecord>()
  const overlayByEventId = new Map<string, GovernanceControlRecord>()

  return {
    insert(record, idempotencyKey) {
      const copy: GovernanceControlRecord = { ...record, actor: { ...record.actor } }
      overlayByKey.set(`${record.projectId}::${idempotencyKey}`, copy)
      if (record.ledgerEventId) {
        overlayByEventId.set(record.ledgerEventId, copy)
      }
      return { ...copy, actor: { ...copy.actor } }
    },

    findByIdempotencyKey(projectId, idempotencyKey) {
      const cached = overlayByKey.get(`${projectId}::${idempotencyKey}`)
      if (cached) return { ...cached, actor: { ...cached.actor } }
      const ledgerKey = `control:${idempotencyKey}`
      const row = db
        .prepare(
          `SELECT id, project_id, idempotency_key, timestamp, actor_id, actor_kind,
                  actor_display_name, correlation_id, action, stated_rationale, payload_json
           FROM ledger_events
           WHERE project_id = ? AND source = 'governance' AND idempotency_key = ?
             AND action LIKE 'governance.control.%' AND action NOT LIKE '%.failed'
           LIMIT 1`,
        )
        .get(projectId, ledgerKey) as LedgerProjectionRow | undefined
      if (!row) return null
      const failRow = db
        .prepare(
          `SELECT idempotency_key, payload_json
           FROM ledger_events
           WHERE project_id = ? AND source = 'governance' AND idempotency_key = ?
             AND action LIKE 'governance.control.%.failed'
           LIMIT 1`,
        )
        .get(projectId, `control-fail:${idempotencyKey}`) as
        | { idempotency_key: string; payload_json: string | null }
        | undefined
      const failedOutcomes = failRow
        ? new Map([[failRow.idempotency_key, parseFailedControlOutcome(failRow.payload_json)]])
        : undefined
      return projectControlRow(row, failedOutcomes)
    },

    listByProject(projectId) {
      const failedOutcomes = loadFailedControlOutcomes(db, projectId)
      const rows = db
        .prepare(
          `SELECT id, project_id, idempotency_key, timestamp, actor_id, actor_kind,
                  actor_display_name, correlation_id, action, stated_rationale, payload_json
           FROM ledger_events
           WHERE project_id = ? AND source = 'governance'
             AND action LIKE 'governance.control.%' AND action NOT LIKE '%.failed'
           ORDER BY sequence DESC`,
        )
        .all(projectId) as LedgerProjectionRow[]

      const results: GovernanceControlRecord[] = []
      const seenEventIds = new Set<string>()
      for (const row of rows) {
        seenEventIds.add(row.id)
        const cached = overlayByEventId.get(row.id)
        if (cached) {
          results.push({ ...cached, actor: { ...cached.actor } })
          continue
        }
        const projected = projectControlRow(row, failedOutcomes)
        if (projected) results.push(projected)
      }
      for (const [eventId, rec] of overlayByEventId.entries()) {
        if (rec.projectId === projectId && !seenEventIds.has(eventId)) {
          results.push({ ...rec, actor: { ...rec.actor } })
        }
      }
      return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    },
  }
}

function projectExportRow(row: LedgerProjectionRow): GovernanceExportReceipt | null {
  if (!row.payload_json) return null
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(row.payload_json) as Record<string, unknown>
  } catch {
    return null
  }
  const exportId = typeof payload.exportId === 'string' ? payload.exportId : ''
  const format = payload.format as GovernanceExportFormat | undefined
  const mimeType = payload.mimeType as GovernanceExportReceipt['mimeType'] | undefined
  const fileName = typeof payload.fileName === 'string' ? payload.fileName : ''
  const sha256 = typeof payload.sha256 === 'string' ? payload.sha256 : ''
  if (!exportId || !format || !mimeType || !fileName || !sha256) return null

  return {
    exportId,
    projectId: row.project_id,
    format,
    mimeType,
    fileName,
    byteLength: typeof payload.byteLength === 'number' ? payload.byteLength : 0,
    sha256,
    includedEventCount:
      typeof payload.includedEventCount === 'number' ? payload.includedEventCount : 0,
    includedEvaluationCount:
      typeof payload.includedEvaluationCount === 'number' ? payload.includedEvaluationCount : 0,
    redacted: true,
    generatedBy: rowToActor(row),
    generatedAt: row.timestamp,
    ledgerEventId: row.id,
  }
}

export function createSqliteGovernanceExportStore(db: DatabaseSync): GovernanceExportStore {
  return {
    insert(receipt) {
      // Export receipts are already persisted atomically in `ledger_events` by
      // `GovernanceService.recordExport` right before calling `exportStore.insert`.
      return { ...receipt, generatedBy: { ...receipt.generatedBy } }
    },

    listByProject(projectId) {
      const rows = db
        .prepare(
          `SELECT id, project_id, idempotency_key, timestamp, actor_id, actor_kind,
                  actor_display_name, correlation_id, action, stated_rationale, payload_json
           FROM ledger_events
           WHERE project_id = ? AND source = 'governance' AND action = 'governance.export.generate'
           ORDER BY sequence DESC`,
        )
        .all(projectId) as LedgerProjectionRow[]

      const receipts: GovernanceExportReceipt[] = []
      for (const row of rows) {
        const projected = projectExportRow(row)
        if (projected) receipts.push(projected)
      }
      return receipts
    },
  }
}

// ---------------------------------------------------------------------------
// EvaluationRepository backed by SQLite `evaluation_rubrics`,
// `agent_evaluations`, and `evaluation_corrections`
// ---------------------------------------------------------------------------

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
  evaluated_at: string
  ledger_event_id: string | null
  idempotency_key: string | null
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
    excludedDimensions: JSON.parse(row.excluded_dimensions_json) as EvaluationExcludedDimension[],
    rawWeightedTotal: row.raw_weighted_total,
    normalizedTotalScore: row.normalized_total_score,
    scoreWithheldReason: row.score_withheld_reason,
    dimensions: JSON.parse(row.dimensions_json) as EvaluationDimensionScore[],
    criticalIncidents: JSON.parse(row.critical_incidents_json) as CriticalGovernanceIncident[],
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

export function createSqliteEvaluationRepository(
  db: DatabaseSync,
  governanceStore: GovernanceStore,
): EvaluationRepository {
  // Caches the pre-correction evaluation snapshot verbatim within a process.
  const originalSnapshots = new Map<string, EvaluationRecord>()

  const scopedKey = (projectId: string, id: string) => `${projectId}::${id}`

  return {
    saveRubric(rubric) {
      db.prepare(
        `INSERT INTO evaluation_rubrics (
          id, project_id, role, version, status, dimensions_json,
          min_evidence_weight_percent, require_verified_outcome,
          created_by, created_at, updated_at, approved_by, published_at, ledger_event_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          dimensions_json = excluded.dimensions_json,
          min_evidence_weight_percent = excluded.min_evidence_weight_percent,
          require_verified_outcome = excluded.require_verified_outcome,
          updated_at = excluded.updated_at,
          approved_by = excluded.approved_by,
          published_at = excluded.published_at,
          ledger_event_id = excluded.ledger_event_id
        WHERE evaluation_rubrics.project_id = excluded.project_id`,
      ).run(
        rubric.id,
        rubric.projectId,
        rubric.role,
        rubric.version,
        rubric.status,
        JSON.stringify(rubric.dimensions),
        rubric.minEvidenceWeightPercent,
        rubric.requireVerifiedOutcome ? 1 : 0,
        rubric.createdBy,
        rubric.createdAt,
        rubric.updatedAt,
        rubric.approvedBy,
        rubric.publishedAt,
        rubric.ledgerEventId,
      )
    },

    getRubric(projectId, rubricId) {
      return governanceStore.getRubric(projectId, rubricId)
    },

    listRubrics(projectId) {
      const rows = db
        .prepare(
          'SELECT * FROM evaluation_rubrics WHERE project_id = ? ORDER BY role ASC, version ASC',
        )
        .all(projectId) as EvaluationRubricRow[]
      return rows.map(rowToRubric)
    },

    saveEvaluation(record, replayKey) {
      const persisted = governanceStore.insertEvaluation({
        id: record.id,
        projectId: record.projectId,
        agentProfileId: record.agentProfileId,
        agentDisplayName: record.agentDisplayName,
        bindingId: record.bindingId,
        role: record.role,
        rubricId: record.rubricId,
        rubricVersion: record.rubricVersion,
        periodStart: record.periodStart,
        periodEnd: record.periodEnd,
        status: record.status,
        outcomeVerification: record.outcomeVerification,
        evidenceCoveragePercent: record.evidenceCoveragePercent,
        minRequiredCoveragePercent: record.minRequiredCoveragePercent,
        excludedDimensions: record.excludedDimensions,
        rawWeightedTotal: record.rawWeightedTotal,
        normalizedTotalScore: record.normalizedTotalScore,
        scoreWithheldReason: record.scoreWithheldReason,
        dimensions: record.dimensions,
        criticalIncidents: record.criticalIncidents,
        scoringMode: record.scoringMode,
        calibrationNote: record.calibrationNote,
        disputes: record.disputes,
        pinnedVersions: record.pinnedVersions,
        autoPermissionGrant: false,
        autoReviewerPromotion: false,
        autoPersonalityRewrite: false,
        visibility: 'owner_only',
        evaluatedAt: record.evaluatedAt,
        ledgerEventId: record.ledgerEventId,
        idempotencyKey: replayKey,
      })
      if (persisted.id !== record.id) {
        return
      }
      const pristineSnapshot = { ...persisted, disputes: [], corrections: [] }
      const key = scopedKey(persisted.projectId, persisted.id)
      if (!originalSnapshots.has(key)) {
        originalSnapshots.set(key, structuredClone(pristineSnapshot))
      }
      db.prepare(
        `UPDATE agent_evaluations
         SET original_snapshot_json = COALESCE(original_snapshot_json, ?)
         WHERE project_id = ? AND id = ?`,
      ).run(JSON.stringify(pristineSnapshot), persisted.projectId, persisted.id)
    },

    updateEvaluation(record) {
      const existing = this.getEvaluation(record.projectId, record.id)
      const originalSnapshotJson = existing ? JSON.stringify(existing) : null
      if (existing) {
        const key = scopedKey(record.projectId, record.id)
        if (!originalSnapshots.has(key)) {
          originalSnapshots.set(key, structuredClone(existing))
        }
      }
      const redactedDimensions = redactSensitiveValue(record.dimensions, 'dimensions').value
      const redactedWithheld =
        record.scoreWithheldReason !== null
          ? redactSensitiveValue(record.scoreWithheldReason, 'scoreWithheldReason').value
          : null
      const redactedCalibration =
        record.calibrationNote !== null
          ? redactSensitiveValue(record.calibrationNote, 'calibrationNote').value
          : null
      const redactedExcluded = redactSensitiveValue(
        record.excludedDimensions,
        'excludedDimensions',
      ).value

      db.prepare(
        `UPDATE agent_evaluations
         SET status = ?,
             evidence_coverage_percent = ?,
             excluded_dimensions_json = ?,
             normalized_total_score = ?,
             score_withheld_reason = ?,
             dimensions_json = ?,
             scoring_mode = ?,
             calibration_note = ?,
             original_snapshot_json = COALESCE(original_snapshot_json, ?)
         WHERE project_id = ? AND id = ?`,
      ).run(
        record.status,
        record.evidenceCoveragePercent,
        JSON.stringify(redactedExcluded),
        record.normalizedTotalScore,
        redactedWithheld,
        JSON.stringify(redactedDimensions),
        record.scoringMode,
        redactedCalibration,
        originalSnapshotJson,
        record.projectId,
        record.id,
      )
    },

    getEvaluation(projectId, evaluationId) {
      return governanceStore.getEvaluation(projectId, evaluationId)
    },

    getOriginalEvaluation(projectId, evaluationId) {
      const row = db
        .prepare(
          'SELECT original_snapshot_json FROM agent_evaluations WHERE project_id = ? AND id = ? LIMIT 1',
        )
        .get(projectId, evaluationId) as { original_snapshot_json: string | null } | undefined
      if (!row) return null
      if (row.original_snapshot_json) {
        try {
          const parsed = JSON.parse(row.original_snapshot_json) as EvaluationRecord
          return {
            ...parsed,
            corrections: [],
          }
        } catch {
          // Fall through to in-memory cache / current record if JSON is corrupted.
        }
      }

      const key = scopedKey(projectId, evaluationId)
      const cached = originalSnapshots.get(key)
      if (cached) return structuredClone(cached)

      return governanceStore.getEvaluation(projectId, evaluationId)
    },

    findEvaluationByReplayKey(projectId, replayKey) {
      const row = db
        .prepare(
          'SELECT * FROM agent_evaluations WHERE project_id = ? AND idempotency_key = ? LIMIT 1',
        )
        .get(projectId, replayKey) as AgentEvaluationRow | undefined
      if (!row) return null
      const corrections = governanceStore.listEvaluationCorrections(projectId, row.id)
      return rowToEvaluation(row, corrections)
    },

    listEvaluations(projectId) {
      return governanceStore.listEvaluations(projectId)
    },

    saveDispute(dispute) {
      governanceStore.appendEvaluationDispute(dispute.projectId, dispute.evaluationId, dispute)
    },

    listDisputes(projectId, evaluationId) {
      if (evaluationId) {
        return governanceStore.getEvaluation(projectId, evaluationId)?.disputes ?? []
      }
      const all: EvaluationDispute[] = []
      for (const ev of governanceStore.listEvaluations(projectId)) {
        all.push(...ev.disputes)
      }
      return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    },

    saveCorrection(correction) {
      governanceStore.appendEvaluationCorrection({
        id: correction.id,
        evaluationId: correction.evaluationId,
        projectId: correction.projectId,
        idempotencyKey: correction.idempotencyKey,
        previousTotalScore: correction.previousTotalScore,
        correctedTotalScore: correction.correctedTotalScore,
        previousStatus: correction.previousStatus,
        correctedStatus: correction.correctedStatus,
        changedDimensions: correction.changedDimensions,
        reason: correction.reason,
        actor: correction.actor,
        evidenceRefs: correction.evidenceRefs as LedgerEvidenceRef[],
        ledgerEventId: correction.ledgerEventId,
        createdAt: correction.createdAt,
      })
    },

    listCorrections(projectId, evaluationId) {
      return governanceStore.listEvaluationCorrections(projectId, evaluationId)
    },

    findPublishedRubricByIdempotencyKey(projectId, rubricId, idempotencyKey) {
      const rubric = this.getRubric(projectId, rubricId)
      if (!rubric) return null
      const ledgerKey = `rubric-publish:${projectId}:${rubricId}:v${rubric.version}:${idempotencyKey}`
      const row = db
        .prepare(
          `SELECT id FROM ledger_events
           WHERE project_id = ? AND source = 'evaluations' AND action = 'rubric.published'
             AND idempotency_key = ?
           LIMIT 1`,
        )
        .get(projectId, ledgerKey) as { id: string } | undefined
      return row ? rubric : null
    },

    findDisputeByIdempotencyKey(projectId, evaluationId, idempotencyKey) {
      const ledgerKey = `eval-dispute:${projectId}:${evaluationId}:${idempotencyKey}`
      const row = db
        .prepare(
          `SELECT payload_json FROM ledger_events
           WHERE project_id = ? AND source = 'evaluations' AND action = 'evaluation.disputed'
             AND idempotency_key = ?
           LIMIT 1`,
        )
        .get(projectId, ledgerKey) as { payload_json: string | null } | undefined
      if (!row?.payload_json) return null
      let disputeId = ''
      try {
        const parsed = JSON.parse(row.payload_json) as { disputeId?: unknown }
        if (typeof parsed.disputeId === 'string') disputeId = parsed.disputeId
      } catch {
        return null
      }
      if (!disputeId) return null
      const disputes = this.listDisputes(projectId, evaluationId)
      return disputes.find((d) => d.id === disputeId) ?? null
    },

    findCorrectionByIdempotencyKey(projectId, evaluationId, idempotencyKey) {
      const row = db
        .prepare(
          `SELECT id FROM evaluation_corrections
           WHERE project_id = ? AND evaluation_id = ? AND idempotency_key = ?
           LIMIT 1`,
        )
        .get(projectId, evaluationId, idempotencyKey) as { id: string } | undefined
      if (!row) return null
      const corrections = governanceStore.listEvaluationCorrections(projectId, evaluationId)
      return corrections.find((c) => c.id === row.id) ?? null
    },
  }
}
