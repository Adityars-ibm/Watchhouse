import type { ResearchSnapshot } from '../../contracts/research-v1.ts'
import { validateResearchSnapshot } from './validation.ts'

export class ResearchApiError extends Error {
  readonly status: number
  constructor(status: number) {
    super(
      status === 401
        ? 'Owner session required.'
        : status === 403
          ? 'Access denied. Check your project permissions.'
          : status === 409
            ? 'Research state changed. Refresh before trying again.'
            : status === 422
              ? 'Request rejected by bounded research rules.'
              : status === 200
                ? 'Invalid bounded research response from Watchhouse.'
                : 'Live research unavailable. Check server connection and retry.',
    )
    this.status = status
  }
}

export function createResearchClient(fetchImpl: typeof fetch = fetch) {
  async function send(
    path: string,
    signal: AbortSignal,
    options?: { body?: unknown; authorization?: string },
  ): Promise<Response> {
    const body = options?.body
    const authorization = options?.authorization
    const method = body !== undefined || authorization ? 'POST' : 'GET'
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
      throw new ResearchApiError(503)
    }
    if (!response.ok) throw new ResearchApiError(response.status)
    return response
  }

  async function json(response: Response): Promise<unknown> {
    try {
      return await response.json()
    } catch {
      throw new ResearchApiError(200)
    }
  }

  return {
    async load(
      signal: AbortSignal,
      projectId?: string,
    ): Promise<ResearchSnapshot> {
      const qs = projectId
        ? `?projectId=${encodeURIComponent(projectId)}`
        : ''
      const data = await json(await send(`/api/v1/research${qs}`, signal))
      if (!validateResearchSnapshot(data, 'live')) {
        throw new ResearchApiError(200)
      }
      return data
    },

    async precheckFeed(
      feedId: string,
      body: Record<string, unknown>,
      signal: AbortSignal,
    ) {
      return json(
        await send(
          `/api/v1/research/feeds/${encodeURIComponent(feedId)}/precheck`,
          signal,
          { body },
        ),
      )
    },

    async submitSignal(body: Record<string, unknown>, signal: AbortSignal) {
      return json(await send('/api/v1/research/signals', signal, { body }))
    },

    async sendToPlanning(
      pitchId: string,
      body: Record<string, unknown>,
      signal: AbortSignal,
    ) {
      return json(
        await send(
          `/api/v1/research/pitches/${encodeURIComponent(pitchId)}/send-to-planning`,
          signal,
          { body },
        ),
      )
    },

    async promotePitch(
      pitchId: string,
      body: Record<string, unknown>,
      signal: AbortSignal,
    ) {
      return json(
        await send(
          `/api/v1/research/pitches/${encodeURIComponent(pitchId)}/promote`,
          signal,
          { body },
        ),
      )
    },

    async updateBudgetCaps(
      body: {
        projectId: string
        weekKey?: string
        openCap: number
        weeklyCap: number
      },
      signal: AbortSignal,
    ) {
      return json(await send('/api/v1/research/budgets', signal, { body }))
    },

    async session(secret: string, signal: AbortSignal): Promise<void> {
      await send('/api/v1/auth/session', signal, {
        authorization: `Bearer ${secret}`,
      })
    },
  }
}
