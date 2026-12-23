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
import type { DeliverySnapshot } from '../../contracts/delivery-v1.ts'
import type { ManagerView } from '../../contracts/manager-v1.ts'
import type { Home } from '../../contracts/onboarding-v1.ts'
import type { DesignRoomsSnapshot } from '../../contracts/rooms-v1.ts'
import { validateDeliverySnapshot } from '../delivery/validation.ts'
import { validateDesignRoomsSnapshot } from '../rooms/validation.ts'
import { serializeNavSearch, type AppTab } from '../ui/navigation.ts'
import {
  derivePipelineStages,
  type PipelineStageId,
  type PipelineStageNode,
  type PipelineStageStatus,
} from './pipeline-stages.ts'

export {
  derivePipelineStages,
  type PipelineStageId,
  type PipelineStageNode,
  type PipelineStageStatus,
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
  rooms: suppliedRooms,
  agentNames = {},
  room,
  inbox,
  onNavigate,
}: {
  home: Home
  view?: ManagerView
  delivery?: DeliverySnapshot
  rooms?: DesignRoomsSnapshot
  agentNames?: Record<string, string>
  room?: (id: string) => void
  inbox?: () => void
  onNavigate?: (tab: AppTab) => void
}) {
  const [fetchedDelivery, setFetchedDelivery] = useState<DeliverySnapshot | undefined>()
  const [fetchedRooms, setFetchedRooms] = useState<DesignRoomsSnapshot | undefined>()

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

  useEffect(() => {
    if (suppliedRooms) return
    const controller = new AbortController()
    const url = `/api/v1/rooms?projectId=${encodeURIComponent(home.id)}`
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
        if (validateDesignRoomsSnapshot(payload, 'live')) {
          setFetchedRooms(payload)
        }
      })
      .catch(() => {
        // Non-fatal: flowchart still renders accurately from home + ManagerView.
      })
    return () => controller.abort()
  }, [suppliedRooms, home.id, home.meeting.roomId, view?.goal?.room, linksKey])

  const effectiveDelivery = suppliedDelivery ?? fetchedDelivery
  const effectiveRooms = suppliedRooms ?? fetchedRooms
  const stages = derivePipelineStages({
    home,
    view,
    delivery: effectiveDelivery,
    rooms: effectiveRooms,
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
