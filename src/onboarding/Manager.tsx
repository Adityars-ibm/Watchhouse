import { useEffect, useRef, useState } from 'react'
import {
  actions,
  modes,
  type Policy,
  type ManagerView,
  type Restriction,
} from '../../contracts/manager-v1.ts'
import type { Home } from '../../contracts/onboarding-v1.ts'
import { registryClient } from '../registry/client.ts'

const publishGuidance =
  'To enable draft GitHub publication, open Registry → Projects → Edit project and add "publish" to Allowed actions. Also confirm the Manager binding\'s allowed actions do not exclude "publish".'

const publishNotices: Record<string, string> = {
  issue: 'Published GitHub issue — view in Delivery.',
  spec: 'Opened draft Spec PR — view in Delivery.',
  implementation: 'Opened draft Implementation PR — view in Delivery.',
  verify: 'Verified human merge on GitHub — view in Delivery.',
  archive: 'Verified archive and parent issue closure — view in Delivery.',
}

export function Manager({ home, room }: { home: Home; room: (id: string) => void }) {
  const [view, set] = useState<ManagerView>(),
    [draft, edit] = useState<Policy>(),
    [preview, show] = useState<ManagerView>()
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [notice, setNotice] = useState(''),
    [title, rename] = useState(home.goal)
  const [scope, choose] = useState({ binding: '', task: '' })
  const [agentNames, setAgentNames] = useState<Record<string, string>>({})
  const [retryingStep, setRetryingStep] = useState('')
  const generation = useRef(0)
  const base = useRef(0)
  async function send(action: string, quiet = false, stage?: string, retry?: string) {
    const req = ++generation.current
    if (action === 'retry' && retry) setRetryingStep(retry)
    if (!quiet) {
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
          policy: draft,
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
    if (!view || busy || draft) return
    const timer = setInterval(() => void send('status', true), 5000)
    return () => clearInterval(timer)
  }, [view, busy, draft])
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
  const hasStaleReason = /invalid manager plan|error|failed|restricted|stale/i.test(
    g?.reason ?? '',
  )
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
  function change(x: Partial<Policy>) {
    edit({ ...p, ...x })
    show(undefined)
  }
  function rule(i: number, x: Partial<Restriction>) {
    change({ rules: p.rules.map((r, j) => (j === i ? { ...r, ...x } : r)) })
  }
  const button = (label: string, action: string, confirm = false) => (
    <button
      className="btn"
      onClick={() => {
        if (!confirm || window.confirm(label + ' for ' + home.name + '?')) void send(action)
      }}
    >
      {label}
    </button>
  )
  return (
    <details className="goal-manager">
      <summary>
        Manager · {view.provider === 'bob' ? 'Bob Shell' : 'DAM'} · {view.policy.mode} ·{' '}
        {statusLabel}
      </summary>
      <fieldset disabled={busy}>
        <p>
          Project usage · ${view.spend.toFixed(2)} · {view.tokens.toLocaleString()} tokens
        </p>
        {active && g.provider !== view.provider && (
          <p role="status">
            Switch back to {g.provider === 'bob' ? 'Bob Shell' : 'DAM'} to continue this goal.
          </p>
        )}
        {!active && view.scheduleProvider && view.scheduleProvider !== view.provider && (
          <p role="status">
            Schedule on hold. Switch back to {view.scheduleProvider === 'bob' ? 'Bob Shell' : 'DAM'}{' '}
            or reapply the policy for this runtime.
          </p>
        )}
        {error && (
          <div role="alert" className={isPublishError ? 'notice' : undefined}>
            <p>{error}</p>
            {isPublishError && <p>{publishGuidance}</p>}
          </div>
        )}
        {notice && (
          <p role="status" className="notice" aria-live="polite">
            {notice}
          </p>
        )}
        {draft ? (
          <>
            <label>
              Initiative
              <select
                value={p.mode}
                onChange={(e) => change({ mode: e.target.value as Policy['mode'] })}
              >
                {modes.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
            <div className="goal-grid">
              {(['spend', 'tokens', 'maxCycles', 'cooldownMinutes'] as const).map((k, i) => (
                <label key={k}>
                  {['USD per run', 'Tokens per run', 'Cycle limit', 'Cooldown (minutes)'][i]}
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={p[k]}
                    onChange={(e) => change({ [k]: Number(e.target.value) })}
                  />
                </label>
              ))}
            </div>
            {p.mode === 'Scheduled' && (
              <div className="goal-grid">
                <label>
                  Daily at
                  <input
                    type="time"
                    value={p.dailyAt}
                    onChange={(e) => change({ dailyAt: e.target.value })}
                  />
                </label>
                <label>
                  Time zone
                  <input
                    value={p.timezone}
                    onChange={(e) => change({ timezone: e.target.value })}
                  />
                </label>
              </div>
            )}
            <p>Restrictions · Blank agent and task apply project-wide.</p>
            {p.rules.map((r, i) => (
              <div className="goal-grid" key={i}>
                <label>
                  Action
                  <select
                    value={r.action}
                    onChange={(e) => rule(i, { action: e.target.value as Restriction['action'] })}
                  >
                    {actions.map((a) => (
                      <option key={a}>{a}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Permission
                  <select
                    value={r.rule}
                    onChange={(e) => rule(i, { rule: e.target.value as Restriction['rule'] })}
                  >
                    <option value="automatic">Automatic</option>
                    <option value="approval">Require approval</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </label>
                <label>
                  Agent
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
                </label>
                <label>
                  Task ID
                  <input
                    value={r.task ?? ''}
                    onChange={(e) => rule(i, { task: e.target.value || undefined })}
                  />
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
                </label>
                <button
                  className="btn"
                  onClick={() => change({ rules: p.rules.filter((_, j) => i !== j) })}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              className="btn"
              onClick={() =>
                change({ rules: [...p.rules, { action: 'manage', rule: 'approval' }] })
              }
            >
              Add restriction
            </button>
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
                      {a.action} · {a.rule} · {a.reason}
                    </li>
                  ))}
                </ul>
                {publishDisabledInPreview && (
                  <p className="notice">{publishGuidance}</p>
                )}
              </>
            )}
            <div className="intake-actions">
              {button('Preview', 'preview')}
              {preview && button('Apply policy', 'apply', true)}
              <button
                className="btn"
                onClick={() => {
                  edit(undefined)
                  show(undefined)
                  void send('status')
                }}
              >
                Discard
              </button>
            </div>
          </>
        ) : (
          <>
            {g && (
              <>
                <strong>{g.title}</strong>
                <p>Delivery reference · goal-{g.id}</p>
                {isRetrying ? (
                  <p aria-live="polite">Retrying {retryingStep}…</p>
                ) : runningStep && hasStaleReason ? (
                  <p aria-live="polite">Running {runningStep.id}…</p>
                ) : (
                  <p aria-live="polite">{g.reason}</p>
                )}
                {g.amendment && (
                  <p>
                    Spec revision {g.amendment.revision} · {g.amendment.feedback.join(' · ')}
                  </p>
                )}
                <p>{g.rationale}</p>
                {g.steps.map((t) => {
                  const stepStatus = t.output
                    ? 'Returned'
                    : t.id === retryingStep
                      ? 'Retrying'
                      : t.run
                        ? g.status === 'active'
                          ? 'Running'
                          : 'Submitted'
                        : 'Waiting'
                  return (
                    <details key={t.id}>
                      <summary>
                        {t.id} · {formatAgent(t.binding)} · {stepStatus}
                      </summary>
                      <p>{t.instruction}</p>
                      <p className="muted">Agent binding · {t.binding}</p>
                      <p>Check · {t.check}</p>
                      <p>{t.run}</p>
                      {t.run &&
                        !t.output &&
                        g.status === 'paused' &&
                        retryingStep !== t.id &&
                        (t.attempt ?? 0) < 2 && (
                          <button
                            className="btn"
                            onClick={() => {
                              if (window.confirm('Retry this finished run with a new reservation?'))
                                void send('retry', false, undefined, t.id)
                            }}
                          >
                            Retry step
                          </button>
                        )}
                      {t.output && <pre>{t.output}</pre>}
                    </details>
                  )
                })}
                {g.room && active && (
                  <>
                    {publishDisabledInView && (
                      <p className="notice">{publishGuidance}</p>
                    )}
                    <div className="intake-actions">
                    {['issue', 'spec', 'implementation', 'verify', 'archive'].map((stage, i) => (
                      <button
                        className="btn"
                        key={stage}
                        onClick={() => {
                          if (
                            window.confirm(
                              'Confirm ' +
                                stage +
                                ' for ' +
                                home.review?.report.repository.name +
                                ' after reviewing the proposed content?',
                            )
                          )
                            void send('publish', false, stage)
                        }}
                      >
                        {
                          [
                            'Publish issue',
                            'Open spec PR',
                            'Open implementation PR',
                            'Verify human merge',
                            'Verify archive',
                          ][i]
                        }
                      </button>
                    ))}
                    </div>
                  </>
                )}
                {g.room && (
                  <button className="btn" onClick={() => room(g.room!)}>
                    View planning room
                  </button>
                )}
              </>
            )}
            {!active && (p.mode === 'Manual' || p.mode === 'Goal-driven') && (
              <label>
                Goal
                <textarea maxLength={500} value={title} onChange={(e) => rename(e.target.value)} />
                {button('Start goal', 'start')}
              </label>
            )}
            <div className="intake-actions">
              {active && g.status !== 'cancelling' && (
                <>
                  {g.pending && g.status === 'active' && <p>Review {g.pending} in Inbox.</p>}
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
              <button
                className="btn"
                onClick={() => {
                  base.current = view.revision
                  edit(view.policy)
                }}
              >
                Configure manager
              </button>
            </div>
            <details>
              <summary>History</summary>
              {view.events.map((e, i) => (
                <p key={i}>{e}</p>
              ))}
            </details>
          </>
        )}
      </fieldset>
    </details>
  )
}
