import type { DeliverySnapshot } from './delivery-v1.ts'

const DEFAULT_NOW = Date.parse('2026-12-19T13:30:00Z')

export function deliveryFixture(now = DEFAULT_NOW): DeliverySnapshot {
  const ago = (m: number) => new Date(now - m * 60_000).toISOString()
  return {
    schemaVersion: 1,
    source: 'fixture',
    snapshotAt: ago(0),
    projects: [
      { id: 'atlas', name: 'Atlas' },
      { id: 'beacon', name: 'Beacon' },
    ],
    traces: [
      {
        changeId: 'chg-idempotency',
        projectId: 'atlas',
        projectName: 'Atlas',
        title: 'Enforce idempotency keys on payment POSTs',
        decisionId: 'dec-atlas-plan-1',
        parentIssueId: 'issue-101',
        parentIssueOpen: true,
        stage: 'merge_queue',
        riskTier: 'low',
        autonomyLevel: 3,
        specApproved: true,
        approvedSpecDigest: 'sha256:spec-v1',
        prIds: ['pr-201-spec', 'pr-202-impl'],
        implementationPrsMerged: 0,
        implementationPrsTotal: 1,
        archiveCommitSha: null,
        archivedOnce: false,
        releaseReceiptId: null,
        rollbackReceiptId: null,
        shadowComparisonMode: true,
        specDriftDetected: false,
        updatedAt: ago(5),
      },
    ],
    candidates: [
      {
        prId: 'pr-202-impl',
        changeId: 'chg-idempotency',
        projectId: 'atlas',
        kind: 'implementation',
        title: 'Implement Idempotency-Key check and 409 mismatch test',
        headSha: 'head-aaa111',
        baseSha: 'base-000111',
        specDigest: 'sha256:spec-v1',
        policyVersion: 'v1',
        ciPassed: true,
        peerReviewCheck: 'passed',
        verdicts: [
          {
            verdictId: 'vrd-1',
            prId: 'pr-202-impl',
            reviewerId: 'sage',
            role: 'qa',
            isIndependent: true,
            isShadow: false,
            isContributorOrAlias: false,
            verdict: 'approve',
            headSha: 'head-aaa111',
            baseSha: 'base-000111',
            specDigest: 'sha256:spec-v1',
            policyVersion: 'v1',
            scopeChecked: '409 mismatch and replay scenarios',
            omissions: [],
            eligible: true,
            ineligibilityReason: null,
            recordedAt: ago(10),
          },
          {
            verdictId: 'vrd-2',
            prId: 'pr-202-impl',
            reviewerId: 'theo',
            role: 'backend',
            isIndependent: true,
            isShadow: false,
            isContributorOrAlias: false,
            verdict: 'approve',
            headSha: 'head-aaa111',
            baseSha: 'base-000111',
            specDigest: 'sha256:spec-v1',
            policyVersion: 'v1',
            scopeChecked: 'Transaction isolation and rollback safety',
            omissions: [],
            eligible: true,
            ineligibilityReason: null,
            recordedAt: ago(6),
          },
        ],
        requiredApprovals: 2,
        eligibleApprovalCount: 2,
        unresolvedBlockers: [],
        hasSecurityVeto: false,
        ownerDecisionSatisfied: true,
        mergeQueueStatus: 'queued',
        staleReason: null,
        mergedCommitSha: null,
        updatedAt: ago(5),
      },
    ],
    receipts: [
      {
        receiptId: 'rcpt-del-1',
        changeId: 'chg-idempotency',
        kind: 'queued_merge',
        candidateSha: 'head-aaa111',
        specDigest: 'sha256:spec-v1',
        actor: 'merge_service',
        summary: 'Queued exact approved candidate (dam/peer-review passed, 2 distinct approvals).',
        recordedAt: ago(5),
      },
    ],
  }
}

export function specNotApprovedFixture(now = DEFAULT_NOW): DeliverySnapshot {
  const snap = deliveryFixture(now)
  snap.traces[0] = {
    ...snap.traces[0],
    stage: 'spec_pr',
    specApproved: false,
    approvedSpecDigest: null,
    prIds: ['pr-201-spec'],
  }
  snap.candidates = [
    {
      ...snap.candidates[0],
      prId: 'pr-201-spec',
      kind: 'spec',
      title: 'G1 Spec PR: Idempotency keys (not yet merged)',
      peerReviewCheck: 'pending',
      verdicts: [],
      eligibleApprovalCount: 0,
      mergeQueueStatus: 'blocked',
      unresolvedBlockers: ['Spec PR must merge before implementation starts.'],
    },
  ]
  snap.receipts = []
  return snap
}

export function ineligibleVotesFixture(now = DEFAULT_NOW): DeliverySnapshot {
  const snap = deliveryFixture(now)
  const ago = (m: number) => new Date(now - m * 60_000).toISOString()
  snap.candidates[0] = {
    ...snap.candidates[0],
    peerReviewCheck: 'failed',
    mergeQueueStatus: 'blocked',
    eligibleApprovalCount: 0,
    unresolvedBlockers: ['Need 2 distinct eligible independent approvals.'],
    verdicts: [
      {
        verdictId: 'vrd-bad-1',
        prId: 'pr-202-impl',
        reviewerId: 'ada',
        role: 'backend',
        isIndependent: false,
        isShadow: false,
        isContributorOrAlias: true,
        verdict: 'approve',
        headSha: 'head-aaa111',
        baseSha: 'base-000111',
        specDigest: 'sha256:spec-v1',
        policyVersion: 'v1',
        scopeChecked: 'Self review',
        omissions: [],
        eligible: false,
        ineligibilityReason: 'Contributor/alias cannot satisfy an independent review slot.',
        recordedAt: ago(9),
      },
      {
        verdictId: 'vrd-bad-2',
        prId: 'pr-202-impl',
        reviewerId: 'shadow-qa',
        role: 'qa',
        isIndependent: true,
        isShadow: true,
        isContributorOrAlias: false,
        verdict: 'approve',
        headSha: 'head-aaa111',
        baseSha: 'base-000111',
        specDigest: 'sha256:spec-v1',
        policyVersion: 'v1',
        scopeChecked: 'Shadow findings only',
        omissions: [],
        eligible: false,
        ineligibilityReason: 'Shadow reviewer votes carry no merge-gate authority.',
        recordedAt: ago(7),
      },
    ],
  }
  snap.receipts = []
  return snap
}

export function staleRevisionFixture(now = DEFAULT_NOW): DeliverySnapshot {
  const snap = deliveryFixture(now)
  snap.candidates[0] = {
    ...snap.candidates[0],
    headSha: 'head-bbb222',
    peerReviewCheck: 'failed',
    mergeQueueStatus: 'blocked',
    eligibleApprovalCount: 0,
    staleReason: 'PR head SHA changed (head-aaa111 -> head-bbb222); fresh approvals required.',
    unresolvedBlockers: ['Stale approvals invalidated by candidate revision change.'],
  }
  snap.receipts = []
  return snap
}

export function multiPrArchiveFixture(now = DEFAULT_NOW): DeliverySnapshot {
  const snap = deliveryFixture(now)
  snap.traces[0] = {
    ...snap.traces[0],
    stage: 'implementation_pr',
    parentIssueOpen: true,
    prIds: ['pr-201-spec', 'pr-202-impl', 'pr-203-impl'],
    implementationPrsMerged: 1,
    implementationPrsTotal: 2,
    archiveCommitSha: null,
    archivedOnce: false,
  }
  return snap
}
