import type { DatabaseSync } from 'node:sqlite'
import type {
  InboxDecisionReceipt,
  OwnerInboxRequest,
} from '../../contracts/inbox-v1.ts'
import type {
  DriftConflict,
  MemoryRecord,
  OnboardingReport,
} from '../../contracts/memory-v1.ts'

export type MemoryIdempotencyRecord = {
  idempotencyKey: string
  operation: string
  payloadHash: string
  responseJson: string
  createdAt: string
}

export type StoredInboxReceipt = InboxDecisionReceipt & {
  payloadHash: string
}

export type MemoryInboxStoreOptions = {
  db: DatabaseSync
  transaction: <T>(fn: () => T) => T
  clock?: () => number
}

export type MemoryInboxStore = {
  transaction<T>(fn: () => T): T
  // Memory records
  getIndexRebuiltAt(): string
  setIndexRebuiltAt(iso: string): void
  upsertMemoryRecord(record: MemoryRecord): void
  getMemoryRecord(id: string): MemoryRecord | null
  listMemoryRecords(): MemoryRecord[]
  replaceSearchIndex(
    entries: Array<{
      recordId: string
      projectId: string | null
      layer: MemoryRecord['layer']
      searchableText: string
    }>,
    rebuiltAt: string,
  ): void
  searchIndex(query: string): Set<string>
  // Memory idempotency
  getMemoryIdempotency(key: string): MemoryIdempotencyRecord | null
  saveMemoryIdempotency(
    key: string,
    operation: string,
    payloadHash: string,
    response: unknown,
  ): void
  // Drift conflicts
  upsertDriftConflict(conflict: DriftConflict): void
  getDriftConflict(id: string): DriftConflict | null
  listDriftConflicts(projectId?: string): DriftConflict[]
  // Onboarding reports
  upsertOnboardingReport(report: OnboardingReport): void
  listOnboardingReports(projectId?: string): OnboardingReport[]
  // Inbox requests
  upsertInboxRequest(request: OwnerInboxRequest, dedupeKey?: string | null): void
  getInboxRequest(id: string): OwnerInboxRequest | null
  getInboxRequestByDedupeKey(dedupeKey: string): OwnerInboxRequest | null
  listInboxRequests(): OwnerInboxRequest[]
  // Inbox receipts
  saveInboxReceipt(receipt: StoredInboxReceipt): void
  getInboxReceiptByKey(idempotencyKey: string): StoredInboxReceipt | null
  getLatestResolvedReceiptForRequest(requestId: string): StoredInboxReceipt | null
  listInboxReceipts(): InboxDecisionReceipt[]
}

type MemoryRecordRow = {
  id: string
  layer: MemoryRecord['layer']
  kind: MemoryRecord['kind']
  project_id: string | null
  binding_id: string | null
  assignment_id: string | null
  title: string
  summary: string
  confidence: MemoryRecord['confidence']
  trust_status: MemoryRecord['trustStatus']
  policy_write_blocked: number
  sources_json: string
  verified_progress_json: string
  failed_options_json: string
  open_questions_json: string
  next_check: string | null
  supersedes_id: string | null
  superseded_by_id: string | null
  created_at: string
  expires_at: string | null
  reviewed_by: string | null
  reviewed_at: string | null
}

type DriftRow = {
  id: string
  project_id: string
  title: string
  summary: string
  observed_code_ref_json: string
  approved_spec_ref_json: string
  status: DriftConflict['status']
  detected_at: string
}

type OnboardingRow = {
  project_id: string
  scanned_at: string
  read_only: number
  architecture_summary_json: string
  dependencies_json: string
  test_entry_points_json: string
  risks_json: string
  unverified_inferences_json: string
}

type InboxRequestRow = {
  id: string
  dedupe_key: string | null
  project_id: string
  project_name: string
  priority: OwnerInboxRequest['priority']
  risk_category: OwnerInboxRequest['riskCategory']
  status: OwnerInboxRequest['status']
  title: string
  what_is_blocked: string
  what_was_tried_json: string
  parallel_work_continuing_json: string
  exact_decision: string
  options_json: string
  effort_estimate: string
  deadline_at: string
  expired: number
  pre_authorized_reversible_fallback: string | null
  fallback_owner: string | null
  revisit_at: string | null
  secure_provider_url: string | null
  verification_json: string
  linked_run_ids_json: string
  escalated: number
  created_at: string
  updated_at: string
}

type InboxReceiptRow = {
  receipt_id: string
  request_id: string
  idempotency_key: string
  payload_hash: string
  option_id: string
  actor: string
  verified: number
  resume_dispatched: number
  resume_command_id: string | null
  recorded_at: string
  summary: string
}

type MemoryIdemRow = {
  idempotency_key: string
  operation: string
  payload_hash: string
  response_json: string
  created_at: string
}

function rowToMemoryRecord(row: MemoryRecordRow): MemoryRecord {
  return {
    id: row.id,
    layer: row.layer,
    kind: row.kind,
    projectId: row.project_id,
    bindingId: row.binding_id,
    assignmentId: row.assignment_id,
    title: row.title,
    summary: row.summary,
    confidence: row.confidence,
    trustStatus: row.trust_status,
    policyWriteBlocked: row.policy_write_blocked === 1,
    sources: JSON.parse(row.sources_json) as MemoryRecord['sources'],
    verifiedProgress: JSON.parse(row.verified_progress_json) as string[],
    failedOptions: JSON.parse(row.failed_options_json) as string[],
    openQuestions: JSON.parse(row.open_questions_json) as string[],
    nextCheck: row.next_check,
    supersedesId: row.supersedes_id,
    supersededById: row.superseded_by_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
  }
}

function rowToDrift(row: DriftRow): DriftConflict {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    summary: row.summary,
    observedCodeRef: JSON.parse(row.observed_code_ref_json) as DriftConflict['observedCodeRef'],
    approvedSpecRef: JSON.parse(row.approved_spec_ref_json) as DriftConflict['approvedSpecRef'],
    status: row.status,
    detectedAt: row.detected_at,
  }
}

function rowToOnboarding(row: OnboardingRow): OnboardingReport {
  return {
    projectId: row.project_id,
    scannedAt: row.scanned_at,
    readOnly: true,
    architectureSummary: JSON.parse(row.architecture_summary_json) as string[],
    dependencies: JSON.parse(row.dependencies_json) as string[],
    testEntryPoints: JSON.parse(row.test_entry_points_json) as string[],
    risks: JSON.parse(row.risks_json) as string[],
    unverifiedInferences: JSON.parse(row.unverified_inferences_json) as string[],
  }
}

function rowToInboxRequest(row: InboxRequestRow): OwnerInboxRequest {
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    priority: row.priority,
    riskCategory: row.risk_category,
    status: row.status,
    isOwnerActionRequired: true,
    title: row.title,
    whatIsBlocked: row.what_is_blocked,
    whatWasTried: JSON.parse(row.what_was_tried_json) as string[],
    parallelWorkContinuing: JSON.parse(row.parallel_work_continuing_json) as string[],
    exactDecision: row.exact_decision,
    options: JSON.parse(row.options_json) as OwnerInboxRequest['options'],
    effortEstimate: row.effort_estimate,
    deadlineAt: row.deadline_at,
    expired: row.expired === 1,
    preAuthorizedReversibleFallback: row.pre_authorized_reversible_fallback,
    fallbackOwner: row.fallback_owner,
    revisitAt: row.revisit_at,
    secureProviderUrl: row.secure_provider_url,
    verification: JSON.parse(row.verification_json) as OwnerInboxRequest['verification'],
    linkedRunIds: JSON.parse(row.linked_run_ids_json) as string[],
    escalated: row.escalated === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToStoredReceipt(row: InboxReceiptRow): StoredInboxReceipt {
  return {
    receiptId: row.receipt_id,
    requestId: row.request_id,
    idempotencyKey: row.idempotency_key,
    payloadHash: row.payload_hash,
    optionId: row.option_id,
    actor: row.actor,
    verified: row.verified === 1,
    resumeDispatched: row.resume_dispatched === 1,
    resumeCommandId: row.resume_command_id,
    recordedAt: row.recorded_at,
    summary: row.summary,
  }
}

function stripReceiptHash(stored: StoredInboxReceipt): InboxDecisionReceipt {
  return {
    receiptId: stored.receiptId,
    requestId: stored.requestId,
    idempotencyKey: stored.idempotencyKey,
    optionId: stored.optionId,
    actor: stored.actor,
    verified: stored.verified,
    resumeDispatched: stored.resumeDispatched,
    resumeCommandId: stored.resumeCommandId,
    recordedAt: stored.recordedAt,
    summary: stored.summary,
  }
}

export function createMemoryInboxStore(options: MemoryInboxStoreOptions): MemoryInboxStore {
  const { db, transaction, clock = Date.now } = options

  const metaExists = db.prepare('SELECT id FROM memory_meta WHERE id = 1').get()
  if (!metaExists) {
    db.prepare(
      'INSERT INTO memory_meta (id, index_rebuilt_at) VALUES (1, ?)',
    ).run(new Date(clock()).toISOString())
  }

  return {
    transaction,

    getIndexRebuiltAt(): string {
      const row = db
        .prepare('SELECT index_rebuilt_at FROM memory_meta WHERE id = 1')
        .get() as { index_rebuilt_at: string } | undefined
      return row?.index_rebuilt_at ?? new Date(clock()).toISOString()
    },

    setIndexRebuiltAt(iso: string): void {
      db.prepare(
        `INSERT INTO memory_meta (id, index_rebuilt_at) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET index_rebuilt_at = excluded.index_rebuilt_at`,
      ).run(iso)
    },

    upsertMemoryRecord(record: MemoryRecord): void {
      db.prepare(
        `INSERT INTO memory_records (
          id, layer, kind, project_id, binding_id, assignment_id, title, summary,
          confidence, trust_status, policy_write_blocked, sources_json,
          verified_progress_json, failed_options_json, open_questions_json, next_check,
          supersedes_id, superseded_by_id, created_at, expires_at, reviewed_by, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          layer = excluded.layer,
          kind = excluded.kind,
          project_id = excluded.project_id,
          binding_id = excluded.binding_id,
          assignment_id = excluded.assignment_id,
          title = excluded.title,
          summary = excluded.summary,
          confidence = excluded.confidence,
          trust_status = excluded.trust_status,
          policy_write_blocked = excluded.policy_write_blocked,
          sources_json = excluded.sources_json,
          verified_progress_json = excluded.verified_progress_json,
          failed_options_json = excluded.failed_options_json,
          open_questions_json = excluded.open_questions_json,
          next_check = excluded.next_check,
          supersedes_id = excluded.supersedes_id,
          superseded_by_id = excluded.superseded_by_id,
          expires_at = excluded.expires_at,
          reviewed_by = excluded.reviewed_by,
          reviewed_at = excluded.reviewed_at`,
      ).run(
        record.id,
        record.layer,
        record.kind,
        record.projectId,
        record.bindingId,
        record.assignmentId,
        record.title,
        record.summary,
        record.confidence,
        record.trustStatus,
        record.policyWriteBlocked ? 1 : 0,
        JSON.stringify(record.sources),
        JSON.stringify(record.verifiedProgress),
        JSON.stringify(record.failedOptions),
        JSON.stringify(record.openQuestions),
        record.nextCheck,
        record.supersedesId,
        record.supersededById,
        record.createdAt,
        record.expiresAt,
        record.reviewedBy,
        record.reviewedAt,
      )
    },

    getMemoryRecord(id: string): MemoryRecord | null {
      const row = db
        .prepare('SELECT * FROM memory_records WHERE id = ?')
        .get(id) as MemoryRecordRow | undefined
      return row ? rowToMemoryRecord(row) : null
    },

    listMemoryRecords(): MemoryRecord[] {
      const rows = db
        .prepare('SELECT * FROM memory_records ORDER BY created_at DESC, id ASC')
        .all() as MemoryRecordRow[]
      return rows.map(rowToMemoryRecord)
    },

    replaceSearchIndex(entries, rebuiltAt): void {
      transaction(() => {
        db.exec('DELETE FROM memory_search_index;')
        const insert = db.prepare(
          `INSERT INTO memory_search_index (record_id, project_id, layer, searchable_text, rebuilt_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        for (const entry of entries) {
          insert.run(
            entry.recordId,
            entry.projectId,
            entry.layer,
            entry.searchableText.toLowerCase(),
            rebuiltAt,
          )
        }
        db.prepare(
          `INSERT INTO memory_meta (id, index_rebuilt_at) VALUES (1, ?)
           ON CONFLICT(id) DO UPDATE SET index_rebuilt_at = excluded.index_rebuilt_at`,
        ).run(rebuiltAt)
      })
    },

    searchIndex(query: string): Set<string> {
      const needle = `%${query.trim().toLowerCase()}%`
      const rows = db
        .prepare('SELECT record_id FROM memory_search_index WHERE searchable_text LIKE ?')
        .all(needle) as Array<{ record_id: string }>
      return new Set(rows.map((r) => r.record_id))
    },

    getMemoryIdempotency(key: string): MemoryIdempotencyRecord | null {
      const row = db
        .prepare('SELECT * FROM memory_idempotency WHERE idempotency_key = ?')
        .get(key) as MemoryIdemRow | undefined
      if (!row) return null
      return {
        idempotencyKey: row.idempotency_key,
        operation: row.operation,
        payloadHash: row.payload_hash,
        responseJson: row.response_json,
        createdAt: row.created_at,
      }
    },

    saveMemoryIdempotency(key, operation, payloadHash, response): void {
      db.prepare(
        `INSERT INTO memory_idempotency (idempotency_key, operation, payload_hash, response_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(key, operation, payloadHash, JSON.stringify(response), new Date(clock()).toISOString())
    },

    upsertDriftConflict(conflict: DriftConflict): void {
      db.prepare(
        `INSERT INTO drift_conflicts (
          id, project_id, title, summary, observed_code_ref_json, approved_spec_ref_json, status, detected_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          summary = excluded.summary,
          observed_code_ref_json = excluded.observed_code_ref_json,
          approved_spec_ref_json = excluded.approved_spec_ref_json,
          status = excluded.status`,
      ).run(
        conflict.id,
        conflict.projectId,
        conflict.title,
        conflict.summary,
        JSON.stringify(conflict.observedCodeRef),
        JSON.stringify(conflict.approvedSpecRef),
        conflict.status,
        conflict.detectedAt,
      )
    },

    getDriftConflict(id: string): DriftConflict | null {
      const row = db
        .prepare('SELECT * FROM drift_conflicts WHERE id = ?')
        .get(id) as DriftRow | undefined
      return row ? rowToDrift(row) : null
    },

    listDriftConflicts(projectId?: string): DriftConflict[] {
      const rows = projectId
        ? (db
            .prepare('SELECT * FROM drift_conflicts WHERE project_id = ? ORDER BY detected_at DESC')
            .all(projectId) as DriftRow[])
        : (db
            .prepare('SELECT * FROM drift_conflicts ORDER BY detected_at DESC')
            .all() as DriftRow[])
      return rows.map(rowToDrift)
    },

    upsertOnboardingReport(report: OnboardingReport): void {
      db.prepare(
        `INSERT INTO onboarding_reports (
          project_id, scanned_at, read_only, architecture_summary_json,
          dependencies_json, test_entry_points_json, risks_json, unverified_inferences_json
        ) VALUES (?, ?, 1, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          scanned_at = excluded.scanned_at,
          read_only = 1,
          architecture_summary_json = excluded.architecture_summary_json,
          dependencies_json = excluded.dependencies_json,
          test_entry_points_json = excluded.test_entry_points_json,
          risks_json = excluded.risks_json,
          unverified_inferences_json = excluded.unverified_inferences_json`,
      ).run(
        report.projectId,
        report.scannedAt,
        JSON.stringify(report.architectureSummary),
        JSON.stringify(report.dependencies),
        JSON.stringify(report.testEntryPoints),
        JSON.stringify(report.risks),
        JSON.stringify(report.unverifiedInferences),
      )
    },

    listOnboardingReports(projectId?: string): OnboardingReport[] {
      const rows = projectId
        ? (db
            .prepare('SELECT * FROM onboarding_reports WHERE project_id = ?')
            .all(projectId) as OnboardingRow[])
        : (db
            .prepare('SELECT * FROM onboarding_reports ORDER BY project_id ASC')
            .all() as OnboardingRow[])
      return rows.map(rowToOnboarding)
    },

    upsertInboxRequest(request: OwnerInboxRequest, dedupeKey: string | null = null): void {
      db.prepare(
        `INSERT INTO inbox_requests (
          id, dedupe_key, project_id, project_name, priority, risk_category, status,
          title, what_is_blocked, what_was_tried_json, parallel_work_continuing_json,
          exact_decision, options_json, effort_estimate, deadline_at, expired,
          pre_authorized_reversible_fallback, fallback_owner, revisit_at,
          secure_provider_url, verification_json, linked_run_ids_json, escalated,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          expired = excluded.expired,
          fallback_owner = excluded.fallback_owner,
          revisit_at = excluded.revisit_at,
          verification_json = excluded.verification_json,
          escalated = excluded.escalated,
          updated_at = excluded.updated_at`,
      ).run(
        request.id,
        dedupeKey,
        request.projectId,
        request.projectName,
        request.priority,
        request.riskCategory,
        request.status,
        request.title,
        request.whatIsBlocked,
        JSON.stringify(request.whatWasTried),
        JSON.stringify(request.parallelWorkContinuing),
        request.exactDecision,
        JSON.stringify(request.options),
        request.effortEstimate,
        request.deadlineAt,
        request.expired ? 1 : 0,
        request.preAuthorizedReversibleFallback,
        request.fallbackOwner,
        request.revisitAt,
        request.secureProviderUrl,
        JSON.stringify(request.verification),
        JSON.stringify(request.linkedRunIds),
        request.escalated ? 1 : 0,
        request.createdAt,
        request.updatedAt,
      )
    },

    getInboxRequest(id: string): OwnerInboxRequest | null {
      const row = db
        .prepare('SELECT * FROM inbox_requests WHERE id = ?')
        .get(id) as InboxRequestRow | undefined
      return row ? rowToInboxRequest(row) : null
    },

    getInboxRequestByDedupeKey(dedupeKey: string): OwnerInboxRequest | null {
      const row = db
        .prepare('SELECT * FROM inbox_requests WHERE dedupe_key = ?')
        .get(dedupeKey) as InboxRequestRow | undefined
      return row ? rowToInboxRequest(row) : null
    },

    listInboxRequests(): OwnerInboxRequest[] {
      const rows = db
        .prepare('SELECT * FROM inbox_requests ORDER BY created_at DESC, id ASC')
        .all() as InboxRequestRow[]
      return rows.map(rowToInboxRequest)
    },

    saveInboxReceipt(receipt: StoredInboxReceipt): void {
      db.prepare(
        `INSERT INTO inbox_decision_receipts (
          receipt_id, request_id, idempotency_key, payload_hash, option_id,
          actor, verified, resume_dispatched, resume_command_id, recorded_at, summary
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        receipt.receiptId,
        receipt.requestId,
        receipt.idempotencyKey,
        receipt.payloadHash,
        receipt.optionId,
        receipt.actor,
        receipt.verified ? 1 : 0,
        receipt.resumeDispatched ? 1 : 0,
        receipt.resumeCommandId,
        receipt.recordedAt,
        receipt.summary,
      )
    },

    getInboxReceiptByKey(idempotencyKey: string): StoredInboxReceipt | null {
      const row = db
        .prepare('SELECT * FROM inbox_decision_receipts WHERE idempotency_key = ?')
        .get(idempotencyKey) as InboxReceiptRow | undefined
      return row ? rowToStoredReceipt(row) : null
    },

    getLatestResolvedReceiptForRequest(requestId: string): StoredInboxReceipt | null {
      const row = db
        .prepare(
          `SELECT * FROM inbox_decision_receipts
           WHERE request_id = ? AND resume_dispatched = 1
           ORDER BY recorded_at DESC LIMIT 1`,
        )
        .get(requestId) as InboxReceiptRow | undefined
      return row ? rowToStoredReceipt(row) : null
    },

    listInboxReceipts(): InboxDecisionReceipt[] {
      const rows = db
        .prepare('SELECT * FROM inbox_decision_receipts ORDER BY recorded_at DESC')
        .all() as InboxReceiptRow[]
      return rows.map((row) => stripReceiptHash(rowToStoredReceipt(row)))
    },
  }
}
