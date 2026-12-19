import type {
  InboxDecisionReceipt,
  OwnerInboxSnapshot,
} from '../../contracts/inbox-v1.ts'
import { canReply, canVerify, inboxCounts, isReply } from './validation.ts'

// Fixture-only transitions shared with the loopback mock. Never perform a real check or dispatch.
export function simulateInbox(
  snapshot: OwnerInboxSnapshot,
  requestId: string,
  action: 'reply' | 'verify',
  body?: unknown,
): OwnerInboxSnapshot | null {
  const next = structuredClone(snapshot)
  const r = next.requests.find((item) => item.id === requestId)
  if (!r) return null
  const at = next.snapshotAt
  if (action === 'reply') {
    if (!isReply(body) || !r.options.some((o) => o.id === body.optionId))
      return null
    const prior = next.receipts.find(
      (rec) => rec.idempotencyKey === body.idempotencyKey,
    )
    if (prior)
      return prior.requestId === r.id && prior.optionId === body.optionId
        ? snapshot
        : null
    if (r.status === 'resolved') return snapshot
    if (!canReply(r)) return null

    const decline = ['cancel', 'defer', 'keep-parked'].includes(body.optionId)
    const preference = r.status === 'proceeded_reversible'
    const receipt: InboxDecisionReceipt = {
      receiptId: 'preview-' + (next.receipts.length + 1),
      requestId,
      optionId: body.optionId,
      idempotencyKey: body.idempotencyKey,
      actor: 'preview-owner',
      recordedAt: at,
      verified: preference,
      resumeDispatched: false,
      resumeCommandId: null,
      summary: decline
        ? 'Decision recorded. Dependent work stays blocked.'
        : preference
          ? 'Preference recorded.'
          : 'Decision recorded. Work awaits verification.',
    }
    next.receipts.push(receipt)
    if (decline || preference) {
      r.status = 'resolved'
      if (decline)
        r.verification = {
          ...r.verification,
          passed: null,
          lastCheckedAt: null,
          failureReason: null,
        }
    } else if (r.status !== 'verification_failed') {
      r.status = 'verification_pending'
    }
    r.escalated = false
  } else {
    if (!canVerify(r)) return null
    const rec = next.receipts.findLast((item) => item.requestId === requestId)
    // A check alone cannot authorize a request. Keep the failure scenario reproducible.
    const passed = !!rec && r.status === 'verification_pending'
    r.status = passed ? 'resolved' : 'verification_failed'
    r.verification = {
      ...r.verification,
      lastCheckedAt: at,
      passed,
      failureReason: passed
        ? null
        : (r.verification.failureReason ??
          'Provider check failed. Work remains blocked.'),
    }
    if (passed && rec) {
      rec.verified = true
      rec.resumeDispatched = true
      rec.resumeCommandId = 'resume-' + rec.receiptId
      rec.summary = 'Simulated check passed. One resume recorded.'
    }
  }
  r.updatedAt = at
  Object.assign(next.digest, inboxCounts(next.requests))
  return next
}
