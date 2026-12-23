import { useEffect, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Circle,
  Clock,
  ExternalLink,
  GitMerge,
  Loader2,
  ListChecks,
} from 'lucide-react'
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
import { validateDeliverySnapshot } from '../delivery/validation.ts'
import { humanizeLabel, truncateWordBoundary } from '../ui/format.ts'
import { serializeNavSearch, type AppTab } from '../ui/navigation.ts'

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

const SETUP_GUIDE_STEPS: ReadonlyArray<{
  stageId: PipelineStageId
  title: string
  hint: string
}> = [
  {
    stageId: 'idea_repo',
    title: 'Idea + Repo',
    hint: 'Define the project goal and connect a GitHub repository.',
  },
  {
    stageId: 'research',
    title: 'Team & Research',
    hint: 'Add agents (and promote reviewers out of shadow mode when needed), then review or draft pitches in Research.',
  },
  {
    stageId: 'planning_room',
    title: 'Planning Room',
    hint: 'Run blind Round 1 positions, reveal responses, and record the Owner decision.',
  },
  {
    stageId: 'parent_issue',
    title: 'Manager Goal & Publish Issue',
    hint: 'Confirm grants in Registry, start a Goal in Manager, and click Publish issue.',
  },
  {
    stageId: 'openspec_pr',
    title: 'Open Spec PR',
    hint: 'Wait for the Architect to draft the OpenSpec proposal, then click Open spec PR.',
  },
  {
    stageId: 'spec_merged',
    title: 'Peer Reviews + Human Merge',
    hint: 'Collect independent reviews & CI checks, merge the Spec PR on GitHub, and click Verify human merge.',
  },
  {
    stageId: 'implementation',
    title: 'Implementation PR',
    hint: 'Engineers build against the merged spec; click Open implementation PR to open the draft PR.',
  },
  {
    stageId: 'demo_review_pr',
    title: 'Demo & Review PR',
    hint: 'Review the demo and PR (or amend spec if scope changes), then merge the PR on GitHub.',
  },
  {
    stageId: 'merged_archived',
    title: 'Merge & Archive',
    hint: 'Click Verify archive in Manager to archive the OpenSpec and close the parent issue.',
  },
]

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
  agentNames = {},
}: {
  home: Home
  view?: ManagerView
  delivery?: DeliverySnapshot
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

  const roomId = g?.room || home.meeting.roomId || undefined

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
    (roomId || hasIssue || hasSpecPr || trace || specSteps.length > 0)
  ) {
    researchStatus = 'done'
  } else if (
    researchStatus === 'waiting' &&
    (roomId || hasIssue || hasSpecPr || trace)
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
  if (hasIssue || hasSpecPr || trace || g?.status === 'completed') {
    planningStatus = 'done'
  } else if (manageStepStatus === 'failed') {
    planningStatus = 'failed'
  } else if (manageStepStatus === 'active') {
    planningStatus = 'active'
  } else if (roomId) {
    planningStatus = g?.status === 'paused' ? 'waiting' : 'active'
  } else if (home.meeting.blockers.length > 0) {
    planningStatus = 'waiting'
  }
  const planningNote =
    planningStatus === 'done'
      ? 'Room decided'
      : planningStatus === 'failed'
        ? 'Failed'
        : roomId
          ? g?.status === 'paused'
            ? 'Paused'
            : 'Open room'
          : home.meeting.blockers.length > 0
            ? `${home.meeting.blockers.length} blocker${home.meeting.blockers.length === 1 ? '' : 's'}`
            : 'Start meeting'
  const planningDetail = joinDetail(manageAgent, planningNote)

  // 4. Parent Issue
  const issueStatus: PipelineStageStatus = hasIssue
    ? 'done'
    : roomId && g?.status === 'active'
      ? 'waiting'
      : 'pending'
  const issueDetail = issueNum
    ? `Issue #${issueNum}`
    : hasIssue
      ? 'Issue linked'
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
      roomId,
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

function StatusIcon({ status }: { status: PipelineStageStatus }) {
  switch (status) {
    case 'done':
      return <CheckCircle2 size={14} aria-hidden="true" />
    case 'active':
      return <Loader2 size={14} className="wh-flowchart-spin" aria-hidden="true" />
    case 'waiting':
      return <Clock size={14} aria-hidden="true" />
    case 'failed':
      return <AlertCircle size={14} aria-hidden="true" />
    case 'pending':
    default:
      return <Circle size={13} aria-hidden="true" />
  }
}

const STATUS_LABELS: Record<PipelineStageStatus, string> = {
  done: 'Done',
  active: 'Active',
  waiting: 'Waiting',
  failed: 'Needs attention',
  pending: 'Pending',
}

function navigateToTab(tab: AppTab, projectId: string) {
  if (typeof window === 'undefined') return
  const nextSearch = serializeNavSearch({ tab, projectId }, window.location.search)
  const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`
  window.history.pushState(null, '', nextUrl)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function PipelineFlowchart({
  home,
  view,
  delivery: suppliedDelivery,
  agentNames = {},
  room,
  inbox,
  onNavigate,
}: {
  home: Home
  view?: ManagerView
  delivery?: DeliverySnapshot
  agentNames?: Record<string, string>
  room?: (id: string) => void
  inbox?: () => void
  onNavigate?: (tab: AppTab) => void
}) {
  const [fetchedDelivery, setFetchedDelivery] = useState<DeliverySnapshot | undefined>()

  const linksKey = [
    home.id,
    view?.revision ?? '',
    view?.goal?.links?.issueNumber ?? '',
    view?.goal?.links?.specPrNumber ?? '',
    view?.goal?.links?.implPrNumber ?? '',
  ].join(':')

  useEffect(() => {
    if (suppliedDelivery) return
    const controller = new AbortController()
    const url = `/api/v1/delivery?projectId=${encodeURIComponent(home.id)}`
    fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
    })
      .then(async (res) => {
        if (!res.ok || controller.signal.aborted) return
        const payload: unknown = await res.json().catch(() => null)
        if (controller.signal.aborted) return
        if (validateDeliverySnapshot(payload, 'live')) {
          setFetchedDelivery(payload)
        }
      })
      .catch(() => {
        // Non-fatal: flowchart still renders accurately from home + ManagerView.
      })
    return () => controller.abort()
  }, [suppliedDelivery, home.id, linksKey])

  const effectiveDelivery = suppliedDelivery ?? fetchedDelivery
  const stages = derivePipelineStages({
    home,
    view,
    delivery: effectiveDelivery,
    agentNames,
  })
  const doneCount = stages.filter((s) => s.status === 'done').length
  const currentStage =
    stages.find((s) => s.status === 'failed') ??
    stages.find((s) => s.status === 'active') ??
    stages.find((s) => s.status === 'waiting')

  function openStageTab(stage: PipelineStageNode) {
    if (stage.targetTab === 'rooms' && stage.roomId && room) {
      room(stage.roomId)
      return
    }
    if (stage.targetTab === 'inbox' && inbox) {
      inbox()
      return
    }
    if (onNavigate) {
      onNavigate(stage.targetTab)
      return
    }
    navigateToTab(stage.targetTab, home.id)
  }

  return (
    <section
      className="wh-flowchart"
      aria-label="Task and PR pipeline flowchart"
    >
      <div className="wh-flowchart-head">
        <div className="wh-flowchart-title">
          <GitMerge size={15} aria-hidden="true" />
          <h3>Task &amp; PR Pipeline</h3>
          <span className="wh-flowchart-summary">
            {doneCount} / {stages.length} complete
            {currentStage ? ` · ${STATUS_LABELS[currentStage.status]}: ${currentStage.label}` : ''}
          </span>
          {currentStage &&
            (currentStage.externalUrl ? (
              <a
                className={`wh-flowchart-next status-${currentStage.status}`}
                href={currentStage.externalUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Next: {currentStage.label}
                <ExternalLink size={11} aria-hidden="true" />
              </a>
            ) : (
              <button
                type="button"
                className={`wh-flowchart-next status-${currentStage.status}`}
                onClick={() => openStageTab(currentStage)}
              >
                Next: {currentStage.label}
                <ChevronRight size={11} aria-hidden="true" />
              </button>
            ))}
        </div>
        <div className="wh-flowchart-legend" aria-hidden="true">
          <span className="wh-flowchart-legend-item status-done">Done</span>
          <span className="wh-flowchart-legend-item status-active">Active</span>
          <span className="wh-flowchart-legend-item status-waiting">Waiting</span>
          <span className="wh-flowchart-legend-item status-failed">Attention</span>
        </div>
      </div>

      <div className="wh-flowchart-track">
        <ol className="wh-flowchart-steps">
          {stages.map((stage, idx) => {
            const ariaDesc = `${stage.index}. ${stage.label} — ${STATUS_LABELS[stage.status]}: ${stage.detail}`
            return (
              <li
                key={stage.id}
                className={`wh-flowchart-step status-${stage.status}`}
              >
                <div className="wh-flowchart-card">
                  {stage.externalUrl ? (
                    <a
                      className={`wh-flowchart-node status-${stage.status}`}
                      href={stage.externalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`${ariaDesc} (opens GitHub in new tab)`}
                      title={`${stage.label}: ${stage.detail}`}
                    >
                      <span className="wh-flowchart-badge">
                        <StatusIcon status={stage.status} />
                        <span>{stage.index}</span>
                        <ExternalLink
                          size={11}
                          className="wh-flowchart-ext"
                          aria-hidden="true"
                        />
                      </span>
                      <span className="wh-flowchart-label">{stage.label}</span>
                      <span className="wh-flowchart-sub">{stage.detail}</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      className={`wh-flowchart-node status-${stage.status}`}
                      onClick={() => openStageTab(stage)}
                      aria-label={`${ariaDesc} (open ${stage.targetLabel})`}
                      title={`${stage.label}: ${stage.detail}`}
                    >
                      <span className="wh-flowchart-badge">
                        <StatusIcon status={stage.status} />
                        <span>{stage.index}</span>
                      </span>
                      <span className="wh-flowchart-label">{stage.label}</span>
                      <span className="wh-flowchart-sub">{stage.detail}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="wh-flowchart-tablink"
                    onClick={() => openStageTab(stage)}
                  >
                    {stage.targetLabel}
                    <ChevronRight size={11} aria-hidden="true" />
                  </button>
                </div>
                {idx < stages.length - 1 && (
                  <span
                    className={`wh-flowchart-connector status-${stage.status}`}
                    aria-hidden="true"
                  >
                    <ArrowRight size={13} />
                  </span>
                )}
              </li>
            )
          })}
        </ol>
      </div>

      <details className="wh-flowchart-guide">
        <summary>
          <ListChecks size={14} aria-hidden="true" />
          <span>Idea → Merged PR Setup Guide</span>
        </summary>
        <ol className="wh-flowchart-guide-list">
          {SETUP_GUIDE_STEPS.map((guideStep, idx) => {
            const matched = stages.find((s) => s.id === guideStep.stageId)
            const done = matched?.status === 'done'
            const isActive =
              matched?.status === 'active' || matched?.status === 'waiting'
            return (
              <li
                key={guideStep.stageId}
                className={
                  done
                    ? 'is-done'
                    : isActive
                      ? 'is-current'
                      : undefined
                }
              >
                <span className="wh-flowchart-guide-mark" aria-hidden="true">
                  {done ? <CheckCircle2 size={13} /> : idx + 1}
                </span>
                <div>
                  <strong>{guideStep.title}</strong>
                  <p>{guideStep.hint}</p>
                </div>
              </li>
            )
          })}
        </ol>
      </details>
    </section>
  )
}
