import type {
  EvaluationCorrectionCreateRequest,
  EvaluationDisputeCreateRequest,
  EvaluationRecord,
  EvaluationRubric,
  EvaluationRubricPublishRequest,
  GovernanceControlRecord,
  GovernanceControlRequest,
  GovernanceExportFormat,
  GovernanceTimelineEntry,
  LedgerChainVerification,
  LedgerCorrection,
  LedgerCorrectionInput,
  LedgerEvent,
  LedgerRetentionPolicy,
  LedgerRetentionSweepResult,
  ViewerGrant,
  ViewerGrantCreateRequest,
  ViewerGrantIssueResponse,
  ViewerGrantRevokeRequest,
} from '../../contracts/governance-v1.ts'
import {
  isLedgerCorrection,
  isLedgerRetentionSweepResult,
  isViewerGrantIssueResponse,
  parseControlsResponse,
  parseEvaluationsResponse,
  parseEventsResponse,
  parseGrantsResponse,
  parseRetentionResponse,
  parseRubricsResponse,
  parseTimelineResponse,
  parseVerificationResponse,
  type TimelineFilters,
} from './validation.ts'

export class GovernanceApiError extends Error {
  readonly status: number
  constructor(status: number, detail?: string) {
    super(
      detail?.trim() ||
        (status === 401
          ? 'Owner session required. Sign in to access live governance data.'
          : status === 403
            ? 'Access denied. Evaluations are owner-only and viewer grants are strictly project-scoped.'
            : status === 404
              ? 'Requested governance record or project was not found.'
              : status === 409
                ? 'Governance state changed or idempotency key conflicted. Refresh and try again.'
                : status === 422
                  ? 'Request rejected by governance validation rules.'
                  : status === 200
                    ? 'Invalid governance payload received from Watchhouse.'
                    : 'Live governance API unavailable. Check server connection and retry.'),
    )
    this.status = status
  }
}

export type DownloadedExport = {
  blob: Blob
  fileName: string
  contentType: string
  byteLength: number
  exportId: string | null
  sha256: string | null
  ledgerEventId: string | null
}

function buildQuery(params: Record<string, string | boolean | number | undefined>) {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '' || v === false) continue
    qs.set(k, String(v))
  }
  const str = qs.toString()
  return str ? `?${str}` : ''
}

function extractFileName(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback
  const match = /filename\*?=(?:UTF-8''|")?([^";\r\n]+)"?/i.exec(disposition)
  if (!match?.[1]) return fallback
  try {
    return decodeURIComponent(match[1].trim())
  } catch {
    return match[1].trim()
  }
}

export function createGovernanceClient(fetchImpl: typeof fetch = fetch) {
  async function send(
    path: string,
    signal: AbortSignal,
    options?: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown },
  ): Promise<Response> {
    const method = options?.method ?? (options?.body !== undefined ? 'POST' : 'GET')
    const headers: Record<string, string> = {}
    if (options?.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }

    let response: Response
    try {
      response = await fetchImpl(path, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers,
        body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      })
    } catch {
      throw new GovernanceApiError(503)
    }
    if (!response.ok) {
      let detail: string | undefined
      try {
        const errBody: unknown = await response.clone().json()
        if (errBody && typeof errBody === 'object') {
          const parsed = errBody as { error?: unknown; message?: unknown }
          const rawMessage = typeof parsed.message === 'string' ? parsed.message.trim() : ''
          const rawError = typeof parsed.error === 'string' ? parsed.error.trim() : ''
          const bareMachineCodes = new Set([
            'unauthorized',
            'forbidden',
            'not_found',
            'invalid_request',
            'conflict',
            'policy_violation',
            'unavailable',
          ])
          if (rawMessage) {
            detail = rawMessage
          } else if (rawError && !bareMachineCodes.has(rawError)) {
            detail = rawError
          }
        }
      } catch {
        // Ignore non-JSON error bodies.
      }
      throw new GovernanceApiError(response.status, detail)
    }
    return response
  }

  async function json(response: Response): Promise<unknown> {
    try {
      return await response.json()
    } catch {
      throw new GovernanceApiError(200)
    }
  }

  return {
    async getTimeline(
      projectId: string,
      filters: Partial<TimelineFilters>,
      signal: AbortSignal,
    ): Promise<GovernanceTimelineEntry[]> {
      const qs = buildQuery({
        projectId,
        search: filters.search?.trim() || undefined,
        source: filters.source || undefined,
        eventType: filters.eventType || undefined,
        result: filters.result || undefined,
        actorKind: filters.actorKind || undefined,
        correlationId: filters.correlationId?.trim() || undefined,
        highRiskOnly: filters.highRiskOnly || undefined,
        includeTombstoned:
          filters.includeTombstoned === undefined
            ? undefined
            : String(filters.includeTombstoned),
      })
      const data = await json(await send(`/api/v1/governance/timeline${qs}`, signal))
      const parsed = parseTimelineResponse(data)
      if (!parsed) throw new GovernanceApiError(200)
      return parsed
    },

    async getEvents(
      projectId: string,
      signal: AbortSignal,
    ): Promise<LedgerEvent[]> {
      const qs = buildQuery({ projectId })
      const data = await json(await send(`/api/v1/governance/events${qs}`, signal))
      const parsed = parseEventsResponse(data)
      if (!parsed) throw new GovernanceApiError(200)
      return parsed
    },

    async appendCorrection(
      eventId: string,
      body: Omit<LedgerCorrectionInput, 'eventId' | 'actor'>,
      signal: AbortSignal,
    ): Promise<LedgerCorrection> {
      const data = await json(
        await send(
          `/api/v1/governance/events/${encodeURIComponent(eventId)}/corrections`,
          signal,
          { method: 'POST', body },
        ),
      )
      const candidate =
        data && typeof data === 'object' && 'correction' in data
          ? (data as { correction: unknown }).correction
          : data
      if (!isLedgerCorrection(candidate)) throw new GovernanceApiError(200)
      return candidate
    },

    async verifyChain(
      projectId: string,
      signal: AbortSignal,
    ): Promise<LedgerChainVerification> {
      const qs = buildQuery({ projectId })
      const data = await json(await send(`/api/v1/governance/verify${qs}`, signal))
      const parsed = parseVerificationResponse(data)
      if (!parsed) throw new GovernanceApiError(200)
      return parsed
    },

    async getControls(
      projectId: string,
      signal: AbortSignal,
    ): Promise<GovernanceControlRecord[]> {
      const qs = buildQuery({ projectId })
      const data = await json(await send(`/api/v1/governance/controls${qs}`, signal))
      const parsed = parseControlsResponse(data)
      if (!parsed) throw new GovernanceApiError(200)
      return parsed
    },

    async submitControl(
      body: GovernanceControlRequest,
      signal: AbortSignal,
    ): Promise<unknown> {
      return json(
        await send('/api/v1/governance/controls', signal, {
          method: 'POST',
          body,
        }),
      )
    },

    async exportReport(
      projectId: string,
      format: GovernanceExportFormat,
      signal: AbortSignal,
    ): Promise<DownloadedExport> {
      const qs = buildQuery({ projectId, format })
      const response = await send(`/api/v1/governance/export${qs}`, signal)
      const blob = await response.blob()
      const contentType = response.headers.get('Content-Type') ?? 'application/octet-stream'
      const fallback = `watchhouse-${projectId}-governance.${format}`
      const fileName = extractFileName(
        response.headers.get('Content-Disposition'),
        fallback,
      )
      return {
        blob,
        fileName,
        contentType,
        byteLength: blob.size,
        exportId: response.headers.get('X-Watchhouse-Export-Id'),
        sha256: response.headers.get('X-Watchhouse-Export-Sha256'),
        ledgerEventId: response.headers.get('X-Watchhouse-Ledger-Event-Id'),
      }
    },

    async getRetention(
      projectId: string,
      signal: AbortSignal,
    ): Promise<LedgerRetentionPolicy> {
      const qs = buildQuery({ projectId })
      const data = await json(await send(`/api/v1/governance/retention${qs}`, signal))
      const parsed = parseRetentionResponse(data)
      if (!parsed) throw new GovernanceApiError(200)
      return parsed
    },

    async updateRetention(
      body: { projectId: string; retentionDays: number; runSweep?: boolean },
      signal: AbortSignal,
    ): Promise<{
      retention: LedgerRetentionPolicy | null
      sweep: LedgerRetentionSweepResult | null
    }> {
      const data = await json(
        await send('/api/v1/governance/retention', signal, {
          method: 'PUT',
          body,
        }),
      )
      const retention = parseRetentionResponse(data)
      let sweep: LedgerRetentionSweepResult | null = null
      if (data && typeof data === 'object' && 'sweep' in data) {
        const candidate = (data as { sweep: unknown }).sweep
        if (isLedgerRetentionSweepResult(candidate)) sweep = candidate
      } else if (isLedgerRetentionSweepResult(data)) {
        sweep = data
      }
      return { retention, sweep }
    },

    async getGrants(
      projectId: string,
      signal: AbortSignal,
    ): Promise<ViewerGrant[]> {
      const qs = buildQuery({ projectId })
      const data = await json(await send(`/api/v1/governance/grants${qs}`, signal))
      const parsed = parseGrantsResponse(data)
      if (!parsed) throw new GovernanceApiError(200)
      return parsed
    },

    async issueGrant(
      body: ViewerGrantCreateRequest,
      signal: AbortSignal,
    ): Promise<ViewerGrantIssueResponse> {
      const data = await json(
        await send('/api/v1/governance/grants', signal, {
          method: 'POST',
          body,
        }),
      )
      if (!isViewerGrantIssueResponse(data)) throw new GovernanceApiError(200)
      return data
    },

    async revokeGrant(
      grantId: string,
      body: ViewerGrantRevokeRequest,
      signal: AbortSignal,
      projectId?: string,
    ): Promise<unknown> {
      const qs = buildQuery({ projectId })
      return json(
        await send(
          `/api/v1/governance/grants/${encodeURIComponent(grantId)}/revoke${qs}`,
          signal,
          { method: 'POST', body },
        ),
      )
    },

    async getRubrics(
      projectId: string,
      signal: AbortSignal,
    ): Promise<EvaluationRubric[]> {
      const qs = buildQuery({ projectId })
      const data = await json(await send(`/api/v1/evaluations/rubrics${qs}`, signal))
      const parsed = parseRubricsResponse(data)
      if (!parsed) throw new GovernanceApiError(200)
      return parsed
    },

    async publishRubric(
      rubricId: string,
      body: EvaluationRubricPublishRequest,
      signal: AbortSignal,
      projectId?: string,
    ): Promise<unknown> {
      const qs = buildQuery({ projectId })
      return json(
        await send(
          `/api/v1/evaluations/rubrics/${encodeURIComponent(rubricId)}/publish${qs}`,
          signal,
          { method: 'POST', body },
        ),
      )
    },

    async getEvaluations(
      projectId: string,
      signal: AbortSignal,
    ): Promise<EvaluationRecord[]> {
      const qs = buildQuery({ projectId })
      const data = await json(await send(`/api/v1/evaluations${qs}`, signal))
      const parsed = parseEvaluationsResponse(data)
      if (!parsed) throw new GovernanceApiError(200)
      return parsed
    },

    async submitDispute(
      evaluationId: string,
      body: EvaluationDisputeCreateRequest,
      signal: AbortSignal,
      projectId?: string,
    ): Promise<unknown> {
      const qs = buildQuery({ projectId })
      return json(
        await send(
          `/api/v1/evaluations/${encodeURIComponent(evaluationId)}/disputes${qs}`,
          signal,
          { method: 'POST', body },
        ),
      )
    },

    async appendEvalCorrection(
      evaluationId: string,
      body: EvaluationCorrectionCreateRequest,
      signal: AbortSignal,
      projectId?: string,
    ): Promise<unknown> {
      const qs = buildQuery({ projectId })
      return json(
        await send(
          `/api/v1/evaluations/${encodeURIComponent(evaluationId)}/corrections${qs}`,
          signal,
          { method: 'POST', body },
        ),
      )
    },
  }
}

export type GovernanceClient = ReturnType<typeof createGovernanceClient>
