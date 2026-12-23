import { randomUUID } from 'node:crypto'
import type {
  InboxDecisionReceipt,
  InboxRiskCategory,
  OwnerInboxRequest,
  OwnerInboxSnapshot,
  ReplyInboxRequest,
} from '../../contracts/inbox-v1.ts'
import { hashRequestPayload } from '../registry/validation.ts'
import { sanitizeSummary } from '../runs/validation.ts'
import type { MemoryInboxStore, StoredInboxReceipt } from '../store/memory-inbox-store.ts'
import type { RoomsStore } from '../store/rooms-store.ts'
import type { RunControlStore } from '../store/run-control-store.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import type { MeetingDecision } from '../../contracts/rooms-v1.ts'
import type { RunSupervisor } from '../runs/supervisor.ts'
import {
  buildIdempotencyKey,
  type LedgerService,
} from '../governance/ledger-service.ts'
import {
  InboxConflictError,
  InboxForbiddenError,
  InboxNotFoundError,
  InboxPolicyError,
  validateSecureProviderUrl,
} from './validation.ts'

const HIGH_RISK_CATEGORIES = new Set<InboxRiskCategory>([
  'credential',
  'production',
  'spending',
  'security',
  'irreversible',
])

const OPEN_STATUSES = new Set<OwnerInboxRequest['status']>([
  'waiting_owner',
  'verification_pending',
  'verification_failed',
])

export type VerificationOutcome = {
  passed: boolean
  failureReason?: string | null
}

export type OwnerInboxServiceOptions = {
  registryStore: RegistryStore
  runStore?: RunControlStore
  store: MemoryInboxStore
  verifier?: (request: OwnerInboxRequest) => Promise<VerificationOutcome> | VerificationOutcome
  onResumeRun?: (params: {
    request: OwnerInboxRequest
    resumeCommandId: string
    optionId: string
    actor: string
  }) => Promise<void> | void
  clock?: () => number
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean
  ledger?: LedgerService
}

export type CreateInboxRequestInput = Omit<
  OwnerInboxRequest,
  'status' | 'isOwnerActionRequired' | 'expired' | 'escalated' | 'createdAt' | 'updatedAt'
> & {
  dedupeKey?: string | null
  status?: OwnerInboxRequest['status']
}

export type OwnerInboxService = {
  createRequest(input: CreateInboxRequestInput): { request: OwnerInboxRequest; deduplicated: boolean }
  evaluateDeadlines(): OwnerInboxRequest[]
  getSnapshot(ownerId?: string): OwnerInboxSnapshot
  replyToRequest(
    requestId: string,
    reply: ReplyInboxRequest,
    ownerId?: string,
  ): Promise<InboxDecisionReceipt>
  verifyRequest(
    requestId: string,
    ownerId?: string,
  ): Promise<{ request: OwnerInboxRequest; verified: boolean }>
}

function stripReceipt(stored: StoredInboxReceipt): InboxDecisionReceipt {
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

export function createOwnerInboxService(options: OwnerInboxServiceOptions): OwnerInboxService {
  const {
    registryStore,
    runStore,
    store,
    verifier = () => ({ passed: true }),
    onResumeRun = () => {},
    clock = Date.now,
    isOwnerAuthorizedForProject = () => true,
    ledger,
  } = options

  function ensureProjectAccess(ownerId: string, projectId: string): void {
    if (!isOwnerAuthorizedForProject(ownerId, projectId)) {
      throw new InboxForbiddenError('Owner is not authorized for project')
    }
  }

  function createRequest(
    input: CreateInboxRequestInput,
  ): { request: OwnerInboxRequest; deduplicated: boolean } {
    const safeUrl = validateSecureProviderUrl(input.secureProviderUrl)

    if (
      HIGH_RISK_CATEGORIES.has(input.riskCategory) &&
      input.preAuthorizedReversibleFallback !== null
    ) {
      throw new InboxPolicyError(
        `High-risk category "${input.riskCategory}" cannot have a preAuthorizedReversibleFallback`,
      )
    }

    if (input.dedupeKey) {
      const existing = store.getInboxRequestByDedupeKey(input.dedupeKey)
      if (existing) {
        return { request: existing, deduplicated: true }
      }
    }

    const nowIso = new Date(clock()).toISOString()
    const request: OwnerInboxRequest = {
      ...input,
      secureProviderUrl: safeUrl,
      status: input.status ?? 'waiting_owner',
      isOwnerActionRequired: true,
      expired: false,
      escalated: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    if (ledger) {
      ledger.recordLedgerEvent({
        projectId: request.projectId,
        idempotencyKey: buildIdempotencyKey('inbox', 'request_created', request.id),
        timestamp: nowIso,
        actor: { actorId: 'inbox-service', actorKind: 'system' },
        correlationId: request.id,
        source: 'inbox',
        action: 'inbox.request_created',
        eventType: 'approval',
        summary: `Approval request created (${request.riskCategory}, priority ${request.priority}): ${sanitizeSummary(request.title, 120)}`,
        result: 'recorded',
        highRisk: HIGH_RISK_CATEGORIES.has(request.riskCategory),
        evidenceRefs: [{ kind: 'inbox_request', id: request.id }],
        payload: {
          requestId: request.id,
          riskCategory: request.riskCategory,
          priority: request.priority,
          status: request.status,
          linkedRunIds: request.linkedRunIds,
        },
      })
    }
    store.upsertInboxRequest(request, input.dedupeKey ?? null)
    return { request, deduplicated: false }
  }

  function evaluateDeadlines(): OwnerInboxRequest[] {
    return store.transaction(() => {
      const nowMs = clock()
      const nowIso = new Date(nowMs).toISOString()
      const changed: OwnerInboxRequest[] = []

      for (const req of store.listInboxRequests()) {
        if (!OPEN_STATUSES.has(req.status)) continue
        if (Date.parse(req.deadlineAt) > nowMs) continue

        const canProceedReversible =
          req.riskCategory === 'reversible_assumption' &&
          typeof req.preAuthorizedReversibleFallback === 'string' &&
          req.preAuthorizedReversibleFallback.trim().length > 0

        if (canProceedReversible) {
          const updated: OwnerInboxRequest = {
            ...req,
            status: 'proceeded_reversible',
            expired: true,
            escalated: false,
            fallbackOwner: req.fallbackOwner ?? 'local-owner',
            revisitAt: req.revisitAt ?? new Date(nowMs + 7 * 86_400_000).toISOString(),
            updatedAt: nowIso,
          }
          store.upsertInboxRequest(updated)
          changed.push(updated)
          if (ledger) {
            ledger.recordLedgerEvent({
              projectId: updated.projectId,
              idempotencyKey: buildIdempotencyKey('inbox', 'deadline_reversible', updated.id),
              timestamp: nowIso,
              actor: { actorId: updated.fallbackOwner ?? 'system', actorKind: 'system' },
              correlationId: updated.id,
              source: 'inbox',
              action: 'inbox.deadline_reversible_fallback',
              eventType: 'override',
              summary: `Inbox request ${updated.id} passed deadline; pre-authorized reversible fallback applied.`,
              result: 'allowed',
              highRisk: false,
              evidenceRefs: [{ kind: 'inbox_request', id: updated.id }],
              payload: {
                requestId: updated.id,
                riskCategory: updated.riskCategory,
                status: updated.status,
              },
            })
          }
        } else {
          // Never consent by timeout: high-risk categories (and unfallback reversible) stay parked & escalated.
          const updated: OwnerInboxRequest = {
            ...req,
            status: 'expired_parked',
            expired: true,
            escalated: true,
            updatedAt: nowIso,
          }
          store.upsertInboxRequest(updated)
          changed.push(updated)
          if (ledger) {
            ledger.recordLedgerEvent({
              projectId: updated.projectId,
              idempotencyKey: buildIdempotencyKey('inbox', 'deadline_expired_parked', updated.id),
              timestamp: nowIso,
              actor: { actorId: 'inbox-service', actorKind: 'system' },
              correlationId: updated.id,
              source: 'inbox',
              action: 'inbox.deadline_expired_parked',
              eventType: 'denial',
              summary: `Inbox request ${updated.id} expired and remained parked (${updated.riskCategory}); no consent by timeout.`,
              result: 'blocked',
              highRisk: false,
              evidenceRefs: [{ kind: 'inbox_request', id: updated.id }],
              payload: {
                requestId: updated.id,
                riskCategory: updated.riskCategory,
                status: updated.status,
                escalated: true,
              },
            })
          }
        }
      }

      return changed
    })
  }

  function getSnapshot(ownerId = 'local-owner'): OwnerInboxSnapshot {
    evaluateDeadlines()

    const regSnap = registryStore.getSnapshot([])
    const authorizedIds = new Set(
      regSnap.projects
        .filter((p) => isOwnerAuthorizedForProject(ownerId, p.id))
        .map((p) => p.id),
    )

    const requests = store
      .listInboxRequests()
      .filter((r) => authorizedIds.has(r.projectId))
    const visibleRequestIds = new Set(requests.map((r) => r.id))
    const receipts = store
      .listInboxReceipts()
      .filter((rcpt) => visibleRequestIds.has(rcpt.requestId))

    const ordinaryBlockedCount = runStore
      ? runStore
          .listRuns({ states: ['blocked'] })
          .filter((r) => authorizedIds.has(r.projectId)).length
      : 0

    return {
      schemaVersion: 1,
      source: 'live',
      snapshotAt: new Date(clock()).toISOString(),
      digest: {
        waitingOwnerCount: requests.filter((r) => r.status === 'waiting_owner').length,
        verificationFailedCount: requests.filter((r) => r.status === 'verification_failed').length,
        expiredParkedCount: requests.filter((r) => r.status === 'expired_parked').length,
        ordinaryBlockedCount,
      },
      requests,
      receipts,
    }
  }

  async function verifyRequest(
    requestId: string,
    ownerId = 'local-owner',
  ): Promise<{ request: OwnerInboxRequest; verified: boolean }> {
    const existing = store.getInboxRequest(requestId)
    if (!existing) {
      throw new InboxNotFoundError(`Inbox request "${requestId}" not found`)
    }
    ensureProjectAccess(ownerId, existing.projectId)

    // Already resolved and verified: keep idempotent resolved state without overwriting.
    if (existing.status === 'resolved' && existing.verification.passed !== false) {
      return { request: existing, verified: true }
    }

    let outcome: VerificationOutcome
    try {
      outcome = await verifier(existing)
    } catch {
      outcome = { passed: false, failureReason: 'Independent verification check failed.' }
    }

    const nowIso = new Date(clock()).toISOString()
    const passed = Boolean(outcome.passed)
    const hasResolvedReceipt =
      passed && existing.status === 'verification_failed'
        ? store.getLatestResolvedReceiptForRequest(requestId) !== null
        : false

    const updated: OwnerInboxRequest = {
      ...existing,
      status: passed
        ? existing.status === 'verification_failed'
          ? hasResolvedReceipt
            ? 'resolved'
            : 'waiting_owner'
          : existing.status
        : 'verification_failed',
      verification: {
        ...existing.verification,
        lastCheckedAt: nowIso,
        passed,
        failureReason: passed
          ? null
          : sanitizeSummary(
              outcome.failureReason ?? 'Independent check failed; blocked work cannot resume.',
              240,
            ),
      },
      updatedAt: nowIso,
    }

    store.upsertInboxRequest(updated)
    if (ledger) {
      ledger.recordLedgerEvent({
        projectId: updated.projectId,
        idempotencyKey: buildIdempotencyKey('inbox', 'verify', updated.id, nowIso, passed),
        timestamp: nowIso,
        actor: { actorId: ownerId, actorKind: 'owner' },
        correlationId: updated.id,
        source: 'inbox',
        action: 'inbox.verification_checked',
        eventType: 'policy_check',
        summary: `Inbox verification for ${updated.id} ${passed ? 'passed' : 'failed'}.`,
        result: passed ? 'succeeded' : 'failed',
        highRisk: false,
        evidenceRefs: [{ kind: 'inbox_request', id: updated.id }],
        payload: {
          requestId: updated.id,
          passed,
          status: updated.status,
        },
      })
    }
    return { request: updated, verified: passed }
  }

  async function replyToRequest(
    requestId: string,
    reply: ReplyInboxRequest,
    ownerId = 'local-owner',
  ): Promise<InboxDecisionReceipt> {
    const payloadHash = hashRequestPayload({
      requestId,
      optionId: reply.optionId,
      note: reply.note,
    })

    const existingByKey = store.getInboxReceiptByKey(reply.idempotencyKey)
    if (existingByKey) {
      if (existingByKey.payloadHash !== payloadHash) {
        throw new InboxConflictError(
          'Idempotency key already used with a different inbox reply payload',
        )
      }
      return stripReceipt(existingByKey)
    }

    const request = store.getInboxRequest(requestId)
    if (!request) {
      throw new InboxNotFoundError(`Inbox request "${requestId}" not found`)
    }
    ensureProjectAccess(ownerId, request.projectId)

    // Already resolved: never issue a second receipt or second resume command.
    if (request.status === 'resolved') {
      const priorResolved = store.getLatestResolvedReceiptForRequest(requestId)
      if (priorResolved) {
        return stripReceipt(priorResolved)
      }
      throw new InboxConflictError('Inbox request is already resolved')
    }

    const chosenOption = request.options.find((opt) => opt.id === reply.optionId)
    if (!chosenOption) {
      throw new InboxPolicyError(`Option "${reply.optionId}" is not valid for request "${requestId}"`)
    }

    // Run independent verification before marking resolved or dispatching resume.
    let outcome: VerificationOutcome
    try {
      outcome = await verifier(request)
    } catch {
      outcome = { passed: false, failureReason: 'Independent verification check failed.' }
    }

    const nowIso = new Date(clock()).toISOString()
    if (!outcome.passed) {
      const failureReason = sanitizeSummary(
        outcome.failureReason ?? 'Independent check failed; dependency remains open and blocked work cannot resume.',
        240,
      )
      const receipt: StoredInboxReceipt = {
        receiptId: `rcpt-inbox-${randomUUID()}`,
        requestId,
        idempotencyKey: reply.idempotencyKey,
        payloadHash,
        optionId: reply.optionId,
        actor: ownerId,
        verified: false,
        resumeDispatched: false,
        resumeCommandId: null,
        recordedAt: nowIso,
        summary: failureReason,
      }
      store.transaction(() => {
        store.upsertInboxRequest({
          ...request,
          status: 'verification_failed',
          verification: {
            ...request.verification,
            lastCheckedAt: nowIso,
            passed: false,
            failureReason,
          },
          updatedAt: nowIso,
        })
        store.saveInboxReceipt(receipt)
      })
      if (ledger) {
        ledger.recordLedgerEvent({
          projectId: request.projectId,
          idempotencyKey: buildIdempotencyKey('inbox', 'decision_verification_failed', reply.idempotencyKey),
          timestamp: nowIso,
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: requestId,
          source: 'inbox',
          action: 'inbox.decision_verification_failed',
          eventType: 'denial',
          summary: `Decision for ${requestId} blocked: independent verification failed.`,
          statedRationale: failureReason,
          result: 'denied',
          highRisk: false,
          evidenceRefs: [
            { kind: 'inbox_request', id: requestId },
            { kind: 'inbox_receipt', id: receipt.receiptId },
          ],
          payload: {
            requestId,
            receiptId: receipt.receiptId,
            optionId: reply.optionId,
            verified: false,
          },
        })
      }
      return stripReceipt(receipt)
    }

    const resumeCommandId = `cmd-resume-${randomUUID()}`
    const receipt: StoredInboxReceipt = {
      receiptId: `rcpt-inbox-${randomUUID()}`,
      requestId,
      idempotencyKey: reply.idempotencyKey,
      payloadHash,
      optionId: reply.optionId,
      actor: ownerId,
      verified: true,
      resumeDispatched: true,
      resumeCommandId,
      recordedAt: nowIso,
      summary: sanitizeSummary(
        `Verified decision recorded (${chosenOption.label}); resume command dispatched once.`,
        240,
      ),
    }

    const isHighRiskDecision = HIGH_RISK_CATEGORIES.has(request.riskCategory)
    const isDenial =
      reply.optionId === 'deny' ||
      reply.optionId === 'decline' ||
      reply.optionId === 'cancel' ||
      reply.optionId === 'reject'

    const committed = store.transaction(() => {
      // Double-check inside write transaction so concurrent duplicate replies never double-resume.
      const recheck = store.getLatestResolvedReceiptForRequest(requestId)
      if (recheck) {
        return { receipt: stripReceipt(recheck), dispatchedNow: false }
      }
      if (ledger) {
        ledger.recordLedgerEvent({
          projectId: request.projectId,
          idempotencyKey: buildIdempotencyKey('inbox', 'decision_recorded', reply.idempotencyKey),
          timestamp: nowIso,
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: requestId,
          source: 'inbox',
          action: 'inbox.decision_recorded',
          eventType: isDenial ? 'denial' : 'approval',
          summary: `Owner ${isDenial ? 'denied' : 'approved'} inbox request ${requestId} (${chosenOption.label}).`,
          statedRationale: reply.note ? sanitizeSummary(reply.note, 240) : null,
          result: isDenial ? 'denied' : 'allowed',
          highRisk: isHighRiskDecision,
          evidenceRefs: [
            { kind: 'inbox_request', id: requestId },
            { kind: 'inbox_receipt', id: receipt.receiptId },
          ],
          payload: {
            requestId,
            receiptId: receipt.receiptId,
            optionId: reply.optionId,
            riskCategory: request.riskCategory,
            verified: true,
            noteProvided: Boolean(reply.note),
          },
        })
      }
      store.upsertInboxRequest({
        ...request,
        status: 'resolved',
        escalated: false,
        verification: {
          ...request.verification,
          lastCheckedAt: nowIso,
          passed: true,
          failureReason: null,
        },
        updatedAt: nowIso,
      })
      store.saveInboxReceipt(receipt)
      return { receipt: stripReceipt(receipt), dispatchedNow: true }
    })

    if (committed.dispatchedNow) {
      await onResumeRun({
        request,
        resumeCommandId,
        optionId: reply.optionId,
        actor: ownerId,
      })
    }

    return committed.receipt
  }

  return {
    createRequest,
    evaluateDeadlines,
    getSnapshot,
    replyToRequest,
    verifyRequest,
  }
}

export type InboxRuntimeCallbacksOptions = {
  runStore: RunControlStore
  runSupervisor: Pick<
    RunSupervisor,
    'reconcileRunInternal' | 'executeRunCommand' | 'executeProjectCommand'
  >
  roomsStore: RoomsStore
  getProviderHealth: () => { ok: boolean; reason?: string }
  clock?: () => number
}

const ROOM_OPTION_OUTCOMES: Record<string, MeetingDecision['outcome']> = {
  'require-revision': 'revise',
  revise: 'revise',
  defer: 'defer',
  decline: 'decline',
  accept: 'accept',
  approve: 'accept',
}

export function createInboxRuntimeCallbacks(options: InboxRuntimeCallbacksOptions): {
  verifier: NonNullable<OwnerInboxServiceOptions['verifier']>
  onResumeRun: NonNullable<OwnerInboxServiceOptions['onResumeRun']>
} {
  const {
    runStore,
    runSupervisor,
    roomsStore,
    getProviderHealth,
    clock = Date.now,
  } = options

  function findLinkedRoom(request: OwnerInboxRequest) {
    return (
      roomsStore
        .listRooms(request.projectId)
        .find((r) => r.escalatedInboxRequestId === request.id) ?? null
    )
  }

  function verifier(request: OwnerInboxRequest): VerificationOutcome {
    const linkedRoom = findLinkedRoom(request)

    if (request.verification.kind === 'manual_attestation') {
      if (linkedRoom) {
        if (linkedRoom.projectId !== request.projectId) {
          return { passed: false, failureReason: 'Linked design room project mismatch.' }
        }
        if (linkedRoom.phase === 'decided') {
          if (request.status === 'resolved' && request.verification.passed !== false) {
            return { passed: true }
          }
          const existingDecision = roomsStore.getDecisionByRoom(linkedRoom.id)
          if (existingDecision?.decisionId.startsWith('dec-inbox-')) {
            return { passed: true }
          }
          return { passed: false, failureReason: 'Linked design room is already decided.' }
        }
        return { passed: true }
      }
      if (request.linkedRunIds.length > 0) {
        for (const runId of request.linkedRunIds) {
          const run = runStore.getRun(runId)
          if (!run || run.projectId !== request.projectId) {
            return { passed: false, failureReason: `Linked run "${runId}" not found.` }
          }
        }
      }
      return { passed: true }
    }

    const health = getProviderHealth()
    if (!health.ok) {
      return {
        passed: false,
        failureReason: health.reason ?? 'Runtime provider is unavailable or unhealthy.',
      }
    }

    for (const runId of request.linkedRunIds) {
      const run = runStore.getRun(runId)
      if (!run || run.projectId !== request.projectId) {
        return {
          passed: false,
          failureReason: `Linked run "${runId}" not found for project "${request.projectId}".`,
        }
      }
    }

    return { passed: true }
  }

  async function onResumeRun({
    request,
    resumeCommandId,
    optionId,
    actor,
  }: {
    request: OwnerInboxRequest
    resumeCommandId: string
    optionId: string
    actor: string
  }): Promise<void> {
    for (const runId of request.linkedRunIds) {
      const run = runStore.getRun(runId)
      if (!run || run.projectId !== request.projectId) continue

      if (optionId === 'cancel') {
        if (
          run.state !== 'completed' &&
          run.state !== 'failed' &&
          run.state !== 'cancelled' &&
          run.state !== 'cancel_requested'
        ) {
          await runSupervisor.executeRunCommand(
            runId,
            {
              command: 'cancel',
              confirmed: true,
              reason: 'Cancelled via Owner Inbox decision',
              idempotencyKey: `${resumeCommandId}-${runId}`,
            },
            actor,
          )
        }
      } else if (optionId === 'reconcile') {
        await runSupervisor.reconcileRunInternal(runId)
      } else if (optionId === 'resume' || optionId === 'approve') {
        if (run.state === 'reconciling' || run.state === 'unknown') {
          await runSupervisor.reconcileRunInternal(runId)
        } else if (run.state === 'paused' || run.state === 'blocked') {
          runSupervisor.executeProjectCommand(
            request.projectId,
            {
              command: 'resume',
              confirmed: true,
              reason: 'Resumed via Owner Inbox decision',
              idempotencyKey: `${resumeCommandId}-${request.projectId}-resume`,
            },
            actor,
          )
        }
      } else if (optionId === 'pause') {
        if (run.state === 'running' || run.state === 'waiting') {
          runSupervisor.executeProjectCommand(
            request.projectId,
            {
              command: 'pause',
              confirmed: true,
              reason: 'Paused via Owner Inbox decision',
              idempotencyKey: `${resumeCommandId}-${request.projectId}-pause`,
            },
            actor,
          )
        }
      }
    }

    const linkedRoom = findLinkedRoom(request)
    const outcome = ROOM_OPTION_OUTCOMES[optionId]
    if (linkedRoom && outcome && linkedRoom.phase !== 'decided') {
      const nowIso = new Date(clock()).toISOString()
      roomsStore.transaction(() => {
        const current = roomsStore.getRoom(linkedRoom.id)
        if (!current || current.phase === 'decided') return
        const existingDecision = roomsStore.getDecisionByRoom(current.id)
        if (!existingDecision) {
          roomsStore.insertDecision(current.id, {
            decisionId: `dec-inbox-${randomUUID()}`,
            outcome,
            rationale: sanitizeSummary(
              `Owner resolved escalated Inbox request "${request.id}" with "${optionId}".`,
              280,
            ),
            dissent: [],
            revisitTrigger: outcome === 'defer' ? 'Owner review requested' : null,
            decidedBy: actor,
            decidedAt: nowIso,
            actionItems: [],
            prVoteAuthority: false,
          })
        }
        roomsStore.updateRoom({
          ...current,
          phase: 'decided',
          updatedAt: nowIso,
        })
      })
    }
  }

  return { verifier, onResumeRun }
}
