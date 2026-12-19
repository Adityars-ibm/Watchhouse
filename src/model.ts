export const teams = ['Manager', 'Research', 'Backend', 'UI', 'Review'] as const
export type Team = (typeof teams)[number]
export const stages = [
  'Research',
  'Planning',
  'OpenSpec',
  'Spec review',
  'Prototype',
  'Design demo',
  'Implementation',
  'Code review',
  'Shipped',
] as const
export const nextSteps = [
  'Present idea',
  'Create issue',
  'Open spec PR',
  'Run peer review',
  'Present prototype',
  'Record feedback',
  'Open code PR',
  'Run peer review',
  'Complete',
]
export type Agent = {
  id: string
  name: string
  team: Team
  personality: string
  projects: string[]
  paused: boolean
  look: number
}
export type Entry = { by: string; text: string; time: number; stage: number }
export type Work = {
  id: number
  title: string
  brief: string
  project: string
  stage: number
  researcher: string
  developer: string
  votes: string[]
  revision: number
  blocker: string
  held: boolean
  log: Entry[]
}
export type Town = {
  agents: Agent[]
  projects: string[]
  work: Work[]
  paused: boolean
  ticks: number
  cursor: number
}
export const isReview = (w: Work) => w.stage === 3 || w.stage === 7
export const pr = (w: Work) => w.id * 2 + (w.stage === 7 ? 1 : 0)
export const issue = (w: Work) => (w.stage < 2 ? 'Idea ' : '#') + w.id
export const inProject = (a: Agent, p: string) => !p || a.projects.includes(p)
export function role(s: Town, w: Work, team: Team) {
  return s.agents.find(
    (a) => a.team === team && inProject(a, w.project) && !a.paused,
  )
}
export function owner(s: Town, w: Work) {
  const id = w.stage <= 1 ? w.researcher : w.developer
  return s.agents.find((a) => a.id === id)
}
export function eligible(s: Town, w: Work) {
  const pool = s.agents.filter(
    (a) =>
      inProject(a, w.project) &&
      !a.paused &&
      a.id !== w.developer &&
      !w.votes.includes(a.id),
  )
  return pool.filter((a) =>
    w.votes.length
      ? a.team === 'Backend' || a.team === 'UI'
      : a.team === 'Review',
  )
}
export function addLog(w: Work, by: string, text: string, time = Date.now()) {
  w.log.unshift({ by, text, stage: w.stage, time })
}
export function addIdea(
  s: Town,
  project: string,
  title: string,
  brief: string,
  researcher: string,
  developer: string,
  automatic = false,
) {
  const id = Math.max(100, ...s.work.map((w) => w.id)) + 1
  const w: Work = {
    id,
    title,
    project,
    brief,
    stage: 0,
    researcher,
    developer,
    votes: [],
    revision: 1,
    blocker: '',
    held: false,
    log: [],
  }
  addLog(
    w,
    researcher,
    automatic
      ? 'surfaced a new research idea'
      : 'started researching your idea',
  )
  s.work.unshift(w)
  return w
}
export function blocked(s: Town, w: Work) {
  if (w.held) return 'This item is on hold.'
  if (w.stage === 8) return 'Delivered.'
  if (
    !s.agents.some(
      (a) => a.id === w.developer && inProject(a, w.project) && !a.paused,
    )
  )
    return 'Developer unavailable. Resume the agent or restore project access.'
  if (
    w.stage <= 1 &&
    !s.agents.some(
      (a) => a.id === w.researcher && inProject(a, w.project) && !a.paused,
    )
  )
    return 'Researcher unavailable.'
  if (w.stage === 1 || w.stage === 5) {
    for (const t of ['Manager', 'Backend', 'UI', 'Review'] as Team[]) {
      if (!role(s, w, t)) return 'Waiting for an active ' + t + ' agent.'
    }
  }
  if (isReview(w) && !w.blocker && w.votes.length < 2 && !eligible(s, w).length)
    return w.votes.length
      ? 'Waiting for an independent technical peer.'
      : 'Waiting for an independent review agent.'
  return ''
}
export function requestChanges(w: Work, reason: string) {
  if (!isReview(w) || !reason.trim()) return
  w.blocker = reason.trim()
  w.votes = []
  addLog(w, 'You', 'requested changes · ' + w.blocker)
}
export function vote(s: Town, w: Work, id: string) {
  if (
    !isReview(w) ||
    w.blocker ||
    blocked(s, w) ||
    w.votes.length >= 2 ||
    !eligible(s, w).some((a) => a.id === id)
  )
    return false
  w.votes.push(id)
  addLog(
    w,
    id,
    'approved ' +
      (w.stage === 3 ? 'spec' : 'code') +
      ' PR #' +
      pr(w) +
      ' · v' +
      w.revision +
      ' · ' +
      (w.votes.length === 1
        ? 'checked scenario coverage'
        : 'checked integration risks'),
  )
  return true
}
// One simulated action. The operator can step a single item while the timer is paused.
export function advance(s: Town, w: Work) {
  if (blocked(s, w)) return
  const dev = w.developer
  const manager = role(s, w, 'Manager')
  if (isReview(w)) {
    if (w.blocker) {
      w.blocker = ''
      w.votes = []
      w.revision++
      addLog(w, dev, 'submitted v' + w.revision + ' for fresh review')
      return
    }
    if (w.votes.length < 2) {
      vote(s, w, eligible(s, w)[0].id)
      return
    }
    w.stage++
    addLog(
      w,
      dev,
      w.stage === 4
        ? 'merged the approved spec and started a prototype'
        : 'merged the verified implementation and archived the change',
    )
    w.votes = []
    w.revision = 1
    return
  }
  const previous = w.stage++
  if (previous === 0)
    addLog(w, w.researcher, 'presented a research pitch in the design room')
  if (previous === 1 || previous === 5) {
    const demo = previous === 5
    for (const [t, planning, feedback] of [
      [
        'Backend',
        'Measure baseline latency before choosing an approach.',
        'Add a timeout test to the integration suite.',
      ],
      [
        'UI',
        'Include empty and error states in the first slice.',
        'Keep keyboard focus in place after retry.',
      ],
      [
        'Review',
        'Define a rollback condition and test it.',
        'Verify the recovery path before merge.',
      ],
    ] as const) {
      const peer = s.agents.find(
        (a) =>
          a.team === t &&
          !a.paused &&
          inProject(a, w.project) &&
          (!demo || a.id !== dev),
      )
      if (peer)
        addLog(w, peer.id, 'gave feedback · ' + (demo ? feedback : planning))
    }
    addLog(
      w,
      manager!.id,
      demo
        ? 'accepted the demo with follow-up tasks'
        : 'opened issue #' + w.id + ' and assigned the OpenSpec change',
    )
  }
  if (previous === 2 || previous === 6)
    addLog(
      w,
      dev,
      'opened ' +
        (previous === 2 ? 'spec' : 'implementation') +
        ' PR #' +
        pr(w),
    )
  if (previous === 4) addLog(w, dev, 'presented a prototype in the design room')
}
const topics = [
  'Offline search indexing',
  'Keyboard shortcut discovery',
  'Faster preview builds',
  'Usage anomaly alerts',
  'Smarter activity digests',
  'Shared dashboard templates',
]
export function tick(s: Town) {
  if (s.paused) return
  s.ticks++
  if (s.ticks % 6 === 0) {
    const p = s.projects[(s.ticks / 6 - 1) % s.projects.length]
    const available = s.agents.filter((a) => inProject(a, p) && !a.paused)
    const lead = available.find((a) => a.team === 'Research'),
      dev = available.find((a) => a.team === 'Backend')
    const title = topics.find(
      (t) => !s.work.some((w) => w.project === p && w.title === t),
    )
    if (
      lead &&
      dev &&
      title &&
      s.work.filter((w) => w.project === p && w.stage < 2).length < 3
    ) {
      addIdea(
        s,
        p,
        title,
        'Compare the current baseline with a small reversible experiment.',
        lead.id,
        dev.id,
        true,
      )
      return
    }
  }
  const queue = s.work.filter((w) => !blocked(s, w)).sort((a, b) => a.id - b.id)
  const w = queue.find((x) => x.id > s.cursor) ?? queue[0]
  if (w) {
    advance(s, w)
    s.cursor = w.id
  }
}
export function sample(): Town {
  const projects = ['Atlas', 'Orbit', 'Beacon']
  const profiles: [string, Team, string, string][] = [
    [
      'Morgan',
      'Manager',
      'Decisive and calm. Ask for measurable outcomes before assigning work.',
      '012',
    ],
    [
      'Nova',
      'Research',
      'Curious and skeptical. Seek disconfirming evidence and cite sources.',
      '01',
    ],
    [
      'Finn',
      'Research',
      'Experimental. Prefer a small reproducible benchmark.',
      '12',
    ],
    [
      'Ada',
      'Backend',
      'Methodical. Explain API trade-offs with examples.',
      '02',
    ],
    [
      'Kai',
      'Backend',
      'Pragmatic. Keep changes small and easy to reverse.',
      '01',
    ],
    [
      'Milo',
      'UI',
      'Playful and precise. Prototype interactions before polishing.',
      '12',
    ],
    ['Luna', 'UI', 'Empathetic. Check keyboard and screen reader paths.', '01'],
    [
      'Sage',
      'Review',
      'Skeptical. Reproduce failures and insist on evidence.',
      '012',
    ],
    [
      'Theo',
      'Review',
      'Direct and detail-oriented. Look for edge cases.',
      '02',
    ],
    [
      'Ivy',
      'Research',
      'Analytical. Compare alternatives and report uncertainty.',
      '02',
    ],
    [
      'Ezra',
      'UI',
      'Collaborative. Demonstrate the smallest usable slice.',
      '02',
    ],
  ]
  const agents = profiles.map(([name, team, personality, p], look) => ({
    name,
    id: name.toLowerCase(),
    team,
    personality,
    look,
    paused: false,
    projects: [...p].map((i) => projects[+i]),
  }))
  const s: Town = {
    agents,
    projects,
    work: [],
    ticks: 0,
    cursor: 0,
    paused: false,
  }
  const seeds: [number, string, string, string, number, string][] = [
    [
      0,
      'Workspace permissions',
      'nova',
      'kai',
      7,
      'Check role changes without forcing a new login.',
    ],
    [
      2,
      'Export history',
      'finn',
      'milo',
      6,
      'Show recent exports, their timestamps and status.',
    ],
    [
      1,
      'Command palette',
      'nova',
      'luna',
      2,
      'Open project actions from a keyboard shortcut.',
    ],
    [
      0,
      'Webhooks API',
      'ivy',
      'ada',
      4,
      'Retry failed webhook deliveries without duplicate events.',
    ],
    [
      2,
      'Dashboard filters',
      'ivy',
      'ezra',
      5,
      'Keep filter selections when returning from a detail view.',
    ],
    [
      1,
      'Semantic search',
      'finn',
      'kai',
      0,
      'Compare keyword and vector retrieval on help articles.',
    ],
    [
      0,
      'Smart notifications',
      'nova',
      'luna',
      1,
      'Group non-urgent alerts into one daily summary.',
    ],
    [
      2,
      'Session caching',
      'ivy',
      'ada',
      3,
      'Reduce repeated session lookups while preserving immediate revocation.',
    ],
    [
      0,
      'Activity summaries',
      'ivy',
      'ezra',
      0,
      'Identify the most useful signals in long project histories.',
    ],
  ]
  seeds.forEach(([p, title, r, d, stage, brief], i) => {
    const w = addIdea(s, projects[p], title, brief, r, d, true)
    while (w.stage < stage) advance(s, w)
    if (i === 0) vote(s, w, 'sage')
    if (i === 7) vote(s, w, 'theo')
    w.log.forEach(
      (e, j) =>
        (e.time -=
          ([18, 150, 76, 58, 40, 105, 28, 6, 225][i] + j * 360) * 1000),
    )
  })
  return s
}
