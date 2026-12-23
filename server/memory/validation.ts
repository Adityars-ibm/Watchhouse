import type {
  CreateHandoffRequest,
  MemorySourceRef,
  PromoteMemoryRequest,
} from '../../contracts/memory-v1.ts'
import { sanitizeSummary } from '../runs/validation.ts'

export class MemoryRequestError extends Error {
  readonly statusCode = 400
  readonly code = 'invalid_request'

  constructor(message: string) {
    super(message)
    this.name = 'MemoryRequestError'
  }
}

export class MemoryForbiddenError extends Error {
  readonly statusCode = 403
  readonly code = 'forbidden'

  constructor(message: string) {
    super(message)
    this.name = 'MemoryForbiddenError'
  }
}

export class MemoryNotFoundError extends Error {
  readonly statusCode = 404
  readonly code = 'not_found'

  constructor(message: string) {
    super(message)
    this.name = 'MemoryNotFoundError'
  }
}

export class MemoryConflictError extends Error {
  readonly statusCode = 409
  readonly code = 'conflict'

  constructor(message: string) {
    super(message)
    this.name = 'MemoryConflictError'
  }
}

export class MemoryPolicyError extends Error {
  readonly statusCode = 422
  readonly code = 'policy_violation'

  constructor(message: string) {
    super(message)
    this.name = 'MemoryPolicyError'
  }
}

const VALID_SOURCE_KINDS = new Set<MemorySourceRef['kind']>([
  'spec',
  'code',
  'run',
  'pr',
  'research',
  'owner_review',
])
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new MemoryRequestError(`${field} must be a non-empty string`)
  }
  return value.trim()
}

function asSafeId(value: unknown, field: string): string {
  const str = asNonEmptyString(value, field)
  if (!SAFE_ID_RE.test(str)) {
    throw new MemoryRequestError(`${field} contains invalid characters`)
  }
  return str
}

function asStringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw new MemoryRequestError(`${field} must be an array of strings`)
  }
  return value.map((item, idx) => {
    if (typeof item !== 'string') {
      throw new MemoryRequestError(`${field}[${idx}] must be a string`)
    }
    return sanitizeSummary(item, 240)
  })
}

function parseNamedSourceRef(raw: unknown, field: string): MemorySourceRef {
  if (!isRecord(raw)) {
    throw new MemoryRequestError(`${field} must be an object`)
  }
  const kind = asNonEmptyString(raw.kind, `${field}.kind`)
  if (!VALID_SOURCE_KINDS.has(kind as MemorySourceRef['kind'])) {
    throw new MemoryRequestError(`${field}.kind is invalid`)
  }
  let uri: string | null = null
  if (raw.uri !== null && raw.uri !== undefined) {
    if (typeof raw.uri !== 'string') {
      throw new MemoryRequestError(`${field}.uri must be a string or null`)
    }
    uri = raw.uri.trim() || null
  }
  return {
    kind: kind as MemorySourceRef['kind'],
    label: sanitizeSummary(asNonEmptyString(raw.label, `${field}.label`), 160),
    uri,
    recordedAt: asNonEmptyString(raw.recordedAt, `${field}.recordedAt`),
  }
}

function parseSourceRef(raw: unknown, idx: number): MemorySourceRef {
  return parseNamedSourceRef(raw, `sources[${idx}]`)
}

export function validateCreateHandoffRequest(raw: unknown): CreateHandoffRequest {
  if (!isRecord(raw)) {
    throw new MemoryRequestError('Request body must be a JSON object')
  }
  if (!Array.isArray(raw.sources)) {
    throw new MemoryRequestError('sources must be an array')
  }
  let nextCheck: string | null = null
  if (raw.nextCheck !== null && raw.nextCheck !== undefined) {
    if (typeof raw.nextCheck !== 'string') {
      throw new MemoryRequestError('nextCheck must be a string or null')
    }
    nextCheck = sanitizeSummary(raw.nextCheck, 240)
  }
  return {
    projectId: asSafeId(raw.projectId, 'projectId'),
    bindingId: asSafeId(raw.bindingId, 'bindingId'),
    assignmentId: asSafeId(raw.assignmentId, 'assignmentId'),
    title: sanitizeSummary(asNonEmptyString(raw.title, 'title'), 160),
    summary: sanitizeSummary(asNonEmptyString(raw.summary, 'summary'), 400),
    verifiedProgress: asStringList(raw.verifiedProgress, 'verifiedProgress'),
    failedOptions: asStringList(raw.failedOptions, 'failedOptions'),
    openQuestions: asStringList(raw.openQuestions, 'openQuestions'),
    nextCheck,
    sources: raw.sources.map((s, idx) => parseSourceRef(s, idx)),
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey'),
  }
}

export function validatePromoteMemoryRequest(raw: unknown): PromoteMemoryRequest {
  if (!isRecord(raw)) {
    throw new MemoryRequestError('Request body must be a JSON object')
  }
  const targetLayer = asNonEmptyString(raw.targetLayer, 'targetLayer')
  if (targetLayer !== 'project_decision' && targetLayer !== 'org_lesson') {
    throw new MemoryRequestError('targetLayer must be project_decision or org_lesson')
  }
  if (typeof raw.sanitizedForCrossProject !== 'boolean') {
    throw new MemoryRequestError('sanitizedForCrossProject must be a boolean')
  }
  return {
    targetLayer,
    reviewerSummary: sanitizeSummary(asNonEmptyString(raw.reviewerSummary, 'reviewerSummary'), 280),
    sanitizedForCrossProject: raw.sanitizedForCrossProject,
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey'),
  }
}

export type CreatePrivateNoteRequest = {
  projectId: string
  bindingId: string
  title: string
  summary: string
  assignmentId: string | null
  sources: MemorySourceRef[]
}

export function validateCreatePrivateNoteRequest(raw: unknown): CreatePrivateNoteRequest {
  if (!isRecord(raw)) {
    throw new MemoryRequestError('Request body must be a JSON object')
  }
  let assignmentId: string | null = null
  if (raw.assignmentId !== null && raw.assignmentId !== undefined) {
    assignmentId = asSafeId(raw.assignmentId, 'assignmentId')
  }
  let sources: MemorySourceRef[] = []
  if (raw.sources !== undefined) {
    if (!Array.isArray(raw.sources)) {
      throw new MemoryRequestError('sources must be an array')
    }
    sources = raw.sources.map((s, idx) => parseSourceRef(s, idx))
  }
  return {
    projectId: asSafeId(raw.projectId, 'projectId'),
    bindingId: asSafeId(raw.bindingId, 'bindingId'),
    title: sanitizeSummary(asNonEmptyString(raw.title, 'title'), 160),
    summary: sanitizeSummary(asNonEmptyString(raw.summary, 'summary'), 400),
    assignmentId,
    sources,
  }
}

export type CreateDriftConflictRequest = {
  id?: string
  projectId: string
  title: string
  summary: string
  observedCodeRef: MemorySourceRef
  approvedSpecRef: MemorySourceRef
  status?: 'unresolved' | 'resolved'
}

export function validateCreateDriftConflictRequest(raw: unknown): CreateDriftConflictRequest {
  if (!isRecord(raw)) {
    throw new MemoryRequestError('Request body must be a JSON object')
  }
  let id: string | undefined
  if (raw.id !== undefined && raw.id !== null) {
    id = asSafeId(raw.id, 'id')
  }
  let status: 'unresolved' | 'resolved' | undefined
  if (raw.status !== undefined) {
    if (raw.status !== 'unresolved' && raw.status !== 'resolved') {
      throw new MemoryRequestError('status must be unresolved or resolved')
    }
    status = raw.status
  }
  return {
    ...(id ? { id } : {}),
    projectId: asSafeId(raw.projectId, 'projectId'),
    title: sanitizeSummary(asNonEmptyString(raw.title, 'title'), 160),
    summary: sanitizeSummary(asNonEmptyString(raw.summary, 'summary'), 400),
    observedCodeRef: parseNamedSourceRef(raw.observedCodeRef, 'observedCodeRef'),
    approvedSpecRef: parseNamedSourceRef(raw.approvedSpecRef, 'approvedSpecRef'),
    ...(status ? { status } : {}),
  }
}
