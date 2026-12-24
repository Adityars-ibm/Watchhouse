import {
  isError,
  isDiscarded,
  isPortfolio,
  isRuntime,
  isScan,
  isPreview,
  isSaved,
  isStarted,
  safeText,
  type PreviewInput,
  type MeetingInput,
  type RuntimeProvider,
} from '../../contracts/onboarding-v1.ts'
import type { Goal, ManagerView, Policy } from '../../contracts/manager-v1.ts'

export type QueueSource = 'owner' | 'continuous' | 'scheduled'
export type ManagerQueuedGoal = {
  id: string
  title: string
  created: number
  source: QueueSource
}
export type ManagerRecentGoal = {
  id: string
  title: string
  status: Goal['status']
  reason: string
  created: number
  finished: number
}
export type ManagerPolicy = Policy & {
  autoAdvance?: boolean
}
export type ManagerViewState = Omit<ManagerView, 'policy'> & {
  policy: ManagerPolicy
  queue?: ManagerQueuedGoal[]
  recentGoals?: ManagerRecentGoal[]
}

export type ManagerCommandAction =
  | 'status'
  | 'preview'
  | 'apply'
  | 'start'
  | 'enqueue'
  | 'remove_queued'
  | 'reorder_queue'
  | 'clear_queue'
  | 'pause'
  | 'resume'
  | 'cancel'
  | 'retry'
  | 'approve'
  | 'amend'
  | 'issue_satisfy'
  | 'issue_revise'
  | 'freeze'
  | 'unfreeze'
  | 'publish'

export type ManagerCommandBody = {
  action: ManagerCommandAction
  stage?: string
  provider?: Goal['provider']
  projectId: string
  revision?: number
  registry?: number
  goal?: string
  goalId?: string
  step?: string
  key: string
  title?: string
  source?: QueueSource
  direction?: 'up' | 'down'
  index?: number
  policy?: ManagerPolicy
  binding?: string
  task?: string
  useDraft?: boolean
  mode?: 'modify' | 'replace'
  feedback?: string
}

export type AutoRunStatus = {
  active: boolean
  tone: 'active' | 'paused' | 'blocked'
  pill: string
  headline: string
  detail: string
  blocker?: 'frozen' | 'autonomy' | 'mode' | 'autoAdvance' | 'riskTier' | 'budget'
}

export function evaluateAutoRunStatus(input: {
  autonomyLevel: number | undefined
  riskTier: 'low' | 'medium' | 'high' | undefined
  policy: ManagerPolicy
  frozen?: boolean
  githubConfigured?: boolean
}): AutoRunStatus {
  const { autonomyLevel, riskTier, policy, frozen, githubConfigured } = input
  if (frozen) {
    return {
      active: false,
      tone: 'blocked',
      pill: 'Auto-run paused · Frozen',
      headline: 'Project is frozen',
      detail: 'Unfreeze this project to allow Manager to start or advance goals.',
      blocker: 'frozen',
    }
  }
  if (autonomyLevel !== undefined && autonomyLevel < 4) {
    return {
      active: false,
      tone: 'paused',
      pill: `L${autonomyLevel} · Approval checkpoints on`,
      headline: 'End-to-end auto-run requires L4 Operate',
      detail: `This project is set to L${autonomyLevel}. Raise autonomy to L4 in Registry to skip routine planning and approval pauses.`,
      blocker: 'autonomy',
    }
  }
  if (policy.mode === 'Manual') {
    return {
      active: false,
      tone: 'paused',
      pill: 'Auto-run off · Manual mode',
      headline: 'Manual mode is active',
      detail: 'Switch Initiative mode to Goal-driven or Continuous in Configure manager to enable L4 end-to-end auto-run.',
      blocker: 'mode',
    }
  }
  if (policy.mode === 'Scheduled') {
    return {
      active: false,
      tone: 'paused',
      pill: 'Scheduled · Checkpoints on',
      headline: 'Scheduled mode keeps standard checkpoints',
      detail: 'Switch Initiative mode to Goal-driven or Continuous in Configure manager for L4 end-to-end auto-run.',
      blocker: 'mode',
    }
  }
  if (policy.autoAdvance === false) {
    return {
      active: false,
      tone: 'paused',
      pill: 'Auto-run off · Pauses enabled',
      headline: 'End-to-end auto-run (L4) is turned off',
      detail: 'Turn on End-to-end auto-run (L4) in Configure manager to advance through planning, spec, implementation, and review without routine pauses.',
      blocker: 'autoAdvance',
    }
  }
  if (riskTier === 'high') {
    return {
      active: false,
      tone: 'blocked',
      pill: 'Auto-run held · High risk tier',
      headline: 'High risk tier requires human approval',
      detail: 'Projects marked high risk always pause for owner approval. Explicit safety gates stay active.',
      blocker: 'riskTier',
    }
  }
  if (policy.spend <= 0 || policy.tokens <= 0) {
    return {
      active: false,
      tone: 'paused',
      pill: 'Auto-run held · Zero budget cap',
      headline: 'Set positive spend and token limits',
      detail: 'USD per run and Tokens per run must both be above 0 so automatic cycles can reserve budget safely.',
      blocker: 'budget',
    }
  }
  return {
    active: true,
    tone: 'active',
    pill: `L4 auto-run active · ${policy.mode}`,
    headline: 'End-to-end auto-run is ON',
    detail:
      githubConfigured === false
        ? 'Planning, room decisions, specs, implementation, and reviews advance automatically. No GitHub token is set, so steps complete cleanly without opening PRs.'
        : 'Goals advance automatically through planning, room decisions, specs, implementation, and review. Explicit policy rules still apply.',
  }
}

export function describeGoalActivity(input: {
  goal: Goal | undefined
  frozen: boolean
  isRetrying: boolean
  retryingStep: string
  runningStep?: Goal['steps'][number]
  queueLength: number
}): { title: string; detail: string; tone: 'active' | 'waiting' | 'paused' | 'done' | 'error' } {
  const { goal, frozen, isRetrying, retryingStep, runningStep, queueLength } = input
  if (frozen) {
    return {
      title: 'Project is frozen',
      detail: 'All automatic dispatch is paused until you unfreeze this project.',
      tone: 'paused',
    }
  }
  if (!goal) {
    return queueLength > 0
      ? {
          title: `${queueLength} goal${queueLength === 1 ? '' : 's'} waiting in queue`,
          detail: 'Manager will pick up #1 on the next cycle.',
          tone: 'waiting',
        }
      : {
          title: 'Idle and ready',
          detail: 'Enter a goal above to start immediately.',
          tone: 'waiting',
        }
  }
  if (isRetrying) {
    return {
      title: `Retrying step ${retryingStep}`,
      detail: 'Re-running this step with a fresh reservation.',
      tone: 'active',
    }
  }
  if (goal.status === 'cancelling') {
    return {
      title: 'Cancelling goal',
      detail: 'Waiting for active runs to wind down.',
      tone: 'paused',
    }
  }
  if (goal.status === 'completed') {
    return {
      title: 'Goal completed',
      detail:
        queueLength > 0
          ? `${goal.reason || 'All steps returned.'} Next up: ${queueLength} queued goal${queueLength === 1 ? '' : 's'}.`
          : goal.reason || 'All steps finished cleanly.',
      tone: 'done',
    }
  }
  if (goal.status === 'failed') {
    return {
      title: 'Goal stopped with an error',
      detail: goal.reason || 'Inspect the step details below or start a new goal.',
      tone: 'error',
    }
  }
  if (goal.status === 'cancelled') {
    return {
      title: 'Goal cancelled',
      detail: goal.reason || 'This goal was cancelled before completion.',
      tone: 'paused',
    }
  }
  if (goal.status === 'paused') {
    return {
      title: 'Paused',
      detail: goal.reason || 'Resume when you are ready to continue.',
      tone: 'paused',
    }
  }
  if (goal.pending) {
    return {
      title: `Waiting for your approval (${goal.pending})`,
      detail: 'Open Needs You to review and approve or reject this checkpoint.',
      tone: 'waiting',
    }
  }
  if (runningStep) {
    return {
      title: `Running ${runningStep.action} step (${runningStep.id})`,
      detail: runningStep.instruction,
      tone: 'active',
    }
  }
  return {
    title: 'Advancing goal',
    detail: goal.reason || 'Manager is planning the next step.',
    tone: 'active',
  }
}

export function isGoalTerminal(status: Goal['status'] | undefined): boolean {
  return !status || status === 'completed' || status === 'failed' || status === 'cancelled'
}

export async function postManagerCommand(body: ManagerCommandBody): Promise<{
  status: number
  ok: boolean
  data: ManagerViewState | null
  error?: string
}> {
  const response = await fetch('/api/v1/onboarding/manager', {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (response.status === 404 || response.status === 401 || response.status === 403) {
    return { status: response.status, ok: false, data: null }
  }
  const data = (await response.json().catch(() => null)) as
    | (ManagerViewState & { error?: string })
    | null
  if (!response.ok || !data || data.version !== 1) {
    return {
      status: response.status,
      ok: false,
      data: null,
      error: (data && typeof data.error === 'string' && data.error) || 'Unable to verify goal.',
    }
  }
  return { status: response.status, ok: true, data }
}
export type GithubRepoResult = {
  repo: string
  url?: string
  repos: string[]
}
function isGithubRepoResult(x: unknown): x is GithubRepoResult {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const rec = x as Record<string, unknown>
  if (
    typeof rec.repo !== 'string' ||
    !safeText(rec.repo) ||
    !/^[\w.-]+\/[\w.-]+$/.test(rec.repo)
  )
    return false
  if (
    !Array.isArray(rec.repos) ||
    !rec.repos.every((r) => typeof r === 'string' && safeText(r))
  )
    return false
  if (
    rec.url !== undefined &&
    (typeof rec.url !== 'string' ||
      !safeText(rec.url) ||
      !/^https:\/\//i.test(rec.url))
  )
    return false
  return true
}
export type ArchivedProject = {
  id: string
  name: string
  goal: string
  archivedAt: string
}
export type ArchivedProjectsResult = {
  schemaVersion: 1
  projects: ArchivedProject[]
}
export type ArchiveProjectResult = {
  schemaVersion: 1
  projectId: string
  archivedAt: string
}
export type RestoreProjectResult = {
  schemaVersion: 1
  projectId: string
  restored: true
}
export type DeleteProjectResult = {
  schemaVersion: 1
  projectId: string
  deleted: true
  removedPaths: number
}
function isNonEmptySafeText(x: unknown): x is string {
  return typeof x === 'string' && safeText(x) && x.trim().length > 0
}
function isIsoTimestamp(x: unknown): x is string {
  return isNonEmptySafeText(x) && Number.isFinite(Date.parse(x))
}
function isArchivedProject(x: unknown): x is ArchivedProject {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const rec = x as Record<string, unknown>
  return (
    isNonEmptySafeText(rec.id) &&
    isNonEmptySafeText(rec.name) &&
    typeof rec.goal === 'string' &&
    safeText(rec.goal) &&
    isIsoTimestamp(rec.archivedAt)
  )
}
function isArchivedProjectsResult(x: unknown): x is ArchivedProjectsResult {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const rec = x as Record<string, unknown>
  return (
    rec.schemaVersion === 1 &&
    Array.isArray(rec.projects) &&
    rec.projects.every(isArchivedProject)
  )
}
function isArchiveProjectResult(x: unknown): x is ArchiveProjectResult {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const rec = x as Record<string, unknown>
  return (
    rec.schemaVersion === 1 &&
    isNonEmptySafeText(rec.projectId) &&
    isIsoTimestamp(rec.archivedAt)
  )
}
function isRestoreProjectResult(x: unknown): x is RestoreProjectResult {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const rec = x as Record<string, unknown>
  return (
    rec.schemaVersion === 1 &&
    isNonEmptySafeText(rec.projectId) &&
    rec.restored === true
  )
}
function isDeleteProjectResult(x: unknown): x is DeleteProjectResult {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const rec = x as Record<string, unknown>
  return (
    rec.schemaVersion === 1 &&
    isNonEmptySafeText(rec.projectId) &&
    rec.deleted === true &&
    typeof rec.removedPaths === 'number' &&
    Number.isSafeInteger(rec.removedPaths) &&
    rec.removedPaths >= 0
  )
}
function extractErrorMessage(status: number, result: unknown): string {
  if (isError(result)) return result.error
  if (
    result &&
    typeof result === 'object' &&
    !Array.isArray(result) &&
    'error' in result
  ) {
    const msg = (result as { error: unknown }).error
    if (isNonEmptySafeText(msg)) return msg
  }
  switch (status) {
    case 401:
      return 'Authentication required. Sign in and try again.'
    case 403:
      return 'You do not have permission to perform this action.'
    case 404:
      return 'Project or endpoint not found.'
    case 409:
      return 'Cannot complete this action while active or queued runs exist.'
    case 422:
      return 'Confirmation did not match the project name.'
    default:
      return 'Unable to verify project setup. Try again.'
  }
}
export class SetupError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
export function onboardingClient(signal: AbortSignal) {
  async function send<T>(
    path: string,
    check: (x: unknown) => x is T,
    body?: unknown,
    method?: 'GET' | 'POST' | 'DELETE',
  ) {
    const httpMethod = method ?? (body !== undefined ? 'POST' : 'GET')
    const hasBody = body !== undefined
    const response = await fetch('/api/v1/onboarding/' + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
      cache: 'no-store',
      redirect: 'error',
      method: httpMethod,
      ...(hasBody
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    })
    const result: unknown = await response.json().catch(() => null)
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')
    if (!response.ok || !check(result))
      throw new SetupError(
        response.status,
        extractErrorMessage(response.status, result),
      )
    return result
  }
  return {
    portfolio: () => send('portfolio', isPortfolio),
    scan: (repositoryId: string) =>
      send('scan', isScan, { repositoryId, consent: true }),
    discard: (draftId: string) => send('discard', isDiscarded, { draftId }),
    preview: (body: PreviewInput) => send('preview', isPreview, body),
    confirm: (previewId: string, idempotencyKey: string) =>
      send('confirm', isSaved, { previewId, idempotencyKey }),
    meeting: (body: MeetingInput) => send('meeting', isStarted, body),
    setRuntime: (provider: RuntimeProvider) =>
      send('runtime', isRuntime, { provider }),
    addGithubRepo: (repo: string) =>
      send('github/repos', isGithubRepoResult, { action: 'add', repo }),
    createGithubRepo: (input: {
      name: string
      description?: string
      private: boolean
    }) =>
      send('github/repos', isGithubRepoResult, {
        action: 'create',
        name: input.name,
        ...(input.description ? { description: input.description } : {}),
        private: input.private,
      }),
    listArchivedProjects: () =>
      send('projects/archived', isArchivedProjectsResult),
    archiveProject: (projectId: string) =>
      send(
        `projects/${encodeURIComponent(projectId)}/archive`,
        isArchiveProjectResult,
        {},
        'POST',
      ),
    restoreProject: (projectId: string) =>
      send(
        `projects/${encodeURIComponent(projectId)}/restore`,
        isRestoreProjectResult,
        {},
        'POST',
      ),
    deleteProject: (projectId: string, confirmName: string) =>
      send(
        `projects/${encodeURIComponent(projectId)}`,
        isDeleteProjectResult,
        { confirmName },
        'DELETE',
      ),
  }
}
