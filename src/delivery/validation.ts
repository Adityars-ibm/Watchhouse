import type {
  CheckStatus,
  DeliveryReceipt,
  DeliverySnapshot,
  DeliveryStage,
  DeliveryTraceRecord,
  MergeQueueStatus,
  PullRequestCandidate,
  ReviewVerdict,
} from '../../contracts/delivery-v1.ts'
import {
  array,
  bool,
  choice,
  count,
  id,
  nullable,
  shape,
  text,
  utc,
} from '../memory/shared.ts'

export const DELIVERY_STAGES = [
  'spec_pr',
  'implementation_pr',
  'merge_queue',
  'archived',
  'rolled_back',
] as const satisfies readonly DeliveryStage[]

export const CHECK_STATUSES = [
  'pending',
  'passed',
  'failed',
] as const satisfies readonly CheckStatus[]

export const MERGE_QUEUE_STATUSES = [
  'not_queued',
  'blocked',
  'queued',
  'merged',
  'rejected',
] as const satisfies readonly MergeQueueStatus[]

export const RECEIPT_KINDS = [
  'shadow_verdict',
  'queued_merge',
  'merged',
  'archived',
  'rolled_back',
] as const satisfies readonly DeliveryReceipt['kind'][]

export const REVIEW_ROLES = [
  'qa',
  'backend',
  'ui',
  'security',
  'architect',
  'manager',
  'research',
] as const satisfies readonly ReviewVerdict['role'][]

export const deliveryStageLabels: Record<DeliveryStage, string> = {
  spec_pr: 'G1 · Spec PR',
  implementation_pr: 'G2 · Implementation',
  merge_queue: 'G3 · Merge queue',
  archived: 'Archived',
  rolled_back: 'Rolled back',
}

export const checkStatusLabels: Record<CheckStatus, string> = {
  pending: 'Pending',
  passed: 'Passed',
  failed: 'Failed',
}

export const mergeQueueStatusLabels: Record<MergeQueueStatus, string> = {
  not_queued: 'Not queued',
  blocked: 'Blocked',
  queued: 'Queued',
  merged: 'Merged',
  rejected: 'Rejected',
}

export const prKindLabels: Record<PullRequestCandidate['kind'], string> = {
  spec: 'Spec PR',
  implementation: 'Implementation PR',
  fast_path: 'Fast-path PR',
}

export const receiptKindLabels: Record<DeliveryReceipt['kind'], string> = {
  shadow_verdict: 'Shadow verdict',
  queued_merge: 'Queued merge',
  merged: 'Merged',
  archived: 'Archived',
  rolled_back: 'Rolled back',
}

const projectSummaryShape = shape<DeliverySnapshot['projects'][number]>({
  id,
  name: text,
})

const verdictShape = shape<ReviewVerdict>({
  verdictId: id,
  prId: id,
  reviewerId: id,
  role: choice(...REVIEW_ROLES),
  isIndependent: bool,
  isShadow: bool,
  isContributorOrAlias: bool,
  verdict: choice('approve', 'request_changes', 'veto'),
  headSha: text,
  baseSha: text,
  specDigest: text,
  policyVersion: text,
  scopeChecked: text,
  omissions: array(text),
  eligible: bool,
  ineligibilityReason: nullable(text),
  recordedAt: utc,
})

const candidateShape = shape<PullRequestCandidate>({
  prId: id,
  changeId: id,
  projectId: id,
  kind: choice('spec', 'implementation', 'fast_path'),
  title: text,
  headSha: text,
  baseSha: text,
  specDigest: text,
  policyVersion: text,
  ciPassed: bool,
  peerReviewCheck: choice(...CHECK_STATUSES),
  verdicts: array(verdictShape),
  requiredApprovals: choice(1, 2),
  eligibleApprovalCount: count,
  unresolvedBlockers: array(text),
  hasSecurityVeto: bool,
  ownerDecisionSatisfied: bool,
  mergeQueueStatus: choice(...MERGE_QUEUE_STATUSES),
  staleReason: nullable(text),
  mergedCommitSha: nullable(text),
  updatedAt: utc,
})

const receiptShape = shape<DeliveryReceipt>({
  receiptId: id,
  changeId: id,
  kind: choice(...RECEIPT_KINDS),
  candidateSha: text,
  specDigest: text,
  actor: choice('merge_service', 'owner'),
  summary: text,
  recordedAt: utc,
})

const issueRef = (v: unknown): v is string =>
  id(v) || (typeof v === 'string' && /^#\d+$/.test(v))

const traceShape = shape<DeliveryTraceRecord>({
  changeId: id,
  projectId: id,
  projectName: text,
  title: text,
  decisionId: id,
  parentIssueId: issueRef,
  parentIssueOpen: bool,
  stage: choice(...DELIVERY_STAGES),
  riskTier: choice('low', 'medium', 'high'),
  autonomyLevel: choice(0, 1, 2, 3, 4),
  specApproved: bool,
  approvedSpecDigest: nullable(text),
  prIds: array(id),
  implementationPrsMerged: count,
  implementationPrsTotal: count,
  archiveCommitSha: nullable(text),
  archivedOnce: bool,
  releaseReceiptId: nullable(id),
  rollbackReceiptId: nullable(id),
  shadowComparisonMode: bool,
  specDriftDetected: bool,
  updatedAt: utc,
})

const snapshotShape = shape<DeliverySnapshot>({
  schemaVersion: choice(1),
  source: choice('fixture', 'live'),
  snapshotAt: utc,
  projects: array(projectSummaryShape),
  traces: array(traceShape),
  candidates: array(candidateShape),
  receipts: array(receiptShape),
})

function hasUnique<T>(items: T[], getKey: (item: T) => string): boolean {
  const seen = new Set<string>()
  for (const item of items) {
    const k = getKey(item)
    if (seen.has(k)) return false
    seen.add(k)
  }
  return true
}

export function isVerdictStale(
  candidate: PullRequestCandidate,
  verdict: ReviewVerdict,
): boolean {
  return (
    verdict.headSha !== candidate.headSha ||
    verdict.baseSha !== candidate.baseSha ||
    verdict.specDigest !== candidate.specDigest ||
    verdict.policyVersion !== candidate.policyVersion
  )
}

export function verdictMismatchFields(
  candidate: PullRequestCandidate,
  verdict: ReviewVerdict,
): string[] {
  const fields: string[] = []
  if (verdict.headSha !== candidate.headSha) fields.push('headSha')
  if (verdict.baseSha !== candidate.baseSha) fields.push('baseSha')
  if (verdict.specDigest !== candidate.specDigest) fields.push('specDigest')
  if (verdict.policyVersion !== candidate.policyVersion) {
    fields.push('policyVersion')
  }
  return fields
}

export function countFreshEligibleApprovals(
  candidate: PullRequestCandidate,
): number {
  if (candidate.staleReason !== null) return 0
  const reviewers = new Set<string>()
  for (const v of candidate.verdicts) {
    if (
      v.verdict === 'approve' &&
      v.eligible &&
      !v.isShadow &&
      !v.isContributorOrAlias &&
      v.isIndependent &&
      !isVerdictStale(candidate, v)
    ) {
      reviewers.add(v.reviewerId)
    }
  }
  return reviewers.size
}

export function ineligibleVerdictFlags(
  candidate: PullRequestCandidate,
  verdict: ReviewVerdict,
): string[] {
  const flags: string[] = []
  if (verdict.isContributorOrAlias) flags.push('Contributor / alias')
  if (verdict.isShadow) flags.push('Shadow reviewer')
  if (!verdict.isIndependent) flags.push('Non-independent')
  if (isVerdictStale(candidate, verdict)) flags.push('Stale revision')
  return flags
}

function validCandidateInvariants(
  candidate: PullRequestCandidate,
  trace: DeliveryTraceRecord,
): boolean {
  if (!hasUnique(candidate.verdicts, (v) => v.verdictId)) return false

  // Fast-path is the only kind allowed a single required approval.
  if (candidate.kind !== 'fast_path' && candidate.requiredApprovals !== 2) {
    return false
  }

  for (const v of candidate.verdicts) {
    if (v.prId !== candidate.prId) return false
    // Shadow, contributor/alias, and non-independent votes are strictly ineligible.
    if (
      (v.isShadow || v.isContributorOrAlias || !v.isIndependent) &&
      v.eligible
    ) {
      return false
    }
    if (!v.eligible && v.ineligibilityReason === null) return false
  }

  const freshApprovals = countFreshEligibleApprovals(candidate)
  if (candidate.eligibleApprovalCount > freshApprovals) return false

  // Any stale revision reason immediately invalidates approvals and blocks merge.
  if (candidate.staleReason !== null) {
    if (candidate.eligibleApprovalCount !== 0) return false
    if (candidate.peerReviewCheck === 'passed') return false
    if (
      candidate.mergeQueueStatus === 'queued' ||
      candidate.mergeQueueStatus === 'merged'
    ) {
      return false
    }
  }

  // Spec-first gate: implementation cannot queue or merge while spec is unapproved.
  if (
    !trace.specApproved &&
    candidate.kind !== 'spec' &&
    (candidate.mergeQueueStatus === 'queued' ||
      candidate.mergeQueueStatus === 'merged')
  ) {
    return false
  }

  // Security veto always blocks pass/queue/merge regardless of approval count.
  if (
    candidate.hasSecurityVeto &&
    (candidate.peerReviewCheck === 'passed' ||
      candidate.mergeQueueStatus === 'queued' ||
      candidate.mergeQueueStatus === 'merged')
  ) {
    return false
  }

  // Passed peer-review check requires meeting approval count and no stale/veto state.
  if (
    candidate.peerReviewCheck === 'passed' &&
    (freshApprovals < candidate.requiredApprovals || !candidate.ciPassed)
  ) {
    return false
  }

  // Queued/merged candidates must have passed peer-review check and CI.
  if (
    (candidate.mergeQueueStatus === 'queued' ||
      candidate.mergeQueueStatus === 'merged') &&
    (candidate.peerReviewCheck !== 'passed' || !candidate.ciPassed)
  ) {
    return false
  }

  return true
}

function validTraceInvariants(trace: DeliveryTraceRecord): boolean {
  if (trace.specApproved && trace.approvedSpecDigest === null) return false
  if (trace.implementationPrsMerged > trace.implementationPrsTotal) return false
  if (
    trace.archivedOnce &&
    (trace.archiveCommitSha === null ||
      trace.implementationPrsMerged < trace.implementationPrsTotal ||
      trace.parentIssueOpen)
  ) {
    return false
  }
  if (
    trace.implementationPrsMerged < trace.implementationPrsTotal &&
    (trace.archivedOnce || !trace.parentIssueOpen)
  ) {
    return false
  }
  return true
}

export function validateDeliverySnapshot(
  value: unknown,
  source?: DeliverySnapshot['source'],
): value is DeliverySnapshot {
  if (!snapshotShape(value)) return false
  if (source !== undefined && value.source !== source) return false

  if (!hasUnique(value.projects, (p) => p.id)) return false
  if (!hasUnique(value.traces, (t) => t.changeId)) return false
  if (!hasUnique(value.candidates, (c) => c.prId)) return false
  if (!hasUnique(value.receipts, (r) => r.receiptId)) return false

  const traceById = new Map(value.traces.map((t) => [t.changeId, t]))
  for (const trace of value.traces) {
    if (!validTraceInvariants(trace)) return false
  }

  for (const candidate of value.candidates) {
    const trace = traceById.get(candidate.changeId)
    if (!trace || trace.projectId !== candidate.projectId) return false
    if (!validCandidateInvariants(candidate, trace)) return false
  }

  for (const receipt of value.receipts) {
    if (!traceById.has(receipt.changeId)) return false
  }

  return true
}

export type TimelineStepState = 'done' | 'active' | 'blocked' | 'pending'

export type TimelineStep = {
  id: string
  label: string
  detail: string
  state: TimelineStepState
}

export function traceTimelineSteps(
  trace: DeliveryTraceRecord,
  candidates: PullRequestCandidate[],
): TimelineStep[] {
  const hasBlockedCandidate = candidates.some(
    (c) =>
      c.mergeQueueStatus === 'blocked' ||
      c.mergeQueueStatus === 'rejected' ||
      c.staleReason !== null ||
      c.hasSecurityVeto,
  )
  const hasQueued = candidates.some((c) => c.mergeQueueStatus === 'queued')
  const specDone = trace.specApproved
  const implDone =
    trace.implementationPrsTotal > 0 &&
    trace.implementationPrsMerged === trace.implementationPrsTotal

  return [
    {
      id: 'decision',
      label: 'Decision',
      detail: trace.decisionId,
      state: 'done',
    },
    {
      id: 'parent-issue',
      label: 'Parent issue',
      detail: `${trace.parentIssueId} · ${trace.parentIssueOpen ? 'Open' : 'Closed'}`,
      state: trace.parentIssueOpen ? 'active' : 'done',
    },
    {
      id: 'spec-pr',
      label: 'G1 · Spec PR',
      detail: specDone
        ? (trace.approvedSpecDigest ?? 'Approved')
        : 'Awaiting spec merge',
      state: specDone
        ? 'done'
        : trace.stage === 'spec_pr'
          ? 'blocked'
          : 'pending',
    },
    {
      id: 'impl-prs',
      label: 'G2 · Impl PRs',
      detail: `${trace.implementationPrsMerged}/${trace.implementationPrsTotal} merged`,
      state: implDone
        ? 'done'
        : !specDone
          ? 'pending'
          : trace.stage === 'implementation_pr'
            ? 'active'
            : hasBlockedCandidate
              ? 'blocked'
              : 'active',
    },
    {
      id: 'merge-queue',
      label: 'G3 · Merge queue',
      detail:
        trace.stage === 'archived' || implDone
          ? 'Completed'
          : hasBlockedCandidate
            ? 'Blocked'
            : hasQueued
              ? 'Queued'
              : 'Waiting',
      state:
        trace.stage === 'archived' || implDone
          ? 'done'
          : hasBlockedCandidate
            ? 'blocked'
            : hasQueued
              ? 'active'
              : 'pending',
    },
    {
      id: 'archive',
      label: trace.stage === 'rolled_back' ? 'Rolled back' : 'Single archive',
      detail:
        trace.stage === 'rolled_back'
          ? (trace.rollbackReceiptId ?? 'Rollback recorded')
          : trace.archivedOnce && trace.archiveCommitSha
            ? trace.archiveCommitSha
            : 'Pending all merges',
      state:
        trace.stage === 'rolled_back'
          ? 'blocked'
          : trace.archivedOnce
            ? 'done'
            : 'pending',
    },
  ]
}

export function filterDeliveryTraces(
  snapshot: DeliverySnapshot,
  projectId: string,
): DeliveryTraceRecord[] {
  return snapshot.traces.filter((t) => !projectId || t.projectId === projectId)
}
