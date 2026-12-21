import type {
  DecisionOption,
  InboxDecisionReceipt,
  OwnerInboxRequest,
  OwnerInboxSnapshot,
  ReplyInboxRequest,
  VerificationRule,
} from '../../contracts/inbox-v1.ts'
import {
  array,
  bool,
  choice,
  count,
  httpsUrl,
  id,
  nullable,
  shape,
  text,
  utc,
} from '../memory/shared.ts'

const option = shape<DecisionOption>({
  id,
  label: text,
  consequence: text,
  requiresOwnerAuth: bool,
})
const verification = shape<VerificationRule>({
  kind: choice(
    'independent_check',
    'provider_status',
    'receipt_match',
    'manual_attestation',
  ),
  description: text,
  lastCheckedAt: nullable(utc),
  passed: nullable(bool),
  failureReason: nullable(text),
})
const request = shape<OwnerInboxRequest>({
  id,
  projectId: id,
  projectName: text,
  priority: choice('critical', 'high', 'normal', 'low'),
  riskCategory: choice(
    'credential',
    'production',
    'spending',
    'security',
    'irreversible',
    'reversible_assumption',
  ),
  status: choice(
    'waiting_owner',
    'verification_pending',
    'verification_failed',
    'resolved',
    'expired_parked',
    'proceeded_reversible',
  ),
  isOwnerActionRequired: choice(true),
  title: text,
  whatIsBlocked: text,
  whatWasTried: array(text),
  parallelWorkContinuing: array(text),
  exactDecision: text,
  options: array(option),
  effortEstimate: text,
  deadlineAt: utc,
  expired: bool,
  preAuthorizedReversibleFallback: nullable(text),
  fallbackOwner: nullable(text),
  revisitAt: nullable(utc),
  secureProviderUrl: nullable(httpsUrl),
  verification,
  linkedRunIds: array(id),
  escalated: bool,
  createdAt: utc,
  updatedAt: utc,
})
const receipt = shape<InboxDecisionReceipt>({
  receiptId: id,
  requestId: id,
  idempotencyKey: id,
  optionId: id,
  actor: text,
  verified: bool,
  resumeDispatched: bool,
  resumeCommandId: nullable(id),
  recordedAt: utc,
  summary: text,
})
const snapshot = shape<OwnerInboxSnapshot>({
  schemaVersion: choice(1),
  source: choice('fixture', 'live'),
  snapshotAt: utc,
  digest: shape<OwnerInboxSnapshot['digest']>({
    waitingOwnerCount: count,
    verificationFailedCount: count,
    expiredParkedCount: count,
    ordinaryBlockedCount: count,
  }),
  requests: array(request),
  receipts: array(receipt),
})
export const isReply = shape<ReplyInboxRequest>({
  optionId: id,
  idempotencyKey: id,
  note: (value) => typeof value === 'string',
})

export function inboxCounts(requests: OwnerInboxRequest[]) {
  const total = (status: OwnerInboxRequest['status']) =>
    requests.filter((r) => r.status === status).length
  return {
    waitingOwnerCount: total('waiting_owner'),
    verificationFailedCount: total('verification_failed'),
    expiredParkedCount: total('expired_parked'),
  }
}

function validState(r: OwnerInboxRequest) {
  if (new Set(r.options.map((o) => o.id)).size !== r.options.length)
    return false
  if (
    r.riskCategory !== 'reversible_assumption' &&
    r.preAuthorizedReversibleFallback !== null
  )
    return false
  switch (r.status) {
    case 'expired_parked':
      return r.expired && r.escalated
    case 'proceeded_reversible':
      return (
        r.expired &&
        !!r.preAuthorizedReversibleFallback &&
        !!r.fallbackOwner &&
        !!r.revisitAt
      )
    case 'verification_failed':
      return r.verification.passed === false
    case 'resolved':
      return r.verification.passed !== false
    default:
      return true
  }
}

export function validateInboxSnapshot(
  value: unknown,
  source?: OwnerInboxSnapshot['source'],
): value is OwnerInboxSnapshot {
  if (!snapshot(value) || (source && value.source !== source)) return false
  const counts = inboxCounts(value.requests)
  if (
    counts.waitingOwnerCount !== value.digest.waitingOwnerCount ||
    counts.verificationFailedCount !== value.digest.verificationFailedCount ||
    counts.expiredParkedCount !== value.digest.expiredParkedCount
  )
    return false
  const requests = new Map(value.requests.map((r) => [r.id, r]))
  if (
    requests.size !== value.requests.length ||
    !value.requests.every(validState)
  )
    return false
  const resumed = new Set<string>()
  const receipts = new Set<string>()
  const replies = new Set<string>()
  for (const rec of value.receipts) {
    const r = requests.get(rec.requestId)
    if (
      !r?.options.some((o) => o.id === rec.optionId) ||
      receipts.has(rec.receiptId) ||
      replies.has(rec.idempotencyKey)
    )
      return false
    receipts.add(rec.receiptId)
    replies.add(rec.idempotencyKey)
    if (rec.resumeDispatched !== !!rec.resumeCommandId) return false
    if (rec.resumeDispatched) {
      const validRequestState =
        (r.status === 'resolved' && r.verification.passed === true) ||
        (r.status === 'verification_failed' && r.verification.passed === false) ||
        (r.status === 'waiting_owner' && r.verification.passed === true)
      if (resumed.has(r.id) || !rec.verified || !validRequestState) return false
      resumed.add(r.id)
    }
  }
  return true
}

export function canReply(r: OwnerInboxRequest) {
  return r.status !== 'resolved' && r.status !== 'verification_pending'
}
export function canVerify(r: OwnerInboxRequest) {
  return (
    r.status === 'verification_pending' ||
    r.status === 'verification_failed' ||
    (r.status === 'waiting_owner' && r.riskCategory === 'credential')
  )
}

export function projectGroups(requests: OwnerInboxRequest[]) {
  const priority = { critical: 0, high: 1, normal: 2, low: 3 }
  const groups = new Map<string, OwnerInboxRequest[]>()
  for (const r of [...requests].sort(
    (a, b) =>
      priority[a.priority] - priority[b.priority] ||
      Date.parse(a.deadlineAt) - Date.parse(b.deadlineAt),
  )) {
    const group = groups.get(r.projectId)
    if (group) group.push(r)
    else groups.set(r.projectId, [r])
  }
  return [...groups.values()]
}
