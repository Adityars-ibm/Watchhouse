import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SessionManager } from '../auth.ts'
import { formatLogError, logError, logWarn } from '../logger.ts'
import type {
  GovernanceControlKind,
  GovernanceControlRequest,
  GovernanceControlTargetKind,
  LedgerActor,
  LedgerActorKind,
  LedgerCorrectionInput,
  LedgerEventAppendInput,
  LedgerEventType,
  LedgerResult,
  LedgerSource,
  LedgerTimelineQuery,
  ViewerGrantCreateRequest,
  ViewerGrantRevokeRequest,
  ViewerGrantScope,
} from '../../contracts/governance-v1.ts'
import { generateGovernanceExport, parseExportFormat } from './export.ts'
import {
  GovernanceConflictError,
  GovernanceForbiddenError,
  GovernanceNotFoundError,
  GovernancePolicyError,
  GovernanceRequestError,
  GovernanceUnauthorizedError,
  GovernanceUnavailableError,
  extractViewerTokenFromRequest,
  type GovernanceAuthContext,
  type GovernanceService,
} from './service.ts'

export type GovernanceRouteContext = {
  service: GovernanceService
  sessionManager: SessionManager
  /** Optional project authorization check for owner cross-project boundaries. */
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean
}

const MAX_JSON_BODY_BYTES = 256 * 1024
const GOVERNANCE_PREFIX = '/api/v1/governance'

const EVENT_CORRECTIONS_RE = /^\/api\/v1\/governance\/events\/([^/]+)\/corrections$/
const GRANT_REVOKE_RE = /^\/api\/v1\/governance\/grants\/([^/]+)\/revoke$/

const VALID_SOURCES = new Set<LedgerSource>([
  'registry',
  'runs',
  'memory',
  'inbox',
  'rooms',
  'delivery',
  'manager',
  'governance',
  'evaluations',
  'system',
])

const VALID_EVENT_TYPES = new Set<LedgerEventType>([
  'assignment',
  'delegation',
  'tool_attempt',
  'policy_check',
  'approval',
  'denial',
  'memory_read',
  'memory_change',
  'handoff',
  'review',
  'cost',
  'retry',
  'release',
  'incident',
  'outcome',
  'export',
  'human_intervention',
  'rubric_change',
  'override',
  'viewer_grant',
  'retention_tombstone',
  'correction',
])

const VALID_RESULTS = new Set<LedgerResult>([
  'allowed',
  'denied',
  'succeeded',
  'failed',
  'unknown',
  'blocked',
  'recorded',
])

const VALID_ACTOR_KINDS = new Set<LedgerActorKind>([
  'owner',
  'agent',
  'supervisor',
  'system',
  'viewer',
])

class PayloadTooLargeError extends Error {
  readonly statusCode = 413
}

function getPathname(req: IncomingMessage): string {
  const raw = req.url ?? '/'
  const qIdx = raw.indexOf('?')
  return qIdx === -1 ? raw : raw.slice(0, qIdx)
}

function getSearchParams(req: IncomingMessage): URLSearchParams {
  return new URL(req.url ?? '/', 'http://127.0.0.1').searchParams
}

function hasQueryCredentials(searchParams: URLSearchParams): boolean {
  for (const key of searchParams.keys()) {
    const lower = key.toLowerCase()
    if (
      lower === 'token' ||
      lower === 'secret' ||
      lower === 'auth' ||
      lower === 'session' ||
      lower === 'viewertoken' ||
      lower === 'viewer_token'
    ) {
      return true
    }
  }
  return false
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(payload),
    ...extraHeaders,
  })
  res.end(payload)
}

function sendGovernanceError(res: ServerResponse, err: unknown): void {
  if (err instanceof PayloadTooLargeError) {
    sendJson(res, 413, { error: 'payload_too_large' })
    return
  }
  if (err instanceof GovernanceUnauthorizedError) {
    sendJson(res, 401, { error: 'unauthorized' })
    return
  }
  if (err instanceof GovernanceForbiddenError) {
    // Strictly generic body: zero cross-project counts, titles, or existence leaks.
    sendJson(res, 403, { error: 'forbidden' })
    return
  }
  if (err instanceof GovernanceNotFoundError) {
    sendJson(res, 404, { error: 'not_found' })
    return
  }
  if (err instanceof GovernanceRequestError) {
    sendJson(res, 400, { error: 'invalid_request', message: err.message })
    return
  }
  if (err instanceof GovernanceConflictError) {
    sendJson(res, 409, { error: 'conflict', message: err.message })
    return
  }
  if (err instanceof GovernancePolicyError) {
    sendJson(res, 422, { error: 'policy_violation', message: err.message })
    return
  }
  if (err instanceof GovernanceUnavailableError) {
    logError('governance_unavailable', { error: formatLogError(err) })
    sendJson(res, 503, { error: 'unavailable' })
    return
  }
  logError('governance_unhandled_error', { error: formatLogError(err) })
  sendJson(res, 503, { error: 'unavailable' })
}

function readJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    let done = false

    req.on('data', (chunk: Buffer) => {
      if (done) return
      totalBytes += chunk.length
      if (totalBytes > maxBytes) {
        done = true
        reject(new PayloadTooLargeError('Request payload exceeds maximum allowed size'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })

    req.on('end', () => {
      if (done) return
      done = true
      const raw = Buffer.concat(chunks).toString('utf8')
      if (raw.trim().length === 0) {
        reject(new GovernanceRequestError('Request body must not be empty'))
        return
      }
      try {
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new GovernanceRequestError('Request body must be a JSON object'))
          return
        }
        resolve(parsed as Record<string, unknown>)
      } catch {
        reject(new GovernanceRequestError('Request body must be valid JSON'))
      }
    })

    req.on('error', () => {
      if (done) return
      done = true
      reject(new GovernanceRequestError('Failed to read request body'))
    })
  })
}

function decodePathParam(raw: string, label: string): string {
  try {
    const decoded = decodeURIComponent(raw)
    if (!decoded || decoded.includes('/') || decoded.includes('\0')) {
      throw new GovernanceRequestError(`Invalid ${label} parameter`)
    }
    return decoded
  } catch (err) {
    if (err instanceof GovernanceRequestError) throw err
    throw new GovernanceRequestError(`Invalid ${label} parameter`)
  }
}

function resolveAuth(req: IncomingMessage, ctx: GovernanceRouteContext): GovernanceAuthContext {
  const session = ctx.sessionManager.authenticateRequest(req)
  if (session) {
    return { kind: 'owner', ownerId: session.ownerId }
  }
  const viewerHeader = extractViewerTokenFromRequest(req)
  if (viewerHeader.present) {
    const grant = ctx.service.authenticateViewerToken(viewerHeader.token)
    if (!grant) {
      logWarn('governance_viewer_token_rejected', {
        method: (req.method ?? 'GET').toUpperCase(),
        path: (req.url ?? '/').split('?')[0],
      })
      throw new GovernanceForbiddenError('forbidden')
    }
    return { kind: 'viewer', grant }
  }
  throw new GovernanceUnauthorizedError('unauthorized')
}

function requireOwner(auth: GovernanceAuthContext): { ownerId: string; actor: LedgerActor } {
  if (auth.kind !== 'owner') {
    throw new GovernanceForbiddenError('forbidden')
  }
  return {
    ownerId: auth.ownerId,
    actor: { actorId: auth.ownerId, actorKind: 'owner', displayName: 'Project Owner' },
  }
}

function requireOwnerProjectAccess(
  ownerId: string,
  projectId: string,
  ctx: GovernanceRouteContext,
): void {
  if (
    ctx.isOwnerAuthorizedForProject &&
    !ctx.isOwnerAuthorizedForProject(ownerId, projectId)
  ) {
    throw new GovernanceForbiddenError('forbidden')
  }
  ctx.service.authorizeOwnerProject(ownerId, projectId)
}

function requireProjectId(raw: string | null | undefined): string {
  if (!raw || raw.trim().length === 0) {
    throw new GovernanceRequestError('projectId is required')
  }
  return raw.trim()
}

function parseTimelineQuery(
  searchParams: URLSearchParams,
  projectId: string,
): LedgerTimelineQuery {
  const query: LedgerTimelineQuery = { projectId }
  const search = searchParams.get('search')
  if (search) query.search = search

  const source = searchParams.get('source')
  if (source) {
    if (!VALID_SOURCES.has(source as LedgerSource)) {
      throw new GovernanceRequestError('Invalid source filter')
    }
    query.source = source as LedgerSource
  }

  const eventType = searchParams.get('eventType')
  if (eventType) {
    if (!VALID_EVENT_TYPES.has(eventType as LedgerEventType)) {
      throw new GovernanceRequestError('Invalid eventType filter')
    }
    query.eventType = eventType as LedgerEventType
  }

  const result = searchParams.get('result')
  if (result) {
    if (!VALID_RESULTS.has(result as LedgerResult)) {
      throw new GovernanceRequestError('Invalid result filter')
    }
    query.result = result as LedgerResult
  }

  const actorKind = searchParams.get('actorKind')
  if (actorKind) {
    if (!VALID_ACTOR_KINDS.has(actorKind as LedgerActorKind)) {
      throw new GovernanceRequestError('Invalid actorKind filter')
    }
    query.actorKind = actorKind as LedgerActorKind
  }

  const correlationId = searchParams.get('correlationId')
  if (correlationId) query.correlationId = correlationId

  const highRiskOnly = searchParams.get('highRiskOnly')
  if (highRiskOnly === 'true' || highRiskOnly === '1') query.highRiskOnly = true

  const includeTombstoned = searchParams.get('includeTombstoned')
  if (includeTombstoned === 'false' || includeTombstoned === '0') {
    query.includeTombstoned = false
  } else if (includeTombstoned === 'true' || includeTombstoned === '1') {
    query.includeTombstoned = true
  }

  const from = searchParams.get('from')
  if (from) query.from = from

  const to = searchParams.get('to')
  if (to) query.to = to

  const afterSequence = searchParams.get('afterSequence')
  if (afterSequence !== null && afterSequence !== '') {
    const parsed = Number(afterSequence)
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new GovernanceRequestError('afterSequence must be a non-negative integer')
    }
    query.afterSequence = parsed
  }

  const limit = searchParams.get('limit')
  if (limit !== null && limit !== '') {
    const parsed = Number(limit)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
      throw new GovernanceRequestError('limit must be an integer between 1 and 1000')
    }
    query.limit = parsed
  }

  return query
}

/**
 * Mountable HTTP router for all `/api/v1/governance/*` endpoints.
 * Returns `true` if the request matched and was handled, `false` otherwise.
 */
export async function handleGovernanceRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: GovernanceRouteContext,
): Promise<boolean> {
  const pathname = getPathname(req)
  if (pathname !== GOVERNANCE_PREFIX && !pathname.startsWith(`${GOVERNANCE_PREFIX}/`)) {
    return false
  }

  const method = (req.method ?? 'GET').toUpperCase()
  const searchParams = getSearchParams(req)

  if (hasQueryCredentials(searchParams)) {
    sendJson(res, 403, { error: 'forbidden' })
    return true
  }

  try {
    // 1. GET /api/v1/governance/timeline
    if (pathname === `${GOVERNANCE_PREFIX}/timeline`) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return true
      }
      const auth = resolveAuth(req, ctx)
      const projectId = requireProjectId(searchParams.get('projectId'))
      if (auth.kind === 'owner') requireOwnerProjectAccess(auth.ownerId, projectId, ctx)
      ctx.service.authorizeGovernanceRead(auth, projectId, 'timeline:read')
      const query = parseTimelineQuery(searchParams, projectId)
      const timeline = ctx.service.getTimeline(query)
      sendJson(res, 200, {
        projectId,
        timeline,
        reviewPolicy: ctx.service.getReviewPolicy(),
      })
      return true
    }

    // 2. GET / POST /api/v1/governance/events
    if (pathname === `${GOVERNANCE_PREFIX}/events`) {
      if (method === 'GET') {
        const auth = resolveAuth(req, ctx)
        const projectId = requireProjectId(searchParams.get('projectId'))
        if (auth.kind === 'owner') requireOwnerProjectAccess(auth.ownerId, projectId, ctx)
        ctx.service.authorizeGovernanceRead(auth, projectId, 'audit:read')
        const query = parseTimelineQuery(searchParams, projectId)
        sendJson(res, 200, {
          projectId,
          events: ctx.service.listEvents(query),
        })
        return true
      }
      if (method === 'POST') {
        const auth = resolveAuth(req, ctx)
        const { ownerId, actor } = requireOwner(auth)
        const body = await readJsonBody(req)
        const rawActor = body.actor as LedgerActor | undefined
        const projectId = requireProjectId(
          typeof body.projectId === 'string' ? body.projectId : null,
        )
        requireOwnerProjectAccess(ownerId, projectId, ctx)
        const normalizedActor: LedgerActor = (() => {
          if (rawActor && typeof rawActor === 'object') {
            if (typeof rawActor.actorId !== 'string' || rawActor.actorId.trim().length === 0) {
              throw new GovernanceRequestError('actor.actorId must be a non-empty string')
            }
            if (!VALID_ACTOR_KINDS.has(rawActor.actorKind)) {
              throw new GovernanceRequestError(`Invalid actor.actorKind: ${String(rawActor.actorKind)}`)
            }
            return {
              actorId: rawActor.actorId.trim(),
              actorKind: rawActor.actorKind,
              ...(typeof rawActor.displayName === 'string'
                ? { displayName: rawActor.displayName }
                : {}),
            }
          }
          return actor
        })()
        const input: LedgerEventAppendInput = {
          projectId,
          idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '',
          timestamp: typeof body.timestamp === 'string' ? body.timestamp : undefined,
          actor: normalizedActor,
          correlationId:
            typeof body.correlationId === 'string' ? body.correlationId : null,
          source: body.source as LedgerSource,
          action: typeof body.action === 'string' ? body.action : '',
          eventType: body.eventType as LedgerEventType,
          summary: typeof body.summary === 'string' ? body.summary : '',
          statedRationale:
            typeof body.statedRationale === 'string' ? body.statedRationale : null,
          result: body.result as LedgerResult,
          evidenceRefs: Array.isArray(body.evidenceRefs)
            ? (body.evidenceRefs as LedgerEventAppendInput['evidenceRefs'])
            : undefined,
          highRisk: body.highRisk === true,
          pinnedVersions:
            body.pinnedVersions && typeof body.pinnedVersions === 'object'
              ? (body.pinnedVersions as LedgerEventAppendInput['pinnedVersions'])
              : undefined,
          payload:
            body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
              ? (body.payload as Record<string, unknown>)
              : null,
        }
        if (!VALID_SOURCES.has(input.source)) {
          throw new GovernanceRequestError('Invalid source')
        }
        if (!VALID_EVENT_TYPES.has(input.eventType)) {
          throw new GovernanceRequestError('Invalid eventType')
        }
        if (!VALID_RESULTS.has(input.result)) {
          throw new GovernanceRequestError('Invalid result')
        }
        const event = ctx.service.appendEvent(input)
        sendJson(res, 201, { event })
        return true
      }
      sendJson(res, 405, { error: 'method_not_allowed' })
      return true
    }

    // 3. POST /api/v1/governance/events/:id/corrections
    const correctionMatch = EVENT_CORRECTIONS_RE.exec(pathname)
    if (correctionMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return true
      }
      const auth = resolveAuth(req, ctx)
      const { ownerId, actor } = requireOwner(auth)
      const eventId = decodePathParam(correctionMatch[1], 'eventId')
      const body = await readJsonBody(req)
      const projectId = requireProjectId(
        typeof body.projectId === 'string' ? body.projectId : searchParams.get('projectId'),
      )
      requireOwnerProjectAccess(ownerId, projectId, ctx)
      const input: LedgerCorrectionInput = {
        projectId,
        eventId,
        idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '',
        timestamp: typeof body.timestamp === 'string' ? body.timestamp : undefined,
        actor,
        reason: typeof body.reason === 'string' ? body.reason : '',
        correctedFields:
          body.correctedFields &&
          typeof body.correctedFields === 'object' &&
          !Array.isArray(body.correctedFields)
            ? (body.correctedFields as Record<string, unknown>)
            : {},
        evidenceRefs: Array.isArray(body.evidenceRefs)
          ? (body.evidenceRefs as LedgerCorrectionInput['evidenceRefs'])
          : undefined,
      }
      const correction = ctx.service.appendCorrection(input)
      sendJson(res, 201, { correction })
      return true
    }

    // 4. GET /api/v1/governance/verify
    if (pathname === `${GOVERNANCE_PREFIX}/verify`) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return true
      }
      const auth = resolveAuth(req, ctx)
      const projectId = requireProjectId(searchParams.get('projectId'))
      if (auth.kind === 'owner') requireOwnerProjectAccess(auth.ownerId, projectId, ctx)
      ctx.service.authorizeGovernanceRead(auth, projectId, 'audit:read')
      const verification = ctx.service.verifyChain(projectId)
      sendJson(res, 200, verification)
      return true
    }

    // 5. GET / POST /api/v1/governance/controls
    if (pathname === `${GOVERNANCE_PREFIX}/controls`) {
      if (method === 'GET') {
        const auth = resolveAuth(req, ctx)
        const projectId = requireProjectId(searchParams.get('projectId'))
        if (auth.kind === 'owner') requireOwnerProjectAccess(auth.ownerId, projectId, ctx)
        ctx.service.authorizeGovernanceRead(auth, projectId, 'controls:read')
        sendJson(res, 200, {
          projectId,
          controls: ctx.service.getControls(projectId),
          reviewPolicy: ctx.service.getReviewPolicy(),
        })
        return true
      }
      if (method === 'POST') {
        const auth = resolveAuth(req, ctx)
        const { ownerId, actor } = requireOwner(auth)
        const body = await readJsonBody(req)
        const projectId = requireProjectId(
          typeof body.projectId === 'string' ? body.projectId : null,
        )
        requireOwnerProjectAccess(ownerId, projectId, ctx)
        const reqBody: GovernanceControlRequest = {
          projectId,
          kind: body.kind as GovernanceControlKind,
          targetKind: body.targetKind as GovernanceControlTargetKind,
          targetId: typeof body.targetId === 'string' ? body.targetId : '',
          scope: typeof body.scope === 'string' ? body.scope : '',
          impact: typeof body.impact === 'string' ? body.impact : '',
          rationale: typeof body.rationale === 'string' ? body.rationale : '',
          idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '',
          correlationId:
            typeof body.correlationId === 'string' ? body.correlationId : null,
        }
        const control = await ctx.service.executeControl(reqBody, actor)
        sendJson(res, 201, { control })
        return true
      }
      sendJson(res, 405, { error: 'method_not_allowed' })
      return true
    }

    // 6. GET /api/v1/governance/export
    if (pathname === `${GOVERNANCE_PREFIX}/export`) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return true
      }
      const auth = resolveAuth(req, ctx)
      const projectId = requireProjectId(searchParams.get('projectId'))
      if (auth.kind === 'owner') requireOwnerProjectAccess(auth.ownerId, projectId, ctx)
      ctx.service.authorizeGovernanceRead(auth, projectId, 'export:read')
      const format = parseExportFormat(searchParams.get('format'))
      const query = parseTimelineQuery(searchParams, projectId)
      const { projectId: _pid, ...filters } = query
      const generated = generateGovernanceExport(ctx.service, auth, {
        projectId,
        format,
        query: filters,
      })
      res.writeHead(200, {
        'Content-Type': generated.contentType,
        'Content-Disposition': `attachment; filename="${generated.fileName}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Watchhouse-Export-Id': generated.receipt.exportId,
        'X-Watchhouse-Export-Sha256': generated.receipt.sha256,
        'X-Watchhouse-Ledger-Event-Id': generated.receipt.ledgerEventId,
        'Content-Length': generated.body.byteLength,
      })
      res.end(generated.body)
      return true
    }

    // 7. GET / PUT /api/v1/governance/retention
    if (pathname === `${GOVERNANCE_PREFIX}/retention`) {
      const auth = resolveAuth(req, ctx)
      const { ownerId } = requireOwner(auth)
      if (method === 'GET') {
        const projectId = requireProjectId(searchParams.get('projectId'))
        requireOwnerProjectAccess(ownerId, projectId, ctx)
        sendJson(res, 200, ctx.service.getRetention(projectId))
        return true
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req)
        const projectId = requireProjectId(typeof body.projectId === 'string' ? body.projectId : null)
        requireOwnerProjectAccess(ownerId, projectId, ctx)
        const retentionDays = body.retentionDays as number
        const result = ctx.service.updateRetention(projectId, retentionDays, ownerId, {
          runSweep: body.runSweep === true,
          idempotencyKey:
            typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined,
        })
        sendJson(res, 200, result)
        return true
      }
      sendJson(res, 405, { error: 'method_not_allowed' })
      return true
    }

    // 8. GET / POST /api/v1/governance/grants
    if (pathname === `${GOVERNANCE_PREFIX}/grants`) {
      const auth = resolveAuth(req, ctx)
      const { ownerId, actor } = requireOwner(auth)
      if (method === 'GET') {
        const projectId = requireProjectId(searchParams.get('projectId'))
        requireOwnerProjectAccess(ownerId, projectId, ctx)
        sendJson(res, 200, {
          projectId,
          grants: ctx.service.listGrants(projectId),
        })
        return true
      }
      if (method === 'POST') {
        const body = await readJsonBody(req)
        const projectId = requireProjectId(
          typeof body.projectId === 'string' ? body.projectId : null,
        )
        requireOwnerProjectAccess(ownerId, projectId, ctx)
        const reqBody: ViewerGrantCreateRequest = {
          projectId,
          label: typeof body.label === 'string' ? body.label : '',
          scopes: Array.isArray(body.scopes) ? (body.scopes as ViewerGrantScope[]) : [],
          expiresAt:
            body.expiresAt === null || body.expiresAt === undefined
              ? null
              : String(body.expiresAt),
          idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '',
        }
        const issued = ctx.service.issueGrant(reqBody, actor)
        sendJson(res, 201, issued)
        return true
      }
      sendJson(res, 405, { error: 'method_not_allowed' })
      return true
    }

    // 9. POST /api/v1/governance/grants/:id/revoke
    const revokeMatch = GRANT_REVOKE_RE.exec(pathname)
    if (revokeMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return true
      }
      const auth = resolveAuth(req, ctx)
      const { ownerId, actor } = requireOwner(auth)
      const grantId = decodePathParam(revokeMatch[1], 'grantId')
      const body = await readJsonBody(req)
      const projectId =
        typeof body.projectId === 'string'
          ? body.projectId
          : searchParams.get('projectId')
      if (projectId) {
        requireOwnerProjectAccess(ownerId, projectId, ctx)
      }
      const reqBody: ViewerGrantRevokeRequest = {
        reason: typeof body.reason === 'string' ? body.reason : '',
        idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '',
      }
      const revoked = ctx.service.revokeGrant(
        projectId,
        grantId,
        reqBody,
        actor,
        ctx.isOwnerAuthorizedForProject,
      )
      sendJson(res, 200, revoked)
      return true
    }

    sendJson(res, 404, { error: 'not_found' })
    return true
  } catch (err) {
    sendGovernanceError(res, err)
    return true
  }
}
