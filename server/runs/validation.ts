import type {
  ControlRoomId,
  DispatchRunRequest,
  McpHandoffPayload,
  ProjectControlCommand,
  ProjectControlCommandRequest,
  RunCommand,
  RunCommandRequest,
} from '../../contracts/run-control-v2.ts'

export class RunControlRequestError extends Error {
  readonly statusCode = 400
  readonly code = 'invalid_request'

  constructor(message: string) {
    super(message)
    this.name = 'RunControlRequestError'
  }
}

export class RunControlForbiddenError extends Error {
  readonly statusCode = 403
  readonly code = 'forbidden'

  constructor(message: string) {
    super(message)
    this.name = 'RunControlForbiddenError'
  }
}

export class RunControlNotFoundError extends Error {
  readonly statusCode = 404
  readonly code = 'not_found'

  constructor(message: string) {
    super(message)
    this.name = 'RunControlNotFoundError'
  }
}

export class RunControlConflictError extends Error {
  readonly statusCode = 409
  readonly code = 'conflict'

  constructor(message: string) {
    super(message)
    this.name = 'RunControlConflictError'
  }
}

export class RunControlPolicyError extends Error {
  readonly statusCode = 422
  readonly code = 'policy_violation'

  constructor(message: string) {
    super(message)
    this.name = 'RunControlPolicyError'
  }
}

const VALID_ROOMS = new Set<ControlRoomId>([
  'management',
  'research',
  'design',
  'backend',
  'ui',
  'review',
])
const VALID_PROJECT_COMMANDS = new Set<ProjectControlCommand>([
  'pause',
  'resume',
  'freeze',
  'unfreeze',
])
const VALID_RUN_COMMANDS = new Set<RunCommand>(['cancel', 'reconcile'])
const VALID_MCP_STATUSES = new Set<McpHandoffPayload['status']>([
  'progress',
  'blocked',
  'completed',
  'failed',
])
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
export const RAW_SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}/i,
  /\bghp_[A-Za-z0-9]{10,}/i,
  /\bgho_[A-Za-z0-9]{10,}/i,
  /\bgithub_pat_[A-Za-z0-9_]{10,}/i,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/i,
  /\bAIza[0-9A-Za-z_-]{10,}/,
  /\bBearer\s+\S+/i,
  /-----BEGIN\s+[A-Z ]*PRIVATE KEY-----/i,
]
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]+/g

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new RunControlRequestError(`${field} must be a non-empty string`)
  }
  return value.trim()
}

function asSafeId(value: unknown, field: string): string {
  const str = asNonEmptyString(value, field)
  if (!SAFE_ID_RE.test(str)) {
    throw new RunControlRequestError(`${field} contains invalid characters`)
  }
  return str
}

function asNonNegativeNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RunControlRequestError(`${field} must be a non-negative finite number`)
  }
  return value
}

function asNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new RunControlRequestError(`${field} must be a non-negative integer`)
  }
  return value
}

/** Redact raw secret tokens while preserving newlines and formatting. */
export function redactSecrets(raw: string): string {
  let clean = raw
  for (const pattern of RAW_SECRET_PATTERNS) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
    clean = clean.replace(new RegExp(pattern.source, flags), '[redacted]')
  }
  return clean
}

export function sanitizeSummary(raw: string, maxLen = 280): string {
  let clean = redactSecrets(raw.replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim())
  if (clean.length > maxLen) {
    clean = `${clean.slice(0, maxLen - 3)}...`
  }
  return clean
}

function sanitizeStringList(value: unknown, field: string, maxItems = 20): string[] {
  if (!Array.isArray(value)) {
    throw new RunControlRequestError(`${field} must be an array of strings`)
  }
  if (value.length > maxItems) {
    throw new RunControlRequestError(`${field} exceeds max length of ${maxItems}`)
  }
  return value.map((item, idx) => {
    if (typeof item !== 'string') {
      throw new RunControlRequestError(`${field}[${idx}] must be a string`)
    }
    return sanitizeSummary(item, 200)
  })
}

export function validateDispatchRunRequest(raw: unknown): DispatchRunRequest {
  if (!isRecord(raw)) {
    throw new RunControlRequestError('Request body must be a JSON object')
  }
  let room: ControlRoomId | null = null
  if (raw.room !== undefined && raw.room !== null) {
    if (typeof raw.room !== 'string' || !VALID_ROOMS.has(raw.room as ControlRoomId)) {
      throw new RunControlRequestError('room is invalid')
    }
    room = raw.room as ControlRoomId
  }
  if (raw.isReviewTask !== undefined && typeof raw.isReviewTask !== 'boolean') {
    throw new RunControlRequestError('isReviewTask must be a boolean')
  }
  const taskLabel = sanitizeSummary(asNonEmptyString(raw.taskLabel, 'taskLabel'), 160)
  if (!taskLabel) {
    throw new RunControlRequestError('taskLabel must be a non-empty string')
  }

  return {
    projectId: asSafeId(raw.projectId, 'projectId'),
    bindingId: asSafeId(raw.bindingId, 'bindingId'),
    taskLabel,
    room,
    isReviewTask: raw.isReviewTask ?? false,
    estimatedSpendUsd:
      raw.estimatedSpendUsd === undefined
        ? 0
        : asNonNegativeNumber(raw.estimatedSpendUsd, 'estimatedSpendUsd'),
    estimatedTokens:
      raw.estimatedTokens === undefined
        ? 0
        : asNonNegativeInt(raw.estimatedTokens, 'estimatedTokens'),
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey'),
  }
}

export function validateProjectControlCommandRequest(
  raw: unknown,
): ProjectControlCommandRequest {
  if (!isRecord(raw)) {
    throw new RunControlRequestError('Request body must be a JSON object')
  }
  const command = asNonEmptyString(raw.command, 'command')
  if (!VALID_PROJECT_COMMANDS.has(command as ProjectControlCommand)) {
    throw new RunControlRequestError('command must be pause, resume, freeze, or unfreeze')
  }
  if (raw.confirmed !== undefined && typeof raw.confirmed !== 'boolean') {
    throw new RunControlRequestError('confirmed must be a boolean')
  }
  return {
    command: command as ProjectControlCommand,
    reason: sanitizeSummary(asNonEmptyString(raw.reason, 'reason'), 200),
    confirmed: raw.confirmed,
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey'),
  }
}

export function validateRunCommandRequest(raw: unknown): RunCommandRequest {
  if (!isRecord(raw)) {
    throw new RunControlRequestError('Request body must be a JSON object')
  }
  const command = asNonEmptyString(raw.command, 'command')
  if (!VALID_RUN_COMMANDS.has(command as RunCommand)) {
    throw new RunControlRequestError('command must be cancel or reconcile')
  }
  if (raw.confirmed !== undefined && typeof raw.confirmed !== 'boolean') {
    throw new RunControlRequestError('confirmed must be a boolean')
  }
  return {
    command: command as RunCommand,
    reason: sanitizeSummary(asNonEmptyString(raw.reason, 'reason'), 200),
    confirmed: raw.confirmed,
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey'),
  }
}

export function validateMcpHandoffPayload(raw: unknown): McpHandoffPayload {
  if (!isRecord(raw)) {
    throw new RunControlRequestError('Request body must be a JSON object')
  }
  const status = asNonEmptyString(raw.status, 'status')
  if (!VALID_MCP_STATUSES.has(status as McpHandoffPayload['status'])) {
    throw new RunControlRequestError('status must be progress, blocked, completed, or failed')
  }
  const token = raw.leaseFencingToken
  if (typeof token !== 'number' || !Number.isInteger(token) || token < 1) {
    throw new RunControlRequestError('leaseFencingToken must be a positive integer')
  }
  let nextCheck: string | null = null
  if (raw.nextCheck !== null && raw.nextCheck !== undefined) {
    if (typeof raw.nextCheck !== 'string') {
      throw new RunControlRequestError('nextCheck must be a string or null')
    }
    nextCheck = sanitizeSummary(raw.nextCheck, 200)
  }

  return {
    runId: asSafeId(raw.runId, 'runId'),
    assignmentId: asSafeId(raw.assignmentId, 'assignmentId'),
    bindingId: asSafeId(raw.bindingId, 'bindingId'),
    leaseFencingToken: token,
    status: status as McpHandoffPayload['status'],
    verifiedProgress: sanitizeSummary(
      asNonEmptyString(raw.verifiedProgress, 'verifiedProgress'),
      280,
    ),
    artifacts: sanitizeStringList(raw.artifacts, 'artifacts'),
    rejectedPaths: sanitizeStringList(raw.rejectedPaths, 'rejectedPaths'),
    openQuestions: sanitizeStringList(raw.openQuestions, 'openQuestions'),
    nextCheck,
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey'),
  }
}
