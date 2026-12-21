import type { DeliverySnapshot } from '../../contracts/delivery-v1.ts'
import type { DesignRoomView } from '../../contracts/rooms-v1.ts'

import type { Goal } from '../../contracts/manager-v1.ts'

export function version(g: Goal) {
  return String(g.registry) + (g.amendment ? '-r' + g.amendment.revision : '')
}

export function demoState(
  rooms: DesignRoomView[],
  project: string,
  change: string,
  amendment?: Goal['amendment'],
) {
  const demos = rooms.filter(
    (r) => r.projectId === project && r.kind === 'demo' && r.workRef === change,
  )
  const pending = demos
    .flatMap((r) => {
      if (!r.implementationPausedForSpec && !r.specAmendmentRequested) return []
      const feedback = (r.demoFeedback ?? []).filter((f) => f.reopensSpecGate)
      return feedback.length
        ? feedback.map((f) => ({ key: r.id + ':' + f.id, summary: f.summary }))
        : [{ key: r.id, summary: 'Amend the specification after demo feedback.' }]
    })
    .filter((f) => !amendment?.handled.includes(f.key))
  const latest = demos
    .filter((r) => !amendment?.priorDemos.includes(r.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  return { pending, latest, ids: demos.map((r) => r.id) }
}

export function verified(
  snapshot: DeliverySnapshot,
  project: string,
  room: DesignRoomView | undefined,
  rooms: DesignRoomView[],
  change?: string,
  goal?: Goal,
) {
  const wait = (reason: string, spec = false) => ({ spec, done: false, reason })
  if (
    !room ||
    room.projectId !== project ||
    room.decision?.outcome !== 'accept' ||
    !room.issueIntents.some((i) => i.decisionId === room.decision?.decisionId)
  )
    return wait('Planning decision required.')
  const traces = snapshot.traces.filter(
    (t) => t.projectId === project && t.decisionId === room.decision!.decisionId,
  )
  const trace = traces[0]
  if (!trace || traces.length !== 1 || (change && trace.changeId !== change))
    return wait('Link the accepted decision to one parent issue in Delivery.')
  if (
    !trace.specApproved ||
    !trace.approvedSpecDigest ||
    trace.specDriftDetected ||
    trace.stage === 'rolled_back'
  )
    return wait('Waiting for approved OpenSpec merge.')
  const prs = snapshot.candidates.filter(
    (p) =>
      p.projectId === project &&
      p.changeId === trace.changeId &&
      trace.prIds.includes(p.prId) &&
      (!goal || p.policyVersion === version(goal)),
  )
  const merged = prs.filter(
    (p) =>
      p.mergeQueueStatus === 'merged' &&
      p.mergedCommitSha &&
      p.specDigest === trace.approvedSpecDigest &&
      p.ciPassed &&
      p.peerReviewCheck === 'passed' &&
      !p.staleReason &&
      !p.hasSecurityVeto &&
      !p.unresolvedBlockers.length &&
      p.ownerDecisionSatisfied &&
      p.eligibleApprovalCount >= 2 &&
      new Set(
        p.verdicts
          .filter(
            (v) =>
              v.eligible &&
              v.isIndependent &&
              !v.isShadow &&
              !v.isContributorOrAlias &&
              v.verdict === 'approve' &&
              v.headSha === p.headSha &&
              v.baseSha === p.baseSha &&
              v.policyVersion === p.policyVersion &&
              v.specDigest === p.specDigest,
          )
          .map((v) => v.reviewerId),
      ).size >= 2,
  )
  if (!merged.some((p) => p.kind === 'spec'))
    return wait('Verify two independent approvals and a merged spec.')
  const { latest: demo, pending } = demoState(rooms, project, trace.changeId, goal?.amendment)
  if (pending.length) return wait('Demo reopened the spec gate.')
  if (!demo || demo.requiresReDemo || demo.decision?.outcome !== 'accept')
    return wait('Record an accepted demo in Rooms.', true)
  const implementations = merged.filter((p) => p.kind === 'implementation')
  if (
    !implementations.length ||
    implementations.length !== trace.implementationPrsTotal ||
    !implementations.every((p) =>
      demo.presenterEvidence.some((e) => e.kind === 'commit' && e.label === p.headSha),
    )
  )
    return wait('Waiting for reviewed implementation merges and matching demo evidence.', true)
  if (
    trace.stage !== 'archived' ||
    trace.parentIssueOpen ||
    !trace.archivedOnce ||
    !trace.archiveCommitSha ||
    snapshot.receipts.filter((r) => r.changeId === trace.changeId && r.kind === 'archived')
      .length !== 1
  )
    return wait('Waiting for archive and parent closure.', true)
  return { spec: true, done: true, reason: 'Verified' }
}

import type { DeliveryStore } from '../store/delivery-store.ts'
import type { PullRequestCandidate } from '../../contracts/delivery-v1.ts'
import { check } from './plan.ts'

// Called only after an authenticated provider read. Never submit a merge here.
export function recordHumanMerge(
  store: DeliveryStore,
  candidate: PullRequestCandidate,
  sha: string,
) {
  store.transaction(() => {
    const pr = store.getPr(candidate.prId),
      trace = store.getTrace(candidate.changeId)
    check(
      pr &&
        trace &&
        pr.changeId === trace.changeId &&
        pr.projectId === trace.projectId &&
        pr.headSha === candidate.headSha &&
        pr.baseSha === candidate.baseSha &&
        pr.specDigest === candidate.specDigest &&
        pr.policyVersion === candidate.policyVersion,
      'Candidate changed.',
    )
    if (pr.mergeQueueStatus === 'merged') {
      check(pr.mergedCommitSha === sha, 'Merge changed.')
      return
    }
    check(
      !trace.shadowComparisonMode &&
        !trace.specDriftDetected &&
        !trace.archivedOnce &&
        trace.stage !== 'rolled_back' &&
        pr.ciPassed &&
        pr.peerReviewCheck === 'passed' &&
        pr.ownerDecisionSatisfied &&
        !pr.hasSecurityVeto &&
        !pr.staleReason &&
        !pr.unresolvedBlockers.length &&
        pr.eligibleApprovalCount >= 2 &&
        pr.requiredApprovals === 2,
      'Review and CI evidence required.',
    )
    const updatedAt = new Date().toISOString()
    check(
      pr.kind === 'spec' ||
        (pr.kind === 'implementation' &&
          trace.specApproved &&
          trace.approvedSpecDigest === pr.specDigest),
      'Spec approval required.',
    )
    store.updatePr({ ...pr, mergeQueueStatus: 'merged', mergedCommitSha: sha, updatedAt })
    store.updateTrace(
      pr.kind === 'spec'
        ? {
            ...trace,
            specApproved: true,
            approvedSpecDigest: pr.specDigest,
            stage: 'implementation_pr',
            updatedAt,
          }
        : {
            ...trace,
            implementationPrsMerged: trace.implementationPrsMerged + 1,
            stage: 'merge_queue',
            updatedAt,
          },
    )
    store.insertReceipt({
      receiptId: 'human-' + pr.prId,
      changeId: trace.changeId,
      kind: 'merged',
      candidateSha: sha,
      specDigest: pr.specDigest,
      actor: 'owner',
      summary: 'Verified GitHub human merge of ' + pr.prId,
      recordedAt: updatedAt,
    })
  })
}
