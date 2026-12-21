import { randomUUID } from 'node:crypto'
import type {
  CheckStatus,
  DeliveryReceipt,
  DeliverySnapshot,
  DeliveryTraceRecord,
  MergeQueueStatus,
  PullRequestCandidate,
  ReviewVerdict,
} from '../../contracts/delivery-v1.ts'
import { hashRequestPayload } from '../registry/validation.ts'
import type { DeliveryStore, StoredPullRequest } from '../store/delivery-store.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import {
  createDisposableRepoAdapter,
  type DeliveryRepoAdapter,
  type PublishCheckInput,
} from './adapter.ts'
import {
  DeliveryConflictError,
  DeliveryForbiddenError,
  DeliveryNotFoundError,
  DeliveryPolicyError,
  type ArchiveTraceRequest,
  type CreateTraceRequest,
  type QueueMergeRequest,
  type RegisterPrRequest,
  type RollbackTraceRequest,
  type SubmitVerdictRequest,
} from './validation.ts'

export type DeliveryServiceOptions = {
  canQueueGoal?: (project: string, change: string, prId: string) => boolean
  store: DeliveryStore
  registryStore?: RegistryStore
  /** Explicit adapter (e.g. for tests or single-repo deployments). */
  adapter?: DeliveryRepoAdapter
  /** Optional per-project adapter resolver. Called outside SQLite transactions. */
  resolveAdapter?: (projectId: string) => DeliveryRepoAdapter
  /** Opt-in flag allowing the in-memory disposable adapter (tests / explicit dry-run only). */
  allowDisposableAdapter?: boolean
  /** Optional per-project owner authorization check. */
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean
  clock?: () => number
  getProjectName?: (projectId: string) => string | null
}

export type CreateTraceResult = {
  trace: DeliveryTraceRecord
  noOp: boolean
}

export type RegisterPrResult = {
  trace: DeliveryTraceRecord
  candidate: PullRequestCandidate
  revisionChanged: boolean
  noOp: boolean
}

export type SubmitVerdictResult = {
  candidate: PullRequestCandidate
  verdict: ReviewVerdict
  noOp: boolean
}

export type QueueMergeServiceResult = {
  trace: DeliveryTraceRecord
  candidate: PullRequestCandidate
  receipt: DeliveryReceipt
  shadowOnly: boolean
  merged: boolean
  noOp: boolean
}

export type ArchiveTraceResult = {
  trace: DeliveryTraceRecord
  receipt: DeliveryReceipt
  noOp: boolean
}

export type RollbackTraceResult = {
  trace: DeliveryTraceRecord
  receipt: DeliveryReceipt
  noOp: boolean
}

export type DeliveryService = {
  getSnapshot(params?: { projectId?: string | null; ownerId?: string }): DeliverySnapshot
  createTrace(input: CreateTraceRequest, ownerId?: string): CreateTraceResult
  registerPr(input: RegisterPrRequest, ownerId?: string): Promise<RegisterPrResult>
  submitVerdict(
    prId: string,
    input: SubmitVerdictRequest,
    ownerId?: string,
  ): Promise<SubmitVerdictResult>
  queueMerge(
    prId: string,
    input: QueueMergeRequest,
    ownerId?: string,
  ): Promise<QueueMergeServiceResult>
  archiveTrace(
    changeId: string,
    input: ArchiveTraceRequest,
    ownerId?: string,
  ): Promise<ArchiveTraceResult>
  rollbackTrace(
    changeId: string,
    input: RollbackTraceRequest,
    ownerId?: string,
  ): Promise<RollbackTraceResult>
}

function revisionMismatchReason(
  pr: Pick<StoredPullRequest, 'headSha' | 'baseSha' | 'specDigest' | 'policyVersion'>,
  next: { headSha: string; baseSha: string; specDigest: string; policyVersion: string },
): string | null {
  const diffs: string[] = []
  if (pr.headSha !== next.headSha) {
    diffs.push(`PR head SHA changed (${pr.headSha} -> ${next.headSha})`)
  }
  if (pr.baseSha !== next.baseSha) {
    diffs.push(`PR base SHA changed (${pr.baseSha} -> ${next.baseSha})`)
  }
  if (pr.specDigest !== next.specDigest) {
    diffs.push(`spec digest changed (${pr.specDigest} -> ${next.specDigest})`)
  }
  if (pr.policyVersion !== next.policyVersion) {
    diffs.push(`policy version changed (${pr.policyVersion} -> ${next.policyVersion})`)
  }
  if (diffs.length === 0) return null
  return `${diffs.join('; ')}; fresh approvals required.`
}

function evaluateVerdictEligibility(
  pr: StoredPullRequest,
  verdict: {
    isIndependent: boolean
    isShadow: boolean
    isContributorOrAlias: boolean
    authorDelegate?: boolean
    headSha: string
    baseSha: string
    specDigest: string
    policyVersion: string
  },
): { eligible: boolean; ineligibilityReason: string | null } {
  if (verdict.isContributorOrAlias) {
    return {
      eligible: false,
      ineligibilityReason: 'Contributor/alias cannot satisfy an independent review slot.',
    }
  }
  if (verdict.isShadow) {
    return {
      eligible: false,
      ineligibilityReason: 'Shadow reviewer votes carry no merge-gate authority.',
    }
  }
  if (verdict.authorDelegate) {
    return {
      eligible: false,
      ineligibilityReason: 'Author-controlled delegate cannot satisfy an independent review slot.',
    }
  }
  if (!verdict.isIndependent) {
    return {
      eligible: false,
      ineligibilityReason: 'Non-independent reviewer cannot satisfy an independent review slot.',
    }
  }
  const mismatch = revisionMismatchReason(pr, verdict)
  if (mismatch) {
    return {
      eligible: false,
      ineligibilityReason: `Verdict does not match current candidate revision: ${mismatch}`,
    }
  }
  return { eligible: true, ineligibilityReason: null }
}

function checkIdempotency<T>(
  store: DeliveryStore,
  key: string | undefined,
  operation: string,
  payloadHash: string,
): T | null {
  if (!key) return null
  const existing = store.getIdempotency(key)
  if (!existing) return null
  if (existing.operation !== operation || existing.payloadHash !== payloadHash) {
    throw new DeliveryConflictError('Idempotency key reused with different payload')
  }
  return JSON.parse(existing.responseJson) as T
}

export function createDeliveryService(options: DeliveryServiceOptions): DeliveryService {
  const {
    store,
    registryStore,
    clock = Date.now,
    adapter: staticAdapter,
    resolveAdapter: resolveAdapterOpt,
    allowDisposableAdapter = false,
    isOwnerAuthorizedForProject = () => true,
    getProjectName,
  } = options

  let disposableAdapter: DeliveryRepoAdapter | null = null
  function resolveProjectAdapter(projectId: string): DeliveryRepoAdapter {
    if (staticAdapter) return staticAdapter
    if (resolveAdapterOpt) return resolveAdapterOpt(projectId)
    if (allowDisposableAdapter) {
      if (!disposableAdapter) {
        disposableAdapter = createDisposableRepoAdapter(clock)
      }
      return disposableAdapter
    }
    throw new DeliveryPolicyError(
      `No GitHub repository configured for project "${projectId}". Configure a repository during onboarding or set WATCHHOUSE_GITHUB_REPO.`,
    )
  }

  function ensureProjectAccess(ownerId: string, projectId: string): void {
    if (!isOwnerAuthorizedForProject(ownerId, projectId)) {
      throw new DeliveryForbiddenError('Owner is not authorized for project')
    }
  }

  function resolveProjectName(projectId: string, supplied?: string): string {
    if (supplied) return supplied
    if (getProjectName) {
      const name = getProjectName(projectId)
      if (name) return name
    }
    if (registryStore) {
      const snap = registryStore.getSnapshot()
      const project = snap.projects.find((p) => p.id === projectId)
      if (project) return project.name
    }
    return projectId
  }

  function hydratePr(pr: StoredPullRequest): PullRequestCandidate {
    return {
      ...pr,
      verdicts: store.listVerdictsByPr(pr.prId),
    }
  }

  function recomputePrState(
    pr: StoredPullRequest,
    trace: DeliveryTraceRecord,
    opts: { preserveStaleReason?: string | null; nowIso: string },
  ): { pr: StoredPullRequest; verdicts: ReviewVerdict[]; publishCheckInput: PublishCheckInput } {
    const rawVerdicts = store.listVerdictsByPr(pr.prId)
    const updatedVerdicts: ReviewVerdict[] = rawVerdicts.map((v) => {
      const isMatchingRev =
        v.headSha === pr.headSha &&
        v.baseSha === pr.baseSha &&
        v.specDigest === pr.specDigest &&
        v.policyVersion === pr.policyVersion
      if (!isMatchingRev && v.eligible) {
        const next: ReviewVerdict = {
          ...v,
          eligible: false,
          ineligibilityReason: `Stale verdict invalidated by candidate revision change (${v.headSha} -> ${pr.headSha}).`,
        }
        store.updateVerdict(next)
        return next
      }
      return v
    })

    // Group latest current-revision verdict per reviewer for approvals/request_changes.
    // Any unresolved non-shadow veto on the current revision blocks regardless of approvals.
    const latestEligibleByReviewer = new Map<string, ReviewVerdict>()
    const latestNonShadowByReviewer = new Map<string, ReviewVerdict>()
    let hasIneligibleApproval = false

    for (const v of updatedVerdicts) {
      const matchesRevision =
        v.headSha === pr.headSha &&
        v.baseSha === pr.baseSha &&
        v.specDigest === pr.specDigest &&
        v.policyVersion === pr.policyVersion
      if (!matchesRevision) continue

      if (!v.isShadow) {
        latestNonShadowByReviewer.set(v.reviewerId, v)
      }
      if (v.eligible) {
        latestEligibleByReviewer.set(v.reviewerId, v)
      } else if (v.verdict === 'approve') {
        hasIneligibleApproval = true
      }
    }

    let eligibleApprovalCount = 0
    for (const v of latestEligibleByReviewer.values()) {
      if (v.verdict === 'approve') {
        eligibleApprovalCount += 1
      }
    }

    let hasSecurityVeto = false
    const blockers: string[] = []

    for (const v of latestNonShadowByReviewer.values()) {
      if (v.verdict === 'veto') {
        hasSecurityVeto = true
        blockers.push(`Unresolved veto by ${v.reviewerId} (${v.role}).`)
      } else if (v.verdict === 'request_changes') {
        blockers.push(`Changes requested by ${v.reviewerId} (${v.role}).`)
      }
    }

    const specBlocked = pr.kind === 'implementation' && !trace.specApproved
    if (specBlocked) {
      blockers.push('Spec PR must merge before implementation starts.')
    }

    const specDrift =
      trace.approvedSpecDigest !== null &&
      pr.kind !== 'spec' &&
      pr.specDigest !== trace.approvedSpecDigest
    if (specDrift) {
      blockers.push(
        `Spec digest drift detected (approved ${trace.approvedSpecDigest} != PR ${pr.specDigest}).`,
      )
    }

    let staleReason = opts.preserveStaleReason !== undefined ? opts.preserveStaleReason : pr.staleReason
    if (
      staleReason &&
      eligibleApprovalCount >= pr.requiredApprovals &&
      !hasSecurityVeto &&
      blockers.length === 0
    ) {
      staleReason = null
    }
    if (staleReason) {
      blockers.push('Stale approvals invalidated by candidate revision change.')
    }

    if (eligibleApprovalCount < pr.requiredApprovals) {
      blockers.push(
        `Need ${pr.requiredApprovals} distinct eligible independent approval${pr.requiredApprovals === 1 ? '' : 's'}.`,
      )
    }

    let peerReviewCheck: CheckStatus
    if (staleReason || hasSecurityVeto || specDrift) {
      peerReviewCheck = 'failed'
    } else if (
      blockers.some((b) => b.startsWith('Changes requested by ')) ||
      (hasIneligibleApproval && eligibleApprovalCount < pr.requiredApprovals)
    ) {
      peerReviewCheck = 'failed'
    } else if (eligibleApprovalCount >= pr.requiredApprovals && !specBlocked) {
      peerReviewCheck = 'passed'
    } else {
      peerReviewCheck = 'pending'
    }

    let mergeQueueStatus: MergeQueueStatus = pr.mergeQueueStatus
    if (pr.mergeQueueStatus !== 'merged') {
      if (
        peerReviewCheck === 'failed' ||
        specBlocked ||
        !pr.ciPassed ||
        !pr.ownerDecisionSatisfied ||
        eligibleApprovalCount < pr.requiredApprovals ||
        hasSecurityVeto
      ) {
        mergeQueueStatus = 'blocked'
      } else if (mergeQueueStatus === 'blocked') {
        mergeQueueStatus = 'not_queued'
      }
    }

    const updatedPr: StoredPullRequest = {
      ...pr,
      eligibleApprovalCount,
      unresolvedBlockers: blockers,
      hasSecurityVeto,
      peerReviewCheck,
      mergeQueueStatus,
      staleReason,
      updatedAt: opts.nowIso,
    }
    store.updatePr(updatedPr)

    const publishCheckInput: PublishCheckInput = {
      prId: updatedPr.prId,
      changeId: updatedPr.changeId,
      checkName: 'dam/peer-review',
      status: updatedPr.peerReviewCheck,
      headSha: updatedPr.headSha,
      baseSha: updatedPr.baseSha,
      specDigest: updatedPr.specDigest,
      policyVersion: updatedPr.policyVersion,
      summary:
        updatedPr.peerReviewCheck === 'passed'
          ? `dam/peer-review passed (${updatedPr.eligibleApprovalCount}/${updatedPr.requiredApprovals} eligible approvals).`
          : updatedPr.unresolvedBlockers[0] ?? 'dam/peer-review pending.',
    }

    return { pr: updatedPr, verdicts: updatedVerdicts, publishCheckInput }
  }

  return {
    getSnapshot(params) {
      const ownerId = params?.ownerId ?? 'local-owner'
      const projectId = params?.projectId?.trim() || undefined
      if (projectId) {
        ensureProjectAccess(ownerId, projectId)
      }
      const traces = store
        .listTraces(projectId)
        .filter((t) => isOwnerAuthorizedForProject(ownerId, t.projectId))
      const prs = store
        .listPrs({ projectId })
        .filter((pr) => isOwnerAuthorizedForProject(ownerId, pr.projectId))
      const candidates = prs.map((pr) => hydratePr(pr))
      const visibleTraceIds = new Set(traces.map((t) => t.changeId))
      const receipts = store
        .listReceipts({ projectId })
        .filter((r) => visibleTraceIds.has(r.changeId))

      const projectMap = new Map<string, string>()
      if (registryStore) {
        for (const p of registryStore.getSnapshot().projects) {
          if (isOwnerAuthorizedForProject(ownerId, p.id)) {
            projectMap.set(p.id, p.name)
          }
        }
      }
      for (const t of traces) {
        if (!projectMap.has(t.projectId)) {
          projectMap.set(t.projectId, t.projectName)
        }
      }

      return {
        schemaVersion: 1,
        source: 'live',
        snapshotAt: new Date(clock()).toISOString(),
        projects: [...projectMap.entries()]
          .filter(([id]) => !projectId || id === projectId)
          .map(([id, name]) => ({ id, name }))
          .sort((a, b) => a.id.localeCompare(b.id)),
        traces,
        candidates,
        receipts,
      }
    },

    createTrace(input, ownerId = 'local-owner') {
      ensureProjectAccess(ownerId, input.projectId)
      const payloadHash = hashRequestPayload(input)
      return store.transaction(() => {
        const cached = checkIdempotency<CreateTraceResult>(
          store,
          input.idempotencyKey,
          'create_trace',
          payloadHash,
        )
        if (cached) return { ...cached, noOp: true }

        const existingByChange = store.getTrace(input.changeId)
        if (existingByChange) {
          if (existingByChange.parentIssueId === input.parentIssueId) {
            const res: CreateTraceResult = { trace: existingByChange, noOp: true }
            if (input.idempotencyKey) {
              store.saveIdempotency(input.idempotencyKey, 'create_trace', payloadHash, res)
            }
            return res
          }
          throw new DeliveryConflictError(
            `Change ${input.changeId} already exists with a different parent issue`,
          )
        }

        const existingByParent = store.getTraceByParentIssueId(input.parentIssueId)
        if (existingByParent) {
          throw new DeliveryConflictError(
            `Parent issue ${input.parentIssueId} is already linked to change ${existingByParent.changeId}`,
          )
        }

        const nowIso = new Date(clock()).toISOString()
        const trace: DeliveryTraceRecord = {
          changeId: input.changeId,
          projectId: input.projectId,
          projectName: resolveProjectName(input.projectId, input.projectName),
          title: input.title,
          decisionId: input.decisionId,
          parentIssueId: input.parentIssueId,
          parentIssueOpen: true,
          stage: input.specApproved ? 'implementation_pr' : 'spec_pr',
          riskTier: input.riskTier,
          autonomyLevel: input.autonomyLevel,
          specApproved: input.specApproved,
          approvedSpecDigest: input.specApproved ? input.approvedSpecDigest : null,
          prIds: [],
          implementationPrsMerged: 0,
          implementationPrsTotal: input.implementationPrsTotal,
          archiveCommitSha: null,
          archivedOnce: false,
          releaseReceiptId: null,
          rollbackReceiptId: null,
          shadowComparisonMode: input.shadowComparisonMode,
          specDriftDetected: false,
          updatedAt: nowIso,
        }
        store.insertTrace(trace)

        const result: CreateTraceResult = { trace, noOp: false }
        if (input.idempotencyKey) {
          store.saveIdempotency(input.idempotencyKey, 'create_trace', payloadHash, result)
        }
        return result
      })
    },

    async registerPr(input, ownerId = 'local-owner') {
      const payloadHash = hashRequestPayload(input)
      const prep = store.transaction(() => {
        const cached = checkIdempotency<RegisterPrResult>(
          store,
          input.idempotencyKey,
          'register_pr',
          payloadHash,
        )
        if (cached) return { early: { ...cached, noOp: true } as RegisterPrResult }

        const trace = store.getTrace(input.changeId)
        if (!trace) {
          throw new DeliveryNotFoundError(`Delivery trace ${input.changeId} not found`)
        }
        ensureProjectAccess(ownerId, trace.projectId)
        if (input.projectId && input.projectId !== trace.projectId) {
          throw new DeliveryConflictError(
            `PR projectId ${input.projectId} does not match trace projectId ${trace.projectId}`,
          )
        }

        // Fail closed before mutating DB if no repo/adapter is configured for this project.
        const projectAdapter = resolveProjectAdapter(trace.projectId)

        // Spec-first invariant: reject implementation PR while specApproved === false
        if (input.kind === 'implementation' && !trace.specApproved) {
          throw new DeliveryPolicyError(
            'Spec PR must be approved and merged before an implementation PR can be created.',
          )
        }

        // Fast-path eligibility: only non-functional low-risk changes may use requiredApprovals: 1
        if (
          input.kind === 'fast_path' &&
          (trace.riskTier !== 'low' || input.nonFunctionalLowRisk === false)
        ) {
          throw new DeliveryPolicyError(
            'Fast-path single approval is only allowed for non-functional low-risk changes.',
          )
        }

        const nowIso = new Date(clock()).toISOString()
        const existingPr = store.getPr(input.prId)
        let updatedTrace = trace
        const specDriftDetected =
          trace.approvedSpecDigest !== null &&
          input.kind !== 'spec' &&
          input.specDigest !== trace.approvedSpecDigest

        if (specDriftDetected && !trace.specDriftDetected) {
          updatedTrace = {
            ...updatedTrace,
            specDriftDetected: true,
            updatedAt: nowIso,
          }
          store.updateTrace(updatedTrace)
        }

        if (existingPr) {
          if (existingPr.changeId !== input.changeId) {
            throw new DeliveryConflictError(
              `PR ${input.prId} is already bound to change ${existingPr.changeId}`,
            )
          }
          const staleReason = revisionMismatchReason(existingPr, input)
          const revisionChanged = staleReason !== null
          const nextPr: StoredPullRequest = {
            ...existingPr,
            kind: input.kind,
            title: input.title,
            headSha: input.headSha,
            baseSha: input.baseSha,
            specDigest: input.specDigest,
            policyVersion: input.policyVersion,
            ciPassed: input.ciPassed,
            ownerDecisionSatisfied: input.ownerDecisionSatisfied,
            requiredApprovals: input.kind === 'fast_path' ? 1 : 2,
            staleReason: revisionChanged ? staleReason : existingPr.staleReason,
            mergeQueueStatus: revisionChanged ? 'blocked' : existingPr.mergeQueueStatus,
            peerReviewCheck: revisionChanged ? 'failed' : existingPr.peerReviewCheck,
            eligibleApprovalCount: revisionChanged ? 0 : existingPr.eligibleApprovalCount,
            updatedAt: nowIso,
          }
          const recomputed = recomputePrState(nextPr, updatedTrace, {
            preserveStaleReason: revisionChanged ? staleReason : existingPr.staleReason,
            nowIso,
          })
          const result: RegisterPrResult = {
            trace: updatedTrace,
            candidate: { ...recomputed.pr, verdicts: recomputed.verdicts },
            revisionChanged,
            noOp: false,
          }
          return { result, projectAdapter, publishCheckInput: recomputed.publishCheckInput }
        }

        const pr: StoredPullRequest = {
          prId: input.prId,
          changeId: trace.changeId,
          projectId: trace.projectId,
          kind: input.kind,
          title: input.title,
          headSha: input.headSha,
          baseSha: input.baseSha,
          specDigest: input.specDigest,
          policyVersion: input.policyVersion,
          ciPassed: input.ciPassed,
          peerReviewCheck: 'pending',
          requiredApprovals: input.kind === 'fast_path' ? 1 : 2,
          eligibleApprovalCount: 0,
          unresolvedBlockers: [],
          hasSecurityVeto: false,
          ownerDecisionSatisfied: input.ownerDecisionSatisfied,
          mergeQueueStatus: 'blocked',
          staleReason: null,
          mergedCommitSha: null,
          updatedAt: nowIso,
        }
        store.insertPr(pr)

        if (!updatedTrace.prIds.includes(pr.prId)) {
          updatedTrace = {
            ...updatedTrace,
            prIds: [...updatedTrace.prIds, pr.prId],
            stage:
              pr.kind === 'implementation' && updatedTrace.stage === 'spec_pr'
                ? 'implementation_pr'
                : updatedTrace.stage,
            updatedAt: nowIso,
          }
          store.updateTrace(updatedTrace)
        }

        const recomputed = recomputePrState(pr, updatedTrace, { nowIso })
        const result: RegisterPrResult = {
          trace: updatedTrace,
          candidate: { ...recomputed.pr, verdicts: recomputed.verdicts },
          revisionChanged: false,
          noOp: false,
        }
        return { result, projectAdapter, publishCheckInput: recomputed.publishCheckInput }
      })

      if ('early' in prep && prep.early) {
        return prep.early
      }
      await prep.projectAdapter.publishCheck(prep.publishCheckInput)
      if (input.idempotencyKey) {
        store.transaction(() => {
          store.saveIdempotency(input.idempotencyKey!, 'register_pr', payloadHash, prep.result)
        })
      }
      return prep.result
    },

    async submitVerdict(prId, input, ownerId = 'local-owner') {
      const payloadHash = hashRequestPayload({ prId, ...input })
      const prep = store.transaction(() => {
        const cached = checkIdempotency<SubmitVerdictResult>(
          store,
          input.idempotencyKey,
          'submit_verdict',
          payloadHash,
        )
        if (cached) return { early: { ...cached, noOp: true } as SubmitVerdictResult }

        const pr = store.getPr(prId)
        if (!pr) {
          throw new DeliveryNotFoundError(`PR ${prId} not found`)
        }
        ensureProjectAccess(ownerId, pr.projectId)
        const trace = store.getTrace(pr.changeId)
        if (!trace) {
          throw new DeliveryNotFoundError(`Delivery trace ${pr.changeId} not found`)
        }

        // Fail closed before mutating DB if no repo/adapter is configured for this project.
        const projectAdapter = resolveProjectAdapter(pr.projectId)

        const eligibility = evaluateVerdictEligibility(pr, input)
        const nowIso = new Date(clock()).toISOString()
        const verdict: ReviewVerdict = {
          verdictId: input.verdictId ?? `vrd-${randomUUID().slice(0, 8)}`,
          prId: pr.prId,
          reviewerId: input.reviewerId,
          role: input.role,
          isIndependent: input.isIndependent,
          isShadow: input.isShadow,
          isContributorOrAlias: input.isContributorOrAlias,
          verdict: input.verdict,
          headSha: input.headSha,
          baseSha: input.baseSha,
          specDigest: input.specDigest,
          policyVersion: input.policyVersion,
          scopeChecked: input.scopeChecked,
          omissions: input.omissions,
          eligible: eligibility.eligible,
          ineligibilityReason: eligibility.ineligibilityReason,
          recordedAt: nowIso,
        }
        store.insertVerdict(verdict)

        const recomputed = recomputePrState(pr, trace, { nowIso })
        const result: SubmitVerdictResult = {
          candidate: { ...recomputed.pr, verdicts: recomputed.verdicts },
          verdict,
          noOp: false,
        }
        return { result, projectAdapter, publishCheckInput: recomputed.publishCheckInput }
      })

      if ('early' in prep && prep.early) {
        return prep.early
      }
      await prep.projectAdapter.publishCheck(prep.publishCheckInput)
      if (input.idempotencyKey) {
        store.transaction(() => {
          store.saveIdempotency(input.idempotencyKey!, 'submit_verdict', payloadHash, prep.result)
        })
      }
      return prep.result
    },

    async queueMerge(prId, input, ownerId = 'local-owner') {
      const payloadHash = hashRequestPayload({ prId, ...input })
      const prep = store.transaction(() => {
        const cached = checkIdempotency<QueueMergeServiceResult>(
          store,
          input.idempotencyKey,
          'queue_merge',
          payloadHash,
        )
        if (cached) {
          return { kind: 'early' as const, early: { ...cached, noOp: true } as QueueMergeServiceResult }
        }

        // Only trusted merge service may queue merges
        if (input.actor !== 'merge_service') {
          throw new DeliveryForbiddenError('Only the trusted merge_service may queue merges.')
        }

        const pr = store.getPr(prId)
        if (!pr) {
          throw new DeliveryNotFoundError(`PR ${prId} not found`)
        }
        ensureProjectAccess(ownerId, pr.projectId)
        const trace = store.getTrace(pr.changeId)
        if (!trace) {
          throw new DeliveryNotFoundError(`Delivery trace ${pr.changeId} not found`)
        }

        const projectAdapter = resolveProjectAdapter(pr.projectId)
        const nowIso = new Date(clock()).toISOString()

        if (
          trace.changeId.startsWith('goal-') &&
          (trace.autonomyLevel < 3 ||
            trace.riskTier !== 'low' ||
            !options.canQueueGoal?.(trace.projectId, trace.changeId, prId))
        ) {
          throw new DeliveryPolicyError(
            'Manager policy requires a verified human merge or additional evidence.',
          )
        }
        // Spec-first check
        if (pr.kind === 'implementation' && !trace.specApproved) {
          throw new DeliveryPolicyError(
            'Cannot queue implementation PR while specApproved is false.',
          )
        }

        // Revision binding check when caller supplies expected candidate revision
        const suppliedRev = {
          headSha: input.headSha ?? pr.headSha,
          baseSha: input.baseSha ?? pr.baseSha,
          specDigest: input.specDigest ?? pr.specDigest,
          policyVersion: input.policyVersion ?? pr.policyVersion,
        }
        const mismatch = revisionMismatchReason(pr, suppliedRev)
        if (mismatch) {
          const staleRecomputed = recomputePrState(
            { ...pr, mergeQueueStatus: 'blocked', peerReviewCheck: 'failed', staleReason: mismatch },
            trace,
            { preserveStaleReason: mismatch, nowIso },
          )
          return {
            kind: 'mismatch' as const,
            mismatchError: mismatch,
            projectAdapter,
            publishCheckInput: staleRecomputed.publishCheckInput,
          }
        }

        const recomputed = recomputePrState(pr, trace, { nowIso })
        const currentPr = recomputed.pr

        if (currentPr.staleReason) {
          throw new DeliveryPolicyError(currentPr.staleReason)
        }
        if (currentPr.hasSecurityVeto) {
          throw new DeliveryPolicyError('Merge blocked by unresolved security veto.')
        }
        if (currentPr.unresolvedBlockers.some((b) => b.startsWith('Changes requested by '))) {
          throw new DeliveryPolicyError('Merge blocked by unresolved requested changes.')
        }
        if (currentPr.unresolvedBlockers.some((b) => b.startsWith('Spec digest drift'))) {
          throw new DeliveryPolicyError('Merge blocked by spec digest drift.')
        }
        if (!currentPr.ciPassed) {
          throw new DeliveryPolicyError('Merge blocked because required CI checks have not passed.')
        }
        if (!currentPr.ownerDecisionSatisfied) {
          throw new DeliveryPolicyError('Merge blocked until required owner decision is satisfied.')
        }
        if (currentPr.eligibleApprovalCount < currentPr.requiredApprovals) {
          throw new DeliveryPolicyError(
            `Merge blocked: need ${currentPr.requiredApprovals} distinct eligible approval${currentPr.requiredApprovals === 1 ? '' : 's'}, have ${currentPr.eligibleApprovalCount}.`,
          )
        }
        if (currentPr.peerReviewCheck !== 'passed') {
          throw new DeliveryPolicyError('Merge blocked because dam/peer-review check has not passed.')
        }

        return {
          kind: 'proceed' as const,
          projectAdapter,
          publishCheckInput: recomputed.publishCheckInput,
          currentPr,
          trace,
          verdicts: recomputed.verdicts,
          nowIso,
        }
      })

      if (prep.kind === 'early') {
        return prep.early
      }
      if (prep.kind === 'mismatch') {
        await prep.projectAdapter.publishCheck(prep.publishCheckInput)
        throw new DeliveryPolicyError(prep.mismatchError)
      }

      // Perform all external GitHub/adapter I/O strictly outside SQLite transactions.
      await prep.projectAdapter.publishCheck(prep.publishCheckInput)
      const adapterRes = await prep.projectAdapter.queueMerge({
        prId: prep.currentPr.prId,
        changeId: prep.currentPr.changeId,
        headSha: prep.currentPr.headSha,
        baseSha: prep.currentPr.baseSha,
        specDigest: prep.currentPr.specDigest,
        policyVersion: prep.currentPr.policyVersion,
        shadowComparisonMode: prep.trace.shadowComparisonMode,
        mergeNow: input.mergeNow,
      })

      return store.transaction(() => {
        const currentPr = store.getPr(prId) ?? prep.currentPr
        const trace = store.getTrace(prep.trace.changeId) ?? prep.trace
        const nowIso = prep.nowIso

        let nextTrace = trace
        let nextPr = currentPr
        let receipt: DeliveryReceipt
        let merged = false

        if (adapterRes.shadowOnly || trace.shadowComparisonMode) {
          nextPr = {
            ...currentPr,
            mergeQueueStatus: 'queued',
            mergedCommitSha: null,
            updatedAt: nowIso,
          }
          store.updatePr(nextPr)
          receipt = {
            receiptId: `rcpt-del-${randomUUID().slice(0, 8)}`,
            changeId: trace.changeId,
            kind: 'shadow_verdict',
            candidateSha: currentPr.headSha,
            specDigest: currentPr.specDigest,
            actor: 'merge_service',
            summary: `Shadow verdict recorded for ${currentPr.prId} (shadowComparisonMode enabled; merge suppressed, decision ${trace.decisionId}).`,
            recordedAt: nowIso,
          }
          store.insertReceipt(receipt)
        } else if (input.mergeNow && adapterRes.mergedCommitSha) {
          merged = true
          nextPr = {
            ...currentPr,
            mergeQueueStatus: 'merged',
            mergedCommitSha: adapterRes.mergedCommitSha,
            updatedAt: nowIso,
          }
          store.updatePr(nextPr)

          if (currentPr.kind === 'spec') {
            nextTrace = {
              ...trace,
              specApproved: true,
              approvedSpecDigest: currentPr.specDigest,
              stage: 'implementation_pr',
              updatedAt: nowIso,
            }
          } else {
            const nextMergedCount = trace.implementationPrsMerged + 1
            nextTrace = {
              ...trace,
              implementationPrsMerged: nextMergedCount,
              stage:
                nextMergedCount >= trace.implementationPrsTotal ? 'merge_queue' : 'implementation_pr',
              parentIssueOpen: true,
              updatedAt: nowIso,
            }
          }
          store.updateTrace(nextTrace)

          receipt = {
            receiptId: `rcpt-del-${randomUUID().slice(0, 8)}`,
            changeId: trace.changeId,
            kind: 'merged',
            candidateSha: adapterRes.mergedCommitSha,
            specDigest: currentPr.specDigest,
            actor: 'merge_service',
            summary: `Merged ${currentPr.prId} (${currentPr.kind}) at ${adapterRes.mergedCommitSha} for decision ${trace.decisionId}.`,
            recordedAt: nowIso,
          }
          store.insertReceipt(receipt)
        } else {
          nextPr = {
            ...currentPr,
            mergeQueueStatus: 'queued',
            updatedAt: nowIso,
          }
          store.updatePr(nextPr)
          nextTrace = {
            ...trace,
            stage: currentPr.kind === 'spec' ? trace.stage : 'merge_queue',
            updatedAt: nowIso,
          }
          store.updateTrace(nextTrace)
          receipt = {
            receiptId: `rcpt-del-${randomUUID().slice(0, 8)}`,
            changeId: trace.changeId,
            kind: 'queued_merge',
            candidateSha: currentPr.headSha,
            specDigest: currentPr.specDigest,
            actor: 'merge_service',
            summary: `Queued exact approved candidate (dam/peer-review passed, ${currentPr.eligibleApprovalCount} distinct approval${currentPr.eligibleApprovalCount === 1 ? '' : 's'}, decision ${trace.decisionId}).`,
            recordedAt: nowIso,
          }
          store.insertReceipt(receipt)
        }

        const result: QueueMergeServiceResult = {
          trace: nextTrace,
          candidate: { ...nextPr, verdicts: prep.verdicts },
          receipt,
          shadowOnly: adapterRes.shadowOnly || trace.shadowComparisonMode,
          merged,
          noOp: false,
        }
        if (input.idempotencyKey) {
          store.saveIdempotency(input.idempotencyKey, 'queue_merge', payloadHash, result)
        }
        return result
      })
    },

    async archiveTrace(changeId, input, ownerId = 'local-owner') {
      const payloadHash = hashRequestPayload({ changeId, ...input })
      const prep = store.transaction(() => {
        const cached = checkIdempotency<ArchiveTraceResult>(
          store,
          input.idempotencyKey,
          'archive_trace',
          payloadHash,
        )
        if (cached) return { early: { ...cached, noOp: true } as ArchiveTraceResult }

        const trace = store.getTrace(changeId)
        if (!trace) {
          throw new DeliveryNotFoundError(`Delivery trace ${changeId} not found`)
        }
        ensureProjectAccess(ownerId, trace.projectId)

        // Exactly-once archive: replay returns existing archive receipt without invoking adapter again
        if (trace.archivedOnce) {
          const existingReceipt =
            (trace.releaseReceiptId ? store.getReceipt(trace.releaseReceiptId) : null) ??
            store.listReceipts({ changeId }).find((r) => r.kind === 'archived')
          if (!existingReceipt) {
            throw new DeliveryConflictError(`Trace ${changeId} is already archived`)
          }
          const result: ArchiveTraceResult = {
            trace,
            receipt: existingReceipt,
            noOp: true,
          }
          if (input.idempotencyKey) {
            store.saveIdempotency(input.idempotencyKey, 'archive_trace', payloadHash, result)
          }
          return { early: result }
        }

        if (changeId.startsWith('goal-')) {
          throw new DeliveryPolicyError('Verify the GitHub archive and parent closure in Manager.')
        }
        if (!trace.specApproved) {
          throw new DeliveryPolicyError('Cannot archive change before spec is approved.')
        }
        if (trace.implementationPrsMerged < trace.implementationPrsTotal) {
          throw new DeliveryPolicyError(
            `Parent issue ${trace.parentIssueId} must remain open until all implementation PRs merge (${trace.implementationPrsMerged}/${trace.implementationPrsTotal}).`,
          )
        }

        const projectAdapter = resolveProjectAdapter(trace.projectId)
        const mergedShas = store
          .listPrs({ changeId })
          .map((p) => p.mergedCommitSha)
          .filter((sha): sha is string => Boolean(sha))
        const specDigest = trace.approvedSpecDigest ?? 'sha256:unknown'

        return { projectAdapter, trace, mergedShas, specDigest }
      })

      if ('early' in prep && prep.early) {
        return prep.early
      }

      // External GitHub/adapter I/O strictly outside SQLite transactions.
      const archiveRes = await prep.projectAdapter.archiveCommit({
        changeId,
        specDigest: prep.specDigest,
        mergedShas: prep.mergedShas,
      })

      return store.transaction(() => {
        const trace = store.getTrace(changeId) ?? prep.trace
        if (trace.archivedOnce) {
          const existingReceipt =
            (trace.releaseReceiptId ? store.getReceipt(trace.releaseReceiptId) : null) ??
            store.listReceipts({ changeId }).find((r) => r.kind === 'archived')
          if (!existingReceipt) {
            throw new DeliveryConflictError(`Trace ${changeId} is already archived`)
          }
          return { trace, receipt: existingReceipt, noOp: true }
        }

        const nowIso = new Date(clock()).toISOString()
        const receipt: DeliveryReceipt = {
          receiptId: `rcpt-del-${randomUUID().slice(0, 8)}`,
          changeId,
          kind: 'archived',
          candidateSha: archiveRes.archiveCommitSha,
          specDigest: prep.specDigest,
          actor: input.actor,
          summary:
            input.summary ??
            `Final single archive commit ${archiveRes.archiveCommitSha} landed for decision ${trace.decisionId}; parent issue ${trace.parentIssueId} closed.`,
          recordedAt: nowIso,
        }
        store.insertReceipt(receipt)

        const updatedTrace: DeliveryTraceRecord = {
          ...trace,
          stage: 'archived',
          parentIssueOpen: false,
          archiveCommitSha: archiveRes.archiveCommitSha,
          archivedOnce: true,
          releaseReceiptId: receipt.receiptId,
          updatedAt: nowIso,
        }
        store.updateTrace(updatedTrace)

        const result: ArchiveTraceResult = {
          trace: updatedTrace,
          receipt,
          noOp: false,
        }
        if (input.idempotencyKey) {
          store.saveIdempotency(input.idempotencyKey, 'archive_trace', payloadHash, result)
        }
        return result
      })
    },

    async rollbackTrace(changeId, input, ownerId = 'local-owner') {
      const payloadHash = hashRequestPayload({ changeId, ...input })
      const prep = store.transaction(() => {
        const cached = checkIdempotency<RollbackTraceResult>(
          store,
          input.idempotencyKey,
          'rollback_trace',
          payloadHash,
        )
        if (cached) return { early: { ...cached, noOp: true } as RollbackTraceResult }

        const trace = store.getTrace(changeId)
        if (!trace) {
          throw new DeliveryNotFoundError(`Delivery trace ${changeId} not found`)
        }
        ensureProjectAccess(ownerId, trace.projectId)

        const projectAdapter = resolveProjectAdapter(trace.projectId)
        const candidateSha = input.candidateSha ?? trace.archiveCommitSha ?? `head-${trace.changeId}`
        const specDigest = trace.approvedSpecDigest ?? 'sha256:unknown'
        const reason = input.reason ?? `Rollback requested for change ${trace.changeId}.`

        return { projectAdapter, trace, candidateSha, specDigest, reason }
      })

      if ('early' in prep && prep.early) {
        return prep.early
      }

      // External GitHub/adapter I/O strictly outside SQLite transactions.
      const rollbackRes = await prep.projectAdapter.rollbackCommit({
        changeId,
        candidateSha: prep.candidateSha,
        specDigest: prep.specDigest,
        reason: prep.reason,
      })

      return store.transaction(() => {
        const trace = store.getTrace(changeId) ?? prep.trace
        const nowIso = new Date(clock()).toISOString()
        const receipt: DeliveryReceipt = {
          receiptId: `rcpt-del-${randomUUID().slice(0, 8)}`,
          changeId,
          kind: 'rolled_back',
          candidateSha: rollbackRes.rollbackCommitSha,
          specDigest: prep.specDigest,
          actor: input.actor,
          summary: `${prep.reason} (rollback commit ${rollbackRes.rollbackCommitSha})`,
          recordedAt: nowIso,
        }
        store.insertReceipt(receipt)

        const updatedTrace: DeliveryTraceRecord = {
          ...trace,
          stage: 'rolled_back',
          rollbackReceiptId: receipt.receiptId,
          updatedAt: nowIso,
        }
        store.updateTrace(updatedTrace)

        const result: RollbackTraceResult = {
          trace: updatedTrace,
          receipt,
          noOp: false,
        }
        if (input.idempotencyKey) {
          store.saveIdempotency(input.idempotencyKey, 'rollback_trace', payloadHash, result)
        }
        return result
      })
    },
  }
}
