import type {
  AgentView,
  OfficeSnapshot,
  ProjectView,
  RunView,
} from '../../contracts/office-v1.ts'

const roles = [
  'manager',
  'research',
  'architect',
  'backend',
  'ui',
  'qa',
  'security',
  'unknown',
] satisfies AgentView['role'][]
export const roomIds = [
  'management',
  'research',
  'design',
  'backend',
  'ui',
  'review',
] satisfies RunView['room'][]
const priority = {
  blocked: 0,
  running: 1,
  waiting: 2,
  unknown: 3,
} satisfies Record<RunView['state'], number>

function record(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x)
}
function text(x: unknown): x is string {
  return typeof x === 'string' && !!x.trim()
}
function timestamp(x: unknown) {
  if (!text(x) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(x))
    return false
  const ms = Date.parse(x)
  // Date.parse normalizes dates such as February 30.
  return (
    Number.isFinite(ms) &&
    new Date(ms).toISOString().slice(0, 19) === x.slice(0, 19)
  )
}
function unique(x: unknown, seen: Set<string>) {
  if (!text(x) || seen.has(x)) return false
  seen.add(x)
  return true
}
function validRun(run: unknown, ids: Set<string>) {
  return (
    record(run) &&
    unique(run.id, ids) &&
    (run.task === null || typeof run.task === 'string') &&
    (run.lastToolSummary === null || typeof run.lastToolSummary === 'string') &&
    (run.room === null || roomIds.some((id) => id === run.room)) &&
    (run.startedAt === null || timestamp(run.startedAt)) &&
    (run.state === 'blocked'
      ? text(run.blocker)
      : (run.state === 'running' ||
          run.state === 'waiting' ||
          run.state === 'unknown') &&
        run.blocker === null)
  )
}

export function isOfficeSnapshot(
  x: unknown,
  source: OfficeSnapshot['source'],
): x is OfficeSnapshot {
  if (
    !record(x) ||
    x.schemaVersion !== 1 ||
    x.source !== source ||
    (x.source !== 'dam' && x.source !== 'fixture') ||
    !timestamp(x.snapshotAt) ||
    !Array.isArray(x.projects)
  )
    return false
  const projects = new Set<string>(),
    bindings = new Set<string>()
  for (const p of x.projects) {
    if (
      !record(p) ||
      !unique(p.id, projects) ||
      !text(p.name) ||
      !Array.isArray(p.agents)
    )
      return false
    if (p.status === 'forbidden') {
      if (p.observedAt !== null || p.agents.length) return false
      continue
    }
    if (
      (p.status !== 'ok' && p.status !== 'unavailable') ||
      (p.observedAt !== null && !timestamp(p.observedAt))
    )
      return false
    for (const a of p.agents) {
      if (
        !record(a) ||
        !unique(a.bindingId, bindings) ||
        !text(a.profileId) ||
        !text(a.name) ||
        !roles.some((role) => role === a.role) ||
        !Array.isArray(a.runs)
      )
        return false
      const ids = new Set<string>()
      for (const run of a.runs) if (!validRun(run, ids)) return false
    }
  }
  return true
}

export type Observation = Pick<
  ProjectView,
  'id' | 'name' | 'observedAt' | 'status'
> & {
  ageMs: number | null
  stale: boolean
}
export type Assignment = Omit<AgentView, 'runs'> & {
  project: Observation
  runs: (RunView & { key: string; elapsedMs: number | null })[]
}
type Position = { assignment: Assignment; run: Assignment['runs'][number] }
function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}
function start(run: RunView) {
  return run.startedAt ? Date.parse(run.startedAt) : Infinity
}
function byPosition(a: Position, b: Position) {
  const x = a.run,
    y = b.run
  return (
    Number(a.assignment.project.stale) - Number(b.assignment.project.stale) ||
    Number(a.assignment.project.status !== 'ok') -
      Number(b.assignment.project.status !== 'ok') ||
    priority[x.state] - priority[y.state] ||
    Number(x.room === null) - Number(y.room === null) ||
    Number(y.room === 'design') - Number(x.room === 'design') ||
    start(x) - start(y) ||
    compare(a.assignment.bindingId, b.assignment.bindingId) ||
    compare(x.id, y.id)
  )
}

function profile(profileId: string, assignments: Assignment[]) {
  const identity =
    assignments
      .filter((a) => a.project.status === 'ok')
      .sort((a, b) => compare(a.project.id, b.project.id))[0] ?? assignments[0]
  const positions = assignments.flatMap((assignment) =>
    assignment.runs.map((run) => ({ assignment, run })),
  )
  const primary = positions.sort(byPosition).at(0)
  return {
    profileId,
    name: identity.name,
    role: identity.role,
    assignments,
    room: primary?.run.room ?? null,
    primary,
    runCount: positions.length,
  }
}
export type Profile = ReturnType<typeof profile>

export function projectOffice(
  snapshot: OfficeSnapshot,
  receivedAtMs: number,
  localNowMs: number,
  selectedProject = '',
  disconnected = false,
) {
  const elapsed = Math.max(0, localNowMs - receivedAtMs)
  const serverMs = Date.parse(snapshot.snapshotAt)
  const projects: Observation[] = []
  const grouped = new Map<string, Assignment[]>()
  let runCount = 0,
    blockerCount = 0
  for (const { agents, ...p } of snapshot.projects) {
    if (selectedProject && p.id !== selectedProject) continue
    const ageMs =
      p.observedAt === null
        ? null
        : serverMs - Date.parse(p.observedAt) + elapsed
    const project = {
      ...p,
      ageMs,
      stale:
        disconnected ||
        p.status === 'unavailable' ||
        ageMs === null ||
        ageMs > 30_000,
    }
    projects.push(project)
    for (const agent of agents) {
      const assignments = grouped.get(agent.profileId) ?? []
      const runs = agent.runs.map((run) => {
        runCount++
        if (run.state === 'blocked') blockerCount++
        return {
          ...run,
          key: agent.bindingId + ':' + run.id,
          elapsedMs: run.startedAt
            ? Math.max(0, serverMs - Date.parse(run.startedAt) + elapsed)
            : null,
        }
      })
      assignments.push({ ...agent, project, runs })
      grouped.set(agent.profileId, assignments)
    }
  }
  const profiles = Array.from(grouped, ([id, assignments]) =>
    profile(id, assignments),
  )
  return { projects, profiles, runCount, blockerCount }
}
