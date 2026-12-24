import type { ProjectConfig, ProjectBindingConfig } from './registry-v1.ts'

export const modes = ['Manual', 'Goal-driven', 'Scheduled', 'Continuous'] as const
export const actions = [
  'manage',
  'research',
  'spec',
  'implement',
  'review',
  'publish',
  'queue',
] as const
export type Action = (typeof actions)[number]
export type Work = Exclude<Action, 'publish' | 'queue'>
export type Rule = 'automatic' | 'approval' | 'disabled'
export type Restriction = {
  action: Action
  rule: Rule
  binding?: string
  task?: string
  until?: number
}
export type Policy = {
  mode: (typeof modes)[number]
  autoAdvance?: boolean
  rules: Restriction[]
  maxCycles: number
  cooldownMinutes: number
  dailyAt: string
  timezone: string
  spend: number
  tokens: number
}
export const defaults: Policy = {
  mode: 'Manual',
  rules: [],
  maxCycles: 1,
  cooldownMinutes: 60,
  dailyAt: '09:00',
  timezone: 'UTC',
  spend: 1,
  tokens: 2000,
}
export const grants = {
  manage: 'plan',
  spec: 'plan',
  research: 'plan',
  implement: 'implement',
  review: 'review',
  publish: 'publish',
  queue: 'queue',
}
const floor = { manage: 1, research: 1, spec: 1, implement: 2, review: 2, publish: 2, queue: 3 }
export function permission(
  project: ProjectConfig,
  policy: Policy,
  action: Action,
  now: number,
  binding?: ProjectBindingConfig,
  task?: string,
  sensitive = false,
): { rule: Rule; reason: string } {
  const grant = grants[action]
  if (project.autonomyLevel < floor[action] || (action === 'queue' && project.riskTier !== 'low'))
    return { rule: 'disabled', reason: 'Project autonomy or risk' }
  if (!project.limits.allowedActions.includes(grant))
    return { rule: 'disabled', reason: 'Missing ' + grant + ' grant' }
  if (
    binding &&
    (binding.projectId !== project.id ||
      binding.status !== 'active' ||
      (binding.flavour.restrictActionsTo && !binding.flavour.restrictActionsTo.includes(grant)))
  )
    return { rule: 'disabled', reason: 'Agent grant' }
  let reason = project.riskTier === 'high' || policy.mode === 'Manual' ? 'Owner decision' : ''
  for (const r of policy.rules) {
    if (
      r.action !== action ||
      (r.binding && r.binding !== binding?.bindingId) ||
      (r.task && r.task !== task) ||
      (r.until !== undefined && r.until <= now)
    )
      continue
    const scope = r.task
      ? 'Task restriction'
      : r.binding
        ? 'Agent restriction'
        : 'Project restriction'
    if (r.rule === 'disabled') return { rule: 'disabled', reason: scope }
    if (r.rule === 'approval') reason = scope
  }
  if (sensitive) return { rule: 'approval', reason: 'Sensitive work requires owner approval' }
  return reason ? { rule: 'approval', reason } : { rule: 'automatic', reason: 'Within grants' }
}
export type Step = {
  id: string
  action: Work
  binding: string
  depends: string[]
  instruction: string
  check: string
  sensitive?: boolean
  attempt?: number
  run?: string
  output?: string
  runState?: string
  error?: string
}
export type GoalLinks = {
  repo?: string
  issueNumber?: number
  issueUrl?: string
  specPrNumber?: number
  specPrUrl?: string
  implPrNumber?: number
  implPrUrl?: string
}
export type IssueReview = {
  status: 'satisfied' | 'dissatisfied' | 'revised' | 'replaced'
  issueNumber: number
  previousIssueNumber?: number
  feedback?: string
  reviewedAt: string
}
export type IssueRevision = {
  id: string
  issueNumber: number
  mode: 'modify' | 'replace'
  feedback: string
  status: 'drafting' | 'ready' | 'applied' | 'failed'
  run?: string
  draft?: {
    title: string
    summary: string
    details?: string
  }
  error?: string
  requestedAt: string
  updatedAt: string
}
export type Goal = {
  provider: import('./onboarding-v1.ts').RuntimeProvider
  id: string
  title: string
  registry: number
  mode: Policy['mode']
  status: 'active' | 'paused' | 'cancelling' | 'cancelled' | 'completed' | 'failed'
  steps: Step[]
  reason: string
  amendment?: {
    revision: number
    handled: string[]
    priorDemos: string[]
    feedback: string[]
    previousSpec: string
  }
  meetingRuns?: string[]
  room?: string
  approved: string[]
  request?: string
  pending?: string
  rationale?: string
  created: number
  links?: GoalLinks
  issueReview?: IssueReview
  issueRevision?: IssueRevision
  implRevision?: number
  implFeedback?: string[]
}
export type QueuedGoal = {
  id: string
  title: string
  created: number
  source: 'owner' | 'continuous' | 'scheduled'
}
export type RecentGoal = {
  id: string
  title: string
  status: Goal['status']
  reason: string
  created: number
  finished: number
}
export type ManagerView = {
  provider: Goal['provider']
  scheduleProvider?: Goal['provider']
  version: 1
  revision: number
  registry: number
  policy: Policy
  amendmentRequested?: boolean
  goal?: Goal
  queue: QueuedGoal[]
  recentGoals: RecentGoal[]
  bindings: { id: string; role: string }[]
  effective: { action: Action; rule: Rule; reason: string }[]
  spend: number
  tokens: number
  events: string[]
  frozen: boolean
  githubConfigured?: boolean
}
