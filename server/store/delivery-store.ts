import type { DatabaseSync } from 'node:sqlite'
import type {
  CheckStatus,
  DeliveryReceipt,
  DeliveryStage,
  DeliveryTraceRecord,
  MergeQueueStatus,
  PullRequestCandidate,
  ReviewVerdict,
} from '../../contracts/delivery-v1.ts'

export type DeliveryIdempotencyRecord = {
  idempotencyKey: string
  operation: string
  payloadHash: string
  responseJson: string
  createdAt: string
}

export type StoredPullRequest = Omit<PullRequestCandidate, 'verdicts'>

export type DeliveryStoreOptions = {
  db: DatabaseSync
  transaction: <T>(fn: () => T) => T
  clock?: () => number
}

export type DeliveryStore = {
  transaction<T>(fn: () => T): T
  insertTrace(trace: DeliveryTraceRecord): void
  updateTrace(trace: DeliveryTraceRecord): void
  rebindTraceChangeId?(oldChangeId: string, newChangeId: string, updatedAt: string): void
  getTrace(changeId: string): DeliveryTraceRecord | null
  getTraceByParentIssueId(parentIssueId: string): DeliveryTraceRecord | null
  listTraces(projectId?: string): DeliveryTraceRecord[]
  insertPr(pr: StoredPullRequest): void
  updatePr(pr: StoredPullRequest): void
  getPr(prId: string): StoredPullRequest | null
  listPrs(params?: { changeId?: string; projectId?: string }): StoredPullRequest[]
  insertVerdict(verdict: ReviewVerdict): void
  updateVerdict(verdict: ReviewVerdict): void
  listVerdictsByPr(prId: string): ReviewVerdict[]
  insertReceipt(receipt: DeliveryReceipt): void
  getReceipt(receiptId: string): DeliveryReceipt | null
  listReceipts(params?: { changeId?: string; projectId?: string }): DeliveryReceipt[]
  getIdempotency(key: string): DeliveryIdempotencyRecord | null
  saveIdempotency(
    key: string,
    operation: string,
    payloadHash: string,
    response: unknown,
  ): void
}

type TraceRow = {
  change_id: string
  project_id: string
  project_name: string
  title: string
  decision_id: string
  parent_issue_id: string
  parent_issue_open: number
  stage: DeliveryStage
  risk_tier: 'low' | 'medium' | 'high'
  autonomy_level: number
  spec_approved: number
  approved_spec_digest: string | null
  pr_ids_json: string
  implementation_prs_merged: number
  implementation_prs_total: number
  archive_commit_sha: string | null
  archived_once: number
  release_receipt_id: string | null
  rollback_receipt_id: string | null
  shadow_comparison_mode: number
  spec_drift_detected: number
  updated_at: string
}

type PrRow = {
  pr_id: string
  change_id: string
  project_id: string
  kind: 'spec' | 'implementation' | 'fast_path'
  title: string
  head_sha: string
  base_sha: string
  spec_digest: string
  policy_version: string
  ci_passed: number
  peer_review_check: CheckStatus
  required_approvals: number
  eligible_approval_count: number
  unresolved_blockers_json: string
  has_security_veto: number
  owner_decision_satisfied: number
  merge_queue_status: MergeQueueStatus
  stale_reason: string | null
  merged_commit_sha: string | null
  updated_at: string
}

type VerdictRow = {
  verdict_id: string
  pr_id: string
  reviewer_id: string
  role: ReviewVerdict['role']
  is_independent: number
  is_shadow: number
  is_contributor_or_alias: number
  verdict: ReviewVerdict['verdict']
  head_sha: string
  base_sha: string
  spec_digest: string
  policy_version: string
  scope_checked: string
  omissions_json: string
  eligible: number
  ineligibility_reason: string | null
  recorded_at: string
}

type ReceiptRow = {
  receipt_id: string
  change_id: string
  kind: DeliveryReceipt['kind']
  candidate_sha: string
  spec_digest: string
  actor: DeliveryReceipt['actor']
  summary: string
  recorded_at: string
}

type IdempotencyRow = {
  idempotency_key: string
  operation: string
  payload_hash: string
  response_json: string
  created_at: string
}

function mapTrace(row: TraceRow): DeliveryTraceRecord {
  return {
    changeId: row.change_id,
    projectId: row.project_id,
    projectName: row.project_name,
    title: row.title,
    decisionId: row.decision_id,
    parentIssueId: row.parent_issue_id,
    parentIssueOpen: row.parent_issue_open === 1,
    stage: row.stage,
    riskTier: row.risk_tier,
    autonomyLevel: row.autonomy_level as 0 | 1 | 2 | 3 | 4,
    specApproved: row.spec_approved === 1,
    approvedSpecDigest: row.approved_spec_digest,
    prIds: JSON.parse(row.pr_ids_json) as string[],
    implementationPrsMerged: row.implementation_prs_merged,
    implementationPrsTotal: row.implementation_prs_total,
    archiveCommitSha: row.archive_commit_sha,
    archivedOnce: row.archived_once === 1,
    releaseReceiptId: row.release_receipt_id,
    rollbackReceiptId: row.rollback_receipt_id,
    shadowComparisonMode: row.shadow_comparison_mode === 1,
    specDriftDetected: row.spec_drift_detected === 1,
    updatedAt: row.updated_at,
  }
}

function mapPr(row: PrRow): StoredPullRequest {
  return {
    prId: row.pr_id,
    changeId: row.change_id,
    projectId: row.project_id,
    kind: row.kind,
    title: row.title,
    headSha: row.head_sha,
    baseSha: row.base_sha,
    specDigest: row.spec_digest,
    policyVersion: row.policy_version,
    ciPassed: row.ci_passed === 1,
    peerReviewCheck: row.peer_review_check,
    requiredApprovals: (row.required_approvals === 1 ? 1 : 2) as 1 | 2,
    eligibleApprovalCount: row.eligible_approval_count,
    unresolvedBlockers: JSON.parse(row.unresolved_blockers_json) as string[],
    hasSecurityVeto: row.has_security_veto === 1,
    ownerDecisionSatisfied: row.owner_decision_satisfied === 1,
    mergeQueueStatus: row.merge_queue_status,
    staleReason: row.stale_reason,
    mergedCommitSha: row.merged_commit_sha,
    updatedAt: row.updated_at,
  }
}

function mapVerdict(row: VerdictRow): ReviewVerdict {
  return {
    verdictId: row.verdict_id,
    prId: row.pr_id,
    reviewerId: row.reviewer_id,
    role: row.role,
    isIndependent: row.is_independent === 1,
    isShadow: row.is_shadow === 1,
    isContributorOrAlias: row.is_contributor_or_alias === 1,
    verdict: row.verdict,
    headSha: row.head_sha,
    baseSha: row.base_sha,
    specDigest: row.spec_digest,
    policyVersion: row.policy_version,
    scopeChecked: row.scope_checked,
    omissions: JSON.parse(row.omissions_json) as string[],
    eligible: row.eligible === 1,
    ineligibilityReason: row.ineligibility_reason,
    recordedAt: row.recorded_at,
  }
}

function mapReceipt(row: ReceiptRow): DeliveryReceipt {
  return {
    receiptId: row.receipt_id,
    changeId: row.change_id,
    kind: row.kind,
    candidateSha: row.candidate_sha,
    specDigest: row.spec_digest,
    actor: row.actor,
    summary: row.summary,
    recordedAt: row.recorded_at,
  }
}

export function createDeliveryStore(options: DeliveryStoreOptions): DeliveryStore {
  const { db, transaction, clock = Date.now } = options

  const insertTraceStmt = db.prepare(`
    INSERT INTO delivery_traces (
      change_id, project_id, project_name, title, decision_id,
      parent_issue_id, parent_issue_open, stage, risk_tier, autonomy_level,
      spec_approved, approved_spec_digest, pr_ids_json,
      implementation_prs_merged, implementation_prs_total,
      archive_commit_sha, archived_once, release_receipt_id, rollback_receipt_id,
      shadow_comparison_mode, spec_drift_detected, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const updateTraceStmt = db.prepare(`
    UPDATE delivery_traces SET
      project_id = ?, project_name = ?, title = ?, decision_id = ?,
      parent_issue_id = ?, parent_issue_open = ?, stage = ?, risk_tier = ?,
      autonomy_level = ?, spec_approved = ?, approved_spec_digest = ?,
      pr_ids_json = ?, implementation_prs_merged = ?, implementation_prs_total = ?,
      archive_commit_sha = ?, archived_once = ?, release_receipt_id = ?,
      rollback_receipt_id = ?, shadow_comparison_mode = ?, spec_drift_detected = ?,
      updated_at = ?
    WHERE change_id = ?
  `)

  const getTraceStmt = db.prepare('SELECT * FROM delivery_traces WHERE change_id = ?')
  const getTraceByParentStmt = db.prepare(
    'SELECT * FROM delivery_traces WHERE parent_issue_id = ?',
  )
  const listTracesAllStmt = db.prepare(
    'SELECT * FROM delivery_traces ORDER BY updated_at DESC, change_id ASC',
  )
  const listTracesByProjectStmt = db.prepare(
    'SELECT * FROM delivery_traces WHERE project_id = ? ORDER BY updated_at DESC, change_id ASC',
  )

  const insertPrStmt = db.prepare(`
    INSERT INTO delivery_prs (
      pr_id, change_id, project_id, kind, title,
      head_sha, base_sha, spec_digest, policy_version,
      ci_passed, peer_review_check, required_approvals, eligible_approval_count,
      unresolved_blockers_json, has_security_veto, owner_decision_satisfied,
      merge_queue_status, stale_reason, merged_commit_sha, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const updatePrStmt = db.prepare(`
    UPDATE delivery_prs SET
      change_id = ?, project_id = ?, kind = ?, title = ?,
      head_sha = ?, base_sha = ?, spec_digest = ?, policy_version = ?,
      ci_passed = ?, peer_review_check = ?, required_approvals = ?,
      eligible_approval_count = ?, unresolved_blockers_json = ?,
      has_security_veto = ?, owner_decision_satisfied = ?,
      merge_queue_status = ?, stale_reason = ?, merged_commit_sha = ?, updated_at = ?
    WHERE pr_id = ?
  `)

  const getPrStmt = db.prepare('SELECT * FROM delivery_prs WHERE pr_id = ?')
  const listPrsAllStmt = db.prepare(
    'SELECT * FROM delivery_prs ORDER BY updated_at DESC, pr_id ASC',
  )
  const listPrsByChangeStmt = db.prepare(
    'SELECT * FROM delivery_prs WHERE change_id = ? ORDER BY updated_at DESC, pr_id ASC',
  )
  const listPrsByProjectStmt = db.prepare(
    'SELECT * FROM delivery_prs WHERE project_id = ? ORDER BY updated_at DESC, pr_id ASC',
  )

  const insertVerdictStmt = db.prepare(`
    INSERT INTO delivery_verdicts (
      verdict_id, pr_id, reviewer_id, role, is_independent, is_shadow,
      is_contributor_or_alias, verdict, head_sha, base_sha, spec_digest,
      policy_version, scope_checked, omissions_json, eligible,
      ineligibility_reason, recorded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const updateVerdictStmt = db.prepare(`
    UPDATE delivery_verdicts SET
      eligible = ?, ineligibility_reason = ?
    WHERE verdict_id = ?
  `)

  const listVerdictsByPrStmt = db.prepare(
    'SELECT * FROM delivery_verdicts WHERE pr_id = ? ORDER BY recorded_at ASC, verdict_id ASC',
  )

  const insertReceiptStmt = db.prepare(`
    INSERT INTO delivery_receipts (
      receipt_id, change_id, kind, candidate_sha, spec_digest, actor, summary, recorded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const getReceiptStmt = db.prepare('SELECT * FROM delivery_receipts WHERE receipt_id = ?')
  const listReceiptsAllStmt = db.prepare(
    'SELECT * FROM delivery_receipts ORDER BY recorded_at DESC, receipt_id DESC',
  )
  const listReceiptsByChangeStmt = db.prepare(
    'SELECT * FROM delivery_receipts WHERE change_id = ? ORDER BY recorded_at DESC, receipt_id DESC',
  )
  const listReceiptsByProjectStmt = db.prepare(`
    SELECT r.* FROM delivery_receipts r
    INNER JOIN delivery_traces t ON t.change_id = r.change_id
    WHERE t.project_id = ?
    ORDER BY r.recorded_at DESC, r.receipt_id DESC
  `)

  const getIdempStmt = db.prepare('SELECT * FROM delivery_idempotency WHERE idempotency_key = ?')
  const saveIdempStmt = db.prepare(`
    INSERT OR REPLACE INTO delivery_idempotency (
      idempotency_key, operation, payload_hash, response_json, created_at
    ) VALUES (?, ?, ?, ?, ?)
  `)

  return {
    transaction,
    insertTrace(trace) {
      insertTraceStmt.run(
        trace.changeId,
        trace.projectId,
        trace.projectName,
        trace.title,
        trace.decisionId,
        trace.parentIssueId,
        trace.parentIssueOpen ? 1 : 0,
        trace.stage,
        trace.riskTier,
        trace.autonomyLevel,
        trace.specApproved ? 1 : 0,
        trace.approvedSpecDigest,
        JSON.stringify(trace.prIds),
        trace.implementationPrsMerged,
        trace.implementationPrsTotal,
        trace.archiveCommitSha,
        trace.archivedOnce ? 1 : 0,
        trace.releaseReceiptId,
        trace.rollbackReceiptId,
        trace.shadowComparisonMode ? 1 : 0,
        trace.specDriftDetected ? 1 : 0,
        trace.updatedAt,
      )
    },
    updateTrace(trace) {
      updateTraceStmt.run(
        trace.projectId,
        trace.projectName,
        trace.title,
        trace.decisionId,
        trace.parentIssueId,
        trace.parentIssueOpen ? 1 : 0,
        trace.stage,
        trace.riskTier,
        trace.autonomyLevel,
        trace.specApproved ? 1 : 0,
        trace.approvedSpecDigest,
        JSON.stringify(trace.prIds),
        trace.implementationPrsMerged,
        trace.implementationPrsTotal,
        trace.archiveCommitSha,
        trace.archivedOnce ? 1 : 0,
        trace.releaseReceiptId,
        trace.rollbackReceiptId,
        trace.shadowComparisonMode ? 1 : 0,
        trace.specDriftDetected ? 1 : 0,
        trace.updatedAt,
        trace.changeId,
      )
    },
    getTrace(changeId) {
      const row = getTraceStmt.get(changeId) as TraceRow | undefined
      return row ? mapTrace(row) : null
    },
    rebindTraceChangeId(oldChangeId, newChangeId, updatedAt) {
      transaction(() => {
        db.prepare('UPDATE delivery_traces SET change_id = ?, updated_at = ? WHERE change_id = ?').run(
          newChangeId,
          updatedAt,
          oldChangeId,
        )
        db.prepare('UPDATE delivery_prs SET change_id = ? WHERE change_id = ?').run(
          newChangeId,
          oldChangeId,
        )
        db.prepare('UPDATE delivery_receipts SET change_id = ? WHERE change_id = ?').run(
          newChangeId,
          oldChangeId,
        )
      })
    },
    getTraceByParentIssueId(parentIssueId) {
      const row = getTraceByParentStmt.get(parentIssueId) as TraceRow | undefined
      return row ? mapTrace(row) : null
    },
    listTraces(projectId) {
      const rows = (
        projectId ? listTracesByProjectStmt.all(projectId) : listTracesAllStmt.all()
      ) as TraceRow[]
      return rows.map(mapTrace)
    },
    insertPr(pr) {
      insertPrStmt.run(
        pr.prId,
        pr.changeId,
        pr.projectId,
        pr.kind,
        pr.title,
        pr.headSha,
        pr.baseSha,
        pr.specDigest,
        pr.policyVersion,
        pr.ciPassed ? 1 : 0,
        pr.peerReviewCheck,
        pr.requiredApprovals,
        pr.eligibleApprovalCount,
        JSON.stringify(pr.unresolvedBlockers),
        pr.hasSecurityVeto ? 1 : 0,
        pr.ownerDecisionSatisfied ? 1 : 0,
        pr.mergeQueueStatus,
        pr.staleReason,
        pr.mergedCommitSha,
        pr.updatedAt,
      )
    },
    updatePr(pr) {
      updatePrStmt.run(
        pr.changeId,
        pr.projectId,
        pr.kind,
        pr.title,
        pr.headSha,
        pr.baseSha,
        pr.specDigest,
        pr.policyVersion,
        pr.ciPassed ? 1 : 0,
        pr.peerReviewCheck,
        pr.requiredApprovals,
        pr.eligibleApprovalCount,
        JSON.stringify(pr.unresolvedBlockers),
        pr.hasSecurityVeto ? 1 : 0,
        pr.ownerDecisionSatisfied ? 1 : 0,
        pr.mergeQueueStatus,
        pr.staleReason,
        pr.mergedCommitSha,
        pr.updatedAt,
        pr.prId,
      )
    },
    getPr(prId) {
      const row = getPrStmt.get(prId) as PrRow | undefined
      return row ? mapPr(row) : null
    },
    listPrs(params) {
      let rows: PrRow[]
      if (params?.changeId) {
        rows = listPrsByChangeStmt.all(params.changeId) as PrRow[]
      } else if (params?.projectId) {
        rows = listPrsByProjectStmt.all(params.projectId) as PrRow[]
      } else {
        rows = listPrsAllStmt.all() as PrRow[]
      }
      return rows.map(mapPr)
    },
    insertVerdict(verdict) {
      insertVerdictStmt.run(
        verdict.verdictId,
        verdict.prId,
        verdict.reviewerId,
        verdict.role,
        verdict.isIndependent ? 1 : 0,
        verdict.isShadow ? 1 : 0,
        verdict.isContributorOrAlias ? 1 : 0,
        verdict.verdict,
        verdict.headSha,
        verdict.baseSha,
        verdict.specDigest,
        verdict.policyVersion,
        verdict.scopeChecked,
        JSON.stringify(verdict.omissions),
        verdict.eligible ? 1 : 0,
        verdict.ineligibilityReason,
        verdict.recordedAt,
      )
    },
    updateVerdict(verdict) {
      updateVerdictStmt.run(
        verdict.eligible ? 1 : 0,
        verdict.ineligibilityReason,
        verdict.verdictId,
      )
    },
    listVerdictsByPr(prId) {
      const rows = listVerdictsByPrStmt.all(prId) as VerdictRow[]
      return rows.map(mapVerdict)
    },
    insertReceipt(receipt) {
      insertReceiptStmt.run(
        receipt.receiptId,
        receipt.changeId,
        receipt.kind,
        receipt.candidateSha,
        receipt.specDigest,
        receipt.actor,
        receipt.summary,
        receipt.recordedAt,
      )
    },
    getReceipt(receiptId) {
      const row = getReceiptStmt.get(receiptId) as ReceiptRow | undefined
      return row ? mapReceipt(row) : null
    },
    listReceipts(params) {
      let rows: ReceiptRow[]
      if (params?.changeId) {
        rows = listReceiptsByChangeStmt.all(params.changeId) as ReceiptRow[]
      } else if (params?.projectId) {
        rows = listReceiptsByProjectStmt.all(params.projectId) as ReceiptRow[]
      } else {
        rows = listReceiptsAllStmt.all() as ReceiptRow[]
      }
      return rows.map(mapReceipt)
    },
    getIdempotency(key) {
      const row = getIdempStmt.get(key) as IdempotencyRow | undefined
      if (!row) return null
      return {
        idempotencyKey: row.idempotency_key,
        operation: row.operation,
        payloadHash: row.payload_hash,
        responseJson: row.response_json,
        createdAt: row.created_at,
      }
    },
    saveIdempotency(key, operation, payloadHash, response) {
      saveIdempStmt.run(
        key,
        operation,
        payloadHash,
        JSON.stringify(response),
        new Date(clock()).toISOString(),
      )
    },
  }
}
