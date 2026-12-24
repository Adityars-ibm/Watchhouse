import {
  onboardingClient,
  SetupError,
  type ArchivedProject,
} from '../onboarding/client.ts'
import { ProjectActionsModal } from '../onboarding/ProjectActionsModal.tsx'
import {
  ProjectHome,
  Setup,
  Welcome,
  type Entry,
  type Destination,
} from '../onboarding/Setup.tsx'
import type {
  Portfolio,
  RuntimeProvider,
} from '../../contracts/onboarding-v1.ts'
import { useRef, useEffect, useState, type ReactNode, type Ref } from 'react'
import { useInsideShell } from '../ui/AppHeader.tsx'
import { HelpTip } from '../ui/HelpTip.tsx'
import { OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Clock3,
  Eye,
  FlaskConical,
  FolderKanban,
  LayoutGrid,
  Radio,
  Server,
  Terminal,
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
import {
  assignLoungeSpots,
  Dialog,
  OfficeFloor,
  Pixel,
  rooms,
} from './presentation.tsx'

const modes = {
  live: 'Live office',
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
type FloorFeedItem = {
  id: string
  at: string
  agentId: string
  agentName: string
  text: string
  tone: 'running' | 'blocked' | 'idle' | 'stale'
}

export function Observer({
  mode,
  source,
  project: controlled,
  onProject,
  visit,
}: {
  project?: string
  onProject?: (id: string) => void
  visit: (d: Destination, id?: string) => void
  mode: 'live' | 'fixture'
  source: ReactNode
}) {
  const [scenario, setScenario] = useState<Scenario>('Default')
  const [state, update] = useState<OfficeState>(() =>
    mode === 'live' ? { status: 'loading', receipt: null } : preview('Default'),
  )
  const [now, clock] = useState(Date.now)
  const [localProject, localFilter] = useState('')
  const project = controlled ?? localProject
  const filter = controlled === undefined ? localFilter : onProject!
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null)
  const [setup, setSetup] = useState<Entry | null>(null)
  const [attach, setAttach] = useState(false)
  const [generation, refresh] = useState(0)
  const [portfolioFailed, setFailed] = useState(false)
  const picker = useRef<HTMLSelectElement>(null)
  const pending = useRef('')
  const revoked = useRef(false)
  const officeClientRef = useRef<ReturnType<typeof createOfficeClient> | null>(
    null,
  )
  const insideShell = useInsideShell()
  const [selection, select] = useState<Selection>(null)
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const [runtimeBusy, setRuntimeBusy] = useState(false)
  const [runtimeError, setRuntimeError] = useState('')
  const [manageOpen, setManageOpen] = useState(false)
  const [archivedProjects, setArchivedProjects] = useState<ArchivedProject[]>([])
  const [archivedGeneration, setArchivedGeneration] = useState(0)
  const [restoreBusyId, setRestoreBusyId] = useState('')
  const [archivedError, setArchivedError] = useState('')
  const [floorFeed, setFloorFeed] = useState<FloorFeedItem[]>([])
  const prevLocationsRef = useRef<Map<string, string>>(new Map())
  useEffect(() => {
    const timer = setInterval(() => clock(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (mode !== 'live') return
    revoked.current = false
    const client = createOfficeClient({
      onChange: (next) => {
        if (next.status === 'denied') deny()
        else if (!revoked.current) update(next)
      },
    })
    officeClientRef.current = client
    const changed = () => client.setVisible(!document.hidden)
    document.addEventListener('visibilitychange', changed)
    client.start(!document.hidden)
    return () => {
      document.removeEventListener('visibilitychange', changed)
      officeClientRef.current = null
      client.stop()
    }
  }, [mode, sessionEpoch])
  const { receipt, status } = state
  function deny() {
    revoked.current = true
    pending.current = ''
    setPortfolio(null)
    setSetup(null)
    setManageOpen(false)
    setArchivedProjects([])
    setRestoreBusyId('')
    setArchivedError('')
    setRuntimeBusy(false)
    setRuntimeError('')
    filter('')
    select(null)
    prevLocationsRef.current.clear()
    setFloorFeed([])
    update({ status: 'denied', receipt: null })
  }
  useEffect(() => {
    if (mode !== 'live' || status === 'denied' || status === 'loading') return
    const controller = new AbortController()
    onboardingClient(controller.signal)
      .portfolio()
      .then((data) => {
        if (controller.signal.aborted || revoked.current) return
        setPortfolio(data)
        setFailed(false)
        if (
          pending.current &&
          data.projects.some((p) => p.id === pending.current)
        ) {
          filter(pending.current)
          pending.current = ''
          requestAnimationFrame(() => picker.current?.focus())
        }
      })
      .catch((error) => {
        if (controller.signal.aborted || revoked.current) return
        if (
          error instanceof SetupError &&
          (error.status === 401 || error.status === 403)
        ) {
          deny()
          return
        }
        setFailed(true)
      })
    return () => controller.abort()
  }, [mode, status, generation, receipt?.receivedAtMs])
  useEffect(() => {
    if (
      mode !== 'live' ||
      project ||
      status === 'denied' ||
      status === 'loading'
    )
      return
    const controller = new AbortController()
    onboardingClient(controller.signal)
      .listArchivedProjects()
      .then((data) => {
        if (controller.signal.aborted || revoked.current) return
        setArchivedProjects(data.projects)
        setArchivedError('')
      })
      .catch((error) => {
        if (controller.signal.aborted || revoked.current) return
        if (
          error instanceof SetupError &&
          (error.status === 401 || error.status === 403)
        ) {
          deny()
          return
        }
        // Gracefully ignore 404/unsupported servers and transient errors.
        setArchivedProjects([])
      })
    return () => controller.abort()
  }, [mode, status, project, generation, archivedGeneration])
  const observed = receipt?.snapshot.projects ?? []
  const homes = portfolio?.projects ?? []
  const available = [
    ...observed,
    ...homes.filter((p) => !observed.some((o) => o.id === p.id)),
  ]
  const home = homes.find((p) => p.id === project)
  function open(entry: Entry, existing = false) {
    setAttach(existing)
    setSetup(entry)
  }
  function reload() {
    refresh((n) => n + 1)
  }
  function finish(id?: string) {
    if (id) pending.current = id
    setSetup(null)
    reload()
    window.dispatchEvent(new CustomEvent('watchhouse:portfolio-changed'))
    if (mode === 'live' && !document.hidden && officeClientRef.current) {
      officeClientRef.current.setVisible(false)
      officeClientRef.current.setVisible(true)
    }
    if (!id) requestAnimationFrame(() => picker.current?.focus())
  }
  function handleProjectLifecycleDone() {
    setManageOpen(false)
    pending.current = ''
    select(null)
    filter('')
    reload()
    setArchivedGeneration((n) => n + 1)
    window.dispatchEvent(new CustomEvent('watchhouse:portfolio-changed'))
    if (mode === 'live' && !document.hidden && officeClientRef.current) {
      officeClientRef.current.setVisible(false)
      officeClientRef.current.setVisible(true)
    }
    requestAnimationFrame(() => picker.current?.focus())
  }
  async function handleRestoreProject(projectId: string) {
    if (restoreBusyId) return
    setRestoreBusyId(projectId)
    setArchivedError('')
    try {
      await onboardingClient(AbortSignal.timeout(15000)).restoreProject(
        projectId,
      )
      if (revoked.current) return
      setArchivedProjects((prev) => prev.filter((p) => p.id !== projectId))
      reload()
      setArchivedGeneration((n) => n + 1)
      window.dispatchEvent(new CustomEvent('watchhouse:portfolio-changed'))
      if (mode === 'live' && !document.hidden && officeClientRef.current) {
        officeClientRef.current.setVisible(false)
        officeClientRef.current.setVisible(true)
      }
    } catch (error) {
      if (revoked.current) return
      if (
        error instanceof SetupError &&
        (error.status === 401 || error.status === 403)
      ) {
        deny()
        return
      }
      setArchivedError(
        error instanceof SetupError
          ? error.message
          : 'Unable to restore project. Try again.',
      )
    } finally {
      setRestoreBusyId('')
    }
  }
  async function handleSelectRuntime(provider: RuntimeProvider) {
    if (runtimeBusy || !portfolio || portfolio.runtime.provider === provider)
      return
    setRuntimeBusy(true)
    setRuntimeError('')
    try {
      const result = await onboardingClient(
        AbortSignal.timeout(15000),
      ).setRuntime(provider)
      if (revoked.current) return
      setPortfolio((current) =>
        current ? { ...current, runtime: result.runtime } : current,
      )
      reload()
      if (mode === 'live' && !document.hidden && officeClientRef.current) {
        officeClientRef.current.setVisible(false)
        officeClientRef.current.setVisible(true)
      }
    } catch (error) {
      if (revoked.current) return
      if (
        error instanceof SetupError &&
        (error.status === 401 || error.status === 403)
      ) {
        deny()
        return
      }
      setRuntimeError(
        error instanceof SetupError
          ? error.message
          : 'Unable to switch runtime provider.',
      )
    } finally {
      setRuntimeBusy(false)
    }
  }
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
  // Reconcile selections outside render. Never carry a removed ID into a later receipt.
  const shouldResetProject = Boolean(
    project && !current && (portfolio || mode === 'fixture'),
  )
  const shouldResetSelection = Boolean(
    selection && (!receipt || (selection.kind === 'profile' && !inspected)),
  )
  useEffect(() => {
    if (shouldResetProject) {
      setManageOpen(false)
      filter('')
      select(null)
    } else if (shouldResetSelection) {
      select(null)
    }
  }, [shouldResetProject, shouldResetSelection])

  const inspect = (id: string) => select({ kind: 'profile', id })
  const close = () => select(null)
  const onFloor = profiles.filter((p) => p.room !== null)
  const unlocated = profiles.filter((p) => p.room === null)
  const loungeMap = assignLoungeSpots(
    unlocated.map((p) => ({ id: p.profileId, name: p.name })),
  )
  const floorAgents = profiles.map((p) => {
    const spot = p.room === null ? loungeMap.get(p.profileId) : undefined
    const state = p.primary?.run.state ?? 'idle'
    const loungeDesc = spot
      ? spot.talkingWith.length > 0
        ? `Chatting on ${spot.label} with ${spot.talkingWith.join(', ')}`
        : spot.seated
          ? `Seated on ${spot.label}`
          : `At ${spot.label}`
      : 'Standby'
    return {
      id: p.profileId,
      name: p.name,
      look: look(p),
      room: roomIndex(p.room),
      title: p.room === null ? loungeDesc : summary(p),
      dot: isStale(p) ? 'stale' : p.room === null ? 'idle' : state,
      stale: isStale(p),
      state,
      task: p.primary?.run.task ?? null,
    }
  })

  useEffect(() => {
    prevLocationsRef.current.clear()
    setFloorFeed([])
  }, [project, mode])

  const locationSignature = profiles
    .map((p) => {
      const spot = p.room === null ? loungeMap.get(p.profileId) : undefined
      const state = p.primary?.run.state ?? 'idle'
      const task = p.primary?.run.task ?? ''
      return `${p.profileId}|${p.room ?? 'lounge'}|${spot?.label ?? ''}|${spot?.talkingWith.join(',') ?? ''}|${state}|${task}|${isStale(p) ? 's' : 'f'}`
    })
    .join(';')

  useEffect(() => {
    if (!profiles.length) return
    const prev = prevLocationsRef.current
    const updates: FloorFeedItem[] = []
    const at = new Date().toISOString()
    for (const p of profiles) {
      const spot = p.room === null ? loungeMap.get(p.profileId) : undefined
      const state = p.primary?.run.state ?? 'idle'
      const stale = isStale(p)
      let text: string
      let tone: FloorFeedItem['tone']
      if (p.room !== null) {
        const roomName = place(p.room)
        if (state === 'blocked') {
          text = `Blocked in ${roomName}${p.primary?.run.blocker ? ` · ${p.primary.run.blocker}` : ''}`
          tone = 'blocked'
        } else {
          text = `Working in ${roomName}${p.primary?.run.task ? ` · ${p.primary.run.task}` : ''}`
          tone = stale ? 'stale' : 'running'
        }
      } else if (spot && spot.talkingWith.length > 0) {
        text = `Chatting on ${spot.label} with ${spot.talkingWith.join(', ')}`
        tone = stale ? 'stale' : 'idle'
      } else if (spot && spot.seated) {
        text = `Seated on ${spot.label}`
        tone = stale ? 'stale' : 'idle'
      } else if (spot) {
        text = `At ${spot.label}`
        tone = stale ? 'stale' : 'idle'
      } else {
        text = 'On standby'
        tone = stale ? 'stale' : 'idle'
      }
      const key = `${text}|${tone}`
      if (prev.get(p.profileId) !== key) {
        prev.set(p.profileId, key)
        updates.push({
          id: `${p.profileId}-${Date.now()}-${updates.length}`,
          at,
          agentId: p.profileId,
          agentName: p.name,
          text,
          tone,
        })
      }
    }
    if (updates.length > 0) {
      setFloorFeed((existing) => [...updates, ...existing].slice(0, 12))
    }
  }, [locationSignature])
  const autonomyLevels = ['Observe', 'Suggest', 'Develop', 'Deliver', 'Operate']
  const autonomyPill = home
    ? `${autonomyLevels[home.level] ?? 'Observe'} · L${home.level}`
    : 'Portfolio'
  const runtimePill = portfolio
    ? portfolio.runtime.provider === 'bob'
      ? 'Bob Shell (Local)'
      : portfolio.observing
        ? 'Remote server (DAM)'
        : 'DAM · Disconnected'
    : null
  const showLegacyHeader = !insideShell || mode === 'fixture'
  return (
    <>
      {showLegacyHeader && (
        <header className="observer-head">
          {!insideShell && (
            <>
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
                    ref={picker}
                    aria-label="Select project"
                    value={project}
                    onChange={(e) => {
                      close()
                      if (e.target.selectedOptions[0]?.hasAttribute('data-add')) {
                        open('choose')
                        return
                      }
                      filter(e.target.value)
                    }}
                  >
                    <option value="">Portfolio</option>
                    {available.map((p) => (
                      <option value={p.id} key={p.id}>
                        {p.name}
                      </option>
                    ))}
                    {portfolio && (
                      <option value="__add__" data-add="">
                        ＋ Add project
                      </option>
                    )}
                  </select>
                </div>
              )}
            </>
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
      )}
      <main className="observer">
        <div className="row spread overview office-overview">
          <div className="row office-overview-meta">
            <h1>{mode === 'live' ? 'Live office' : 'Office preview'}</h1>
            <span className="count office-pill">
              <Eye />
              {autonomyPill}
              <HelpTip
                label="Autonomy levels"
                content="L0 Observe (read-only) · L1 Suggest (plans on demand) · L2 Develop (changes for human merge) · L3 Deliver (approved low-risk changes) · L4 Operate (scheduled workflows). Shows Portfolio when viewing all projects."
              />
            </span>
            {runtimePill && portfolio && (
              <span
                className={
                  'count office-pill office-runtime-pill' +
                  (portfolio.runtime.provider === 'bob' || portfolio.observing
                    ? ' is-ready'
                    : ' is-warn')
                }
              >
                {portfolio.runtime.provider === 'bob' ? (
                  <Terminal />
                ) : (
                  <Server />
                )}
                {runtimePill}
              </span>
            )}
            {portfolio && available.length > 0 && (
              <button className="btn" onClick={() => open('choose')}>
                Add project
              </button>
            )}
            {portfolio && home && (
              <button className="btn" onClick={() => setManageOpen(true)}>
                Manage / Remove
              </button>
            )}
          </div>
          {view && (
            <div className="row totals">
              <span>
                <Users />
                {count(profiles.length, 'profile')}
              </span>
              <span>
                <Activity />
                {count(view.runCount, 'active run')}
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
            {mode === 'live' ? (
              <OwnerAuthPrompt
                title="Sign in to view live office"
                description="Enter your local owner secret to see your portfolio, watch live agents, or add a project."
                onSignedIn={() => setSessionEpoch((n) => n + 1)}
              />
            ) : (
              <p role="alert" className="notice row">
                <ShieldAlert />
                Preview access is unavailable.
              </p>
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
        {mode === 'live' && portfolioFailed && (
          <div role="alert" className="notice row">
            Portfolio unavailable.{' '}
            <button className="btn" onClick={reload}>
              Retry
            </button>
          </div>
        )}
        {mode === 'live' && runtimeError && (
          <div role="alert" className="notice row">
            {runtimeError}
          </div>
        )}
        {portfolio &&
          !portfolioFailed &&
          status === 'connected' &&
          !available.length && (
            <Welcome
              open={open}
              connected={!!portfolio.repositories.length}
              runtime={portfolio.runtime}
              onSelectRuntime={handleSelectRuntime}
              runtimeBusy={runtimeBusy}
            />
          )}
        {portfolio && home && (
          <ProjectHome
            home={home}
            observing={portfolio.observing}
            runtime={portfolio.runtime}
            onSelectRuntime={handleSelectRuntime}
            runtimeBusy={runtimeBusy}
            open={(entry) => open(entry, true)}
            visit={visit}
          />
        )}
        {portfolio && !project && homes.length > 0 && (
          <div className="intake intake-home">
            <h2>Your projects</h2>
            <div className="intake-actions">
              {homes.map((p) => (
                <button key={p.id} className="btn" onClick={() => filter(p.id)}>
                  {p.name}
                </button>
              ))}
            </div>
          </div>
        )}
        {mode === 'live' &&
          !project &&
          status !== 'denied' &&
          archivedProjects.length > 0 && (
            <details className="intake intake-archived">
              <summary>Archived projects ({archivedProjects.length})</summary>
              {archivedError && (
                <p role="alert" className="intake-archived-error">
                  {archivedError}
                </p>
              )}
              <ul className="intake-archived-list">
                {archivedProjects.map((p) => (
                  <li key={p.id} className="intake-archived-row">
                    <div className="intake-archived-meta">
                      <b>{p.name}</b>
                      <small>
                        Archived <Timestamp value={p.archivedAt} />
                      </small>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      disabled={restoreBusyId !== ''}
                      onClick={() => handleRestoreProject(p.id)}
                    >
                      {restoreBusyId === p.id ? 'Restoring…' : 'Restore'}
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        {manageOpen && portfolio && home && (
          <ProjectActionsModal
            project={{ id: home.id, name: home.name }}
            close={() => setManageOpen(false)}
            onDone={handleProjectLifecycleDone}
            denied={deny}
          />
        )}
        {setup && portfolio && (!attach || home) && (
          <Setup
            entry={setup}
            home={attach ? home : undefined}
            data={portfolio}
            close={() => finish()}
            saved={finish}
            denied={deny}
            visit={visit}
            refresh={reload}
            onSelectRuntime={handleSelectRuntime}
            runtimeBusy={runtimeBusy}
          />
        )}
        {view &&
          (!view.projects.length ? (
            mode === 'live' ? (
              home ? (
                <p className="notice row" role="status">
                  <Eye />
                  {home.name} is in Observe mode with no observed agents yet.
                </p>
              ) : available.length > 0 ? (
                <p className="notice row" role="status">
                  <Eye />
                  No observed agents to display yet.
                </p>
              ) : null
            ) : (
              <p className="notice row" role="status">
                <FolderKanban />
                No projects to display.
              </p>
            )
          ) : (
            <div className="office-control-panels">
              <section
                className={'office-floor-live' + (offline ? ' stopped' : '')}
                aria-label="Live office floor"
              >
                <div className="office-floor-header">
                  <span className="office-live-badge">
                    <span className="office-live-dot" aria-hidden="true" />
                    <span>Live office floor</span>
                  </span>
                  <div className="office-floor-counts">
                    <span className="office-floor-chip">
                      {onFloor.length} working
                    </span>
                    <span className="office-floor-chip">
                      {unlocated.length} lounging
                    </span>
                  </div>
                </div>
                <div className="office-floor-layout">
                  <div className="office-floor-canvas-wrap">
                    <OfficeFloor
                      agents={floorAgents}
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
                            <i className="dot idle" />
                            Lounging
                          </span>
                          <span>
                            <i className="dot stale" />
                            Stale
                          </span>
                        </span>
                      }
                    />
                  </div>
                  <aside className="office-floor-feed" aria-label="Live floor feed">
                    <div className="office-feed-section">
                      <h3>
                        <Radio aria-hidden="true" />
                        On the floor now
                      </h3>
                      {profiles.length === 0 ? (
                        <p className="empty">No agents on the floor yet.</p>
                      ) : (
                        <div className="office-feed-list">
                          {floorAgents.map((agent) => {
                            const profile = profiles.find(
                              (pr) => pr.profileId === agent.id,
                            )!
                            return (
                              <button
                                key={agent.id}
                                type="button"
                                className="office-feed-row"
                                onClick={() => inspect(agent.id)}
                              >
                                <span className="office-feed-avatar">
                                  <Pixel look={look(profile)} />
                                </span>
                                <span className="office-feed-meta">
                                  <span className="office-feed-top">
                                    <b>{agent.name}</b>
                                    <i
                                      className={'dot ' + agent.dot}
                                      aria-hidden="true"
                                    />
                                  </span>
                                  <small>{agent.title}</small>
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                    {floorFeed.length > 0 && (
                      <div className="office-feed-section">
                        <h3>
                          <Activity aria-hidden="true" />
                          Live activity
                        </h3>
                        <ul className="office-feed-events">
                          {floorFeed.map((item) => (
                            <li key={item.id} className="office-feed-event">
                              <i
                                className={'dot ' + item.tone}
                                aria-hidden="true"
                              />
                              <span className="office-feed-event-text">
                                <b>{item.agentName}</b> — {item.text}
                              </span>
                              <small>
                                <Timestamp value={item.at} />
                              </small>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </aside>
                </div>
              </section>
              {home ? (
                <details className="office-secondary-details">
                  <summary className="office-secondary-summary">
                    <span>
                      <Users size={14} aria-hidden="true" /> Roster &amp; project
                      status
                    </span>
                    <span className="office-floor-chip">
                      {profiles.length} {profiles.length === 1 ? 'agent' : 'agents'}
                    </span>
                  </summary>
                  <div className="office-panels-grid office-secondary-body">
                    <section className="office-panel">
                      <h2>
                        <Users />
                        Live roster <small>{profiles.length}</small>
                      </h2>
                      <Roster list={onFloor} inspect={inspect} />
                      {!!unlocated.length && (
                        <h3>
                          <Clock3 />
                          Lounging · {unlocated.length}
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
                </details>
              ) : (
                <div className="office-panels-grid">
                  <section className="office-panel">
                    <h2>
                      <Users />
                      Live roster <small>{profiles.length}</small>
                    </h2>
                    <Roster list={onFloor} inspect={inspect} />
                    {!!unlocated.length && (
                      <h3>
                        <Clock3 />
                        Lounging · {unlocated.length}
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
              )}
            </div>
          ))}
        {inspected && (
          <Dialog title="Profile details" close={close}>
            <Inspector profile={inspected} />
          </Dialog>
        )}
        {view && selection?.kind === 'room' && (
          <Dialog
            title={
              selection.index < 0
                ? 'Lounge & Hallway'
                : rooms[selection.index]
            }
            close={close}
          >
            <Roster
              list={
                selection.index < 0
                  ? unlocated
                  : onFloor.filter((p) => roomIndex(p.room) === selection.index)
              }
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
  const lower = value.toLowerCase()
  if (
    lower === 'ui' ||
    lower === 'qa' ||
    lower === 'api' ||
    lower === 'cli' ||
    lower === 'pr' ||
    lower === 'db'
  ) {
    return lower.toUpperCase()
  }
  return value ? value[0].toUpperCase() + value.slice(1) : ''
}
function roomIndex(room: Profile['room']) {
  return room === null ? -1 : roomIds.indexOf(room)
}
function place(room: Profile['room']) {
  return rooms[roomIndex(room)] ?? 'Standby'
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
        <span>
          {duration(p.ageMs)} ago · <Timestamp value={p.observedAt} />
        </span>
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
            {place(p.room)} · {count(p.runCount, 'active run')}
          </small>
          {p.primary && <span>{p.primary.run.task || 'Active run'}</span>}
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
            {count(p.runCount, 'active run')}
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
          {!a.runs.length && <p>Idle · Standby · No observed runs</p>}
          {a.runs.map((run) => (
            <div key={run.key} className="run">
              <div className="row spread">
                <b>{run.task || 'Active run'}</b>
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
