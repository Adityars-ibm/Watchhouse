// Shared v1 contract for 06 add-owner-inbox ("Needs You").
// Never consent by timeout; high-risk requests remain parked until explicitly
// authorized and independently verified. Exactly-once resume receipts.

export type InboxRiskCategory =
  | 'credential'
  | 'production'
  | 'spending'
  | 'security'
  | 'irreversible'
  | 'reversible_assumption'

export type InboxPriority = 'critical' | 'high' | 'normal' | 'low'

export type InboxRequestStatus =
  | 'waiting_owner'
  | 'verification_pending'
  | 'verification_failed'
  | 'resolved'
  | 'expired_parked'
  | 'proceeded_reversible'

export type DecisionOption = {
  id: string
  label: string
  consequence: string
  requiresOwnerAuth: boolean
}

export type VerificationRule = {
  kind: 'independent_check' | 'provider_status' | 'receipt_match' | 'manual_attestation'
  description: string
  lastCheckedAt: string | null
  passed: boolean | null
  failureReason: string | null
}

export type OwnerInboxRequest = {
  id: string
  projectId: string
  projectName: string
  priority: InboxPriority
  riskCategory: InboxRiskCategory
  status: InboxRequestStatus
  isOwnerActionRequired: true // distinguishes Needs You from ordinary agent-blocked work
  title: string
  whatIsBlocked: string
  whatWasTried: string[]
  parallelWorkContinuing: string[]
  exactDecision: string
  options: DecisionOption[]
  effortEstimate: string
  deadlineAt: string
  expired: boolean
  preAuthorizedReversibleFallback: string | null // null for all high-risk categories
  fallbackOwner: string | null
  revisitAt: string | null
  secureProviderUrl: string | null // HTTPS provider link for credentials; never collect secrets in-app
  verification: VerificationRule
  linkedRunIds: string[]
  escalated: boolean
  createdAt: string
  updatedAt: string
}

export type InboxDecisionReceipt = {
  receiptId: string
  requestId: string
  idempotencyKey: string
  optionId: string
  actor: string
  verified: boolean
  resumeDispatched: boolean
  resumeCommandId: string | null
  recordedAt: string
  summary: string
}

export type OwnerInboxSnapshot = {
  schemaVersion: 1
  source: 'fixture' | 'live'
  snapshotAt: string
  digest: {
    waitingOwnerCount: number
    verificationFailedCount: number
    expiredParkedCount: number
    ordinaryBlockedCount: number // shown separately from Needs You
  }
  requests: OwnerInboxRequest[]
  receipts: InboxDecisionReceipt[]
}

export type ReplyInboxRequest = {
  optionId: string
  note: string
  idempotencyKey: string
}
