import type {
  CreateRoomRequest,
  DesignRoomsSnapshot,
  RecordDecisionRequest,
  SubmitDemoFeedbackRequest,
  SubmitPositionRequest,
} from '../../contracts/rooms-v1.ts'
import { validateDesignRoomsSnapshot } from './validation.ts'

export class RoomsApiError extends Error {
  readonly status: number
  constructor(status: number) {
    super(
      status === 401
        ? 'Owner session required.'
        : status === 403
          ? 'Access denied. Check your project permissions.'
          : status === 409
            ? 'Room state changed. Refresh before trying again.'
            : status === 422
              ? 'Request rejected by room protocol rules.'
              : status === 200
                ? 'Invalid design rooms response from Watchhouse.'
                : 'Live rooms unavailable. Check server connection and retry.',
    )
    this.status = status
  }
}

export function createRoomsClient(fetchImpl: typeof fetch = fetch) {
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
      throw new RoomsApiError(503)
    }
    if (!response.ok) throw new RoomsApiError(response.status)
    return response
  }

  async function json(response: Response): Promise<unknown> {
    try {
      return await response.json()
    } catch {
      throw new RoomsApiError(200)
    }
  }

  return {
    async load(
      signal: AbortSignal,
      projectId?: string,
    ): Promise<DesignRoomsSnapshot> {
      const qs = projectId
        ? `?projectId=${encodeURIComponent(projectId)}`
        : ''
      const data = await json(await send(`/api/v1/rooms${qs}`, signal))
      if (!validateDesignRoomsSnapshot(data, 'live')) {
        throw new RoomsApiError(200)
      }
      return data
    },

    async createRoom(body: CreateRoomRequest, signal: AbortSignal) {
      return json(await send('/api/v1/rooms', signal, { body }))
    },

    async submitPosition(
      roomId: string,
      body: SubmitPositionRequest,
      signal: AbortSignal,
    ) {
      return json(
        await send(
          `/api/v1/rooms/${encodeURIComponent(roomId)}/positions`,
          signal,
          { body },
        ),
      )
    },

    async reveal(
      roomId: string,
      signal: AbortSignal,
      forceAfterDeadline = false,
    ) {
      return json(
        await send(
          `/api/v1/rooms/${encodeURIComponent(roomId)}/reveal`,
          signal,
          { body: { forceAfterDeadline } },
        ),
      )
    },

    async recordDecision(
      roomId: string,
      body: RecordDecisionRequest,
      signal: AbortSignal,
    ) {
      return json(
        await send(
          `/api/v1/rooms/${encodeURIComponent(roomId)}/decision`,
          signal,
          { body },
        ),
      )
    },

    async submitDemoFeedback(
      roomId: string,
      body: SubmitDemoFeedbackRequest,
      signal: AbortSignal,
    ) {
      return json(
        await send(
          `/api/v1/rooms/${encodeURIComponent(roomId)}/demo-feedback`,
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
  }
}
