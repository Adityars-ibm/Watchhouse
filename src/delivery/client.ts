import type {
  DeliverySnapshot,
  DeliveryTraceRecord,
  PullRequestCandidate,
} from '../../contracts/delivery-v1.ts'
import { validateDeliverySnapshot } from './validation.ts'

export type SyncPrCiState = 'passed' | 'failed' | 'pending' | 'unknown'

export type SyncPrCiResponse = {
  candidate: PullRequestCandidate
  trace: DeliveryTraceRecord
  sync: {
    headSha: string
    ciPassed: boolean
    state: SyncPrCiState
    summary: string
    checkCount: number
    recordedAt: string
  }
  changed: boolean
}

export type SyncIssueStatusResponse = {
  trace: DeliveryTraceRecord
  sync: {
    parentIssueId: string
    open: boolean
    state: 'open' | 'closed' | 'unknown'
    recordedAt: string
  }
  changed: boolean
  warning?: string
}

export type RequestAgentReviewsResponse = {
  dispatched: Array<{
    bindingId: string
    reviewerId: string
    displayName: string
    reviewRole: string
    runId: string
  }>
  alreadySatisfied: boolean
  message: string
}

export class DeliveryApiError extends Error {
  readonly status: number
  constructor(status: number, detail?: string) {
    super(
      detail ||
        (status === 400
          ? 'Invalid delivery request. Check required fields and try again.'
          : status === 401
            ? 'Owner session required.'
            : status === 403
              ? 'Access denied. Check your project permissions.'
              : status === 404
                ? 'Delivery trace or pull request not found. Refresh and try again.'
                : status === 409
                  ? 'Delivery state changed. Refresh before trying again.'
                  : status === 422
                    ? 'Request rejected by delivery gate invariants.'
                    : status === 200
                      ? 'Invalid governed delivery response from Watchhouse.'
                      : 'Live delivery unavailable. Check server connection and retry.'),
    )
    this.status = status
  }
}

export function createDeliveryClient(fetchImpl: typeof fetch = fetch) {
  async function send(
    path: string,
    signal: AbortSignal,
    options?: {
      method?: 'GET' | 'POST'
      body?: unknown
      authorization?: string
    },
  ): Promise<Response> {
    const body = options?.body
    const authorization = options?.authorization
    const method =
      options?.method ?? (body !== undefined || authorization ? 'POST' : 'GET')
    const headers: Record<string, string> = {}
    if (authorization) headers.Authorization = authorization
    else if (body !== undefined) headers['Content-Type'] = 'application/json'

    let response: Response
    try {
      response = await fetchImpl(path, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
    } catch {
      throw new DeliveryApiError(503)
    }
    if (!response.ok) {
      let detail: string | undefined
      if (
        response.status === 400 ||
        response.status === 403 ||
        response.status === 404 ||
        response.status === 409 ||
        response.status === 422
      ) {
        try {
          const payload = (await response.json()) as unknown
          if (typeof payload === 'object' && payload !== null) {
            const raw =
              'message' in payload && typeof (payload as { message?: unknown }).message === 'string'
                ? (payload as { message: string }).message
                : 'error' in payload && typeof (payload as { error?: unknown }).error === 'string'
                  ? (payload as { error: string }).error
                  : ''
            const msg = raw.trim()
            if (msg.length > 0) detail = msg.slice(0, 300)
          }
        } catch {
          // ignore non-JSON error body
        }
      }
      throw new DeliveryApiError(response.status, detail)
    }
    return response
  }

  async function json(response: Response): Promise<unknown> {
    try {
      return await response.json()
    } catch {
      throw new DeliveryApiError(200)
    }
  }

  return {
    async load(
      signal: AbortSignal,
      projectId?: string,
    ): Promise<DeliverySnapshot> {
      const qs = projectId
        ? `?projectId=${encodeURIComponent(projectId)}`
        : ''
      const data = await json(await send(`/api/v1/delivery${qs}`, signal))
      if (!validateDeliverySnapshot(data, 'live')) {
        throw new DeliveryApiError(200)
      }
      return data
    },

    async createTrace(body: Record<string, unknown>, signal: AbortSignal) {
      return json(await send('/api/v1/delivery/traces', signal, { body }))
    },

    async registerPr(body: Record<string, unknown>, signal: AbortSignal) {
      return json(await send('/api/v1/delivery/prs', signal, { body }))
    },

    async recordVerdict(
      prId: string,
      body: Record<string, unknown>,
      signal: AbortSignal,
    ) {
      return json(
        await send(
          `/api/v1/delivery/prs/${encodeURIComponent(prId)}/verdicts`,
          signal,
          { body },
        ),
      )
    },

    async syncPrCi(
      prId: string,
      signal: AbortSignal,
    ): Promise<SyncPrCiResponse> {
      const data = await json(
        await send(
          `/api/v1/delivery/prs/${encodeURIComponent(prId)}/sync-ci`,
          signal,
          { method: 'POST' },
        ),
      )
      if (
        !data ||
        typeof data !== 'object' ||
        !('sync' in data) ||
        typeof (data as { sync?: unknown }).sync !== 'object' ||
        (data as { sync?: unknown }).sync === null
      ) {
        throw new DeliveryApiError(200)
      }
      return data as SyncPrCiResponse
    },

    async queueMerge(
      prId: string,
      body: Record<string, unknown>,
      signal: AbortSignal,
    ) {
      return json(
        await send(
          `/api/v1/delivery/prs/${encodeURIComponent(prId)}/queue-merge`,
          signal,
          { body },
        ),
      )
    },

    async syncIssue(
      changeId: string,
      signal: AbortSignal,
    ): Promise<SyncIssueStatusResponse> {
      return (await json(
        await send(
          `/api/v1/delivery/traces/${encodeURIComponent(changeId)}/sync-issue`,
          signal,
          { method: 'POST' },
        ),
      )) as SyncIssueStatusResponse
    },

    async requestAgentReviews(
      prId: string,
      signal: AbortSignal,
    ): Promise<RequestAgentReviewsResponse> {
      return (await json(
        await send(
          `/api/v1/delivery/prs/${encodeURIComponent(prId)}/request-agent-reviews`,
          signal,
          { method: 'POST' },
        ),
      )) as RequestAgentReviewsResponse
    },

    async archiveTrace(
      changeId: string,
      body: Record<string, unknown>,
      signal: AbortSignal,
    ) {
      return json(
        await send(
          `/api/v1/delivery/traces/${encodeURIComponent(changeId)}/archive`,
          signal,
          { body },
        ),
      )
    },

    async rollbackTrace(
      changeId: string,
      body: Record<string, unknown>,
      signal: AbortSignal,
    ) {
      return json(
        await send(
          `/api/v1/delivery/traces/${encodeURIComponent(changeId)}/rollback`,
          signal,
          { body },
        ),
      )
    },

    async session(secret: string, signal: AbortSignal): Promise<void> {
      await send('/api/v1/auth/session', signal, {
        authorization: `Bearer ${secret}`,
      })
    },

    async verifyHumanMerge(
      projectId: string,
      changeId: string,
      signal: AbortSignal,
    ): Promise<void> {
      const view = await json(
        await send('/api/v1/onboarding/manager', signal, {
          body: { action: 'status', projectId },
        }),
      )
      const parsed =
        view && typeof view === 'object'
          ? (view as {
              provider?: unknown
              revision?: unknown
              registry?: unknown
              goal?: { id?: unknown } | null
            })
          : null
      const expectedGoalId = changeId.replace(/^goal-/, '')
      const goalId =
        parsed?.goal && typeof parsed.goal === 'object' && typeof parsed.goal.id === 'string'
          ? parsed.goal.id
          : null
      if (!parsed || !goalId || goalId !== expectedGoalId) {
        throw new DeliveryApiError(
          409,
          'This delivery trace does not match the active Manager goal.',
        )
      }
      const key =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : 'verify-' + Date.now()
      await send('/api/v1/onboarding/manager', signal, {
        body: {
          action: 'publish',
          stage: 'verify',
          projectId,
          provider: parsed.provider,
          revision: parsed.revision,
          registry: parsed.registry,
          goal: goalId,
          key,
        },
      })
    },
  }
}
