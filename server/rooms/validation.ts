import type {
  CreateRoomRequest,
  DemoFeedbackKind,
  EvidenceLink,
  MeetingRoomKind,
  PositionStance,
  RecordDecisionRequest,
  SubmitDemoFeedbackRequest,
  SubmitPositionRequest,
} from '../../contracts/rooms-v1.ts'
import { sanitizeSummary } from '../runs/validation.ts'

export class RoomsRequestError extends Error {
  readonly statusCode = 400
  readonly code = 'invalid_request'

  constructor(message: string) {
    super(message)
    this.name = 'RoomsRequestError'
  }
}

export class RoomsForbiddenError extends Error {
  readonly statusCode = 403
  readonly code = 'forbidden'

  constructor(message: string) {
    super(message)
    this.name = 'RoomsForbiddenError'
  }
}

export class RoomsNotFoundError extends Error {
  readonly statusCode = 404
  readonly code = 'not_found'

  constructor(message: string) {
    super(message)
    this.name = 'RoomsNotFoundError'
  }
}

export class RoomsConflictError extends Error {
  readonly statusCode = 409
  readonly code = 'conflict'

  constructor(message: string) {
    super(message)
    this.name = 'RoomsConflictError'
  }
}

export class RoomsPolicyError extends Error {
  readonly statusCode = 422
  readonly code = 'policy_violation'

  constructor(message: string) {
    super(message)
    this.name = 'RoomsPolicyError'
  }
}

const VALID_ROOM_KINDS = new Set<MeetingRoomKind>([
  'planning',
  'architecture',
  'demo',
  'retrospective',
])

const VALID_EVIDENCE_KINDS = new Set<EvidenceLink['kind']>([
  'spec',
  'preview',
  'commit',
  'research',
  'metric',
  'issue',
])

const VALID_STANCES = new Set<PositionStance>([
  'accept',
  'revise',
  'defer',
  'decline',
  'veto',
])

const VALID_SEVERITIES = new Set<SubmitPositionRequest['severity']>([
  'info',
  'concern',
  'blocker',
])

const VALID_DECISION_OUTCOMES = new Set<RecordDecisionRequest['outcome']>([
  'accept',
  'revise',
  'defer',
  'decline',
])

const VALID_DEMO_FEEDBACK_KINDS = new Set<DemoFeedbackKind>([
  'blocker',
  'task',
  'follow_up',
  'declined',
  'scope_change',
])

const UNSAFE_URI_SCHEME_RE = /^(javascript|data|vbscript|file):/i

export type RevealRoundRequest = {
  forceAfterDeadline?: boolean
  idempotencyKey?: string
}

export type ParsedRecordDecisionRequest = RecordDecisionRequest & {
  escalateDeadlock?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown, field: string, maxLen = 512): string {
  if (typeof value !== 'string') {
    throw new RoomsRequestError(`${field} must be a non-empty string`)
  }
  const cleaned = sanitizeSummary(value, maxLen)
  if (!cleaned) {
    throw new RoomsRequestError(`${field} must be a non-empty string`)
  }
  return cleaned
}

function identifier(value: unknown, field: string) {
  if (typeof value !== 'string' || !value || value.length > 128 ||
      value === '.' || value === '..' || /[\s\x00-\x1f\x7f/\\?#]/.test(value)) {
    throw new RoomsRequestError(field + ' must be a stable identifier, not a display name')
  }
  return value
}

function asOptionalString(value: unknown, field: string, maxLen = 512): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new RoomsRequestError(`${field} must be a string or null`)
  }
  const cleaned = sanitizeSummary(value, maxLen)
  return cleaned.length > 0 ? cleaned : null
}

function asIsoTimestamp(value: unknown, field: string): string {
  const str = asNonEmptyString(value, field, 64)
  if (Number.isNaN(Date.parse(str))) {
    throw new RoomsRequestError(`${field} must be a valid ISO timestamp`)
  }
  return new Date(Date.parse(str)).toISOString()
}

function validateEvidenceUri(raw: unknown, field: string): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') {
    throw new RoomsRequestError(`${field} must be a string or null`)
  }
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (UNSAFE_URI_SCHEME_RE.test(trimmed)) {
    throw new RoomsPolicyError(`${field} uses a disallowed URI scheme`)
  }
  return trimmed
}

function validateEvidenceLinks(raw: unknown, field: string): EvidenceLink[] {
  if (!Array.isArray(raw)) {
    throw new RoomsRequestError(`${field} must be an array`)
  }
  return raw.map((item, idx) => {
    if (!isRecord(item)) {
      throw new RoomsRequestError(`${field}[${idx}] must be an object`)
    }
    const kind = asNonEmptyString(item.kind, `${field}[${idx}].kind`, 32) as EvidenceLink['kind']
    if (!VALID_EVIDENCE_KINDS.has(kind)) {
      throw new RoomsRequestError(`${field}[${idx}].kind is invalid`)
    }
    return {
      label: asNonEmptyString(item.label, `${field}[${idx}].label`, 240),
      kind,
      uri: validateEvidenceUri(item.uri, `${field}[${idx}].uri`),
    }
  })
}

export function validateCreateRoomRequest(raw: unknown): CreateRoomRequest {
  if (!isRecord(raw)) {
    throw new RoomsRequestError('Request body must be a JSON object')
  }
  const kind = asNonEmptyString(raw.kind, 'kind', 32) as MeetingRoomKind
  if (!VALID_ROOM_KINDS.has(kind)) {
    throw new RoomsRequestError('kind must be planning, architecture, demo, or retrospective')
  }
  if (!Array.isArray(raw.requiredRoles) || raw.requiredRoles.length === 0) {
    throw new RoomsRequestError('requiredRoles must be a non-empty array of role names')
  }
  const seenRoles = new Set<string>()
  const requiredRoles: string[] = []
  for (let i = 0; i < raw.requiredRoles.length; i += 1) {
    const role = asNonEmptyString(raw.requiredRoles[i], `requiredRoles[${i}]`, 64)
    if (!seenRoles.has(role)) {
      seenRoles.add(role)
      requiredRoles.push(role)
    }
  }
  return {
    projectId: identifier(raw.projectId, 'projectId'),
    workRef: identifier(raw.workRef, 'workRef'),
    kind,
    title: asNonEmptyString(raw.title, 'title', 240),
    question: asNonEmptyString(raw.question, 'question', 512),
    presenterId: identifier(raw.presenterId, 'presenterId'),
    presenterEvidence: validateEvidenceLinks(raw.presenterEvidence, 'presenterEvidence'),
    requiredRoles,
    challengerId: identifier(raw.challengerId, 'challengerId'),
    deadlineAt: asIsoTimestamp(raw.deadlineAt, 'deadlineAt'),
    outcomeRule: asNonEmptyString(raw.outcomeRule, 'outcomeRule', 512),
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey', 128),
  }
}

export function validateSubmitPositionRequest(raw: unknown): SubmitPositionRequest {
  if (!isRecord(raw)) {
    throw new RoomsRequestError('Request body must be a JSON object')
  }
  if (raw.round !== 1 && raw.round !== 2) {
    if (typeof raw.round === 'number' && raw.round > 2) {
      throw new RoomsPolicyError('Two-round limit exceeded: round must be 1 or 2')
    }
    throw new RoomsRequestError('round must be 1 or 2')
  }
  const stance = asNonEmptyString(raw.stance, 'stance', 32) as PositionStance
  if (!VALID_STANCES.has(stance)) {
    throw new RoomsRequestError('stance is invalid')
  }
  const severity = asNonEmptyString(
    raw.severity,
    'severity',
    32,
  ) as SubmitPositionRequest['severity']
  if (!VALID_SEVERITIES.has(severity)) {
    throw new RoomsRequestError('severity must be info, concern, or blocker')
  }
  return {
    round: raw.round,
    participantId: identifier(raw.participantId, 'participantId'),
    role: asNonEmptyString(raw.role, 'role', 64),
    stance,
    severity,
    summary: asNonEmptyString(raw.summary, 'summary', 512),
    evidence: validateEvidenceLinks(raw.evidence, 'evidence'),
    proposedAction: asOptionalString(raw.proposedAction, 'proposedAction', 512),
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey', 128),
  }
}

export function validateRevealRoundRequest(raw: unknown): RevealRoundRequest {
  if (raw === undefined || raw === null) {
    return {}
  }
  if (!isRecord(raw)) {
    throw new RoomsRequestError('Request body must be a JSON object')
  }
  if (raw.forceAfterDeadline !== undefined && typeof raw.forceAfterDeadline !== 'boolean') {
    throw new RoomsRequestError('forceAfterDeadline must be a boolean')
  }
  const idempotencyKey =
    raw.idempotencyKey === undefined
      ? undefined
      : asNonEmptyString(raw.idempotencyKey, 'idempotencyKey', 128)
  return {
    forceAfterDeadline: raw.forceAfterDeadline,
    idempotencyKey,
  }
}

export function validateRecordDecisionRequest(raw: unknown): ParsedRecordDecisionRequest {
  if (!isRecord(raw)) {
    throw new RoomsRequestError('Request body must be a JSON object')
  }
  if (raw.prVoteAuthority === true) {
    throw new RoomsPolicyError('Meetings can never issue PR approval vote authority')
  }
  const rawOutcome = raw.outcome
  const explicitDeadlock = raw.escalateDeadlock === true || raw.deadlock === true || rawOutcome === 'deadlock'

  if (!explicitDeadlock) {
    if (typeof rawOutcome !== 'string' || !VALID_DECISION_OUTCOMES.has(rawOutcome as RecordDecisionRequest['outcome'])) {
      throw new RoomsRequestError('outcome must be accept, revise, defer, or decline')
    }
  } else if (
    rawOutcome !== undefined &&
    rawOutcome !== 'deadlock' &&
    !VALID_DECISION_OUTCOMES.has(rawOutcome as RecordDecisionRequest['outcome'])
  ) {
    throw new RoomsRequestError('outcome is invalid')
  }

  const outcome: RecordDecisionRequest['outcome'] =
    rawOutcome === 'deadlock' || rawOutcome === undefined
      ? 'defer'
      : (rawOutcome as RecordDecisionRequest['outcome'])

  const dissent = Array.isArray(raw.dissent)
    ? raw.dissent.map((entry, idx) => asNonEmptyString(entry, `dissent[${idx}]`, 512))
    : raw.dissent === undefined
      ? []
      : (() => {
          throw new RoomsRequestError('dissent must be an array of strings')
        })()

  const actionItems = Array.isArray(raw.actionItems)
    ? raw.actionItems.map((entry, idx) => {
        if (!isRecord(entry)) {
          throw new RoomsRequestError(`actionItems[${idx}] must be an object`)
        }
        return {
          owner: asNonEmptyString(entry.owner, `actionItems[${idx}].owner`, 128),
          summary: asNonEmptyString(entry.summary, `actionItems[${idx}].summary`, 512),
          dueCondition: asNonEmptyString(
            entry.dueCondition,
            `actionItems[${idx}].dueCondition`,
            240,
          ),
        }
      })
    : raw.actionItems === undefined
      ? []
      : (() => {
          throw new RoomsRequestError('actionItems must be an array')
        })()

  const issueTitle =
    raw.issueTitle === undefined ? undefined : asNonEmptyString(raw.issueTitle, 'issueTitle', 240)
  const issueSummary =
    raw.issueSummary === undefined
      ? undefined
      : asNonEmptyString(raw.issueSummary, 'issueSummary', 512)

  return {
    outcome,
    rationale: asNonEmptyString(raw.rationale, 'rationale', 512),
    dissent,
    revisitTrigger: asOptionalString(raw.revisitTrigger, 'revisitTrigger', 240),
    actionItems,
    issueTitle,
    issueSummary,
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey', 128),
    escalateDeadlock: explicitDeadlock || undefined,
  }
}

export function validateSubmitDemoFeedbackRequest(raw: unknown): SubmitDemoFeedbackRequest {
  if (!isRecord(raw)) {
    throw new RoomsRequestError('Request body must be a JSON object')
  }
  const kind = asNonEmptyString(raw.kind, 'kind', 32) as DemoFeedbackKind
  if (!VALID_DEMO_FEEDBACK_KINDS.has(kind)) {
    throw new RoomsRequestError(
      'kind must be blocker, task, follow_up, declined, or scope_change',
    )
  }
  return {
    authorId: identifier(raw.authorId, 'authorId'),
    role: asNonEmptyString(raw.role, 'role', 64),
    kind,
    summary: asNonEmptyString(raw.summary, 'summary', 512),
    evidence: validateEvidenceLinks(raw.evidence, 'evidence'),
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey', 128),
  }
}
