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
