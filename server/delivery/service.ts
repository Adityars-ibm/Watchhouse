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
import { formatLogError, logWarn } from '../logger.ts'
import { sanitizeSummary } from '../runs/validation.ts'
import type { DeliveryStore, StoredPullRequest } from '../store/delivery-store.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import { DEFAULT_REVIEW_APPROVAL_POLICY } from '../../contracts/governance-v1.ts'
import {
  buildIdempotencyKey,
  type LedgerService,
} from '../governance/ledger-service.ts'

export const REVIEW_APPROVAL_POLICY = DEFAULT_REVIEW_APPROVAL_POLICY
import {
  createDisposableRepoAdapter,
  type DeliveryRepoAdapter,
  type FetchCheckStatusResult,
  type FetchIssueStatusResult,
  type PublishCheckInput,
  type PublishPrCommentInput,
} from './adapter.ts'
import { sanitizeBody } from './github-adapter.ts'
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
  ledger?: LedgerService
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

export type SyncPrCiResult = {
  candidate: PullRequestCandidate
  trace: DeliveryTraceRecord
  sync: FetchCheckStatusResult
  changed: boolean
}

export type SyncIssueStatusResult = {
  trace: DeliveryTraceRecord
  sync: FetchIssueStatusResult
  changed: boolean
  warning?: string
}

export type PublishRoomCommentInput = {
  projectId: string
  workRef: string
  body: string
  kind: 'room_reveal' | 'room_decision' | 'demo_feedback'
  tag?: string
}

export type PublishRoomCommentResult = {
  posted: boolean
  prId: string | null
  changeId: string | null
  reason?: string
}

export type FormatVerdictCommentInput = {
  verdict: ReviewVerdict
  candidate: PullRequestCandidate
  bindingId?: string
  scenarioResults?: string[]
  findings?: string[]
}

export function formatVerdictComment(input: FormatVerdictCommentInput): string {
  const { verdict, candidate } = input
  const identity =
    input.bindingId && input.bindingId !== verdict.reviewerId
      ? `${verdict.reviewerId} (\`${input.bindingId}\`)`
      : verdict.reviewerId
  const verdictLabel = verdict.verdict === 'veto' ? '`veto` (block)' : `\`${verdict.verdict}\``
  const modeLabel = verdict.isShadow ? 'shadow (non-gating)' : 'active'
  const eligibilityLabel = verdict.eligible
    ? 'yes'
    : `no${verdict.ineligibilityReason ? ` — ${verdict.ineligibilityReason}` : ''}`
  const omissionsText =
    verdict.omissions.length > 0
      ? verdict.omissions.map((item) => `- ${item}`).join('\n')
      : '- None'
  const findingsList =
    input.findings && input.findings.length > 0 ? input.findings : candidate.unresolvedBlockers
  const findingsText =
    findingsList.length > 0 ? findingsList.map((item) => `- ${item}`).join('\n') : '- None'

  const lines = [
    `**[Watchhouse Review · ${identity} (${verdict.role})]**`,
    '',
    `- **Verdict:** ${verdictLabel}`,
    `- **Mode:** ${modeLabel}`,
    `- **Eligible:** ${eligibilityLabel}`,
    `- **Peer review check:** \`${candidate.peerReviewCheck}\` (${candidate.eligibleApprovalCount}/${candidate.requiredApprovals} eligible approvals)`,
    `- **Head SHA:** \`${verdict.headSha}\``,
    `- **Base SHA:** \`${verdict.baseSha}\``,
    `- **Spec digest:** \`${verdict.specDigest}\` (policy \`${verdict.policyVersion}\`)`,
    `- **Verdict ID:** \`${verdict.verdictId}\``,
    '',
    '**Scope checked**',
    verdict.scopeChecked || 'Not specified',
    '',
    '**Omissions**',
    omissionsText,
  ]

  if (input.scenarioResults && input.scenarioResults.length > 0) {
    lines.push(
      '',
      '**Scenario results**',
      input.scenarioResults.map((item) => `- ${item}`).join('\n'),
    )
  }

  lines.push('', '**Findings / blockers**', findingsText)

  return sanitizeBody(lines.join('\n'))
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
  publishRoomComment(input: PublishRoomCommentInput): Promise<PublishRoomCommentResult>
  syncPrCi(prId: string, ownerId?: string): Promise<SyncPrCiResult>
  syncIssueStatus(changeId: string, ownerId?: string): Promise<SyncIssueStatusResult>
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
    ledger,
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

  function pickTargetPrForTrace(
    trace: DeliveryTraceRecord,
    prs: StoredPullRequest[],
  ): StoredPullRequest | null {
    if (prs.length === 0) return null
    const sorted = [...prs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    if (!trace.specApproved) {
      const openSpec = sorted.find((pr) => pr.kind === 'spec' && pr.mergeQueueStatus !== 'merged')
      if (openSpec) return openSpec
      const anySpec = sorted.find((pr) => pr.kind === 'spec')
      if (anySpec) return anySpec
    }
    const openImpl = sorted.find(
      (pr) => pr.kind !== 'spec' && pr.mergeQueueStatus !== 'merged',
    )
    if (openImpl) return openImpl
    const openAny = sorted.find((pr) => pr.mergeQueueStatus !== 'merged')
    return openAny ?? sorted[0] ?? null
  }

  function logCommentMirrorWarning(
    event: string,
    meta: Record<string, string | null | undefined>,
    err: unknown,
  ): void {
    logWarn(
      event,
      {
        ...meta,
        error: formatLogError(err, 400),
      },
      clock,
    )
  }

  function hydratePr(pr: StoredPullRequest): PullRequestCandidate {
    const verdicts = store.listVerdictsByPr(pr.prId)
    if (pr.staleReason !== null) {
      return {
        ...pr,
        eligibleApprovalCount: 0,
        peerReviewCheck: pr.peerReviewCheck === 'passed' ? 'failed' : pr.peerReviewCheck,
        mergeQueueStatus:
          pr.mergeQueueStatus === 'queued' || pr.mergeQueueStatus === 'merged'
            ? 'blocked'
            : pr.mergeQueueStatus,
        verdicts,
      }
    }
    return {
      ...pr,
      verdicts,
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
      } else if (v.verdict === 'approve' && !v.isShadow) {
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
        pr.requiredApprovals === 1
          ? 'Need 1 distinct eligible independent approval (fast_path non-functional low-risk only).'
          : `Need ${pr.requiredApprovals} distinct eligible independent approvals from any active non-author role (e.g., QA + Architect, Security, or Research).`,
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
    if (pr.mergeQueueStatus !== 'merged' && pr.mergeQueueStatus !== 'rejected') {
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
      eligibleApprovalCount:
        pr.mergeQueueStatus === 'rejected' || staleReason !== null ? 0 : eligibleApprovalCount,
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

        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: trace.projectId,
            idempotencyKey: buildIdempotencyKey('delivery', 'trace_created', input.idempotencyKey ?? trace.changeId),
            timestamp: nowIso,
            actor: { actorId: ownerId, actorKind: 'owner' },
            correlationId: trace.changeId,
            source: 'delivery',
            action: 'delivery.trace_created',
            eventType: 'release',
            summary: `Created delivery trace ${trace.changeId} (${trace.riskTier} risk, issue ${trace.parentIssueId}).`,
            result: 'recorded',
            highRisk: false,
            evidenceRefs: [{ kind: 'delivery_trace', id: trace.changeId }],
            payload: {
              changeId: trace.changeId,
              parentIssueId: trace.parentIssueId,
              decisionId: trace.decisionId,
              riskTier: trace.riskTier,
              autonomyLevel: trace.autonomyLevel,
              specApproved: trace.specApproved,
            },
          })
        }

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

        // Fast-path eligibility (BUG-016): strictly non-functional low-risk changes may use requiredApprovals: 1
        if (
          input.kind === 'fast_path' &&
          (trace.riskTier !== 'low' || input.nonFunctionalLowRisk !== true)
        ) {
          throw new DeliveryPolicyError(
            `Fast-path single approval (requiredApprovals: 1) is strictly restricted to non-functional low-risk changes. ${DEFAULT_REVIEW_APPROVAL_POLICY.summary}`,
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
      if (ledger) {
        ledger.recordLedgerEvent({
          projectId: prep.result.candidate.projectId,
          idempotencyKey: buildIdempotencyKey(
            'delivery',
            'pr_registered',
            input.idempotencyKey ?? `${prep.result.candidate.prId}:${prep.result.candidate.headSha}`,
          ),
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: prep.result.candidate.changeId,
          source: 'delivery',
          action: 'delivery.pr_registered',
          eventType: 'review',
          summary: `Registered ${prep.result.candidate.kind} PR ${prep.result.candidate.prId} (requiredApprovals: ${prep.result.candidate.requiredApprovals}).`,
          result: 'recorded',
          highRisk: false,
          evidenceRefs: [
            { kind: 'pr', id: prep.result.candidate.prId },
            { kind: 'delivery_trace', id: prep.result.candidate.changeId },
          ],
          payload: {
            prId: prep.result.candidate.prId,
            changeId: prep.result.candidate.changeId,
            kind: prep.result.candidate.kind,
            headSha: prep.result.candidate.headSha,
            baseSha: prep.result.candidate.baseSha,
            specDigest: prep.result.candidate.specDigest,
            requiredApprovals: prep.result.candidate.requiredApprovals,
            revisionChanged: prep.result.revisionChanged,
            policySummary: DEFAULT_REVIEW_APPROVAL_POLICY.summary,
          },
        })
      }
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
        return {
          result,
          projectAdapter,
          publishCheckInput: recomputed.publishCheckInput,
          publishCommentInput: {
            prId: pr.prId,
            changeId: pr.changeId,
            kind: 'verdict' as const,
            tag: `verdict:${verdict.verdict}:${verdict.isShadow ? 'shadow' : 'active'}`,
            body: formatVerdictComment({
              verdict,
              candidate: result.candidate,
            }),
          } satisfies PublishPrCommentInput,
        }
      })

      if ('early' in prep && prep.early) {
        return prep.early
      }
      await prep.projectAdapter.publishCheck(prep.publishCheckInput)
      if (ledger) {
        const v = prep.result.verdict
        const c = prep.result.candidate
        ledger.recordLedgerEvent({
          projectId: c.projectId,
          idempotencyKey: buildIdempotencyKey('delivery', 'verdict_submitted', input.idempotencyKey ?? v.verdictId),
          actor: { actorId: v.reviewerId, actorKind: 'agent' },
          correlationId: c.changeId,
          source: 'delivery',
          action: 'delivery.verdict_submitted',
          eventType: 'review',
          summary: `Verdict ${v.verdict} by ${v.reviewerId} (${v.role}) on ${c.prId} (${v.eligible ? 'eligible' : 'ineligible'}; ${c.eligibleApprovalCount}/${c.requiredApprovals} approvals).`,
          result:
            v.verdict === 'veto'
              ? 'blocked'
              : v.verdict === 'request_changes'
                ? 'denied'
                : v.eligible
                  ? 'allowed'
                  : 'recorded',
          highRisk: false,
          evidenceRefs: [
            { kind: 'pr', id: c.prId },
            { kind: 'verdict', id: v.verdictId },
          ],
          payload: {
            prId: c.prId,
            changeId: c.changeId,
            verdictId: v.verdictId,
            reviewerId: v.reviewerId,
            role: v.role,
            verdict: v.verdict,
            eligible: v.eligible,
            ineligibilityReason: v.ineligibilityReason,
            isShadow: v.isShadow,
            headSha: v.headSha,
            requiredApprovals: c.requiredApprovals,
            eligibleApprovalCount: c.eligibleApprovalCount,
            peerReviewCheck: c.peerReviewCheck,
          },
        })
      }
      if (typeof prep.projectAdapter.publishPrComment === 'function') {
        try {
          await prep.projectAdapter.publishPrComment(prep.publishCommentInput)
        } catch (err) {
          logCommentMirrorWarning(
            'delivery_verdict_comment_mirror_failed',
            { prId: prep.publishCommentInput.prId, changeId: prep.publishCommentInput.changeId },
            err,
          )
        }
      }
      if (input.idempotencyKey) {
        store.transaction(() => {
          store.saveIdempotency(input.idempotencyKey!, 'submit_verdict', payloadHash, prep.result)
        })
      }
      return prep.result
    },

    async publishRoomComment(input) {
      const workRef = input.workRef.trim()
      if (!workRef) {
        return { posted: false, prId: null, changeId: null, reason: 'missing_work_ref' }
      }

      let targetPr: StoredPullRequest | null = null
      let targetChangeId: string | null = null

      const trace = store.getTrace(workRef)
      if (trace && trace.projectId === input.projectId) {
        targetChangeId = trace.changeId
        targetPr = pickTargetPrForTrace(
          trace,
          store.listPrs({ changeId: trace.changeId, projectId: input.projectId }),
        )
      }

      if (!targetPr) {
        const directPr = store.getPr(workRef)
        if (directPr && directPr.projectId === input.projectId) {
          targetPr = directPr
          targetChangeId = directPr.changeId
        }
      }

      if (!targetPr) {
        const matchingTrace = store
          .listTraces(input.projectId)
          .find((t) => t.decisionId === workRef || t.parentIssueId === workRef)
        if (matchingTrace) {
          targetChangeId = matchingTrace.changeId
          targetPr = pickTargetPrForTrace(
            matchingTrace,
            store.listPrs({ changeId: matchingTrace.changeId, projectId: input.projectId }),
          )
        }
      }

      if (!targetPr || !targetChangeId) {
        return { posted: false, prId: null, changeId: targetChangeId, reason: 'no_linked_pr' }
      }

      let projectAdapter: DeliveryRepoAdapter
      try {
        projectAdapter = resolveProjectAdapter(input.projectId)
      } catch (err) {
        logCommentMirrorWarning(
          'delivery_room_comment_adapter_unavailable',
          { projectId: input.projectId, prId: targetPr.prId, changeId: targetChangeId },
          err,
        )
        return {
          posted: false,
          prId: targetPr.prId,
          changeId: targetChangeId,
          reason: 'adapter_unavailable',
        }
      }

      if (typeof projectAdapter.publishPrComment !== 'function') {
        return {
          posted: false,
          prId: targetPr.prId,
          changeId: targetChangeId,
          reason: 'comments_unsupported',
        }
      }

      const body = sanitizeBody(input.body)
      if (!body) {
        return {
          posted: false,
          prId: targetPr.prId,
          changeId: targetChangeId,
          reason: 'empty_body',
        }
      }

      try {
        await projectAdapter.publishPrComment({
          prId: targetPr.prId,
          changeId: targetChangeId,
          body,
          kind: input.kind,
          tag: input.tag,
        })
        return { posted: true, prId: targetPr.prId, changeId: targetChangeId }
      } catch (err) {
        logCommentMirrorWarning(
          'delivery_room_comment_mirror_failed',
          {
            projectId: input.projectId,
            prId: targetPr.prId,
            changeId: targetChangeId,
            kind: input.kind,
          },
          err,
        )
        return {
          posted: false,
          prId: targetPr.prId,
          changeId: targetChangeId,
          reason: 'publish_failed',
        }
      }
    },

    async syncPrCi(prId, ownerId = 'local-owner') {
      const prep = store.transaction(() => {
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
        return { pr, trace, projectAdapter }
      })

      if (typeof prep.projectAdapter.fetchCheckStatus !== 'function') {
        return {
          candidate: hydratePr(prep.pr),
          trace: prep.trace,
          sync: {
            headSha: prep.pr.headSha,
            ciPassed: prep.pr.ciPassed,
            state: 'unknown',
            summary: 'Configured adapter does not support live CI status sync.',
            checkCount: 0,
            recordedAt: new Date(clock()).toISOString(),
          },
          changed: false,
        }
      }

      // Perform external GitHub/adapter I/O strictly outside SQLite transactions.
      const syncResult = await prep.projectAdapter.fetchCheckStatus(prep.pr.headSha)

      return store.transaction(() => {
        const currentPr = store.getPr(prId)
        if (!currentPr) {
          throw new DeliveryNotFoundError(`PR ${prId} not found`)
        }
        const currentTrace = store.getTrace(currentPr.changeId)
        if (!currentTrace) {
          throw new DeliveryNotFoundError(`Delivery trace ${currentPr.changeId} not found`)
        }
        if (currentPr.headSha !== prep.pr.headSha) {
          return {
            candidate: hydratePr(currentPr),
            trace: currentTrace,
            sync: {
              ...syncResult,
              ciPassed: currentPr.ciPassed,
              state: 'unknown' as const,
              summary: `PR head SHA changed during CI sync (${prep.pr.headSha} -> ${currentPr.headSha}); retry sync.`,
            },
            changed: false,
          }
        }
        const changed = currentPr.ciPassed !== syncResult.ciPassed
        if (!changed) {
          return {
            candidate: hydratePr(currentPr),
            trace: currentTrace,
            sync: syncResult,
            changed: false,
          }
        }
        const nowIso = new Date(clock()).toISOString()
        const recomputed = recomputePrState(
          { ...currentPr, ciPassed: syncResult.ciPassed },
          currentTrace,
          { nowIso },
        )
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: currentPr.projectId,
            idempotencyKey: buildIdempotencyKey('delivery', 'ci_synced', currentPr.prId, currentPr.headSha, syncResult.state, nowIso),
            timestamp: nowIso,
            actor: { actorId: ownerId, actorKind: 'owner' },
            correlationId: currentPr.changeId,
            source: 'delivery',
            action: 'delivery.ci_synced',
            eventType: 'policy_check',
            summary: `CI status synced for ${currentPr.prId}: ${syncResult.state} (ciPassed=${syncResult.ciPassed}).`,
            result:
              syncResult.state === 'unknown'
                ? 'unknown'
                : syncResult.ciPassed
                  ? 'succeeded'
                  : 'failed',
            highRisk: false,
            gap:
              syncResult.state === 'unknown'
                ? {
                    code: 'provider_unavailable',
                    field: 'ciStatus',
                    message: 'CI status returned unknown during sync.',
                  }
                : null,
            evidenceRefs: [{ kind: 'pr', id: currentPr.prId }],
            payload: {
              prId: currentPr.prId,
              headSha: currentPr.headSha,
              state: syncResult.state,
              ciPassed: syncResult.ciPassed,
              checkCount: syncResult.checkCount,
              changed: true,
            },
          })
        }
        return {
          candidate: { ...recomputed.pr, verdicts: recomputed.verdicts },
          trace: currentTrace,
          sync: syncResult,
          changed: true,
        }
      })
    },

    async syncIssueStatus(changeId, ownerId = 'local-owner') {
      const prep = store.transaction(() => {
        const trace = store.getTrace(changeId)
        if (!trace) {
          throw new DeliveryNotFoundError(`Delivery trace ${changeId} not found`)
        }
        ensureProjectAccess(ownerId, trace.projectId)
        const projectAdapter = resolveProjectAdapter(trace.projectId)
        return { trace, projectAdapter }
      })

      if (!prep.projectAdapter.fetchIssueStatus) {
        return {
          trace: prep.trace,
          sync: {
            parentIssueId: prep.trace.parentIssueId,
            open: prep.trace.parentIssueOpen,
            state: 'unknown',
            recordedAt: new Date(clock()).toISOString(),
          },
          changed: false,
        }
      }

      const syncResult = await prep.projectAdapter.fetchIssueStatus(prep.trace.parentIssueId)

      return store.transaction(() => {
        const currentTrace = store.getTrace(changeId)
        if (!currentTrace) {
          throw new DeliveryNotFoundError(`Delivery trace ${changeId} not found`)
        }
        if (syncResult.state === 'closed') {
          if (currentTrace.implementationPrsMerged < currentTrace.implementationPrsTotal) {
            return {
              trace: currentTrace,
              sync: syncResult,
              changed: false,
              warning: `Parent issue ${currentTrace.parentIssueId} is closed on GitHub, but ${currentTrace.implementationPrsMerged}/${currentTrace.implementationPrsTotal} implementation PRs are merged.`,
            }
          }
          if (currentTrace.parentIssueOpen) {
            const updated: DeliveryTraceRecord = {
              ...currentTrace,
              parentIssueOpen: false,
              updatedAt: new Date(clock()).toISOString(),
            }
            store.updateTrace(updated)
            return {
              trace: updated,
              sync: syncResult,
              changed: true,
            }
          }
          return {
            trace: currentTrace,
            sync: syncResult,
            changed: false,
          }
        }
        if (
          syncResult.state === 'open' &&
          !currentTrace.archivedOnce &&
          !currentTrace.parentIssueOpen
        ) {
          const updated: DeliveryTraceRecord = {
            ...currentTrace,
            parentIssueOpen: true,
            updatedAt: new Date(clock()).toISOString(),
          }
          store.updateTrace(updated)
          return {
            trace: updated,
            sync: syncResult,
            changed: true,
          }
        }
        return {
          trace: currentTrace,
          sync: syncResult,
          changed: false,
        }
      })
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
            currentPr.requiredApprovals === 1
              ? `Merge blocked: need 1 distinct eligible independent approval (fast_path non-functional low-risk only), have ${currentPr.eligibleApprovalCount}.`
              : `Merge blocked: need ${currentPr.requiredApprovals} distinct eligible independent approvals from any active non-author role (e.g., QA + Architect, Security, or Research), have ${currentPr.eligibleApprovalCount}.`,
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

      if (ledger) {
        // High-risk fail-closed guard: abort before external merge/queue call if ledger write fails.
        ledger.recordLedgerEvent({
          projectId: prep.currentPr.projectId,
          idempotencyKey: buildIdempotencyKey(
            'delivery',
            'merge_requested',
            input.idempotencyKey ?? `${prep.currentPr.prId}:${prep.currentPr.headSha}:${Boolean(input.mergeNow)}`,
          ),
          timestamp: prep.nowIso,
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: prep.currentPr.changeId,
          source: 'delivery',
          action: input.mergeNow ? 'delivery.merge_requested' : 'delivery.merge_queued_requested',
          eventType: 'release',
          summary: `High-risk ${input.mergeNow ? 'merge' : 'merge queue'} authorized for ${prep.currentPr.prId} (${prep.currentPr.eligibleApprovalCount}/${prep.currentPr.requiredApprovals} approvals).`,
          result: 'recorded',
          highRisk: true,
          evidenceRefs: [
            { kind: 'pr', id: prep.currentPr.prId },
            { kind: 'delivery_trace', id: prep.currentPr.changeId },
          ],
          payload: {
            prId: prep.currentPr.prId,
            changeId: prep.currentPr.changeId,
            headSha: prep.currentPr.headSha,
            kind: prep.currentPr.kind,
            mergeNow: Boolean(input.mergeNow),
            shadowComparisonMode: prep.trace.shadowComparisonMode,
            eligibleApprovalCount: prep.currentPr.eligibleApprovalCount,
            requiredApprovals: prep.currentPr.requiredApprovals,
          },
        })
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
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: nextPr.projectId,
            idempotencyKey: buildIdempotencyKey('delivery', 'merge_outcome', input.idempotencyKey ?? receipt.receiptId),
            timestamp: nowIso,
            actor: { actorId: 'merge_service', actorKind: 'system' },
            correlationId: trace.changeId,
            source: 'delivery',
            action: result.shadowOnly
              ? 'delivery.shadow_verdict'
              : merged
                ? 'delivery.merged'
                : 'delivery.merge_queued',
            eventType: 'release',
            summary: receipt.summary,
            result: merged ? 'succeeded' : 'recorded',
            highRisk: false,
            evidenceRefs: [
              { kind: 'pr', id: nextPr.prId },
              { kind: 'delivery_receipt', id: receipt.receiptId },
            ],
            payload: {
              prId: nextPr.prId,
              changeId: trace.changeId,
              receiptId: receipt.receiptId,
              receiptKind: receipt.kind,
              merged,
              shadowOnly: result.shadowOnly,
              candidateSha: receipt.candidateSha,
            },
          })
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

      if (ledger) {
        // High-risk fail-closed guard before archive commit.
        ledger.recordLedgerEvent({
          projectId: prep.trace.projectId,
          idempotencyKey: buildIdempotencyKey('delivery', 'archive_requested', input.idempotencyKey ?? changeId),
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: changeId,
          source: 'delivery',
          action: 'delivery.archive_requested',
          eventType: 'release',
          summary: `Archive requested for delivery trace ${changeId}.`,
          result: 'recorded',
          highRisk: true,
          evidenceRefs: [{ kind: 'delivery_trace', id: changeId }],
          payload: {
            changeId,
            specDigest: prep.specDigest,
            mergedShaCount: prep.mergedShas.length,
          },
        })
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
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: updatedTrace.projectId,
            idempotencyKey: buildIdempotencyKey('delivery', 'trace_archived', input.idempotencyKey ?? receipt.receiptId),
            timestamp: nowIso,
            actor: { actorId: input.actor === 'owner' ? ownerId : 'merge_service', actorKind: input.actor === 'owner' ? 'owner' : 'system' },
            correlationId: changeId,
            source: 'delivery',
            action: 'delivery.trace_archived',
            eventType: 'release',
            summary: receipt.summary,
            result: 'succeeded',
            highRisk: false,
            evidenceRefs: [
              { kind: 'delivery_trace', id: changeId },
              { kind: 'delivery_receipt', id: receipt.receiptId },
            ],
            payload: {
              changeId,
              receiptId: receipt.receiptId,
              archiveCommitSha: archiveRes.archiveCommitSha,
            },
          })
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

      if (ledger) {
        // High-risk fail-closed guard before rollback commit.
        ledger.recordLedgerEvent({
          projectId: prep.trace.projectId,
          idempotencyKey: buildIdempotencyKey('delivery', 'rollback_requested', input.idempotencyKey ?? `${changeId}:${prep.candidateSha}`),
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: changeId,
          source: 'delivery',
          action: 'delivery.rollback_requested',
          eventType: 'release',
          summary: `Rollback requested for delivery trace ${changeId}.`,
          statedRationale: prep.reason,
          result: 'recorded',
          highRisk: true,
          evidenceRefs: [{ kind: 'delivery_trace', id: changeId }],
          payload: {
            changeId,
            candidateSha: prep.candidateSha,
            specDigest: prep.specDigest,
          },
        })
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
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: updatedTrace.projectId,
            idempotencyKey: buildIdempotencyKey('delivery', 'trace_rolled_back', input.idempotencyKey ?? receipt.receiptId),
            timestamp: nowIso,
            actor: { actorId: input.actor === 'owner' ? ownerId : 'merge_service', actorKind: input.actor === 'owner' ? 'owner' : 'system' },
            correlationId: changeId,
            source: 'delivery',
            action: 'delivery.trace_rolled_back',
            eventType: 'release',
            summary: receipt.summary,
            statedRationale: prep.reason,
            result: 'succeeded',
            highRisk: false,
            evidenceRefs: [
              { kind: 'delivery_trace', id: changeId },
              { kind: 'delivery_receipt', id: receipt.receiptId },
            ],
            payload: {
              changeId,
              receiptId: receipt.receiptId,
              rollbackCommitSha: rollbackRes.rollbackCommitSha,
            },
          })
        }
        if (input.idempotencyKey) {
          store.saveIdempotency(input.idempotencyKey, 'rollback_trace', payloadHash, result)
        }
        return result
      })
    },
  }
}
