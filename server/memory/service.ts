import { randomUUID } from 'node:crypto'
import type {
  CreateHandoffRequest,
  DriftConflict,
  MemoryRecord,
  MemorySnapshot,
  OnboardingReport,
  PromoteMemoryRequest,
  RecallBundle,
} from '../../contracts/memory-v1.ts'
import { hashRequestPayload } from '../registry/validation.ts'
import { sanitizeSummary } from '../runs/validation.ts'
import type { MemoryInboxStore } from '../store/memory-inbox-store.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import {
  MemoryConflictError,
  MemoryForbiddenError,
  MemoryNotFoundError,
  MemoryPolicyError,
} from './validation.ts'

export const DEFAULT_PRIVATE_NOTE_TTL_MS = 30 * 86_400_000

export type RebuildIndexResult = {
  rebuiltAt: string
  indexedCount: number
  excludedCount: number
}

export type MemoryServiceOptions = {
  registryStore: RegistryStore
  store: MemoryInboxStore
  clock?: () => number
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean
}

export type MemoryService = {
  getSnapshot(params?: {
    projectId?: string | null
    query?: string | null
    bindingId?: string | null
    ownerId?: string
  }): MemorySnapshot
  listAgentPrivateNotes(params: {
    projectId: string
    bindingId: string
    ownerId?: string
    limit?: number
  }): MemoryRecord[]
  recall(params: {
    projectId: string
    query?: string | null
    ownerId?: string
  }): RecallBundle
  createHandoff(request: CreateHandoffRequest, ownerId?: string): MemoryRecord
  promoteRecord(
    recordId: string,
    request: PromoteMemoryRequest,
    ownerId?: string,
  ): MemoryRecord
  rebuildIndex(): RebuildIndexResult
  // Internal / ingestion helpers (also used by tests and supervisors)
  recordPrivateNote(input: {
    id?: string
    projectId: string
    bindingId?: string | null
    assignmentId?: string | null
    title: string
    summary: string
    kind?: 'note' | 'research_evidence'
    sources?: MemoryRecord['sources']
    ttlMs?: number
    ownerId?: string
  }): MemoryRecord
  recordDecision(input: {
    id?: string
    projectId: string
    bindingId?: string | null
    title: string
    summary: string
    confidence?: MemoryRecord['confidence']
    failedOptions?: string[]
    sources?: MemoryRecord['sources']
    supersedesId?: string | null
    reviewerId?: string
  }): MemoryRecord
  recordDriftConflict(
    input: Omit<DriftConflict, 'id' | 'detectedAt' | 'status'> & {
      id?: string
      status?: DriftConflict['status']
      ownerId?: string
    },
  ): DriftConflict
  resolveDriftConflict(conflictId: string, ownerId?: string): DriftConflict
  saveOnboardingReport(report: Omit<OnboardingReport, 'readOnly' | 'scannedAt'> & { scannedAt?: string }): OnboardingReport
}

function isExpiredAt(record: MemoryRecord, nowMs: number): boolean {
  if (record.trustStatus === 'expired') return true
  if (record.expiresAt === null) return false
  return Date.parse(record.expiresAt) <= nowMs
}

function matchesQuery(record: MemoryRecord, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const haystack = [
    record.title,
    record.summary,
    ...record.verifiedProgress,
    ...record.failedOptions,
    ...record.openQuestions,
    record.nextCheck ?? '',
  ]
    .join(' ')
    .toLowerCase()
  return haystack.includes(q)
}

function buildSearchText(record: MemoryRecord): string {
  return [
    record.title,
    record.summary,
    ...record.verifiedProgress,
    ...record.failedOptions,
    ...record.openQuestions,
    record.nextCheck ?? '',
  ]
    .join(' ')
    .trim()
}

export function createMemoryService(options: MemoryServiceOptions): MemoryService {
  const {
    registryStore,
    store,
    clock = Date.now,
    isOwnerAuthorizedForProject = () => true,
  } = options

  function ensureProjectAccess(ownerId: string, projectId: string): void {
    if (!isOwnerAuthorizedForProject(ownerId, projectId)) {
      throw new MemoryForbiddenError('Owner is not authorized for project')
    }
  }

  function getAuthorizedProjectMap(ownerId: string): Map<string, { id: string; name: string }> {
    const regSnap = registryStore.getSnapshot([])
    const map = new Map<string, { id: string; name: string }>()
    for (const p of regSnap.projects) {
      if (isOwnerAuthorizedForProject(ownerId, p.id)) {
        map.set(p.id, { id: p.id, name: p.name })
      }
    }
    return map
  }

  function sweepExpiredRecords(nowMs: number): MemoryRecord[] {
    const all = store.listMemoryRecords()
    const out: MemoryRecord[] = []
    for (const record of all) {
      if (record.trustStatus !== 'expired' && isExpiredAt(record, nowMs)) {
        const updated: MemoryRecord = { ...record, trustStatus: 'expired' }
        store.upsertMemoryRecord(updated)
        out.push(updated)
      } else {
        out.push(record)
      }
    }
    return out
  }

  function getSnapshot(params?: {
    projectId?: string | null
    query?: string | null
    bindingId?: string | null
    ownerId?: string
  }): MemorySnapshot {
    const ownerId = params?.ownerId ?? 'local-owner'
    const projectId = params?.projectId?.trim() || null
    const bindingId = params?.bindingId?.trim() || null
    const query = params?.query?.trim() || ''
    const nowMs = clock()
    const authorizedProjects = getAuthorizedProjectMap(ownerId)

    if (projectId && !authorizedProjects.has(projectId)) {
      // Revoked or unauthorized project: omit/reject without leaking data.
      throw new MemoryForbiddenError('Project access denied or revoked')
    }

    const allRecords = sweepExpiredRecords(nowMs)
    const indexedIds = query ? store.searchIndex(query) : null
    const matchesSearch = (record: MemoryRecord): boolean => {
      if (!query) return true
      if (indexedIds && indexedIds.has(record.id)) return true
      return matchesQuery(record, query)
    }
    const visibleRecords = allRecords.filter((record) => {
      // Expired private notes drop automatically.
      if (isExpiredAt(record, nowMs)) return false
      if (bindingId && record.bindingId !== bindingId) {
        return false
      }
      if (record.layer === 'org_lesson') {
        return matchesSearch(record)
      }
      if (!record.projectId || !authorizedProjects.has(record.projectId)) {
        return false
      }
      if (projectId && record.projectId !== projectId) {
        return false
      }
      return matchesSearch(record)
    })

    const driftConflicts = store
      .listDriftConflicts(projectId ?? undefined)
      .filter((conflict) => authorizedProjects.has(conflict.projectId))

    const onboardingReports = store
      .listOnboardingReports(projectId ?? undefined)
      .filter((report) => authorizedProjects.has(report.projectId))

    return {
      schemaVersion: 1,
      source: 'live',
      snapshotAt: new Date(nowMs).toISOString(),
      indexRebuiltAt: store.getIndexRebuiltAt(),
      projects: Array.from(authorizedProjects.values()),
      records: visibleRecords,
      driftConflicts,
      onboardingReports,
    }
  }

  function listAgentPrivateNotes(params: {
    projectId: string
    bindingId: string
    ownerId?: string
    limit?: number
  }): MemoryRecord[] {
    const ownerId = params.ownerId ?? 'local-owner'
    ensureProjectAccess(ownerId, params.projectId)
    const bindingId = params.bindingId.trim()
    if (!bindingId) return []
    const limit = params.limit === undefined ? 5 : Math.max(0, Math.trunc(params.limit))
    if (limit === 0) return []
    const nowMs = clock()
    const allRecords = sweepExpiredRecords(nowMs)
    return allRecords
      .filter(
        (record) =>
          record.layer === 'private_note' &&
          !isExpiredAt(record, nowMs) &&
          record.projectId === params.projectId &&
          record.bindingId === bindingId,
      )
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
  }

  function recall(params: {
    projectId: string
    query?: string | null
    ownerId?: string
  }): RecallBundle {
    const ownerId = params.ownerId ?? 'local-owner'
    const query = params.query?.trim() || ''
    ensureProjectAccess(ownerId, params.projectId)

    const nowMs = clock()
    const allRecords = sweepExpiredRecords(nowMs)
    const indexedIds = query ? store.searchIndex(query) : null

    const isEligible = (r: MemoryRecord): boolean => {
      if (r.layer === 'private_note') return false
      if (r.trustStatus !== 'reviewed') return false
      if (r.policyWriteBlocked) return false
      if (isExpiredAt(r, nowMs)) return false
      if (!query) return true
      if (indexedIds && indexedIds.has(r.id)) return true
      return matchesQuery(r, query)
    }

    const projectRecords = allRecords.filter(
      (r) => r.projectId === params.projectId && isEligible(r),
    )

    const handoffs = projectRecords.filter(
      (r) => r.layer === 'assignment_handoff' || r.kind === 'handoff',
    )
    const decisions = projectRecords.filter(
      (r) => r.layer === 'project_decision' && r.supersededById === null,
    )
    const failedApproaches = projectRecords.filter(
      (r) => r.kind === 'failed_approach' || r.failedOptions.length > 0,
    )
    const openQuestions = projectRecords.filter(
      (r) => r.kind === 'open_question' || r.openQuestions.length > 0,
    )
    const orgLessons = allRecords.filter(
      (r) => r.layer === 'org_lesson' && r.projectId === null && isEligible(r),
    )
    const driftConflicts = store
      .listDriftConflicts(params.projectId)
      .filter((c) => c.status === 'unresolved')

    return {
      schemaVersion: 1,
      projectId: params.projectId,
      query,
      generatedAt: new Date(nowMs).toISOString(),
      privateNotesExcluded: true,
      handoffs,
      decisions,
      failedApproaches,
      openQuestions,
      orgLessons,
      driftConflicts,
    }
  }

  function createHandoff(
    request: CreateHandoffRequest,
    ownerId = 'local-owner',
  ): MemoryRecord {
    const payloadHash = hashRequestPayload({
      projectId: request.projectId,
      bindingId: request.bindingId,
      assignmentId: request.assignmentId,
      title: request.title,
      summary: request.summary,
      verifiedProgress: request.verifiedProgress,
      failedOptions: request.failedOptions,
      openQuestions: request.openQuestions,
      nextCheck: request.nextCheck,
      sources: request.sources,
    })

    const existingIdem = store.getMemoryIdempotency(request.idempotencyKey)
    if (existingIdem) {
      if (existingIdem.operation !== 'create_handoff' || existingIdem.payloadHash !== payloadHash) {
        throw new MemoryConflictError(
          'Idempotency key already used with a different handoff payload',
        )
      }
      return JSON.parse(existingIdem.responseJson) as MemoryRecord
    }

    ensureProjectAccess(ownerId, request.projectId)

    const binding = registryStore.getBinding(request.bindingId)
    if (!binding || binding.projectId !== request.projectId) {
      throw new MemoryPolicyError(
        `Binding "${request.bindingId}" is not authorized in project "${request.projectId}"`,
      )
    }
    if (binding.status !== 'active') {
      throw new MemoryPolicyError(
        `Binding "${request.bindingId}" is not active (status: ${binding.status})`,
      )
    }

    return store.transaction(() => {
      const nowIso = new Date(clock()).toISOString()
      const record: MemoryRecord = {
        id: `mem-handoff-${randomUUID()}`,
        layer: 'assignment_handoff',
        kind: 'handoff',
        projectId: request.projectId,
        bindingId: binding.bindingId,
        assignmentId: request.assignmentId,
        title: request.title,
        summary: request.summary,
        confidence: 'high',
        trustStatus: 'reviewed',
        policyWriteBlocked: false,
        sources: request.sources,
        verifiedProgress: request.verifiedProgress,
        failedOptions: request.failedOptions,
        openQuestions: request.openQuestions,
        nextCheck: request.nextCheck,
        supersedesId: null,
        supersededById: null,
        createdAt: nowIso,
        expiresAt: null,
        reviewedBy: ownerId,
        reviewedAt: nowIso,
      }
      store.upsertMemoryRecord(record)
      rebuildIndex()
      store.saveMemoryIdempotency(
        request.idempotencyKey,
        'create_handoff',
        payloadHash,
        record,
      )
      return record
    })
  }

  function promoteRecord(
    recordId: string,
    request: PromoteMemoryRequest,
    ownerId = 'local-owner',
  ): MemoryRecord {
    const payloadHash = hashRequestPayload({
      recordId,
      targetLayer: request.targetLayer,
      reviewerSummary: request.reviewerSummary,
      sanitizedForCrossProject: request.sanitizedForCrossProject,
    })

    const existingIdem = store.getMemoryIdempotency(request.idempotencyKey)
    if (existingIdem) {
      if (existingIdem.operation !== 'promote_record' || existingIdem.payloadHash !== payloadHash) {
        throw new MemoryConflictError(
          'Idempotency key already used with a different promote payload',
        )
      }
      return JSON.parse(existingIdem.responseJson) as MemoryRecord
    }

    return store.transaction(() => {
      const existing = store.getMemoryRecord(recordId)
      if (!existing) {
        throw new MemoryNotFoundError(`Memory record "${recordId}" not found`)
      }
      if (existing.projectId) {
        ensureProjectAccess(ownerId, existing.projectId)
      }
      const nowMs = clock()
      if (isExpiredAt(existing, nowMs)) {
        throw new MemoryPolicyError('Expired records cannot be promoted')
      }
      if (existing.trustStatus === 'superseded') {
        throw new MemoryPolicyError('Superseded records cannot be promoted')
      }
      if (existing.trustStatus === 'untrusted_evidence' || existing.policyWriteBlocked) {
        throw new MemoryPolicyError(
          'Untrusted external evidence cannot be promoted into policy or shared memory',
        )
      }
      if (request.targetLayer === 'org_lesson' && !request.sanitizedForCrossProject) {
        throw new MemoryPolicyError(
          'Promoting to org_lesson requires sanitizedForCrossProject: true',
        )
      }

      const nowIso = new Date(nowMs).toISOString()
      const promoted: MemoryRecord = {
        id: `mem-${request.targetLayer === 'org_lesson' ? 'org' : 'dec'}-${randomUUID()}`,
        layer: request.targetLayer,
        kind: request.targetLayer === 'org_lesson' ? 'lesson' : 'decision',
        projectId: request.targetLayer === 'org_lesson' ? null : existing.projectId,
        bindingId: request.targetLayer === 'org_lesson' ? null : existing.bindingId,
        assignmentId: null,
        title: existing.title,
        summary: sanitizeSummary(request.reviewerSummary, 400),
        confidence: 'high',
        trustStatus: 'reviewed',
        policyWriteBlocked: false,
        sources: [
          ...existing.sources,
          {
            kind: 'owner_review',
            label: `Promoted to ${request.targetLayer} by ${ownerId}`,
            uri: null,
            recordedAt: nowIso,
          },
        ],
        verifiedProgress: existing.verifiedProgress,
        failedOptions: existing.failedOptions,
        openQuestions: existing.openQuestions,
        nextCheck: null,
        supersedesId: existing.layer === request.targetLayer ? existing.id : null,
        supersededById: null,
        createdAt: nowIso,
        expiresAt: null,
        reviewedBy: ownerId,
        reviewedAt: nowIso,
      }

      if (existing.layer === request.targetLayer) {
        store.upsertMemoryRecord({
          ...existing,
          trustStatus: 'superseded',
          supersededById: promoted.id,
        })
      }

      store.upsertMemoryRecord(promoted)
      rebuildIndex()
      store.saveMemoryIdempotency(
        request.idempotencyKey,
        'promote_record',
        payloadHash,
        promoted,
      )
      return promoted
    })
  }

  function rebuildIndex(): RebuildIndexResult {
    return store.transaction(() => {
      const nowMs = clock()
      const rebuiltAt = new Date(nowMs).toISOString()
      const all = sweepExpiredRecords(nowMs)

      const entries: Array<{
        recordId: string
        projectId: string | null
        layer: MemoryRecord['layer']
        searchableText: string
      }> = []
      let excludedCount = 0

      for (const record of all) {
        const eligible =
          record.layer !== 'private_note' &&
          record.trustStatus === 'reviewed' &&
          !record.policyWriteBlocked &&
          !isExpiredAt(record, nowMs)
        if (!eligible) {
          excludedCount += 1
          continue
        }
        entries.push({
          recordId: record.id,
          projectId: record.projectId,
          layer: record.layer,
          searchableText: buildSearchText(record),
        })
      }

      store.replaceSearchIndex(entries, rebuiltAt)
      return {
        rebuiltAt,
        indexedCount: entries.length,
        excludedCount,
      }
    })
  }

  function recordPrivateNote(input: {
    id?: string
    projectId: string
    bindingId?: string | null
    assignmentId?: string | null
    title: string
    summary: string
    kind?: 'note' | 'research_evidence'
    sources?: MemoryRecord['sources']
    ttlMs?: number
    ownerId?: string
  }): MemoryRecord {
    if (input.ownerId !== undefined) {
      ensureProjectAccess(input.ownerId, input.projectId)
    }
    const nowMs = clock()
    const createdAt = new Date(nowMs).toISOString()
    const expiresAt = new Date(nowMs + (input.ttlMs ?? DEFAULT_PRIVATE_NOTE_TTL_MS)).toISOString()
    const record: MemoryRecord = {
      id: input.id ?? `mem-priv-${randomUUID()}`,
      layer: 'private_note',
      kind: input.kind ?? 'note',
      projectId: input.projectId,
      bindingId: input.bindingId ?? null,
      assignmentId: input.assignmentId ?? null,
      title: sanitizeSummary(input.title, 160),
      summary: sanitizeSummary(input.summary, 400),
      confidence: 'low',
      trustStatus: 'untrusted_evidence',
      policyWriteBlocked: true,
      sources: input.sources ?? [],
      verifiedProgress: [],
      failedOptions: [],
      openQuestions: [],
      nextCheck: null,
      supersedesId: null,
      supersededById: null,
      createdAt,
      expiresAt,
      reviewedBy: null,
      reviewedAt: null,
    }
    store.upsertMemoryRecord(record)
    return record
  }

  function recordDecision(input: {
    id?: string
    projectId: string
    bindingId?: string | null
    title: string
    summary: string
    confidence?: MemoryRecord['confidence']
    failedOptions?: string[]
    sources?: MemoryRecord['sources']
    supersedesId?: string | null
    reviewerId?: string
  }): MemoryRecord {
    return store.transaction(() => {
      const nowIso = new Date(clock()).toISOString()
      const decisionId = input.id ?? `mem-dec-${randomUUID()}`
      if (input.supersedesId) {
        const previous = store.getMemoryRecord(input.supersedesId)
        if (previous) {
          store.upsertMemoryRecord({
            ...previous,
            trustStatus: 'superseded',
            supersededById: decisionId,
          })
        }
      }
      const record: MemoryRecord = {
        id: decisionId,
        layer: 'project_decision',
        kind: 'decision',
        projectId: input.projectId,
        bindingId: input.bindingId ?? null,
        assignmentId: null,
        title: sanitizeSummary(input.title, 160),
        summary: sanitizeSummary(input.summary, 400),
        confidence: input.confidence ?? 'high',
        trustStatus: 'reviewed',
        policyWriteBlocked: false,
        sources: input.sources ?? [],
        verifiedProgress: [],
        failedOptions: input.failedOptions ?? [],
        openQuestions: [],
        nextCheck: null,
        supersedesId: input.supersedesId ?? null,
        supersededById: null,
        createdAt: nowIso,
        expiresAt: null,
        reviewedBy: input.reviewerId ?? 'local-owner',
        reviewedAt: nowIso,
      }
      store.upsertMemoryRecord(record)
      rebuildIndex()
      return record
    })
  }

  function recordDriftConflict(
    input: Omit<DriftConflict, 'id' | 'detectedAt' | 'status'> & {
      id?: string
      status?: DriftConflict['status']
      ownerId?: string
    },
  ): DriftConflict {
    if (input.ownerId !== undefined) {
      ensureProjectAccess(input.ownerId, input.projectId)
    }
    const { ownerId: _ownerId, ...rest } = input
    const conflict: DriftConflict = {
      ...rest,
      id: input.id ?? `drift-${randomUUID().slice(0, 8)}`,
      status: input.status ?? 'unresolved',
      detectedAt: new Date(clock()).toISOString(),
    }
    store.upsertDriftConflict(conflict)
    return conflict
  }

  function resolveDriftConflict(conflictId: string, ownerId?: string): DriftConflict {
    const existing = store.getDriftConflict(conflictId)
    if (!existing) {
      throw new MemoryNotFoundError(`Drift conflict "${conflictId}" not found`)
    }
    if (ownerId !== undefined) {
      ensureProjectAccess(ownerId, existing.projectId)
    }
    const updated: DriftConflict = { ...existing, status: 'resolved' }
    store.upsertDriftConflict(updated)
    return updated
  }

  function saveOnboardingReport(
    report: Omit<OnboardingReport, 'readOnly' | 'scannedAt'> & { scannedAt?: string },
  ): OnboardingReport {
    const full: OnboardingReport = {
      ...report,
      readOnly: true,
      scannedAt: report.scannedAt ?? new Date(clock()).toISOString(),
    }
    store.upsertOnboardingReport(full)
    return full
  }

  return {
    getSnapshot,
    listAgentPrivateNotes,
    recall,
    createHandoff,
    promoteRecord,
    rebuildIndex,
    recordPrivateNote,
    recordDecision,
    recordDriftConflict,
    resolveDriftConflict,
    saveOnboardingReport,
  }
}
