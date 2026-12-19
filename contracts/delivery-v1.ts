// Shared v1 contract for 08 add-governed-delivery.
// Enforces OpenSpec-first trace, independent two-reviewer approval (plus
// non-functional fast path), dam/peer-review check, G1/G2/G3 candidate
// reconciliation, single final archive commit, and rollback receipts.

export type DeliveryStage =
  | 'spec_pr'
  | 'implementation_pr'
  | 'merge_queue'
  | 'archived'
  | 'rolled_back'

export type CheckStatus = 'pending' | 'passed' | 'failed'

export type MergeQueueStatus = 'not_queued' | 'blocked' | 'queued' | 'merged' | 'rejected'

export type ReviewVerdict = {
  verdictId: string
  prId: string
  reviewerId: string
  role: 'qa' | 'backend' | 'ui' | 'security' | 'architect' | 'manager' | 'research'
  isIndependent: boolean
  isShadow: boolean
  isContributorOrAlias: boolean
  verdict: 'approve' | 'request_changes' | 'veto'
  headSha: string
  baseSha: string
  specDigest: string
  policyVersion: string
  scopeChecked: string
  omissions: string[]
  eligible: boolean
  ineligibilityReason: string | null
  recordedAt: string
}

export type PullRequestCandidate = {
  prId: string
  changeId: string
  projectId: string
  kind: 'spec' | 'implementation' | 'fast_path'
  title: string
  headSha: string
  baseSha: string
  specDigest: string
  policyVersion: string
  ciPassed: boolean
  peerReviewCheck: CheckStatus
  verdicts: ReviewVerdict[]
  requiredApprovals: 1 | 2
  eligibleApprovalCount: number
  unresolvedBlockers: string[]
  hasSecurityVeto: boolean
  ownerDecisionSatisfied: boolean
  mergeQueueStatus: MergeQueueStatus
  staleReason: string | null
  mergedCommitSha: string | null
  updatedAt: string
}

export type DeliveryReceipt = {
  receiptId: string
  changeId: string
  kind: 'shadow_verdict' | 'queued_merge' | 'merged' | 'archived' | 'rolled_back'
  candidateSha: string
  specDigest: string
  actor: 'merge_service' | 'owner'
  summary: string
  recordedAt: string
}

export type DeliveryTraceRecord = {
  changeId: string
  projectId: string
  projectName: string
  title: string
  decisionId: string
  parentIssueId: string
  parentIssueOpen: boolean
  stage: DeliveryStage
  riskTier: 'low' | 'medium' | 'high'
  autonomyLevel: 0 | 1 | 2 | 3 | 4
  specApproved: boolean
  approvedSpecDigest: string | null
  prIds: string[]
  implementationPrsMerged: number
  implementationPrsTotal: number
  archiveCommitSha: string | null
  archivedOnce: boolean
  releaseReceiptId: string | null
  rollbackReceiptId: string | null
  shadowComparisonMode: boolean
  specDriftDetected: boolean
  updatedAt: string
}

export type DeliverySnapshot = {
  schemaVersion: 1
  source: 'fixture' | 'live'
  snapshotAt: string
  projects: Array<{ id: string; name: string }>
  traces: DeliveryTraceRecord[]
  candidates: PullRequestCandidate[]
  receipts: DeliveryReceipt[]
}
