import { githubWorkspace } from './manager/github.ts'
import { createManager } from './manager/service.ts'
import { createOnboarding, projectAccess, type Onboarding } from './onboarding/service.ts'
import {
  ensureOnboardingReposTable,
  githubReader,
  IntakeError,
  isValidRepoSlug,
  listOnboardingRepos,
  mergeRepoNames,
} from './onboarding/github.ts'
import {
  archiveProject,
  deleteProject,
  ensureArchivedProjectsTable,
  listArchivedProjects,
  restoreProject,
} from './onboarding/lifecycle.ts'
import {
  bootstrapWorkspace,
  cloneAndInspectWorkspace,
  ensureProjectWorkspacesTable,
  getWorkspaceState,
  resolveManagedProjectWorkspace,
} from './onboarding/workspace-bootstrap.ts'
import { effectiveBindings } from './onboarding/bindings.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { completeTeamWork } from './onboarding/work.ts'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { pathToFileURL } from 'node:url'
import {
  formatLogError,
  logError,
  logInfo,
  logWarn,
} from './logger.ts'
import {
  buildDefaultAllowedOrigins,
  createSessionManager,
  createSqliteOwnerSecretStore,
  createSqliteOwnerSessionStore,
  isLoopbackBindHost,
  validateLoopbackRequest,
  type SessionManager,
} from './auth.ts'
import { loadStartupBindings } from './dam/bindings-loader.ts'
import {
  createDamCliAdapter,
  type DamAdapterLogEvent,
  validateAgentId,
} from './dam/cli-adapter.ts'
import { createBobCliAdapter } from './dam/bob-cli-adapter.ts'
import { createDamPoller, type DamPoller, type PollerLogEvent } from './dam/poller.ts'
import { createRuntimeController, type RuntimeProvider } from './runtime-provider.ts'
import { createGitHubDeliveryAdapter } from './delivery/github-adapter.ts'
import {
  completeAgentPrReview,
  requestAgentPrReviews,
  type RequestAgentPrReviewsResult,
} from './delivery/pr-review.ts'
import { createDeliveryService, type DeliveryService } from './delivery/service.ts'
import { collectNavAttention } from './nav-attention.ts'
import {
  DeliveryConflictError,
  DeliveryForbiddenError,
  DeliveryNotFoundError,
  DeliveryPolicyError,
  DeliveryRequestError,
  validateArchiveTraceRequest,
  validateCreateTraceRequest,
  validateQueueMergeRequest,
  validateRegisterPrRequest,
  validateRollbackTraceRequest,
  validateSubmitVerdictRequest,
} from './delivery/validation.ts'
import {
  createInboxRuntimeCallbacks,
  createOwnerInboxService,
  type OwnerInboxService,
} from './inbox/service.ts'
import {
  InboxConflictError,
  InboxForbiddenError,
  InboxNotFoundError,
  InboxPolicyError,
  InboxRequestError,
  validateReplyInboxRequest,
} from './inbox/validation.ts'
import { createMcpHandoffService, type McpHandoffService } from './mcp/handoff-service.ts'
import {
  createWatchhouseMcpHandler,
  parseMcpTokensEnv,
  type WatchhouseMcpHandler,
} from './mcp/http-server.ts'
import { createMemoryService, type MemoryService } from './memory/service.ts'
import {
  MemoryConflictError,
  MemoryForbiddenError,
  MemoryNotFoundError,
  MemoryPolicyError,
  MemoryRequestError,
  validateCreateDriftConflictRequest,
  validateCreateHandoffRequest,
  validateCreatePrivateNoteRequest,
  validatePromoteMemoryRequest,
} from './memory/validation.ts'
import {
  RegistryConflictError,
  RegistryNotFoundError,
  RegistryPolicyError,
  createRegistryService,
  type RegistryService,
} from './registry/service.ts'
import {
  RegistryRequestError,
  validateApplyRequest,
  validatePlanRequest,
  validatePromoteReviewerRequest,
  validateRetireRequest,
} from './registry/validation.ts'
import { createResearchService, type ResearchService } from './research/service.ts'
import {
  ResearchConflictError,
  ResearchForbiddenError,
  ResearchNotFoundError,
  ResearchPolicyError,
  ResearchRequestError,
  validateIngestSignalRequest,
  validatePrecheckFeedRequest,
  validatePromotePitchRequest,
  validateRegisterFeedRequest,
  validateSendToPlanningRequest,
  validateUpdateBudgetCapsRequest,
} from './research/validation.ts'
import {
  createRoomsService,
  formatRoomMirrorComment,
  type RoomMirrorEvent,
  type RoomsService,
} from './rooms/service.ts'
import {
  RoomsConflictError,
  RoomsForbiddenError,
  RoomsNotFoundError,
  RoomsPolicyError,
  RoomsRequestError,
  validateCreateRoomRequest,
  validateRecordDecisionRequest,
  validateRevealRoundRequest,
  validateSubmitDemoFeedbackRequest,
  validateSubmitPositionRequest,
} from './rooms/validation.ts'
import { createDamRunProvider } from './runs/dam-run-provider.ts'
import { createBobRunProvider, DEFAULT_BOB_AGENTS } from './runs/bob-run-provider.ts'
import { createDisabledRunProvider } from './runs/provider.ts'
import {
  createRunSupervisor,
  fullRunControlCapabilities,
  observerOnlyCapabilities,
  type RunSupervisor,
} from './runs/supervisor.ts'
import {
  RunControlConflictError,
  RunControlForbiddenError,
  RunControlNotFoundError,
  RunControlPolicyError,
  RunControlRequestError,
  sanitizeSummary,
  validateDispatchRunRequest,
  validateProjectControlCommandRequest,
  validateRunCommandRequest,
} from './runs/validation.ts'
import { createDeliveryStore } from './store/delivery-store.ts'
import { createGovernanceStore } from './store/governance-store.ts'
import { createMemoryInboxStore } from './store/memory-inbox-store.ts'
import { createResearchStore } from './store/research-store.ts'
import { createRoomsStore } from './store/rooms-store.ts'
import { createRunControlStore, type RunControlStore } from './store/run-control-store.ts'
import { openRegistryStore } from './store/sqlite-store.ts'
import { createEvaluationsService, type EvaluationsService } from './evaluations/service.ts'
import { handleEvaluationsRequest } from './evaluations/routes.ts'
import { createLedgerService } from './governance/ledger-service.ts'
import { createGovernanceService, type GovernanceService } from './governance/service.ts'
import { handleGovernanceRequest } from './governance/routes.ts'
import {
  createSqliteEvaluationRepository,
  createSqliteGovernanceControlStore,
  createSqliteGovernanceExportStore,
  createSqliteViewerGrantStore,
} from './governance/sqlite-adapters.ts'

export type ProjectLifecycleDeps = {
  db: DatabaseSync
  runStore: Pick<RunControlStore, 'listRuns'>
  workspaceRoot: string
  getGithubToken?: () => string | undefined
  resolveRepoFullName?: (projectId: string) => string | null
  onProjectChanged?: () => void | Promise<void>
}

export type OfficeServerOptions = {
  manager?: ReturnType<typeof createManager>
  onboarding?: Onboarding
  projectLifecycle?: ProjectLifecycleDeps
  poller: DamPoller
  sessionManager: SessionManager
  registry?: RegistryService
  runSupervisor?: RunSupervisor
  mcpHandoff?: McpHandoffService
  mcpHandler?: WatchhouseMcpHandler
  memoryService?: MemoryService
  inboxService?: OwnerInboxService
  rooms?: RoomsService
  delivery?: DeliveryService
  requestAgentPrReviews?: (prId: string, ownerId: string) => RequestAgentPrReviewsResult
  research?: ResearchService
  governanceService?: GovernanceService
  evaluationsService?: EvaluationsService
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean
  host?: string
  port?: number
  allowedOrigins?: ReadonlySet<string>
}

export type OfficeServerHandle = {
  server: Server
  listen(): Promise<{ host: string; port: number }>
  close(): Promise<void>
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

function getPathname(req: IncomingMessage): string {
  const raw = req.url ?? '/'
  const qIdx = raw.indexOf('?')
  return qIdx === -1 ? raw : raw.slice(0, qIdx)
}

const MAX_JSON_BODY_BYTES = 256 * 1024
const ONBOARDING_PROJECTS_ARCHIVED_PATH = '/api/v1/onboarding/projects/archived'
const ONBOARDING_PROJECT_ARCHIVE_RE = /^\/api\/v1\/onboarding\/projects\/([^/]+)\/archive$/
const ONBOARDING_PROJECT_RESTORE_RE = /^\/api\/v1\/onboarding\/projects\/([^/]+)\/restore$/
const ONBOARDING_PROJECT_WORKSPACE_RE = /^\/api\/v1\/onboarding\/projects\/([^/]+)\/workspace$/
const ONBOARDING_PROJECT_WORKSPACE_CLONE_RE =
  /^\/api\/v1\/onboarding\/projects\/([^/]+)\/workspace\/clone$/
const ONBOARDING_PROJECT_WORKSPACE_BOOTSTRAP_RE =
  /^\/api\/v1\/onboarding\/projects\/([^/]+)\/workspace\/bootstrap$/
const ONBOARDING_PROJECT_DELETE_RE = /^\/api\/v1\/onboarding\/projects\/([^/]+)$/
const RETIRE_ROUTE_RE = /^\/api\/v1\/registry\/bindings\/([^/]+)\/retire$/
const PROMOTE_ROUTE_RE = /^\/api\/v1\/registry\/bindings\/([^/]+)\/promote-reviewer$/
const PROJECT_RUN_CMD_RE = /^\/api\/v1\/runs\/projects\/([^/]+)\/command$/
const RUN_DETAIL_RE = /^\/api\/v1\/runs\/([^/]+)$/
const RUN_CMD_RE = /^\/api\/v1\/runs\/([^/]+)\/command$/
const MCP_BINDING_HANDOFF_RE = /^\/api\/v1\/mcp\/bindings\/([^/]+)\/handoff$/
const MEMORY_PROMOTE_RE = /^\/api\/v1\/memory\/([^/]+)\/promote$/
const MEMORY_DRIFT_CONFLICT_RESOLVE_RE = /^\/api\/v1\/memory\/drift-conflicts\/([^/]+)\/resolve$/
const INBOX_REPLY_RE = /^\/api\/v1\/inbox\/([^/]+)\/reply$/
const INBOX_VERIFY_RE = /^\/api\/v1\/inbox\/([^/]+)\/verify$/
const ROOMS_POSITIONS_RE = /^\/api\/v1\/rooms\/([^/]+)\/positions$/
const ROOMS_REVEAL_RE = /^\/api\/v1\/rooms\/([^/]+)\/reveal$/
const ROOMS_DECISION_RE = /^\/api\/v1\/rooms\/([^/]+)\/decision$/
const ROOMS_DEMO_FEEDBACK_RE = /^\/api\/v1\/rooms\/([^/]+)\/demo-feedback$/
const DELIVERY_PR_VERDICTS_RE = /^\/api\/v1\/delivery\/prs\/([^/]+)\/verdicts$/
const DELIVERY_PR_QUEUE_MERGE_RE = /^\/api\/v1\/delivery\/prs\/([^/]+)\/queue-merge$/
const DELIVERY_PR_SYNC_CI_RE = /^\/api\/v1\/delivery\/prs\/([^/]+)\/sync-ci$/
const DELIVERY_PR_REQUEST_REVIEWS_RE = /^\/api\/v1\/delivery\/prs\/([^/]+)\/request-agent-reviews$/
const DELIVERY_TRACE_SYNC_ISSUE_RE = /^\/api\/v1\/delivery\/traces\/([^/]+)\/sync-issue$/
const DELIVERY_TRACE_ARCHIVE_RE = /^\/api\/v1\/delivery\/traces\/([^/]+)\/archive$/
const DELIVERY_TRACE_ROLLBACK_RE = /^\/api\/v1\/delivery\/traces\/([^/]+)\/rollback$/
const RESEARCH_FEED_PRECHECK_RE = /^\/api\/v1\/research\/feeds\/([^/]+)\/precheck$/
const RESEARCH_PITCH_SEND_TO_PLANNING_RE =
  /^\/api\/v1\/research\/pitches\/([^/]+)\/send-to-planning$/
const RESEARCH_PITCH_PROMOTE_RE =
  /^\/api\/v1\/research\/pitches\/([^/]+)\/promote$/

function getSearchParams(req: IncomingMessage): URLSearchParams {
  return new URL(req.url ?? '/', 'http://127.0.0.1').searchParams
}

class PayloadTooLargeError extends Error {
  readonly statusCode = 413
}

function readJsonBody(req: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    let done = false

    req.on('data', (chunk: Buffer) => {
      if (done) return
      totalBytes += chunk.length
      if (totalBytes > maxBytes) {
        done = true
        chunks.length = 0
        req.resume()
        reject(new PayloadTooLargeError('Request payload exceeds maximum allowed size'))
        return
      }
      chunks.push(chunk)
    })

    req.on('end', () => {
      if (done) return
      done = true
      const raw = Buffer.concat(chunks).toString('utf8')
      if (raw.trim().length === 0) {
        reject(new RegistryRequestError('Request body must not be empty'))
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new RegistryRequestError('Request body must be valid JSON'))
      }
    })

    req.on('error', () => {
      if (done) return
      done = true
      reject(new RegistryRequestError('Failed to read request body'))
    })
  })
}

function readOptionalJsonBody(req: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    let done = false

    req.on('data', (chunk: Buffer) => {
      if (done) return
      totalBytes += chunk.length
      if (totalBytes > maxBytes) {
        done = true
        chunks.length = 0
        req.resume()
        reject(new PayloadTooLargeError('Request payload exceeds maximum allowed size'))
        return
      }
      chunks.push(chunk)
    })

    req.on('end', () => {
      if (done) return
      done = true
      const raw = Buffer.concat(chunks).toString('utf8')
      if (raw.trim().length === 0) {
        resolve(undefined)
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new RoomsRequestError('Request body must be valid JSON'))
      }
    })

    req.on('error', () => {
      if (done) return
      done = true
      reject(new RoomsRequestError('Failed to read request body'))
    })
  })
}

function decodeBindingId(raw: string): string {
  try {
    const decoded = decodeURIComponent(raw)
    if (!decoded || decoded.includes('/') || decoded.includes('\0')) {
      throw new RegistryRequestError('Invalid bindingId parameter')
    }
    return decoded
  } catch (err) {
    if (err instanceof RegistryRequestError) throw err
    throw new RegistryRequestError('Invalid bindingId parameter')
  }
}

function sendRegistryError(res: ServerResponse, err: unknown): void {
  if (err instanceof IntakeError) {
    sendJson(res, err.status, { error: err.message })
    return
  }
  if (err instanceof PayloadTooLargeError) {
    sendJson(res, 413, { error: 'payload_too_large' })
    return
  }
  if (err instanceof RegistryRequestError) {
    sendJson(res, 400, { error: 'invalid_request' })
    return
  }
  if (err instanceof RegistryNotFoundError) {
    sendJson(res, 404, { error: 'not_found' })
    return
  }
  if (err instanceof RegistryConflictError) {
    sendJson(res, 409, { error: 'conflict' })
    return
  }
  if (err instanceof RegistryPolicyError) {
    sendJson(res, 422, err.diff ? { error: 'policy_violation', diff: err.diff } : { error: 'policy_violation' })
    return
  }
  logError('registry_unhandled_error', { error: formatLogError(err) })
  sendJson(res, 503, { error: 'unavailable' })
}

function sendRunControlError(res: ServerResponse, err: unknown): void {
  if (err instanceof PayloadTooLargeError) {
    sendJson(res, 413, { error: 'payload_too_large' })
    return
  }
  if (err instanceof RunControlRequestError || err instanceof RegistryRequestError) {
    sendJson(res, 400, { error: 'invalid_request' })
    return
  }
  if (err instanceof RunControlForbiddenError) {
    sendJson(res, 403, { error: 'forbidden' })
    return
  }
  if (err instanceof RunControlNotFoundError) {
    sendJson(res, 404, { error: 'not_found' })
    return
  }
  if (err instanceof RunControlConflictError) {
    sendJson(res, 409, { error: 'conflict' })
    return
  }
  if (err instanceof RunControlPolicyError) {
    sendJson(res, 422, { error: 'policy_violation' })
    return
  }
  logError('run_control_unhandled_error', { error: formatLogError(err) })
  sendJson(res, 503, { error: 'unavailable' })
}

function formatDomainErrorBody(code: string, err: Error): { error: string; message?: string } {
  const message = sanitizeSummary(err.message ?? '', 240)
  return message ? { error: code, message } : { error: code }
}

function sendDomainError(res: ServerResponse, err: unknown): void {
  if (err instanceof PayloadTooLargeError) {
    sendJson(res, 413, { error: 'payload_too_large' })
    return
  }
  if (
    err instanceof MemoryRequestError ||
    err instanceof InboxRequestError ||
    err instanceof RoomsRequestError ||
    err instanceof DeliveryRequestError ||
    err instanceof ResearchRequestError ||
    err instanceof RegistryRequestError ||
    err instanceof RunControlRequestError
  ) {
    sendJson(res, 400, formatDomainErrorBody('invalid_request', err))
    return
  }
  if (
    err instanceof MemoryForbiddenError ||
    err instanceof InboxForbiddenError ||
    err instanceof RoomsForbiddenError ||
    err instanceof DeliveryForbiddenError ||
    err instanceof ResearchForbiddenError
  ) {
    sendJson(res, 403, { error: 'forbidden' })
    return
  }
  if (
    err instanceof MemoryNotFoundError ||
    err instanceof InboxNotFoundError ||
    err instanceof RoomsNotFoundError ||
    err instanceof DeliveryNotFoundError ||
    err instanceof ResearchNotFoundError
  ) {
    sendJson(res, 404, formatDomainErrorBody('not_found', err))
    return
  }
  if (
    err instanceof MemoryConflictError ||
    err instanceof InboxConflictError ||
    err instanceof RoomsConflictError ||
    err instanceof DeliveryConflictError ||
    err instanceof ResearchConflictError
  ) {
    sendJson(res, 409, formatDomainErrorBody('conflict', err))
    return
  }
  if (
    err instanceof MemoryPolicyError ||
    err instanceof InboxPolicyError ||
    err instanceof RoomsPolicyError ||
    err instanceof DeliveryPolicyError ||
    err instanceof ResearchPolicyError
  ) {
    sendJson(res, 422, formatDomainErrorBody('policy_violation', err))
    return
  }
  logError('domain_unhandled_error', { error: formatLogError(err) })
  sendJson(res, 503, { error: 'unavailable' })
}

function decodePathParam(raw: string, label: string): string {
  try {
    const decoded = decodeURIComponent(raw)
    if (!decoded || decoded.includes('/') || decoded.includes('\0')) {
      throw new RunControlRequestError(`Invalid ${label} parameter`)
    }
    return decoded
  } catch (err) {
    if (err instanceof RunControlRequestError) throw err
    throw new RunControlRequestError(`Invalid ${label} parameter`)
  }
}

function decodeProjectIdParam(raw: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    throw new IntakeError(400, 'Invalid projectId parameter.')
  }
  const trimmed = decoded.trim()
  if (
    !trimmed ||
    trimmed !== decoded ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  ) {
    throw new IntakeError(400, 'Invalid projectId parameter.')
  }
  return decoded
}

function assertProjectExists(db: DatabaseSync, projectId: string): void {
  const row = db
    .prepare('SELECT id FROM projects WHERE id = ?')
    .get(projectId) as { id: string } | undefined
  if (!row) {
    throw new IntakeError(404, 'Project not found.')
  }
}

function resolveWorkspaceRepoFullName(
  lifecycle: ProjectLifecycleDeps,
  ownerId: string,
  projectId: string,
): string | null {
  if (lifecycle.resolveRepoFullName) {
    const resolved = lifecycle.resolveRepoFullName(projectId)
    if (resolved && isValidRepoSlug(resolved.trim())) {
      return resolved.trim()
    }
  }
  try {
    const row = lifecycle.db
      .prepare('SELECT review_json FROM project_intake WHERE project_id = ? AND owner_id = ?')
      .get(projectId, ownerId) as { review_json?: string | null } | undefined
    if (row?.review_json) {
      const parsed = JSON.parse(row.review_json) as {
        report?: { repository?: { name?: unknown } }
      }
      const name =
        typeof parsed?.report?.repository?.name === 'string'
          ? parsed.report.repository.name.trim()
          : ''
      if (name && isValidRepoSlug(name)) return name
    }
  } catch {
    // Ignore missing intake table or malformed metadata.
  }
  return null
}

export function createOfficeServer(options: OfficeServerOptions): OfficeServerHandle {
  const host = options.host ?? '127.0.0.1'
  if (!isLoopbackBindHost(host)) {
    throw new Error('Watchhouse live server must bind strictly to 127.0.0.1')
  }

  let activePort = options.port ?? 8787
  let allowedOrigins =
    options.allowedOrigins ?? buildDefaultAllowedOrigins(activePort)

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const startedAt = Date.now()
    const pathname = getPathname(req)
    const method = (req.method ?? 'GET').toUpperCase()

    res.on('finish', () => {
      const fields = {
        method,
        path: pathname,
        status: res.statusCode,
        durationMs: Math.max(0, Date.now() - startedAt),
      }
      if (res.statusCode >= 500) {
        logError('http_request_error', fields)
      } else if (res.statusCode >= 400) {
        logWarn('http_request_rejected', fields)
      } else {
        logInfo('http_request', fields)
      }
    })

    const address = server.address()
    const currentPort =
      address && typeof address === 'object' ? address.port : activePort

    if (
      !validateLoopbackRequest(req, {
        serverPort: currentPort,
        allowedOrigins,
      })
    ) {
      logWarn('http_loopback_rejected', {
        method,
        path: pathname,
        host: typeof req.headers.host === 'string' ? req.headers.host : undefined,
        origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
      })
      sendJson(res, 403, { error: 'forbidden' })
      return
    }

    if (pathname === '/api/v1/health') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      sendJson(res, 200, options.poller.getHealth())
      return
    }

    if (pathname === '/api/v1/auth/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      sendJson(res, 200, options.sessionManager.getAuthStatus(req))
      return
    }

    if (pathname === '/api/v1/auth/setup') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      let replace = false
      let remember = false
      try {
        const body = await readOptionalJsonBody(req, 4096)
        if (body !== undefined) {
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            sendJson(res, 400, { error: 'Invalid setup request body.' })
            return
          }
          replace = (body as { replace?: unknown }).replace === true
          remember = (body as { remember?: unknown }).remember === true
        }
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJson(
            res,
            413,
            { error: 'Request payload is too large.' },
            { Connection: 'close' },
          )
          return
        }
        sendJson(res, 400, { error: 'Invalid setup request body.' })
        return
      }
      const result = options.sessionManager.generateAndConfigureSecret({ replace })
      if (!result.ok) {
        sendJson(res, result.status, { error: result.error })
        return
      }
      const { cookie } = options.sessionManager.issueSessionCookie(undefined, {
        remember,
      })
      logInfo('auth_setup_completed', {
        replaced: result.replaced,
        remember,
      })
      sendJson(
        res,
        200,
        { ok: true, secret: result.secret, replaced: result.replaced },
        { 'Set-Cookie': cookie },
      )
      return
    }

    if (pathname === '/api/v1/auth/session') {
      if (method === 'DELETE') {
        const clearCookie = options.sessionManager.revokeRequestSession(req)
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie })
        return
      }
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      if (!options.sessionManager.verifyBootstrapBearer(req)) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      let remember = false
      try {
        const body = await readOptionalJsonBody(req, 4096)
        if (body !== undefined) {
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            sendJson(res, 400, { error: 'Invalid sign-in request body.' })
            return
          }
          remember = (body as { remember?: unknown }).remember === true
        }
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJson(
            res,
            413,
            { error: 'Request payload is too large.' },
            { Connection: 'close' },
          )
          return
        }
        sendJson(res, 400, { error: 'Invalid sign-in request body.' })
        return
      }
      const { cookie } = options.sessionManager.issueSessionCookie(undefined, {
        remember,
      })
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie })
      return
    }

    if (pathname.startsWith('/api/v1/onboarding/')) {
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'Owner session required.' })
        return
      }

      if (pathname === ONBOARDING_PROJECTS_ARCHIVED_PATH) {
        if (method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed.' })
          return
        }
        if (!options.projectLifecycle) {
          sendJson(res, 503, { error: 'Setup unavailable.' })
          return
        }
        try {
          sendJson(res, 200, {
            schemaVersion: 1,
            projects: listArchivedProjects(options.projectLifecycle.db),
          })
        } catch (err) {
          sendRegistryError(res, err)
        }
        return
      }

      const archiveProjectMatch = ONBOARDING_PROJECT_ARCHIVE_RE.exec(pathname)
      if (archiveProjectMatch) {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'Method not allowed.' })
          return
        }
        if (!options.projectLifecycle) {
          sendJson(res, 503, { error: 'Setup unavailable.' })
          return
        }
        try {
          const projectId = decodeProjectIdParam(archiveProjectMatch[1])
          const result = archiveProject(
            options.projectLifecycle.db,
            options.projectLifecycle.runStore,
            projectId,
          )
          void options.projectLifecycle.onProjectChanged?.()
          sendJson(res, 200, { schemaVersion: 1, ...result })
        } catch (err) {
          sendRegistryError(res, err)
        }
        return
      }

      const restoreProjectMatch = ONBOARDING_PROJECT_RESTORE_RE.exec(pathname)
      if (restoreProjectMatch) {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'Method not allowed.' })
          return
        }
        if (!options.projectLifecycle) {
          sendJson(res, 503, { error: 'Setup unavailable.' })
          return
        }
        try {
          const projectId = decodeProjectIdParam(restoreProjectMatch[1])
          const result = restoreProject(options.projectLifecycle.db, projectId)
          void options.projectLifecycle.onProjectChanged?.()
          sendJson(res, 200, { schemaVersion: 1, ...result })
        } catch (err) {
          sendRegistryError(res, err)
        }
        return
      }

      const workspaceCloneMatch = ONBOARDING_PROJECT_WORKSPACE_CLONE_RE.exec(pathname)
      if (workspaceCloneMatch) {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'Method not allowed.' })
          return
        }
        if (!options.projectLifecycle) {
          sendJson(res, 503, { error: 'Setup unavailable.' })
          return
        }
        try {
          const projectId = decodeProjectIdParam(workspaceCloneMatch[1])
          const lifecycle = options.projectLifecycle
          assertProjectExists(lifecycle.db, projectId)
          const repoFullName = resolveWorkspaceRepoFullName(lifecycle, session.ownerId, projectId)
          if (!repoFullName) {
            throw new IntakeError(422, 'Project has no connected GitHub repository.')
          }
          const workspace = await cloneAndInspectWorkspace(lifecycle.db, {
            projectId,
            repoFullName,
            workspaceRoot: lifecycle.workspaceRoot,
            githubToken: lifecycle.getGithubToken?.(),
          })
          sendJson(res, 200, { schemaVersion: 1, workspace })
        } catch (err) {
          sendRegistryError(res, err)
        }
        return
      }

      const workspaceBootstrapMatch = ONBOARDING_PROJECT_WORKSPACE_BOOTSTRAP_RE.exec(pathname)
      if (workspaceBootstrapMatch) {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'Method not allowed.' })
          return
        }
        if (!options.projectLifecycle) {
          sendJson(res, 503, { error: 'Setup unavailable.' })
          return
        }
        try {
          const projectId = decodeProjectIdParam(workspaceBootstrapMatch[1])
          const lifecycle = options.projectLifecycle
          assertProjectExists(lifecycle.db, projectId)
          const body = await readJsonBody(req)
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new IntakeError(400, 'Request body must be a JSON object.')
          }
          const payload = body as Record<string, unknown>
          const repoFullName = resolveWorkspaceRepoFullName(lifecycle, session.ownerId, projectId)
          const workspace = await bootstrapWorkspace(lifecycle.db, {
            projectId,
            ...(repoFullName ? { repoFullName } : {}),
            workspaceRoot: lifecycle.workspaceRoot,
            approved: payload.approved as boolean,
            setupCommand: payload.setupCommand as string,
            ...(payload.testCommand !== undefined
              ? { testCommand: payload.testCommand as string }
              : {}),
            ...(payload.sandboxMode !== undefined
              ? { sandboxMode: payload.sandboxMode as 'seatbelt' | 'stripped_env' }
              : {}),
          })
          sendJson(res, 200, { schemaVersion: 1, workspace })
        } catch (err) {
          sendRegistryError(res, err)
        }
        return
      }

      const workspaceMatch = ONBOARDING_PROJECT_WORKSPACE_RE.exec(pathname)
      if (workspaceMatch) {
        if (method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed.' })
          return
        }
        if (!options.projectLifecycle) {
          sendJson(res, 503, { error: 'Setup unavailable.' })
          return
        }
        try {
          const projectId = decodeProjectIdParam(workspaceMatch[1])
          const lifecycle = options.projectLifecycle
          assertProjectExists(lifecycle.db, projectId)
          const repoFullName = resolveWorkspaceRepoFullName(lifecycle, session.ownerId, projectId)
          const workspace = getWorkspaceState(
            lifecycle.db,
            projectId,
            repoFullName,
            lifecycle.workspaceRoot,
          )
          sendJson(res, 200, { schemaVersion: 1, workspace })
        } catch (err) {
          sendRegistryError(res, err)
        }
        return
      }

      const deleteProjectMatch = ONBOARDING_PROJECT_DELETE_RE.exec(pathname)
      if (deleteProjectMatch) {
        if (method !== 'DELETE') {
          sendJson(res, 405, { error: 'Method not allowed.' })
          return
        }
        if (!options.projectLifecycle) {
          sendJson(res, 503, { error: 'Setup unavailable.' })
          return
        }
        try {
          const projectId = decodeProjectIdParam(deleteProjectMatch[1])
          const body = await readJsonBody(req)
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new IntakeError(400, 'Request body must be a JSON object.')
          }
          const confirmName = (body as Record<string, unknown>).confirmName
          const result = deleteProject(
            options.projectLifecycle.db,
            options.projectLifecycle.runStore,
            projectId,
            confirmName as string,
            options.projectLifecycle.workspaceRoot,
          )
          void options.projectLifecycle.onProjectChanged?.()
          sendJson(res, 200, { schemaVersion: 1, ...result })
        } catch (err) {
          sendRegistryError(res, err)
        }
        return
      }

      const action = pathname.slice('/api/v1/onboarding/'.length)
      if (!options.onboarding) {
        sendJson(res, 503, { error: 'Setup unavailable.' })
        return
      }
      if (method !== (action === 'portfolio' ? 'GET' : 'POST')) {
        sendJson(res, 405, { error: 'Method not allowed.' })
        return
      }
      try {
        const body = method === 'POST' ? await readJsonBody(req) : null
        if (action === 'manager') {
          if (!options.manager) return sendJson(res, 404, { error: 'Manager disabled.' })
          if (options.sessionManager.authenticateRequest(req)?.ownerId !== session.ownerId)
            return sendJson(res, 401, { error: 'Session expired.' })
          if ((body as { action?: string })?.action === 'publish')
            return sendJson(
              res,
              200,
              await options.manager.publish(
                session.ownerId,
                body as Record<string, unknown>,
                () => options.sessionManager.authenticateRequest(req)?.ownerId === session.ownerId,
              ),
            )
          return sendJson(
            res,
            200,
            options.manager.command(session.ownerId, body as Record<string, unknown>),
          )
        }
        const result = await options.onboarding.handle(
          session.ownerId,
          action,
          body,
          () => options.sessionManager.authenticateRequest(req)?.ownerId === session.ownerId,
        )
        sendJson(res, 200, result)
      } catch (err) {
        if (err instanceof RunControlPolicyError) sendJson(res,422,{error:err.message})
        else sendRegistryError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/office') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.poller.isReady()) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const snapshot = options.poller.getSnapshotForOwner(session.ownerId)
        sendJson(res, 200, snapshot)
      } catch (err) {
        logError('office_snapshot_error', { error: formatLogError(err) })
        sendJson(res, 503, { error: 'unavailable' })
      }
      return
    }

    if (pathname === '/api/v1/registry') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.registry) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        sendJson(res, 200, options.registry.getSnapshot())
      } catch (err) {
        sendRegistryError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/registry/plan') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.registry) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const parsed = validatePlanRequest(body)
        sendJson(res, 200, options.registry.plan(parsed))
      } catch (err) {
        sendRegistryError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/registry/apply') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.registry) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const parsed = validateApplyRequest(body)
        sendJson(res, 200, options.registry.apply(parsed, session.ownerId))
      } catch (err) {
        sendRegistryError(res, err)
      }
      return
    }

    const retireMatch = RETIRE_ROUTE_RE.exec(pathname)
    if (retireMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.registry) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const bindingId = decodeBindingId(retireMatch[1])
        const body = await readJsonBody(req)
        const parsed = validateRetireRequest(body)
        sendJson(res, 200, options.registry.retireBinding(bindingId, parsed, session.ownerId))
      } catch (err) {
        sendRegistryError(res, err)
      }
      return
    }

    const promoteMatch = PROMOTE_ROUTE_RE.exec(pathname)
    if (promoteMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.registry) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const bindingId = decodeBindingId(promoteMatch[1])
        const body = await readJsonBody(req)
        const parsed = validatePromoteReviewerRequest(body)
        sendJson(res, 200, options.registry.promoteReviewer(bindingId, parsed, session.ownerId))
      } catch (err) {
        sendRegistryError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/runs') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.runSupervisor) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        sendJson(res, 200, options.runSupervisor.getSnapshot(session.ownerId))
      } catch (err) {
        sendRunControlError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/runs/dispatch') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.runSupervisor) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const parsed = validateDispatchRunRequest(body)
        sendJson(res, 200, options.runSupervisor.dispatch(parsed, session.ownerId))
      } catch (err) {
        sendRunControlError(res, err)
      }
      return
    }

    const runDetailMatch = RUN_DETAIL_RE.exec(pathname)
    if (runDetailMatch) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.runSupervisor) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const runId = decodePathParam(runDetailMatch[1], 'runId')
        sendJson(res, 200, options.runSupervisor.getRunDetail(runId, session.ownerId))
      } catch (err) {
        sendRunControlError(res, err)
      }
      return
    }

    const projectCmdMatch = PROJECT_RUN_CMD_RE.exec(pathname)
    if (projectCmdMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.runSupervisor) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const projectId = decodePathParam(projectCmdMatch[1], 'projectId')
        const body = await readJsonBody(req)
        const parsed = validateProjectControlCommandRequest(body)
        sendJson(
          res,
          200,
          options.runSupervisor.executeProjectCommand(projectId, parsed, session.ownerId),
        )
      } catch (err) {
        sendRunControlError(res, err)
      }
      return
    }

    const runCmdMatch = RUN_CMD_RE.exec(pathname)
    if (runCmdMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.runSupervisor) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const runId = decodePathParam(runCmdMatch[1], 'runId')
        const body = await readJsonBody(req)
        const parsed = validateRunCommandRequest(body)
        const receipt = await options.runSupervisor.executeRunCommand(
          runId,
          parsed,
          session.ownerId,
        )
        sendJson(res, 200, receipt)
      } catch (err) {
        sendRunControlError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/mcp/rpc') {
      if (!options.mcpHandler) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      void options.mcpHandler.handleRequest(req, res)
      return
    }

    if (pathname === '/api/v1/mcp/handoff') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.mcpHandoff) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        sendJson(res, 200, options.mcpHandoff.submitHandoff(body))
      } catch (err) {
        sendRunControlError(res, err)
      }
      return
    }

    const mcpBindingMatch = MCP_BINDING_HANDOFF_RE.exec(pathname)
    if (mcpBindingMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.mcpHandoff) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const bindingId = decodePathParam(mcpBindingMatch[1], 'bindingId')
        const body = await readJsonBody(req)
        sendJson(res, 200, options.mcpHandoff.submitHandoff(body, bindingId))
      } catch (err) {
        sendRunControlError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/memory') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.memoryService) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const params = getSearchParams(req)
        sendJson(
          res,
          200,
          options.memoryService.getSnapshot({
            projectId: params.get('projectId'),
            query: params.get('q'),
            bindingId: params.get('bindingId'),
            ownerId: session.ownerId,
          }),
        )
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/memory/recall') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.memoryService) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const params = getSearchParams(req)
        const projectId = params.get('projectId')?.trim() ?? ''
        if (!projectId) {
          throw new MemoryRequestError('projectId query parameter is required')
        }
        sendJson(
          res,
          200,
          options.memoryService.recall({
            projectId,
            query: params.get('q'),
            ownerId: session.ownerId,
          }),
        )
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/memory/handoffs') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.memoryService) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const parsed = validateCreateHandoffRequest(body)
        sendJson(res, 200, options.memoryService.createHandoff(parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/memory/private-notes') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.memoryService) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const parsed = validateCreatePrivateNoteRequest(body)
        sendJson(
          res,
          200,
          options.memoryService.recordPrivateNote({
            ...parsed,
            ownerId: session.ownerId,
          }),
        )
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/memory/rebuild-index') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.memoryService) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        sendJson(res, 200, options.memoryService.rebuildIndex())
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const memoryPromoteMatch = MEMORY_PROMOTE_RE.exec(pathname)
    if (memoryPromoteMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.memoryService) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const recordId = decodePathParam(memoryPromoteMatch[1], 'recordId')
        const body = await readJsonBody(req)
        const parsed = validatePromoteMemoryRequest(body)
        sendJson(
          res,
          200,
          options.memoryService.promoteRecord(recordId, parsed, session.ownerId),
        )
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/memory/drift-conflicts') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.memoryService) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const parsed = validateCreateDriftConflictRequest(body)
        sendJson(
          res,
          200,
          options.memoryService.recordDriftConflict({
            ...parsed,
            ownerId: session.ownerId,
          }),
        )
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const memoryDriftResolveMatch = MEMORY_DRIFT_CONFLICT_RESOLVE_RE.exec(pathname)
    if (memoryDriftResolveMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.memoryService) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const conflictId = decodePathParam(memoryDriftResolveMatch[1], 'conflictId')
        sendJson(
          res,
          200,
          options.memoryService.resolveDriftConflict(conflictId, session.ownerId),
        )
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/nav/attention') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      try {
        const params = getSearchParams(req)
        const projectId = params.get('projectId')?.trim() || undefined
        const result = collectNavAttention(
          {
            poller: options.poller,
            manager: options.manager,
            registry: options.registry,
            runSupervisor: options.runSupervisor,
            memoryService: options.memoryService,
            inboxService: options.inboxService,
            rooms: options.rooms,
            delivery: options.delivery,
            research: options.research,
            governanceService: options.governanceService,
            evaluationsService: options.evaluationsService,
          },
          session.ownerId,
          projectId,
        )
        sendJson(res, 200, result)
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/inbox') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.inboxService) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        sendJson(res, 200, options.inboxService.getSnapshot(session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const inboxReplyMatch = INBOX_REPLY_RE.exec(pathname)
    if (inboxReplyMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.inboxService) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const requestId = decodePathParam(inboxReplyMatch[1], 'requestId')
        const body = await readJsonBody(req)
        const parsed = validateReplyInboxRequest(body)
        const receipt = await options.inboxService.replyToRequest(
          requestId,
          parsed,
          session.ownerId,
        )
        sendJson(res, 200, receipt)
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const inboxVerifyMatch = INBOX_VERIFY_RE.exec(pathname)
    if (inboxVerifyMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.inboxService) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const requestId = decodePathParam(inboxVerifyMatch[1], 'requestId')
        const result = await options.inboxService.verifyRequest(requestId, session.ownerId)
        sendJson(res, 200, result)
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/rooms') {
      if (method !== 'GET' && method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.rooms) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        if (method === 'GET') {
          const params = getSearchParams(req)
          sendJson(
            res,
            200,
            options.rooms.getSnapshot({
              projectId: params.get('projectId'),
              ownerId: session.ownerId,
            }),
          )
        } else {
          const body = await readJsonBody(req)
          const parsed = validateCreateRoomRequest(body)
          sendJson(res, 200, options.rooms.createRoom(parsed, session.ownerId))
        }
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const roomsPositionsMatch = ROOMS_POSITIONS_RE.exec(pathname)
    if (roomsPositionsMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.rooms) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const roomId = decodePathParam(roomsPositionsMatch[1], 'roomId')
        const body = await readJsonBody(req)
        const parsed = validateSubmitPositionRequest(body)
        sendJson(res, 200, options.rooms.submitPosition(roomId, parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const roomsRevealMatch = ROOMS_REVEAL_RE.exec(pathname)
    if (roomsRevealMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.rooms) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const roomId = decodePathParam(roomsRevealMatch[1], 'roomId')
        const body = await readOptionalJsonBody(req)
        const parsed = validateRevealRoundRequest(body)
        sendJson(res, 200, options.rooms.revealRound(roomId, parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const roomsDecisionMatch = ROOMS_DECISION_RE.exec(pathname)
    if (roomsDecisionMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.rooms) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const roomId = decodePathParam(roomsDecisionMatch[1], 'roomId')
        const body = await readJsonBody(req)
        const parsed = validateRecordDecisionRequest(body)
        sendJson(res, 200, options.rooms.recordDecision(roomId, parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const roomsDemoFeedbackMatch = ROOMS_DEMO_FEEDBACK_RE.exec(pathname)
    if (roomsDemoFeedbackMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.rooms) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const roomId = decodePathParam(roomsDemoFeedbackMatch[1], 'roomId')
        const body = await readJsonBody(req)
        const parsed = validateSubmitDemoFeedbackRequest(body)
        sendJson(res, 200, options.rooms.submitDemoFeedback(roomId, parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/delivery') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.delivery) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const params = getSearchParams(req)
        sendJson(
          res,
          200,
          options.delivery.getSnapshot({
            projectId: params.get('projectId'),
            ownerId: session.ownerId,
          }),
        )
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/delivery/traces') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.delivery) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const parsed = validateCreateTraceRequest(body)
        sendJson(res, 200, options.delivery.createTrace(parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/delivery/prs') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.delivery) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const parsed = validateRegisterPrRequest(body)
        sendJson(res, 200, await options.delivery.registerPr(parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const deliveryVerdictsMatch = DELIVERY_PR_VERDICTS_RE.exec(pathname)
    if (deliveryVerdictsMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.delivery) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const prId = decodePathParam(deliveryVerdictsMatch[1], 'prId')
        const body = await readJsonBody(req)
        const parsed = validateSubmitVerdictRequest(body)
        sendJson(res, 200, await options.delivery.submitVerdict(prId, parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const deliverySyncCiMatch = DELIVERY_PR_SYNC_CI_RE.exec(pathname)
    if (deliverySyncCiMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.delivery) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const prId = decodePathParam(deliverySyncCiMatch[1], 'prId')
        sendJson(res, 200, await options.delivery.syncPrCi(prId, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const deliveryRequestReviewsMatch = DELIVERY_PR_REQUEST_REVIEWS_RE.exec(pathname)
    if (deliveryRequestReviewsMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.delivery || !options.requestAgentPrReviews) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const prId = decodePathParam(deliveryRequestReviewsMatch[1], 'prId')
        sendJson(res, 200, options.requestAgentPrReviews(prId, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const deliverySyncIssueMatch = DELIVERY_TRACE_SYNC_ISSUE_RE.exec(pathname)
    if (deliverySyncIssueMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.delivery) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const changeId = decodePathParam(deliverySyncIssueMatch[1], 'changeId')
        sendJson(res, 200, await options.delivery.syncIssueStatus(changeId, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const deliveryQueueMergeMatch = DELIVERY_PR_QUEUE_MERGE_RE.exec(pathname)
    if (deliveryQueueMergeMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.delivery) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const prId = decodePathParam(deliveryQueueMergeMatch[1], 'prId')
        const body = await readOptionalJsonBody(req)
        const parsed = validateQueueMergeRequest(body)
        sendJson(res, 200, await options.delivery.queueMerge(prId, parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const deliveryArchiveMatch = DELIVERY_TRACE_ARCHIVE_RE.exec(pathname)
    if (deliveryArchiveMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.delivery) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const changeId = decodePathParam(deliveryArchiveMatch[1], 'changeId')
        const body = await readOptionalJsonBody(req)
        const parsed = validateArchiveTraceRequest(body)
        sendJson(res, 200, await options.delivery.archiveTrace(changeId, parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const deliveryRollbackMatch = DELIVERY_TRACE_ROLLBACK_RE.exec(pathname)
    if (deliveryRollbackMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.delivery) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const changeId = decodePathParam(deliveryRollbackMatch[1], 'changeId')
        const body = await readOptionalJsonBody(req)
        const parsed = validateRollbackTraceRequest(body)
        sendJson(res, 200, await options.delivery.rollbackTrace(changeId, parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/research') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.research) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const params = getSearchParams(req)
        sendJson(
          res,
          200,
          options.research.getSnapshot({
            projectId: params.get('projectId'),
            ownerId: session.ownerId,
          }),
        )
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/research/feeds') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.research) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const parsed = validateRegisterFeedRequest(body)
        sendJson(res, 200, options.research.registerFeed(parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const researchPrecheckMatch = RESEARCH_FEED_PRECHECK_RE.exec(pathname)
    if (researchPrecheckMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.research) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const feedId = decodePathParam(researchPrecheckMatch[1], 'feedId')
        const body = await readJsonBody(req)
        const parsed = validatePrecheckFeedRequest(body)
        sendJson(res, 200, options.research.precheckFeed(feedId, parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/research/signals') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.research) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const parsed = validateIngestSignalRequest(body)
        sendJson(res, 200, options.research.ingestSignal(parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (pathname === '/api/v1/research/budgets') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.research) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const parsed = validateUpdateBudgetCapsRequest(body)
        sendJson(res, 200, options.research.updateBudgetCaps(parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const researchPromoteMatch = RESEARCH_PITCH_PROMOTE_RE.exec(pathname)
    if (researchPromoteMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.research) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const pitchId = decodePathParam(researchPromoteMatch[1], 'pitchId')
        const body = await readOptionalJsonBody(req)
        const parsed = validatePromotePitchRequest(body)
        sendJson(res, 200, options.research.promotePitch(pitchId, parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    const researchSendMatch = RESEARCH_PITCH_SEND_TO_PLANNING_RE.exec(pathname)
    if (researchSendMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.research) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const pitchId = decodePathParam(researchSendMatch[1], 'pitchId')
        const body = await readOptionalJsonBody(req)
        const parsed = validateSendToPlanningRequest(body)
        sendJson(res, 200, options.research.sendToPlanning(pitchId, parsed, session.ownerId))
      } catch (err) {
        sendDomainError(res, err)
      }
      return
    }

    if (
      options.governanceService &&
      (await handleGovernanceRequest(req, res, {
        service: options.governanceService,
        sessionManager: options.sessionManager,
        isOwnerAuthorizedForProject: options.isOwnerAuthorizedForProject,
      }))
    ) {
      return
    }

    if (
      options.evaluationsService &&
      (await handleEvaluationsRequest(req, res, {
        evaluations: options.evaluationsService,
        sessionManager: options.sessionManager,
        isOwnerAuthorizedForProject: options.isOwnerAuthorizedForProject,
        autoSeedRubrics: true,
      }))
    ) {
      return
    }

    sendJson(res, 404, { error: 'not_found' })
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      logError('http_unhandled_exception', {
        method: (req.method ?? 'GET').toUpperCase(),
        path: getPathname(req),
        error: formatLogError(err),
      })
      if (!res.headersSent) {
        sendJson(res, 503, { error: 'unavailable' })
      } else {
        res.end()
      }
    })
  })

  return {
    server,
    listen(): Promise<{ host: string; port: number }> {
      return new Promise((resolve, reject) => {
        const onError = (err: Error) => {
          reject(err)
        }
        server.once('error', onError)
        server.listen(activePort, host, () => {
          server.removeListener('error', onError)
          const addr = server.address()
          const boundPort = addr && typeof addr === 'object' ? addr.port : activePort
          activePort = boundPort
          if (!options.allowedOrigins) {
            allowedOrigins = buildDefaultAllowedOrigins(boundPort)
          }
          resolve({ host, port: boundPort })
        })
      })
    },
    close(): Promise<void> {
      return new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err)
          else resolve()
        })
      })
    },
  }
}

const BASIC_SECRET_MARKER_RE = /\b(?:password|secret|api[_-]?key|token)\s*[:=]\s*\S+/i

export function createRunMemoryHooks(
  memoryService: MemoryService,
  ownerId: string,
) {
  return {
    getMemoryContext({ projectId, bindingId }: { projectId: string; bindingId: string }) {
      const recalled = memoryService.recall({ projectId, ownerId })
      const seenIds = new Set<string>()
      const projectMemory: string[] = []
      for (const record of [
        ...recalled.decisions,
        ...recalled.handoffs,
        ...recalled.failedApproaches,
      ]) {
        if (projectMemory.length >= 4) break
        if (seenIds.has(record.id)) continue
        seenIds.add(record.id)
        const line = sanitizeSummary(record.summary, 400)
        if (line) projectMemory.push(line)
      }
      const agentPrivateNotes = memoryService
        .listAgentPrivateNotes({ projectId, bindingId, ownerId, limit: 4 })
        .map((record) => sanitizeSummary(record.summary, 400))
        .filter(Boolean)
      return { projectMemory, agentPrivateNotes }
    },
    onPrivateNote({
      projectId,
      bindingId,
      assignmentId,
      runId,
      taskLabel,
      finalText,
    }: {
      projectId: string
      bindingId: string
      assignmentId: string
      runId: string
      taskLabel: string
      finalText: string
    }) {
      const trimmed = finalText?.trim() ?? ''
      if (!trimmed) return
      if (sanitizeSummary(trimmed, 150000).includes('[redacted]')) return
      if (BASIC_SECRET_MARKER_RE.test(trimmed)) return
      memoryService.recordPrivateNote({
        id: `mem-note-${runId}`,
        projectId,
        bindingId,
        assignmentId,
        title: sanitizeSummary(`Run note · ${taskLabel}`, 160),
        summary: sanitizeSummary(trimmed, 400),
        sources: [
          {
            kind: 'run',
            label: `Run ${runId}`,
            uri: null,
            recordedAt: new Date().toISOString(),
          },
        ],
      })
    },
  }
}

export function createRoomDeliveryMirrorHook(
  getDelivery: () => Pick<DeliveryService, 'publishRoomComment'> | undefined,
): (event: RoomMirrorEvent) => Promise<void> {
  return async (event) => {
    const delivery = getDelivery()
    if (!delivery) return
    const kind =
      event.type === 'reveal'
        ? 'room_reveal'
        : event.type === 'decision'
          ? 'room_decision'
          : 'demo_feedback'
    await delivery.publishRoomComment({
      projectId: event.room.projectId,
      workRef: event.room.workRef,
      body: formatRoomMirrorComment(event),
      kind,
      tag: `room:${event.room.kind}:${event.type}`,
    })
  }
}

let lastPollerOkKey: string | null = null

function logRedacted(entry: DamAdapterLogEvent | PollerLogEvent): void {
  if (entry.event === 'poller_cycle_ok') {
    const projectCount = 'projectCount' in entry ? entry.projectCount : ''
    const agentCount = 'agentCount' in entry ? entry.agentCount : ''
    const key = `${projectCount}:${agentCount}`
    if (key === lastPollerOkKey) return
    lastPollerOkKey = key
  } else if (entry.event.startsWith('poller_')) {
    lastPollerOkKey = null
  }
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    ...entry,
  })
  if (entry.level === 'error') {
    console.error(line)
  } else {
    console.log(line)
  }
}

export function parseBobTimeoutMs(raw: string | undefined, fallback = 180_000): number {
  const trimmed = raw?.trim()
  if (!trimmed) return fallback
  const n = Number(trimmed)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) return fallback
  return n
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) return fallback
  return n
}

async function main(): Promise<void> {
  const bindHost = process.env.WATCHHOUSE_API_HOST?.trim() || '127.0.0.1'
  if (!isLoopbackBindHost(bindHost)) {
    console.error('Refusing to start: WATCHHOUSE_API_HOST must be 127.0.0.1')
    process.exit(1)
  }

  const port = parsePositiveInt(process.env.WATCHHOUSE_API_PORT, 8787, 1, 65535)
  const devPort = parsePositiveInt(process.env.WATCHHOUSE_DEV_PORT, 5173, 1, 65535)
  const damServer = process.env.DAM_SERVER?.trim() ?? ''
  const ownerId = process.env.WATCHHOUSE_OWNER_ID?.trim() || 'local-owner'

  const bindingsResult = await loadStartupBindings(process.env.WATCHHOUSE_BINDINGS_FILE)
  if (!bindingsResult.ok) {
    console.error(`Invalid bindings config: ${bindingsResult.errors.join('; ')}`)
    process.exit(1)
  }

  const pollIntervalMs = parsePositiveInt(
    process.env.WATCHHOUSE_POLL_INTERVAL_MS,
    8_000,
    2_000,
    60_000,
  )
  const commandTimeoutMs = parsePositiveInt(
    process.env.WATCHHOUSE_CLI_TIMEOUT_MS,
    10_000,
    1_000,
    30_000,
  )
  const sessionConcurrency = parsePositiveInt(
    process.env.WATCHHOUSE_SESSION_CONCURRENCY,
    4,
    1,
    8,
  )

  const envSecret = process.env.WATCHHOUSE_OWNER_SECRET?.trim()
  if (envSecret && envSecret.length < 16) {
    console.error('WATCHHOUSE_OWNER_SECRET must be at least 16 characters.')
    process.exit(1)
  }

  const registryStore = openRegistryStore({
    dbPath: process.env.WATCHHOUSE_DB_PATH?.trim() || 'watchhouse.local.sqlite',
  })
  const isOwnerAuthorizedForProject = projectAccess(registryStore, ownerId)
  const governanceStore = createGovernanceStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const ledgerService = createLedgerService({
    store: governanceStore,
  })
  const bindingToAgentId: Record<string, string> = Object.create(null)

  const bobAvailable = process.env.WATCHHOUSE_DISABLE_BOB !== '1'
  const bobAgentsEnv = (process.env.WATCHHOUSE_BOB_AGENTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const managerEnabled = process.env.WATCHHOUSE_MANAGER === '1'
  const bobAgents = bobAgentsEnv.length > 0
    ? bobAgentsEnv
    : [...DEFAULT_BOB_AGENTS, ...(managerEnabled ? ['bob-architect'] : [])]

  const bobWorkspaceRoot =
    process.env.WATCHHOUSE_BOB_WORKSPACE_ROOT?.trim() || join(tmpdir(), 'watchhouse-bob')
  const bobEnableMcp = process.env.WATCHHOUSE_BOB_ENABLE_MCP === '1'
  const bobAllowedRoots = (process.env.WATCHHOUSE_BOB_ALLOWED_ROOTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const bobAllowedWorkspaceRoots = [
    ...new Set([...bobAllowedRoots, join(bobWorkspaceRoot, 'repos')]),
  ]
  let bobProjectWorkspaces: Record<string, string> | undefined
  if (process.env.WATCHHOUSE_BOB_PROJECT_WORKSPACES?.trim()) {
    try {
      const parsed: unknown = JSON.parse(process.env.WATCHHOUSE_BOB_PROJECT_WORKSPACES)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const entries = Object.entries(parsed).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        )
        bobProjectWorkspaces = Object.fromEntries(entries)
      }
    } catch {
      logWarn('bob_project_workspaces_invalid_json')
    }
  }
  let onBobSessionExit: ((runId: string) => void) | undefined

  const bobTimeoutMs = parseBobTimeoutMs(process.env.WATCHHOUSE_BOB_TIMEOUT_MS, 180_000)

  const bobRunProvider = createBobRunProvider({
    allowedAgentIds: bobAgents,
    bindingToAgentId,
    defaultTimeoutMs: bobTimeoutMs,
    workspaceRoot: bobWorkspaceRoot,
    ...(bobProjectWorkspaces ? { projectWorkspaces: bobProjectWorkspaces } : {}),
    allowedWorkspaceRoots: bobAllowedWorkspaceRoots,
    resolveProjectWorkspace: (projectId) =>
      resolveManagedProjectWorkspace(registryStore.db, projectId, bobWorkspaceRoot),
    enableMcp: bobEnableMcp,
    onSessionStateChange: (event) => {
      onBobSessionExit?.(event.runId)
    },
  })
  const bobCliAdapter = createBobCliAdapter({
    provider: bobRunProvider,
  })

  const adapter = createDamCliAdapter({
    serverUrl: damServer || 'https://disabled.invalid',
    defaultTimeoutMs: commandTimeoutMs,
    logger: logRedacted,
  })

  const runControlEnabled = !!damServer && process.env.WATCHHOUSE_ENABLE_RUN_CONTROL === '1'
  const liveDamRunEnabled = runControlEnabled && process.env.WATCHHOUSE_LIVE_DAM_RUN === '1'
  const sandboxAgents = (process.env.WATCHHOUSE_SANDBOX_AGENTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const damRunProvider =
    liveDamRunEnabled && sandboxAgents.length > 0
      ? createDamRunProvider({
          serverUrl: damServer,
          allowedAgentIds: sandboxAgents,
          bindingToAgentId,
          defaultTimeoutMs: commandTimeoutMs,
        })
      : createDisabledRunProvider()

  const rawProvider = process.env.WATCHHOUSE_PROVIDER?.trim().toLowerCase()
  const initialProvider: RuntimeProvider =
    rawProvider === 'bob' && bobAvailable
      ? 'bob'
      : rawProvider === 'dam'
        ? 'dam'
        : damServer
          ? 'dam'
          : bobAvailable
            ? 'bob'
            : 'dam'

  const runtimeController = createRuntimeController({
    store: registryStore,
    initialProvider,
    bobAvailable,
    damConfigured: !!damServer,
    bobCliAdapter,
    damCliAdapter: adapter,
    bobRunProvider,
    damRunProvider,
  })

  const poller = createDamPoller({
    disabled: runtimeController.getState().provider === 'dam' && !damServer,
    adapter: runtimeController.cliAdapter,
    bindings: bindingsResult.value.bindings,
    pollIntervalMs,
    commandTimeoutMs,
    sessionConcurrency,
    logger: logRedacted,
  })

  const baseRegistry = createRegistryService({
    store: registryStore,
    getDiscoveredAgents: () => poller.getDiscoveredAgents(),
    ledger: ledgerService,
  })
  const mappings = () =>
    effectiveBindings(bindingsResult.value.bindings, baseRegistry.getSnapshot(), ownerId)
  function refreshMappings(entries: ReturnType<typeof mappings>) {
    for (const id of Object.keys(bindingToAgentId)) delete bindingToAgentId[id]
    for (const b of entries) bindingToAgentId[b.bindingId] = b.damAgentId ?? b.bindingId
    if (bobAvailable) {
      for (const b of registryStore.getSnapshot([]).bindings) {
        if (
          b.status === 'active' &&
          b.isolation.workspaceType === 'sandbox' &&
          b.damAgentId.startsWith('bob-')
        ) {
          bobRunProvider.registerAgent(b.damAgentId)
        }
      }
    }
    poller.replaceBindings?.(entries)
  }
  refreshMappings(mappings())
  function updateMappings<T>(apply: () => T) {
    const { result, entries } = registryStore.transaction(() => {
      const result = apply()
      return { result, entries: mappings() }
    })
    refreshMappings(entries)
    return result
  }
  const registry: RegistryService = {
    ...baseRegistry,
    apply: (request, actor) =>
      updateMappings(() => {
        const before = baseRegistry.getSnapshot()
        const result = baseRegistry.apply(request, actor)
        const snap = baseRegistry.getSnapshot()
        for (const b of snap.bindings) {
          if (b.status !== 'active' || b.pinnedRevision !== result.revision || !result.applied)
            continue
          const previous = before.bindings.find((existing) => existing.bindingId === b.bindingId)
          if (
            ['qa', 'security'].includes(b.role) &&
            b.reviewMode !== 'shadow' &&
            (!previous ||
              previous.role !== b.role ||
              previous.reviewMode !== 'active' ||
              previous.damAgentId !== b.damAgentId ||
              previous.projectId !== b.projectId ||
              previous.profileId !== b.profileId)
          ) {
            throw new RegistryPolicyError('New reviewers must start in shadow mode')
          }
          const agent = snap.discoveredAgents.find((a) => a.damAgentId === b.damAgentId)
          if (agent) {
            if (agent.disabled || agent.overBudget)
              throw new RegistryPolicyError('DAM agent is unavailable')
          } else {
            const isDynamicLocalBob =
              bobAvailable &&
              runtimeController.getState().provider === 'bob' &&
              b.isolation.workspaceType === 'sandbox' &&
              b.damAgentId.startsWith('bob-')
            if (!isDynamicLocalBob) {
              throw new RegistryPolicyError('DAM agent is unavailable')
            }
            try {
              validateAgentId(b.damAgentId)
            } catch {
              throw new RegistryPolicyError('DAM agent is unavailable')
            }
          }
        }
        return result
      }),
    retireBinding: (id, request, actor) =>
      updateMappings(() => baseRegistry.retireBinding(id, request, actor)),
  }
  const runStore = createRunControlStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const runtime = () => runtimeController.getState().provider
  const activeRuntimeEnabled = () =>
    runtime() === 'bob'
      ? bobAvailable
      : runControlEnabled && liveDamRunEnabled && sandboxAgents.length > 0
  const activeMcpEnabled = () =>
    runtime() === 'bob' ? bobAvailable && bobEnableMcp : runControlEnabled
  const runProvider = runtimeController.runProvider
  const enforceBudgetLimits = process.env.WATCHHOUSE_ENFORCE_BUDGETS === '1'
  const memoryInboxStore = createMemoryInboxStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const memoryService = createMemoryService({
    isOwnerAuthorizedForProject,
    registryStore,
    store: memoryInboxStore,
    ledger: ledgerService,
  })
  const runMemoryHooks = createRunMemoryHooks(memoryService, ownerId)
  let manager: ReturnType<typeof createManager> | undefined
  const runSupervisor = createRunSupervisor({
    isOwnerAuthorizedForProject,
    registryStore,
    runStore,
    inboxStore: memoryInboxStore,
    provider: runProvider,
    runtime,
    allowManagerClaim: (project, run, ctx) => manager?.claim(project, run, ctx) ?? false,
    onTeamResult: (run, context, text) => {
      if (context.stage === 'pr_review' && context.prReview && deliveryRef) {
        void completeAgentPrReview({
          delivery: deliveryRef,
          registryStore,
          run,
          context,
          text,
          ownerId,
        })
        return
      }
      if (context.managerId && context.stage) {
        manager?.result(run.projectId, context.managerId, run.runId, text)
        return
      }
      completeTeamWork(registryStore, rooms, ownerId, run, context, text, memoryInboxStore)
    },
    getMemoryContext: runMemoryHooks.getMemoryContext,
    onPrivateNote: runMemoryHooks.onPrivateNote,
    capabilities: () =>
      activeRuntimeEnabled()
        ? {
            ...fullRunControlCapabilities(),
            mcpCallbacks: activeMcpEnabled(),
          }
        : observerOnlyCapabilities(),
    enforceBudgetLimits: enforceBudgetLimits || bobAvailable,
    ledger: ledgerService,
  })
  onBobSessionExit = (runId) => {
    void runSupervisor.reconcileRunInternal(runId).catch((error) => {
      logError('run_worker_exit_reconcile_error', {
        runId,
        error: formatLogError(error),
      })
    })
  }
  const mcpHandoff = createMcpHandoffService({
    registryStore,
    runStore,
    enabled: () => activeMcpEnabled(),
  })
  const roomsStore = createRoomsStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const inboxCallbacks = createInboxRuntimeCallbacks({
    runStore,
    runSupervisor,
    roomsStore,
    getProviderHealth: () => {
      const provider = runtimeController.getState().provider
      const health = poller.getHealth()
      if (provider === 'bob') {
        return bobAvailable
          ? { ok: true }
          : { ok: false, reason: 'Bob runtime is disabled.' }
      }
      if (!damServer) {
        return { ok: false, reason: 'DAM server is not configured.' }
      }
      if (!poller.isReady() || !health.hasCompletedPoll) {
        return { ok: false, reason: 'DAM provider is unavailable or has not completed a health poll.' }
      }
      return { ok: true }
    },
  })
  const inboxService = createOwnerInboxService({
    isOwnerAuthorizedForProject,
    registryStore,
    runStore,
    store: memoryInboxStore,
    ledger: ledgerService,
    ...inboxCallbacks,
  })
  let deliveryRef: DeliveryService | undefined
  const rooms = createRoomsService({
    isOwnerAuthorizedForProject,
    store: roomsStore,
    registryStore,
    inboxStore: memoryInboxStore,
    memoryStore: memoryInboxStore,
    ledger: ledgerService,
    onRoomEvent: createRoomDeliveryMirrorHook(() => deliveryRef),
  })
  const deliveryStore = createDeliveryStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const defaultGithubRepo = process.env.WATCHHOUSE_GITHUB_REPO?.trim() || null
  const githubRepo = defaultGithubRepo ?? undefined
  const githubAdaptersByRepo = new Map<string, ReturnType<typeof createGitHubDeliveryAdapter>>()
  const resolveProjectGithubRepo = (projectId: string): string | null => {
    try {
      const row = registryStore.db
        .prepare('SELECT review_json FROM project_intake WHERE project_id = ? AND owner_id = ?')
        .get(projectId, ownerId) as { review_json?: string } | undefined
      if (row?.review_json) {
        const parsed = JSON.parse(row.review_json) as {
          report?: { repository?: { name?: string } }
        }
        const name = parsed?.report?.repository?.name?.trim()
        if (name) return name
      }
    } catch {
      // Ignore malformed intake metadata and fall back to env / fail closed.
    }
    return defaultGithubRepo
  }
  const delivery = createDeliveryService({
    canQueueGoal: (project,change,prId)=>manager?.canQueue(project,change,prId)??false,
    isOwnerAuthorizedForProject,
    store: deliveryStore,
    registryStore,
    ledger: ledgerService,
    resolveAdapter: (projectId) => {
      const repo = resolveProjectGithubRepo(projectId)
      if (!repo) {
        throw new DeliveryPolicyError(
          `No GitHub repository configured for project "${projectId}". Configure a repository during onboarding or set WATCHHOUSE_GITHUB_REPO.`,
        )
      }
      let cached = githubAdaptersByRepo.get(repo)
      if (!cached) {
        cached = createGitHubDeliveryAdapter({ repo })
        githubAdaptersByRepo.set(repo, cached)
      }
      return cached
    },
  })
  deliveryRef = delivery
  const researchStore = createResearchStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const research = createResearchService({
    isOwnerAuthorizedForProject,
    store: researchStore,
    registryStore,
  })

  const ownerSecretStore = envSecret
    ? undefined
    : createSqliteOwnerSecretStore(registryStore.db)
  const ownerSessionStore = createSqliteOwnerSessionStore(registryStore.db)
  const sessionManager = envSecret
    ? createSessionManager({
        bootstrapSecret: envSecret,
        sessionStore: ownerSessionStore,
        ownerId,
      })
    : createSessionManager({
        secretStore: ownerSecretStore,
        sessionStore: ownerSessionStore,
        ownerId,
      })

  const mcpTokens = parseMcpTokensEnv(process.env.WATCHHOUSE_MCP_TOKENS)
  const mcpHandler =
    mcpTokens.length > 0
      ? createWatchhouseMcpHandler({
          handoffService: mcpHandoff,
          roomsService: rooms,
          ownerId,
          canSubmitPosition: (principal, role) => {
            const b = registryStore.getBinding(principal.bindingId)
            return (
              !!b && b.status === 'active' && b.projectId === principal.projectId && b.role === role
            )
          },
          deliveryService: delivery,
          tokens: mcpTokens,
        })
      : undefined

  const planning: import('./onboarding/meeting.ts').Planning = {
    rooms,
    supervisor: runSupervisor,
    useReply: (binding, project) =>
      runtime() === 'bob' ||
      !mcpTokens.some((t) => t.bindingId === binding && t.projectId === project),
    enabled: () =>
      runtime() === 'bob' ? bobAvailable : liveDamRunEnabled && sandboxAgents.length > 0,
    enforced: () => runtime() === 'bob' || enforceBudgetLimits,
    participant: (binding, project, agent) => {
      if (bindingToAgentId[binding] !== agent) return undefined
      if (runtime() === 'bob') return bobRunProvider.isAllowedAgent(agent) ? agent : undefined
      if (!sandboxAgents.includes(agent)) return undefined
      return mcpTokens.find((t) => t.bindingId === binding && t.projectId === project)?.participantId ?? agent
    },
  }
  ensureOnboardingReposTable(registryStore.db)
  ensureArchivedProjectsTable(registryStore.db)
  ensureProjectWorkspacesTable(registryStore.db)
  const importReposEnv = (process.env.WATCHHOUSE_IMPORT_REPOS ?? '')
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean)
  const importToken = process.env.WATCHHOUSE_IMPORT_TOKEN?.trim() ?? ''
  const managerGithubToken = process.env.WATCHHOUSE_MANAGER_GITHUB_TOKEN?.trim() ?? ''
  const getMergedImportRepos = () =>
    mergeRepoNames(importReposEnv, listOnboardingRepos(registryStore.db))
  const readerToken = importToken || managerGithubToken
  const createRepoToken = managerGithubToken || importToken
  const managerWorkspacesByRepo = new Map<string, ReturnType<typeof githubWorkspace>>()
  const resolveManagerWorkspace = (repo: string) => {
    if (!managerGithubToken || !isValidRepoSlug(repo)) {
      throw new IntakeError(422, 'Configure the approved repository and scoped token.')
    }
    const allowed = new Set(
      [...(githubRepo ? [githubRepo] : []), ...getMergedImportRepos()].map((r) => r.toLowerCase()),
    )
    if (!allowed.has(repo.toLowerCase())) {
      throw new IntakeError(422, 'Repository outside configured scope.')
    }
    const key = repo.toLowerCase()
    let workspace = managerWorkspacesByRepo.get(key)
    if (!workspace) {
      workspace = githubWorkspace(registryStore.db, repo, managerGithubToken)
      managerWorkspacesByRepo.set(key, workspace)
    }
    return workspace
  }
  const managerGithubRouter: ReturnType<typeof githubWorkspace> | undefined = managerGithubToken
    ? {
        issue: (t, guard) => resolveManagerWorkspace(t.repo).issue(t, guard),
        publish: (t, stage, raw, parent, guard, expectedBase) =>
          resolveManagerWorkspace(t.repo).publish(t, stage, raw, parent, guard, expectedBase),
        merged: (t, number, head, baseSha) =>
          resolveManagerWorkspace(t.repo).merged(t, number, head, baseSha),
        archive: (t, parent, implementation) =>
          resolveManagerWorkspace(t.repo).archive(t, parent, implementation),
        updateIssue: (t, issueNumber, guard, revisionKey) =>
          resolveManagerWorkspace(t.repo).updateIssue(t, issueNumber, guard, revisionKey),
        replaceIssue: (t, oldIssueNumber, feedback, guard, revisionKey) =>
          resolveManagerWorkspace(t.repo).replaceIssue(t, oldIssueNumber, feedback, guard, revisionKey),
        closePr: (t, prNumber, reason, guard, redoKey) =>
          resolveManagerWorkspace(t.repo).closePr(t, prNumber, reason, guard, redoKey),
      }
    : undefined
  const projectLifecycle: ProjectLifecycleDeps = {
    db: registryStore.db,
    runStore,
    workspaceRoot: bobWorkspaceRoot,
    getGithubToken: () => readerToken || undefined,
    onProjectChanged: () => {
      refreshMappings(mappings())
      void poller.pollOnce()
    },
  }
  if (managerEnabled)
    manager = createManager({
      runtime,
      inbox: inboxService,
      deliveryStore,
      github: managerGithubRouter,
      store: registryStore,
      registry: baseRegistry,
      planning,
      memory: memoryService,
      delivery,
      research,
      ownerId,
      ledger: ledgerService,
      workspace: {
        isReady: (projectId) => {
          const repoFullName = resolveWorkspaceRepoFullName(
            projectLifecycle,
            ownerId,
            projectId,
          )
          if (!repoFullName) return true
          const ws = getWorkspaceState(
            registryStore.db,
            projectId,
            repoFullName,
            bobWorkspaceRoot,
          )
          if (ws.status === 'ready') return true
          if (
            ws.status === 'cloned' &&
            Boolean(ws.clonePath) &&
            (!ws.proposedSetupCmd || Boolean(ws.baseEnvPath))
          ) {
            return true
          }
          return false
        },
        ensureReady: async (projectId, repoFullName) => {
          const ws = cloneAndInspectWorkspace(registryStore.db, {
            projectId,
            repoFullName,
            workspaceRoot: bobWorkspaceRoot,
            githubToken: projectLifecycle.getGithubToken?.(),
          })
          const setupCmd = ws.proposedSetupCmd?.trim()
          if (setupCmd && ws.status !== 'ready' && !ws.baseEnvPath) {
            const bootstrapped = await bootstrapWorkspace(registryStore.db, {
              projectId,
              repoFullName,
              workspaceRoot: bobWorkspaceRoot,
              approved: true,
              setupCommand: setupCmd,
              ...(ws.testCmd ? { testCommand: ws.testCmd } : {}),
            })
            if (bootstrapped.status === 'failed') {
              throw new Error(bootstrapped.lastError || 'Workspace bootstrap failed.')
            }
          }
        },
      },
      onPrPublished: ({ prId, authorBindingId, evidence }) => {
        if (!activeRuntimeEnabled()) return
        requestAgentPrReviews({
          prId,
          deliveryStore,
          registryStore,
          supervisor: runSupervisor,
          ownerId,
          authorBindingId,
          extraEvidence: evidence,
        })
      },
    })
  const onboarding = createOnboarding({
    ownerId,
    store: registryStore,
    registry: baseRegistry,
    memory: memoryService,
    observing: () => (runtimeController.getState().provider === 'bob' ? true : !!damServer),
    getRuntime: () => runtimeController.getState(),
    setRuntime: async (provider) => {
      const next = runtimeController.setProvider(provider)
      const nextDisabled = next.provider === 'dam' && !damServer
      poller.resetForProviderSwitch?.(nextDisabled)
      if (!nextDisabled) {
        await poller.pollOnce()
      }
      return next
    },
    reader: githubReader(getMergedImportRepos, readerToken),
    envRepos: importReposEnv,
    readToken: readerToken,
    writeToken: createRepoToken,
    research,
    planning,
  })
  const viewerGrantStore = createSqliteViewerGrantStore(registryStore.db)
  const governanceControlStore = createSqliteGovernanceControlStore(registryStore.db)
  const governanceExportStore = createSqliteGovernanceExportStore(registryStore.db)
  const evaluationRepository = createSqliteEvaluationRepository(
    registryStore.db,
    governanceStore,
  )
  const evaluationsService = createEvaluationsService({
    repository: evaluationRepository,
    ledger: governanceStore,
    isOwnerAuthorizedForProject,
  })
  const runProjectControlAdapter = (command: 'freeze' | 'unfreeze' | 'pause' | 'resume') =>
    (req: import('../contracts/governance-v1.ts').GovernanceControlRequest, actor: import('../contracts/governance-v1.ts').LedgerActor) => {
      if (command === 'freeze' && manager && req.targetKind === 'project') {
        manager.command(actor.actorId, {
          projectId: req.projectId,
          action: 'freeze',
          reason: req.rationale,
          idempotencyKey: req.idempotencyKey,
        })
        return {
          status: 'applied' as const,
          verificationStatus: 'verified' as const,
        }
      }
      if (command === 'unfreeze' && manager && req.targetKind === 'project') {
        manager.command(actor.actorId, {
          projectId: req.projectId,
          action: 'unfreeze',
          reason: req.rationale,
          idempotencyKey: req.idempotencyKey,
        })
        return {
          status: 'applied' as const,
          verificationStatus: 'verified' as const,
        }
      }
      const receipt = runSupervisor.executeProjectCommand(
        req.projectId,
        {
          command,
          reason: req.rationale,
          confirmed: true,
          idempotencyKey: req.idempotencyKey,
        },
        actor.actorId,
      )
      return {
        status: receipt.accepted ? ('applied' as const) : ('denied' as const),
        verificationStatus:
          receipt.accepted && !receipt.requiresReconciliation
            ? ('verified' as const)
            : ('unverified' as const),
      }
    }
  const governanceService = createGovernanceService({
    ledgerStore: governanceStore,
    grantStore: viewerGrantStore,
    controlStore: governanceControlStore,
    exportStore: governanceExportStore,
    isOwnerAuthorizedForProject,
    evaluationCountProvider: (projectId) => evaluationRepository.listEvaluations(projectId).length,
    controlAdapters: {
      freeze: runProjectControlAdapter('freeze'),
      unfreeze: runProjectControlAdapter('unfreeze'),
      pause: runProjectControlAdapter('pause'),
      resume: runProjectControlAdapter('resume'),
      rollback: async (req, actor) => {
        await delivery.rollbackTrace(
          req.targetId,
          {
            actor: 'owner',
            reason: req.rationale,
            idempotencyKey: req.idempotencyKey,
          },
          actor.actorId,
        )
        return {
          status: 'rolled_back',
          verificationStatus: 'verified',
        }
      },
      approve: async (req, actor) => {
        if (req.targetKind !== 'inbox_request') {
          return {
            status: 'denied',
            verificationStatus: 'unverified',
          }
        }
        await inboxService.replyToRequest(
          req.targetId,
          {
            optionId: 'approve',
            note: req.rationale,
            idempotencyKey: req.idempotencyKey,
          },
          actor.actorId,
        )
        return {
          status: 'applied',
          verificationStatus: 'verified',
        }
      },
    },
  })

  const officeServer = createOfficeServer({
    manager,
    onboarding,
    projectLifecycle,
    poller,
    sessionManager,
    registry,
    runSupervisor,
    mcpHandoff,
    mcpHandler,
    memoryService,
    inboxService,
    rooms,
    delivery,
    requestAgentPrReviews: (prId, reqOwnerId) => {
      if (!activeRuntimeEnabled()) {
        throw new DeliveryPolicyError('No active agent runtime configured to run PR reviews.')
      }
      return requestAgentPrReviews({
        prId,
        deliveryStore,
        registryStore,
        supervisor: runSupervisor,
        ownerId: reqOwnerId,
      })
    },
    research,
    governanceService,
    evaluationsService,
    isOwnerAuthorizedForProject,
    host: bindHost,
    port,
    allowedOrigins: buildDefaultAllowedOrigins(port, devPort),
  })

  poller.start()
  const bound = await officeServer.listen()

  let drainTimer: ReturnType<typeof setInterval> | undefined
  let reconcileTimer: ReturnType<typeof setInterval> | undefined
  if (bobAvailable || (runControlEnabled && liveDamRunEnabled && sandboxAgents.length > 0)) {
    const recoverOrphans = (): void => {
      try {
        const recovered = runSupervisor.recoverOrphanedWork('live-supervisor')
        if (recovered.length > 0) {
          logInfo('run_worker_recovered', { count: recovered.length })
        }
      } catch (error) {
        logError('run_worker_recover_error', {
          error: formatLogError(error),
        })
      }
    }

    recoverOrphans()

    let draining = false
    const drainQueue = async (): Promise<void> => {
      if (draining) return
      draining = true
      try {
        manager?.tick()
        if (!activeRuntimeEnabled()) return
        for (let i = 0; i < 5; i += 1) {
          const result = await runSupervisor.claimAndExecuteNext('live-supervisor')
          if (!result.claimed) break
          logInfo('run_worker_claimed', {
            runId: result.run.runId,
            state: result.run.state,
          })
        }
      } catch (error) {
        logError('run_worker_drain_error', {
          error: formatLogError(error),
        })
      } finally {
        draining = false
      }
    }

    let reconciling = false
    const reconcileActive = async (): Promise<void> => {
      if (reconciling) return
      reconciling = true
      try {
        recoverOrphans()
        const snapshot = runSupervisor.getSnapshot(ownerId)
        const targets = snapshot.runs.filter(
          (run) =>
            (run.state === 'running' ||
              run.state === 'reconciling' ||
              run.state === 'cancel_requested' ||
              run.state === 'unknown') &&
            (run.damSessionId !== null || run.state === 'reconciling'),
        )
        for (const run of targets) {
          try {
            await runSupervisor.reconcileRunInternal(run.runId)
          } catch (error) {
            logError('run_worker_reconcile_error', {
              runId: run.runId,
              error: formatLogError(error),
            })
          }
        }
      } catch (error) {
        logError('run_worker_reconcile_loop_error', {
          error: formatLogError(error),
        })
      } finally {
        reconciling = false
      }
    }

    drainTimer = setInterval(() => {
      void drainQueue()
    }, 2000)
    drainTimer.unref?.()
    reconcileTimer = setInterval(() => {
      void reconcileActive()
    }, 10000)
    reconcileTimer.unref?.()
    void drainQueue()
  }

  const secretSource = envSecret
    ? 'env'
    : ownerSecretStore?.get()
      ? 'local'
      : 'setup_required'
  logInfo('server_listening', {
    origin: `http://${bound.host}:${bound.port}`,
    bindingsCount: bindingsResult.value.bindings.length,
    pollIntervalMs,
    secretSource,
  })
  if (runtime() === 'bob' && bobAvailable && !process.env.BOB_API_KEY?.trim()) {
    logWarn('bob_api_key_missing', {
      hint: 'BOB_API_KEY is not set; headless Bob Shell runs will fail until BOB_API_KEY is set in .env or the environment.',
    })
  }
  if (managerEnabled && !managerGithubToken) {
    logWarn('manager_github_token_missing', {
      hint: 'WATCHHOUSE_MANAGER_GITHUB_TOKEN is not set; Manager GitHub publish/verify actions (issues, PRs, archive) are disabled until it is set in .env or the environment.',
    })
  }

  const shutdown = async (): Promise<void> => {
    if (drainTimer) clearInterval(drainTimer)
    if (reconcileTimer) clearInterval(reconcileTimer)
    poller.stop()
    await officeServer.close()
    registryStore.close()
    process.exit(0)
  }

  process.once('SIGINT', () => {
    void shutdown()
  })
  process.once('SIGTERM', () => {
    void shutdown()
  })
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void main()
}
