import test from 'node:test'
import assert from 'node:assert/strict'
import {
  inboxFixture,
  verificationFailedFixture,
  expiredHighRiskFixture,
  duplicateReplyReceiptFixture,
  reversibleFallbackFixture,
} from '../contracts/inbox-fixtures.ts'
import {
  canReply,
  canVerify,
  inboxCounts,
  projectGroups,
  validateInboxSnapshot,
} from '../src/inbox/validation.ts'
import { simulateInbox } from '../src/inbox/preview.ts'

const reply = (optionId, idempotencyKey = 'reply-1') => ({
  optionId,
  idempotencyKey,
  note: '',
})

test('inbox accepts all shared snapshots, never a fixture in live mode', () => {
  for (const make of [
    inboxFixture,
    verificationFailedFixture,
    expiredHighRiskFixture,
    duplicateReplyReceiptFixture,
    reversibleFallbackFixture,
  ]) {
    const snapshot = make()
    assert.ok(validateInboxSnapshot(snapshot, 'fixture'))
    assert.equal(validateInboxSnapshot(snapshot, 'live'), false)
    assert.ok(validateInboxSnapshot({ ...snapshot, source: 'live' }, 'live'))
  }
})

test('digest counts only owner actions and groups projects by priority without mutating input', () => {
  const { requests, digest } = reversibleFallbackFixture()
  assert.deepEqual(inboxCounts(requests), {
    waitingOwnerCount: 2,
    verificationFailedCount: 0,
    expiredParkedCount: 0,
  })
  assert.equal(digest.ordinaryBlockedCount, 1)
  const input = [...requests].reverse()
  assert.deepEqual(projectGroups(input), [
    [requests[0]],
    [requests[1], requests[2]],
  ])
  assert.equal(input[0].status, 'proceeded_reversible')
  for (const mutate of [
    (s) => (s.digest.ordinaryBlockedCount = -1),
    (s) => s.digest.waitingOwnerCount++,
    (s) => (s.requests[0].isOwnerActionRequired = false),
    (s) => (s.requests[0].priority = 'urgent'),
    (s) => (s.requests[0].status = 'completed'),
    (s) => (s.requests[0].deadlineAt = 'not a timestamp'),
    (s) => (s.requests[0].whatWasTried = [{}]),
    (s) => s.requests[0].options.push(s.requests[0].options[0]),
    (s) => (s.requests[0].verification.kind = 'self_check'),
    (s) => (s.requests[0].secret = 'unexpected'),
    (s) => (s.requests[0].id = '..'),
  ]) {
    const s = inboxFixture()
    mutate(s)
    assert.equal(validateInboxSnapshot(s), false)
  }
})

test('credential portal is external HTTPS with no embedded credentials', () => {
  const snapshot = inboxFixture()
  const credential = snapshot.requests[0]
  assert.equal(new URL(credential.secureProviderUrl).protocol, 'https:')
  for (const address of [
    'http://provider.example',
    '//provider.example',
    '/login',
    'javascript:alert(1)',
    'https://a:b@provider.example',
    'https:///provider.example',
    'https://example.com\n/path',
  ]) {
    credential.secureProviderUrl = address
    assert.equal(validateInboxSnapshot(snapshot), false, address)
  }
})

test('unanswered expired high-risk requests stay escalated and cannot verify themselves', () => {
  for (const risk of [
    'production',
    'credential',
    'spending',
    'security',
    'irreversible',
  ]) {
    const snapshot = expiredHighRiskFixture()
    const r = snapshot.requests[0]
    r.riskCategory = risk
    assert.ok(validateInboxSnapshot(snapshot))
    assert.equal(snapshot.digest.expiredParkedCount, 1)
    assert.equal(canVerify(r), false)
    assert.equal(simulateInbox(snapshot, r.id, 'verify'), null)
    assert.equal(snapshot.receipts.length, 0)
    const authorized = simulateInbox(
      snapshot,
      r.id,
      'reply',
      reply('authorize'),
    )
    assert.equal(authorized.requests[0].status, 'verification_pending')
    assert.equal(authorized.receipts[0].resumeDispatched, false)
    assert.ok(validateInboxSnapshot(authorized))
    r.escalated = false
    assert.equal(validateInboxSnapshot(snapshot), false)
    r.escalated = true
    r.preAuthorizedReversibleFallback = 'assume consent'
    assert.equal(validateInboxSnapshot(snapshot), false)
  }
})

test('reversible fallback requires explicit preauthorization, owner and revisit date', () => {
  for (const field of [
    'preAuthorizedReversibleFallback',
    'fallbackOwner',
    'revisitAt',
  ]) {
    const snapshot = reversibleFallbackFixture()
    const r = snapshot.requests[2]
    const confirmed = simulateInbox(snapshot, r.id, 'reply', reply('keep'))
    assert.ok(validateInboxSnapshot(confirmed))
    assert.equal(confirmed.receipts[0].resumeCommandId, null)
    r[field] = null
    assert.equal(validateInboxSnapshot(snapshot), false)
  }
})

test('an assertion cannot clear a failed check or stop unrelated work', () => {
  const before = verificationFailedFixture()
  const r = before.requests[0]
  const after = simulateInbox(before, r.id, 'reply', reply('rotated'))
  const checked = simulateInbox(after, r.id, 'verify')
  assert.ok(validateInboxSnapshot(checked))
  assert.equal(checked.requests[0].status, 'verification_failed')
  assert.equal(checked.requests[0].verification.passed, false)
  assert.equal(checked.digest.verificationFailedCount, 1)
  assert.equal(checked.receipts[0].resumeDispatched, false)
  assert.equal(canVerify(checked.requests[0]), true)
  assert.equal(canReply(checked.requests[0]), true)
  assert.deepEqual(
    checked.requests[0].parallelWorkContinuing,
    r.parallelWorkContinuing,
  )
  assert.deepEqual(checked.requests[1], before.requests[1])
})

test('preview enforces explicit reply and independent check before one resume', () => {
  const before = inboxFixture()
  const { id } = before.requests[0]
  assert.equal(
    simulateInbox(before, id, 'verify').requests[0].status,
    'verification_failed',
  )
  for (const invalid of [
    undefined,
    reply('rotated', ''),
    reply('unknown'),
    { ...reply('rotated'), secret: 'rejected' },
  ]) {
    assert.equal(simulateInbox(before, id, 'reply', invalid), null)
  }
  const pending = simulateInbox(before, id, 'reply', reply('rotated'))
  assert.equal(pending.requests[0].status, 'verification_pending')
  assert.equal(canReply(pending.requests[0]), false)
  assert.equal(canVerify(pending.requests[0]), true)
  assert.equal(pending.receipts[0].resumeCommandId, null)
  assert.ok(validateInboxSnapshot(pending))
  assert.equal(simulateInbox(pending, id, 'reply', reply('rotated')), pending)
  assert.equal(simulateInbox(pending, id, 'reply', reply('defer')), null)
  const checked = simulateInbox(pending, id, 'verify')
  assert.ok(validateInboxSnapshot(checked))
  assert.equal(checked.receipts.length, 1)
  assert.equal(checked.receipts[0].verified, true)
  assert.ok(checked.receipts[0].resumeCommandId)
  assert.equal(simulateInbox(checked, id, 'verify'), null)
  assert.deepEqual(before, inboxFixture())
})

test('declining consent never dispatches a resume', () => {
  const before = expiredHighRiskFixture()
  const decision = simulateInbox(
    before,
    before.requests[0].id,
    'reply',
    reply('cancel'),
  )
  assert.ok(validateInboxSnapshot(decision))
  assert.equal(decision.receipts[0].resumeDispatched, false)
  assert.equal(canVerify(decision.requests[0]), false)
})

test('duplicate reply fixture has one verified receipt and command, even on replay', () => {
  const snapshot = duplicateReplyReceiptFixture()
  const r = snapshot.requests[1]
  assert.equal(canReply(r), false)
  assert.equal(canVerify(r), false)
  for (const key of ['reply-beacon-cap-1', 'different-key']) {
    const replay = simulateInbox(
      snapshot,
      r.id,
      'reply',
      reply('approve-cap', key),
    )
    assert.equal(replay.receipts.length, 1)
    assert.equal(replay.receipts[0].resumeCommandId, 'cmd-resume-beacon-1')
  }
  for (const mutate of [
    (s) => (s.receipts[0].verified = false),
    (s) => (s.receipts[0].resumeCommandId = null),
    (s) => (s.receipts[0].requestId = 'orphan'),
    (s) => (s.receipts[0].optionId = 'unknown'),
    (s) =>
      s.receipts.push({
        ...s.receipts[0],
        receiptId: 'second',
        idempotencyKey: 'extra-key',
        resumeCommandId: 'second-command',
      }),
  ]) {
    const s = duplicateReplyReceiptFixture()
    mutate(s)
    assert.equal(validateInboxSnapshot(s), false)
  }
})

test('live snapshot with verification_failed after prior verified resume receipt validates cleanly', () => {
  const s = { ...duplicateReplyReceiptFixture(), source: 'live' }
  const r = s.requests[1]
  // Valid resolved + verified receipt
  assert.equal(validateInboxSnapshot(s, 'live'), true)

  // Subsequent re-verification failure on already-resumed request (e.g. deadlock re-verify)
  r.status = 'verification_failed'
  r.verification = {
    ...r.verification,
    passed: false,
    failureReason: 'Linked design room is already decided.',
  }
  s.digest.verificationFailedCount = 1
  assert.equal(validateInboxSnapshot(s, 'live'), true)

  // Still rejects resumeDispatched on pending or expired_parked requests
  r.status = 'verification_pending'
  r.verification.passed = null
  r.verification.failureReason = null
  s.digest.verificationFailedCount = 0
  assert.equal(validateInboxSnapshot(s, 'live'), false)
})
