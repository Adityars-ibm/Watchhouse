import type { ReplyInboxRequest } from '../../contracts/inbox-v1.ts'
import { sanitizeSummary } from '../runs/validation.ts'

export class InboxRequestError extends Error {
  readonly statusCode = 400
  readonly code = 'invalid_request'

  constructor(message: string) {
    super(message)
    this.name = 'InboxRequestError'
  }
}

export class InboxForbiddenError extends Error {
  readonly statusCode = 403
  readonly code = 'forbidden'

  constructor(message: string) {
    super(message)
    this.name = 'InboxForbiddenError'
  }
}

export class InboxNotFoundError extends Error {
  readonly statusCode = 404
  readonly code = 'not_found'

  constructor(message: string) {
    super(message)
    this.name = 'InboxNotFoundError'
  }
}

export class InboxConflictError extends Error {
  readonly statusCode = 409
  readonly code = 'conflict'

  constructor(message: string) {
    super(message)
    this.name = 'InboxConflictError'
  }
}

export class InboxPolicyError extends Error {
  readonly statusCode = 422
  readonly code = 'policy_violation'

  constructor(message: string) {
    super(message)
    this.name = 'InboxPolicyError'
  }
}

const SECRET_QUERY_KEY_RE = /^(token|secret|auth|apikey|api_key|password|session)$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InboxRequestError(`${field} must be a non-empty string`)
  }
  return value.trim()
}

export function validateSecureProviderUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new InboxPolicyError('secureProviderUrl must be a valid HTTPS URL')
  }
  if (parsed.protocol !== 'https:') {
    throw new InboxPolicyError('secureProviderUrl must use HTTPS')
  }
  if (parsed.username || parsed.password) {
    throw new InboxPolicyError('secureProviderUrl must not contain embedded credentials')
  }
  for (const key of parsed.searchParams.keys()) {
    if (SECRET_QUERY_KEY_RE.test(key)) {
      throw new InboxPolicyError('secureProviderUrl must not contain secret query parameters')
    }
  }
  return parsed.toString()
}

export function validateReplyInboxRequest(raw: unknown): ReplyInboxRequest {
  if (!isRecord(raw)) {
    throw new InboxRequestError('Request body must be a JSON object')
  }
  const noteRaw = raw.note === undefined ? '' : raw.note
  if (typeof noteRaw !== 'string') {
    throw new InboxRequestError('note must be a string')
  }
  return {
    optionId: asNonEmptyString(raw.optionId, 'optionId'),
    note: sanitizeSummary(noteRaw, 280),
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey'),
  }
}
