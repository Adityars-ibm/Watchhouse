import { useEffect, useState } from 'react'
import type {
  ResearchPitch,
  ResearchSnapshot,
} from '../../contracts/research-v1.ts'
import type { DesignRoomView } from '../../contracts/rooms-v1.ts'
import type { Home } from '../../contracts/onboarding-v1.ts'
import { onboardingClient, SetupError } from './client.ts'
import { createResearchClient } from '../research/client.ts'
import { ApiError } from '../memory/shared.ts'
import { Dialog } from '../office/presentation.tsx'
import { humanizeLabel } from '../ui/format.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { MeetingPreview } from './MeetingPreview.tsx'
import './workflow.css'

class WorkflowError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function isAuthError(error: unknown): boolean {
  return (
    (error instanceof WorkflowError && error.status === 401) ||
    (error instanceof SetupError && error.status === 401) ||
    (error instanceof ApiError && error.status === 401)
  )
}

async function team(body: Record<string, unknown>, signal: AbortSignal) {
  const response = await fetch('/api/v1/onboarding/team', {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok)
    throw new WorkflowError(
      response.status,
      response.status === 401
        ? 'Sign in again.'
        : result.error || 'Unable to update team.',
    )
  return result
}
function message(error: unknown) {
  return error instanceof Error ? error.message : 'Check your connection.'
}

export function NewPitch({
  projects,
  selected,
  refresh,
  onCreated,
}: {
  projects: ResearchSnapshot['projects']
  selected: string
  refresh: () => void
  onCreated?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [authRequired, setAuthRequired] = useState(false)
  return (
    <div className="workflow">
      <form
        key={selected}
        style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}
        onSubmit={async (e) => {
          e.preventDefault()
          const form = e.currentTarget
          const data = new FormData(form)
          const get = (k: string) => String(data.get(k) ?? '').trim()
          const lines = (k: string) =>
            get(k)
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean)
          const project = projects.find((p) => p.id === get('project'))
          if (!project) {
            setError('Choose a project for this research draft.')
            return
          }
          const rawSources = lines('sources')
          const hasOwnerMarker = rawSources.some((src) =>
            /\b(manual|owner|brief|pitch)\b/i.test(src),
          )
          const corroboratingSources = hasOwnerMarker
            ? rawSources
            : ['Owner pitch', ...rawSources]
          const summary = get('summary')
          const summaryEntry = summary
            ? /^summary\s*:/i.test(summary)
              ? summary
              : `Summary: ${summary}`
            : ''
          const assumptions = [
            ...(summaryEntry ? [summaryEntry] : []),
            ...lines('assumptions'),
          ]
          setBusy(true)
          setError('')
          try {
            await createResearchClient().submitSignal(
              {
                projectId: project.id,
                projectName: project.name,
                title: get('title'),
                corroboratingSources,
                assumptions,
                counterevidence: lines('risks'),
                reversibleExperiment:
                  get('experiment') ||
                  'Scoped read-only experiment prior to planning commitment.',
                reach: Number(get('reach')),
                impact: Number(get('impact')),
                confidence: Number(get('confidence')) / 100,
                effort: Number(get('effort')),
                idempotencyKey: crypto.randomUUID(),
              },
              AbortSignal.timeout(15000),
            )
            form.reset()
            refresh()
            onCreated?.()
          } catch (err) {
            setAuthRequired(isAuthError(err))
            setError(message(err))
          } finally {
            setBusy(false)
          }
        }}
      >
        <label>
          <span>Project</span>
          <select
            name="project"
            defaultValue={
              selected || (projects.length === 1 ? projects[0].id : '')
            }
            required
          >
            <option value="">Select project</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <small className="field-hint">
            Target project whose weekly pitch cap and planning rooms apply.
          </small>
        </label>
        <label>
          <span>Problem / Title</span>
          <input
            required
            name="title"
            maxLength={240}
            placeholder="e.g. Surface flaky CI checks before merge queue"
          />
          <small className="field-hint">
            Concise statement of the problem or opportunity (max 240 chars).
          </small>
        </label>
        <label>
          <span>Summary</span>
          <textarea
            name="summary"
            rows={2}
            maxLength={600}
            placeholder="Short context on who is affected and what success looks like."
          />
          <small className="field-hint">
            Optional brief shown under the Summary heading on the pitch card so
            reviewers see context immediately.
          </small>
        </label>
        <label>
          <span>Corroborating sources</span>
          <textarea
            name="sources"
            rows={2}
            maxLength={1500}
            placeholder="One link, issue, or note per line (optional)"
          />
          <small className="field-hint">
            One URL or note per line. Manual drafts are automatically tagged
            &ldquo;Owner pitch&rdquo;.
          </small>
        </label>
        <div className="work-row">
          <label>
            <span>Assumptions</span>
            <textarea name="assumptions" rows={2} />
            <small className="field-hint">
              Key beliefs that must hold true, one per line.
            </small>
          </label>
          <label>
            <span>Counterevidence or risks</span>
            <textarea name="risks" rows={2} />
            <small className="field-hint">
              Reasons this might fail or stay low priority, one per line.
            </small>
          </label>
        </div>
        <label>
          <span>
            Smallest reversible experiment{' '}
            <span
              className="required-mark"
              aria-hidden="true"
              style={{ color: '#ff8c82' }}
            >
              *
            </span>
          </span>
          <input
            name="experiment"
            required
            maxLength={400}
            placeholder="e.g. Audit the last 10 failed runs in read-only mode"
          />
          <small className="field-hint">
            Cheapest low-risk way to validate the idea before committing build
            work.
          </small>
        </label>
        <div className="work-row">
          <label>
            <span>Reach</span>
            <input
              required
              name="reach"
              type="number"
              defaultValue={10}
              min={0}
              step="any"
            />
            <small className="field-hint">
              Affected users or workflows per cycle (0 or more).
            </small>
          </label>
          <label>
            <span>Impact</span>
            <select name="impact" defaultValue="1" required>
              <option value="0.25">Minimal (0.25)</option>
              <option value="0.5">Low (0.5)</option>
              <option value="1">Medium (1)</option>
              <option value="2">High (2)</option>
              <option value="3">Massive (3)</option>
            </select>
            <small className="field-hint">
              Estimated improvement per affected user or workflow.
            </small>
          </label>
          <label>
            <span>Confidence</span>
            <select name="confidence" defaultValue="80" required>
              <option value="20">Low (20%)</option>
              <option value="50">Medium (50%)</option>
              <option value="80">High (80%)</option>
              <option value="100">Very high (100%)</option>
            </select>
            <small className="field-hint">
              Certainty in your reach and impact estimates.
            </small>
          </label>
          <label>
            <span>Effort</span>
            <input
              required
              name="effort"
              type="number"
              defaultValue={1}
              min={0.01}
              step="any"
            />
            <small className="field-hint">
              Estimated person-weeks to validate or build (&gt;0).
            </small>
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="work-row">
          <button className="btn btn-cta" disabled={busy}>
            {busy ? 'Saving…' : 'Save research draft'}
          </button>
          {onCreated && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={onCreated}
            >
              Cancel
            </button>
          )}
        </div>
      </form>
      {authRequired && (
        <OwnerAuthPrompt
          title="Sign in to save pitch"
          onSignedIn={() => {
            setAuthRequired(false)
            setError('')
          }}
        />
      )}
    </div>
  )
}

export function PlanPitch({
  pitch,
  open,
}: {
  pitch: ResearchPitch
  open: (id: string) => void
}) {
  const [preview, setPreview] = useState<{
    meeting: Home['meeting']
    revision: number
  }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [authRequired, setAuthRequired] = useState(false)
  async function plan() {
    setBusy(true)
    setError('')
    setAuthRequired(false)
    try {
      const signal = AbortSignal.timeout(15000)
      if (!preview) {
        const data = await onboardingClient(signal).portfolio()
        const project = data.projects.find((p) => p.id === pitch.projectId)
        if (!project)
          throw new Error('Add this project through onboarding first.')
        setPreview({ meeting: project.meeting, revision: data.revision })
        if (pitch.status !== 'sent_to_planning') return
      }
      const result = await team(
        {
          action: 'plan',
          projectId: pitch.projectId,
          pitchId: pitch.pitchId,
          revision: preview?.revision,
        },
        signal,
      )
      if (result.needsPreview) return
      if (typeof result.roomId !== 'string')
        throw new Error('Missing room. Refresh and retry.')
      open(result.roomId)
    } catch (err) {
      setAuthRequired(isAuthError(err))
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }
  const m = preview?.meeting
  return (
    <div className="workflow">
      {m && (
        <MeetingPreview
          meeting={m}
          projectId={pitch.projectId}
          leadText="Two blind positions · "
        />
      )}
      {error && <p role="alert">{error}</p>}
      {authRequired && (
        <OwnerAuthPrompt
          title="Sign in to start planning"
          onSignedIn={() => {
            setAuthRequired(false)
            setError('')
          }}
        />
      )}
      <div className="work-row">
        {(!m || !m.blockers.length) && (
          <button className="btn primary" disabled={busy} onClick={plan}>
            {m
              ? 'Start planning'
              : pitch.status === 'sent_to_planning'
                ? 'Open planning room'
                : 'Review planning team'}
          </button>
        )}
        {m && (
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              setPreview(undefined)
              setError('')
            }}
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  )
}

type Job = {
  run_id: string
  stage: 'spec' | 'prototype' | 'review'
  output: string | null
  state: string
  approved: number
  agent_id: string
  source_run: string | null
}
type Status = {
  spendCap:number
  tokenCap:number
  jobs: Job[]
  team: { id: string; name: string; role: string }[]
  revision: number
}
export type TeamWorkAction = 'spec' | 'prototype' | 'review'

export function TeamWork({
  room,
  agentNames,
  modalRequest,
  onOpenModal,
  onCloseModal,
}: {
  room: DesignRoomView
  agentNames?: Record<string, string>
  modalRequest?: { action: TeamWorkAction; source?: string; nonce: number } | null
  onOpenModal?: (action: TeamWorkAction, source?: string) => void
  onCloseModal?: () => void
}) {
  const [data, setData] = useState<Status>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [authRequired, setAuthRequired] = useState(false)
  const [selectedAction, setSelectedAction] = useState<TeamWorkAction>('spec')
  const [selectedSource, setSelectedSource] = useState('')
  const [selectedBinding, setSelectedBinding] = useState('')
  const [controller] = useState(() => new AbortController())

  const approvedSpecs =
    data?.jobs.filter((j) => j.stage === 'spec' && j.approved && j.output) ?? []
  const completedPrototypes =
    data?.jobs.filter((j) => j.stage === 'prototype' && j.output) ?? []

  function pickPreferredBinding(
    action: TeamWorkAction,
    teamMembers: Status['team'],
  ): string {
    const preferredRoles =
      action === 'spec'
        ? ['architect', 'manager']
        : action === 'review'
          ? ['qa', 'security', 'research']
          : ['backend', 'ui']
    return (
      teamMembers.find((t) => preferredRoles.includes(t.role))?.id ??
      teamMembers[0]?.id ??
      ''
    )
  }

  function resolveAgentLabel(agentId: string): string {
    return agentNames?.[agentId] ?? agentId
  }

  async function update(command?: Record<string, unknown>): Promise<boolean> {
    setBusy(true)
    setError('')
    setAuthRequired(false)
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(15000),
    ])
    const base = { projectId: room.projectId, roomId: room.id }
    try {
      if (command)
        await team({ ...base, ...command, revision: data?.revision }, signal)
      const status = await team({ ...base, action: 'status' }, signal)
      if (!Array.isArray(status.jobs) || !Array.isArray(status.team))
        throw new Error('Invalid team response.')
      setData(status)
      return true
    } catch (err) {
      setAuthRequired(isAuthError(err))
      setError(message(err))
      if (!command) setData(undefined)
      return false
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void update()
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (!modalRequest) return
    const nextAction = modalRequest.action
    setSelectedAction(nextAction)
    setError('')
    const matchingSources =
      nextAction === 'prototype'
        ? approvedSpecs
        : nextAction === 'review'
          ? completedPrototypes
          : []
    setSelectedSource(
      modalRequest.source ?? matchingSources[matchingSources.length - 1]?.run_id ?? '',
    )
    if (data?.team.length) {
      setSelectedBinding(pickPreferredBinding(nextAction, data.team))
    }
  }, [modalRequest?.nonce])
  useEffect(() => {
    if (!modalRequest || !data?.team.length) return
    if (!data.team.some((t) => t.id === selectedBinding)) {
      setSelectedBinding(pickPreferredBinding(selectedAction, data.team))
    }
  }, [data?.team, modalRequest, selectedAction, selectedBinding])
  const pending = data?.jobs.some((j) =>
    ['queued', 'running', 'reconciling', 'waiting'].includes(j.state),
  )
  useEffect(() => {
    if (!pending || busy) return
    const timer = setTimeout(() => void update(), 5000)
    return () => clearTimeout(timer)
  }, [pending, busy, data])

  const sourceOptions =
    selectedAction === 'prototype'
      ? approvedSpecs
      : selectedAction === 'review'
        ? completedPrototypes
        : []

  const modalTitle =
    selectedAction === 'spec'
      ? 'Draft spec'
      : selectedAction === 'prototype'
        ? 'Build prototype'
        : 'Request independent review'

  return (
    <section className="rooms-card workflow" aria-label="Team work status">
      <div className="rooms-line spread">
        <h3>
          Team work
          <HelpTip
            label="Spec approval help"
            content="Specs must be reviewed and approved before a prototype patch can be generated. Reviews require a different agent from the prototype author."
          />
        </h3>
        <button className="btn" disabled={busy} onClick={() => void update()}>
          Refresh work
        </button>
      </div>
      <p className="muted">
        Inspect specs, patches, and independent reviews produced for this room.
        No code is executed or pushed automatically.
      </p>
      {error && !modalRequest && <p role="alert">{error}</p>}
      {authRequired && !modalRequest && (
        <OwnerAuthPrompt
          title="Sign in to manage team work"
          onSignedIn={() => {
            setAuthRequired(false)
            setError('')
            void update()
          }}
        />
      )}
      {data && !data.team.length && (
        <p className="muted">
          Assign sandbox agents in Meet your team and check live run settings
          before drafting specs.
        </p>
      )}
      {data && data.jobs.length === 0 && data.team.length > 0 && (
        <p className="muted">
          No team work drafted yet. Click <strong>Draft spec</strong> at the top
          of this room to begin.
        </p>
      )}
      {data?.jobs.map((job, i) => (
        <article key={job.run_id}>
          <div className="rooms-line spread">
            <strong>
              #{i + 1} · {humanizeLabel(job.stage)} · {humanizeLabel(job.state)}
              {job.approved ? ' · Approved for prototype' : ''}
            </strong>
            <span className="muted">
              {resolveAgentLabel(job.agent_id)}
              {job.source_run &&
                ' · Based on #' +
                  (data.jobs.findIndex((x) => x.run_id === job.source_run) + 1)}
            </span>
          </div>
          {job.state === 'completed' && !job.output && (
            <p role="alert">
              No usable output. The answer may have been empty, truncated or
              filtered. Check Runs and retry.
            </p>
          )}
          {job.output && (
            <>
              <pre>{job.output}</pre>
              <div className="work-row">
                <a
                  download={
                    job.run_id + (job.stage === 'prototype' ? '.patch' : '.md')
                  }
                  href={
                    'data:text/plain;charset=utf-8,' +
                    encodeURIComponent(job.output)
                  }
                >
                  Download {job.stage}
                </a>
                {job.stage === 'spec' &&
                  (job.approved ? (
                    onOpenModal && (
                      <button
                        type="button"
                        className="btn primary"
                        disabled={busy || pending}
                        onClick={() => onOpenModal('prototype', job.run_id)}
                      >
                        Build prototype
                      </button>
                    )
                  ) : (
                    <span className="rooms-line">
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() =>
                          void update({ action: 'approve', source: job.run_id })
                        }
                      >
                        Approve spec for prototype
                      </button>
                      <HelpTip
                        label="About spec approval"
                        content="Approving a spec unlocks prototype generation from this exact document. It never merges code or approves a pull request."
                      />
                    </span>
                  ))}
                {job.stage === 'prototype' && onOpenModal && (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || pending}
                    onClick={() => onOpenModal('review', job.run_id)}
                  >
                    Request independent review
                  </button>
                )}
              </div>
            </>
          )}
        </article>
      ))}
      {modalRequest && onCloseModal && (
        <Dialog title={modalTitle} close={onCloseModal}>
          <div className="workflow" style={{ marginBlock: 0 }}>
            {!data ? (
              <p className="muted">Loading team roster and limits…</p>
            ) : !data.team.length ? (
              <p role="alert">
                No sandbox team members are assigned to this project yet. Add
                agents in Meet your team first.
              </p>
            ) : (
              <form
                style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}
                onSubmit={async (e) => {
                  e.preventDefault()
                  const f = new FormData(e.currentTarget)
                  const ok = await update({
                    action: selectedAction,
                    source:
                      selectedAction === 'spec'
                        ? undefined
                        : String(f.get('source') ?? selectedSource),
                    binding: String(f.get('binding') ?? selectedBinding),
                    tokens: data.tokenCap > 0 ? Number(f.get('tokens')) : 0,
                    spend: data.spendCap > 0 ? Number(f.get('spend')) : 0,
                    key: crypto.randomUUID(),
                  })
                  if (ok) onCloseModal()
                }}
              >
                <label>
                  <span>Work kind</span>
                  <select
                    name="action"
                    value={selectedAction}
                    onChange={(e) => {
                      const next = e.target.value as TeamWorkAction
                      setSelectedAction(next)
                      setSelectedBinding(pickPreferredBinding(next, data.team))
                      const nextSources =
                        next === 'prototype'
                          ? approvedSpecs
                          : next === 'review'
                            ? completedPrototypes
                            : []
                      setSelectedSource(
                        nextSources[nextSources.length - 1]?.run_id ?? '',
                      )
                    }}
                  >
                    <option value="spec">Draft spec</option>
                    <option
                      value="prototype"
                      disabled={approvedSpecs.length === 0}
                    >
                      Build prototype
                      {approvedSpecs.length === 0 ? ' (approve a spec first)' : ''}
                    </option>
                    <option
                      value="review"
                      disabled={completedPrototypes.length === 0}
                    >
                      Request independent review
                      {completedPrototypes.length === 0
                        ? ' (build a prototype first)'
                        : ''}
                    </option>
                  </select>
                  <small className="field-hint">
                    Choose whether to draft a spec, generate a patch from an
                    approved spec, or run an independent review.
                  </small>
                </label>

                {selectedAction !== 'spec' && (
                  <label>
                    <span>
                      {selectedAction === 'prototype'
                        ? 'Approved spec'
                        : 'Prototype to review'}
                    </span>
                    <select
                      name="source"
                      value={selectedSource}
                      required
                      onChange={(e) => setSelectedSource(e.target.value)}
                    >
                      {sourceOptions.map((item) => {
                        const idx =
                          data.jobs.findIndex((j) => j.run_id === item.run_id) +
                          1
                        return (
                          <option key={item.run_id} value={item.run_id}>
                            #{idx} · {humanizeLabel(item.stage)} ·{' '}
                            {resolveAgentLabel(item.agent_id)}
                          </option>
                        )
                      })}
                    </select>
                    <small className="field-hint">
                      Prior artifact passed as context into this run.
                    </small>
                  </label>
                )}

                <label>
                  <span>Assignee</span>
                  <select
                    name="binding"
                    value={selectedBinding}
                    required
                    onChange={(e) => setSelectedBinding(e.target.value)}
                  >
                    {data.team.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} · {humanizeLabel(t.role)}
                      </option>
                    ))}
                  </select>
                  <small className="field-hint">
                    {selectedAction === 'review'
                      ? 'Pick a different agent than the prototype author for independent review.'
                      : 'Assigned sandbox agent that will draft this artifact.'}
                  </small>
                </label>

                <div className="work-row">
                  {data.spendCap > 0 && (
                    <label>
                      <span>
                        Reserve USD{' '}
                        <HelpTip
                          label="Spend reservation"
                          content="Amount reserved from the project spend cap for this run. If project cap is 0, no spend cap is enforced."
                        />
                      </span>
                      <input
                        name="spend"
                        type="number"
                        required
                        min="0.01"
                        step="0.01"
                        defaultValue={Math.min(data.spendCap, 1)}
                      />
                      <small className="field-hint">
                        Up to ${data.spendCap.toFixed(2)} project cap.
                      </small>
                    </label>
                  )}
                  {data.tokenCap > 0 && (
                    <label>
                      <span>
                        Reserve tokens{' '}
                        <HelpTip
                          label="Token reservation"
                          content="Tokens reserved from the project token cap for this run. If project cap is 0, no token cap is enforced."
                        />
                      </span>
                      <input
                        name="tokens"
                        type="number"
                        required
                        min="1"
                        defaultValue={Math.min(data.tokenCap, 10000)}
                      />
                      <small className="field-hint">
                        Up to {data.tokenCap.toLocaleString('en-US')} tokens.
                      </small>
                    </label>
                  )}
                </div>

                {error && <p role="alert">{error}</p>}
                {authRequired && (
                  <OwnerAuthPrompt
                    title="Sign in to dispatch team work"
                    onSignedIn={() => {
                      setAuthRequired(false)
                      setError('')
                      void update()
                    }}
                  />
                )}
                <div className="work-row">
                  <button
                    className="btn btn-cta"
                    disabled={busy || pending}
                  >
                    {busy ? 'Dispatching…' : modalTitle}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={onCloseModal}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        </Dialog>
      )}
    </section>
  )
}
