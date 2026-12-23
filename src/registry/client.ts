import type {
  RegistryPlanRequest,
  RegistryApplyRequest,
  RegistryPlanDiff,
  PromoteReviewerRequest,
  RetireBindingRequest,
} from '../../contracts/registry-v1.ts'
import {
  isRegistrySnapshot,
  isRegistryPlanDiff,
  isApplyResult,
  isPlanRequest,
  applyEnabled,
} from './validation.ts'

export class RegistryError extends Error {
  status: number
  diff?: RegistryPlanDiff
  constructor(status: number, diff?: RegistryPlanDiff) {
    super(
      status === 401 || status === 403
        ? 'Access denied. Sign in and reload the registry.'
        : status === 409
          ? 'Registry revision changed. Reload before planning again.'
          : status === 422 || status === 400
            ? 'Registry rejected the proposal. Review the draft and run a new plan.'
            : status === 200
              ? 'Invalid registry response.'
              : 'Registry unavailable. Check the connection and reload.',
    )
    this.status = status
    this.diff = diff
  }
}

export function registryClient(
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
) {
  async function send(path: string, body?: unknown) {
    const response = await fetchImpl('/api/v1/registry' + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      cache: 'no-store',
      redirect: 'error',
      credentials: 'same-origin',
      ...(body === undefined
        ? { method: 'GET' }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
    })
    if (response.status === 422) {
      const body = await response.json().catch(() => null)
      const diff: unknown = body?.diff
      // A refusal can carry a reviewable diff, but never grants approval.
      throw new RegistryError(
        422,
        isRegistryPlanDiff(diff) ? { ...diff, canApply: false } : undefined,
      )
    }
    if (response.status !== 200) throw new RegistryError(response.status)
    return response
  }
  async function json(response: Response): Promise<unknown> {
    try {
      return await response.json()
    } catch {
      throw new RegistryError(200)
    }
  }
  return {
    async load() {
      const snapshot = await json(await send(''))
      if (!isRegistrySnapshot(snapshot, 'registry'))
        throw new RegistryError(200)
      return snapshot
    },
    async plan(request: RegistryPlanRequest) {
      if (!isPlanRequest(request)) throw new RegistryError(422)
      const diff = await json(await send('/plan', request))
      if (
        !isRegistryPlanDiff(diff) ||
        diff.baseRevision !== request.expectedRevision
      )
        throw new RegistryError(200)
      return diff
    },
    async apply(request: RegistryApplyRequest, diff: unknown) {
      const { idempotencyKey, ...draft } = request
      if (
        !idempotencyKey ||
        !isPlanRequest(draft) ||
        !applyEnabled(diff) ||
        diff.baseRevision !== draft.expectedRevision
      )
        throw new RegistryError(422)
      const result = await json(await send('/apply', request))
      if (!isApplyResult(result)) throw new RegistryError(200)
      return result
    },
    async retire(id: string, body: RetireBindingRequest) {
      const res = await send('/bindings/' + encodeURIComponent(id) + '/retire', body)
      await res.json().catch(() => null)
    },
    async promote(id: string, body: PromoteReviewerRequest) {
      const res = await send(
        '/bindings/' + encodeURIComponent(id) + '/promote-reviewer',
        body,
      )
      await res.json().catch(() => null)
    },
  }
}
