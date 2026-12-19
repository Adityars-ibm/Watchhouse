import type { OwnerInboxSnapshot } from './inbox-v1.ts'

const DEFAULT_NOW = Date.parse('2026-12-19T12:30:00Z')

export function inboxFixture(now = DEFAULT_NOW): OwnerInboxSnapshot {
  const ago = (m: number) => new Date(now - m * 60_000).toISOString()
  const ahead = (h: number) => new Date(now + h * 3_600_000).toISOString()
  return {
    schemaVersion: 1,
    source: 'fixture',
    snapshotAt: ago(0),
    digest: {
      waitingOwnerCount: 2,
      verificationFailedCount: 0,
      expiredParkedCount: 0,
      ordinaryBlockedCount: 1,
    },
    requests: [
      {
        id: 'req-cred-atlas-1',
        projectId: 'atlas',
        projectName: 'Atlas',
        priority: 'critical',
        riskCategory: 'credential',
        status: 'waiting_owner',
        isOwnerActionRequired: true,
        title: 'Rotate staging GitHub App token in provider portal',
        whatIsBlocked: 'Disposable repo PR check publisher cannot post dam/peer-review.',
        whatWasTried: [
          'Verified current connection status via read-only health check',
          'Confirmed token expired; no local retry performed',
        ],
        parallelWorkContinuing: ['Nova continuing offline OpenSpec draft', 'Sage running local unit tests'],
        exactDecision: 'Complete rotation directly in the provider portal, then click Verify.',
        options: [
          { id: 'rotated', label: 'Rotation completed in provider', consequence: 'Triggers independent check before resume.', requiresOwnerAuth: true },
          { id: 'defer', label: 'Keep parked', consequence: 'PR check stays blocked while offline work proceeds.', requiresOwnerAuth: false },
        ],
        effortEstimate: '3 min',
        deadlineAt: ahead(4),
        expired: false,
        preAuthorizedReversibleFallback: null,
        fallbackOwner: null,
        revisitAt: null,
        secureProviderUrl: 'https://github.com/settings/apps',
        verification: {
          kind: 'provider_status',
          description: 'Independent read-only token health check must return 200.',
          lastCheckedAt: null,
          passed: null,
          failureReason: null,
        },
        linkedRunIds: ['run-atlas-ada-1'],
        escalated: false,
        createdAt: ago(30),
        updatedAt: ago(10),
      },
      {
        id: 'req-spend-beacon-1',
        projectId: 'beacon',
        projectName: 'Beacon',
        priority: 'high',
        riskCategory: 'spending',
        status: 'waiting_owner',
        isOwnerActionRequired: true,
        title: 'Approve +$5 temporary token cap increase for benchmark',
        whatIsBlocked: 'Beacon benchmark run reached its 300k token cap.',
        whatWasTried: ['Verified internal zero-cost model hit token ceiling'],
        parallelWorkContinuing: ['Atlas tasks unaffected'],
        exactDecision: 'Increase Beacon benchmark token cap or keep parked until next window.',
        options: [
          { id: 'approve-cap', label: 'Approve cap increase', consequence: 'Allows one bounded benchmark run.', requiresOwnerAuth: true },
          { id: 'keep-parked', label: 'Wait for reset', consequence: 'No extra tokens consumed.', requiresOwnerAuth: false },
        ],
        effortEstimate: '1 min',
        deadlineAt: ahead(8),
        expired: false,
        preAuthorizedReversibleFallback: null,
        fallbackOwner: null,
        revisitAt: null,
        secureProviderUrl: null,
        verification: {
          kind: 'receipt_match',
          description: 'Updated cap receipt must be persisted in project registry.',
          lastCheckedAt: null,
          passed: null,
          failureReason: null,
        },
        linkedRunIds: ['run-beacon-ada-1'],
        escalated: false,
        createdAt: ago(20),
        updatedAt: ago(20),
      },
    ],
    receipts: [],
  }
}

export function verificationFailedFixture(now = DEFAULT_NOW): OwnerInboxSnapshot {
  const snap = inboxFixture(now)
  const ago = (m: number) => new Date(now - m * 60_000).toISOString()
  snap.digest.waitingOwnerCount = 1
  snap.digest.verificationFailedCount = 1
  snap.requests[0] = {
    ...snap.requests[0],
    status: 'verification_failed',
    verification: {
      kind: 'provider_status',
      description: 'Independent read-only token health check must return 200.',
      lastCheckedAt: ago(1),
      passed: false,
      failureReason: 'Independent check returned 401; dependency remains open and blocked work cannot resume.',
    },
    updatedAt: ago(1),
  }
  return snap
}

export function expiredHighRiskFixture(now = DEFAULT_NOW): OwnerInboxSnapshot {
  const snap = inboxFixture(now)
  const ago = (m: number) => new Date(now - m * 60_000).toISOString()
  snap.digest.waitingOwnerCount = 1
  snap.digest.expiredParkedCount = 1
  snap.requests[0] = {
    id: 'req-prod-atlas-1',
    projectId: 'atlas',
    projectName: 'Atlas',
    priority: 'critical',
    riskCategory: 'production',
    status: 'expired_parked',
    isOwnerActionRequired: true,
    title: 'Production release authorization expired (parked)',
    whatIsBlocked: 'Release remains parked; timeout never grants consent.',
    whatWasTried: ['Deadline elapsed with no owner signature'],
    parallelWorkContinuing: ['Staging tests and research continue'],
    exactDecision: 'Explicitly authorize or cancel release.',
    options: [
      { id: 'authorize', label: 'Explicitly authorize', consequence: 'Re-validates gate before any release action.', requiresOwnerAuth: true },
      { id: 'cancel', label: 'Cancel release', consequence: 'Closes request cleanly.', requiresOwnerAuth: false },
    ],
    effortEstimate: '2 min',
    deadlineAt: ago(15),
    expired: true,
    preAuthorizedReversibleFallback: null,
    fallbackOwner: null,
    revisitAt: null,
    secureProviderUrl: null,
    verification: {
      kind: 'independent_check',
      description: 'Explicit owner authorization and G3 receipt required.',
      lastCheckedAt: null,
      passed: null,
      failureReason: null,
    },
    linkedRunIds: ['run-atlas-ada-1'],
    escalated: true,
    createdAt: ago(180),
    updatedAt: ago(15),
  }
  return snap
}

export function duplicateReplyReceiptFixture(now = DEFAULT_NOW): OwnerInboxSnapshot {
  const snap = inboxFixture(now)
  const ago = (m: number) => new Date(now - m * 60_000).toISOString()
  snap.digest.waitingOwnerCount = 1
  snap.requests[1].status = 'resolved'
  snap.requests[1].verification = {
    ...snap.requests[1].verification,
    lastCheckedAt: ago(2),
    passed: true,
    failureReason: null,
  }
  snap.receipts = [
    {
      receiptId: 'rcpt-inbox-1',
      requestId: 'req-spend-beacon-1',
      idempotencyKey: 'reply-beacon-cap-1',
      optionId: 'approve-cap',
      actor: 'local-owner',
      verified: true,
      resumeDispatched: true,
      resumeCommandId: 'cmd-resume-beacon-1',
      recordedAt: ago(2),
      summary: 'Verified decision recorded once; duplicate reply replayed without a second resume.',
    },
  ]
  return snap
}

export function reversibleFallbackFixture(now = DEFAULT_NOW): OwnerInboxSnapshot {
  const snap = inboxFixture(now)
  const ago = (m: number) => new Date(now - m * 60_000).toISOString()
  const aheadDays = (d: number) => new Date(now + d * 86_400_000).toISOString()
  snap.requests.push({
    id: 'req-rev-beacon-1',
    projectId: 'beacon',
    projectName: 'Beacon',
    priority: 'normal',
    riskCategory: 'reversible_assumption',
    status: 'proceeded_reversible',
    isOwnerActionRequired: true,
    title: 'Default benchmark chart sort order (pre-authorized fallback applied)',
    whatIsBlocked: 'None — reversible default applied with owner & revisit date.',
    whatWasTried: ['Awaited owner preference until deadline'],
    parallelWorkContinuing: ['UI preview continues'],
    exactDecision: 'Confirm descending sort or switch to alphabetical.',
    options: [
      { id: 'keep', label: 'Keep descending', consequence: 'Records confirmed preference.', requiresOwnerAuth: false },
      { id: 'change', label: 'Switch to alphabetical', consequence: 'Low-risk reversible UI update.', requiresOwnerAuth: false },
    ],
    effortEstimate: '30 sec',
    deadlineAt: ago(60),
    expired: true,
    preAuthorizedReversibleFallback: 'Sort descending by impact score (reversible UI default).',
    fallbackOwner: 'local-owner',
    revisitAt: aheadDays(7),
    secureProviderUrl: null,
    verification: {
      kind: 'manual_attestation',
      description: 'Reversible default logged with owner and revisit date.',
      lastCheckedAt: ago(60),
      passed: true,
      failureReason: null,
    },
    linkedRunIds: [],
    escalated: false,
    createdAt: ago(240),
    updatedAt: ago(60),
  })
  return snap
}
