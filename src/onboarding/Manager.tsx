import { useEffect, useRef, useState } from 'react'
import { ExternalLink, SlidersHorizontal } from 'lucide-react'
import {
  actions,
  modes,
  type Policy,
  type ManagerView,
  type Restriction,
} from '../../contracts/manager-v1.ts'
import type { Home } from '../../contracts/onboarding-v1.ts'
import { Dialog } from '../office/presentation.tsx'
import { registryClient } from '../registry/client.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { MarkdownBlock, TechDetails } from '../ui/MarkdownBlock.tsx'
import { formatUsd } from '../ui/format.ts'
import { Timestamp } from '../ui/Timestamp.tsx'
import { PipelineFlowchart } from './PipelineFlowchart.tsx'
import { WorkspaceSetupCard } from './WorkspaceSetupCard.tsx'

const publishGuidance =
  'To enable draft GitHub publication, open Registry → Projects → Edit project and add "publish" to Allowed actions. Also confirm the Manager binding\'s allowed actions do not exclude "publish".'

const publishNotices: Record<string, string> = {
  issue: 'Published GitHub issue — view in Delivery.',
  spec: 'Opened draft Spec PR — view in Delivery.',
  implementation: 'Opened draft Implementation PR — view in Delivery.',
  verify: 'Verified human merge on GitHub — view in Delivery.',
  archive: 'Verified archive and parent issue closure — view in Delivery.',
}

const fieldTips: Record<'spend' | 'tokens' | 'maxCycles' | 'cooldownMinutes', string> = {
  spend: 'Maximum USD reserved per manager-dispatched run. Set to 0 for no spend cap.',
  tokens: 'Maximum tokens reserved per manager-dispatched run. Set to 0 for no token cap.',
  maxCycles: 'Maximum consecutive planning/execution cycles the manager may run before pausing.',
  cooldownMinutes: 'Minimum wait time between automatic cycles in Scheduled or Continuous mode.',
}

const modeHints: Record<(typeof modes)[number], string> = {
  Manual: 'You start goals and approve actions manually.',
  'Goal-driven': 'Manager advances an active goal step-by-step within Registry grants.',
  Scheduled: 'Starts a new cycle automatically at the daily time configured below.',
  Continuous: 'Starts a new cycle after cooldown until the cycle limit is reached.',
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

function formatActionName(action: string): string {
  return action ? action[0].toUpperCase() + action.slice(1) : action
}

function truncatePreview(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return clean.slice(0, max - 1).trimEnd() + '…'
}

const ISO_PREFIX = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) · ([\s\S]*)$/

function dedupeConsecutive(
  events: string[],
): Array<{ timestamp: string | null; text: string; count: number }> {
  const out: Array<{ timestamp: string | null; text: string; count: number }> = []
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
      style={{ verticalAlign: '-2px', marginRight: 6 }}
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

export function Manager({
  home,
  room,
  inbox,
}: {
  home: Home
  room: (id: string) => void
  inbox?: () => void
}) {
  const [view, set] = useState<ManagerView>(),
    [draft, edit] = useState<Policy>(),
    [preview, show] = useState<ManagerView>()
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [notice, setNotice] = useState(''),
    [feedbackTarget, setFeedbackTarget] = useState<'publish' | 'start' | 'lifecycle'>('lifecycle'),
    [title, rename] = useState(home.goal)
  const [scope, choose] = useState({ binding: '', task: '' })
  const [agentNames, setAgentNames] = useState<Record<string, string>>({})
  const [customTzMode, setCustomTzMode] = useState(false)
  const [configOpen, setConfigOpen] = useState(false)
  const [pendingConfirm, setPendingConfirm] = useState<ConfirmRequest | null>(null)
  const [retryingStep, setRetryingStep] = useState('')
  const [tickNow, setTickNow] = useState(Date.now)
  const stepTimerRef = useRef<{ key: string; startedAt: number } | null>(null)
  const generation = useRef(0)
  const base = useRef(0)
  async function send(action: string, quiet = false, stage?: string, retry?: string) {
    const req = ++generation.current
    if (action === 'retry' && retry) setRetryingStep(retry)
    if (!quiet) {
      setFeedbackTarget(
        action === 'publish'
          ? 'publish'
          : action === 'start'
            ? 'start'
            : 'lifecycle',
      )
      wait(true)
      fail('')
      setNotice('')
    }
    try {
      const response = await fetch('/api/v1/onboarding/manager', {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          stage,
          provider: view?.provider,
          projectId: home.id,
          revision: draft ? base.current : view?.revision,
          registry: view?.registry,
          goal: view?.goal?.id,
          step: retry ?? view?.goal?.pending,
          key: crypto.randomUUID(),
          title,
          policy: draft ?? view?.policy,
          ...scope,
        }),
      })
      if (response.status === 404) {
        if (req === generation.current) set(undefined)
        return
      }
      const data = await response.json()
      if (req !== generation.current) return
      if (response.status === 401 || response.status === 403) {
        set(undefined)
        return
      }
      if (!response.ok || data.version !== 1) throw Error(data.error || 'Unable to verify goal.')
      if (action === 'preview') show(data)
      else {
        set(data)
        if (data.goal?.status !== 'paused') setRetryingStep('')
        if (action === 'apply') {
          edit(undefined)
          show(undefined)
          setConfigOpen(false)
          setNotice('Manager policy updated.')
        }
        if (action === 'publish' && stage) {
          setNotice(publishNotices[stage] ?? 'Published to GitHub — view in Delivery.')
        }
      }
    } catch (e) {
      if (action === 'retry' && req === generation.current) setRetryingStep('')
      if (req === generation.current) fail(e instanceof Error ? e.message : 'Manager unavailable.')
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
      })
      .catch(() => {
        // Non-fatal: fall back to role/binding ID when registry names are unavailable.
      })
    return () => controller.abort()
  }, [registryRev])
  const activeStepKey =
    retryingStep ||
    (view?.goal?.status === 'active'
      ? view.goal.steps.find((t) => t.run && !t.output)?.id ?? ''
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
  const g = view.goal,
    p = draft ?? view.policy
  const active = g && !['cancelled', 'completed', 'failed'].includes(g.status)
  const formatAgent = (bindingId: string) => {
    const name = agentNames[bindingId]
    const role = view.bindings.find((b) => b.id === bindingId)?.role
    if (name && role) return `${name} (${role})`
    if (name) return name
    if (role) return `${role} · ${bindingId}`
    return bindingId
  }
  const runningStep = g?.steps.find(
    (t) => t.id === retryingStep || (g.status === 'active' && t.run && !t.output),
  )
  const isRetrying = Boolean(retryingStep && g?.status === 'paused')
  const hasDiagnosticReason = /invalid manager plan|publication restricted|error|failed|restricted|stale/i.test(
    g?.reason ?? '',
  )
  const elapsedLabel =
    stepTimerRef.current && (runningStep || isRetrying)
      ? formatElapsed(tickNow - stepTimerRef.current.startedAt)
      : ''
  const statusLabel = view.frozen
    ? 'Frozen'
    : isRetrying
      ? 'retrying'
      : runningStep
        ? 'running'
        : (g?.status ?? 'Ready')
  const publishDisabledInPreview =
    preview?.effective.find((a) => a.action === 'publish')?.rule === 'disabled'
  const publishDisabledInView =
    view.effective.find((a) => a.action === 'publish')?.rule === 'disabled'
  const isPublishError = /publication restricted/i.test(error)
  const isPublishReason = /publication restricted/i.test(g?.reason ?? '')
  const issueUrl = safeExternalUrl(g?.links?.issueUrl)
  const specPrUrl = safeExternalUrl(g?.links?.specPrUrl)
  const implPrUrl = safeExternalUrl(g?.links?.implPrUrl)
  const hasLinks = Boolean(issueUrl || specPrUrl || implPrUrl)
  const isIssuePublished = Boolean(issueUrl || g?.links?.issueNumber)
  const isSpecPrOpen = Boolean(specPrUrl || g?.links?.specPrNumber)
  const isImplPrOpen = Boolean(implPrUrl || g?.links?.implPrNumber)
  const getPublishButtonState = (stage: string): { label: string; disabled: boolean } => {
    if (stage === 'issue' && isIssuePublished) {
      return {
        label: g?.links?.issueNumber ? `Issue #${g.links.issueNumber} ✓` : 'Issue published ✓',
        disabled: true,
      }
    }
    if (stage === 'spec' && isSpecPrOpen) {
      return {
        label: g?.links?.specPrNumber ? `Spec PR #${g.links.specPrNumber} ✓` : 'Spec PR open ✓',
        disabled: true,
      }
    }
    if (stage === 'implementation' && isImplPrOpen) {
      return {
        label: g?.links?.implPrNumber ? `Impl PR #${g.links.implPrNumber} ✓` : 'Impl PR open ✓',
        disabled: true,
      }
    }
    return {
      label: publishLabels[stage] ?? stage,
      disabled: false,
    }
  }
  const showPublishRow = Boolean(g?.room && active)
  const showStartRow = Boolean(
    !active && (view.policy.mode === 'Manual' || view.policy.mode === 'Goal-driven'),
  )
  const activeFeedbackSlot: 'publish' | 'start' | 'lifecycle' =
    feedbackTarget === 'publish' && showPublishRow
      ? 'publish'
      : feedbackTarget === 'start' && showStartRow
        ? 'start'
        : 'lifecycle'
  const renderInlineFeedback = (slot: 'publish' | 'start' | 'lifecycle') => {
    if (configOpen || activeFeedbackSlot !== slot || (!error && !notice)) return null
    return (
      <div className="wh-inline-feedback">
        {error && (
          <div role="alert" className={isPublishError ? 'notice wh-inline-alert' : 'wh-inline-alert is-error'}>
            <p>{error}</p>
            {isPublishError && <p>{publishGuidance}</p>}
          </div>
        )}
        {notice && (
          <p role="status" className="notice wh-inline-notice" aria-live="polite">
            {notice}
          </p>
        )}
      </div>
    )
  }
  const returnedStepsCount = g ? g.steps.filter((s) => Boolean(s.output)).length : 0
  const historyItems = dedupeConsecutive(view.events)
  function change(x: Partial<Policy>) {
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
  const requestConfirm = (req: ConfirmRequest) => setPendingConfirm(req)
  const confirmDetails = (action: string, label: string): ConfirmRequest => {
    if (action === 'apply') {
      return {
        title: 'Apply manager policy',
        message: `Apply these settings to ${home.name}?`,
        details: [
          { label: 'Initiative mode', value: p.mode },
          { label: 'USD per run', value: p.spend > 0 ? formatUsd(p.spend) : 'No cap' },
          {
            label: 'Tokens per run',
            value: p.tokens > 0 ? p.tokens.toLocaleString('en-US') : 'No cap',
          },
          { label: 'Restrictions', value: String(p.rules.length) },
        ],
        confirmLabel: 'Apply policy',
        onConfirm: () => void send('apply'),
      }
    }
    return {
      title: label,
      message: `${label} for ${home.name}?`,
      confirmLabel: label,
      onConfirm: () => void send(action),
    }
  }
  const button = (label: string, action: string, confirm = false) => (
    <button
      type="button"
      className={action === 'apply' ? 'btn primary' : 'btn'}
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
  return (
    <div className="wh-manager-shell">
      <section className="goal-manager wh-control-center" aria-label="Manager controls">
        <div className="wh-control-head">
          <div className="wh-control-pills">
            <span className="intake-kicker" style={{ color: 'var(--gold)' }}>
              {(runningStep || isRetrying) && <InlineSpinner />}
              Manager · {statusLabel}
              {elapsedLabel && ` · ${elapsedLabel}`}
            </span>
            <span className="wh-status-chip">
              {view.provider === 'bob' ? 'Bob Shell' : 'Remote server (DAM)'}
            </span>
            <span className="wh-status-chip">{view.policy.mode}</span>
            <span className="wh-status-chip is-muted">
              {formatUsd(view.spend)} ·{' '}
              {view.spend > 0 && view.tokens === 0
                ? 'Tokens not reported'
                : `${view.tokens.toLocaleString('en-US')} tokens`}
            </span>
          </div>
          <div className="wh-control-head-actions">
            {g?.pending && g.status === 'active' && inbox && (
              <button type="button" className="btn primary" onClick={inbox}>
                Open Needs You
              </button>
            )}
            {g?.room && (
              <button type="button" className="btn" onClick={() => room(g.room!)}>
                View planning room
              </button>
            )}
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                base.current = view.revision
                setCustomTzMode(false)
                edit(view.policy)
                show(undefined)
                fail('')
                setNotice('')
                setConfigOpen(true)
              }}
            >
              <SlidersHorizontal size={14} aria-hidden="true" /> Configure manager
            </button>
          </div>
        </div>
        <PipelineFlowchart
          home={home}
          view={view}
          agentNames={agentNames}
          room={room}
          inbox={inbox}
        />
        <fieldset disabled={busy} className="wh-control-fieldset">
          {active && g.provider !== view.provider && (
            <p role="status" className="notice">
              Switch back to {g.provider === 'bob' ? 'Bob Shell' : 'DAM'} to continue this goal.
            </p>
          )}
          {!active && view.scheduleProvider && view.scheduleProvider !== view.provider && (
            <p role="status" className="notice">
              Schedule on hold. Switch back to {view.scheduleProvider === 'bob' ? 'Bob Shell' : 'DAM'}{' '}
              or reapply the policy for this runtime.
            </p>
          )}
          {g && (
            <div className="wh-control-deck">
              <div className="wh-goal-header">
                <div className="wh-goal-meta">
                  <strong>{g.title}</strong>
                  <span className="muted">Delivery reference · goal-{g.id}</span>
                </div>
                {hasLinks && (
                  <div
                    className="intake-actions wh-goal-links"
                    aria-label="GitHub links"
                  >
                    {issueUrl && (
                      <a
                        className="btn"
                        href={issueUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Issue{g.links?.issueNumber ? ` #${g.links.issueNumber}` : ''}
                        <ExternalLink size={13} aria-hidden="true" />
                      </a>
                    )}
                    {specPrUrl && (
                      <a
                        className="btn"
                        href={specPrUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Spec PR{g.links?.specPrNumber ? ` #${g.links.specPrNumber}` : ''}
                        <ExternalLink size={13} aria-hidden="true" />
                      </a>
                    )}
                    {implPrUrl && (
                      <a
                        className="btn"
                        href={implPrUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Impl PR{g.links?.implPrNumber ? ` #${g.links.implPrNumber}` : ''}
                        <ExternalLink size={13} aria-hidden="true" />
                      </a>
                    )}
                  </div>
                )}
              </div>
              {(isRetrying || runningStep) && (
                <p aria-live="polite" className="wh-running-banner">
                  <InlineSpinner />
                  <span className="rg-tag">
                    {isRetrying ? 'Retrying' : (runningStep?.action ?? 'Running')}
                  </span>{' '}
                  {isRetrying ? `Retrying ${retryingStep}…` : `Running ${runningStep?.id}…`}
                  {elapsedLabel && ` (${elapsedLabel})`}
                </p>
              )}
              {g.reason &&
                (hasDiagnosticReason ? (
                  <div role="alert" className="notice">
                    <p>{g.reason}</p>
                    {isPublishReason && <p>{publishGuidance}</p>}
                  </div>
                ) : (
                  !isRetrying && !runningStep && <p aria-live="polite">{g.reason}</p>
                ))}
              {g.amendment && (
                <p>
                  Spec revision {g.amendment.revision} · {g.amendment.feedback.join(' · ')}
                </p>
              )}
              {g.rationale && <p>{g.rationale}</p>}
              {showPublishRow && (
                <div className="wh-publish-panel">
                  <div className="wh-publish-head">
                    <span className="wh-section-label">GitHub publish &amp; verify</span>
                    <HelpTip
                      label="Publish and verify actions help"
                      content="Publish actions open draft GitHub issues or PRs (requires the publish grant). Verify actions confirm human merges or archive closure on GitHub. Amend updates a spec after demo feedback."
                    />
                  </div>
                  {publishDisabledInView && (
                    <p className="notice">{publishGuidance}</p>
                  )}
                  <div className="wh-publish-row">
                    {['issue', 'spec', 'implementation', 'verify', 'archive'].map((stage) => {
                      const publishState = getPublishButtonState(stage)
                      const targetRepo =
                        home.review?.report.repository.name ?? 'No repository connected'
                      const titlePreview = truncatePreview(g.title)
                      return (
                        <button
                          type="button"
                          className={publishState.disabled ? 'btn wh-publish-done' : 'btn'}
                          key={stage}
                          disabled={busy || publishState.disabled}
                          title={
                            publishState.disabled ? 'Already created on GitHub' : undefined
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
                              onConfirm: () => void send('publish', false, stage),
                            })
                          }
                        >
                          {publishState.label}
                        </button>
                      )
                    })}
                    {renderInlineFeedback('publish')}
                  </div>
                </div>
              )}
            </div>
          )}
          {showStartRow && (
            <div className="wh-start-panel">
              <label>
                Goal
                <textarea maxLength={500} value={title} onChange={(e) => rename(e.target.value)} />
                <small className="field-hint">
                  Short objective (max 500 chars) the Manager plans and delegates for this project.
                </small>
              </label>
              <div className="wh-action-row">
                {button('Start goal', 'start')}
                {renderInlineFeedback('start')}
              </div>
            </div>
          )}
          <div className="wh-action-row wh-lifecycle-row">
            {active && g.status !== 'cancelling' && (
              <>
                {g.pending && g.status === 'active' && (
                  <span className="wh-pending-note">
                    Review {g.pending} in Needs You.
                  </span>
                )}
                {g.status === 'paused' ? button('Resume', 'resume') : button('Pause', 'pause')}
                {view.amendmentRequested &&
                  g.steps.some((t) => t.action === 'spec' && t.output) &&
                  button('Amend spec after demo', 'amend', true)}
                {button('Cancel goal', 'cancel', true)}
              </>
            )}
            {view.frozen
              ? button('Unfreeze project', 'unfreeze', true)
              : button('Freeze project', 'freeze', true)}
            {renderInlineFeedback('lifecycle')}
          </div>
          {g && g.steps.length > 0 && (
            <div className="wh-steps-panel">
              <div className="wh-steps-head">
                <span className="wh-section-label">
                  Active runs &amp; steps · {returnedStepsCount} / {g.steps.length} returned
                </span>
                {(isRetrying || runningStep) && (
                  <span className="rg-tag">
                    {isRetrying ? `Retrying ${retryingStep}` : `Running ${runningStep?.id}`}
                  </span>
                )}
              </div>
              <div className="wh-steps-list">
                {g.steps.map((t) => {
                  const isStepActive =
                    t.id === retryingStep || (g.status === 'active' && Boolean(t.run) && !t.output)
                  const stepStatus = t.output
                    ? 'Returned'
                    : t.id === retryingStep
                      ? 'Retrying'
                      : t.run
                        ? g.status === 'active'
                          ? 'Running'
                          : 'Submitted'
                        : 'Waiting'
                  const prettyJson = t.output ? tryFormatJson(t.output) : null
                  return (
                    <details key={t.id} className={isStepActive ? 'is-active' : undefined}>
                      <summary>
                        {isStepActive && <InlineSpinner />}
                        {t.id} · {formatAgent(t.binding)} ·{' '}
                        <span className="rg-tag">{stepStatus}</span>
                        {isStepActive && elapsedLabel && ` · ${elapsedLabel}`}
                      </summary>
                      <p>{t.instruction}</p>
                      <p className="muted">Agent · {formatAgent(t.binding)}</p>
                      <p>Check · {t.check}</p>
                      {t.run && <p className="muted">Run · {t.run}</p>}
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
                                message: 'Retry this finished run with a new reservation?',
                                details: [
                                  { label: 'Step', value: t.id },
                                  { label: 'Agent', value: formatAgent(t.binding) },
                                ],
                                confirmLabel: 'Retry step',
                                onConfirm: () => void send('retry', false, undefined, t.id),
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
        </fieldset>
        <WorkspaceSetupCard home={home} />
        <details className="wh-history-details">
          <summary>History ({historyItems.length})</summary>
          {historyItems.map((item, i) => (
            <p key={i}>
              {item.timestamp && (
                <>
                  <Timestamp value={item.timestamp} timeZone="local" />
                  {' · '}
                </>
              )}
              {item.text}
              {item.count > 1 && <span className="muted"> (×{item.count})</span>}
            </p>
          ))}
        </details>
      </section>
      {configOpen && (
        <Dialog title="Configure manager" close={closeConfig}>
          <div className="intake">
            <fieldset disabled={busy}>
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
                  onChange={(e) => change({ mode: e.target.value as Policy['mode'] })}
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
                {(['spend', 'tokens', 'maxCycles', 'cooldownMinutes'] as const).map((k, i) => (
                  <label key={k}>
                    <span>
                      {['USD per run', 'Tokens per run', 'Cycle limit (max cycles)', 'Cooldown (minutes)'][i]}{' '}
                      <HelpTip
                        label={['USD per run', 'Tokens per run', 'Cycle limit', 'Cooldown'][i]}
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
                ))}
              </div>
              {p.mode === 'Scheduled' && (() => {
                const isPresetTz = (COMMON_TIMEZONES as readonly string[]).includes(p.timezone)
                const showCustomTz = customTzMode || (Boolean(p.timezone) && !isPresetTz)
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
                        value={showCustomTz ? CUSTOM_TIMEZONE_OPTION : p.timezone}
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
                          onChange={(e) => change({ timezone: e.target.value })}
                        />
                      )}
                      <small className="field-hint">
                        IANA timezone used to interpret Daily time (e.g. UTC, America/New_York).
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
                      onChange={(e) => rule(i, { action: e.target.value as Restriction['action'] })}
                    >
                      {actions.map((a) => (
                        <option key={a} value={a}>
                          {formatActionName(a)}
                        </option>
                      ))}
                    </select>
                    <small className="field-hint">
                      Action narrowed by this rule (cannot widen Registry grants).
                    </small>
                  </label>
                  <label>
                    Rule
                    <select
                      value={r.rule}
                      onChange={(e) => rule(i, { rule: e.target.value as Restriction['rule'] })}
                    >
                      <option value="automatic">Automatic</option>
                      <option value="approval">Require approval</option>
                      <option value="disabled">Disabled</option>
                    </select>
                    <small className="field-hint">
                      Automatic runs within grants; Require approval pauses in Needs You.
                    </small>
                  </label>
                  <label>
                    Agent binding
                    <select
                      value={r.binding ?? ''}
                      onChange={(e) => rule(i, { binding: e.target.value || undefined })}
                    >
                      <option value="">All agents</option>
                      {view.bindings.map((b) => (
                        <option key={b.id} value={b.id}>
                          {formatAgent(b.id)}
                        </option>
                      ))}
                    </select>
                    <small className="field-hint">
                      Leave on All agents to apply this rule project-wide.
                    </small>
                  </label>
                  <label>
                    Task ID
                    <input
                      value={r.task ?? ''}
                      placeholder="Optional exact task ID"
                      onChange={(e) => rule(i, { task: e.target.value || undefined })}
                    />
                    <small className="field-hint">
                      Optional. Restrict to one task ID; leave blank for all tasks.
                    </small>
                  </label>
                  <label>
                    Until (local)
                    <input
                      type="datetime-local"
                      defaultValue={
                        r.until
                          ? new Date(r.until - new Date(r.until).getTimezoneOffset() * 60000)
                              .toISOString()
                              .slice(0, 16)
                          : ''
                      }
                      onChange={(e) =>
                        rule(i, { until: e.target.value ? Date.parse(e.target.value) : undefined })
                      }
                    />
                    <small className="field-hint">
                      Optional expiry in local time. Blank means no expiration.
                    </small>
                  </label>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => change({ rules: p.rules.filter((_, j) => i !== j) })}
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
                    change({ rules: [...p.rules, { action: 'manage', rule: 'approval' }] })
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
                  <small className="field-hint">
                    Pick Project or a specific agent to preview effective permissions.
                  </small>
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
                  <small className="field-hint">
                    Optional task ID used to evaluate task-scoped rules.
                  </small>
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
                        {formatActionName(a.action)} · {ruleLabels[a.rule] ?? a.rule} · {a.reason}
                      </li>
                    ))}
                  </ul>
                  {publishDisabledInPreview && (
                    <p className="notice">{publishGuidance}</p>
                  )}
                </>
              )}
              {error && (
                <div role="alert" className={isPublishError ? 'notice' : undefined}>
                  <p>{error}</p>
                  {isPublishError && <p>{publishGuidance}</p>}
                </div>
              )}
              <div
                className="intake-actions"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  justifyContent: 'flex-start',
                  flexWrap: 'wrap',
                  marginTop: 4,
                }}
              >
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
          <div className="intake" style={{ display: 'grid', gap: 14 }}>
            <p>{pendingConfirm.message}</p>
            {pendingConfirm.details && pendingConfirm.details.length > 0 && (
              <div className="intake-fact" style={{ display: 'grid', gap: 6 }}>
                {pendingConfirm.details.map((row) => (
                  <div
                    key={row.label}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '110px minmax(0, 1fr)',
                      gap: 8,
                      fontSize: 13,
                    }}
                  >
                    <span className="muted">{row.label}</span>
                    <span style={{ overflowWrap: 'anywhere' }}>{row.value}</span>
                  </div>
                ))}
              </div>
            )}
            <div
              className="intake-actions"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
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
