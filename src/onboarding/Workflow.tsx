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

function InlineSessionForm({
  onAuthenticated,
  onError,
}: {
  onAuthenticated: () => void
  onError: (msg: string) => void
}) {
  const [authBusy, setAuthBusy] = useState(false)
  return (
    <form
      className="rc-login rc-panel"
      autoComplete="off"
      onSubmit={async (e) => {
        e.preventDefault()
        if (authBusy) return
        const input = e.currentTarget.querySelector('input')
        if (!input) return
        const secret = input.value
        input.value = ''
        if (!secret) return
        setAuthBusy(true)
        onError('')
        try {
          const res = await fetch('/api/v1/auth/session', {
            method: 'POST',
            cache: 'no-store',
            credentials: 'same-origin',
            redirect: 'error',
            headers: { Authorization: 'Bearer ' + secret },
          })
          if (res.status === 200 || res.status === 204) {
            onAuthenticated()
          } else if (res.status === 401 || res.status === 403) {
            onError('Invalid owner secret or request rejected. Try again.')
          } else {
            onError('Unable to start owner session.')
          }
        } catch {
          onError('Unable to reach Watchhouse backend.')
        } finally {
          setAuthBusy(false)
        }
      }}
    >
      <label>
        Owner secret
        <input
          type="password"
          autoComplete="off"
          required
          disabled={authBusy}
        />
      </label>
      <button className="btn primary" disabled={authBusy}>
        Start owner session
      </button>
    </form>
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
}: {
  projects: ResearchSnapshot['projects']
  selected: string
  refresh: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [authRequired, setAuthRequired] = useState(false)
  return (
    <details className="workflow research-section">
      <summary>New research pitch</summary>
      <form
        key={selected}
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
          if (!project) return
          setBusy(true)
          setError('')
          try {
            await createResearchClient().submitSignal(
              {
                projectId: project.id,
                projectName: project.name,
                title: get('title'),
                corroboratingSources: lines('sources'),
                assumptions: lines('assumptions'),
                counterevidence: lines('risks'),
                reversibleExperiment: get('experiment'),
                reach: Number(get('reach')),
                impact: Number(get('impact')),
                confidence: Number(get('confidence')) / 100,
                effort: Number(get('effort')),
                idempotencyKey: crypto.randomUUID(),
              },
              AbortSignal.timeout(15000),
            )
            form.reset()
            form.closest('details')?.removeAttribute('open')
            refresh()
          } catch (err) {
            setAuthRequired(isAuthError(err))
            setError(message(err))
          } finally {
            setBusy(false)
          }
        }}
      >
        <label>
          Project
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
        </label>
        <label>
          Idea
          <input required name="title" maxLength={240} />
        </label>
        <label>
          Evidence or source links, one per line
          <textarea name="sources" required maxLength={1500} />
        </label>
        <div className="work-row">
          <label>
            Assumptions
            <textarea name="assumptions" />
          </label>
          <label>
            Counterevidence or risks
            <textarea name="risks" />
          </label>
        </div>
        <label>
          Smallest reversible experiment
          <input name="experiment" required maxLength={400} />
        </label>
        <div className="work-row">
          {['reach', 'impact', 'confidence', 'effort'].map((k, i) => (
            <label key={k}>
              {['Reach', 'Impact', 'Confidence (%)', 'Effort'][i]}
              <input
                required
                name={k}
                type="number"
                defaultValue={i === 2 ? 80 : 1}
                min={i === 3 ? 0.01 : 0}
                max={i === 2 ? 100 : undefined}
                step="any"
              />
            </label>
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        <button className="btn primary" disabled={busy}>
          Save pitch
        </button>
      </form>
      {authRequired && (
        <InlineSessionForm
          onAuthenticated={() => {
            setAuthRequired(false)
            setError('')
          }}
          onError={setError}
        />
      )}
    </details>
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
        <>
          <strong>{m.participants.join(' · ')}</strong>
          {m.blockers.length ? (
            <ul>
              {m.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          ) : (
            <p>
              Two blind positions · {m.spend ? '$'+m.spend+' reserved' : 'no spend cap'} · {m.tokens ? m.tokens.toLocaleString()+' tokens reserved' : 'no token cap'} per participant.
            </p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {authRequired && (
        <InlineSessionForm
          onAuthenticated={() => {
            setAuthRequired(false)
            setError('')
          }}
          onError={setError}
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
export function TeamWork({ room }: { room: DesignRoomView }) {
  const [data, setData] = useState<Status>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [authRequired, setAuthRequired] = useState(false)
  const [controller] = useState(() => new AbortController())
  async function update(command?: Record<string, unknown>) {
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
    } catch (err) {
      setAuthRequired(isAuthError(err))
      setError(message(err))
      if (!command) setData(undefined)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void update()
    return () => controller.abort()
  }, [])
  const pending = data?.jobs.some((j) =>
    ['queued', 'running', 'reconciling', 'waiting'].includes(j.state),
  )
  useEffect(() => {
    if (!pending || busy) return
    const timer = setTimeout(() => void update(), 5000)
    return () => clearTimeout(timer)
  }, [pending, busy, data])
  function dispatch(action: string, source?: string) {
    if (!data?.team.length) return null
    const preferred = data.team.find((t) =>
      (action === 'spec'
        ? ['architect', 'manager']
        : action === 'review'
          ? ['qa', 'security', 'research']
          : ['backend', 'ui']
      ).includes(t.role),
    )
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          void update({
            action,
            source,
            binding: f.get('binding'),
            tokens: Number(f.get('tokens')),
            spend: Number(f.get('spend')),
            key: crypto.randomUUID(),
          })
        }}
      >
        <div className="work-row">
          <label>
            Team member
            <select name="binding" defaultValue={preferred?.id} required>
              {data.team.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} · {t.role}
                </option>
              ))}
            </select>
          </label>
          {data.spendCap>0 && <label>
            Reserve USD
            <input
              name="spend"
              type="number"
              required
              min="0.01"
              step="0.01"
              defaultValue={Math.min(data.spendCap,1)}
            />
          </label>}
          {data.tokenCap>0 && <label>
            Reserve tokens
            <input
              name="tokens"
              type="number"
              required
              min="1"
              defaultValue={Math.min(data.tokenCap,10000)}
            />
          </label>}
        </div>
        <button className="btn primary" disabled={busy || pending}>
          {action === 'spec'
            ? 'Draft spec'
            : action === 'prototype'
              ? 'Build prototype'
              : 'Request independent review'}
        </button>
      </form>
    )
  }
  return (
    <section className="rooms-card workflow">
      <div className="work-row">
        <h3>Team work</h3>
        <button className="btn" disabled={busy} onClick={() => void update()}>
          Refresh work
        </button>
      </div>
      <p>
        Approve a spec, generate a patch and request review. Results stay here
        for inspection. No code is executed or pushed.
      </p>
      {error && <p role="alert">{error}</p>}
      {authRequired && (
        <InlineSessionForm
          onAuthenticated={() => {
            setAuthRequired(false)
            setError('')
            void update()
          }}
          onError={setError}
        />
      )}
      {data && !data.team.length && (
        <p>
          Assign sandbox agents in Meet your team and check live run settings.
        </p>
      )}
      {dispatch('spec')}
      {data?.jobs.map((job, i) => (
        <article key={job.run_id}>
          <strong>
            {i + 1} · {job.stage} · {job.state}{' '}
            {job.approved ? '· Approved for prototype' : ''}
          </strong>
          <p>
            {job.agent_id}{' '}
            {job.source_run &&
              ' · Based on #' +
                (data.jobs.findIndex((x) => x.run_id === job.source_run) + 1)}
          </p>
          {job.state === 'completed' && !job.output && (
            <p role="alert">
              No usable output. The answer may have been empty, truncated or
              filtered. Check Runs and retry.
            </p>
          )}
          {job.output && (
            <>
              <pre>{job.output}</pre>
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
                  dispatch('prototype', job.run_id)
                ) : (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void update({ action: 'approve', source: job.run_id })
                    }
                  >
                    Approve spec for prototype
                  </button>
                ))}
              {job.stage === 'prototype' && dispatch('review', job.run_id)}
            </>
          )}
        </article>
      ))}
    </section>
  )
}
