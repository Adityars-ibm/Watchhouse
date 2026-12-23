// REST router for Agent Evaluations & Rubrics (Issue #1 Wave A, Package 12).
// Mounted in server/index.ts with a single call:
//   if (await handleEvaluationsRequest(req, res, ctx)) return
//
// ALL `/api/v1/evaluations/*` endpoints are strictly OWNER-ONLY in Wave A.
// Agents, viewer grant tokens, and cross-project callers are denied with 403
// and receive zero evaluation scores, rubric definitions, or counts.

import type { IncomingMessage, ServerResponse } from 'node:http'
import type {
  EvaluationCorrectionCreateRequest,
  EvaluationDisputeCreateRequest,
  EvaluationRubricPublishRequest,
  LedgerActor,
} from '../../contracts/governance-v1.ts'
import { validateLoopbackRequest, type SessionManager } from '../auth.ts'
import {
  EvaluationConflictError,
  EvaluationForbiddenError,
  EvaluationNotFoundError,
  EvaluationPolicyError,
  EvaluationRequestError,
  EvaluationUnauthorizedError,
  type CreateRubricDraftInput,
  type EvaluationsService,
  type ScoreAssignmentInput,
  type UpdateRubricDraftInput,
} from './service.ts'
import { RubricValidationError } from './rubrics.ts'

export type EvaluationsRouteContext = {
  evaluations: EvaluationsService
  sessionManager?: Pick<SessionManager, 'authenticateRequest'>
  /** Optional custom owner auth hook (overrides sessionManager when supplied). */
  authenticateOwner?: (req: IncomingMessage) => { ownerId: string } | null
  /** Optional project authorization check for owner cross-project boundaries. */
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean
  /** Optional loopback validation config (enforced when serverPort is supplied). */
  serverPort?: number
  allowedOrigins?: ReadonlySet<string>
  /** Optional auto-seed of v1 draft rubrics when listing an unseeded project. */
  autoSeedRubrics?: boolean
  maxJsonBodyBytes?: number
}

const DEFAULT_MAX_JSON_BODY_BYTES = 256 * 1024

const RUBRICS_PATH = '/api/v1/evaluations/rubrics'
const RUBRIC_DETAIL_RE = /^\/api\/v1\/evaluations\/rubrics\/([^/]+)$/
const RUBRIC_PUBLISH_RE = /^\/api\/v1\/evaluations\/rubrics\/([^/]+)\/publish$/
const EVALUATIONS_PATH = '/api/v1/evaluations'
const EVALUATION_DETAIL_RE = /^\/api\/v1\/evaluations\/([^/]+)$/
const EVALUATION_DISPUTES_RE = /^\/api\/v1\/evaluations\/([^/]+)\/disputes$/
const EVALUATION_CORRECTIONS_RE = /^\/api\/v1\/evaluations\/([^/]+)\/corrections$/

class PayloadTooLargeError extends Error {
  readonly statusCode = 413
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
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

function getSingleHeader(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name]
  if (raw === undefined) return undefined
  return Array.isArray(raw) ? raw[0] : raw
}

function decodeSegment(raw: string, label: string): string {
  try {
    const decoded = decodeURIComponent(raw)
    if (!decoded || decoded.includes('/') || decoded.includes('\0')) {
      throw new EvaluationRequestError(`Invalid ${label} parameter`)
    }
    return decoded
  } catch {
    throw new EvaluationRequestError(`Invalid ${label} parameter`)
  }
}

function readJsonBody(
  req: IncomingMessage,
  maxBytes = DEFAULT_MAX_JSON_BODY_BYTES,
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
        reject(new EvaluationRequestError('Request body must not be empty'))
        return
      }
      try {
        const parsed = JSON.parse(raw) as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new EvaluationRequestError('Request body must be a JSON object'))
          return
        }
        resolve(parsed as Record<string, unknown>)
      } catch {
        reject(new EvaluationRequestError('Request body must be valid JSON'))
      }
    })

    req.on('error', () => {
      if (done) return
      done = true
      reject(new EvaluationRequestError('Failed to read request body'))
    })
  })
}

function authenticateOwnerOnly(
  req: IncomingMessage,
  ctx: EvaluationsRouteContext,
): LedgerActor {
  // Explicitly reject viewer grant tokens and non-owner actor headers with 403
  // and zero evaluation/rubric data or cross-project inference.
  const viewerTokenHeader = getSingleHeader(req, 'x-watchhouse-viewer-token')
  const authHeader = getSingleHeader(req, 'authorization')
  if (viewerTokenHeader || (authHeader && /^Bearer\s+/i.test(authHeader))) {
    throw new EvaluationForbiddenError(
      'Evaluations and rubrics are owner-only in Wave A; viewer grants are denied.',
    )
  }

  const declaredActorKind = getSingleHeader(req, 'x-watchhouse-actor-kind')
  if (declaredActorKind && declaredActorKind.trim().toLowerCase() !== 'owner') {
    throw new EvaluationForbiddenError(
      'Evaluations and rubrics are owner-only in Wave A; agents cannot read their own evaluations.',
    )
  }

  const session = ctx.authenticateOwner
    ? ctx.authenticateOwner(req)
    : ctx.sessionManager
      ? ctx.sessionManager.authenticateRequest(req)
      : null

  if (!session || !session.ownerId) {
    throw new EvaluationUnauthorizedError('Authenticated owner session required')
  }

  return {
    actorId: session.ownerId,
    actorKind: 'owner',
  }
}

function requireProjectId(
  params: URLSearchParams,
  body?: Record<string, unknown>,
): string {
  const raw = params.get('projectId') ?? (typeof body?.projectId === 'string' ? body.projectId : null)
  if (!raw || raw.trim().length === 0) {
    throw new EvaluationRequestError('projectId is required')
  }
  return raw.trim()
}

function enforceProjectScope(
  actor: LedgerActor,
  projectId: string,
  ctx: EvaluationsRouteContext,
): void {
  if (
    ctx.isOwnerAuthorizedForProject &&
    !ctx.isOwnerAuthorizedForProject(actor.actorId, projectId)
  ) {
    throw new EvaluationForbiddenError('Forbidden: project access denied')
  }
}

function handleError(res: ServerResponse, err: unknown): void {
  if (
    err instanceof EvaluationRequestError ||
    err instanceof EvaluationUnauthorizedError ||
    err instanceof EvaluationForbiddenError ||
    err instanceof EvaluationNotFoundError ||
    err instanceof EvaluationConflictError ||
    err instanceof EvaluationPolicyError ||
    err instanceof RubricValidationError ||
    err instanceof PayloadTooLargeError
  ) {
    sendJson(res, err.statusCode, { error: err.message })
    return
  }
  sendJson(res, 500, { error: 'Internal evaluations server error' })
}

export async function handleEvaluationsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: EvaluationsRouteContext,
): Promise<boolean> {
  const pathname = getPathname(req)
  if (pathname !== EVALUATIONS_PATH && !pathname.startsWith(`${EVALUATIONS_PATH}/`)) {
    return false
  }

  try {
    if (ctx.serverPort !== undefined) {
      const ok = validateLoopbackRequest(req, {
        serverPort: ctx.serverPort,
        allowedOrigins: ctx.allowedOrigins,
      })
      if (!ok) {
        sendJson(res, 403, { error: 'Forbidden: loopback Host/Origin required' })
        return true
      }
    }

    const params = getSearchParams(req)
    if (hasQueryCredentials(params)) {
      sendJson(res, 403, { error: 'forbidden' })
      return true
    }

    const actor = authenticateOwnerOnly(req, ctx)
    const method = (req.method ?? 'GET').toUpperCase()
    const maxBytes = ctx.maxJsonBodyBytes ?? DEFAULT_MAX_JSON_BODY_BYTES

    // GET /api/v1/evaluations/rubrics?projectId=...
    if (pathname === RUBRICS_PATH && method === 'GET') {
      const projectId = requireProjectId(params)
      enforceProjectScope(actor, projectId, ctx)
      const rubrics = ctx.autoSeedRubrics
        ? ctx.evaluations.seedDefaultRubrics(projectId, actor)
        : ctx.evaluations.listRubrics(projectId, actor)
      sendJson(res, 200, { projectId, rubrics })
      return true
    }

    // POST /api/v1/evaluations/rubrics
    if (pathname === RUBRICS_PATH && method === 'POST') {
      const body = await readJsonBody(req, maxBytes)
      const projectId = requireProjectId(params, body)
      enforceProjectScope(actor, projectId, ctx)
      const rubric = ctx.evaluations.createRubricDraft(
        { ...(body as unknown as CreateRubricDraftInput), projectId },
        actor,
      )
      sendJson(res, 201, { rubric })
      return true
    }

    // POST /api/v1/evaluations/rubrics/:id/publish
    const publishMatch = RUBRIC_PUBLISH_RE.exec(pathname)
    if (publishMatch && method === 'POST') {
      const rubricId = decodeSegment(publishMatch[1], 'rubricId')
      const body = await readJsonBody(req, maxBytes)
      const projectId = requireProjectId(params, body)
      enforceProjectScope(actor, projectId, ctx)
      const result = ctx.evaluations.publishRubric(
        projectId,
        rubricId,
        body as unknown as EvaluationRubricPublishRequest,
        actor,
      )
      sendJson(res, 200, result)
      return true
    }

    // PUT /api/v1/evaluations/rubrics/:id
    const rubricDetailMatch = RUBRIC_DETAIL_RE.exec(pathname)
    if (rubricDetailMatch && method === 'PUT') {
      const rubricId = decodeSegment(rubricDetailMatch[1], 'rubricId')
      const body = await readJsonBody(req, maxBytes)
      const projectId = requireProjectId(params, body)
      enforceProjectScope(actor, projectId, ctx)
      const rubric = ctx.evaluations.updateRubricDraft(
        projectId,
        rubricId,
        body as unknown as UpdateRubricDraftInput,
        actor,
      )
      sendJson(res, 200, { rubric })
      return true
    }

    // GET /api/v1/evaluations?projectId=...
    if (pathname === EVALUATIONS_PATH && method === 'GET') {
      const projectId = requireProjectId(params)
      enforceProjectScope(actor, projectId, ctx)
      const evaluations = ctx.evaluations.listEvaluations(projectId, actor)
      sendJson(res, 200, { projectId, evaluations })
      return true
    }

    // POST /api/v1/evaluations
    if (pathname === EVALUATIONS_PATH && method === 'POST') {
      const body = await readJsonBody(req, maxBytes)
      const projectId = requireProjectId(params, body)
      enforceProjectScope(actor, projectId, ctx)
      const result = ctx.evaluations.scoreAssignment(
        { ...(body as unknown as ScoreAssignmentInput), projectId },
        actor,
      )
      sendJson(res, result.deduplicated ? 200 : 201, result)
      return true
    }

    // POST /api/v1/evaluations/:id/disputes
    const disputeMatch = EVALUATION_DISPUTES_RE.exec(pathname)
    if (disputeMatch && method === 'POST') {
      const evaluationId = decodeSegment(disputeMatch[1], 'evaluationId')
      const body = await readJsonBody(req, maxBytes)
      const projectId = requireProjectId(params, body)
      enforceProjectScope(actor, projectId, ctx)
      const result = ctx.evaluations.submitDispute(
        projectId,
        evaluationId,
        body as unknown as EvaluationDisputeCreateRequest,
        actor,
      )
      sendJson(res, result.deduplicated ? 200 : 201, result)
      return true
    }

    // POST /api/v1/evaluations/:id/corrections
    const correctionMatch = EVALUATION_CORRECTIONS_RE.exec(pathname)
    if (correctionMatch && method === 'POST') {
      const evaluationId = decodeSegment(correctionMatch[1], 'evaluationId')
      const body = await readJsonBody(req, maxBytes)
      const projectId = requireProjectId(params, body)
      enforceProjectScope(actor, projectId, ctx)
      const result = ctx.evaluations.appendEvaluationCorrection(
        projectId,
        evaluationId,
        body as unknown as EvaluationCorrectionCreateRequest,
        actor,
      )
      sendJson(res, result.deduplicated ? 200 : 201, result)
      return true
    }

    // GET /api/v1/evaluations/:id?projectId=...
    const evalDetailMatch = EVALUATION_DETAIL_RE.exec(pathname)
    if (evalDetailMatch && method === 'GET') {
      const evaluationId = decodeSegment(evalDetailMatch[1], 'evaluationId')
      const projectId = requireProjectId(params)
      enforceProjectScope(actor, projectId, ctx)
      const evaluation = ctx.evaluations.getEvaluation(projectId, evaluationId, actor)
      sendJson(res, 200, { evaluation })
      return true
    }

    sendJson(res, 404, { error: 'Evaluations endpoint not found' })
    return true
  } catch (err) {
    handleError(res, err)
    return true
  }
}
