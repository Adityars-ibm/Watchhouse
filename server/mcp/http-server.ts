import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { formatLogError, logInfo, logWarn } from '../logger.ts'
import {
  DeliveryConflictError,
  DeliveryForbiddenError,
  DeliveryNotFoundError,
  DeliveryPolicyError,
  DeliveryRequestError,
  validateSubmitVerdictRequest,
} from '../delivery/validation.ts'
import type { DeliveryService } from '../delivery/service.ts'
import {
  RoomsConflictError,
  RoomsForbiddenError,
  RoomsNotFoundError,
  RoomsPolicyError,
  RoomsRequestError,
  validateSubmitPositionRequest,
} from '../rooms/validation.ts'
import type { RoomsService } from '../rooms/service.ts'
import {
  RunControlConflictError,
  RunControlForbiddenError,
  RunControlNotFoundError,
  RunControlPolicyError,
  RunControlRequestError,
} from '../runs/validation.ts'
import type { McpHandoffService } from './handoff-service.ts'

export const MCP_PROTOCOL_VERSION = '2024-11-05'
export const MCP_SERVER_NAME = 'watchhouse-mcp'
export const MCP_SERVER_VERSION = '1.0.0'
export const MAX_MCP_BODY_BYTES = 256 * 1024
export const MIN_MCP_TOKEN_LENGTH = 16

const QUERY_TOKEN_PARAM_RE =
  /^(token|secret|auth|session|access_token|api_key|apikey|bearer)$/i

const JSON_RPC_PARSE_ERROR = -32700
const JSON_RPC_INVALID_REQUEST = -32600
const JSON_RPC_METHOD_NOT_FOUND = -32601
const JSON_RPC_INVALID_PARAMS = -32602
const JSON_RPC_INTERNAL_ERROR = -32603
const JSON_RPC_UNAUTHORIZED = -32001
const JSON_RPC_FORBIDDEN = -32003
const JSON_RPC_NOT_FOUND = -32004
const JSON_RPC_CONFLICT = -32009
const JSON_RPC_POLICY_VIOLATION = -32022

export type McpTokenPrincipal = {
  token: string
  bindingId: string
  participantId: string
  projectId: string
  role?: string
}

export type WatchhouseMcpHandlerOptions = {
  ownerId?: string
  canSubmitPosition?: (principal: McpTokenPrincipal, role: string) => boolean
  handoffService?: McpHandoffService
  roomsService?: RoomsService
  deliveryService?: DeliveryService
  tokens: ReadonlyArray<McpTokenPrincipal>
}

export type WatchhouseMcpHandler = {
  handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void>
}

type JsonRpcId = string | number | null

type JsonRpcRequest = {
  jsonrpc: '2.0'
  id: JsonRpcId
  method: string
  params?: Record<string, unknown>
}

type McpToolDefinition = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

const MCP_TOOLS: ReadonlyArray<McpToolDefinition> = [
  {
    name: 'watchhouse_submit_handoff',
    description:
      'Submit a structured run handoff callback scoped to the authenticated MCP binding and active lease fencing token.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: [
        'runId',
        'assignmentId',
        'bindingId',
        'leaseFencingToken',
        'status',
        'verifiedProgress',
        'artifacts',
        'rejectedPaths',
        'openQuestions',
        'idempotencyKey',
      ],
      properties: {
        runId: { type: 'string', minLength: 1 },
        assignmentId: { type: 'string', minLength: 1 },
        bindingId: {
          type: 'string',
          minLength: 1,
          description: 'Must match the authenticated MCP principal bindingId.',
        },
        leaseFencingToken: { type: 'integer', minimum: 1 },
        status: {
          type: 'string',
          enum: ['progress', 'blocked', 'completed', 'failed'],
        },
        verifiedProgress: { type: 'string', minLength: 1, maxLength: 280 },
        artifacts: { type: 'array', items: { type: 'string' }, maxItems: 20 },
        rejectedPaths: { type: 'array', items: { type: 'string' }, maxItems: 20 },
        openQuestions: { type: 'array', items: { type: 'string' }, maxItems: 20 },
        nextCheck: { type: ['string', 'null'] },
        idempotencyKey: { type: 'string', minLength: 1 },
      },
    },
  },
  {
    name: 'watchhouse_submit_room_position',
    description:
      'Submit a structured room position bound strictly to the authenticated participantId without revealing other blind round-1 positions.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: [
        'roomId',
        'round',
        'role',
        'stance',
        'severity',
        'summary',
        'evidence',
        'idempotencyKey',
      ],
      properties: {
        roomId: { type: 'string', minLength: 1 },
        round: { type: 'integer', enum: [1, 2] },
        participantId: {
          type: 'string',
          minLength: 1,
          description:
            'Optional; if supplied, must match the authenticated MCP principal participantId.',
        },
        role: { type: 'string', minLength: 1, maxLength: 64 },
        stance: {
          type: 'string',
          enum: ['accept', 'revise', 'defer', 'decline', 'veto'],
        },
        severity: {
          type: 'string',
          enum: ['info', 'concern', 'blocker'],
        },
        summary: { type: 'string', minLength: 1, maxLength: 512 },
        evidence: {
          type: 'array',
          items: {
            type: 'object',
            required: ['label', 'kind'],
            properties: {
              label: { type: 'string', minLength: 1, maxLength: 240 },
              kind: {
                type: 'string',
                enum: ['spec', 'preview', 'commit', 'research', 'metric', 'issue'],
              },
              uri: { type: ['string', 'null'] },
            },
          },
        },
        proposedAction: { type: ['string', 'null'] },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 128 },
      },
    },
  },
  {
    name: 'watchhouse_submit_pr_verdict',
    description:
      'Submit a PR review verdict bound strictly to the authenticated reviewer identity and return eligibility and peer-review check status.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: [
        'prId',
        'role',
        'verdict',
        'headSha',
        'baseSha',
        'specDigest',
        'policyVersion',
        'scopeChecked',
      ],
      properties: {
        prId: { type: 'string', minLength: 1 },
        verdictId: { type: 'string', minLength: 1, maxLength: 120 },
        reviewerId: {
          type: 'string',
          minLength: 1,
          description:
            'Optional; if supplied, must match the authenticated MCP principal participantId.',
        },
        role: {
          type: 'string',
          enum: ['qa', 'backend', 'ui', 'security', 'architect', 'manager', 'research'],
        },
        isIndependent: { type: 'boolean' },
        isShadow: { type: 'boolean' },
        isContributorOrAlias: { type: 'boolean' },
        authorDelegate: { type: 'boolean' },
        verdict: {
          type: 'string',
          enum: ['approve', 'request_changes', 'veto'],
        },
        headSha: { type: 'string', minLength: 1, maxLength: 120 },
        baseSha: { type: 'string', minLength: 1, maxLength: 120 },
        specDigest: { type: 'string', minLength: 1, maxLength: 200 },
        policyVersion: { type: 'string', minLength: 1, maxLength: 60 },
        scopeChecked: { type: 'string', minLength: 1, maxLength: 400 },
        omissions: { type: 'array', items: { type: 'string' } },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 200 },
      },
    },
  },
]

class PayloadTooLargeError extends Error {
  readonly statusCode = 413
}

class MalformedJsonError extends Error {
  readonly statusCode = 400
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, Buffer.alloc(bufA.length))
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

function getSingleHeader(req: IncomingMessage, name: string): string | null | undefined {
  const raw = req.headers[name]
  if (raw === undefined) return undefined
  if (Array.isArray(raw)) {
    return raw.length === 1 ? raw[0] : null
  }
  return raw
}

function hasQueryTokenParam(url: string | undefined): boolean {
  if (!url || !url.includes('?')) return false
  try {
    const parsed = new URL(url, 'http://127.0.0.1')
    for (const key of parsed.searchParams.keys()) {
      if (QUERY_TOKEN_PARAM_RE.test(key)) {
        return true
      }
    }
    return false
  } catch {
    return true
  }
}

function requireNonEmptyField(
  obj: Record<string, unknown>,
  field: string,
  index: number,
): string {
  const value = obj[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`MCP token entry at index ${index} must have a non-empty "${field}" string`)
  }
  return value.trim()
}

function validateTokenPrincipals(tokens: ReadonlyArray<unknown>): McpTokenPrincipal[] {
  if (!Array.isArray(tokens)) {
    throw new Error('MCP tokens configuration must be an array')
  }
  const seen = new Set<string>()
  const validated: McpTokenPrincipal[] = []

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]
    if (!isPlainObject(entry)) {
      throw new Error(`MCP token entry at index ${i} must be an object`)
    }
    const token = entry.token
    if (typeof token !== 'string' || token.length < MIN_MCP_TOKEN_LENGTH) {
      throw new Error(
        `MCP token entry at index ${i} must have a "token" string of at least ${MIN_MCP_TOKEN_LENGTH} characters`,
      )
    }
    if (token.trim() !== token || /\s/.test(token)) {
      throw new Error(`MCP token entry at index ${i} must not contain whitespace`)
    }
    if (seen.has(token)) {
      throw new Error(`Duplicate MCP token detected at index ${i}`)
    }
    seen.add(token)

    const bindingId = requireNonEmptyField(entry, 'bindingId', i)
    const participantId = requireNonEmptyField(entry, 'participantId', i)
    const projectId = requireNonEmptyField(entry, 'projectId', i)

    let role: string | undefined
    if (entry.role !== undefined) {
      if (typeof entry.role !== 'string' || entry.role.trim().length === 0) {
        throw new Error(`MCP token entry at index ${i} has invalid optional "role"`)
      }
      role = entry.role.trim()
    }

    validated.push({
      token,
      bindingId,
      participantId,
      projectId,
      ...(role !== undefined ? { role } : {}),
    })
  }

  return validated
}

/**
 * Parse and validate MCP token principals from a JSON environment variable.
 * Returns an empty array when unset or blank. Never includes raw token values
 * in thrown errors.
 */
export function parseMcpTokensEnv(raw: string | undefined): McpTokenPrincipal[] {
  if (raw === undefined || raw.trim().length === 0) {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Invalid WATCHHOUSE MCP tokens environment variable: expected valid JSON')
  }
  return validateTokenPrincipals(parsed as ReadonlyArray<unknown>)
}

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  setSecurityHeaders(res)
  res.statusCode = statusCode
  res.end(JSON.stringify(payload))
}

function sendJsonRpcError(
  res: ServerResponse,
  statusCode: number,
  id: JsonRpcId,
  code: number,
  message: string,
): void {
  sendJson(res, statusCode, {
    jsonrpc: '2.0',
    id,
    error: { code, message },
  })
}

function sendJsonRpcResult(res: ServerResponse, id: JsonRpcId, result: unknown): void {
  sendJson(res, 200, {
    jsonrpc: '2.0',
    id,
    result,
  })
}

function sendToolResult(res: ServerResponse, id: JsonRpcId, structuredContent: unknown): void {
  sendJsonRpcResult(res, id, {
    content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
    structuredContent,
  })
}

function readJsonBody(req: IncomingMessage, maxBytes = MAX_MCP_BODY_BYTES): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    let done = false

    req.on('data', (chunk: Buffer | string) => {
      if (done) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      totalBytes += buf.length
      if (totalBytes > maxBytes) {
        done = true
        req.resume()
        reject(new PayloadTooLargeError('Request body exceeds 256 KiB limit'))
        return
      }
      chunks.push(buf)
    })

    req.on('end', () => {
      if (done) return
      done = true
      if (totalBytes === 0) {
        reject(new MalformedJsonError('Request body must be valid JSON'))
        return
      }
      const text = Buffer.concat(chunks).toString('utf8')
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new MalformedJsonError('Malformed JSON body'))
      }
    })

    req.on('error', (err) => {
      if (done) return
      done = true
      reject(err)
    })
  })
}

function parseJsonRpcRequest(raw: unknown): JsonRpcRequest | null {
  if (!isPlainObject(raw)) return null
  if (raw.jsonrpc !== '2.0') return null
  if (typeof raw.method !== 'string' || raw.method.trim().length === 0) return null

  let id: JsonRpcId = null
  if (raw.id !== undefined) {
    if (
      raw.id === null ||
      typeof raw.id === 'string' ||
      (typeof raw.id === 'number' && Number.isFinite(raw.id))
    ) {
      id = raw.id
    } else {
      return null
    }
  }

  let params: Record<string, unknown> | undefined
  if (raw.params !== undefined) {
    if (!isPlainObject(raw.params)) return null
    params = raw.params
  }

  return {
    jsonrpc: '2.0',
    id,
    method: raw.method,
    params,
  }
}

function mapDomainError(err: unknown): { statusCode: number; code: number; message: string } {
  if (
    err instanceof RunControlRequestError ||
    err instanceof RoomsRequestError ||
    err instanceof DeliveryRequestError
  ) {
    return { statusCode: 400, code: JSON_RPC_INVALID_PARAMS, message: err.message }
  }
  if (
    err instanceof RunControlForbiddenError ||
    err instanceof RoomsForbiddenError ||
    err instanceof DeliveryForbiddenError
  ) {
    return { statusCode: 403, code: JSON_RPC_FORBIDDEN, message: err.message }
  }
  if (
    err instanceof RunControlNotFoundError ||
    err instanceof RoomsNotFoundError ||
    err instanceof DeliveryNotFoundError
  ) {
    return { statusCode: 404, code: JSON_RPC_NOT_FOUND, message: err.message }
  }
  if (
    err instanceof RunControlConflictError ||
    err instanceof RoomsConflictError ||
    err instanceof DeliveryConflictError
  ) {
    return { statusCode: 409, code: JSON_RPC_CONFLICT, message: err.message }
  }
  if (
    err instanceof RunControlPolicyError ||
    err instanceof RoomsPolicyError ||
    err instanceof DeliveryPolicyError
  ) {
    return { statusCode: 422, code: JSON_RPC_POLICY_VIOLATION, message: err.message }
  }
  return { statusCode: 500, code: JSON_RPC_INTERNAL_ERROR, message: 'Internal error' }
}

function requireArgId(args: Record<string, unknown>, field: string): string | null {
  const value = args[field]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Create an opt-in MCP-over-HTTP JSON-RPC 2.0 handler with bearer-token
 * principal scoping and strict identity/binding enforcement.
 */
export function createWatchhouseMcpHandler(
  options: WatchhouseMcpHandlerOptions,
): WatchhouseMcpHandler {
  const { handoffService, roomsService, deliveryService } = options
  const principals = validateTokenPrincipals(options.tokens)

  function authenticateRequest(req: IncomingMessage): McpTokenPrincipal | null {
    if (hasQueryTokenParam(req.url)) {
      return null
    }
    const authHeader = getSingleHeader(req, 'authorization')
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return null
    }
    const provided = authHeader.slice('Bearer '.length)
    if (!provided || /\s/.test(provided)) {
      return null
    }

    let matched: McpTokenPrincipal | null = null
    for (const principal of principals) {
      if (constantTimeEquals(provided, principal.token)) {
        matched = principal
      }
    }
    return matched
  }

  async function handleToolCall(
    res: ServerResponse,
    id: JsonRpcId,
    params: Record<string, unknown> | undefined,
    principal: McpTokenPrincipal,
  ): Promise<void> {
    if (!params || typeof params.name !== 'string' || params.name.trim().length === 0) {
      sendJsonRpcError(
        res,
        400,
        id,
        JSON_RPC_INVALID_PARAMS,
        'tools/call requires a non-empty string params.name',
      )
      return
    }

    const toolName = params.name
    logInfo('mcp_tool_called', {
      tool: toolName,
      bindingId: principal.bindingId,
      projectId: principal.projectId,
    })
    if (params.arguments !== undefined && !isPlainObject(params.arguments)) {
      sendJsonRpcError(
        res,
        400,
        id,
        JSON_RPC_INVALID_PARAMS,
        'tools/call params.arguments must be an object',
      )
      return
    }
    const args: Record<string, unknown> = params.arguments ?? {}

    try {
      if (toolName === 'watchhouse_submit_handoff') {
        if (!handoffService) {
          sendJsonRpcError(
            res,
            503,
            id,
            JSON_RPC_NOT_FOUND,
            'Handoff service is not configured',
          )
          return
        }
        if (
          typeof args.bindingId === 'string' &&
          args.bindingId.trim().length > 0 &&
          args.bindingId.trim() !== principal.bindingId
        ) {
          sendJsonRpcError(
            res,
            403,
            id,
            JSON_RPC_FORBIDDEN,
            'Forbidden: bindingId does not match authenticated MCP principal',
          )
          return
        }
        const receipt = handoffService.submitHandoff(args, principal.bindingId)
        sendToolResult(res, id, receipt)
        return
      }

      if (toolName === 'watchhouse_submit_room_position') {
        if (!roomsService) {
          sendJsonRpcError(
            res,
            503,
            id,
            JSON_RPC_NOT_FOUND,
            'Rooms service is not configured',
          )
          return
        }
        const roomId = requireArgId(args, 'roomId')
        if (!roomId) {
          sendJsonRpcError(
            res,
            400,
            id,
            JSON_RPC_INVALID_PARAMS,
            'roomId must be a non-empty string',
          )
          return
        }
        if (args.participantId !== undefined) {
          if (typeof args.participantId !== 'string' || args.participantId.trim().length === 0) {
            sendJsonRpcError(
              res,
              400,
              id,
              JSON_RPC_INVALID_PARAMS,
              'participantId must be a non-empty string',
            )
            return
          }
          if (args.participantId.trim() !== principal.participantId) {
            sendJsonRpcError(
              res,
              403,
              id,
              JSON_RPC_FORBIDDEN,
              'Forbidden: participantId does not match authenticated MCP principal',
            )
            return
          }
        }
        const payload = validateSubmitPositionRequest({
          ...args,
          participantId: principal.participantId,
        })
        const room = roomsService
          .getSnapshot({
            projectId: principal.projectId,
            ownerId: options.ownerId,
          })
          .rooms.find((r) => r.id === roomId && r.projectId === principal.projectId)
        if (
          !room ||
          (principal.role && principal.role !== payload.role) ||
          (room.workRef === 'intake-' + room.projectId &&
            (!options.canSubmitPosition?.(principal, payload.role) ||
              (payload.role === 'manager' ? room.presenterId : room.challengerId) !==
                principal.participantId))
        ) {
          sendJsonRpcError(
            res,
            403,
            id,
            JSON_RPC_FORBIDDEN,
            'Forbidden: room or role outside participant scope',
          )
          return
        }
        const result = roomsService.submitPosition(roomId, payload, options.ownerId)
        // Blind round-1 invariant: return only submission metadata and room phase,
        // never echoing other participants' positions or raw submission text.
        sendToolResult(res, id, {
          roomId: result.room.id,
          projectId: result.room.projectId,
          phase: result.room.phase,
          round: result.room.round,
          submissionStatus: result.submissionStatus,
          escalated: result.escalated,
          noOp: result.noOp,
        })
        return
      }

      if (toolName === 'watchhouse_submit_pr_verdict') {
        if (!deliveryService) {
          sendJsonRpcError(
            res,
            503,
            id,
            JSON_RPC_NOT_FOUND,
            'Delivery service is not configured',
          )
          return
        }
        const prId = requireArgId(args, 'prId')
        if (!prId) {
          sendJsonRpcError(
            res,
            400,
            id,
            JSON_RPC_INVALID_PARAMS,
            'prId must be a non-empty string',
          )
          return
        }
        if (args.reviewerId !== undefined) {
          if (typeof args.reviewerId !== 'string' || args.reviewerId.trim().length === 0) {
            sendJsonRpcError(
              res,
              400,
              id,
              JSON_RPC_INVALID_PARAMS,
              'reviewerId must be a non-empty string',
            )
            return
          }
          if (args.reviewerId.trim() !== principal.participantId) {
            sendJsonRpcError(
              res,
              403,
              id,
              JSON_RPC_FORBIDDEN,
              'Forbidden: reviewerId does not match authenticated MCP principal',
            )
            return
          }
        }
        const payload = validateSubmitVerdictRequest({
          ...args,
          reviewerId: principal.participantId,
        })
        const candidate = deliveryService
          .getSnapshot({
            projectId: principal.projectId,
            ownerId: options.ownerId,
          })
          .candidates.find((c) => c.prId === prId && c.projectId === principal.projectId)
        if (!candidate) {
          sendJsonRpcError(
            res,
            403,
            id,
            JSON_RPC_FORBIDDEN,
            'Forbidden: pull request outside authenticated principal project scope',
          )
          return
        }
        const result = await deliveryService.submitVerdict(prId, payload, options.ownerId)
        sendToolResult(res, id, {
          prId: result.candidate.prId,
          changeId: result.candidate.changeId,
          projectId: result.candidate.projectId,
          verdictId: result.verdict.verdictId,
          reviewerId: result.verdict.reviewerId,
          verdict: result.verdict.verdict,
          eligible: result.verdict.eligible,
          ineligibilityReason: result.verdict.ineligibilityReason,
          peerReviewCheck: result.candidate.peerReviewCheck,
          eligibleApprovalCount: result.candidate.eligibleApprovalCount,
          requiredApprovals: result.candidate.requiredApprovals,
          hasSecurityVeto: result.candidate.hasSecurityVeto,
          mergeQueueStatus: result.candidate.mergeQueueStatus,
          unresolvedBlockers: result.candidate.unresolvedBlockers,
          noOp: result.noOp,
        })
        return
      }

      logWarn('mcp_tool_unknown', {
        tool: toolName,
        bindingId: principal.bindingId,
        projectId: principal.projectId,
      })
      sendJsonRpcError(
        res,
        404,
        id,
        JSON_RPC_METHOD_NOT_FOUND,
        `Unknown tool: ${toolName}`,
      )
    } catch (err) {
      const mapped = mapDomainError(err)
      logWarn('mcp_tool_failed', {
        tool: toolName,
        bindingId: principal.bindingId,
        projectId: principal.projectId,
        status: mapped.statusCode,
        error: formatLogError(err),
      })
      sendJsonRpcError(res, mapped.statusCode, id, mapped.code, mapped.message)
    }
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    setSecurityHeaders(res)

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      sendJsonRpcError(res, 405, null, JSON_RPC_INVALID_REQUEST, 'Method not allowed')
      return
    }

    const principal = authenticateRequest(req)
    if (!principal) {
      logWarn('mcp_auth_failed', { reason: 'invalid_token' })
      sendJsonRpcError(res, 401, null, JSON_RPC_UNAUTHORIZED, 'Unauthorized')
      return
    }

    let rawBody: unknown
    try {
      rawBody = await readJsonBody(req)
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        logWarn('mcp_request_rejected', { status: 413, reason: 'payload_too_large' })
        sendJsonRpcError(res, 413, null, JSON_RPC_INVALID_REQUEST, 'Payload too large')
        return
      }
      logWarn('mcp_request_rejected', { status: 400, reason: 'parse_error' })
      if (err instanceof MalformedJsonError) {
        sendJsonRpcError(res, 400, null, JSON_RPC_PARSE_ERROR, 'Parse error')
        return
      }
      sendJsonRpcError(res, 400, null, JSON_RPC_PARSE_ERROR, 'Parse error')
      return
    }

    const rpc = parseJsonRpcRequest(rawBody)
    if (!rpc) {
      logWarn('mcp_request_rejected', { status: 400, reason: 'invalid_jsonrpc' })
      sendJsonRpcError(res, 400, null, JSON_RPC_INVALID_REQUEST, 'Invalid Request')
      return
    }

    switch (rpc.method) {
      case 'initialize':
        sendJsonRpcResult(res, rpc.id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: {
            name: MCP_SERVER_NAME,
            version: MCP_SERVER_VERSION,
          },
        })
        return
      case 'tools/list':
        sendJsonRpcResult(res, rpc.id, { tools: MCP_TOOLS })
        return
      case 'tools/call':
        await handleToolCall(res, rpc.id, rpc.params, principal)
        return
      default:
        sendJsonRpcError(
          res,
          404,
          rpc.id,
          JSON_RPC_METHOD_NOT_FOUND,
          'Method not found',
        )
    }
  }

  return { handleRequest }
}
