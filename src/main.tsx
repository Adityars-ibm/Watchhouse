import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  FolderKanban,
  GitPullRequest,
  LayoutGrid,
  ListFilter,
  MessageSquare,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Sparkles,
  StepForward,
  RotateCcw,
  Users,
  X,
  Building2,
} from 'lucide-react'
import {
  colors,
  Dialog,
  OfficeFloor,
  Pixel,
  rooms,
} from './office/presentation.tsx'
import { Observer, SourceSwitcher, type Mode } from './office/Observer.tsx'
import { Registry } from './registry/Registry.tsx'
import { Runs } from './runs/Runs.tsx'
import { Memory } from './memory/Memory.tsx'
import { Inbox } from './inbox/Inbox.tsx'
import { Rooms } from './rooms/Rooms.tsx'
import { Delivery } from './delivery/Delivery.tsx'
import { Research } from './research/Research.tsx'
import {
  sample,
  stages,
  teams,
  tick,
  advance,
  isReview,
  issue,
  pr,
  owner,
  inProject,
  addIdea,
  nextSteps,
  blocked,
  requestChanges,
  addLog,
} from './model'
import type { Agent, Town, Work, Team } from './model'
import '@fontsource-variable/inter/index.css'
import './style.css'

function simulationKey() {
  try {
    if (localStorage.getItem('damtown:v1') !== null) return 'damtown:v1'
  } catch {
    // The simulation can still run in memory when storage is disabled.
  }
  return 'watchhouse:v1'
}
const key = simulationKey()
const projectColors = ['#a695ff', '#72bcff', '#f4b467', '#69dbac', '#ec94ca']
const tabs = ['Office', 'Work board', 'Reviews', 'Agents']
const icons = [Building2, FolderKanban, GitPullRequest, Users]
const flow = [
  [
    'Research',
    'You submit an idea or a researcher finds one during a scheduled scan. The researcher compares alternatives and prepares a reversible experiment.',
  ],
  [
    'Planning meeting',
    'The researcher presents in the design room. Backend, UI and review agents respond. The manager can accept, revise, defer or decline.',
  ],
  [
    'Manager issue',
    'An accepted pitch becomes an issue with a named developer, success criteria, constraints and evidence links.',
  ],
  [
    'OpenSpec PR',
    'The developer proposes requirements, scenarios, a design and tasks. Strict validation and two independent peer approvals are required before merge.',
  ],
  [
    'Prototype demo',
    'The developer builds a thin slice and presents it to the whole team. Feedback becomes tasks. A change in scope goes back through spec review.',
  ],
  [
    'Delivery PR',
    'The developer finishes the work, verifies each scenario and prepares the archive. Fresh peer approvals and green checks unlock merge.',
  ],
  [
    'Learn',
    'Verify the outcome after release. A regression opens a linked issue. Research uses the result to inform the next experiment.',
  ],
]
type Modal =
  | { kind: 'help' | 'idea' | 'project' | 'new' | 'activity' }
  | { kind: 'agent' | 'edit'; id: string }
  | { kind: 'work' | 'room'; id: number }
function Avatar({ a }: { a?: Agent }) {
  return (
    <span
      className="avatar"
      style={{ background: a ? colors[home(a)] + '25' : undefined }}
    >
      {a ? <Pixel look={a.look} /> : <Sparkles size={16} />}
    </span>
  )
}
function home(a: Agent) {
  return [0, 1, 3, 4, 5][teams.indexOf(a.team)]
}
function location(a: Agent, work: Work[]) {
  return work.some(
    (w) =>
      !w.held &&
      ((w.stage === 1 && w.researcher === a.id) ||
        (w.stage === 5 && w.developer === a.id)),
  )
    ? 2
    : home(a)
}
function assignments(a: Agent, work: Work[]) {
  return work.filter(
    (w) =>
      w.stage < 8 &&
      ((w.stage < 2 ? w.researcher : w.developer) === a.id ||
        (a.team === 'Manager' && (w.stage === 1 || w.stage === 5)) ||
        (a.team === 'Review' &&
          isReview(w) &&
          (!w.votes.length || w.votes.includes(a.id)))) &&
      inProject(a, w.project),
  )
}
function App() {
  const [panel, showPanel] = useState<
    'registry' | 'runs' | 'memory' | 'inbox' | 'rooms' | 'delivery' | 'research' | null
  >(null)
  const [mode, setMode] = useState<Mode>('simulation')
  const sourceInput = useRef<HTMLSelectElement>(null)
  const previousMode = useRef(mode)
  useLayoutEffect(() => {
    if (previousMode.current !== mode) sourceInput.current?.focus()
    previousMode.current = mode
  }, [mode])
  const [s, set] = useState<Town>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null') ?? sample()
    } catch {
      return sample()
    }
  })
  const [p, project] = useState('')
  const [tab, go] = useState(0)
  const [modal, open] = useState<Modal | null>(null)
  const [filter, setFilter] = useState('All events')
  const [query, search] = useState('')
  const [speed, pace] = useState(1)
  const [now, clock] = useState(Date.now())
  const [error, warn] = useState('')
  const [storageError, storageWarn] = useState(false)
  const [ideaProject, choose] = useState('')
  function mutate(fn: (t: Town) => void) {
    set((prev) => {
      const t = structuredClone(prev)
      fn(t)
      return t
    })
  }
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(s))
    } catch {
      storageWarn(true)
    }
  }, [s])
  useEffect(() => {
    if (panel || mode !== 'simulation') return
    const t = setInterval(() => clock(Date.now()), 3000)
    return () => clearInterval(t)
  }, [mode, panel])
  useEffect(() => {
    if (panel || mode !== 'simulation' || s.paused) return
    const t = setInterval(() => mutate(tick), 18000 / speed)
    return () => clearInterval(t)
  }, [panel, mode, speed, s.paused])
  useEffect(() => {
    warn('')
    choose(p || s.projects[0])
  }, [modal, p])
  if (panel === 'registry') return <Registry back={() => showPanel(null)} />
  if (panel === 'runs') return <Runs back={() => showPanel(null)} />
  if (panel === 'memory') return <Memory back={() => showPanel(null)} />
  if (panel === 'inbox') return <Inbox back={() => showPanel(null)} />
  if (panel === 'rooms') return <Rooms back={() => showPanel(null)} />
  if (panel === 'delivery') return <Delivery back={() => showPanel(null)} />
  if (panel === 'research') return <Research back={() => showPanel(null)} />
  const panelEntries = (
    <div className="panel-entries">
      <button
        className="btn registry-entry"
        onClick={() => showPanel('registry')}
      >
        Registry
      </button>
      <button className="btn" onClick={() => showPanel('runs')}>
        Runs
      </button>
      <button className="btn" onClick={() => showPanel('memory')}>
        Memory
      </button>
      <button className="btn" onClick={() => showPanel('inbox')}>
        Needs You
      </button>
      <button className="btn" onClick={() => showPanel('rooms')}>
        Rooms
      </button>
      <button className="btn" onClick={() => showPanel('delivery')}>
        Delivery
      </button>
      <button className="btn" onClick={() => showPanel('research')}>
        Research
      </button>
    </div>
  )
  const source = (
    <SourceSwitcher
      inputRef={sourceInput}
      mode={mode}
      change={(next) => {
        open(null)
        setMode(next)
      }}
    />
  )
  if (mode !== 'simulation')
    return (
      <Observer
        key={mode}
        mode={mode}
        source={
          <>
            {source}
            {panelEntries}
          </>
        }
      />
    )
  const agents = s.agents.filter((a) => inProject(a, p))
  const work = s.work.filter((w) => !p || w.project === p)
  const reviews = work.filter(isReview)
  const find = (id: string) => s.agents.find((a) => a.id === id)
  const close = () => open(null)
  const editWork = (w: Work, fn: (t: Town, x: Work) => void) =>
    mutate((t) => {
      const target = t.work.find((x) => x.id === w.id)
      if (target) fn(t, target)
    })
  function chip(name: string) {
    const color = projectColors[s.projects.indexOf(name) % projectColors.length]
    return (
      <span className="chip" style={{ color }}>
        <i style={{ background: color }} />
        {name}
      </span>
    )
  }
  function age(time: number) {
    const sec = Math.floor((now - time) / 1000)
    return sec < 10
      ? 'now'
      : sec < 60
        ? sec + 's'
        : sec < 3600
          ? Math.floor(sec / 60) + 'm'
          : sec < 86400
            ? Math.floor(sec / 3600) + 'h'
            : Math.floor(sec / 86400) + 'd'
  }
  const events = work
    .flatMap((w) => w.log.map((e) => ({ w, e })))
    .sort((a, b) => b.e.time - a.e.time)
    .filter(
      ({ e }) =>
        filter === 'All events' ||
        (filter === 'Reviews'
          ? [3, 7]
          : filter === 'Meetings'
            ? [1, 5]
            : [0]
        ).includes(e.stage),
    )
  function feed(all = false) {
    return (
      <div className="events">
        {events.slice(0, all ? events.length : 9).map(({ w, e }, i) => (
          <button
            className="event"
            key={i}
            onClick={() => open({ kind: 'work', id: w.id })}
          >
            <Avatar a={find(e.by)} />
            <div>
              <div>
                <b>{find(e.by)?.name ?? e.by}</b> {e.text}
              </div>
              <strong>{w.title}</strong>
              <div className="meta">
                {chip(w.project)}
                <span>·</span>
                {e.stage < 2 ? 'Idea' : '#' + w.id}
              </div>
            </div>
            <time>{age(e.time)}</time>
          </button>
        ))}
        {!events.length && <p className="empty">No matching activity yet.</p>}
      </div>
    )
  }
  function roster(list: Agent[]) {
    return (
      <section className="roster">
        {list.map((a) => {
          const tasks = assignments(a, work),
            pos = location(a, work)
          return (
            <button
              key={a.id}
              onClick={() => open({ kind: 'agent', id: a.id })}
            >
              <span className="row">
                <Avatar a={a} />
                <span>
                  <b>{a.name}</b>
                  <small>{a.team}</small>
                </span>
              </span>
              <span style={{ color: colors[pos] }}>{rooms[pos]}</span>
              <span>
                {a.paused ? 'Paused' : (tasks[0]?.title ?? 'Available')}
                {tasks.length > 1 ? ' +' + (tasks.length - 1) : ''}
              </span>
              <span>
                {p
                  ? chip(p)
                  : a.projects.map((x) => <span key={x}>{chip(x)} </span>)}
              </span>
              <ChevronRight />
            </button>
          )
        })}
        {!list.length && <p className="empty">No matching agents.</p>}
      </section>
    )
  }
  function workCard(w: Work) {
    const a = owner(s, w)
    return (
      <button
        className="card"
        key={w.id}
        onClick={() => open({ kind: 'work', id: w.id })}
      >
        <span className="row spread">
          {chip(w.project)}
          <small>{issue(w)}</small>
        </span>
        <b>{w.title}</b>
        <span className="row">
          <Avatar a={a} />
          {a?.name}
          <span className="push">
            {w.held
              ? 'On hold'
              : w.blocker
                ? 'Changes requested'
                : stages[w.stage]}
          </span>
        </span>
        {isReview(w) && (
          <span className="row review">
            <GitPullRequest /> PR #{pr(w)} · v{w.revision}
            <span className="push">{w.votes.length}/2 approved</span>
          </span>
        )}
      </button>
    )
  }
  function form(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget),
      field = (k: string) => String(data.get(k) ?? '').trim()
    const name = field('name')
    if (!name) return warn('Enter a name or title.')
    if (modal?.kind === 'project') {
      if (name === '+') return warn('Choose a longer project name.')
      if (s.projects.some((x) => x.toLowerCase() === name.toLowerCase()))
        return warn('Project already exists.')
      mutate((t) => {
        t.projects.push(name)
        t.agents
          .filter((a) => data.getAll('members').includes(a.id))
          .forEach((a) => a.projects.push(name))
      })
      project(name)
      close()
      return
    }
    if (modal?.kind === 'idea') {
      const r = field('researcher'),
        d = field('developer')
      if (!r || !d)
        return warn(
          'Assign an active researcher and developer to this project first.',
        )
      const t = structuredClone(s)
      const w = addIdea(t, ideaProject, name, field('brief'), r, d)
      set(t)
      if (p) project(ideaProject)
      open({ kind: 'work', id: w.id })
      return
    }
    const id = field('id'),
      projects = data.getAll('projects').map(String)
    const old = modal?.kind === 'edit' ? find(modal.id) : undefined
    if (modal?.kind === 'edit' && !old) return close()
    if (!id || (!old && find(id)) || id === 'You')
      return warn('Choose a unique DAM ID.')
    if (!field('personality')) return warn('Describe this agent’s personality.')
    if (!projects.length) return warn('Select at least one project.')
    if (
      old &&
      s.work.some(
        (w) =>
          w.stage < 8 &&
          [w.developer, w.researcher, ...w.votes].includes(id) &&
          !projects.includes(w.project),
      )
    )
      return warn('Keep membership in projects with active assignments.')
    if (
      old &&
      s.work.some(
        (w) =>
          w.stage < 8 && [w.developer, w.researcher, ...w.votes].includes(id),
      ) &&
      old.team !== field('team')
    )
      return warn(
        'Finish active assignments and reviews before changing teams.',
      )
    const a: Agent = {
      id,
      projects,
      name,
      personality: field('personality'),
      look: old?.look ?? s.agents.length,
      team: field('team') as Team,
      paused: old?.paused ?? false,
    }
    mutate((t) => {
      if (old) t.agents[t.agents.findIndex((x) => x.id === id)] = a
      else t.agents.push(a)
    })
    if (p && !projects.includes(p)) project('')
    open({ kind: 'agent', id })
  }
  function dialog() {
    if (!modal) return null
    const wrap = (title: string, content: ReactNode) => (
      <Dialog title={title} close={close}>
        {content}
      </Dialog>
    )
    if (modal.kind === 'help')
      return wrap(
        'How Watchhouse works',
        <>
          <p className="notice">
            Local simulation · No DAM or GitHub connection. Actions and example
            reviews run in this browser. Pause the timer to step through a
            single idea.
          </p>
          {flow.map(([name, text], i) => (
            <div className="step" key={i}>
              <span>{i + 1}</span>
              <div>
                <b>{name}</b>
                <p>{text}</p>
              </div>
            </div>
          ))}
        </>,
      )
    if (modal.kind === 'activity') return wrap('Activity history', feed(true))
    if (modal.kind === 'room') {
      const n = modal.id
      if (!rooms[n]) return null
      return wrap(
        rooms[n],
        <>
          {n === 2 &&
            work.filter((w) => [1, 5].includes(w.stage)).map(workCard)}
          <h3>In this room</h3>
          {roster(agents.filter((a) => location(a, work) === n))}
        </>,
      )
    }
    if (modal.kind === 'agent') {
      const a = find(modal.id)
      if (!a) return null
      const tasks = assignments(a, work)
      return wrap(
        'Agent profile',
        <>
          <div className="row identity">
            <Avatar a={a} />
            <div>
              <h2>{a.name}</h2>
              <small>
                {a.team} · {a.paused ? 'Paused' : rooms[location(a, work)]} ·
                DAM ID {a.id}
              </small>
            </div>
          </div>
          <div className="row">
            {a.projects.map((x) => (
              <span key={x}>{chip(x)}</span>
            ))}
          </div>
          <h3>Personality</h3>
          <p>{a.personality}</p>
          <div className="row">
            <button
              className="btn"
              onClick={() => open({ kind: 'edit', id: a.id })}
            >
              <Pencil />
              Edit agent
            </button>
            <button
              className="btn"
              onClick={() =>
                mutate((t) => {
                  const agent = t.agents.find((b) => b.id === a.id)
                  if (agent) agent.paused = !a.paused
                })
              }
            >
              {a.paused ? <Play /> : <Pause />}
              {a.paused ? 'Resume' : 'Pause'} agent
            </button>
          </div>
          <h3>Assignments {p ? '· ' + p : 'across projects'}</h3>
          {tasks.length ? tasks.map(workCard) : <p>No active assignments.</p>}
        </>,
      )
    }
    if (modal.kind === 'work') {
      const w = s.work.find((x) => x.id === modal.id)
      if (!w) return null
      const reason = blocked(s, w)
      return wrap(
        issue(w) + ' · ' + stages[w.stage],
        <>
          <div className="row">
            {chip(w.project)}
            <span className="muted">· {owner(s, w)?.name} · Simulation</span>
          </div>
          <h2>{w.title}</h2>
          <p>
            {w.brief || 'Explore the smallest testable version of this idea.'}
          </p>
          <div className="progress">
            {stages.map((name, i) => (
              <i
                key={name}
                title={name}
                className={i <= w.stage ? 'done' : ''}
              />
            ))}
          </div>
          {[1, 5].includes(w.stage) && (
            <div className="notice">
              <b>
                {w.stage === 1 ? 'Planning meeting' : 'Prototype demo'} ·{' '}
                {owner(s, w)?.name} presenting
              </b>
              <p>
                {w.stage === 1
                  ? 'Compare the current approach with a small experiment. What would count as success?'
                  : 'Walk through the happy path and one failure. What needs to change before delivery?'}
              </p>
            </div>
          )}
          {isReview(w) && (
            <div className="notice">
              <b>
                PR #{pr(w)} · v{w.revision} · {w.votes.length}/2 approvals
              </b>
              <p>
                {w.blocker
                  ? 'Changes requested · ' + w.blocker
                  : 'Simulated checks passed. Requires a review agent and an independent technical peer.'}
              </p>
              {w.votes.map((x) => (
                <div className="row" key={x}>
                  <Check />
                  {find(x)?.name} approved
                </div>
              ))}
              {!w.blocker && (
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const reason = String(
                      new FormData(e.currentTarget).get('reason'),
                    )
                    editWork(w, (_, x) => requestChanges(x, reason))
                  }}
                >
                  <input
                    required
                    name="reason"
                    placeholder="Describe a blocker"
                    aria-label="Describe a blocker"
                  />
                  <button className="btn">Request changes</button>
                </form>
              )}
            </div>
          )}
          {w.stage === 5 && (
            <button
              className="btn"
              onClick={() =>
                editWork(w, (_, x) => {
                  x.stage = 2
                  x.revision++
                  addLog(
                    x,
                    'You',
                    'reopened the spec after the demo · approval required again',
                  )
                })
              }
            >
              <RotateCcw />
              Scope changed · Reopen spec
            </button>
          )}
          {reason && w.stage !== 8 && <p>{reason}</p>}
          {w.stage !== 8 && (
            <div className="row">
              <button
                className="btn primary"
                disabled={!!reason}
                onClick={() => editWork(w, advance)}
              >
                <StepForward />
                {w.blocker
                  ? 'Submit revision'
                  : w.votes.length === 2
                    ? 'Merge PR'
                    : nextSteps[w.stage]}
              </button>
              <button
                className="btn"
                onClick={() =>
                  editWork(w, (_, x) => {
                    x.held = !x.held
                    addLog(
                      x,
                      'You',
                      x.held ? 'put work on hold' : 'resumed work',
                    )
                  })
                }
              >
                {w.held ? 'Resume' : 'Hold'}
              </button>
            </div>
          )}
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              const note = String(
                new FormData(e.currentTarget).get('note'),
              ).trim()
              if (note) editWork(w, (_, x) => addLog(x, 'You', note))
              e.currentTarget.reset()
            }}
          >
            <input
              name="note"
              required
              aria-label="Add feedback"
              placeholder="Add feedback…"
            />
            <button className="btn">
              <MessageSquare />
              Post
            </button>
          </form>
          <h3>Decision history</h3>
          {w.log.map((e, i) => (
            <div key={i} className="row log">
              <Avatar a={find(e.by)} />
              <div>
                <b>{find(e.by)?.name ?? e.by}</b> {e.text}
                <small>
                  {stages[e.stage]} · {age(e.time)}
                </small>
              </div>
            </div>
          ))}
        </>,
      )
    }
    const old = modal.kind === 'edit' ? find(modal.id) : undefined
    if (modal.kind === 'edit' && !old) return null
    const idea = modal.kind === 'idea',
      newProject = modal.kind === 'project'
    const options = s.agents.filter(
      (a) => !a.paused && inProject(a, ideaProject),
    )
    return wrap(
      idea
        ? 'New idea'
        : newProject
          ? 'New project'
          : old
            ? 'Edit agent'
            : 'Add DAM agent',
      <form onSubmit={form} className="stack">
        <label>
          {idea ? 'Idea' : newProject ? 'Project name' : 'Agent name'}
          <input
            required
            name="name"
            defaultValue={old?.name}
            maxLength={idea ? 100 : newProject ? 32 : 12}
            placeholder={
              idea
                ? 'What should the team explore?'
                : newProject
                  ? 'Project name'
                  : 'Display name'
            }
          />
        </label>
        {idea ? (
          <>
            <label>
              Context and success criteria
              <textarea
                name="brief"
                placeholder="Describe the problem, constraints and desired outcome."
              />
            </label>
            <label>
              Project
              <select
                value={ideaProject}
                onChange={(e) => choose(e.target.value)}
              >
                {s.projects.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <div className="row" key={ideaProject}>
              {['Researcher', 'Developer'].map((x, i) => (
                <label key={x}>
                  {x}
                  <select name={x.toLowerCase()}>
                    {options
                      .filter((a) =>
                        i
                          ? ['UI', 'Backend'].includes(a.team)
                          : a.team === 'Research',
                      )
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} · {a.team}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </div>
            <small>Starts a simulated research cycle in this browser.</small>
          </>
        ) : newProject ? (
          <fieldset>
            <legend>Reuse team members</legend>
            {s.agents.map((a) => (
              <label key={a.id}>
                <input
                  defaultChecked
                  type="checkbox"
                  name="members"
                  value={a.id}
                />
                {a.name} · {a.team}
              </label>
            ))}
          </fieldset>
        ) : (
          <>
            <label>
              DAM agent ID
              <input
                name="id"
                required
                readOnly={!!old}
                defaultValue={old?.id}
                placeholder="Agent reference only, no credentials"
              />
            </label>
            <label>
              Team
              <select name="team" defaultValue={old?.team ?? 'Research'}>
                {teams.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <label>
              Personality
              <textarea
                required
                name="personality"
                defaultValue={old?.personality}
                placeholder="How should this agent think, communicate and challenge ideas?"
              />
            </label>
            <fieldset>
              <legend>Projects</legend>
              {s.projects.map((x) => (
                <label key={x}>
                  <input
                    type="checkbox"
                    name="projects"
                    value={x}
                    defaultChecked={old ? inProject(old, x) : p === x}
                  />
                  {x}
                </label>
              ))}
            </fieldset>
            <small>
              Profiles stay local. Personality instructions will apply when DAM
              is connected.
            </small>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="btn primary">
          {idea
            ? 'Start research'
            : newProject
              ? 'Create project'
              : old
                ? 'Save changes'
                : 'Add agent'}
        </button>
      </form>,
    )
  }
  const list = agents.filter((a) =>
    (a.name + ' ' + a.team + ' ' + a.id)
      .toLowerCase()
      .includes(query.toLowerCase()),
  )
  return (
    <>
      <header>
        <div className="brand">
          <Pixel />
          Watchhouse
        </div>
        {source}
        <div className="project">
          <LayoutGrid />
          <span>{p || 'All projects'}</span>
          <ChevronDown />
          <select
            aria-label="Select project"
            value={p}
            onChange={(e) =>
              e.target.value === '+'
                ? open({ kind: 'project' })
                : project(e.target.value)
            }
          >
            <option value="">All projects</option>
            {s.projects.map((x) => (
              <option key={x}>{x}</option>
            ))}
            <option value="+">+ New project</option>
          </select>
        </div>
        <nav>
          {tabs.map((t, i) => {
            const Icon = icons[i]
            return (
              <button
                key={t}
                aria-label={t}
                className={tab === i ? 'active' : ''}
                onClick={() => {
                  go(i)
                  search('')
                }}
              >
                <Icon />
                {t}
                {i === 2 && !!reviews.length && <em>{reviews.length}</em>}
              </button>
            )
          })}
        </nav>
        <div className="row actions">
          {panelEntries}
          <button
            title="How Watchhouse works"
            aria-label="How Watchhouse works"
            className="square"
            onClick={() => open({ kind: 'help' })}
          >
            <BookOpen />
          </button>
          <button
            className="btn primary"
            onClick={() => open({ kind: 'idea' })}
          >
            <Plus />
            New idea
          </button>
        </div>
      </header>
      {storageError && (
        <p role="alert">Storage unavailable. Changes will be lost on reload.</p>
      )}
      <main className={tab === 0 ? 'dashboard' : ''}>
        <article>
          <div className="toolbar row spread">
            <div className="row">
              <h1>{tab === 0 ? 'Office simulation' : tabs[tab]}</h1>
              {tab === 0 && (
                <span className="count">
                  <i className={'dot ' + (s.paused ? 'gray' : '')} />
                  {s.paused
                    ? 'Paused'
                    : agents.filter((a) => !a.paused).length + ' agents online'}
                </span>
              )}
            </div>
            <div className="controls row">
              <button
                className="btn"
                title="Cycle simulation speed"
                onClick={() => pace(speed === 1 ? 2 : speed === 2 ? 5 : 1)}
              >
                {speed}×
              </button>
              <button
                className="btn"
                onClick={() =>
                  mutate((t) => {
                    t.paused = !t.paused
                  })
                }
              >
                {s.paused ? <Play /> : <Pause />}
                {s.paused ? 'Resume' : 'Pause'}
              </button>
            </div>
          </div>
          {tab === 0 && (
            <OfficeFloor
              agents={agents.map((a) => {
                const room = location(a, work)
                const task = assignments(a, work)[0]
                return {
                  id: a.id,
                  name: a.name,
                  look: a.look,
                  paused: a.paused,
                  room,
                  title: a.paused ? 'Paused' : (task?.title ?? 'Available'),
                  dot: a.paused
                    ? 'gray'
                    : room === 2
                      ? 'purple'
                      : !task
                        ? 'blue'
                        : '',
                }
              })}
              openAgent={(id) => open({ kind: 'agent', id })}
              openRoom={(id) => open({ kind: 'room', id })}
              paused={s.paused}
              legend={
                <span className="legend">
                  <span>
                    <i className="dot" />
                    Working
                  </span>
                  <span>
                    <i className="dot purple" />
                    In meeting
                  </span>
                  <span>
                    <i className="dot blue" />
                    Available
                  </span>
                </span>
              }
            />
          )}
          {(tab === 0 || tab === 3) && (
            <>
              <div className="rosterbar row spread">
                {tab === 0 ? (
                  <h2>
                    Agent roster <small>{agents.length}</small>
                  </h2>
                ) : (
                  <label className="search row">
                    <Search />
                    <input
                      value={query}
                      onChange={(e) => search(e.target.value)}
                      placeholder="Search by name, ID or team"
                    />
                  </label>
                )}
                <button className="btn" onClick={() => open({ kind: 'new' })}>
                  <Plus />
                  Add agent
                </button>
              </div>
              {roster(list)}
            </>
          )}
          {tab === 1 && (
            <div className="board">
              {[
                'Discovery',
                'Spec & review',
                'Development',
                'Code review',
                'Shipped',
              ].map((x, i) => {
                const ws = work.filter(
                  (w) => [0, 0, 1, 1, 2, 2, 2, 3, 4][w.stage] === i,
                )
                return (
                  <div key={x}>
                    <h3>
                      {x} · {ws.length}
                    </h3>
                    {ws.map(workCard)}
                    {!ws.length && <p className="empty">No items</p>}
                  </div>
                )
              })}
            </div>
          )}
          {tab === 2 && (
            <>
              <p>
                Each PR needs two independent approvals. Request changes to
                invalidate all votes on that revision.
              </p>
              <div className="reviews">{reviews.map(workCard)}</div>
              {!reviews.length && <p className="empty">No open reviews.</p>}
            </>
          )}
        </article>
        {tab === 0 && (
          <aside>
            <div className="row feedhead">
              <Activity />
              <h2>Activity feed</h2>
              <div className="push square">
                <ListFilter />
                <select
                  aria-label="Filter activity"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  {['All events', 'Reviews', 'Research', 'Meetings'].map(
                    (x) => (
                      <option key={x}>{x}</option>
                    ),
                  )}
                </select>
              </div>
            </div>
            {filter !== 'All events' && (
              <button className="btn" onClick={() => setFilter('All events')}>
                {filter}
                <X />
              </button>
            )}
            {feed()}
            <button className="all" onClick={() => open({ kind: 'activity' })}>
              View activity history
              <ChevronRight />
            </button>
          </aside>
        )}
      </main>
      {dialog()}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
