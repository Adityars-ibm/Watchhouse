import { randomUUID, createHash } from 'node:crypto'
import {
  defaults,
  permission,
  actions,
  type Goal,
  type GoalLinks,
  type Policy,
  type QueuedGoal,
  type RecentGoal,
  type Step,
  type ManagerView,
} from '../../contracts/manager-v1.ts'
import type { DesignRoomView } from '../../contracts/rooms-v1.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import type { RegistryService } from '../registry/service.ts'
import type { ResearchService } from '../research/service.ts'
import type { DeliveryService } from '../delivery/service.ts'
import type { MemoryService } from '../memory/service.ts'
import { runtimeFlag, startPlanning, type Planning } from '../onboarding/meeting.ts'
import { IntakeError } from '../onboarding/github.ts'
import { check, clean, parsePlan, shortenTitle, unattended, validate, occurrence } from './plan.ts'
import { sanitizeSummary } from '../runs/validation.ts'
import { formatLogError, logError, logInfo } from '../logger.ts'
import type { PlanningContext } from '../runs/provider.ts'
import { parseFileProposalJson, type githubWorkspace } from './github.ts'
import type { DeliveryStore } from '../store/delivery-store.ts'
import { demoState, version, verified, recordHumanMerge } from './delivery.ts'
import { validateGitHubRepo } from '../delivery/github-adapter.ts'

import type { OwnerInboxService } from '../inbox/service.ts'
import {
  buildIdempotencyKey,
  type LedgerService,
} from '../governance/ledger-service.ts'
type Options = {
  inbox?: OwnerInboxService
  github?: ReturnType<typeof githubWorkspace>
  deliveryStore?: DeliveryStore
  store: RegistryStore
  registry: RegistryService
  planning: Planning
  memory: MemoryService
  delivery: DeliveryService
  research: ResearchService
  ownerId: string
  clock?: () => number
  runtime?: () => Goal['provider']
  ledger?: LedgerService
  onPrPublished?: (params: {
    prId: string
    projectId: string
    authorBindingId?: string
    evidence?: string[]
  }) => void
  workspace?: {
    isReady(projectId: string): boolean
    ensureReady(projectId: string, repoFullName: string): Promise<void>
  }
}
type State = {
  scheduleProvider?: Goal['provider']
  epoch?: number
  policy: Policy
  revision: number
  goal?: Goal
  queue: QueuedGoal[]
  recentGoals: RecentGoal[]
  cycles: number
  used: string[]
  next: number
  events: string[]
}
const MAX_QUEUE_SIZE = 50
const MAX_RECENT_GOALS = 20
type Request = Record<string, unknown>
function terminal(g?: Goal) {
  return !g || ['completed', 'failed', 'cancelled'].includes(g.status)
}
export function isL4Auto(
  project: { autonomyLevel: number; riskTier: string },
  policy: Policy,
): boolean {
  return (
    project.autonomyLevel === 4 &&
    (policy.mode === 'Continuous' || policy.mode === 'Goal-driven') &&
    policy.autoAdvance !== false &&
    project.riskTier !== 'high'
  )
}
function hash(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}
function parseRefNumber(ref: string | undefined): number | undefined {
  if (!ref) return undefined
  const match = /^(?:#|pr-)?(\d+)$/i.exec(ref.trim())
  if (!match) return undefined
  const num = Number(match[1])
  return Number.isSafeInteger(num) && num >= 1 ? num : undefined
}
export function defaultPolicyForProject(project?: {
  autonomyLevel: number
  limits: { maxSpendUsd: number; maxTokens: number }
}): Policy {
  const base = structuredClone(defaults)
  if (!project) return base
  if (
    Number.isFinite(project.limits.maxSpendUsd) &&
    project.limits.maxSpendUsd > 0 &&
    project.limits.maxSpendUsd < base.spend
  ) {
    base.spend = project.limits.maxSpendUsd
  }
  if (project.autonomyLevel === 4) {
    const hasFiniteCaps =
      Number.isFinite(project.limits.maxSpendUsd) &&
      project.limits.maxSpendUsd > 0 &&
      Number.isFinite(project.limits.maxTokens) &&
      project.limits.maxTokens > 0
    if (hasFiniteCaps) {
      return { ...base, mode: 'Continuous', autoAdvance: true, maxCycles: 3, cooldownMinutes: 15 }
    }
    return { ...base, mode: 'Goal-driven', autoAdvance: true }
  }
  if (project.autonomyLevel === 2 || project.autonomyLevel === 3) {
    return { ...base, mode: 'Goal-driven' }
  }
  return base
}
export function createManager(o: Options) {
  const { store, registry, planning, memory, delivery, research, ownerId, clock = Date.now, ledger } = o
  const runtime = () => o.runtime?.() ?? 'dam'
  const { db } = store
  const { supervisor, rooms } = planning
  db.exec(`
 CREATE TABLE IF NOT EXISTS manager_projects(project TEXT PRIMARY KEY,state TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS manager_commands(project TEXT,key TEXT,digest TEXT NOT NULL,PRIMARY KEY(project,key));
 CREATE TABLE IF NOT EXISTS manager_history(project TEXT,goal TEXT,revision INTEGER,state TEXT NOT NULL,PRIMARY KEY(project,revision));
 CREATE TABLE IF NOT EXISTS manager_results(project TEXT,goal TEXT,run TEXT PRIMARY KEY,output TEXT NOT NULL);
 `)
  if (
    !db
      .prepare('PRAGMA table_info(manager_results)')
      .all()
      .some((row) => row.name === 'error')
  )
    db.exec('ALTER TABLE manager_results ADD COLUMN error TEXT')
  function load(project: string): State {
    const row = db.prepare('SELECT state FROM manager_projects WHERE project=?').get(project)
    if (row) {
      const state: State = JSON.parse(String(row.state))
      // Prior builds could only create DAM goals and schedules.
      if (state.goal) state.goal.provider ??= 'dam'
      if (unattended(state.policy)) state.scheduleProvider ??= 'dam'
      state.queue = Array.isArray(state.queue) ? state.queue : []
      state.recentGoals = Array.isArray(state.recentGoals) ? state.recentGoals : []
      return state
    }
    const regProject = registry.getSnapshot().projects.find((p) => p.id === project)
    const policy = defaultPolicyForProject(regProject)
    return {
      policy,
      scheduleProvider: unattended(policy) ? runtime() : undefined,
      revision: 0,
      queue: [],
      recentGoals: [],
      cycles: 0,
      used: [],
      next: 0,
      events: [],
    }
  }
  function save(id: string, s: State, event: string) {
    s.revision++
    s.events = [new Date(clock()).toISOString() + ' · ' + event, ...s.events].slice(0, 20)
    db.prepare(
      'INSERT INTO manager_projects VALUES(?,?) ON CONFLICT(project) DO UPDATE SET state=excluded.state',
    ).run(id, JSON.stringify(s))
    db.prepare('INSERT INTO manager_history VALUES(?,?,?,?)').run(
      id,
      s.goal?.id ?? null,
      s.revision,
      JSON.stringify({ ...s, events: undefined }),
    )
  }
  function context(id: string) {
    const intake = db
      .prepare(
        'SELECT goal,room_id,review_json FROM project_intake WHERE owner_id=? AND project_id=?',
      )
      .get(ownerId, id)
    const reg = registry.getSnapshot()
    const project = reg.projects.find((p) => p.id === id)
    check(project && intake, 'Project unavailable.')
    const team = reg.bindings.filter(
      (b) =>
        b.projectId === id &&
        b.status === 'active' &&
        b.isolation.verified &&
        b.isolation.proof &&
        b.isolation.credentialBoundary === 'isolated' &&
        b.isolation.workspaceType !== 'shared_workspace' &&
        planning.participant(b.bindingId, id, b.damAgentId) &&
        reg.discoveredAgents.some(
          (a) => a.damAgentId === b.damAgentId && !a.disabled && !a.overBudget,
        ),
    )
    const runs = supervisor.getSnapshot(ownerId)
    const control = runs.projects.find((c) => c.projectId === id)
    return { id, intake, project, reg, team, runs, control }
  }
  type Context = ReturnType<typeof context>
  function ready(c: Context, p: Policy, pinned = runtime()) {
    check(
      pinned === runtime(),
      'Switch back to ' + (pinned === 'bob' ? 'Bob Shell' : 'DAM') + ' to continue this goal.',
    )
    validate(p, c.project, c.team)
    check(
      runtimeFlag(planning.enabled) &&
        runtimeFlag(planning.enforced) &&
        c.runs.capabilities.canDispatch,
      (runtime() === 'bob' ? 'Bob Shell' : 'Live DAM') + ' with enforced budgets required.',
    )
    check(
      c.control?.dispatchState === 'active' && !c.control.budget.budgetExhausted,
      'Check project freeze, dispatch and budget.',
    )
  }
  function recordRecentGoal(s: State) {
    const g = s.goal
    if (!g || !['completed', 'failed', 'cancelled'].includes(g.status)) return
    s.recentGoals = Array.isArray(s.recentGoals) ? s.recentGoals : []
    if (s.recentGoals.some((r) => r.id === g.id)) return
    const entry: RecentGoal = {
      id: g.id,
      title: g.title,
      status: g.status,
      reason: g.reason,
      created: g.created,
      finished: clock(),
    }
    s.recentGoals = [entry, ...s.recentGoals.filter((r) => r.id !== g.id)].slice(
      0,
      MAX_RECENT_GOALS,
    )
  }
  function enqueueGoal(
    s: State,
    title: string,
    source: QueuedGoal['source'] = 'owner',
  ): QueuedGoal {
    check(s.queue.length < MAX_QUEUE_SIZE, `Goal queue is full (max ${MAX_QUEUE_SIZE}).`)
    const item: QueuedGoal = {
      id: randomUUID(),
      title: clean(title, 500, 'Goal title'),
      created: clock(),
      source,
    }
    s.queue.push(item)
    return item
  }
  function getGitHubRepoName(c: Context): string | null {
    if (!o.github || !o.deliveryStore || !c.intake.review_json) return null
    try {
      const parsed = JSON.parse(String(c.intake.review_json)) as {
        report?: { repository?: { name?: string } }
      }
      const name = parsed?.report?.repository?.name?.trim()
      if (!name) return null
      return validateGitHubRepo(name)
    } catch {
      return null
    }
  }
  function hasGitHubRepo(c: Context): boolean {
    return Boolean(getGitHubRepoName(c))
  }
  function begin(c: Context, s: State, title: string) {
    check(terminal(s.goal), 'A goal is already active.')
    ready(c, s.policy)
    recordRecentGoal(s)
    const manager = c.team.find((b) => b.role === 'manager')
    check(
      manager &&
        permission(c.project, s.policy, 'manage', clock(), manager, 'manager').rule !== 'disabled',
      'An eligible manager with plan access is required.',
    )
    s.goal = {
      provider: runtime(),
      id: randomUUID(),
      title: clean(title, 500, 'Goal title'),
      mode: s.policy.mode,
      registry: c.reg.revision,
      created: clock(),
      status: 'active',
      reason: 'Waiting for manager',
      approved: [],
      steps: [
        {
          id: 'manager',
          action: 'manage',
          binding: manager.bindingId,
          instruction: 'Plan this goal',
          check: 'Valid assignments and dependencies',
          depends: [],
        },
      ],
    }
  }
  function parseIssueRevisionJson(raw: string): {
    title: string
    summary: string
    details?: string
  } {
    const cleaned = raw
      .trim()
      .replace(/^\x60{3}(?:json)?\s*\n/i, '')
      .replace(/\n\x60{3}$/, '')
      .trim()
    let data: unknown
    try {
      data = JSON.parse(cleaned)
    } catch {
      check(
        false,
        'Issue revision output is not valid JSON (expected {"title":"...","summary":"...","details":"..."}).',
      )
    }
    const obj = data as { title?: unknown; summary?: unknown; details?: unknown } | null
    const title = clean(obj?.title, 200, 'Revised issue title')
    const summary = clean(obj?.summary, 1500, 'Revised issue summary')
    let details: string | undefined
    if (typeof obj?.details === 'string' && obj.details.trim()) {
      details = clean(obj.details, 6000, 'Revised issue details')
    }
    return { title, summary, ...(details ? { details } : {}) }
  }
  function result(id: string, goal: string, run: string, text: string) {
    const g = load(id).goal
    if (
      g?.id !== goal ||
      (!g.steps.some((t) => t.run === run) && g.issueRevision?.run !== run)
    )
      return
    const value = text
      .replace(/\r?\n\r?\n_\[Continuing response due to length limit\.\.\.\]_[\t ]*\r?\n\r?\n/g, '')
      .trim()
      .replace(/^\x60{3}(?:json|markdown|diff)?\s*/i, '')
      .replace(/\x60{3}$/, '')
      .trim()
    db.prepare(
      'INSERT OR IGNORE INTO manager_results(project,goal,run,output,error) VALUES(?,?,?,?,?)',
    ).run(
      id,
      goal,
      run,
      value.length <= 64000 && !sanitizeSummary(value, 65000).includes('[redacted]') ? value : '',
      value.length > 64000
        ? 'Result exceeds 64,000 characters. Reduce the output and retry.'
        : null,
    )
  }
  function sensitive(g: Goal, step?: Step) {
    // Plans are topologically ordered. Include indirect dependencies in the approval scope.
    const steps = step ? [step] : g.steps
    if (step) {
      const dependencies = new Set(step.depends)
      for (const prior of [...g.steps].reverse()) {
        if (!dependencies.has(prior.id)) continue
        steps.push(prior)
        for (const id of prior.depends) dependencies.add(id)
      }
    }
    const text = [
      g.title,
      ...steps.flatMap((x) => [x.instruction, x.check]),
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_-]/g, ' ')
    return (
      steps.some((x) => x.sensitive) ||
      /\b(auth(?:entication|orization)?|oauth2?|sign in|log in|login|passwords?|credentials?|secrets?|api keys?|access tokens?|private keys?|money|payments?|billing|refunds?|financial|transactions?|pii|sensitive (?:schemas?|data)|(?:personal|private|customer|user) data|schema migrations?)\b/i.test(
        text,
      )
    )
  }
  function allowed(c: Context, s: State, g: Goal, t: Step) {
    const b = c.team.find((x) => x.bindingId === t.binding)
    check(b, 'Assigned agent unavailable.')
    const isSensitive = isL4Auto(c.project, s.policy) ? false : sensitive(g, t)
    const decision = permission(c.project, s.policy, t.action, clock(), b, t.id, isSensitive)
    return decision
  }
  function claim(id: string, run: string, ctx: PlanningContext) {
    if (!ctx.managerId) return true
    try {
      const c = context(id),
        s = load(id),
        g = s.goal
      ready(c, s.policy, g?.provider)
      if (
        !g ||
        g.id !== ctx.managerId ||
        g.registry !== c.reg.revision ||
        (ctx.stage === 'issue_revision'
          ? g.status !== 'active' && g.status !== 'paused'
          : g.status !== 'active') ||
        g.mode !== s.policy.mode
      )
        return false
      if (ctx.stage === 'issue_revision') {
        const binding = c.team.find((x) => x.bindingId === g.steps[0]?.binding)
        return (
          g.issueRevision?.run === run &&
          Boolean(binding) &&
          permission(c.project, s.policy, 'manage', clock(), binding, 'issue_revision').rule !==
            'disabled'
        )
      }
      const t = g.steps.find((t) => t.run === run)
      if (t && (t.action === 'implement' || t.action === 'review')) {
        if (!(isL4Auto(c.project, s.policy) && !hasGitHubRepo(c))) {
          const list = rooms.getSnapshot({ projectId: id, ownerId }).rooms
          if (
            !verified(
              delivery.getSnapshot({ projectId: id }),
              id,
              list.find((x) => x.id === g.room),
              list,
              'goal-' + g.id,
              g,
            ).spec
          )
            return false
        }
      }
      if (!t)
        return (
          g.meetingRuns?.includes(run) === true &&
          ctx.roomId === g.room &&
          g.approved.includes('meeting') &&
          c.team
            .filter((b) => ['manager', 'research', 'research_lead'].includes(b.role))
            .every(
              (b) =>
                permission(
                  c.project,
                  s.policy,
                  b.role === 'manager' ? 'manage' : 'research',
                  clock(),
                  b,
                  'meeting',
                ).rule !== 'disabled',
            )
        )
      const rule = allowed(c, s, g, t).rule
      return rule === 'automatic' || (rule === 'approval' && g.approved.includes(t.id))
    } catch {
      return false
    }
  }
  function trigger(c: Context, s: State) {
    const p = s.policy,
      now = clock()
    if (
      s.scheduleProvider !== runtime() ||
      !unattended(p) ||
      s.cycles >= p.maxCycles ||
      s.next > now
    )
      return
    const pitch =
      p.mode === 'Continuous'
        ? research
            .getSnapshot({ projectId: c.id })
            .pitches.find(
              (x) =>
                x.projectId === c.id && x.status === 'shortlisted' && !s.used.includes(x.pitchId),
            )
        : undefined
    const key = p.mode === 'Scheduled' ? occurrence(p, now) : pitch?.pitchId
    if (!key || s.used.includes(key)) return
    begin(c, s, pitch?.title ?? String(c.intake.goal))
    s.used.push(key)
    s.cycles++
    s.next = now + p.cooldownMinutes * 60000
  }
  function stepFailureDetail(c: Context, g: Goal, t: Step): string {
    if (!t.run) return ''
    const runRecord = c.runs.runs.find((x) => x.projectId === c.id && x.runId === t.run)
    let detail = runRecord?.blocker?.trim() || runRecord?.handoffSummary?.trim() || ''
    if (!detail) {
      const row = db
        .prepare('SELECT error FROM manager_results WHERE project=? AND goal=? AND run=?')
        .get(c.id, g.id, t.run)
      if (row?.error) detail = String(row.error).trim()
    }
    return detail ? sanitizeSummary(detail, 280) : ''
  }
  function adoptPriorGoalTrace(
    c: Context,
    g: Goal,
    acceptedRoom: DesignRoomView | undefined,
  ) {
    const ds = o.deliveryStore
    if (
      !ds?.rebindTraceChangeId ||
      !acceptedRoom ||
      acceptedRoom.projectId !== c.id ||
      acceptedRoom.decision?.outcome !== 'accept'
    )
      return
    const targetChange = 'goal-' + g.id
    if (ds.getTrace(targetChange)) return
    const existing = delivery
      .getSnapshot({ projectId: c.id })
      .traces.find(
        (t) =>
          t.projectId === c.id &&
          t.decisionId === acceptedRoom.decision!.decisionId &&
          t.changeId !== targetChange &&
          t.changeId.startsWith('goal-') &&
          !t.archivedOnce &&
          t.stage !== 'rolled_back' &&
          t.prIds.length === 0,
      )
    if (!existing) return
    ds.rebindTraceChangeId(
      existing.changeId,
      targetChange,
      new Date(clock()).toISOString(),
    )
  }
  function maybeAutoAcceptRoom(
    c: Context,
    g: Goal,
    currentRoom: DesignRoomView,
  ): DesignRoomView {
    let target = currentRoom
    if (target.phase === 'blind_round_1') {
      const submittedRoles = new Set(
        target.submissionStatuses.filter((sub) => sub.submitted).map((sub) => sub.role),
      )
      const allSubmitted = target.requiredRoles.every((role) => submittedRoles.has(role))
      const pastDeadline = Date.parse(target.deadlineAt) <= clock()
      if ((!allSubmitted && !pastDeadline) || typeof rooms.revealRound !== 'function') {
        g.reason = 'Planning meeting completed without all required positions; review in Rooms.'
        return target
      }
      try {
        target = rooms.revealRound(
          target.id,
          { idempotencyKey: 'auto-reveal-' + g.id + '-' + target.id },
          ownerId,
        ).room
      } catch (err) {
        logWarnOrInfo(c.id, 'auto_reveal_failed', err)
        g.reason = 'Planning room requires owner review.'
        return target
      }
    }
    if (target.phase === 'deadlocked_escalated') {
      g.reason = 'Planning room deadlocked; review in Rooms.'
      return target
    }
    if (
      (target.phase !== 'revealed_round_1' && target.phase !== 'rebuttal_round_2') ||
      typeof rooms.recordDecision !== 'function'
    ) {
      return target
    }
    const positionSummary = target.revealedPositions
      .map((p) => `${p.role} (${p.stance}): ${sanitizeSummary(p.summary, 160)}`)
      .join('; ')
    const rawRationale = positionSummary
      ? `Auto-accepted by L4 manager after completed planning meeting. ${positionSummary}`
      : `Auto-accepted by L4 manager after completed planning meeting. ${g.rationale ?? g.title}`
    const rationale = sanitizeSummary(rawRationale, 500) || 'Auto-accepted by L4 manager.'
    const issueSummary =
      sanitizeSummary(g.rationale ?? g.title, 1500) || 'Auto-accepted planning decision.'
    try {
      const accepted = rooms.recordDecision(
        target.id,
        {
          outcome: 'accept',
          rationale,
          dissent: [],
          actionItems: [],
          issueTitle: shortenTitle(g.title, 120),
          issueSummary,
          idempotencyKey: 'auto-accept-' + g.id + '-' + target.id,
        },
        ownerId,
      )
      return accepted.room
    } catch (err) {
      logWarnOrInfo(c.id, 'auto_accept_failed', err)
      g.reason = 'Planning room requires owner review.'
      return target
    }
  }
  function logWarnOrInfo(projectId: string, event: string, err: unknown) {
    logError('manager_' + event, {
      projectId,
      error: formatLogError(err),
    })
  }
  function advance(c: Context, s: State) {
    if (s.goal && terminal(s.goal)) {
      recordRecentGoal(s)
    }
    if (terminal(s.goal)) {
      if (s.queue.length > 0) {
        const next = s.queue[0]
        begin(c, s, next.title)
        s.queue.shift()
      } else {
        trigger(c, s)
      }
    }
    const g = s.goal
    if (!g || terminal(g) || g.status === 'paused') return
    const { id, reg, team, project, runs } = c
    const auto = isL4Auto(project, s.policy)
    const repoAttached = hasGitHubRepo(c)
    const status = (r: string) => runs.runs.find((x) => x.projectId === id && x.runId === r)?.state
    if (g.status === 'cancelling') {
      if (
        [...g.steps.flatMap((t) => (t.run ? [t.run] : [])), ...(g.meetingRuns ?? [])].every((run) =>
          ['completed', 'cancelled', 'failed'].includes(status(run) ?? ''),
        )
      ) {
        g.status = 'cancelled'
        g.reason = 'Cancellation confirmed.'
        recordRecentGoal(s)
      }
      return
    }
    ready(c, s.policy, g?.provider)
    check(
      g.registry === reg.revision && g.mode === s.policy.mode,
      'Registry changed. Cancel and restart with current assignments.',
    )
    g.pending = undefined
    g.reason = g.provider === 'bob' ? 'Waiting for Bob Shell' : 'Waiting for DAM'
    for (const t of g.steps.filter(
      (t) => (t.action === 'spec' || t.action === 'implement') && t.output,
    )) {
      try {
        parseFileProposalJson(t.output!)
      } catch (err) {
        const detail = err instanceof Error ? err.message : ''
        const safe = detail ? sanitizeSummary(detail, 240) : 'Expected valid JSON file proposal.'
        t.output = undefined
        if (t.run) {
          db.prepare('UPDATE manager_results SET error=? WHERE project=? AND goal=? AND run=?').run(
            safe,
            id,
            g.id,
            t.run,
          )
        }
        g.status = 'paused'
        g.reason = `Invalid ${t.action} output: ${safe}`
        return
      }
    }
    for (const t of g.steps.filter((t) => t.run && !t.output)) {
      const state = status(t.run!)
      if (state === 'cancelled' || state === 'failed') {
        g.status = 'paused'
        const detail = stepFailureDetail(c, g, t)
        g.reason = detail ? `${t.id} ${state}: ${detail}` : `${t.id} ${state}`
        return
      }
      if (state !== 'completed') {
        if (state === 'blocked') {
          const detail = stepFailureDetail(c, g, t)
          g.reason = detail ? `${t.id} · blocked: ${detail}` : `${t.id} · blocked`
          continue
        }
        g.reason = t.id + ' · ' + (state ?? 'reconcile in Runs')
        continue
      }
      const row = db
        .prepare('SELECT output,error FROM manager_results WHERE project=? AND goal=? AND run=?')
        .get(id, g.id, t.run!)
      if (!row?.output) {
        g.status = 'paused'
        g.reason = String(row?.error ?? 'Missing or unsafe result. Inspect Runs.')
        return
      }
      const output = String(row.output)
      if (t.action === 'manage') {
        try {
          const plan = parsePlan(output, team)
          for (const step of plan.steps)
            check(allowed(c, s, g, step).rule !== 'disabled', 'Plan exceeds permission.')
          g.steps.push(...plan.steps)
          g.rationale = plan.rationale
          t.output = plan.rationale
          if (ledger) {
            ledger.recordLedgerEvent({
              projectId: id,
              idempotencyKey: buildIdempotencyKey('manager', 'plan_created', g.id, t.run ?? t.id),
              actor: { actorId: t.binding, actorKind: 'agent' },
              correlationId: g.id,
              source: 'manager',
              action: 'manager.plan_created',
              eventType: 'delegation',
              summary: `Manager plan created for goal ${g.id} with ${plan.steps.length} delegated step${plan.steps.length === 1 ? '' : 's'}.`,
              statedRationale: sanitizeSummary(plan.rationale, 240),
              result: 'succeeded',
              highRisk: false,
              evidenceRefs: [{ kind: 'goal', id: g.id }],
              payload: {
                goalId: g.id,
                stepCount: plan.steps.length,
                steps: plan.steps.map((step) => ({
                  id: step.id,
                  action: step.action,
                  binding: step.binding,
                  sensitive: Boolean(step.sensitive),
                })),
              },
            })
          }
        } catch (err) {
          const detail = err instanceof Error ? err.message : ''
          const safe = detail ? sanitizeSummary(detail, 240) : ''
          g.status = 'paused'
          g.reason =
            safe && !safe.includes('[redacted]')
              ? 'Invalid manager plan: ' + safe
              : 'Invalid manager plan. Review the team and goal.'
          return
        }
      } else if (t.action === 'spec' || t.action === 'implement') {
        try {
          parseFileProposalJson(output)
          t.output = output
        } catch (err) {
          const detail = err instanceof Error ? err.message : ''
          const safe = detail ? sanitizeSummary(detail, 240) : 'Expected valid JSON file proposal.'
          db.prepare('UPDATE manager_results SET error=? WHERE project=? AND goal=? AND run=?').run(
            safe,
            id,
            g.id,
            t.run!,
          )
          g.status = 'paused'
          g.reason = `Invalid ${t.action} output: ${safe}`
          return
        }
      } else t.output = output
    }
    const grouped = g.steps.some((t) => t.action === 'spec')
    const room = () =>
      rooms
        .getSnapshot({ projectId: id, ownerId })
        .rooms.find(
          (r) =>
            r.id === g.room &&
            r.projectId === id &&
            r.kind === 'planning' &&
            r.question === g.title,
        )
    if (g.room) {
      adoptPriorGoalTrace(c, g, room())
    }
    const trace = () =>
      verified(
        delivery.getSnapshot({ projectId: id }),
        id,
        room(),
        rooms.getSnapshot({ projectId: id, ownerId }).rooms,
        'goal-' + g.id,
        g,
      )
    if (g.steps.every((t) => t.output)) {
      if (grouped && (!auto || repoAttached)) {
        const evidence = trace()
        if (!evidence.done) {
          const deliverySnap = delivery.getSnapshot({ projectId: id })
          const archivedTrace = deliverySnap.traces.find(
            (t) =>
              t.changeId === 'goal-' + g.id &&
              t.projectId === id &&
              t.archivedOnce &&
              t.stage === 'archived' &&
              !t.parentIssueOpen &&
              Boolean(t.archiveCommitSha) &&
              t.specApproved &&
              t.implementationPrsMerged >= t.implementationPrsTotal,
          )
          const hasArchiveReceipt = Boolean(
            archivedTrace &&
              deliverySnap.receipts.some(
                (r) => r.changeId === archivedTrace.changeId && r.kind === 'archived',
              ),
          )
          const hasPendingDemo = demos(id, g).pending.length > 0
          if (!archivedTrace || !hasArchiveReceipt || hasPendingDemo) {
            g.reason = evidence.reason
            return
          }
        }
      }
      const run = runs.runs.find((r) => r.runId === g.steps[0].run)!
      memory.createHandoff(
        {
          projectId: id,
          bindingId: run.bindingId,
          assignmentId: run.assignmentId,
          title: g.title.slice(0, 100),
          summary: grouped && (!auto || repoAttached)
            ? 'Recorded the verified delivery and archive.'
            : grouped
              ? 'Completed L4 autonomous delivery steps without an attached GitHub repository.'
              : 'Recorded advisory run receipts. Findings require separate review.',
          verifiedProgress: g.steps.map((t) => t.id + ' · ' + t.run),
          failedOptions: [],
          openQuestions: [],
          nextCheck: null,
          sources: [],
          idempotencyKey: 'manager-' + g.id,
        },
        ownerId,
      )
      g.status = 'completed'
      g.reason =
        grouped && (!auto || repoAttached)
          ? 'Delivery verified. Release tracked separately.'
          : grouped
            ? 'Autonomous work complete (no GitHub repo attached).'
            : 'Advisory work complete.'
      recordRecentGoal(s)
      return
    }
    if (auto && repoAttached && o.workspace) {
      if (!o.workspace.isReady(id)) {
        const cooldownUntil = workspaceSetupCooldown.get(id) ?? 0
        const lastErr = workspaceSetupError.get(id)
        g.reason =
          clock() < cooldownUntil && lastErr
            ? lastErr
            : 'Cloning & bootstrapping project workspace…'
        return
      }
      workspaceSetupCooldown.delete(id)
      workspaceSetupError.delete(id)
    }
    let capacity = (c.control?.activeCount ?? 0) + (c.control?.queuedCount ?? 0)
    for (const t of g.steps) {
      if (
        t.run &&
        status(t.run) === 'queued' &&
        !g.approved.includes(t.id) &&
        allowed(c, s, g, t).rule === 'approval'
      )
        g.pending ??= t.id
      if (t.run || !t.depends.every((d) => g.steps.some((x) => x.id === d && x.output))) continue
      const decision = allowed(c, s, g, t)
      if (decision.rule === 'disabled') {
        g.reason = decision.reason
        continue
      }
      if (t.action === 'spec') {
        if (!g.room && c.intake.room_id && c.intake.goal === g.title) {
          g.room = String(c.intake.room_id)
          if (room()?.decision?.outcome !== 'accept') g.room = undefined
          else adoptPriorGoalTrace(c, g, room())
        }
        if (!g.room) {
          const members = team.filter((b) =>
            ['manager', 'research', 'research_lead'].includes(b.role),
          )
          const meetingPerms = members.map((b) =>
            permission(
              project,
              s.policy,
              b.role === 'manager' ? 'manage' : 'research',
              clock(),
              b,
              'meeting',
            ),
          )
          const allMeetingAuto =
            auto && meetingPerms.length > 0 && meetingPerms.every((p) => p.rule === 'automatic')
          if (allMeetingAuto) {
            if (!g.approved.includes('meeting')) g.approved.push('meeting')
          } else {
            g.reason = 'Approve a planning meeting with the manager and researcher.'
            if (!g.approved.includes('meeting')) {
              g.pending = 'meeting'
              return
            }
            check(
              meetingPerms.every((p) => p.rule !== 'disabled'),
              'Meeting restricted.',
            )
          }
          g.room = startPlanning(
            planning,
            ownerId,
            project,
            reg,
            g.title,
            c.intake.review_json ? JSON.parse(String(c.intake.review_json)) : null,
            'meeting-' + g.id,
            undefined,
            g.id,
            (g.meetingRuns = []),
            s.policy,
          )
          if (allMeetingAuto) g.reason = 'Planning meeting running automatically.'
          return
        }
        let currentRoom = room()
        if (currentRoom && !currentRoom.decision && auto) {
          const meetingRuns = g.meetingRuns ?? []
          const allMeetingRunsDone =
            meetingRuns.length > 0 && meetingRuns.every((runId) => status(runId) === 'completed')
          if (allMeetingRunsDone) {
            currentRoom = maybeAutoAcceptRoom(c, g, currentRoom)
          }
        }
        if (currentRoom?.decision?.outcome !== 'accept') {
          if (
            !auto ||
            g.reason === 'Waiting for DAM' ||
            g.reason === 'Waiting for Bob Shell'
          ) {
            g.reason = 'Waiting for planning acceptance in Rooms.'
          }
          continue
        }
      }
      if (t.action === 'implement' || t.action === 'review') {
        if (!auto || repoAttached) {
          const evidence = trace()
          if (!evidence.spec) {
            g.reason = evidence.reason
            continue
          }
        }
      }
      if (decision.rule === 'approval' && !g.approved.includes(t.id)) {
        g.pending ??= t.id
        g.reason = 'Owner approval required.'
        continue
      }
      if (capacity >= project.limits.maxConcurrentRuns) {
        g.reason = 'Waiting for project capacity.'
        break
      }
      const binding = team.find((b) => b.bindingId === t.binding)!
      check(
        (!binding.flavour.maxSpendUsd || s.policy.spend <= binding.flavour.maxSpendUsd) &&
          (!binding.flavour.maxTokens || s.policy.tokens <= binding.flavour.maxTokens),
        'Reservation exceeds agent limits.',
      )
      const memoryItems = memory.recall({ projectId: id, ownerId })
      const seenMemoryIds = new Set<string>()
      const addReviewed = (records: typeof memoryItems.decisions, cap: number): string[] => {
        const out: string[] = []
        for (const r of records) {
          if (out.length >= cap) break
          if (r.projectId !== id || r.trustStatus !== 'reviewed' || seenMemoryIds.has(r.id)) continue
          seenMemoryIds.add(r.id)
          out.push(r.summary.slice(0, 400))
        }
        return out
      }
      const evidence = [
        ...addReviewed([...memoryItems.decisions, ...memoryItems.handoffs], 4),
        ...addReviewed(memoryItems.failedApproaches, 2),
        ...memory
          .listAgentPrivateNotes({ projectId: id, bindingId: t.binding, ownerId, limit: 3 })
          .map((r) => r.summary.slice(0, 400)),
      ]
      if (t.action === 'spec') {
        evidence.push(
          room()!.decision!.rationale,
          'OpenSpec requirement rule: every ### Requirement: statement MUST contain uppercase SHALL or MUST (RFC 2119) and at least one #### Scenario: block, and keep each requirement description concise (under 400 characters) with examples, schemas, tables, and edge cases inside #### Scenario: blocks (or design.md) so openspec validate --strict passes with zero errors or warnings.',
        )
        if (g.amendment)
          evidence.push(
            'Revise the prior spec using demo feedback',
            g.amendment.previousSpec,
            ...g.amendment.feedback,
          )
      }
      if (t.action === 'spec' || t.action === 'implement')
        evidence.push('OpenSpec change ID: goal-' + g.id)
      if (t.action === 'implement')
        evidence.push(
          'File scope rule: every file path in your JSON proposal MUST start with src/, tests/, or docs/ (never root package.json or README.md), with unique paths across steps and valid JSON {"files":[{"path":"...","content":"..."}]}. Keep code concise and complete (under 25,000 characters total) and return the JSON directly without spending turns on redundant workspace exploration.',
        )
      if (t.action === 'implement' && g.implFeedback?.length)
        evidence.push(
          'Revise the implementation using owner PR redo feedback:',
          ...g.implFeedback,
        )
      const profile = reg.profiles.find((p) => p.id === binding.profileId)
      check(profile, 'Agent profile missing.')
      evidence.push(
        JSON.stringify({
          personality: profile.personality,
          skills: profile.skills.map((x) => [x.id, x.version]),
          instructions: binding.flavour.instructionsSummary,
          revision: reg.revision,
        }),
      )
      if (t.action === 'manage')
        evidence.push(
          JSON.stringify({
            team: team.map((b) => ({ binding: b.bindingId, role: b.role })),
            level: project.autonomyLevel,
            limits: project.limits,
          }),
          'Rules: Never assign a review step to the binding that authors spec or implement (if only one independent reviewer exists in the team, include one review step using that independent reviewer). Keep each instruction, check, and rationale concise (under 1000 characters).',
        )
      else
        evidence.push(
          t.instruction,
          t.check,
          ...g.steps.filter((x) => t.depends.includes(x.id)).map((x) => x.output!.slice(0, 6000)),
        )
      const receipt = supervisor.dispatch(
        {
          projectId: id,
          bindingId: t.binding,
          taskLabel: 'Goal · ' + t.id,
          room:
            t.action === 'manage'
              ? 'management'
              : t.action === 'spec'
                ? 'design'
                : t.action === 'implement'
                  ? binding.role === 'ui'
                    ? 'ui'
                    : 'backend'
                  : t.action,
          isReviewTask: t.action === 'review',
          estimatedSpendUsd: s.policy.spend,
          estimatedTokens: s.policy.tokens,
          idempotencyKey:
            g.id +
            '-' +
            t.id +
            '-' +
            (t.attempt ?? 0) +
            (g.amendment ? '-r' + g.amendment.revision : '') +
            (g.implRevision && (t.action === 'implement' || t.action === 'review')
              ? '-ir' + g.implRevision
              : ''),
        },
        ownerId,
        {
          managerId: g.id,
          roomId: g.id,
          stage: t.action,
          goal: g.title,
          role: binding.role,
          evidence,
        },
      )
      check(receipt.accepted && receipt.runId, 'Run rejected.')
      t.run = receipt.runId
      capacity++
    }
  }
  function requestApproval(c: Context, s: State) {
    const g = s.goal
    if (!g || !g.pending || g.status !== 'active' || !o.inbox) return
    const task = g.steps.find((t) => t.id === g.pending)
    const key = 'goal-' + hash([g.id, g.registry, g.pending, s.epoch ?? 0])
    const { request } = o.inbox.createRequest({
      id: key,
      dedupeKey: key,
      projectId: c.id,
      projectName: c.project.name,
      priority: 'high',
      riskCategory: sensitive(g, task) ? 'security' : 'spending',
      title: 'Approve ' + g.pending + ' · ' + g.title.slice(0, 80),
      whatIsBlocked: task?.instruction ?? 'Two planning participants',
      whatWasTried: [g.rationale ?? 'Checked team and project permission'],
      parallelWorkContinuing: g.steps.filter((t) => t.run && !t.output).map((t) => t.id),
      exactDecision: task
        ? 'Allow ' +
          task.binding +
          ' to ' +
          task.action +
          ' for ' +
          g.title +
          '? Check: ' +
          task.check
        : 'Start a planning room for ' + g.title + '?',
      options: [
        {
          id: 'approve',
          label: 'Approve',
          consequence: 'Permit this step within current project limits.',
          requiresOwnerAuth: true,
        },
        {
          id: 'pause',
          label: 'Pause',
          consequence: 'Hold this goal for review.',
          requiresOwnerAuth: true,
        },
      ],
      effortEstimate: 'Review before dispatch',
      deadlineAt: new Date(clock() + 86400000).toISOString(),
      preAuthorizedReversibleFallback: null,
      fallbackOwner: null,
      revisitAt: null,
      secureProviderUrl: null,
      verification: {
        kind: 'receipt_match',
        description: 'Match owner, goal, step and current policy.',
        lastCheckedAt: null,
        passed: null,
        failureReason: null,
      },
      linkedRunIds: g.steps.flatMap((t) => (t.run ? [t.run] : [])),
    })
    g.request = key
    if (Date.parse(request.deadlineAt) <= clock()) {
      g.status = 'paused'
      g.reason = 'Approval expired. Resume to request a new decision.'
      return
    }
    const receipt = o.inbox
      .getSnapshot(ownerId)
      .receipts.find(
        (r) => r.requestId === key && r.verified && r.actor === ownerId && r.resumeDispatched,
      )
    if (!receipt) return
    if (receipt.optionId === 'approve') g.approved.push(g.pending)
    else g.status = 'paused'
    g.pending = undefined
    g.request = undefined
  }
  function reconcileIssueRevision(c: Context, s: State) {
    const g = s.goal
    const rev = g?.issueRevision
    if (!g || !rev || rev.status !== 'drafting' || !rev.run) return
    const runRecord = c.runs.runs.find((x) => x.projectId === c.id && x.runId === rev.run)
    if (!runRecord) return
    const nowIso = new Date(clock()).toISOString()
    if (runRecord.state === 'failed' || runRecord.state === 'cancelled') {
      const detail =
        runRecord.blocker?.trim() || runRecord.handoffSummary?.trim() || runRecord.state
      rev.status = 'failed'
      rev.error = sanitizeSummary(detail, 280)
      rev.updatedAt = nowIso
      return
    }
    if (runRecord.state !== 'completed') return
    const row = db
      .prepare('SELECT output,error FROM manager_results WHERE project=? AND goal=? AND run=?')
      .get(c.id, g.id, rev.run)
    if (!row?.output) {
      rev.status = 'failed'
      rev.error = String(row?.error ?? 'Issue revision returned no usable output.')
      rev.updatedAt = nowIso
      return
    }
    try {
      const draft = parseIssueRevisionJson(String(row.output))
      rev.status = 'ready'
      rev.draft = draft
      rev.error = undefined
      rev.updatedAt = nowIso
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Invalid issue revision output.'
      rev.status = 'failed'
      rev.error = sanitizeSummary(detail, 280)
      rev.updatedAt = nowIso
    }
  }
  const lastTickErrorByProject = new Map<string, string>()
  const inFlightAutoPublish = new Map<string, Promise<void>>()
  const autoPublishCooldown = new Map<string, number>()
  const inFlightWorkspaceSetup = new Set<string>()
  const inFlightWorkspacePromises = new Map<string, Promise<void>>()
  const workspaceSetupCooldown = new Map<string, number>()
  const workspaceSetupError = new Map<string, string>()
  function findAutoWorkspaceCandidate(
    c: Context,
    s: State,
  ): { projectId: string; goal: string; repoFullName: string } | null {
    const g = s.goal
    if (
      !o.workspace ||
      !g ||
      g.status !== 'active' ||
      g.registry !== c.reg.revision ||
      !isL4Auto(c.project, s.policy)
    ) {
      return null
    }
    const repoFullName = getGitHubRepoName(c)
    if (!repoFullName) return null
    if (o.workspace.isReady(c.id)) {
      workspaceSetupCooldown.delete(c.id)
      workspaceSetupError.delete(c.id)
      return null
    }
    return { projectId: c.id, goal: g.id, repoFullName }
  }
  function scheduleAutoWorkspace(
    candidate: NonNullable<ReturnType<typeof findAutoWorkspaceCandidate>>,
  ) {
    const { projectId, goal, repoFullName } = candidate
    if (inFlightWorkspaceSetup.has(projectId)) return
    const cooldownUntil = workspaceSetupCooldown.get(projectId) ?? 0
    if (clock() < cooldownUntil) return
    inFlightWorkspaceSetup.add(projectId)
    const promise = o
      .workspace!.ensureReady(projectId, repoFullName)
      .then(() => {
        workspaceSetupCooldown.delete(projectId)
        workspaceSetupError.delete(projectId)
        logInfo('manager_auto_workspace_ready', {
          projectId,
          goalId: goal,
          repo: repoFullName,
        })
      })
      .catch((error) => {
        workspaceSetupCooldown.set(projectId, clock() + 60_000)
        const detail = error instanceof Error ? error.message : String(error)
        const reason = sanitizeSummary(`Workspace setup failed: ${detail}`, 220)
        workspaceSetupError.set(projectId, reason)
        logError('manager_auto_workspace_error', {
          projectId,
          goalId: goal,
          repo: repoFullName,
          error: formatLogError(error),
        })
        try {
          store.transaction(() => {
            const s = load(projectId)
            if (
              s.goal?.id === goal &&
              s.goal.status === 'active' &&
              s.goal.reason !== reason
            ) {
              s.goal.reason = reason
              save(projectId, s, reason)
            }
          })
        } catch {
          // Never mask workspace setup error handling.
        }
      })
      .finally(() => {
        inFlightWorkspaceSetup.delete(projectId)
        inFlightWorkspacePromises.delete(projectId)
      })
    inFlightWorkspacePromises.set(projectId, promise)
  }
  async function flushAutoWorkspace() {
    while (inFlightWorkspacePromises.size > 0) {
      await Promise.allSettled([...inFlightWorkspacePromises.values()])
    }
  }
  function findAutoPublishCandidate(
    c: Context,
    s: State,
  ): {
    stage: 'issue' | 'spec' | 'implementation'
    projectId: string
    goal: string
    provider: Goal['provider']
    registry: number
    revision: number
  } | null {
    const g = s.goal
    if (
      !g ||
      g.status !== 'active' ||
      !g.room ||
      g.registry !== c.reg.revision ||
      !isL4Auto(c.project, s.policy) ||
      !hasGitHubRepo(c)
    ) {
      return null
    }
    const binding = c.team.find((b) => b.bindingId === g.steps[0]?.binding)
    if (!binding) return null
    const roomView = rooms
      .getSnapshot({ projectId: c.id, ownerId })
      .rooms.find(
        (r) =>
          r.id === g.room &&
          r.projectId === c.id &&
          r.kind === 'planning' &&
          r.question === g.title,
      )
    if (roomView?.decision?.outcome !== 'accept') return null
    const intent = roomView.issueIntents.find(
      (i) => i.decisionId === roomView.decision?.decisionId && i.projectId === c.id,
    )
    if (!intent) return null
    if (demos(c.id, g).pending.length > 0) return null
    const snap = delivery.getSnapshot({ projectId: c.id })
    const change = 'goal-' + g.id
    const trace = snap.traces.find((t) => t.decisionId === intent.decisionId)
    if (!trace) {
      if (
        permission(c.project, s.policy, 'publish', clock(), binding, 'issue', false).rule !==
        'automatic'
      ) {
        return null
      }
      return {
        stage: 'issue',
        projectId: c.id,
        goal: g.id,
        provider: g.provider,
        registry: g.registry,
        revision: s.revision,
      }
    }
    if (trace.changeId !== change || trace.archivedOnce || trace.stage === 'rolled_back') {
      return null
    }
    const specStep = g.steps.find((t) => t.action === 'spec')
    if (!specStep?.output) return null
    const candidates = snap.candidates.filter(
      (p) =>
        p.changeId === change &&
        p.policyVersion === version(g) &&
        p.kind === 'spec' &&
        p.mergeQueueStatus !== 'rejected',
    )
    if (candidates.length === 0) {
      if (
        permission(c.project, s.policy, 'publish', clock(), binding, 'spec', false).rule !==
        'automatic'
      ) {
        return null
      }
      return {
        stage: 'spec',
        projectId: c.id,
        goal: g.id,
        provider: g.provider,
        registry: g.registry,
        revision: s.revision,
      }
    }
    const mergedSpec = candidates.find((p) => p.mergeQueueStatus === 'merged')
    const work = g.steps.filter((t) => t.action === 'implement')
    const implCandidates = snap.candidates.filter(
      (p) =>
        p.changeId === change &&
        p.policyVersion === version(g) &&
        p.kind === 'implementation' &&
        p.mergeQueueStatus !== 'rejected',
    )
    if (
      trace.specApproved &&
      mergedSpec?.mergedCommitSha &&
      trace.approvedSpecDigest === 'sha256:' + hash(specStep.output) &&
      work.length > 0 &&
      g.steps.every((t) => t.output) &&
      implCandidates.length === 0 &&
      verified(
        snap,
        c.id,
        roomView,
        rooms.getSnapshot({ projectId: c.id, ownerId }).rooms,
        change,
        g,
      ).spec &&
      permission(c.project, s.policy, 'publish', clock(), binding, 'implementation', false).rule ===
        'automatic'
    ) {
      return {
        stage: 'implementation',
        projectId: c.id,
        goal: g.id,
        provider: g.provider,
        registry: g.registry,
        revision: s.revision,
      }
    }
    return null
  }
  function scheduleAutoPublish(
    candidate: NonNullable<ReturnType<typeof findAutoPublishCandidate>>,
  ) {
    const key = `${candidate.projectId}:${candidate.goal}:${candidate.stage}`
    if (inFlightAutoPublish.has(key)) return
    const cooldownUntil = autoPublishCooldown.get(key) ?? 0
    if (clock() < cooldownUntil) return
    const promise = publish(ownerId, candidate, () => true)
      .then(() => {
        autoPublishCooldown.delete(key)
      })
      .catch((error) => {
        autoPublishCooldown.set(key, clock() + 60_000)
        const detail = error instanceof Error ? error.message : String(error)
        const reason = sanitizeSummary(
          `Auto-publish ${candidate.stage} failed: ${detail}`,
          220,
        )
        logError('manager_auto_publish_error', {
          projectId: candidate.projectId,
          goalId: candidate.goal,
          stage: candidate.stage,
          error: formatLogError(error),
        })
        try {
          store.transaction(() => {
            const s = load(candidate.projectId)
            if (
              s.goal?.id === candidate.goal &&
              s.goal.status === 'active' &&
              s.goal.reason !== reason
            ) {
              s.goal.reason = reason
              save(candidate.projectId, s, reason)
            }
          })
        } catch {
          // Never mask auto-publish error handling.
        }
      })
      .finally(() => {
        inFlightAutoPublish.delete(key)
      })
    inFlightAutoPublish.set(key, promise)
  }
  async function flushAutoPublish() {
    while (inFlightAutoPublish.size > 0 || inFlightWorkspacePromises.size > 0) {
      await Promise.allSettled([
        ...inFlightAutoPublish.values(),
        ...inFlightWorkspacePromises.values(),
      ])
    }
  }
  function tick() {
    for (const { project } of db.prepare('SELECT project FROM manager_projects').all()) {
      const id = String(project)
      try {
        let pendingWorkspace: ReturnType<typeof findAutoWorkspaceCandidate> = null
        let pendingPublish: ReturnType<typeof findAutoPublishCandidate> = null
        store.transaction(() => {
          const s = load(id)
          if (terminal(s.goal) && !s.queue.length && !unattended(s.policy)) return
          const before = hash(s)
          const c = context(id)
          reconcileIssueRevision(c, s)
          advance(c, s)
          requestApproval(c, s)
          if (before !== hash(s)) {
            save(id, s, s.goal?.reason || 'Cycle started')
            logInfo('manager_tick_updated', {
              projectId: id,
              goalStatus: s.goal?.status ?? undefined,
              reason: s.goal?.reason ?? undefined,
            })
          }
          pendingWorkspace = findAutoWorkspaceCandidate(c, s)
          pendingPublish = findAutoPublishCandidate(c, s)
        })
        if (pendingWorkspace) scheduleAutoWorkspace(pendingWorkspace)
        if (pendingPublish) scheduleAutoPublish(pendingPublish)
        lastTickErrorByProject.delete(id)
      } catch (error) {
        const reason =
          error instanceof IntakeError
            ? sanitizeSummary(error.message, 200)
            : 'Check team, grants, budget or provider.'
        if (lastTickErrorByProject.get(id) !== reason) {
          lastTickErrorByProject.set(id, reason)
          logError('manager_tick_error', {
            projectId: id,
            reason,
            error: formatLogError(error),
          })
        }
        store.transaction(() => {
          const s = load(id)
          if (s.goal?.status === 'active' && s.goal.reason !== reason) {
            s.goal.reason = reason
            save(id, s, reason)
          }
        })
      }
    }
  }
  function demos(project: string, g: Goal) {
    return demoState(
      rooms.getSnapshot({ projectId: project, ownerId }).rooms,
      project,
      'goal-' + g.id,
      g.amendment,
    )
  }
  function amend(c: Context, s: State, g: Goal, cancellations: string[]) {
    ready(c, s.policy, g.provider)
    const ds = o.deliveryStore
    const trace = ds?.getTrace('goal-' + g.id)
    const spec = g.steps.find((t) => t.action === 'spec')
    check(
      ds &&
        trace &&
        trace.projectId === c.id &&
        !trace.archivedOnce &&
        trace.stage !== 'rolled_back' &&
        spec?.output &&
        g.registry === c.reg.revision,
      'An active specification and delivery trace are required.',
    )
    const { pending, ids } = demos(c.id, g)
    check(pending.length, 'No new demo amendment requested.')
    check(
      !trace.prIds.some((id) => ds.getPr(id)?.mergeQueueStatus === 'queued'),
      'Reconcile queued merges first.',
    )
    const prior = g.amendment
    g.amendment = {
      revision: (prior?.revision ?? 1) + 1,
      handled: [...(prior?.handled ?? []), ...pending.map((f) => f.key)],
      priorDemos: ids,
      feedback: pending.map((f) => sanitizeSummary(f.summary, 500)),
      previousSpec: spec.output.slice(0, 6000),
    }
    const reset = new Set<string>()
    for (const t of g.steps) {
      if (t !== spec && !t.depends.some((id) => reset.has(id))) continue
      if (t.run) {
        const run = c.runs.runs.find((r) => r.runId === t.run && r.projectId === c.id)
        check(
          run &&
            !run.requiresReconciliation &&
            ['queued', 'completed', 'failed', 'cancelled'].includes(run.state),
          'Reconcile active work before amending.',
        )
        if (run.state === 'queued') cancellations.push(t.run)
      }
      reset.add(t.id)
      delete t.output
      delete t.run
      delete t.attempt
    }
    g.approved = g.approved.filter((id) => !reset.has(id))
    g.pending = undefined
    g.request = undefined
    s.epoch = (s.epoch ?? 0) + 1
    if (g.status === 'paused') g.status = 'active'
    g.reason = 'Preparing spec revision ' + g.amendment.revision
    ds.updateTrace({
      ...trace,
      stage: 'spec_pr',
      specApproved: false,
      approvedSpecDigest: null,
      specDriftDetected: false,
      implementationPrsMerged: 0,
      updatedAt: new Date(clock()).toISOString(),
    })
  }
  function goalLinks(c: Context, g: Goal): GoalLinks | undefined {
    let repo: string | undefined
    if (c.intake.review_json) {
      try {
        const parsed = JSON.parse(String(c.intake.review_json)) as {
          report?: { repository?: { name?: string } }
        }
        const name = parsed?.report?.repository?.name?.trim()
        if (name) {
          repo = validateGitHubRepo(name)
        }
      } catch {
        // Ignore malformed or unsafe review_json metadata.
      }
    }
    const changeId = 'goal-' + g.id
    const snapshot = delivery?.getSnapshot?.({ projectId: c.id })
    const trace = snapshot?.traces.find((t) => t.changeId === changeId)
    const issueNumber = parseRefNumber(trace?.parentIssueId)
    const scoped =
      snapshot?.candidates.filter(
        (p) =>
          p.changeId === changeId &&
          p.policyVersion === version(g) &&
          p.mergeQueueStatus !== 'rejected',
      ) ?? []
    const fallback = g.amendment
      ? []
      : (snapshot?.candidates.filter(
          (p) => p.changeId === changeId && p.mergeQueueStatus !== 'rejected',
        ) ?? [])
    const pickLatest = (kind: 'spec' | 'implementation') => {
      const pool = scoped.length > 0 ? scoped : kind === 'spec' ? fallback : []
      return pool
        .filter((p) => p.kind === kind)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
    }
    const specPrNumber = parseRefNumber(pickLatest('spec')?.prId)
    const implPrNumber = parseRefNumber(pickLatest('implementation')?.prId)
    const links: GoalLinks = {}
    if (repo) links.repo = repo
    if (issueNumber !== undefined) {
      links.issueNumber = issueNumber
      if (repo) links.issueUrl = `https://github.com/${repo}/issues/${issueNumber}`
    }
    if (specPrNumber !== undefined) {
      links.specPrNumber = specPrNumber
      if (repo) links.specPrUrl = `https://github.com/${repo}/pull/${specPrNumber}`
    }
    if (implPrNumber !== undefined) {
      links.implPrNumber = implPrNumber
      if (repo) links.implPrUrl = `https://github.com/${repo}/pull/${implPrNumber}`
    }
    return Object.keys(links).length > 0 ? links : undefined
  }
  function command(owner: string, input: Request): ManagerView {
    check(
      owner === ownerId && input && typeof input.projectId === 'string',
      'Owner project required.',
    )
    const id = input.projectId
    const cancellations: string[] = []
    const response = store.transaction(() => {
      const c = context(id),
        s = load(id),
        action = input.action,
        g = s.goal
      const preview = action === 'preview'
      const policy = preview || action === 'apply' ? (input.policy as Policy) : s.policy
      if (preview) {
        check(!o.runtime || input.provider === runtime(), 'Runtime changed. Refresh the project.')
        validate(policy, c.project, c.team)
      }
      if (action !== 'status' && !preview) {
        const key = input.key
        check(typeof key === 'string' && /^[0-9a-f-]{36}$/.test(key), 'Request key required.')
        const old = db
          .prepare('SELECT digest FROM manager_commands WHERE project=? AND key=?')
          .get(id, key)
        if (old) check(old.digest === hash(input), 'Request key already used.')
        else {
          check(
            input.revision === s.revision && input.registry === c.reg.revision,
            'Stale settings. Refresh the goal.',
          )
          if (
            ![
              'cancel',
              'pause',
              'freeze',
              'remove_queued',
              'reorder_queue',
              'clear_queue',
            ].includes(String(action))
          ) {
            check(
              !o.runtime || input.provider === runtime(),
              'Runtime changed. Refresh the project.',
            )
            check(
              terminal(g) || g?.provider === runtime(),
              'Switch back to the original runtime first.',
            )
          }
          if (action === 'apply') {
            validate(policy, c.project, c.team)
            check(
              terminal(g) || policy.mode === s.policy.mode,
              'Finish the current goal before changing initiative.',
            )
            if (ledger) {
              ledger.recordLedgerEvent({
                projectId: id,
                idempotencyKey: buildIdempotencyKey('manager', 'policy_applied', key),
                actor: { actorId: owner, actorKind: 'owner' },
                correlationId: g?.id ?? id,
                source: 'manager',
                action: 'manager.policy_applied',
                eventType: 'policy_check',
                summary: `Manager policy updated (mode=${policy.mode}).`,
                result: 'succeeded',
                highRisk: true,
                payload: {
                  mode: policy.mode,
                  spend: policy.spend,
                  tokens: policy.tokens,
                  registryRevision: c.reg.revision,
                },
              })
            }
            if (policy.mode !== s.policy.mode) {
              s.cycles = 0
              s.next = 0
            }
            s.scheduleProvider = unattended(policy) ? runtime() : undefined
            s.policy = policy
            s.epoch = (s.epoch ?? 0) + 1
            if (g && !terminal(g)) {
              g.approved = g.room && g.approved.includes('meeting') ? ['meeting'] : []
              g.pending = undefined
              g.request = undefined
            }
          } else if (action === 'start') {
            const title = clean(input.title, 500, 'Goal title')
            if (terminal(s.goal)) {
              recordRecentGoal(s)
              begin(c, s, title)
              if (ledger && s.goal) {
                ledger.recordLedgerEvent({
                  projectId: id,
                  idempotencyKey: buildIdempotencyKey('manager', 'goal_started', key),
                  actor: { actorId: owner, actorKind: 'owner' },
                  correlationId: s.goal.id,
                  source: 'manager',
                  action: 'manager.goal_started',
                  eventType: 'delegation',
                  summary: `Manager goal ${s.goal.id} started: ${sanitizeSummary(s.goal.title, 120)}`,
                  result: 'succeeded',
                  highRisk: false,
                  evidenceRefs: [{ kind: 'goal', id: s.goal.id }],
                  payload: {
                    goalId: s.goal.id,
                    mode: s.goal.mode,
                    registryRevision: s.goal.registry,
                    managerBinding: s.goal.steps[0]?.binding ?? null,
                  },
                })
              }
            } else {
              const queued = enqueueGoal(s, title, 'owner')
              if (ledger) {
                ledger.recordLedgerEvent({
                  projectId: id,
                  idempotencyKey: buildIdempotencyKey('manager', 'goal_queued', key),
                  actor: { actorId: owner, actorKind: 'owner' },
                  correlationId: queued.id,
                  source: 'manager',
                  action: 'manager.goal_queued',
                  eventType: 'delegation',
                  summary: `Manager goal ${queued.id} queued: ${sanitizeSummary(queued.title, 120)}`,
                  result: 'succeeded',
                  highRisk: false,
                  evidenceRefs: [{ kind: 'goal', id: queued.id }],
                  payload: { goalId: queued.id, source: queued.source, queueLength: s.queue.length },
                })
              }
            }
          } else if (action === 'enqueue') {
            const title = clean(input.title, 500, 'Goal title')
            const source: QueuedGoal['source'] =
              input.source === 'continuous' || input.source === 'scheduled'
                ? input.source
                : 'owner'
            enqueueGoal(s, title, source)
            if (terminal(s.goal) && s.queue.length > 0) {
              const next = s.queue[0]
              recordRecentGoal(s)
              begin(c, s, next.title)
              s.queue.shift()
              if (ledger && s.goal) {
                ledger.recordLedgerEvent({
                  projectId: id,
                  idempotencyKey: buildIdempotencyKey('manager', 'goal_started', key),
                  actor: { actorId: owner, actorKind: 'owner' },
                  correlationId: s.goal.id,
                  source: 'manager',
                  action: 'manager.goal_started',
                  eventType: 'delegation',
                  summary: `Manager goal ${s.goal.id} started from queue: ${sanitizeSummary(s.goal.title, 120)}`,
                  result: 'succeeded',
                  highRisk: false,
                  evidenceRefs: [{ kind: 'goal', id: s.goal.id }],
                  payload: {
                    goalId: s.goal.id,
                    mode: s.goal.mode,
                    registryRevision: s.goal.registry,
                    managerBinding: s.goal.steps[0]?.binding ?? null,
                  },
                })
              }
            }
          } else if (action === 'remove_queued') {
            const goalId = clean(input.goalId, 100, 'Queued goal ID')
            const idx = s.queue.findIndex((item) => item.id === goalId)
            check(idx !== -1, 'Queued goal not found.')
            s.queue.splice(idx, 1)
          } else if (action === 'reorder_queue') {
            const goalId = clean(input.goalId, 100, 'Queued goal ID')
            const idx = s.queue.findIndex((item) => item.id === goalId)
            check(idx !== -1, 'Queued goal not found.')
            let target: number
            if (input.direction === 'up') {
              target = Math.max(0, idx - 1)
            } else if (input.direction === 'down') {
              target = Math.min(s.queue.length - 1, idx + 1)
            } else if (typeof input.index === 'number' && Number.isSafeInteger(input.index)) {
              check(
                input.index >= 0 && input.index < s.queue.length,
                'Invalid queue index.',
              )
              target = input.index
            } else {
              check(false, 'Provide direction ("up" | "down") or index.')
            }
            const [item] = s.queue.splice(idx, 1)
            s.queue.splice(target, 0, item)
          } else if (action === 'clear_queue') {
            s.queue = []
          } else if (action === 'freeze' || action === 'unfreeze') {
            if (ledger) {
              ledger.recordLedgerEvent({
                projectId: id,
                idempotencyKey: buildIdempotencyKey('manager', action, key),
                actor: { actorId: owner, actorKind: 'owner' },
                correlationId: g?.id ?? id,
                source: 'manager',
                action: action === 'freeze' ? 'manager.project_frozen' : 'manager.project_unfrozen',
                eventType: 'human_intervention',
                summary: `Manager ${action} control executed for project ${id}.`,
                result: 'succeeded',
                highRisk: true,
                payload: { action, projectId: id },
              })
            }
            check(
              supervisor.executeProjectCommand(
                id,
                {
                  command: action,
                  reason: 'Manager project control',
                  confirmed: true,
                  idempotencyKey: key,
                },
                ownerId,
              ).accepted,
              'Control rejected.',
            )
          } else {
            check(g && !terminal(g) && input.goal === g.id, 'Goal unavailable.')
            if (action === 'cancel') {
              g.status = 'cancelling'
              g.reason = 'Awaiting confirmed cancellation'
              for (const run of [
                ...g.steps.flatMap((t) => (t.run ? [t.run] : [])),
                ...(g.meetingRuns ?? []),
              ]) {
                const state = c.runs.runs.find((x) => x.runId === run)?.state
                if (
                  state &&
                  !['cancelled', 'completed', 'failed', 'cancel_requested'].includes(state)
                )
                  cancellations.push(run)
              }
            } else {
              check(g.status !== 'cancelling', 'Cancellation pending.')
              if (action === 'amend') amend(c, s, g, cancellations)
              else if (action === 'issue_satisfy') {
                const links = goalLinks(c, g)
                check(links?.issueNumber, 'Publish a parent issue first.')
                const nowIso = new Date(clock()).toISOString()
                g.issueReview = {
                  status: 'satisfied',
                  issueNumber: links.issueNumber,
                  reviewedAt: nowIso,
                }
                if (g.issueRevision && g.issueRevision.status !== 'drafting') {
                  g.issueRevision = undefined
                }
                if (ledger) {
                  ledger.recordLedgerEvent({
                    projectId: id,
                    idempotencyKey: buildIdempotencyKey('manager', 'issue_satisfied', g.id, key),
                    actor: { actorId: owner, actorKind: 'owner' },
                    correlationId: g.id,
                    source: 'manager',
                    action: 'manager.issue_satisfied',
                    eventType: 'review',
                    summary: `Owner marked issue #${links.issueNumber} satisfied for goal ${g.id}.`,
                    result: 'succeeded',
                    highRisk: false,
                    evidenceRefs: [{ kind: 'goal', id: g.id }],
                    payload: { goalId: g.id, issueNumber: links.issueNumber },
                  })
                }
              } else if (action === 'issue_revise') {
                const links = goalLinks(c, g)
                check(links?.issueNumber, 'Publish a parent issue first.')
                check(
                  g.issueRevision?.status !== 'drafting',
                  'An issue revision is already in progress.',
                )
                const mode = input.mode === 'replace' ? 'replace' : 'modify'
                const feedback = clean(input.feedback, 1000, 'Issue feedback')
                const managerBinding = c.team.find((b) => b.bindingId === g.steps[0]?.binding)
                check(managerBinding, 'Manager agent unavailable.')
                check(
                  permission(
                    c.project,
                    s.policy,
                    'manage',
                    clock(),
                    managerBinding,
                    'issue_revision',
                  ).rule !== 'disabled',
                  'Manager revision restricted.',
                )
                const evidence: string[] = [
                  `Current parent issue: #${links.issueNumber}`,
                  `Requested mode: ${mode === 'replace' ? 'close and reopen new issue' : 'modify existing issue'}`,
                  `Owner feedback: ${feedback}`,
                ]
                for (const step of g.steps) {
                  if (step.action === 'research' && step.output) {
                    evidence.push(`Research (${step.id}): ${step.output.slice(0, 3000)}`)
                  }
                }
                if (g.room) {
                  const roomView = rooms
                    .getSnapshot({ projectId: id, ownerId })
                    .rooms.find((r) => r.id === g.room)
                  for (const pos of roomView?.revealedPositions ?? []) {
                    evidence.push(`Planning room (${pos.role}, ${pos.stance}): ${pos.summary}`)
                  }
                }
                const revId = randomUUID()
                const receipt = supervisor.dispatch(
                  {
                    projectId: id,
                    bindingId: managerBinding.bindingId,
                    taskLabel: `Revise issue #${links.issueNumber}`,
                    room: 'management',
                    isReviewTask: false,
                    estimatedSpendUsd: s.policy.spend,
                    estimatedTokens: s.policy.tokens,
                    idempotencyKey: `issue-rev-${g.id}-${revId}`,
                  },
                  ownerId,
                  {
                    managerId: g.id,
                    roomId: g.room ?? g.id,
                    stage: 'issue_revision',
                    goal: g.title,
                    role: managerBinding.role,
                    evidence,
                  },
                )
                check(receipt.accepted && receipt.runId, 'Issue revision run rejected.')
                const nowIso = new Date(clock()).toISOString()
                g.issueReview = {
                  status: 'dissatisfied',
                  issueNumber: links.issueNumber,
                  feedback,
                  reviewedAt: nowIso,
                }
                g.issueRevision = {
                  id: revId,
                  issueNumber: links.issueNumber,
                  mode,
                  feedback,
                  status: 'drafting',
                  run: receipt.runId,
                  requestedAt: nowIso,
                  updatedAt: nowIso,
                }
              } else if (action === 'retry') {
                check(g.status === 'paused' && g.registry === c.reg.revision, 'Pause before retry.')
                const t = g.steps.find((x) => x.id === input.step)
                check(t && t.run && !t.output && (t.attempt ?? 0) < 2, 'No retry available.')
                const prior = c.runs.runs.find((r) => r.runId === t.run && r.projectId === id)
                check(
                  prior &&
                    ['completed', 'failed', 'cancelled'].includes(prior.state) &&
                    !prior.requiresReconciliation,
                  'Reconcile the prior run first.',
                )
                t.attempt = (t.attempt ?? 0) + 1
                t.run = undefined
                g.approved = g.approved.filter((key) => key !== t.id)
                s.epoch = (s.epoch ?? 0) + 1
                g.pending = undefined
                g.request = undefined
                g.status = 'active'
                g.reason = 'Retrying ' + t.id
              } else if (action === 'pause') g.status = 'paused'
              else if (action === 'resume') {
                check(
                  g.status === 'paused' && g.registry === c.reg.revision,
                  'Restart the goal after registry changes.',
                )
                s.epoch = (s.epoch ?? 0) + 1
                g.pending = undefined
                g.request = undefined
                g.status = 'active'
              } else if (action === 'approve') {
                check(!o.inbox, 'Approve this request in Inbox.')
                check(
                  g.status === 'active' &&
                    g.pending &&
                    input.step === g.pending &&
                    g.registry === c.reg.revision,
                  'Approval expired.',
                )
                g.approved.push(g.pending)
                g.pending = undefined
              } else check(false, 'Unknown goal command.')
            }
          }
          save(id, s, String(action))
          db.prepare('INSERT INTO manager_commands VALUES(?,?,?)').run(id, key, hash(input))
        }
      }
      const binding = c.team.find((b) => b.bindingId === input.binding)
      const links = s.goal ? goalLinks(c, s.goal) : undefined
      let goalView: Goal | undefined
      if (s.goal) {
        const enrichedSteps = s.goal.steps.map((t) => {
          if (!t.run) return t
          const runRecord = c.runs.runs.find((x) => x.projectId === c.id && x.runId === t.run)
          const runState = runRecord?.state
          const needsError =
            !t.output &&
            (runState === 'failed' || runState === 'cancelled' || runState === 'blocked')
          const error = needsError ? stepFailureDetail(c, s.goal!, t) || undefined : undefined
          return {
            ...t,
            ...(runState ? { runState } : {}),
            ...(error ? { error } : {}),
          }
        })
        let reason = s.goal.reason
        if (s.goal.status === 'paused') {
          const bareMatch = /^(.*)\s+(failed|cancelled)$/.exec(reason)
          if (bareMatch) {
            const matched = enrichedSteps.find((t) => t.id === bareMatch[1] && t.error)
            if (matched?.error) {
              reason = `${reason}: ${matched.error}`
            }
          }
        }
        goalView = {
          ...s.goal,
          reason,
          steps: enrichedSteps,
          ...(links ? { links } : {}),
        }
      }
      return {
        provider: runtime(),
        scheduleProvider: s.scheduleProvider,
        version: 1 as const,
        revision: s.revision,
        registry: c.reg.revision,
        policy,
        goal: goalView,
        queue: s.queue ?? [],
        recentGoals: s.recentGoals ?? [],
        amendmentRequested:
          !!s.goal?.room && !terminal(s.goal) && demos(id, s.goal).pending.length > 0,
        events: s.events,
        bindings: c.team.map((b) => ({ id: b.bindingId, role: b.role })),
        effective: actions.map((action) => ({
          action,
          ...permission(
            c.project,
            policy,
            action,
            clock(),
            binding,
            typeof input.task === 'string' ? input.task : undefined,
          ),
        })),
        spend: c.control?.budget.spendUsd ?? 0,
        tokens: c.control?.budget.tokensUsed ?? 0,
        frozen: c.control?.dispatchState === 'frozen',
        githubConfigured: Boolean(o.github),
      }
    })
    for (const run of cancellations)
      void supervisor
        .executeRunCommand(
          run,
          {
            command: 'cancel',
            confirmed: true,
            reason:
              input.action === 'amend' ? 'Superseded by spec amendment' : 'Goal cancelled by owner',
            idempotencyKey: 'cancel-' + run,
          },
          ownerId,
        )
        .catch(() => {
          /* Runs remains authoritative until confirmed. */
        })
    return response
  }
  async function publish(owner: string, input: Request, session: () => boolean) {
    const remote = o.github
    check(
      owner === ownerId && remote && o.deliveryStore && typeof input.projectId === 'string',
      'Configure scoped GitHub publication.',
    )
    const id = input.projectId
    logInfo('manager_publish_started', { projectId: id })
    const c = context(id),
      s = load(id),
      g = s.goal
    const isIssueUpdate =
      input.stage === 'issue_modify' ||
      input.stage === 'issue_replace' ||
      input.stage === 'redo_spec' ||
      input.stage === 'redo_implementation'
    check(
      g &&
        (!o.runtime || input.provider === runtime()) &&
        g.id === input.goal &&
        (isIssueUpdate ? !terminal(g) : g.status === 'active') &&
        g.room &&
        g.registry === c.reg.revision &&
        s.revision === input.revision &&
        input.registry === g.registry,
      'Stale publication request.',
    )
    const room = rooms
      .getSnapshot({ projectId: id, ownerId })
      .rooms.find(
        (r) =>
          r.id === g.room && r.projectId === id && r.kind === 'planning' && r.question === g.title,
      )
    const intent = room?.issueIntents.find(
      (i) => i.decisionId === room.decision?.decisionId && i.projectId === id,
    )
    check(
      room?.decision?.outcome === 'accept' && intent && c.intake.review_json,
      'A reviewed repository and accepted decision are required.',
    )
    adoptPriorGoalTrace(c, g, room)
    const repository = JSON.parse(String(c.intake.review_json)).report.repository
    const change = 'goal-' + g.id
    const safeIssueText = (
      value: string | null | undefined,
      maxLen: number,
    ): string | undefined => {
      if (!value) return undefined
      const cleaned = sanitizeSummary(value, maxLen).trim()
      if (!cleaned || cleaned.includes('[redacted]')) return undefined
      return cleaned
    }
    const rawIntentTitle = intent.title.trim()
    const baseTitle =
      /^(?:follow-up )?planning meeting$/i.test(rawIntentTitle) && g.title.trim()
        ? g.title.trim()
        : rawIntentTitle
    const fullTitle = clean(baseTitle, 500, 'Issue title')
    const shortTitle = shortenTitle(fullTitle, 120)
    const rationale = safeIssueText(g.rationale, 1200)
    const researchFindings = g.steps
      .filter((step) => step.action === 'research' && step.output)
      .flatMap((step) => {
        const summaryText = safeIssueText(step.output, 2000)
        return summaryText ? [{ stepId: step.id, summary: summaryText }] : []
      })
    const roomPositions = (room?.revealedPositions ?? []).flatMap((pos) => {
      const summaryText = safeIssueText(pos.summary, 600)
      if (!summaryText) return []
      return [
        {
          role: pos.role,
          stance: pos.stance,
          summary: summaryText,
          proposedAction: safeIssueText(pos.proposedAction, 300) ?? null,
        },
      ]
    })
    const actionItems = (room?.decision?.actionItems ?? []).flatMap((item) => {
      const summaryText = safeIssueText(item.summary, 300)
      if (!summaryText) return []
      return [
        {
          owner: safeIssueText(item.owner, 80) ?? item.owner,
          summary: summaryText,
          dueCondition: safeIssueText(item.dueCondition, 160),
        },
      ]
    })
    const dissent = (room?.decision?.dissent ?? []).flatMap((item) => {
      const text = safeIssueText(item, 300)
      return text ? [text] : []
    })
    const plannedSteps = g.steps
      .filter((step) => step.action !== 'manage')
      .flatMap((step) => {
        const instruction = safeIssueText(step.instruction, 300)
        if (!instruction) return []
        return [
          {
            id: step.id,
            action: step.action,
            instruction,
            check: safeIssueText(step.check, 200) ?? '',
          },
        ]
      })
    const target = {
      revision: g.amendment?.revision,
      repo: repository.name,
      repositoryId: repository.id,
      change,
      decision: intent.decisionId,
      title: shortTitle,
      summary: clean(intent.summary, 1500, 'Issue summary'),
      goal: shortTitle !== fullTitle ? fullTitle : g.title.trim(),
      ...(rationale ? { rationale } : {}),
      ...(researchFindings.length ? { researchFindings } : {}),
      ...(roomPositions.length ? { roomPositions } : {}),
      ...(actionItems.length ? { actionItems } : {}),
      ...(dissent.length ? { dissent } : {}),
      ...(plannedSteps.length ? { plannedSteps } : {}),
    }
    function guard() {
      const current = context(id),
        currentState = load(id)
      ready(current, currentState.policy, g?.provider)
      check(
        session() &&
          current.reg.revision === g!.registry &&
          currentState.revision === s.revision &&
          current.intake.review_json === c.intake.review_json,
        'Project or session changed.',
      )
      check(!demos(id, g!).pending.length, 'Demo reopened the spec gate. Amend the spec first.')
      const binding = current.team.find((b) => b.bindingId === g!.steps[0].binding)
      check(
        binding &&
          permission(
            current.project,
            currentState.policy,
            'publish',
            clock(),
            binding,
            String(input.stage),
          ).rule !== 'disabled',
        'Publication restricted.',
      )
    }
    guard()
    const stageName = String(input.stage)
    if (ledger && stageName !== 'verify') {
      // High-risk fail-closed guard before publishing issues/PRs/archives externally.
      ledger.recordLedgerEvent({
        projectId: id,
        idempotencyKey: buildIdempotencyKey('manager', `publish_${stageName}_requested`, g.id, s.revision, stageName),
        actor: { actorId: owner, actorKind: 'owner' },
        correlationId: g.id,
        source: 'manager',
        action: `manager.publish_${stageName}_requested`,
        eventType: 'release',
        summary: `Manager publish requested for goal ${g.id} (stage=${stageName}).`,
        result: 'recorded',
        highRisk: true,
        evidenceRefs: [{ kind: 'goal', id: g.id }],
        payload: {
          goalId: g.id,
          changeId: change,
          stage: stageName,
          repo: repository.name,
        },
      })
    }
    const snapshot = delivery.getSnapshot({ projectId: id })
    const candidates = snapshot.candidates.filter((p) => p.policyVersion === version(g))
    const trace = snapshot.traces.find((t) => t.decisionId === intent.decisionId)
    if (input.stage === 'issue') {
      check(!trace || trace.changeId === change, 'An existing decision already has a trace.')
      const number = await remote.issue(target, guard)
      guard()
      delivery.createTrace({
        changeId: change,
        projectId: id,
        decisionId: intent.decisionId,
        parentIssueId: '#' + number,
        title: target.title,
        riskTier: c.project.riskTier,
        autonomyLevel: c.project.autonomyLevel,
        specApproved: false,
        approvedSpecDigest: null,
        implementationPrsTotal: 1,
        shadowComparisonMode: false,
        idempotencyKey: 'trace-' + change,
      })
    } else {
      check(trace && trace.changeId === change, 'Publish this goal’s parent issue first.')
      check(trace.stage !== 'rolled_back', 'This goal’s delivery trace was rolled back.')
      check(!trace.archivedOnce, 'This goal is already archived.')
      if (input.stage === 'issue_modify' || input.stage === 'issue_replace') {
        const parentMatch = /^#(\d+)$/.exec(trace.parentIssueId)
        check(parentMatch, 'Invalid parent issue reference.')
        const currentIssueNumber = Number(parentMatch[1])
        const useDraft =
          input.useDraft !== false &&
          g.issueRevision?.status === 'ready' &&
          Boolean(g.issueRevision.draft)
        const feedback =
          safeIssueText(
            typeof input.feedback === 'string' && input.feedback.trim()
              ? input.feedback
              : g.issueRevision?.feedback,
            1000,
          ) ?? ''
        const draft = useDraft ? g.issueRevision!.draft! : undefined
        const effectiveTitle = draft ? shortenTitle(clean(draft.title, 500, 'Issue title'), 120) : target.title
        const effectiveSummary = draft ? clean(draft.summary, 1500, 'Issue summary') : target.summary
        const effectiveDetails = draft?.details ? safeIssueText(draft.details, 6000) : undefined
        const issueTarget = {
          ...target,
          title: effectiveTitle,
          summary: effectiveSummary,
          ...(effectiveDetails ? { revisionDetails: effectiveDetails } : {}),
          ...(feedback ? { ownerFeedback: feedback } : {}),
        }
        const revisionKey =
          typeof input.key === 'string' && input.key.trim()
            ? input.key.trim()
            : g.issueRevision?.id ?? randomUUID()
        const nowIso = new Date(clock()).toISOString()
        const ds = o.deliveryStore
        if (input.stage === 'issue_modify') {
          check(remote.updateIssue, 'GitHub issue updates are not configured.')
          await remote.updateIssue(issueTarget, currentIssueNumber, guard, revisionKey)
          guard()
          ds.updateTrace({
            ...trace,
            title: effectiveTitle,
            updatedAt: nowIso,
          })
          store.transaction(() => {
            const latest = load(id)
            if (latest.goal?.id === g.id) {
              latest.goal.issueReview = {
                status: 'revised',
                issueNumber: currentIssueNumber,
                ...(feedback ? { feedback } : {}),
                reviewedAt: nowIso,
              }
              if (latest.goal.issueRevision) {
                latest.goal.issueRevision = {
                  ...latest.goal.issueRevision,
                  status: 'applied',
                  updatedAt: nowIso,
                }
              }
              save(id, latest, `Revised issue #${currentIssueNumber}`)
            }
          })
        } else {
          check(remote.replaceIssue, 'GitHub issue replacement is not configured.')
          const newNumber = await remote.replaceIssue(
            issueTarget,
            currentIssueNumber,
            feedback,
            guard,
            revisionKey,
          )
          guard()
          ds.updateTrace({
            ...trace,
            parentIssueId: '#' + newNumber,
            parentIssueOpen: true,
            title: effectiveTitle,
            updatedAt: nowIso,
          })
          store.transaction(() => {
            const latest = load(id)
            if (latest.goal?.id === g.id) {
              latest.goal.issueReview = {
                status: 'replaced',
                issueNumber: newNumber,
                previousIssueNumber: currentIssueNumber,
                ...(feedback ? { feedback } : {}),
                reviewedAt: nowIso,
              }
              if (latest.goal.issueRevision) {
                latest.goal.issueRevision = {
                  ...latest.goal.issueRevision,
                  status: 'applied',
                  updatedAt: nowIso,
                }
              }
              save(id, latest, `Replaced issue #${currentIssueNumber} with #${newNumber}`)
            }
          })
        }
      } else if (input.stage === 'redo_spec' || input.stage === 'redo_implementation') {
        const isSpecRedo = input.stage === 'redo_spec'
        check(
          !snapshot.candidates.some(
            (p) => p.changeId === change && p.mergeQueueStatus === 'queued',
          ),
          'Reconcile queued merges first.',
        )
        check(
          !isSpecRedo ||
            !candidates.some(
              (p) => p.changeId === change && p.kind !== 'spec' && p.mergeQueueStatus === 'merged',
            ),
          'Cannot redo spec after an implementation PR has already merged.',
        )
        const matchingKind = candidates.filter(
          (p) => p.changeId === change && (isSpecRedo ? p.kind === 'spec' : p.kind === 'implementation'),
        )
        check(matchingKind.length > 0, 'No PR to redo.')
        const toClose = candidates.filter(
          (p) =>
            p.changeId === change &&
            p.mergeQueueStatus !== 'merged' &&
            p.mergeQueueStatus !== 'rejected' &&
            (isSpecRedo ? p.kind === 'spec' || p.kind === 'implementation' : p.kind === 'implementation'),
        )
        const feedback =
          safeIssueText(typeof input.feedback === 'string' ? input.feedback : '', 1000) ?? ''
        const redoKey =
          typeof input.key === 'string' && input.key.trim() ? input.key.trim() : randomUUID()
        for (const pr of toClose) {
          if (remote.closePr && /^pr-\d+$/.test(pr.prId)) {
            await remote.closePr(target, Number(pr.prId.slice(3)), feedback, guard, redoKey)
          }
        }
        guard()
        const nowIso = new Date(clock()).toISOString()
        const ds = o.deliveryStore
        ds.transaction(() => {
          const reason = feedback
            ? 'Redo requested: ' + feedback
            : 'Superseded by owner PR redo'
          for (const pr of toClose) {
            const stored = ds.getPr(pr.prId)
            if (
              stored &&
              stored.mergeQueueStatus !== 'merged' &&
              stored.mergeQueueStatus !== 'rejected'
            ) {
              for (const v of ds.listVerdictsByPr(pr.prId)) {
                if (v.eligible) {
                  ds.updateVerdict({
                    ...v,
                    eligible: false,
                    ineligibilityReason: reason,
                  })
                }
              }
              ds.updatePr({
                ...stored,
                eligibleApprovalCount: 0,
                peerReviewCheck: 'failed',
                unresolvedBlockers: [reason],
                mergeQueueStatus: 'rejected',
                staleReason: reason,
                updatedAt: nowIso,
              })
            }
          }
          const latestTrace = ds.getTrace(change)
          if (latestTrace) {
            ds.updateTrace(
              isSpecRedo
                ? {
                    ...latestTrace,
                    stage: 'spec_pr',
                    specApproved: false,
                    approvedSpecDigest: null,
                    specDriftDetected: false,
                    implementationPrsMerged: 0,
                    updatedAt: nowIso,
                  }
                : {
                    ...latestTrace,
                    stage: 'implementation_pr',
                    implementationPrsMerged: 0,
                    updatedAt: nowIso,
                  },
            )
          }
        })
        const queuedToCancel: string[] = []
        store.transaction(() => {
          const latest = load(id)
          const latestGoal = latest.goal
          if (!latestGoal || latestGoal.id !== g.id) return
          const reset = new Set<string>()
          if (isSpecRedo) {
            const specStep = latestGoal.steps.find((t) => t.action === 'spec')
            const prior = latestGoal.amendment
            latestGoal.amendment = {
              revision: (prior?.revision ?? 1) + 1,
              handled: prior?.handled ?? [],
              priorDemos: prior?.priorDemos ?? [],
              feedback: feedback
                ? [...(prior?.feedback ?? []), feedback]
                : (prior?.feedback ?? ['Owner requested a fresh OpenSpec PR.']),
              previousSpec: (specStep?.output ?? prior?.previousSpec ?? '').slice(0, 6000),
            }
            latestGoal.implRevision = undefined
            latestGoal.implFeedback = undefined
            for (const t of latestGoal.steps) {
              if (t !== specStep && !t.depends.some((dep) => reset.has(dep))) continue
              if (t.run) {
                const run = c.runs.runs.find((r) => r.runId === t.run && r.projectId === id)
                if (run?.state === 'queued') queuedToCancel.push(t.run)
              }
              reset.add(t.id)
              delete t.output
              delete t.run
              delete t.attempt
            }
            latestGoal.reason = `Redoing spec PR (revision ${latestGoal.amendment.revision})`
          } else {
            latestGoal.implRevision = (latestGoal.implRevision ?? 0) + 1
            if (feedback) {
              latestGoal.implFeedback = [...(latestGoal.implFeedback ?? []), feedback]
            }
            for (const t of latestGoal.steps) {
              if (t.action !== 'implement' && !t.depends.some((dep) => reset.has(dep))) continue
              if (t.run) {
                const run = c.runs.runs.find((r) => r.runId === t.run && r.projectId === id)
                if (run?.state === 'queued') queuedToCancel.push(t.run)
              }
              reset.add(t.id)
              delete t.output
              delete t.run
              delete t.attempt
            }
            latestGoal.reason = `Redoing implementation PR (revision ${latestGoal.implRevision})`
          }
          latestGoal.approved = latestGoal.approved.filter((stepId) => !reset.has(stepId))
          latestGoal.pending = undefined
          latestGoal.request = undefined
          latest.epoch = (latest.epoch ?? 0) + 1
          if (latestGoal.status === 'paused') latestGoal.status = 'active'
          save(id, latest, latestGoal.reason)
        })
        for (const runId of queuedToCancel) {
          void supervisor
            .executeRunCommand(
              runId,
              {
                command: 'cancel',
                confirmed: true,
                reason: 'Superseded by PR redo',
                idempotencyKey: 'cancel-' + runId,
              },
              ownerId,
            )
            .catch(() => {
              /* Runs remains authoritative until confirmed. */
            })
        }
      } else if (input.stage === 'archive') {
        const implementation = candidates.find(
          (p) =>
            p.changeId === change && p.kind === 'implementation' && p.mergeQueueStatus === 'merged',
        )
        check(
          implementation?.mergedCommitSha &&
            trace.implementationPrsMerged === trace.implementationPrsTotal,
          'Verify implementation merges first.',
        )
        const sha = await remote.archive(
          target,
          Number(trace.parentIssueId.slice(1)),
          implementation.mergedCommitSha,
        )
        guard()
        const updatedAt = new Date(clock()).toISOString()
        const receiptId = 'archive-' + change
        const archive = {
          ...trace,
          stage: 'archived' as const,
          archivedOnce: true,
          archiveCommitSha: sha,
          parentIssueOpen: false,
          updatedAt,
        }
        const receipt = {
          receiptId,
          changeId: change,
          kind: 'archived' as const,
          candidateSha: sha,
          specDigest: implementation.specDigest,
          actor: 'owner' as const,
          summary: 'Verified archive and parent closure on GitHub.',
          recordedAt: updatedAt,
        }
        const current = delivery.getSnapshot({ projectId: id })
        const evidence = verified(
          {
            ...current,
            traces: current.traces.map((t) => (t.changeId === change ? archive : t)),
            receipts: [...current.receipts, receipt],
          },
          id,
          room,
          rooms.getSnapshot({ projectId: id, ownerId }).rooms,
          change,
          g,
        )
        check(evidence.done, evidence.reason)
        const ds = o.deliveryStore
        ds.transaction(() => {
          check(
            ds.getTrace(change)?.updatedAt === trace.updatedAt,
            'Delivery changed. Refresh first.',
          )
          ds.insertReceipt(receipt)
          ds.updateTrace(archive)
        })
      } else if (input.stage === 'verify') {
        const pr = candidates.find(
          (p) =>
            p.changeId === change &&
            p.projectId === id &&
            p.mergeQueueStatus !== 'merged' &&
            p.mergeQueueStatus !== 'rejected' &&
            /^pr-\d+$/.test(p.prId),
        )
        check(pr, 'No outstanding candidate.')
        const sha = await remote.merged(target, Number(pr.prId.slice(3)), pr.headSha, pr.baseSha)
        guard()
        recordHumanMerge(o.deliveryStore, pr, sha)
      } else {
        const stage = input.stage
        check(stage === 'spec' || stage === 'implementation', 'Unknown delivery stage.')
        const spec = g.steps.find((t) => t.action === 'spec')
        check(spec?.output, 'No spec result.')
        const work = g.steps.filter((t) => t.action === 'implement')
        const mergedSpec = candidates.find(
          (p) => p.changeId === change && p.kind === 'spec' && p.mergeQueueStatus === 'merged',
        )
        const digest = 'sha256:' + hash(spec.output)
        if (stage === 'implementation') {
          check(
            verified(
              snapshot,
              id,
              room,
              rooms.getSnapshot({ projectId: id, ownerId }).rooms,
              change,
              g,
            ).spec &&
              mergedSpec?.mergedCommitSha &&
              trace.approvedSpecDigest === digest &&
              work.length &&
              g.steps.every((t) => t.output),
            'Waiting for implementation results and verified specification.',
          )
        }
        check(
          !candidates.some(
            (p) =>
              p.changeId === change && p.kind === stage && p.mergeQueueStatus !== 'rejected',
          ),
          'PR already registered.',
        )
        const raw =
          stage === 'spec'
            ? spec.output
            : JSON.stringify({
                files: (() => {
                  const map = new Map<string, { path: string; content: string }>()
                  const baseSrc = new Set<string>()
                  for (let idx = 0; idx < work.length; idx++) {
                    const stepFiles = parseFileProposalJson(work[idx].output!).files
                    if (idx === 0) {
                      for (const f of stepFiles) {
                        const key = f.path.toLowerCase()
                        if (!map.has(key)) map.set(key, f)
                        if (key.startsWith('src/')) baseSrc.add(key)
                      }
                      continue
                    }
                    const stepSrc = stepFiles
                      .map((f) => f.path.toLowerCase())
                      .filter((k) => k.startsWith('src/'))
                    const overlappingSrc = stepSrc.filter((k) => baseSrc.has(k)).length
                    const isCompetingRewrite =
                      baseSrc.size > 0 && overlappingSrc * 2 >= baseSrc.size
                    for (const f of stepFiles) {
                      const key = f.path.toLowerCase()
                      if (map.has(key)) continue
                      if (isCompetingRewrite && !key.startsWith('docs/')) continue
                      map.set(key, f)
                    }
                  }
                  return [...map.values()]
                })(),
              })
        const prTarget =
          stage === 'implementation' && g.implRevision
            ? { ...target, implRevision: g.implRevision }
            : target
        const pr = await remote.publish(
          prTarget,
          stage,
          raw,
          Number(trace.parentIssueId.slice(1)),
          guard,
          mergedSpec?.mergedCommitSha ?? undefined,
        )
        guard()
        await delivery.registerPr({
          changeId: change,
          projectId: id,
          prId: 'pr-' + pr.number,
          kind: stage,
          title: target.title,
          headSha: pr.head,
          baseSha: pr.base,
          specDigest: digest,
          policyVersion: version(g),
          ciPassed: false,
          ownerDecisionSatisfied: room.decision.outcome === 'accept',
          idempotencyKey:
            change +
            '-' +
            stage +
            (g.amendment ? '-r' + g.amendment.revision : '') +
            (stage === 'implementation' && g.implRevision ? '-ir' + g.implRevision : ''),
        })
        if (o.onPrPublished) {
          try {
            o.onPrPublished({
              prId: 'pr-' + pr.number,
              projectId: id,
              authorBindingId: stage === 'spec' ? spec?.binding : work[0]?.binding,
              evidence: [
                `PR Title: ${target.title}`,
                `Summary: ${target.summary}`,
                raw.slice(0, 64000),
              ],
            })
          } catch {
            // Non-fatal: PR publication already succeeded; reviews can be requested in Delivery.
          }
        }
      }
    }
    if (ledger) {
      ledger.recordLedgerEvent({
        projectId: id,
        idempotencyKey: buildIdempotencyKey('manager', `publish_${stageName}_completed`, g.id, s.revision, stageName),
        actor: { actorId: owner, actorKind: 'owner' },
        correlationId: g.id,
        source: 'manager',
        action: `manager.publish_${stageName}_completed`,
        eventType: 'release',
        summary: `Manager publish completed for goal ${g.id} (stage=${stageName}).`,
        result: 'succeeded',
        highRisk: false,
        evidenceRefs: [{ kind: 'goal', id: g.id }],
        payload: {
          goalId: g.id,
          changeId: change,
          stage: stageName,
          repo: repository.name,
        },
      })
    }
    return command(owner, { projectId: id, action: 'status' })
  }
  function canQueue(project: string, change: string, prId: string) {
    try {
      const c = context(project),
        s = load(project),
        g = s.goal
      ready(c, s.policy, g?.provider)
      if (
        !g ||
        g.status !== 'active' ||
        'goal-' + g.id !== change ||
        c.reg.revision !== g.registry ||
        !o.github
      )
        return false
      const binding = c.team.find((b) => b.bindingId === g.steps[0].binding)
      if (
        !binding ||
        permission(
          c.project,
          s.policy,
          'queue',
          clock(),
          binding,
          prId,
          isL4Auto(c.project, s.policy) ? false : sensitive(g),
        ).rule !== 'automatic'
      )
        return false
      const candidate = delivery
        .getSnapshot({ projectId: project })
        .candidates.find((p) => p.prId === prId && p.changeId === change)
      if (
        !candidate ||
        candidate.policyVersion !== version(g) ||
        candidate.eligibleApprovalCount < 2
      )
        return false
      const { latest: demo, pending } = demos(project, g)
      if (pending.length) return false
      if (candidate.kind === 'spec') return true
      return (
        !!demo &&
        demo.decision?.outcome === 'accept' &&
        !demo.requiresReDemo &&
        !demo.implementationPausedForSpec &&
        !demo.specAmendmentRequested &&
        demo.presenterEvidence.some((e) => e.kind === 'commit' && e.label === candidate.headSha)
      )
    } catch {
      return false
    }
  }
  return {
    tick,
    result,
    claim,
    command,
    publish,
    canQueue,
    flushAutoPublish,
    flushAutoWorkspace,
  }
}
