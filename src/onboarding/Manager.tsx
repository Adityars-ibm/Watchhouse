import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ExternalLink,
  ListOrdered,
  PauseCircle,
  Play,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  actions,
  modes,
  type Restriction,
} from '../../contracts/manager-v1.ts'
import type { Home } from '../../contracts/onboarding-v1.ts'
import { Dialog } from '../office/presentation.tsx'
import { registryClient } from '../registry/client.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { MarkdownBlock, TechDetails } from '../ui/MarkdownBlock.tsx'
import { formatUsd } from '../ui/format.ts'
import { Timestamp } from '../ui/Timestamp.tsx'
import {
  describeGoalActivity,
  evaluateAutoRunStatus,
  isGoalTerminal,
  postManagerCommand,
  type ManagerCommandAction,
  type ManagerCommandBody,
  type ManagerPolicy,
  type ManagerQueuedGoal,
  type ManagerRecentGoal,
  type ManagerViewState,
  type QueueSource,
} from './client.ts'
import { PipelineFlowchart } from './PipelineFlowchart.tsx'

const publishGuidance =
  'To enable draft GitHub publication, open Registry → Projects → Edit project and add "publish" to Allowed actions. Also confirm the Manager binding\'s allowed actions do not exclude "publish".'

const publishNotices: Record<string, string> = {
  issue: 'Published GitHub issue — view in Delivery.',
  issue_modify: 'Updated GitHub issue.',
  issue_replace: 'Closed previous issue and opened a replacement on GitHub.',
  spec: 'Opened draft Spec PR — view in Delivery.',
  implementation: 'Opened draft Implementation PR — view in Delivery.',
  redo_spec: 'Closed old Spec PR and queued a fresh OpenSpec revision.',
  redo_implementation:
    'Closed old Implementation PR and queued a fresh implementation revision.',
  verify: 'Verified human merge on GitHub — view in Delivery.',
  archive: 'Verified archive and parent issue closure — view in Delivery.',
}

const fieldTips: Record<
  'spend' | 'tokens' | 'maxCycles' | 'cooldownMinutes',
  string
> = {
  spend:
    'Maximum USD reserved per manager-dispatched run. Must be above 0 for automatic cycles.',
  tokens:
    'Maximum tokens reserved per manager-dispatched run. Must be above 0 for automatic cycles.',
  maxCycles:
    'Maximum consecutive planning/execution cycles the manager may run before pausing.',
  cooldownMinutes:
    'Minimum wait time between automatic cycles in Scheduled or Continuous mode.',
}

const modeHints: Record<(typeof modes)[number], string> = {
  Manual: 'You start goals and approve actions manually.',
  'Goal-driven':
    'Manager advances an active goal step-by-step within Registry grants.',
  Scheduled:
    'Starts a new cycle automatically at the daily time configured below.',
  Continuous:
    'Starts queued or new cycles automatically after cooldown until the cycle limit is reached.',
}

const COMMON_TIMEZONES = [
  'UTC',
  'America/Los_Angeles',
  'America/Denver',
  'America/Chicago',
  'America/New_York',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
] as const

const CUSTOM_TIMEZONE_OPTION = '__custom__'

const publishLabels: Record<string, string> = {
  issue: 'Publish issue',
  spec: 'Open spec PR',
  implementation: 'Open implementation PR',
  verify: 'Verify human merge',
  archive: 'Verify archive',
}

const ruleLabels: Record<string, string> = {
  automatic: 'Automatic',
  approval: 'Require approval',
  disabled: 'Disabled',
}

const sourceLabels: Record<QueueSource, string> = {
  owner: 'Owner',
  continuous: 'Continuous',
  scheduled: 'Scheduled',
}

const recentStatusLabels: Record<ManagerRecentGoal['status'], string> = {
  active: 'Active',
  paused: 'Paused',
  cancelling: 'Cancelling',
  cancelled: 'Cancelled',
  completed: 'Completed',
  failed: 'Failed',
}

function safeExternalUrl(url: string | undefined): string | null {
  if (!url) return null
  return /^https?:\/\//i.test(url) ? url : null
}

function tryFormatJson(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2)
  } catch {
    return null
  }
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  if (min > 0) return `${min}m ${sec}s`
  return `${sec}s`
}

function formatActionName(action: string): string {
  return action ? action[0].toUpperCase() + action.slice(1) : action
}

function truncatePreview(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return clean.slice(0, max - 1).trimEnd() + '…'
}

const ISO_PREFIX =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) · ([\s\S]*)$/

function dedupeConsecutive(
  events: string[],
): Array<{ timestamp: string | null; text: string; count: number }> {
  const out: Array<{ timestamp: string | null; text: string; count: number }> =
    []
  for (const raw of events) {
    const match = ISO_PREFIX.exec(raw)
    const timestamp = match ? match[1] : null
    const text = match ? match[2] : raw
    const prev = out.at(-1)
    if (prev && prev.text === text) {
      prev.count += 1
    } else {
      out.push({ timestamp, text, count: 1 })
    }
  }
  return out
}

function InlineSpinner() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      aria-hidden="true"
      className="wh-inline-spinner"
    >
      <circle cx="12" cy="12" r="9" opacity="0.25" />
      <path d="M21 12a9 9 0 0 0-9-9">
        <animateTransform
          attributeName="transform"
          type="rotate"
          from="0 12 12"
          to="360 12 12"
          dur="0.9s"
          repeatCount="indefinite"
        />
      </path>
    </svg>
  )
}

type ConfirmRequest = {
  title: string
  message: string
  details?: Array<{ label: string; value: string }>
  confirmLabel: string
  onConfirm: () => void
}

type FeedbackSlot = 'composer' | 'publish' | 'queue' | 'lifecycle'

export function Manager({
  home,
  room,
  inbox,
}: {
  home: Home
  room: (id: string) => void
  inbox?: () => void
}) {
  const [view, set] = useState<ManagerViewState>(),
    [draft, edit] = useState<ManagerPolicy>(),
    [preview, show] = useState<ManagerViewState>()
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [notice, setNotice] = useState(''),
    [feedbackTarget, setFeedbackTarget] = useState<FeedbackSlot>('composer'),
    [title, rename] = useState('')
  const [scope, choose] = useState({ binding: '', task: '' })
  const [agentNames, setAgentNames] = useState<Record<string, string>>({})
  const [projectMeta, setProjectMeta] = useState<{
    autonomyLevel?: number
    riskTier?: 'low' | 'medium' | 'high'
  }>({})
  const [customTzMode, setCustomTzMode] = useState(false)
  const [configOpen, setConfigOpen] = useState(false)
  const [pendingConfirm, setPendingConfirm] = useState<ConfirmRequest | null>(
    null,
  )
  const [retryingStep, setRetryingStep] = useState('')
  const [issueReviseOpen, setIssueReviseOpen] = useState(false)
  const [issueFeedback, setIssueFeedback] = useState('')
  const [issueMode, setIssueMode] = useState<'modify' | 'replace'>('modify')
  const [prRedoOpen, setPrRedoOpen] = useState(false)
  const [prRedoStage, setPrRedoStage] = useState<'spec' | 'implementation'>(
    'spec',
  )
  const [prRedoFeedback, setPrRedoFeedback] = useState('')
  const [tickNow, setTickNow] = useState(Date.now)
  const seededGoalRef = useRef(false)
  const stepTimerRef = useRef<{ key: string; startedAt: number } | null>(null)
  const generation = useRef(0)
  const base = useRef(0)

  async function send(
    action: ManagerCommandAction,
    quiet = false,
    stage?: string,
    retry?: string,
    extra?: Partial<ManagerCommandBody>,
  ) {
    const req = ++generation.current
    if (action === 'retry' && retry) setRetryingStep(retry)
    if (!quiet) {
      setFeedbackTarget(
        action === 'publish' ||
          action === 'issue_satisfy' ||
          action === 'issue_revise'
          ? 'publish'
          : action === 'start' || action === 'enqueue'
            ? 'composer'
            : action === 'remove_queued' ||
                action === 'reorder_queue' ||
                action === 'clear_queue'
              ? 'queue'
              : 'lifecycle',
      )
      wait(true)
      fail('')
      setNotice('')
    }
    try {
      const payload: ManagerCommandBody = {
        action,
        stage,
        provider: view?.provider,
        projectId: home.id,
        revision: draft ? base.current : view?.revision,
        registry: view?.registry,
        goal: view?.goal?.id,
        step: retry ?? view?.goal?.pending,
        key: crypto.randomUUID(),
        title: extra?.title ?? title,
        policy: draft ?? view?.policy,
        ...scope,
        ...extra,
      }
      const res = await postManagerCommand(payload)
      if (req !== generation.current) return
      if (res.status === 404 || res.status === 401 || res.status === 403) {
        set(undefined)
        return
      }
      if (!res.ok || !res.data) {
        throw Error(res.error || 'Unable to verify goal.')
      }
      const data = res.data
      if (action === 'preview') {
        show(data)
      } else {
        set(data)
        if (!seededGoalRef.current && !data.goal && home.goal) {
          seededGoalRef.current = true
          rename(home.goal)
        } else {
          seededGoalRef.current = true
        }
        if (data.goal?.status !== 'paused') setRetryingStep('')
        if (action === 'apply') {
          edit(undefined)
          show(undefined)
          setConfigOpen(false)
          setNotice('Manager policy updated.')
        }
        if (action === 'start') {
          rename('')
          const qLen = data.queue?.length ?? 0
          setNotice(
            extra?.title && data.goal && data.goal.title !== extra.title
              ? `Added to queue (#${qLen}).`
              : 'Goal started.',
          )
        }
        if (action === 'enqueue') {
          rename('')
          const qLen = data.queue?.length ?? 0
          setNotice(
            qLen > 0
              ? `Added to queue (#${qLen}).`
              : 'Queue was empty — started goal immediately.',
          )
        }
        if (action === 'remove_queued') setNotice('Removed goal from queue.')
        if (action === 'clear_queue') setNotice('Queue cleared.')
        if (action === 'publish' && stage) {
          setNotice(
            publishNotices[stage] ?? 'Published to GitHub — view in Delivery.',
          )
          if (stage === 'issue_modify' || stage === 'issue_replace') {
            setIssueReviseOpen(false)
            setIssueFeedback('')
          }
          if (stage === 'redo_spec' || stage === 'redo_implementation') {
            setPrRedoOpen(false)
            setPrRedoFeedback('')
          }
        }
        if (action === 'issue_satisfy') {
          setNotice('Issue marked as satisfied.')
          setIssueReviseOpen(false)
        }
        if (action === 'issue_revise') {
          setNotice('Manager agent is drafting a revised issue.')
          setIssueReviseOpen(false)
        }
      }
    } catch (e) {
      if (action === 'retry' && req === generation.current) setRetryingStep('')
      if (req === generation.current)
        fail(e instanceof Error ? e.message : 'Manager unavailable.')
    } finally {
      if (req === generation.current && !quiet) wait(false)
    }
  }

  useEffect(() => {
    void send('status', true)
    return () => {
      generation.current++
    }
  }, [])

  useEffect(() => {
    if (!view || busy || configOpen || draft) return
    const timer = setInterval(() => void send('status', true), 5000)
    return () => clearInterval(timer)
  }, [view, busy, configOpen, draft])

  const registryRev = view?.registry
  useEffect(() => {
    if (registryRev === undefined) return
    const controller = new AbortController()
    void registryClient(controller.signal)
      .load()
      .then((snap) => {
        if (controller.signal.aborted) return
        const profiles = new Map(snap.profiles.map((pr) => [pr.id, pr.name]))
        const discovered = new Map(
          snap.discoveredAgents.map((a) => [a.damAgentId, a.displayLabel]),
        )
        const names: Record<string, string> = {}
        for (const b of snap.bindings) {
          const name = profiles.get(b.profileId) ?? discovered.get(b.damAgentId)
          if (name) names[b.bindingId] = name
        }
        setAgentNames(names)
        const project = snap.projects.find((pr) => pr.id === home.id)
        if (project) {
          setProjectMeta({
            autonomyLevel: project.autonomyLevel,
            riskTier: project.riskTier,
          })
        }
      })
      .catch(() => {
        // Non-fatal: fall back to home.level and role/binding ID when registry is unavailable.
      })
    return () => controller.abort()
  }, [registryRev, home.id])

  const activeStepKey =
    retryingStep ||
    (view?.goal?.status === 'active'
      ? (view.goal.steps.find((t) => t.run && !t.output)?.id ?? '')
      : '')

  useEffect(() => {
    if (!activeStepKey) {
      stepTimerRef.current = null
      return
    }
    if (stepTimerRef.current?.key !== activeStepKey) {
      stepTimerRef.current = { key: activeStepKey, startedAt: Date.now() }
      setTickNow(Date.now())
    }
    const timer = setInterval(() => setTickNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [activeStepKey])

  if (!view) return error ? <p role="alert">{error}</p> : null

  const g = view.goal
  const p = draft ?? view.policy
  const queue: ManagerQueuedGoal[] = view.queue ?? []
  const recentGoals: ManagerRecentGoal[] = view.recentGoals ?? []
  const active = Boolean(g && !isGoalTerminal(g.status))
  const autonomyLevel = projectMeta.autonomyLevel ?? home.level
  const autoRun = evaluateAutoRunStatus({
    autonomyLevel,
    riskTier: projectMeta.riskTier,
    policy: view.policy,
    frozen: view.frozen,
    githubConfigured: view.githubConfigured,
  })
  const draftAutoRun = evaluateAutoRunStatus({
    autonomyLevel,
    riskTier: projectMeta.riskTier,
    policy: p,
    frozen: view.frozen,
    githubConfigured: view.githubConfigured,
  })

  const formatAgent = (bindingId: string) => {
    const name = agentNames[bindingId]
    const role = view.bindings.find((b) => b.id === bindingId)?.role
    if (name && role) return `${name} (${role})`
    if (name) return name
    if (role) return `${role} · ${bindingId}`
    return bindingId
  }

  const runningStep = g?.steps.find(
    (t) =>
      t.id === retryingStep || (g.status === 'active' && t.run && !t.output),
  )
  const isRetrying = Boolean(retryingStep && g?.status === 'paused')
  const finishedWithoutOutputStep =
    g?.status === 'paused'
      ? g.steps.find(
          (t) =>
            Boolean(t.run) &&
            !t.output &&
            (t.runState === 'failed' ||
              t.runState === 'cancelled' ||
              t.runState === 'completed'),
        )
      : undefined
  const retryableStep =
    finishedWithoutOutputStep &&
    retryingStep !== finishedWithoutOutputStep.id &&
    (finishedWithoutOutputStep.attempt ?? 0) < 2
      ? finishedWithoutOutputStep
      : undefined
  const hasDiagnosticReason =
    /invalid manager plan|publication restricted|error|failed|restricted|stale/i.test(
      g?.reason ?? '',
    )
  const elapsedLabel =
    stepTimerRef.current && (runningStep || isRetrying)
      ? formatElapsed(tickNow - stepTimerRef.current.startedAt)
      : ''
  const statusLabel = view.frozen
    ? 'Frozen'
    : isRetrying
      ? 'Retrying'
      : runningStep
        ? 'Running'
        : g?.pending && g.status === 'active'
          ? 'Needs You'
          : g
            ? recentStatusLabels[g.status]
            : 'Ready'

  const activity = describeGoalActivity({
    goal: g,
    frozen: view.frozen,
    isRetrying,
    retryingStep,
    runningStep,
    queueLength: queue.length,
  })

  const publishDisabledInPreview =
    preview?.effective.find((a) => a.action === 'publish')?.rule === 'disabled'
  const publishDisabledInView =
    view.effective.find((a) => a.action === 'publish')?.rule === 'disabled'
  const githubMissing = view.githubConfigured === false
  const isPublishError = /publication restricted/i.test(error)
  const isPublishReason = /publication restricted/i.test(g?.reason ?? '')
  const issueUrl = safeExternalUrl(g?.links?.issueUrl)
  const specPrUrl = safeExternalUrl(g?.links?.specPrUrl)
  const implPrUrl = safeExternalUrl(g?.links?.implPrUrl)
  const hasLinks = Boolean(issueUrl || specPrUrl || implPrUrl)
  const isIssuePublished = Boolean(issueUrl || g?.links?.issueNumber)
  const isSpecPrOpen = Boolean(specPrUrl || g?.links?.specPrNumber)
  const isImplPrOpen = Boolean(implPrUrl || g?.links?.implPrNumber)
  const hasSpecOutput = Boolean(
    g?.steps.find((t) => t.action === 'spec')?.output,
  )
  const implSteps = g?.steps.filter((t) => t.action === 'implement') ?? []
  const hasImplOutput =
    implSteps.length > 0 && implSteps.every((t) => Boolean(t.output))

  const getPublishButtonState = (
    stage: string,
  ): { label: string; disabled: boolean; done?: boolean; reason?: string } => {
    if (stage === 'issue' && isIssuePublished) {
      return {
        label: g?.links?.issueNumber
          ? `Issue #${g.links.issueNumber} ✓`
          : 'Issue published ✓',
        disabled: true,
        done: true,
        reason: 'Already created on GitHub',
      }
    }
    if (stage === 'spec') {
      if (isSpecPrOpen) {
        return {
          label: g?.links?.specPrNumber
            ? `Spec PR #${g.links.specPrNumber} ✓`
            : 'Spec PR open ✓',
          disabled: true,
          done: true,
          reason: 'Already created on GitHub',
        }
      }
      if (!isIssuePublished) {
        return {
          label: publishLabels[stage] ?? stage,
          disabled: true,
          reason: 'Publish the parent issue first',
        }
      }
      if (!hasSpecOutput) {
        return {
          label: publishLabels[stage] ?? stage,
          disabled: true,
          reason: 'Waiting for the spec step to finish',
        }
      }
    }
    if (stage === 'implementation') {
      if (isImplPrOpen) {
        return {
          label: g?.links?.implPrNumber
            ? `Impl PR #${g.links.implPrNumber} ✓`
            : 'Impl PR open ✓',
          disabled: true,
          done: true,
          reason: 'Already created on GitHub',
        }
      }
      if (!isSpecPrOpen) {
        return {
          label: publishLabels[stage] ?? stage,
          disabled: true,
          reason: 'Open and merge the Spec PR first',
        }
      }
      if (!hasImplOutput) {
        return {
          label: publishLabels[stage] ?? stage,
          disabled: true,
          reason: 'Waiting for implementation steps to finish',
        }
      }
    }
    if (stage === 'verify' && !isSpecPrOpen && !isImplPrOpen) {
      return {
        label: publishLabels[stage] ?? stage,
        disabled: true,
        reason: 'Open a Spec or Implementation PR first',
      }
    }
    if (stage === 'archive' && !isImplPrOpen) {
      return {
        label: publishLabels[stage] ?? stage,
        disabled: true,
        reason: 'Open and merge the Implementation PR first',
      }
    }
    return {
      label: publishLabels[stage] ?? stage,
      disabled: false,
    }
  }

  const showPublishControls = Boolean(g?.room && active)
  const renderInlineFeedback = (slot: FeedbackSlot) => {
    if (configOpen || feedbackTarget !== slot || (!error && !notice))
      return null
    return (
      <div className="wh-inline-feedback">
        {error && (
          <div
            role="alert"
            className={
              isPublishError
                ? 'notice wh-inline-alert'
                : 'wh-inline-alert is-error'
            }
          >
            <p>{error}</p>
            {isPublishError && <p>{publishGuidance}</p>}
          </div>
        )}
        {notice && (
          <p
            role="status"
            className="notice wh-inline-notice"
            aria-live="polite"
          >
            {notice}
          </p>
        )}
      </div>
    )
  }

  const returnedStepsCount = g ? g.steps.filter((s) => Boolean(s.output)).length : 0
  const totalStepsCount = g?.steps.length ?? 0
  const progressPct =
    totalStepsCount > 0 ? Math.round((returnedStepsCount / totalStepsCount) * 100) : 0
  const historyItems = dedupeConsecutive(view.events)
  const canSubmitGoal = Boolean(title.trim()) && !busy

  function openConfig() {
    if (!view) return
    base.current = view.revision
    setCustomTzMode(false)
    edit({
      ...view.policy,
      autoAdvance: view.policy.autoAdvance ?? autonomyLevel === 4,
    })
    show(undefined)
    fail('')
    setNotice('')
    setConfigOpen(true)
  }

  function change(x: Partial<ManagerPolicy>) {
    if (!draft && view) base.current = view.revision
    edit({ ...p, ...x })
    show(undefined)
  }

  function rule(i: number, x: Partial<Restriction>) {
    change({ rules: p.rules.map((r, j) => (j === i ? { ...r, ...x } : r)) })
  }

  function closeConfig() {
    if (busy) return
    const hadDraft = Boolean(draft)
    setConfigOpen(false)
    edit(undefined)
    show(undefined)
    fail('')
    if (hadDraft) void send('status', true)
  }

  function handleSubmitGoal() {
    const clean = title.trim()
    if (!clean || busy) return
    if (active) {
      void send('enqueue', false, undefined, undefined, {
        title: clean,
        source: 'owner',
      })
    } else {
      void send('start', false, undefined, undefined, { title: clean })
    }
  }

  const requestConfirm = (req: ConfirmRequest) => setPendingConfirm(req)
  const confirmDetails = (
    action: ManagerCommandAction,
    label: string,
  ): ConfirmRequest => {
    if (action === 'apply') {
      return {
        title: 'Apply manager policy',
        message: `Apply these settings to ${home.name}?`,
        details: [
          { label: 'Initiative mode', value: p.mode },
          {
            label: 'End-to-end auto-run',
            value:
              (p.autoAdvance ?? autonomyLevel === 4) ? 'Enabled' : 'Disabled',
          },
          {
            label: 'USD per run',
            value: p.spend > 0 ? formatUsd(p.spend) : '0 (paused)',
          },
          {
            label: 'Tokens per run',
            value:
              p.tokens > 0 ? p.tokens.toLocaleString('en-US') : '0 (paused)',
          },
          { label: 'Restrictions', value: String(p.rules.length) },
        ],
        confirmLabel: 'Apply policy',
        onConfirm: () => void send('apply'),
      }
    }
    if (action === 'clear_queue') {
      return {
        title: 'Clear goal queue',
        message: `Remove all ${queue.length} queued goal${queue.length === 1 ? '' : 's'} for ${home.name}?`,
        confirmLabel: 'Clear queue',
        onConfirm: () => void send('clear_queue'),
      }
    }
    return {
      title: label,
      message: `${label} for ${home.name}?`,
      confirmLabel: label,
      onConfirm: () => void send(action),
    }
  }

  const button = (
    label: string,
    action: ManagerCommandAction,
    confirm = false,
    className?: string,
  ) => (
    <button
      type="button"
      className={className ?? (action === 'apply' ? 'btn primary' : 'btn')}
      disabled={busy}
      onClick={() => {
        if (!confirm) void send(action)
        else requestConfirm(confirmDetails(action, label))
      }}
    >
      {busy && (action === 'preview' || action === 'apply')
        ? action === 'preview'
          ? 'Previewing…'
          : 'Applying…'
        : label}
    </button>
  )

  const githubLinkSummaryParts: string[] = []
  if (g?.links?.issueNumber) githubLinkSummaryParts.push(`Issue #${g.links.issueNumber}`)
  if (g?.links?.specPrNumber) githubLinkSummaryParts.push(`Spec PR #${g.links.specPrNumber}`)
  if (g?.links?.implPrNumber) githubLinkSummaryParts.push(`Impl PR #${g.links.implPrNumber}`)

  return (
    <div className="wh-manager-shell">
      <section
        className="goal-manager wh-control-center"
        aria-label="Manager controls"
      >
        {/* 1. Compact Header Bar */}
        <div className="wh-control-head">
          <div className="wh-control-pills">
            <span className="intake-kicker wh-manager-title">
              {(runningStep || isRetrying) && <InlineSpinner />}
              Manager · {statusLabel}
              {elapsedLabel && ` · ${elapsedLabel}`}
            </span>
            <span className="wh-status-chip">
              {view.provider === 'bob' ? 'Bob Shell' : 'Remote DAM'}
            </span>
            <span className="wh-status-chip">{view.policy.mode}</span>
            <span className="wh-status-chip is-muted">
              {formatUsd(view.spend)} ·{' '}
              {view.spend > 0 && view.tokens === 0
                ? 'Tokens n/a'
                : `${view.tokens.toLocaleString('en-US')} tok`}
            </span>
          </div>
          <div className="wh-control-head-actions">
            {g?.pending && g.status === 'active' && inbox && (
              <button type="button" className="btn primary" onClick={inbox}>
                Open Needs You
              </button>
            )}
            {g?.room && (
              <button
                type="button"
                className="btn"
                onClick={() => room(g.room!)}
              >
                Planning room
              </button>
            )}
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={openConfig}
            >
              <SlidersHorizontal size={14} aria-hidden="true" /> Configure
            </button>
          </div>
        </div>

        {/* 2. Autonomy & End-to-End Auto-Run Status Banner */}
        <div
          className={`wh-autorun-banner is-${autoRun.tone}`}
          role="status"
          aria-live="polite"
        >
          <div className="wh-autorun-main">
            <span className={`wh-autorun-pill is-${autoRun.tone}`}>
              {autoRun.tone === 'active' ? (
                <Sparkles size={13} aria-hidden="true" />
              ) : autoRun.tone === 'blocked' ? (
                <AlertTriangle size={13} aria-hidden="true" />
              ) : (
                <PauseCircle size={13} aria-hidden="true" />
              )}
              {autoRun.pill}
            </span>
            <div className="wh-autorun-copy">
              <strong>{autoRun.headline}</strong>
              <span>{autoRun.detail}</span>
            </div>
          </div>
          {(autoRun.blocker === 'mode' ||
            autoRun.blocker === 'autoAdvance' ||
            autoRun.blocker === 'budget') && (
            <button
              type="button"
              className="btn wh-autorun-cta"
              disabled={busy}
              onClick={openConfig}
            >
              Change setting
            </button>
          )}
          {autoRun.blocker === 'frozen' &&
            button('Unfreeze', 'unfreeze', true, 'btn wh-autorun-cta')}
        </div>

        <fieldset disabled={busy} className="wh-control-fieldset">
          {/* 3. Always-visible Goal Composer */}
          <form
            className="wh-goal-composer"
            onSubmit={(e) => {
              e.preventDefault()
              handleSubmitGoal()
            }}
          >
            <div className="wh-composer-head">
              <label htmlFor={`wh-goal-input-${home.id}`} className="wh-section-label">
                {active ? 'Add another goal to queue' : 'Start a goal'}
              </label>
              <span className="wh-composer-hint">
                {active
                  ? `Goal running — submits to queue position #${queue.length + 1}`
                  : view.policy.mode === 'Continuous'
                    ? 'Starts immediately even in Continuous mode'
                    : view.policy.mode === 'Manual'
                      ? 'Starts in Manual mode (checkpoints enabled)'
                      : 'Starts immediately'}
              </span>
            </div>
            <div className="wh-composer-row">
              <textarea
                id={`wh-goal-input-${home.id}`}
                maxLength={500}
                rows={2}
                value={title}
                placeholder={
                  active
                    ? 'Describe the next goal to queue up (e.g. Add CSV export for monthly reports)…'
                    : 'Describe what Manager should deliver (e.g. Build user settings page with dark mode)…'
                }
                onChange={(e) => rename(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    handleSubmitGoal()
                  }
                }}
              />
              <div className="wh-composer-actions">
                <button
                  type="submit"
                  className="btn primary wh-composer-submit"
                  disabled={!canSubmitGoal}
                >
                  {active ? (
                    <>
                      <Plus size={15} aria-hidden="true" />
                      Add to queue
                    </>
                  ) : (
                    <>
                      <Play size={14} aria-hidden="true" />
                      Start goal
                    </>
                  )}
                </button>
              </div>
            </div>
            {renderInlineFeedback('composer')}
          </form>

          {/* Runtime mismatch warnings (shown only when relevant) */}
          {active && g && g.provider !== view.provider && (
            <p role="status" className="notice">
              Switch back to {g.provider === 'bob' ? 'Bob Shell' : 'DAM'} to
              continue this goal.
            </p>
          )}
          {!active &&
            view.scheduleProvider &&
            view.scheduleProvider !== view.provider && (
              <p role="status" className="notice">
                Schedule on hold. Switch back to{' '}
                {view.scheduleProvider === 'bob' ? 'Bob Shell' : 'DAM'} or
                reapply the policy for this runtime.
              </p>
            )}

          {/* 4. Active Goal View ("What's happening now") */}
          <div className={`wh-active-card is-${activity.tone}`}>
            <div className="wh-active-top">
              <div className="wh-active-now">
                <span className="wh-section-label">What&apos;s happening now</span>
                <div className="wh-active-headline">
                  {activity.tone === 'active' && <InlineSpinner />}
                  {activity.tone === 'done' && (
                    <CheckCircle2
                      size={16}
                      aria-hidden="true"
                      className="wh-icon-ok"
                    />
                  )}
                  <strong>{activity.title}</strong>
                  {elapsedLabel && (
                    <span className="wh-status-chip is-muted">
                      {elapsedLabel}
                    </span>
                  )}
                </div>
                <p className="wh-active-detail">{activity.detail}</p>
              </div>
              {hasLinks && (
                <div className="wh-goal-links" aria-label="GitHub links">
                  {issueUrl && (
                    <a
                      className="btn"
                      href={issueUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Issue{g?.links?.issueNumber ? ` #${g.links.issueNumber}` : ''}
                      <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  )}
                  {specPrUrl && (
                    <a
                      className="btn"
                      href={specPrUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Spec PR
                      {g?.links?.specPrNumber ? ` #${g.links.specPrNumber}` : ''}
                      <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  )}
                  {implPrUrl && (
                    <a
                      className="btn"
                      href={implPrUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Impl PR
                      {g?.links?.implPrNumber ? ` #${g.links.implPrNumber}` : ''}
                      <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  )}
                </div>
              )}
            </div>

            {g && (
              <div className="wh-goal-meta-row">
                <span className="wh-goal-subject">{g.title}</span>
                <span className="muted wh-goal-ref">goal-{g.id}</span>
              </div>
            )}

            {g?.reason && hasDiagnosticReason && (
              <div role="alert" className="notice wh-compact-alert">
                <p>{g.reason}</p>
                {isPublishReason && <p>{publishGuidance}</p>}
              </div>
            )}

            {g?.amendment && (
              <p className="wh-meta-note">
                Spec revision {g.amendment.revision} ·{' '}
                {g.amendment.feedback.join(' · ')}
              </p>
            )}

            {/* Primary contextual actions only */}
            <div className="wh-action-row wh-lifecycle-row">
              {active && g && g.status !== 'cancelling' && (
                <>
                  {g.status === 'paused' ? (
                    retryableStep ? (
                      <>
                        <button
                          type="button"
                          className="btn primary"
                          onClick={() =>
                            requestConfirm({
                              title: `Retry ${retryableStep.id}`,
                              message:
                                'Retry this finished run with a new reservation?',
                              details: [
                                { label: 'Step', value: retryableStep.id },
                                {
                                  label: 'Agent',
                                  value: formatAgent(retryableStep.binding),
                                },
                              ],
                              confirmLabel: `Retry ${retryableStep.id}`,
                              onConfirm: () =>
                                void send(
                                  'retry',
                                  false,
                                  undefined,
                                  retryableStep.id,
                                ),
                            })
                          }
                        >
                          Retry {retryableStep.id}
                        </button>
                        {button('Resume', 'resume', false, 'btn')}
                      </>
                    ) : finishedWithoutOutputStep ? (
                      <span className="wh-pending-note">
                        Max retries reached for {finishedWithoutOutputStep.id} —
                        cancel to move on.
                      </span>
                    ) : (
                      button('Resume', 'resume', false, 'btn primary')
                    )
                  ) : (
                    button('Pause', 'pause')
                  )}
                  {view.amendmentRequested &&
                    g.steps.some((t) => t.action === 'spec' && t.output) &&
                    button('Amend spec after demo', 'amend', true)}
                  {button('Cancel goal', 'cancel', true, 'btn wh-btn-subtle')}
                </>
              )}
              <span className="wh-spacer" />
              {view.frozen
                ? button('Unfreeze project', 'unfreeze', true, 'btn')
                : button(
                    'Freeze project',
                    'freeze',
                    true,
                    'btn wh-btn-subtle',
                  )}
            </div>
            {renderInlineFeedback('lifecycle')}

            {/* Clean Step Progress View */}
            {g && g.steps.length > 0 && (
              <div className="wh-steps-panel">
                <div className="wh-steps-head">
                  <span className="wh-section-label">
                    Step progress · {returnedStepsCount} / {totalStepsCount} done
                  </span>
                  <span className="wh-progress-pct">{progressPct}%</span>
                </div>
                <div
                  className="wh-progress-track"
                  role="progressbar"
                  aria-valuenow={progressPct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Goal step progress"
                >
                  <div
                    className="wh-progress-fill"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <div className="wh-steps-list">
                  {g.steps.map((t) => {
                    const isStepActive =
                      t.id === retryingStep ||
                      (g.status === 'active' && Boolean(t.run) && !t.output)
                    const stepStatus = t.output
                      ? 'Done'
                      : t.id === retryingStep
                        ? 'Retrying'
                        : t.runState === 'failed'
                          ? 'Failed'
                          : t.runState === 'cancelled'
                            ? 'Cancelled'
                            : t.runState === 'blocked'
                              ? 'Blocked'
                              : t.run
                                ? g.status === 'active'
                                  ? 'Running'
                                  : 'Submitted'
                                : 'Waiting'
                    const prettyJson = t.output ? tryFormatJson(t.output) : null
                    return (
                      <details
                        key={t.id}
                        className={isStepActive ? 'is-active' : undefined}
                      >
                        <summary className="wh-step-summary">
                          <span className="wh-step-title">
                            {isStepActive && <InlineSpinner />}
                            <strong>{formatActionName(t.action)}</strong>
                            <span className="muted">
                              {t.id} · {formatAgent(t.binding)}
                            </span>
                          </span>
                          <span
                            className={`wh-step-badge is-${stepStatus.toLowerCase()}`}
                          >
                            {stepStatus}
                            {isStepActive && elapsedLabel
                              ? ` · ${elapsedLabel}`
                              : ''}
                          </span>
                        </summary>
                        <p>{t.instruction}</p>
                        <p className="muted">Check · {t.check}</p>
                        {t.run && <p className="muted">Run · {t.run}</p>}
                        {t.error && (
                          <p role="alert" className="notice">
                            {t.error}
                          </p>
                        )}
                        {t.run &&
                          !t.output &&
                          g.status === 'paused' &&
                          retryingStep !== t.id &&
                          (t.attempt ?? 0) < 2 && (
                            <button
                              type="button"
                              className="btn"
                              onClick={() =>
                                requestConfirm({
                                  title: 'Retry step',
                                  message:
                                    'Retry this finished run with a new reservation?',
                                  details: [
                                    { label: 'Step', value: t.id },
                                    {
                                      label: 'Agent',
                                      value: formatAgent(t.binding),
                                    },
                                  ],
                                  confirmLabel: 'Retry step',
                                  onConfirm: () =>
                                    void send('retry', false, undefined, t.id),
                                })
                              }
                            >
                              Retry step
                            </button>
                          )}
                        {t.output &&
                          (prettyJson !== null ? (
                            <TechDetails label="Raw output (JSON)">
                              <pre>{prettyJson}</pre>
                            </TechDetails>
                          ) : t.action === 'research' || t.action === 'spec' ? (
                            <MarkdownBlock content={t.output} />
                          ) : (
                            <pre>{t.output}</pre>
                          ))}
                      </details>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 5. Multi-Goal Queue Card */}
          <section className="wh-queue-card" aria-label="Goal queue">
            <div className="wh-queue-head">
              <div className="wh-queue-title">
                <ListOrdered size={15} aria-hidden="true" />
                <span className="wh-section-label">Goal queue</span>
                <span className="wh-queue-count" aria-label={`${queue.length} queued`}>
                  {queue.length}
                </span>
              </div>
              {queue.length > 0 &&
                button(
                  'Clear queue',
                  'clear_queue',
                  true,
                  'btn wh-btn-subtle wh-btn-sm',
                )}
            </div>
            {renderInlineFeedback('queue')}
            {queue.length === 0 ? (
              <p className="wh-queue-empty">
                No queued goals. Submit another goal above while one is running
                to line it up automatically.
              </p>
            ) : (
              <ol className="wh-queue-list">
                {queue.map((item, idx) => (
                  <li key={item.id} className="wh-queue-row">
                    <span className="wh-queue-rank">#{idx + 1}</span>
                    <div className="wh-queue-meta">
                      <span className="wh-queue-item-title">{item.title}</span>
                      <span className="wh-queue-item-sub">
                        <span className="wh-status-chip is-muted">
                          {sourceLabels[item.source] ?? item.source}
                        </span>
                        <Timestamp value={item.created} timeZone="local" />
                      </span>
                    </div>
                    <div className="wh-queue-controls">
                      <button
                        type="button"
                        className="btn wh-icon-btn"
                        aria-label={`Move "${item.title}" up`}
                        title="Move up"
                        disabled={busy || idx === 0}
                        onClick={() =>
                          void send('reorder_queue', false, undefined, undefined, {
                            goalId: item.id,
                            direction: 'up',
                          })
                        }
                      >
                        <ArrowUp size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="btn wh-icon-btn"
                        aria-label={`Move "${item.title}" down`}
                        title="Move down"
                        disabled={busy || idx === queue.length - 1}
                        onClick={() =>
                          void send('reorder_queue', false, undefined, undefined, {
                            goalId: item.id,
                            direction: 'down',
                          })
                        }
                      >
                        <ArrowDown size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="btn wh-icon-btn is-danger"
                        aria-label={`Remove "${item.title}" from queue`}
                        title="Remove"
                        disabled={busy}
                        onClick={() =>
                          void send('remove_queued', false, undefined, undefined, {
                            goalId: item.id,
                          })
                        }
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {/* 6. Collapsible Diagnostics & Secondary Controls */}
          <div className="wh-collapse-group">
            {showPublishControls && g && (
              <details className="wh-collapse-card">
                <summary className="wh-collapse-summary">
                  <span>GitHub publishing &amp; manual controls</span>
                  <span className="wh-status-chip is-muted">
                    {githubMissing
                      ? 'Token not set'
                      : githubLinkSummaryParts.length > 0
                        ? githubLinkSummaryParts.join(' · ')
                        : 'No links yet'}
                  </span>
                </summary>
                <div className="wh-collapse-body">
                  {githubMissing && (
                    <p role="status" className="notice">
                      GitHub publishing is disabled because{' '}
                      <code>WATCHHOUSE_MANAGER_GITHUB_TOKEN</code> is not set.
                      Add a scoped write token to <code>.env</code> and restart
                      Watchhouse to publish issues, PRs, and archive transitions.
                    </p>
                  )}
                  {publishDisabledInView && (
                    <p className="notice">{publishGuidance}</p>
                  )}
                  <div className="wh-publish-head">
                    <span className="wh-section-label">
                      Publish &amp; verify stages
                    </span>
                    <HelpTip
                      label="Publish and verify actions help"
                      content="Publish actions open draft GitHub issues or PRs (requires the publish grant). Verify actions confirm human merges or archive closure on GitHub."
                    />
                  </div>
                  <div className="wh-publish-row">
                    {[
                      'issue',
                      'spec',
                      'implementation',
                      'verify',
                      'archive',
                    ].map((stage) => {
                      const publishState = getPublishButtonState(stage)
                      const targetRepo =
                        home.review?.report.repository.name ??
                        'No repository connected'
                      const titlePreview = truncatePreview(g.title)
                      return (
                        <button
                          type="button"
                          className={
                            publishState.done ? 'btn wh-publish-done' : 'btn'
                          }
                          key={stage}
                          disabled={
                            busy || publishState.disabled || githubMissing
                          }
                          title={
                            publishState.reason ??
                            (githubMissing
                              ? 'Set WATCHHOUSE_MANAGER_GITHUB_TOKEN in .env and restart Watchhouse'
                              : undefined)
                          }
                          onClick={() =>
                            requestConfirm({
                              title: publishState.label,
                              message: 'Proceed with this GitHub action?',
                              details: [
                                { label: 'Repository', value: targetRepo },
                                { label: 'Stage', value: stage },
                                { label: 'Title', value: titlePreview },
                              ],
                              confirmLabel: publishState.label,
                              onConfirm: () =>
                                void send('publish', false, stage),
                            })
                          }
                        >
                          {publishState.label}
                        </button>
                      )
                    })}
                  </div>
                  {renderInlineFeedback('publish')}

                  {isIssuePublished && g.links?.issueNumber && (
                    <div className="wh-issue-review">
                      <div className="wh-issue-review-head">
                        <span className="wh-section-label">
                          {g.issueReview?.status === 'satisfied' &&
                          g.issueReview.issueNumber === g.links.issueNumber
                            ? `Issue #${g.links.issueNumber} · Satisfied ✓`
                            : g.issueReview?.status === 'revised' &&
                                g.issueReview.issueNumber ===
                                  g.links.issueNumber
                              ? `Issue #${g.links.issueNumber} · Revised`
                              : g.issueReview?.status === 'replaced' &&
                                  g.issueReview.issueNumber ===
                                    g.links.issueNumber
                                ? `Issue #${g.links.issueNumber}${g.issueReview.previousIssueNumber ? ` (replaced #${g.issueReview.previousIssueNumber})` : ''}`
                                : `Review Issue #${g.links.issueNumber}`}
                        </span>
                        <div className="wh-issue-review-actions">
                          {!(
                            g.issueReview?.status === 'satisfied' &&
                            g.issueReview.issueNumber === g.links.issueNumber
                          ) && (
                            <button
                              type="button"
                              className="btn"
                              disabled={busy}
                              onClick={() => void send('issue_satisfy')}
                            >
                              Satisfied
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn"
                            disabled={
                              busy || g.issueRevision?.status === 'drafting'
                            }
                            onClick={() => setIssueReviseOpen((prev) => !prev)}
                          >
                            {issueReviseOpen
                              ? 'Cancel'
                              : 'Dissatisfied / Revise'}
                          </button>
                        </div>
                      </div>
                      {g.issueRevision?.status === 'drafting' && (
                        <p aria-live="polite" className="wh-running-banner">
                          <InlineSpinner /> Manager agent is drafting a revised
                          issue…
                        </p>
                      )}
                      {g.issueRevision?.status === 'failed' &&
                        g.issueRevision.error && (
                          <p role="alert" className="notice">
                            {g.issueRevision.error}
                          </p>
                        )}
                      {g.issueRevision?.status === 'ready' &&
                        g.issueRevision.draft && (
                          <div className="wh-issue-draft">
                            <strong>Drafted issue revision</strong>
                            <p>
                              <span className="muted">Title:</span>{' '}
                              {g.issueRevision.draft.title}
                            </p>
                            <p>
                              <span className="muted">Summary:</span>{' '}
                              {g.issueRevision.draft.summary}
                            </p>
                            {g.issueRevision.draft.details && (
                              <pre className="wh-issue-draft-details">
                                {g.issueRevision.draft.details}
                              </pre>
                            )}
                            <div className="wh-action-row">
                              <button
                                type="button"
                                className="btn primary"
                                disabled={busy || githubMissing}
                                onClick={() => {
                                  const stage =
                                    g.issueRevision?.mode === 'replace'
                                      ? 'issue_replace'
                                      : 'issue_modify'
                                  const label =
                                    stage === 'issue_replace'
                                      ? `Close #${g.links?.issueNumber} & open new issue`
                                      : `Modify Issue #${g.links?.issueNumber}`
                                  requestConfirm({
                                    title: label,
                                    message:
                                      stage === 'issue_replace'
                                        ? 'Create a new issue with the revised draft, comment on the old issue, and close it?'
                                        : 'Update the existing GitHub issue with this revised draft?',
                                    details: [
                                      {
                                        label: 'Title',
                                        value: g.issueRevision!.draft!.title,
                                      },
                                    ],
                                    confirmLabel: label,
                                    onConfirm: () =>
                                      void send(
                                        'publish',
                                        false,
                                        stage,
                                        undefined,
                                        { useDraft: true },
                                      ),
                                  })
                                }}
                              >
                                {g.issueRevision.mode === 'replace'
                                  ? `Close #${g.links.issueNumber} & open new issue`
                                  : `Modify Issue #${g.links.issueNumber}`}
                              </button>
                              <button
                                type="button"
                                className="btn"
                                disabled={busy || githubMissing}
                                onClick={() => {
                                  const altStage =
                                    g.issueRevision?.mode === 'replace'
                                      ? 'issue_modify'
                                      : 'issue_replace'
                                  const label =
                                    altStage === 'issue_replace'
                                      ? `Close #${g.links?.issueNumber} & open new issue`
                                      : `Modify Issue #${g.links?.issueNumber}`
                                  requestConfirm({
                                    title: label,
                                    message:
                                      altStage === 'issue_replace'
                                        ? 'Create a new issue with the revised draft, comment on the old issue, and close it?'
                                        : 'Update the existing GitHub issue with this revised draft?',
                                    details: [
                                      {
                                        label: 'Title',
                                        value: g.issueRevision!.draft!.title,
                                      },
                                    ],
                                    confirmLabel: label,
                                    onConfirm: () =>
                                      void send(
                                        'publish',
                                        false,
                                        altStage,
                                        undefined,
                                        { useDraft: true },
                                      ),
                                  })
                                }}
                              >
                                {g.issueRevision.mode === 'replace'
                                  ? `Modify Issue #${g.links.issueNumber}`
                                  : `Close #${g.links.issueNumber} & open new issue`}
                              </button>
                            </div>
                          </div>
                        )}
                      {issueReviseOpen && (
                        <div className="wh-issue-draft">
                          <label>
                            What should change in Issue #{g.links.issueNumber}?
                            <textarea
                              maxLength={1000}
                              rows={3}
                              value={issueFeedback}
                              onChange={(e) => setIssueFeedback(e.target.value)}
                              placeholder="Describe missing details, wrong scope, or what the replacement issue should cover…"
                            />
                          </label>
                          <div className="wh-issue-mode-row">
                            <label>
                              <input
                                type="radio"
                                name={`issue-mode-${g.id}`}
                                checked={issueMode === 'modify'}
                                onChange={() => setIssueMode('modify')}
                              />{' '}
                              Modify existing issue (#{g.links.issueNumber})
                            </label>
                            <label>
                              <input
                                type="radio"
                                name={`issue-mode-${g.id}`}
                                checked={issueMode === 'replace'}
                                onChange={() => setIssueMode('replace')}
                              />{' '}
                              Close #{g.links.issueNumber} and open a new issue
                            </label>
                          </div>
                          <div className="wh-action-row">
                            <button
                              type="button"
                              className="btn primary"
                              disabled={busy || !issueFeedback.trim()}
                              onClick={() =>
                                void send(
                                  'issue_revise',
                                  false,
                                  undefined,
                                  undefined,
                                  {
                                    mode: issueMode,
                                    feedback: issueFeedback.trim(),
                                  },
                                )
                              }
                            >
                              Have agent revise
                            </button>
                            <button
                              type="button"
                              className="btn"
                              disabled={busy || githubMissing}
                              onClick={() => {
                                const stage =
                                  issueMode === 'replace'
                                    ? 'issue_replace'
                                    : 'issue_modify'
                                const label =
                                  stage === 'issue_replace'
                                    ? `Close #${g.links?.issueNumber} & open new issue`
                                    : `Modify Issue #${g.links?.issueNumber}`
                                requestConfirm({
                                  title: label,
                                  message:
                                    stage === 'issue_replace'
                                      ? 'Close the current issue and open a new one directly from current research & room findings?'
                                      : 'Update the existing issue directly with current research & room findings?',
                                  details: issueFeedback.trim()
                                    ? [
                                        {
                                          label: 'Feedback',
                                          value: truncatePreview(issueFeedback),
                                        },
                                      ]
                                    : [],
                                  confirmLabel: label,
                                  onConfirm: () =>
                                    void send(
                                      'publish',
                                      false,
                                      stage,
                                      undefined,
                                      {
                                        useDraft: false,
                                        feedback: issueFeedback.trim(),
                                      },
                                    ),
                                })
                              }}
                            >
                              Apply directly to GitHub
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {(isSpecPrOpen || isImplPrOpen) && (
                    <div className="wh-issue-review">
                      <div className="wh-issue-review-head">
                        <span className="wh-section-label">Redo PR</span>
                        <div className="wh-issue-review-actions">
                          <button
                            type="button"
                            className="btn"
                            disabled={busy}
                            onClick={() => {
                              setPrRedoOpen((prev) => {
                                const next = !prev
                                if (next) {
                                  setPrRedoStage(
                                    isImplPrOpen ? 'implementation' : 'spec',
                                  )
                                }
                                return next
                              })
                            }}
                          >
                            {prRedoOpen ? 'Cancel' : 'Redo PR'}
                          </button>
                        </div>
                      </div>
                      {prRedoOpen && (
                        <div className="wh-issue-draft">
                          <div className="wh-issue-mode-row">
                            {isSpecPrOpen && (
                              <label>
                                <input
                                  type="radio"
                                  name={`pr-redo-${g.id}`}
                                  checked={prRedoStage === 'spec'}
                                  onChange={() => setPrRedoStage('spec')}
                                />{' '}
                                Redo Spec PR
                                {g.links?.specPrNumber
                                  ? ` (#${g.links.specPrNumber})`
                                  : ''}
                              </label>
                            )}
                            {isImplPrOpen && (
                              <label>
                                <input
                                  type="radio"
                                  name={`pr-redo-${g.id}`}
                                  checked={prRedoStage === 'implementation'}
                                  onChange={() =>
                                    setPrRedoStage('implementation')
                                  }
                                />{' '}
                                Redo Implementation PR
                                {g.links?.implPrNumber
                                  ? ` (#${g.links.implPrNumber})`
                                  : ''}
                              </label>
                            )}
                          </div>
                          <label>
                            What went wrong or should change in the new PR?
                            (optional)
                            <textarea
                              maxLength={1000}
                              rows={3}
                              value={prRedoFeedback}
                              onChange={(e) =>
                                setPrRedoFeedback(e.target.value)
                              }
                              placeholder="Describe what to fix or improve in the replacement PR…"
                            />
                          </label>
                          <div className="wh-action-row">
                            <button
                              type="button"
                              className="btn primary"
                              disabled={busy || githubMissing}
                              onClick={() => {
                                const effectiveStage =
                                  prRedoStage === 'implementation' &&
                                  isImplPrOpen
                                    ? 'redo_implementation'
                                    : 'redo_spec'
                                const isSpec = effectiveStage === 'redo_spec'
                                requestConfirm({
                                  title: isSpec
                                    ? 'Close & redo Spec PR'
                                    : 'Close & redo Implementation PR',
                                  message: isSpec
                                    ? 'Close the current Spec PR (and any open Implementation PR), reset the spec step with your feedback, and draft a fresh OpenSpec PR?'
                                    : 'Close the current Implementation PR, keep the merged spec intact, and re-run implementation with your feedback?',
                                  details: prRedoFeedback.trim()
                                    ? [
                                        {
                                          label: 'Feedback',
                                          value:
                                            truncatePreview(prRedoFeedback),
                                        },
                                      ]
                                    : [],
                                  confirmLabel: 'Close & redo PR',
                                  onConfirm: () =>
                                    void send(
                                      'publish',
                                      false,
                                      effectiveStage,
                                      undefined,
                                      { feedback: prRedoFeedback.trim() },
                                    ),
                                })
                              }}
                            >
                              Close &amp; redo PR
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </details>
            )}

            <details className="wh-collapse-card">
              <summary className="wh-collapse-summary">
                <span>Recent goals</span>
                <span className="wh-status-chip is-muted">
                  {recentGoals.length}
                </span>
              </summary>
              <div className="wh-collapse-body">
                {recentGoals.length === 0 ? (
                  <p className="muted">
                    Completed, failed, and cancelled goals will appear here.
                  </p>
                ) : (
                  <ul className="wh-recent-list">
                    {recentGoals.map((item) => (
                      <li key={item.id} className="wh-recent-row">
                        <div className="wh-recent-top">
                          <span className="wh-recent-title">{item.title}</span>
                          <span
                            className={`wh-recent-badge is-${item.status}`}
                          >
                            {recentStatusLabels[item.status] ?? item.status}
                          </span>
                        </div>
                        {item.reason && (
                          <p className="wh-recent-reason">{item.reason}</p>
                        )}
                        <span className="wh-recent-time">
                          Finished{' '}
                          <Timestamp value={item.finished} timeZone="local" />
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>

            <details className="wh-collapse-card">
              <summary className="wh-collapse-summary">
                <span>Task &amp; PR pipeline flowchart</span>
                <span className="wh-status-chip is-muted">Visual guide</span>
              </summary>
              <div className="wh-collapse-body">
                <PipelineFlowchart
                  home={home}
                  view={view}
                  agentNames={agentNames}
                  room={room}
                  inbox={inbox}
                />
              </div>
            </details>

            <details className="wh-collapse-card">
              <summary className="wh-collapse-summary">
                <span>Effective policy</span>
                <span className="wh-status-chip is-muted">
                  {view.effective.length} actions
                </span>
              </summary>
              <div className="wh-collapse-body">
                <div className="wh-policy-table-wrap">
                  <table className="wh-policy-table">
                    <thead>
                      <tr>
                        <th>Action</th>
                        <th>Rule</th>
                        <th>Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.effective.map((a) => (
                        <tr key={a.action}>
                          <td>{formatActionName(a.action)}</td>
                          <td>
                            <span
                              className={`wh-step-badge is-${a.rule === 'automatic' ? 'done' : a.rule === 'approval' ? 'waiting' : 'cancelled'}`}
                            >
                              {ruleLabels[a.rule] ?? a.rule}
                            </span>
                          </td>
                          <td className="muted">{a.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </details>

            <details className="wh-collapse-card">
              <summary className="wh-collapse-summary">
                <span>Activity log</span>
                <span className="wh-status-chip is-muted">
                  {historyItems.length}
                </span>
              </summary>
              <div className="wh-collapse-body wh-history-list">
                {historyItems.length === 0 ? (
                  <p className="muted">No activity recorded yet.</p>
                ) : (
                  historyItems.map((item, i) => (
                    <p key={i}>
                      {item.timestamp && (
                        <>
                          <Timestamp value={item.timestamp} timeZone="local" />
                          {' · '}
                        </>
                      )}
                      {item.text}
                      {item.count > 1 && (
                        <span className="muted"> (×{item.count})</span>
                      )}
                    </p>
                  ))
                )}
              </div>
            </details>
          </div>
        </fieldset>
      </section>

      {/* Configure Manager Modal */}
      {configOpen && (
        <Dialog title="Configure manager" close={closeConfig}>
          <div className="intake">
            <fieldset disabled={busy}>
              <label className="wh-toggle-card">
                <input
                  type="checkbox"
                  checked={p.autoAdvance ?? autonomyLevel === 4}
                  onChange={(e) => change({ autoAdvance: e.target.checked })}
                />
                <span className="wh-toggle-copy">
                  <span className="wh-toggle-title">
                    <ShieldCheck size={15} aria-hidden="true" />
                    End-to-end auto-run (L4)
                  </span>
                  <span className="field-hint">
                    Automatically advance through planning meetings, room
                    decisions, spec, implementation, and review without routine
                    owner pauses. Works in Goal-driven and Continuous modes when
                    project autonomy is L4 and risk tier is not high. Explicit
                    restrictions below still apply.
                  </span>
                </span>
              </label>

              <div className={`wh-autorun-banner is-${draftAutoRun.tone} is-compact`}>
                <div className="wh-autorun-main">
                  <span className={`wh-autorun-pill is-${draftAutoRun.tone}`}>
                    {draftAutoRun.pill}
                  </span>
                  <span className="wh-autorun-inline-note">
                    {draftAutoRun.detail}
                  </span>
                </div>
              </div>

              <label>
                <span>
                  Initiative mode{' '}
                  <HelpTip
                    label="Initiative modes"
                    content="Manual: you start goals and approve actions. Goal-driven: manager advances an active goal within grants. Scheduled: starts cycles at the configured daily time. Continuous: starts a new cycle after cooldown up to the cycle limit."
                  />
                </span>
                <select
                  value={p.mode}
                  onChange={(e) =>
                    change({ mode: e.target.value as ManagerPolicy['mode'] })
                  }
                >
                  {modes.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <small className="field-hint">{modeHints[p.mode]}</small>
              </label>

              <div className="goal-grid">
                {(['spend', 'tokens', 'maxCycles', 'cooldownMinutes'] as const).map(
                  (k, i) => (
                    <label key={k}>
                      <span>
                        {
                          [
                            'USD per run',
                            'Tokens per run',
                            'Cycle limit (max cycles)',
                            'Cooldown (minutes)',
                          ][i]
                        }{' '}
                        <HelpTip
                          label={
                            [
                              'USD per run',
                              'Tokens per run',
                              'Cycle limit',
                              'Cooldown',
                            ][i]
                          }
                          content={fieldTips[k]}
                        />
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={p[k]}
                        onChange={(e) => change({ [k]: Number(e.target.value) })}
                      />
                      <small className="field-hint">{fieldTips[k]}</small>
                    </label>
                  ),
                )}
              </div>

              {p.mode === 'Scheduled' &&
                (() => {
                  const isPresetTz = (
                    COMMON_TIMEZONES as readonly string[]
                  ).includes(p.timezone)
                  const showCustomTz =
                    customTzMode || (Boolean(p.timezone) && !isPresetTz)
                  return (
                    <div className="goal-grid">
                      <label>
                        Daily time
                        <input
                          type="time"
                          value={p.dailyAt}
                          onChange={(e) => change({ dailyAt: e.target.value })}
                        />
                        <small className="field-hint">
                          24-hour clock time when scheduled cycles start.
                        </small>
                      </label>
                      <label>
                        Timezone
                        <select
                          value={
                            showCustomTz ? CUSTOM_TIMEZONE_OPTION : p.timezone
                          }
                          onChange={(e) => {
                            if (e.target.value === CUSTOM_TIMEZONE_OPTION) {
                              setCustomTzMode(true)
                            } else {
                              setCustomTzMode(false)
                              change({ timezone: e.target.value })
                            }
                          }}
                        >
                          {COMMON_TIMEZONES.map((tz) => (
                            <option key={tz} value={tz}>
                              {tz}
                            </option>
                          ))}
                          <option value={CUSTOM_TIMEZONE_OPTION}>
                            Other IANA timezone…
                          </option>
                        </select>
                        {showCustomTz && (
                          <input
                            value={p.timezone}
                            placeholder="e.g. Europe/Dublin"
                            onChange={(e) =>
                              change({ timezone: e.target.value })
                            }
                          />
                        )}
                        <small className="field-hint">
                          IANA timezone used to interpret Daily time (e.g. UTC,
                          America/New_York).
                        </small>
                      </label>
                    </div>
                  )
                })()}

              <div className="intake-note">
                Restrictions · Blank agent and task apply project-wide.{' '}
                <HelpTip
                  label="Restrictions vs Grants"
                  content="Grants (set in Registry) define what actions are allowed at all. Restrictions narrow those grants for a project, agent, or task by requiring approval or disabling the action. Restrictions can never widen a grant."
                />
              </div>
              {p.rules.map((r, i) => (
                <div className="goal-grid" key={i}>
                  <label>
                    Action
                    <select
                      value={r.action}
                      onChange={(e) =>
                        rule(i, {
                          action: e.target.value as Restriction['action'],
                        })
                      }
                    >
                      {actions.map((a) => (
                        <option key={a} value={a}>
                          {formatActionName(a)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Rule
                    <select
                      value={r.rule}
                      onChange={(e) =>
                        rule(i, { rule: e.target.value as Restriction['rule'] })
                      }
                    >
                      <option value="automatic">Automatic</option>
                      <option value="approval">Require approval</option>
                      <option value="disabled">Disabled</option>
                    </select>
                  </label>
                  <label>
                    Agent binding
                    <select
                      value={r.binding ?? ''}
                      onChange={(e) =>
                        rule(i, { binding: e.target.value || undefined })
                      }
                    >
                      <option value="">All agents</option>
                      {view.bindings.map((b) => (
                        <option key={b.id} value={b.id}>
                          {formatAgent(b.id)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Task ID
                    <input
                      value={r.task ?? ''}
                      placeholder="Optional exact task ID"
                      onChange={(e) =>
                        rule(i, { task: e.target.value || undefined })
                      }
                    />
                  </label>
                  <label>
                    Until (local)
                    <input
                      type="datetime-local"
                      defaultValue={
                        r.until
                          ? new Date(
                              r.until -
                                new Date(r.until).getTimezoneOffset() * 60000,
                            )
                              .toISOString()
                              .slice(0, 16)
                          : ''
                      }
                      onChange={(e) =>
                        rule(i, {
                          until: e.target.value
                            ? Date.parse(e.target.value)
                            : undefined,
                        })
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      change({ rules: p.rules.filter((_, j) => i !== j) })
                    }
                  >
                    Remove
                  </button>
                </div>
              ))}
              <div>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    change({
                      rules: [
                        ...p.rules,
                        { action: 'manage', rule: 'approval' },
                      ],
                    })
                  }
                >
                  Add restriction
                </button>
              </div>
              <div className="goal-grid">
                <label>
                  Preview agent
                  <select
                    value={scope.binding}
                    onChange={(e) => {
                      choose({ ...scope, binding: e.target.value })
                      show(undefined)
                    }}
                  >
                    <option value="">Project</option>
                    {view.bindings.map((b) => (
                      <option key={b.id} value={b.id}>
                        {formatAgent(b.id)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Preview task
                  <input
                    value={scope.task}
                    placeholder="Optional task ID"
                    onChange={(e) => {
                      choose({ ...scope, task: e.target.value })
                      show(undefined)
                    }}
                  />
                </label>
              </div>
              {preview && (
                <>
                  <p className="muted">
                    Previewing permissions for{' '}
                    {scope.binding ? formatAgent(scope.binding) : 'Project'}.
                  </p>
                  <ul>
                    {preview.effective.map((a) => (
                      <li key={a.action}>
                        {formatActionName(a.action)} ·{' '}
                        {ruleLabels[a.rule] ?? a.rule} · {a.reason}
                      </li>
                    ))}
                  </ul>
                  {publishDisabledInPreview && (
                    <p className="notice">{publishGuidance}</p>
                  )}
                </>
              )}
              {error && (
                <div
                  role="alert"
                  className={isPublishError ? 'notice' : undefined}
                >
                  <p>{error}</p>
                  {isPublishError && <p>{publishGuidance}</p>}
                </div>
              )}
              <div className="intake-actions wh-modal-actions">
                {button('Preview', 'preview')}
                {preview && button('Apply policy', 'apply', true)}
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={closeConfig}
                >
                  Discard
                </button>
              </div>
            </fieldset>
          </div>
        </Dialog>
      )}

      {pendingConfirm && (
        <Dialog
          title={pendingConfirm.title}
          close={() => setPendingConfirm(null)}
        >
          <div className="intake wh-confirm-body">
            <p>{pendingConfirm.message}</p>
            {pendingConfirm.details && pendingConfirm.details.length > 0 && (
              <div className="intake-fact wh-confirm-details">
                {pendingConfirm.details.map((row) => (
                  <div key={row.label} className="wh-confirm-row">
                    <span className="muted">{row.label}</span>
                    <span className="wh-confirm-val">{row.value}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="intake-actions wh-confirm-actions">
              <button
                type="button"
                className="btn"
                onClick={() => setPendingConfirm(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  const run = pendingConfirm.onConfirm
                  setPendingConfirm(null)
                  run()
                }}
              >
                {pendingConfirm.confirmLabel}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
