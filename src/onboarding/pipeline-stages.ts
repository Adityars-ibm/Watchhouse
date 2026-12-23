import type {
  DeliverySnapshot,
  DeliveryTraceRecord,
  PullRequestCandidate,
} from '../../contracts/delivery-v1.ts'
import type {
  Goal,
  ManagerView,
  Step,
  Work,
} from '../../contracts/manager-v1.ts'
import type { Home } from '../../contracts/onboarding-v1.ts'
import type {
  DesignRoomsSnapshot,
  DesignRoomView,
} from '../../contracts/rooms-v1.ts'
import { humanizeLabel, truncateWordBoundary } from '../ui/format.ts'
import type { AppTab } from '../ui/navigation.ts'

export type PipelineStageStatus =
  | 'done'
  | 'active'
  | 'waiting'
  | 'failed'
  | 'pending'

export type PipelineStageId =
  | 'idea_repo'
  | 'research'
  | 'planning_room'
  | 'parent_issue'
  | 'openspec_pr'
  | 'spec_merged'
  | 'implementation'
  | 'demo_review_pr'
  | 'merged_archived'

export type PipelineStageNode = {
  id: PipelineStageId
  index: number
  label: string
  status: PipelineStageStatus
  detail: string
  targetTab: AppTab
  targetLabel: string
  externalUrl: string | null
  roomId?: string
}

function safeHttpsUrl(url: string | undefined | null): string | null {
  if (!url) return null
  const trimmed = url.trim()
  if (!/^https:\/\//i.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' ? parsed.toString() : null
  } catch {
    return null
  }
}

function parseTrailingNumber(value: string | undefined | null): number | null {
  if (!value) return null
  const trimmed = value.trim()
  const direct = /^#?(\d+)$/.exec(trimmed)
  if (direct) return Number(direct[1])
  const prMatch = /(?:^|[-_/])pr[-_#]?(\d+)$/i.exec(trimmed)
  if (prMatch) return Number(prMatch[1])
  return null
}

function resolveTraceForProject(
  delivery: DeliverySnapshot | undefined,
  projectId: string,
  goal: Goal | undefined,
): DeliveryTraceRecord | undefined {
  if (!delivery) return undefined
  const matches = delivery.traces.filter((t) => t.projectId === projectId)
  if (!matches.length) return undefined
  if (goal) {
    const exact = matches.find(
      (t) =>
        t.decisionId === goal.id ||
        t.decisionId === `goal-${goal.id}` ||
        t.changeId.includes(goal.id),
    )
    if (exact) return exact
  }
  return [...matches].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
}

function resolvePlanningRoomForProject(
  rooms: DesignRoomsSnapshot | undefined,
  projectId: string,
  preferredRoomId: string | undefined,
): DesignRoomView | undefined {
  if (!rooms) return undefined
  const projectRooms = rooms.rooms.filter((r) => r.projectId === projectId)
  if (!projectRooms.length) return undefined
  const planningRooms = projectRooms
    .filter((r) => r.kind === 'planning')
    .sort((a, b) => {
      const byUpdated = b.updatedAt.localeCompare(a.updatedAt)
      if (byUpdated !== 0) return byUpdated
      return b.createdAt.localeCompare(a.createdAt)
    })
  if (planningRooms.length > 0) return planningRooms[0]
  if (preferredRoomId) {
    return projectRooms.find((r) => r.id === preferredRoomId)
  }
  return undefined
}

function isCandidateMerged(candidate: PullRequestCandidate | undefined): boolean {
  if (!candidate) return false
  return candidate.mergeQueueStatus === 'merged' || Boolean(candidate.mergedCommitSha)
}

function isCandidateFailed(candidate: PullRequestCandidate | undefined): boolean {
  if (!candidate) return false
  return (
    candidate.hasSecurityVeto ||
    candidate.peerReviewCheck === 'failed' ||
    candidate.mergeQueueStatus === 'rejected'
  )
}

function formatAgentShort(
  bindingId: string | undefined,
  agentNames: Record<string, string>,
  view: ManagerView | undefined,
): string {
  if (!bindingId) return ''
  const named = agentNames[bindingId]?.trim()
  if (named) return named
  const role = view?.bindings.find((b) => b.id === bindingId)?.role
  if (role) return humanizeLabel(role)
  return ''
}

function pickStep(
  steps: Step[],
  action: Work,
  goal: Goal | undefined,
): Step | undefined {
  const matching = steps.filter((s) => s.action === action)
  if (!matching.length) return undefined
  const running = matching.find(
    (s) => goal?.status === 'active' && Boolean(s.run) && !s.output,
  )
  if (running) return running
  const pending = matching.find((s) => s.id === goal?.pending)
  if (pending) return pending
  const waiting = matching.find((s) => !s.output)
  if (waiting) return waiting
  return matching[matching.length - 1]
}

function deriveStepStatus(
  steps: Step[],
  goal: Goal | undefined,
): PipelineStageStatus | null {
  if (!steps.length || !goal) return null
  if (steps.some((s) => goal.status === 'failed' && !s.output)) return 'failed'
  if (steps.some((s) => goal.status === 'active' && Boolean(s.run) && !s.output)) {
    return 'active'
  }
  if (steps.some((s) => s.id === goal.pending)) return 'waiting'
  if (steps.some((s) => goal.status === 'paused' && !s.output)) return 'waiting'
  if (steps.every((s) => Boolean(s.output))) return 'done'
  if (steps.some((s) => Boolean(s.run))) return 'waiting'
  return 'pending'
}

function joinDetail(agent: string, note: string): string {
  const trimmedAgent = agent.trim()
  const trimmedNote = note.trim()
  if (trimmedAgent && trimmedNote) return `${trimmedAgent} · ${trimmedNote}`
  return trimmedAgent || trimmedNote
}

export function derivePipelineStages({
  home,
  view,
  delivery,
  rooms,
  agentNames = {},
}: {
  home: Home
  view?: ManagerView
  delivery?: DeliverySnapshot
  rooms?: DesignRoomsSnapshot
  agentNames?: Record<string, string>
}): PipelineStageNode[] {
  const g = view?.goal
  const steps = g?.steps ?? []
  const trace = resolveTraceForProject(delivery, home.id, g)
  const candidates = delivery
    ? delivery.candidates.filter((c) =>
        trace ? c.changeId === trace.changeId : c.projectId === home.id,
      )
    : []
  const specCandidate = candidates.find((c) => c.kind === 'spec')
  const implCandidates = candidates.filter(
    (c) => c.kind === 'implementation' || c.kind === 'fast_path',
  )
  const implCandidate =
    implCandidates.find((c) => !isCandidateMerged(c)) ?? implCandidates[0]

  const issueUrl = safeHttpsUrl(g?.links?.issueUrl)
  const specPrUrl = safeHttpsUrl(g?.links?.specPrUrl)
  const implPrUrl = safeHttpsUrl(g?.links?.implPrUrl)

  const issueNum =
    g?.links?.issueNumber ?? parseTrailingNumber(trace?.parentIssueId)
  const specPrNum =
    g?.links?.specPrNumber ?? parseTrailingNumber(specCandidate?.prId)
  const implPrNum =
    g?.links?.implPrNumber ?? parseTrailingNumber(implCandidate?.prId)

  const fallbackRoomId = home.meeting.roomId || g?.room || undefined
  const planningRoom = resolvePlanningRoomForProject(
    rooms,
    home.id,
    fallbackRoomId,
  )
  const effectiveRoomId = planningRoom?.id ?? fallbackRoomId
  const hasQueuedIntent = Boolean(
    rooms?.issueIntents.some(
      (i) =>
        i.projectId === home.id && (!planningRoom || i.roomId === planningRoom.id),
    ),
  )

  const researchSteps = steps.filter((s) => s.action === 'research')
  const manageSteps = steps.filter((s) => s.action === 'manage')
  const specSteps = steps.filter((s) => s.action === 'spec')
  const implSteps = steps.filter((s) => s.action === 'implement')
  const reviewSteps = steps.filter((s) => s.action === 'review')

  const researchAgent = formatAgentShort(
    pickStep(steps, 'research', g)?.binding,
    agentNames,
    view,
  )
  const manageAgent = formatAgentShort(
    pickStep(steps, 'manage', g)?.binding,
    agentNames,
    view,
  )
  const specAgent = formatAgentShort(
    pickStep(steps, 'spec', g)?.binding,
    agentNames,
    view,
  )
  const implAgent = formatAgentShort(
    pickStep(steps, 'implement', g)?.binding,
    agentNames,
    view,
  )
  const reviewAgent = formatAgentShort(
    pickStep(steps, 'review', g)?.binding,
    agentNames,
    view,
  )

  const specMerged =
    isCandidateMerged(specCandidate) ||
    Boolean(trace?.specApproved) ||
    trace?.stage === 'implementation_pr' ||
    trace?.stage === 'merge_queue' ||
    trace?.stage === 'archived' ||
    Boolean(implPrUrl || implPrNum) ||
    implSteps.some((s) => Boolean(s.run || s.output))

  const implMerged =
    (implCandidates.length > 0 && implCandidates.every(isCandidateMerged)) ||
    (trace !== undefined &&
      trace.implementationPrsTotal > 0 &&
      trace.implementationPrsMerged >= trace.implementationPrsTotal) ||
    trace?.stage === 'archived' ||
    Boolean(trace?.archivedOnce) ||
    g?.status === 'completed'

  const hasIssue = Boolean(issueUrl || issueNum || trace?.parentIssueId)
  const hasSpecPr = Boolean(specPrUrl || specPrNum || specCandidate)
  const hasImplPr = Boolean(implPrUrl || implPrNum || implCandidates.length > 0)

  // 1. Idea & Repo
  const hasRepo = Boolean(home.review?.report.repository.name)
  const hasGoal = Boolean(home.goal.trim() || g?.title.trim())
  const ideaStatus: PipelineStageStatus =
    hasRepo && hasGoal ? 'done' : hasRepo || hasGoal ? 'active' : 'pending'
  const ideaDetail = hasRepo
    ? truncateWordBoundary(home.review!.report.repository.name, 26).text
    : hasGoal
      ? 'Connect repository'
      : 'Add idea & repo'

  // 2. Research
  const researchStepStatus = deriveStepStatus(researchSteps, g)
  let researchStatus: PipelineStageStatus = researchStepStatus ?? 'pending'
  if (
    !researchStepStatus &&
    (effectiveRoomId || hasIssue || hasSpecPr || trace || specSteps.length > 0)
  ) {
    researchStatus = 'done'
  } else if (
    researchStatus === 'waiting' &&
    (effectiveRoomId || hasIssue || hasSpecPr || trace)
  ) {
    researchStatus = 'done'
  }
  const researchNote =
    researchStatus === 'done'
      ? 'Done'
      : researchStatus === 'active'
        ? 'Running'
        : researchStatus === 'waiting'
          ? 'Waiting'
          : researchStatus === 'failed'
            ? 'Failed'
            : 'Review pitches'
  const researchDetail = joinDetail(researchAgent, researchNote)

  // 3. Planning Room
  const manageStepStatus = deriveStepStatus(manageSteps, g)
  let planningStatus: PipelineStageStatus = 'pending'
  let planningNote = 'Start meeting'
  if (hasIssue || hasSpecPr || trace || g?.status === 'completed') {
    planningStatus = 'done'
    planningNote = 'Room decided'
  } else if (planningRoom?.decision?.outcome === 'accept') {
    planningStatus = 'done'
    planningNote = hasQueuedIntent ? 'Accepted · intent queued' : 'Accepted'
  } else if (planningRoom?.phase === 'deadlocked_escalated') {
    planningStatus = 'failed'
    planningNote = 'Escalated to owner'
  } else if (planningRoom?.decision) {
    planningStatus = 'waiting'
    planningNote =
      planningRoom.decision.outcome === 'decline'
        ? 'Declined · start new'
        : planningRoom.decision.outcome === 'defer'
          ? 'Deferred'
          : 'Revision requested'
  } else if (
    planningRoom?.phase === 'revealed_round_1' ||
    planningRoom?.phase === 'rebuttal_round_2'
  ) {
    planningStatus = 'waiting'
    planningNote = 'Ready for decision'
  } else if (planningRoom?.phase === 'blind_round_1') {
    const submitted = planningRoom.submissionStatuses.filter(
      (s) => s.submitted,
    ).length
    const total = planningRoom.submissionStatuses.length
    if (total > 0 && submitted >= total) {
      planningStatus = 'waiting'
      planningNote = 'Ready to reveal'
    } else {
      planningStatus = 'active'
      planningNote = total > 0 ? `Blind R1 (${submitted}/${total})` : 'Blind R1'
    }
  } else if (manageStepStatus === 'failed') {
    planningStatus = 'failed'
    planningNote = 'Failed'
  } else if (manageStepStatus === 'active') {
    planningStatus = 'active'
    planningNote = effectiveRoomId ? 'Open room' : 'Start meeting'
  } else if (effectiveRoomId) {
    planningStatus = g?.status === 'paused' ? 'waiting' : 'active'
    planningNote = g?.status === 'paused' ? 'Paused' : 'Open room'
  } else if (home.meeting.blockers.length > 0) {
    planningStatus = 'waiting'
    planningNote = `${home.meeting.blockers.length} blocker${home.meeting.blockers.length === 1 ? '' : 's'}`
  }
  const planningDetail = joinDetail(manageAgent, planningNote)

  // 4. Parent Issue
  const planningAccepted = planningRoom?.decision?.outcome === 'accept'
  const issueStatus: PipelineStageStatus = hasIssue
    ? 'done'
    : planningAccepted || hasQueuedIntent || (effectiveRoomId && g?.status === 'active')
      ? 'waiting'
      : 'pending'
  const issueDetail = issueNum
    ? `Issue #${issueNum}`
    : hasIssue
      ? 'Issue linked'
      : hasQueuedIntent
        ? 'Intent queued · Publish'
        : issueStatus === 'waiting'
          ? 'Ready to publish'
          : 'Publish issue'

  // 5. OpenSpec PR
  const specStepStatus = deriveStepStatus(specSteps, g)
  let openSpecStatus: PipelineStageStatus = 'pending'
  if (isCandidateFailed(specCandidate) || specStepStatus === 'failed') {
    openSpecStatus = 'failed'
  } else if (hasSpecPr || specMerged) {
    openSpecStatus = 'done'
  } else if (specStepStatus === 'active') {
    openSpecStatus = 'active'
  } else if (specStepStatus === 'waiting') {
    openSpecStatus = 'waiting'
  } else if (specStepStatus === 'done' || (hasIssue && !hasSpecPr)) {
    openSpecStatus = 'waiting'
  }
  const specPrLabel = specPrNum ? `Spec PR #${specPrNum}` : 'Spec PR'
  const openSpecDetail = hasSpecPr
    ? joinDetail(specAgent, specPrLabel)
    : openSpecStatus === 'active'
      ? joinDetail(specAgent, 'Drafting')
      : openSpecStatus === 'waiting'
        ? joinDetail(specAgent, specStepStatus === 'done' ? 'Open PR' : 'Waiting')
        : openSpecStatus === 'failed'
          ? joinDetail(specAgent, 'Blocked')
          : joinDetail(specAgent, 'Draft spec')

  // 6. Spec Merged
  let specMergedStatus: PipelineStageStatus = 'pending'
  if (isCandidateFailed(specCandidate)) {
    specMergedStatus = 'failed'
  } else if (specMerged) {
    specMergedStatus = 'done'
  } else if (hasSpecPr) {
    specMergedStatus = 'waiting'
  }
  const specMergedDetail = specMerged
    ? specPrNum
      ? `Spec PR #${specPrNum} · Merged`
      : 'Merged'
    : specMergedStatus === 'failed'
      ? 'Review veto / CI'
      : specMergedStatus === 'waiting'
        ? specPrNum
          ? `Spec PR #${specPrNum} · Review`
          : 'Awaiting merge'
        : 'After spec PR'

  // 7. Implementation
  const implStepStatus = deriveStepStatus(implSteps, g)
  let implStatus: PipelineStageStatus = 'pending'
  if (implStepStatus === 'failed' || isCandidateFailed(implCandidate)) {
    implStatus = 'failed'
  } else if (hasImplPr || implMerged) {
    implStatus = 'done'
  } else if (implStepStatus === 'active') {
    implStatus = 'active'
  } else if (implStepStatus === 'waiting') {
    implStatus = 'waiting'
  } else if (implStepStatus === 'done' || specMerged) {
    implStatus = 'waiting'
  }
  const implPrLabel = implPrNum ? `Impl PR #${implPrNum}` : 'Impl PR'
  const implDetail = hasImplPr
    ? joinDetail(implAgent, implPrLabel)
    : implStatus === 'active'
      ? joinDetail(implAgent, 'Coding')
      : implStatus === 'waiting'
        ? joinDetail(implAgent, implStepStatus === 'done' ? 'Open PR' : 'Waiting')
        : implStatus === 'failed'
          ? joinDetail(implAgent, 'Blocked')
          : joinDetail(implAgent, 'After spec')

  // 8. Demo & Review PR
  const reviewStepStatus = deriveStepStatus(reviewSteps, g)
  let demoStatus: PipelineStageStatus = 'pending'
  if (isCandidateFailed(implCandidate) || reviewStepStatus === 'failed') {
    demoStatus = 'failed'
  } else if (implMerged) {
    demoStatus = 'done'
  } else if (reviewStepStatus === 'active') {
    demoStatus = 'active'
  } else if (
    view?.amendmentRequested ||
    hasImplPr ||
    reviewStepStatus === 'waiting' ||
    (g?.pending && reviewSteps.some((s) => s.id === g.pending))
  ) {
    demoStatus = 'waiting'
  }
  const demoDetail = implMerged
    ? implPrNum
      ? `Impl PR #${implPrNum} · Merged`
      : 'Approved & merged'
    : view?.amendmentRequested
      ? 'Amend spec'
      : demoStatus === 'failed'
        ? joinDetail(reviewAgent, 'Changes / CI')
        : demoStatus === 'active'
          ? joinDetail(reviewAgent, 'Reviewing')
          : demoStatus === 'waiting'
            ? joinDetail(
                reviewAgent,
                implPrNum ? `Impl PR #${implPrNum} · Waiting` : 'Awaiting merge',
              )
            : joinDetail(reviewAgent, 'Demo & review')

  // 9. Merged & Archived
  const isArchived = Boolean(
    trace?.stage === 'archived' || trace?.archivedOnce || g?.status === 'completed',
  )
  const isRolledBack = trace?.stage === 'rolled_back'
  let archivedStatus: PipelineStageStatus = 'pending'
  if (isRolledBack || g?.status === 'failed') {
    archivedStatus = 'failed'
  } else if (isArchived) {
    archivedStatus = 'done'
  } else if (implMerged) {
    archivedStatus = 'waiting'
  }
  const archivedDetail = isRolledBack
    ? 'Rolled back'
    : g?.status === 'failed' && !isArchived
      ? 'Goal failed'
      : isArchived
        ? 'Archived & closed'
        : implMerged
          ? 'Verify archive'
          : 'Close & archive'

  return [
    {
      id: 'idea_repo',
      index: 1,
      label: 'Idea & Repo',
      status: ideaStatus,
      detail: ideaDetail,
      targetTab: hasRepo ? 'memory' : 'office',
      targetLabel: hasRepo ? 'Memory' : 'Office',
      externalUrl: null,
    },
    {
      id: 'research',
      index: 2,
      label: 'Research',
      status: researchStatus,
      detail: researchDetail,
      targetTab: 'research',
      targetLabel: 'Research',
      externalUrl: null,
    },
    {
      id: 'planning_room',
      index: 3,
      label: 'Planning Room',
      status: planningStatus,
      detail: planningDetail,
      targetTab: 'rooms',
      targetLabel: 'Rooms',
      externalUrl: null,
      roomId: effectiveRoomId,
    },
    {
      id: 'parent_issue',
      index: 4,
      label: 'Parent Issue',
      status: issueStatus,
      detail: issueDetail,
      targetTab: 'delivery',
      targetLabel: 'Delivery',
      externalUrl: issueUrl,
    },
    {
      id: 'openspec_pr',
      index: 5,
      label: 'OpenSpec PR',
      status: openSpecStatus,
      detail: openSpecDetail,
      targetTab: hasSpecPr ? 'delivery' : 'runs',
      targetLabel: hasSpecPr ? 'Delivery' : 'Runs',
      externalUrl: specPrUrl,
    },
    {
      id: 'spec_merged',
      index: 6,
      label: 'Spec Merged',
      status: specMergedStatus,
      detail: specMergedDetail,
      targetTab: 'delivery',
      targetLabel: 'Delivery',
      externalUrl: specPrUrl,
    },
    {
      id: 'implementation',
      index: 7,
      label: 'Implementation',
      status: implStatus,
      detail: implDetail,
      targetTab: hasImplPr ? 'delivery' : 'runs',
      targetLabel: hasImplPr ? 'Delivery' : 'Runs',
      externalUrl: implPrUrl,
    },
    {
      id: 'demo_review_pr',
      index: 8,
      label: 'Demo & Review PR',
      status: demoStatus,
      detail: demoDetail,
      targetTab:
        view?.amendmentRequested || g?.pending ? 'inbox' : 'delivery',
      targetLabel:
        view?.amendmentRequested || g?.pending ? 'Needs You' : 'Delivery',
      externalUrl: implPrUrl,
    },
    {
      id: 'merged_archived',
      index: 9,
      label: 'Merged & Archived',
      status: archivedStatus,
      detail: archivedDetail,
      targetTab: 'delivery',
      targetLabel: 'Delivery',
      externalUrl: null,
    },
  ]
}
