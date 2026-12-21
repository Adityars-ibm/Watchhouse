import { randomUUID, createHash } from 'node:crypto'
import {
  defaults,
  permission,
  actions,
  type Goal,
  type Policy,
  type Step,
  type ManagerView,
} from '../../contracts/manager-v1.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import type { RegistryService } from '../registry/service.ts'
import type { ResearchService } from '../research/service.ts'
import type { DeliveryService } from '../delivery/service.ts'
import type { MemoryService } from '../memory/service.ts'
import { runtimeFlag, startPlanning, type Planning } from '../onboarding/meeting.ts'
import { IntakeError } from '../onboarding/github.ts'
import { check, clean, parsePlan, unattended, validate, occurrence } from './plan.ts'
import { sanitizeSummary } from '../runs/validation.ts'
import type { PlanningContext } from '../runs/provider.ts'
import type { githubWorkspace } from './github.ts'
import type { DeliveryStore } from '../store/delivery-store.ts'
import { verified, recordHumanMerge } from './delivery.ts'

import type { OwnerInboxService } from '../inbox/service.ts'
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
}
type State = {
  scheduleProvider?: Goal['provider']
  epoch?: number
  policy: Policy
  revision: number
  goal?: Goal
  cycles: number
  used: string[]
  next: number
  events: string[]
}
type Request = Record<string, unknown>
function terminal(g?: Goal) {
  return !g || ['completed', 'failed', 'cancelled'].includes(g.status)
}
function hash(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}
export function createManager(o: Options) {
  const { store, registry, planning, memory, delivery, research, ownerId, clock = Date.now } = o
  const runtime = () => o.runtime?.() ?? 'dam'
  const { db } = store
  const { supervisor, rooms } = planning
  db.exec(`
 CREATE TABLE IF NOT EXISTS manager_projects(project TEXT PRIMARY KEY,state TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS manager_commands(project TEXT,key TEXT,digest TEXT NOT NULL,PRIMARY KEY(project,key));
 CREATE TABLE IF NOT EXISTS manager_history(project TEXT,goal TEXT,revision INTEGER,state TEXT NOT NULL,PRIMARY KEY(project,revision));
 CREATE TABLE IF NOT EXISTS manager_results(project TEXT,goal TEXT,run TEXT PRIMARY KEY,output TEXT NOT NULL);
 `)
  function load(project: string): State {
    const row = db.prepare('SELECT state FROM manager_projects WHERE project=?').get(project)
    if (row) {
      const state: State = JSON.parse(String(row.state))
      // Prior builds could only create DAM goals and schedules.
      if (state.goal) state.goal.provider ??= 'dam'
      if (unattended(state.policy)) state.scheduleProvider ??= 'dam'
      return state
    }
    return {
      policy: structuredClone(defaults),
      revision: 0,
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
  function begin(c: Context, s: State, title: string) {
    check(terminal(s.goal), 'A goal is already active.')
    ready(c, s.policy)
    const manager = c.team.find((b) => b.role === 'manager')
    check(
      manager &&
        permission(c.project, s.policy, 'manage', clock(), manager, 'manager').rule !== 'disabled',
      'An eligible manager with plan access is required.',
    )
    s.goal = {
      provider: runtime(),
      id: randomUUID(),
      title: clean(title),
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
  function result(id: string, goal: string, run: string, text: string) {
    const g = load(id).goal
    if (g?.id !== goal || !g.steps.some((t) => t.run === run)) return
    const value = text
      .trim()
      .replace(/^\x60{3}(?:json|markdown|diff)?\s*/i, '')
      .replace(/\x60{3}$/, '')
      .trim()
    db.prepare('INSERT OR IGNORE INTO manager_results VALUES(?,?,?,?)').run(
      id,
      goal,
      run,
      value.length <= 64000 && !sanitizeSummary(value, 65000).includes('[redacted]') ? value : '',
    )
  }
  function allowed(c: Context, s: State, g: Goal, t: Step) {
    const b = c.team.find((x) => x.bindingId === t.binding)
    check(b, 'Assigned agent unavailable.')
    const decision = permission(c.project, s.policy, t.action, clock(), b, t.id)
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
        g.status !== 'active' ||
        g.mode !== s.policy.mode
      )
        return false
      const t = g.steps.find((t) => t.run === run)
      if (t && (t.action === 'implement' || t.action === 'review')) {
        const list = rooms.getSnapshot({ projectId: id, ownerId }).rooms
        if (
          !verified(
            delivery.getSnapshot({ projectId: id }),
            id,
            list.find((x) => x.id === g.room),
            list,
            'goal-' + g.id,
          ).spec
        )
          return false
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
  function advance(c: Context, s: State) {
    if (terminal(s.goal)) trigger(c, s)
    const g = s.goal
    if (!g || terminal(g) || g.status === 'paused') return
    const { id, reg, team, project, runs } = c
    const status = (r: string) => runs.runs.find((x) => x.projectId === id && x.runId === r)?.state
    if (g.status === 'cancelling') {
      if (
        [...g.steps.flatMap((t) => (t.run ? [t.run] : [])), ...(g.meetingRuns ?? [])].every((run) =>
          ['completed', 'cancelled', 'failed'].includes(status(run) ?? ''),
        )
      ) {
        g.status = 'cancelled'
        g.reason = 'Cancellation confirmed.'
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
    for (const t of g.steps.filter((t) => t.run && !t.output)) {
      const state = status(t.run!)
      if (state === 'cancelled' || state === 'failed') {
        g.status = 'paused'
        g.reason = t.id + ' ' + state
        return
      }
      if (state !== 'completed') {
        g.reason = t.id + ' · ' + (state ?? 'reconcile in Runs')
        continue
      }
      const row = db
        .prepare('SELECT output FROM manager_results WHERE project=? AND goal=? AND run=?')
        .get(id, g.id, t.run!)
      if (!row?.output) {
        g.status = 'paused'
        g.reason = 'Missing or unsafe result. Inspect Runs.'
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
        } catch {
          g.status = 'paused'
          g.reason = 'Invalid manager plan. Review the team and goal.'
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
    const trace = () =>
      verified(
        delivery.getSnapshot({ projectId: id }),
        id,
        room(),
        rooms.getSnapshot({ projectId: id, ownerId }).rooms,
        'goal-' + g.id,
      )
    if (g.steps.every((t) => t.output)) {
      if (grouped) {
        const evidence = trace()
        if (!evidence.done) {
          g.reason = evidence.reason
          return
        }
      }
      const run = runs.runs.find((r) => r.runId === g.steps[0].run)!
      memory.createHandoff(
        {
          projectId: id,
          bindingId: run.bindingId,
          assignmentId: run.assignmentId,
          title: g.title.slice(0, 100),
          summary: grouped
            ? 'Recorded the verified delivery and archive.'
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
      g.reason = grouped
        ? 'Delivery verified. Release tracked separately.'
        : 'Advisory work complete.'
      return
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
        }
        if (!g.room) {
          g.reason = 'Approve a planning meeting with the manager and researcher.'
          if (!g.approved.includes('meeting')) {
            g.pending = 'meeting'
            return
          }
          const members = team.filter((b) =>
            ['manager', 'research', 'research_lead'].includes(b.role),
          )
          check(
            members.every(
              (b) =>
                permission(
                  project,
                  s.policy,
                  b.role === 'manager' ? 'manage' : 'research',
                  clock(),
                  b,
                  'meeting',
                ).rule !== 'disabled',
            ),
            'Meeting restricted.',
          )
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
          return
        }
        if (room()?.decision?.outcome !== 'accept') {
          g.reason = 'Waiting for planning acceptance in Rooms.'
          continue
        }
      }
      if (t.action === 'implement' || t.action === 'review') {
        const evidence = trace()
        if (!evidence.spec) {
          g.reason = evidence.reason
          continue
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
      const evidence = [...memoryItems.decisions, ...memoryItems.handoffs]
        .filter((r) => r.projectId === id && r.trustStatus === 'reviewed')
        .slice(0, 4)
        .map((r) => r.summary.slice(0, 400))
      if (t.action === 'spec') evidence.push(room()!.decision!.rationale)
      if (t.action === 'spec' || t.action === 'implement')
        evidence.push('OpenSpec change ID: goal-' + g.id)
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
          idempotencyKey: g.id + '-' + t.id + '-' + (t.attempt ?? 0),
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
      riskCategory: 'spending',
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
  function tick() {
    for (const { project } of db.prepare('SELECT project FROM manager_projects').all()) {
      const id = String(project)
      try {
        store.transaction(() => {
          const s = load(id)
          if (terminal(s.goal) && !unattended(s.policy)) return
          const before = hash(s)
          const c = context(id)
          advance(c, s)
          requestApproval(c, s)
          if (before !== hash(s)) save(id, s, s.goal?.reason || 'Cycle started')
        })
      } catch (error) {
        const reason =
          error instanceof IntakeError
            ? sanitizeSummary(error.message, 200)
            : 'Check team, grants, budget or provider.'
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
          if (!['cancel', 'pause', 'freeze'].includes(String(action))) {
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
            check(!unattended(policy), 'Switch to Manual or Goal-driven for owner starts.')
            begin(c, s, clean(input.title))
          } else if (action === 'freeze' || action === 'unfreeze') {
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
              if (action === 'retry') {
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
      return {
        provider: runtime(),
        scheduleProvider: s.scheduleProvider,
        version: 1 as const,
        revision: s.revision,
        registry: c.reg.revision,
        policy,
        goal: s.goal,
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
      }
    })
    for (const run of cancellations)
      void supervisor
        .executeRunCommand(
          run,
          {
            command: 'cancel',
            confirmed: true,
            reason: 'Goal cancelled by owner',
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
    const c = context(id),
      s = load(id),
      g = s.goal
    check(
      g &&
        (!o.runtime || input.provider === runtime()) &&
        g.id === input.goal &&
        g.status === 'active' &&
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
    const repository = JSON.parse(String(c.intake.review_json)).report.repository
    const change = 'goal-' + g.id
    const target = {
      repo: repository.name,
      repositoryId: repository.id,
      change,
      decision: intent.decisionId,
      title: clean(intent.title, 180),
      summary: clean(intent.summary, 1500),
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
    const snapshot = delivery.getSnapshot({ projectId: id })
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
      check(
        trace && trace.changeId === change && !trace.archivedOnce && trace.stage !== 'rolled_back',
        'Publish this goal’s parent issue first.',
      )
      if (input.stage === 'archive') {
        const implementation = snapshot.candidates.find(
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
        const pr = snapshot.candidates.find(
          (p) =>
            p.changeId === change &&
            p.projectId === id &&
            p.mergeQueueStatus !== 'merged' &&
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
        const mergedSpec = snapshot.candidates.find(
          (p) => p.changeId === change && p.kind === 'spec' && p.mergeQueueStatus === 'merged',
        )
        const digest = 'sha256:' + hash(spec.output)
        if (stage === 'implementation') {
          check(
            verified(snapshot, id, room, rooms.getSnapshot({ projectId: id, ownerId }).rooms)
              .spec &&
              mergedSpec?.mergedCommitSha &&
              trace.approvedSpecDigest === digest &&
              work.length &&
              g.steps.every((t) => t.output),
            'Waiting for implementation results and verified specification.',
          )
        }
        check(
          !snapshot.candidates.some((p) => p.changeId === change && p.kind === stage),
          'PR already registered.',
        )
        const raw =
          stage === 'spec'
            ? spec.output
            : JSON.stringify({ files: work.flatMap((t) => JSON.parse(t.output!).files) })
        const pr = await remote.publish(
          target,
          stage,
          raw,
          Number(trace.parentIssueId.slice(1)),
          guard,
          mergedSpec?.mergedCommitSha ?? undefined,
        )
        guard()
        delivery.registerPr({
          changeId: change,
          projectId: id,
          prId: 'pr-' + pr.number,
          kind: stage,
          title: target.title,
          headSha: pr.head,
          baseSha: pr.base,
          specDigest: digest,
          policyVersion: String(g.registry),
          ciPassed: false,
          ownerDecisionSatisfied: false,
          idempotencyKey: change + '-' + stage,
        })
      }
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
        permission(c.project, s.policy, 'queue', clock(), binding, prId).rule !== 'automatic'
      )
        return false
      const candidate = delivery
        .getSnapshot({ projectId: project })
        .candidates.find((p) => p.prId === prId && p.changeId === change)
      if (
        !candidate ||
        candidate.policyVersion !== String(g.registry) ||
        candidate.eligibleApprovalCount < 2
      )
        return false
      if (candidate.kind === 'spec') return true
      const demos = rooms
        .getSnapshot({ projectId: project, ownerId })
        .rooms.filter((r) => r.projectId === project && r.workRef === change && r.kind === 'demo')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      const demo = demos[0]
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
  return { tick, result, claim, command, publish, canQueue }
}
