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
  ) {
    const response = await fetch('/api/v1/onboarding/' + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
      cache: 'no-store',
      redirect: 'error',
      ...(body
        ? {
            method: 'POST',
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
        isError(result)
          ? result.error
          : 'Unable to verify project setup. Try again.',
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
  }
}
