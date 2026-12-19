import { useEffect, useState, type ReactNode, type Ref } from 'react'
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Clock3,
  Eye,
  FlaskConical,
  FolderKanban,
  LayoutGrid,
  MapPinOff,
  Radio,
  Users,
  WifiOff,
  ShieldAlert,
} from 'lucide-react'
import {
  fixture,
  recovery,
  emptyFixture,
  edgeCasesFixture,
} from '../../contracts/fixtures.ts'
import { createOfficeClient, type OfficeState } from './client.ts'
import {
  isOfficeSnapshot,
  projectOffice,
  roomIds,
  type Profile,
  type Observation,
} from './projection.ts'
import { Dialog, OfficeFloor, Pixel, rooms } from './presentation.tsx'

const modes = {
  live: 'Live read-only',
  fixture: 'Fixture preview',
}
export type Mode = keyof typeof modes
const scenarios = {
  Default: fixture,
  Recovery: recovery,
  Empty: emptyFixture,
  'Edge cases': edgeCasesFixture,
}
type Scenario = keyof typeof scenarios

export function SourceSwitcher({
  inputRef,
  mode,
  change,
}: {
  inputRef: Ref<HTMLSelectElement>
  mode: Mode
  change: (mode: Mode) => void
}) {
  const Icon = { fixture: FlaskConical, live: Radio }[mode]
  return (
    <div className={'source-switch ' + mode}>
      <Icon />
      {modes[mode]}
      <ChevronDown />
      <select
        ref={inputRef}
        aria-label="Office source"
        value={mode}
        onChange={(e) => change(e.target.value as Mode)}
      >
        {Object.entries(modes).map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
    </div>
  )
}

function preview(scenario: Scenario): OfficeState {
  const receivedAtMs = Date.now()
  const snapshot = scenarios[scenario](receivedAtMs)
  if (!isOfficeSnapshot(snapshot, 'fixture'))
    throw new Error('Invalid preview fixture')
  return { status: 'connected', receipt: { snapshot, receivedAtMs } }
}
type Selection =
  { kind: 'profile'; id: string } | { kind: 'room'; index: number } | null

export function Observer({
  mode,
  source,
}: {
  mode: 'live' | 'fixture'
  source: ReactNode
}) {
  const [scenario, setScenario] = useState<Scenario>('Default')
  const [state, update] = useState<OfficeState>(() =>
    mode === 'live' ? { status: 'loading', receipt: null } : preview('Default'),
  )
  const [now, clock] = useState(Date.now)
  const [project, filter] = useState('')
  const [selection, select] = useState<Selection>(null)
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const [authBusy, setAuthBusy] = useState(false)
  const [authError, setAuthError] = useState('')
  useEffect(() => {
    const timer = setInterval(() => clock(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (mode !== 'live') return
    const client = createOfficeClient({ onChange: update })
    const changed = () => client.setVisible(!document.hidden)
    document.addEventListener('visibilitychange', changed)
    client.start(!document.hidden)
    return () => {
      document.removeEventListener('visibilitychange', changed)
      client.stop()
    }
  }, [mode, sessionEpoch])
  const { receipt, status } = state
  const available = receipt?.snapshot.projects ?? []
  const current = available.find((p) => p.id === project)
  const offline = status === 'disconnected' || status === 'invalid'
  const view =
    receipt &&
    projectOffice(receipt.snapshot, receipt.receivedAtMs, now, project, offline)
  const profiles = view?.profiles ?? []
  const inspected =
    selection?.kind === 'profile'
      ? profiles.find((p) => p.profileId === selection.id)
      : null
  // Reconcile selections before paint. Never carry a removed ID into a later receipt.
  if (project && !current) {
    filter('')
    select(null)
  } else if (
    selection &&
    (!receipt || (selection.kind === 'profile' && !inspected))
  )
    select(null)

  const inspect = (id: string) => select({ kind: 'profile', id })
  const close = () => select(null)
  const onFloor = profiles.filter((p) => p.room !== null)
  const unlocated = profiles.filter((p) => p.room === null)
  return (
    <>
      <header className="observer-head">
        <div className="brand">
          <Pixel />
          Watchhouse
        </div>
        {source}
        {available.length > 0 && (
          <div className="project">
            <LayoutGrid />
            <span>{current?.name ?? 'Portfolio'}</span>
            <ChevronDown />
            <select
              aria-label="Select project"
              value={project}
              onChange={(e) => {
                close()
                filter(e.target.value)
              }}
            >
              <option value="">Portfolio</option>
              {available.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {mode === 'fixture' && (
          <label className="scenario">
            Scenario
            <select
              aria-label="Fixture scenario"
              value={scenario}
              onChange={(e) => {
                const next = e.target.value as Scenario
                close()
                setScenario(next)
                update(preview(next))
              }}
            >
              {Object.keys(scenarios).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        )}
      </header>
      <main className="observer">
        <div className="row spread overview">
          <div className="row">
            <h1>{mode === 'live' ? 'Live office' : 'Office preview'}</h1>
            <span className="count">
              <Eye />
              Read only
            </span>
          </div>
          {view && (
            <div className="row totals">
              <span>
                <Users />
                {count(profiles.length, 'profile')}
              </span>
              <span>
                <Activity />
                {count(view.runCount, 'run')}
              </span>
              <span className={view.blockerCount ? 'blocked' : ''}>
                <ShieldAlert />
                {view.blockerCount} blocked
              </span>
            </div>
          )}
        </div>
        {status === 'loading' && (
          <p role="status" className="notice row">
            <Radio />
            Loading live office…
          </p>
        )}
        {status === 'denied' && (
          <div className="stack">
            <p role="alert" className="notice row">
              <ShieldAlert />
              {authError ||
                'Owner session required. Enter the local owner secret to view Live read-only.'}
            </p>
            {mode === 'live' && (
              <form
                className="rc-login rc-panel"
                autoComplete="off"
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (authBusy) return
                  const input = e.currentTarget.querySelector('input')!
                  const secret = input.value
                  input.value = ''
                  if (!secret) return
                  setAuthBusy(true)
                  setAuthError('')
                  try {
                    const res = await fetch('/api/v1/auth/session', {
                      method: 'POST',
                      cache: 'no-store',
                      headers: { Authorization: 'Bearer ' + secret },
                    })
                    if (res.status === 200 || res.status === 204) {
                      setSessionEpoch((n) => n + 1)
                    } else if (res.status === 401 || res.status === 403) {
                      setAuthError(
                        'Invalid owner secret or request rejected. Try again.',
                      )
                    } else {
                      setAuthError('Unable to start owner session.')
                    }
                  } catch {
                    setAuthError('Unable to reach Watchhouse backend.')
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
            )}
          </div>
        )}
        {'retryAt' in state && (
          <div className="notice row" role="status">
            <WifiOff />
            <span>
              <b>
                {status === 'invalid'
                  ? 'Invalid office response'
                  : 'Disconnected'}
              </b>
              {receipt && ' · Showing stale observations'}. Reconnecting in{' '}
              {Math.max(0, Math.ceil((state.retryAt - now) / 1000))}s.
            </span>
          </div>
        )}
        {view &&
          (!view.projects.length ? (
            <p className="notice row" role="status">
              <FolderKanban />
              No projects to display.
            </p>
          ) : (
            <div className="office-grid">
              <div className="office-sidebar">
                <section className="office-panel">
                  <h2>
                    <Users />
                    Live roster <small>{profiles.length}</small>
                  </h2>
                  <Roster list={onFloor} inspect={inspect} />
                  {!!unlocated.length && (
                    <h3>
                      <MapPinOff />
                      Unlocated · {unlocated.length}
                    </h3>
                  )}
                  <Roster list={unlocated} inspect={inspect} />
                  {!profiles.length && (
                    <p className="empty">No visible agents.</p>
                  )}
                </section>
                <section className="office-panel">
                  <h2>
                    <Clock3 />
                    Project status
                  </h2>
                  {view.projects.map((p) => (
                    <div className="observation" key={p.id}>
                      <b>{p.name}</b>
                      <Freshness project={p} />
                    </div>
                  ))}
                </section>
              </div>
              <OfficeFloor
                agents={onFloor.map((p) => ({
                  id: p.profileId,
                  name: p.name,
                  look: look(p),
                  room: roomIndex(p.room),
                  title: summary(p),
                  dot: isStale(p) ? 'stale' : (p.primary?.run.state ?? 'gray'),
                  stale: isStale(p),
                }))}
                openAgent={inspect}
                openRoom={(index) => select({ kind: 'room', index })}
                paused={offline}
                legend={
                  <span className="legend">
                    <span>
                      <i className="dot" />
                      Running
                    </span>
                    <span>
                      <i className="dot blocked" />
                      Blocked
                    </span>
                    <span>
                      <i className="dot stale" />
                      Stale
                    </span>
                  </span>
                }
              />
            </div>
          ))}
        {inspected && (
          <Dialog title="Profile details" close={close}>
            <Inspector profile={inspected} />
          </Dialog>
        )}
        {view && selection?.kind === 'room' && (
          <Dialog title={rooms[selection.index]} close={close}>
            <Roster
              list={onFloor.filter(
                (p) => roomIndex(p.room) === selection.index,
              )}
              inspect={inspect}
              empty
            />
          </Dialog>
        )}
      </main>
    </>
  )
}

function count(n: number, word: string) {
  return n + ' ' + word + (n === 1 ? '' : 's')
}
function label(value: string) {
  return value === 'ui' || value === 'qa'
    ? value.toUpperCase()
    : value[0].toUpperCase() + value.slice(1)
}
function roomIndex(room: Profile['room']) {
  return room === null ? -1 : roomIds.indexOf(room)
}
function place(room: Profile['room']) {
  return rooms[roomIndex(room)] ?? 'Unlocated'
}
function look(p: Profile) {
  // Stable across filters and changes to display name or role.
  let value = 0
  for (const c of p.profileId) value = (value * 31 + c.charCodeAt(0)) % 11
  return value
}
function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return seconds + 's'
  if (seconds < 3600)
    return Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's'
  return (
    Math.floor(seconds / 3600) + 'h ' + (Math.floor(seconds / 60) % 60) + 'm'
  )
}

function Freshness({ project: p }: { project: Observation }) {
  if (p.status === 'forbidden')
    return (
      <>
        <span className="status blocked">Forbidden</span>
        <small>0 agents</small>
      </>
    )
  return (
    <>
      <span className={'status ' + (p.stale ? 'stale' : 'running')}>
        {p.stale ? 'Stale' : 'Fresh'}
      </span>
      {p.observedAt && p.ageMs !== null ? (
        <time dateTime={p.observedAt} title={p.observedAt}>
          {duration(p.ageMs)} ago · {p.observedAt.slice(0, 10)}{' '}
          {p.observedAt.slice(11, 19)} UTC
        </time>
      ) : (
        <small>No observation time</small>
      )}
    </>
  )
}
function isStale(p: Profile) {
  return (
    p.primary?.assignment.project.stale ??
    p.assignments.every((a) => a.project.stale)
  )
}
function summary(p: Profile) {
  return [
    place(p.room),
    label(p.primary?.run.state ?? 'idle'),
    isStale(p) ? 'Stale' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
function Portrait({ profile: p }: { profile: Profile }) {
  return (
    <span className="avatar">
      <Pixel look={look(p)} />
    </span>
  )
}

function Roster({
  list,
  inspect,
  empty = false,
}: {
  list: Profile[]
  inspect: (id: string) => void
  empty?: boolean
}) {
  if (!list.length && empty)
    return <p className="empty">No agents in this room.</p>
  return list.map((p) => {
    const state = p.primary?.run.state ?? 'idle'
    return (
      <button
        key={p.profileId}
        className="profile-row"
        onClick={() => inspect(p.profileId)}
      >
        <Portrait profile={p} />
        <span className="profile-info">
          <span className="row spread">
            <b>{p.name}</b>
            <span className={'status ' + state}>{label(state)}</span>
          </span>
          <small>
            {label(p.role) !== place(p.room) && label(p.role) + ' · '}
            {place(p.room)} · {count(p.runCount, 'run')}
          </small>
          {p.primary && <span>{p.primary.run.task || 'No title'}</span>}
          <span className="links">
            {p.assignments.length > 1 && (
              <small>{count(p.assignments.length, 'assignment')}</small>
            )}
            {p.assignments.map((a) => (
              <span
                key={a.bindingId}
                className={a.project.stale ? 'stale' : ''}
              >
                {a.project.name}
                {a.runs.length > 1 && ' · ' + a.bindingId}
                {a.project.stale ? ' · Stale' : ''}
              </span>
            ))}
          </span>
        </span>
        <ChevronRight />
      </button>
    )
  })
}

function Inspector({ profile: p }: { profile: Profile }) {
  return (
    <>
      <div className="row identity">
        <Portrait profile={p} />
        <div>
          <h2>{p.name}</h2>
          <small>
            {p.profileId} · {count(p.assignments.length, 'assignment')} ·{' '}
            {count(p.runCount, 'run')}
          </small>
        </div>
      </div>
      {p.assignments.map((a) => (
        <section className="assignment" key={a.bindingId}>
          <div className="observation">
            <b>
              {a.project.name} · {label(a.role)}
            </b>
            <Freshness project={a.project} />
          </div>
          <small>
            {a.name} · Binding {a.bindingId}
          </small>
          {!a.runs.length && <p>Idle · Unlocated · No observed runs</p>}
          {a.runs.map((run) => (
            <div key={run.key} className="run">
              <div className="row spread">
                <b>{run.task || 'No title'}</b>
                <span className={'status ' + run.state}>
                  {label(run.state)}
                </span>
              </div>
              <p>
                Run {run.id} · {place(run.room)} ·{' '}
                {run.elapsedMs === null
                  ? 'Elapsed time unavailable'
                  : duration(run.elapsedMs) + ' elapsed'}
              </p>
              <p>Last tool · {run.lastToolSummary || 'Unavailable'}</p>
              {run.state === 'blocked' && (
                <p className="blocked">Blocker · {run.blocker}</p>
              )}
            </div>
          ))}
        </section>
      ))}
    </>
  )
}
