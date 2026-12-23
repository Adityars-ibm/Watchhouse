import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import {
  DEFAULT_RETENTION_DAYS,
  DEFAULT_REVIEW_APPROVAL_POLICY,
  GENESIS_PREV_HASH,
  GOVERNANCE_SCHEMA_VERSION,
  type CriticalGovernanceIncident,
  type GovernanceControlKind,
  type GovernanceControlRecord,
  type GovernanceControlRequest,
  type GovernanceControlStatus,
  type GovernanceControlTargetKind,
  type GovernanceExportReceipt,
  type GovernanceSnapshot,
  type GovernanceTimelineEntry,
  type GovernanceVerificationStatus,
  type LedgerActor,
  type LedgerChainVerification,
  type LedgerCorrection,
  type LedgerCorrectionInput,
  type LedgerEvent,
  type LedgerEventAppendInput,
  type LedgerEventType,
  type LedgerEvidenceRef,
  type LedgerGapMarker,
  type LedgerRetentionPolicy,
  type LedgerRetentionSweepResult,
  type LedgerResult,
  type LedgerSource,
  type LedgerTimelineQuery,
  type ReviewApprovalPolicy,
  type GovernanceLedgerStore,
  type ViewerGrant,
  type ViewerGrantCreateRequest,
  type ViewerGrantIssueResponse,
  type ViewerGrantRevokeRequest,
  type ViewerGrantScope,
  type ViewerGrantStatus,
} from '../../contracts/governance-v1.ts'

// ---------------------------------------------------------------------------
// Error types (mapped cleanly to HTTP status codes in routes.ts)
// ---------------------------------------------------------------------------

export class GovernanceRequestError extends Error {
  readonly statusCode = 400
  readonly code = 'invalid_request'
  constructor(message: string) {
    super(message)
    this.name = 'GovernanceRequestError'
  }
}

export class GovernanceUnauthorizedError extends Error {
  readonly statusCode = 401
  readonly code = 'unauthorized'
  constructor(message = 'unauthorized') {
    super(message)
    this.name = 'GovernanceUnauthorizedError'
  }
}

export class GovernanceForbiddenError extends Error {
  readonly statusCode = 403
  readonly code = 'forbidden'
  constructor(message = 'forbidden') {
    super(message)
    this.name = 'GovernanceForbiddenError'
  }
}

export class GovernanceNotFoundError extends Error {
  readonly statusCode = 404
  readonly code = 'not_found'
  constructor(message = 'not_found') {
    super(message)
    this.name = 'GovernanceNotFoundError'
  }
}

export class GovernanceConflictError extends Error {
  readonly statusCode = 409
  readonly code = 'conflict'
  constructor(message: string) {
    super(message)
    this.name = 'GovernanceConflictError'
  }
}

export class GovernancePolicyError extends Error {
  readonly statusCode = 422
  readonly code = 'policy_violation'
  constructor(message: string) {
    super(message)
    this.name = 'GovernancePolicyError'
  }
}

export class GovernanceUnavailableError extends Error {
  readonly statusCode = 503
  readonly code = 'unavailable'
  constructor(message = 'unavailable') {
    super(message)
    this.name = 'GovernanceUnavailableError'
  }
}

// ---------------------------------------------------------------------------
// Constants & validation sets
// ---------------------------------------------------------------------------

const VALID_VIEWER_SCOPES = new Set<ViewerGrantScope>([
  'timeline:read',
  'audit:read',
  'controls:read',
  'export:read',
])

const VALID_CONTROL_KINDS = new Set<GovernanceControlKind>([
  'approve',
  'freeze',
  'unfreeze',
  'revoke',
  'rollback',
  'pause',
  'resume',
])

const VALID_CONTROL_TARGET_KINDS = new Set<GovernanceControlTargetKind>([
  'project',
  'run',
  'binding',
  'grant',
  'pr',
  'trace',
  'inbox_request',
])

const HIGH_RISK_CONTROL_KINDS = new Set<GovernanceControlKind>([
  'approve',
  'freeze',
  'unfreeze',
  'revoke',
  'rollback',
])

const MIN_RETENTION_DAYS = 1
const MAX_RETENTION_DAYS = 36_500

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}/gi,
  /\bghp_[A-Za-z0-9]{10,}/gi,
  /\bgho_[A-Za-z0-9]{10,}/gi,
  /\bgithub_pat_[A-Za-z0-9_]{10,}/gi,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/gi,
  /\bAIza[0-9A-Za-z_-]{10,}/g,
  /\bwhv_live_[A-Za-z0-9_-]{12,}/g,
  /\bBearer\s+\S+/gi,
  /-----BEGIN\s+[A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END\s+[A-Z ]*PRIVATE KEY-----|$)/gi,
]

const SENSITIVE_FIELD_NAMES = new Set<string>([
  'password',
  'passwd',
  'pwd',
  'secret',
  'secrets',
  'clientsecret',
  'sharedsecret',
  'webhooksecret',
  'apikey',
  'apikeys',
  'token',
  'tokens',
  'accesstoken',
  'refreshtoken',
  'authtoken',
  'bearertoken',
  'sessiontoken',
  'viewertoken',
  'plaintexttoken',
  'tokenhash',
  'idtoken',
  'csrftoken',
  'authorization',
  'authheader',
  'cookie',
  'setcookie',
  'credential',
  'credentials',
  'privatekey',
  'signingkey',
  'sshkey',
  'prompt',
  'prompts',
  'rawprompt',
  'rawprompts',
  'systemprompt',
  'userprompt',
  'developerprompt',
  'fullprompt',
  'prompttext',
  'promptbody',
  'reasoning',
  'privatereasoning',
  'internalreasoning',
  'rawreasoning',
  'chainofthought',
  'thoughtprocess',
  'thought',
  'thoughts',
  'thinking',
  'scratchpad',
  'privatenote',
  'privatenotes',
  'internalnote',
  'internalnotes',
  'hiddennote',
  'hiddennotes',
  'notebody',
  'notecontent',
  'privatebody',
  'rawbody',
  'rawcontent',
  'rawtext',
  'finaltext',
  'rawoutput',
  'rawinput',
  'submissioncontent',
])

const BLIND_MASKED_SUMMARY = 'Blind round-1 submission recorded (content hidden until reveal).'
const BLIND_MASKED_LABEL = 'Hidden until reveal'
const BLIND_SAFE_PAYLOAD_KEYS = new Set<string>([
  'roomId',
  'room_id',
  'round',
  'phase',
  'participantId',
  'role',
  'isChallenger',
  'submitted',
  'submittedAt',
  'blindMasked',
  'revealed',
])

// ---------------------------------------------------------------------------
// Auth & store interfaces
// ---------------------------------------------------------------------------

export type GovernanceAuthContext =
  | { kind: 'owner'; ownerId: string }
  | { kind: 'viewer'; grant: ViewerGrant }

export type StoredViewerGrant = ViewerGrant & {
  tokenHash: string
  idempotencyKey?: string
}

export interface ViewerGrantStore {
  insert(record: StoredViewerGrant): StoredViewerGrant
  getById(grantId: string): StoredViewerGrant | null
  getByTokenHash(tokenHash: string): StoredViewerGrant | null
  findByIdempotencyKey(projectId: string, idempotencyKey: string): StoredViewerGrant | null
  listByProject(projectId: string): StoredViewerGrant[]
  updateStatus(
    grantId: string,
    patch: {
      status: ViewerGrantStatus
      revokedAt?: string | null
      revokedBy?: string | null
      revokeReason?: string | null
      lastUsedAt?: string | null
    },
  ): StoredViewerGrant | null
}

export interface GovernanceControlStore {
  insert(record: GovernanceControlRecord, idempotencyKey: string): GovernanceControlRecord
  findByIdempotencyKey(projectId: string, idempotencyKey: string): GovernanceControlRecord | null
  listByProject(projectId: string): GovernanceControlRecord[]
}

export interface GovernanceExportStore {
  insert(receipt: GovernanceExportReceipt): GovernanceExportReceipt
  listByProject(projectId: string): GovernanceExportReceipt[]
}

export type GovernanceControlAdapterResult = {
  status: GovernanceControlStatus
  verificationStatus: GovernanceVerificationStatus
  evidenceRefs?: LedgerEvidenceRef[]
  detail?: string
}

export type GovernanceControlAdapter = (
  request: GovernanceControlRequest,
  actor: LedgerActor,
) => Promise<GovernanceControlAdapterResult> | GovernanceControlAdapterResult

export type GovernanceControlAdapters = Partial<
  Record<GovernanceControlKind, GovernanceControlAdapter>
>

export type GovernanceServiceOptions = {
  ledgerStore: GovernanceLedgerStore
  grantStore?: ViewerGrantStore
  controlStore?: GovernanceControlStore
  exportStore?: GovernanceExportStore
  controlAdapters?: GovernanceControlAdapters
  isRoomRevealed?: (projectId: string, roomId: string) => boolean
  evaluationCountProvider?: (projectId: string) => number
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean
  clock?: () => number
}

// ---------------------------------------------------------------------------
// Sanitization & redaction helpers
// ---------------------------------------------------------------------------

export function isSensitiveFieldName(key: string): boolean {
  const norm = key.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!norm) return false
  if (SENSITIVE_FIELD_NAMES.has(norm)) return true
  if (
    norm.endsWith('password') ||
    norm.endsWith('secret') ||
    norm.endsWith('apikey') ||
    norm.endsWith('privatekey') ||
    norm.endsWith('accesstoken') ||
    norm.endsWith('refreshtoken') ||
    norm.endsWith('authtoken') ||
    norm.endsWith('bearertoken') ||
    norm.endsWith('viewertoken') ||
    norm.endsWith('rawprompt') ||
    norm.endsWith('systemprompt') ||
    norm.endsWith('privatereasoning') ||
    norm.endsWith('privatenote') ||
    norm.endsWith('privatenotes') ||
    norm.endsWith('notebody') ||
    norm.endsWith('notecontent') ||
    norm.endsWith('rawbody') ||
    norm.endsWith('rawcontent') ||
    norm.endsWith('rawtext') ||
    norm.endsWith('finaltext') ||
    norm.endsWith('rawoutput') ||
    norm.endsWith('rawinput') ||
    norm.endsWith('submissioncontent')
  ) {
    return true
  }
  return false
}

export function containsSecretPattern(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0
    return pattern.test(text)
  })
}

export function redactSensitiveText(input: string, maxLength = 500): {
  text: string
  redacted: boolean
} {
  let text = input.replace(CONTROL_CHAR_RE, ' ').trim()
  let redacted = false
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0
    if (pattern.test(text)) {
      redacted = true
      pattern.lastIndex = 0
      text = text.replace(pattern, '[REDACTED]')
    }
  }
  if (text.length > maxLength) {
    text = text.slice(0, maxLength)
  }
  return { text, redacted }
}

function redactValue(
  value: unknown,
  path: string,
  redactedFields: Set<string>,
  depth = 0,
): unknown {
  if (depth > 8) return '[TRUNCATED]'
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    const res = redactSensitiveText(value, 1000)
    if (res.redacted) redactedFields.add(path)
    return res.text
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    return value.map((item, idx) => redactValue(item, `${path}[${idx}]`, redactedFields, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const childPath = path ? `${path}.${k}` : k
      if (isSensitiveFieldName(k)) {
        redactedFields.add(childPath)
        continue
      }
      out[k] = redactValue(v, childPath, redactedFields, depth + 1)
    }
    return out
  }
  return String(value)
}

export function sanitizeRecord(
  record: Record<string, unknown> | null | undefined,
  prefix = 'payload',
): {
  sanitized: Record<string, unknown> | null
  redactedFields: string[]
} {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { sanitized: null, redactedFields: [] }
  }
  const redactedFields = new Set<string>()
  const sanitized = redactValue(record, prefix, redactedFields, 0) as Record<string, unknown>
  return { sanitized, redactedFields: [...redactedFields] }
}

function sanitizeEvidenceRefs(refs: LedgerEvidenceRef[] | undefined): LedgerEvidenceRef[] {
  if (!Array.isArray(refs)) return []
  return refs
    .filter((ref) => ref && typeof ref.kind === 'string' && typeof ref.id === 'string')
    .map((ref) => {
      const safe: LedgerEvidenceRef = {
        kind: redactSensitiveText(ref.kind, 64).text,
        id: redactSensitiveText(ref.id, 128).text,
      }
      if (ref.label !== undefined) {
        safe.label = redactSensitiveText(String(ref.label), 160).text
      }
      if (ref.digest !== undefined) {
        safe.digest = ref.digest === null ? null : redactSensitiveText(String(ref.digest), 160).text
      }
      if (ref.uri !== undefined) {
        safe.uri = ref.uri === null ? null : redactSensitiveText(String(ref.uri), 320).text
      }
      return safe
    })
}

function safeId(value: string, field: string): string {
  const trimmed = value.trim()
  if (!trimmed || !SAFE_ID_RE.test(trimmed)) {
    throw new GovernanceRequestError(`${field} contains invalid characters`)
  }
  return trimmed
}

function nonEmptyString(value: unknown, field: string, maxLength = 500): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new GovernanceRequestError(`${field} must be a non-empty string`)
  }
  return redactSensitiveText(value, maxLength).text
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function constantTimeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, Buffer.alloc(bufA.length))
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

function stripGrantSecrets(stored: StoredViewerGrant): ViewerGrant {
  return {
    id: stored.id,
    projectId: stored.projectId,
    label: stored.label,
    tokenPrefix: stored.tokenPrefix,
    scopes: [...stored.scopes],
    status: stored.status,
    issuedBy: stored.issuedBy,
    issuedAt: stored.issuedAt,
    expiresAt: stored.expiresAt,
    revokedAt: stored.revokedAt,
    revokedBy: stored.revokedBy,
    revokeReason: stored.revokeReason,
    lastUsedAt: stored.lastUsedAt,
  }
}

function extractRoomId(event: LedgerEvent): string | null {
  const payload = event.payload
  if (payload) {
    if (typeof payload.roomId === 'string' && payload.roomId.trim()) return payload.roomId.trim()
    if (typeof payload.room_id === 'string' && payload.room_id.trim()) return payload.room_id.trim()
  }
  for (const ref of event.evidenceRefs) {
    if (ref.kind === 'room' && ref.id.trim()) return ref.id.trim()
  }
  return null
}

function isRoomRevealEvent(event: LedgerEvent): boolean {
  if (event.source !== 'rooms') return false
  const action = event.action.toLowerCase()
  if (action.includes('reveal')) return true
  const phase = typeof event.payload?.phase === 'string' ? event.payload.phase.toLowerCase() : ''
  return phase === 'revealed_round_1' || phase === 'rebuttal_round_2' || phase === 'decided'
}

export function isEventBlindMasked(
  event: LedgerEvent,
  revealedRoomIds: ReadonlySet<string>,
  isRoomRevealed?: (projectId: string, roomId: string) => boolean,
): boolean {
  const payload = event.payload
  const roomId = extractRoomId(event)

  // Already revealed via callback or subsequent reveal event in ledger
  const revealed =
    (roomId !== null && revealedRoomIds.has(roomId)) ||
    (roomId !== null && isRoomRevealed ? isRoomRevealed(event.projectId, roomId) : false)
  if (revealed) return false

  if (payload) {
    if (payload.revealed === true) return false
    if (payload.blindMasked === true) return true
    if (payload.phase === 'blind_round_1' && !isRoomRevealEvent(event)) return true
    if (payload.blindSubmission === true && payload.revealed !== true) return true
    if (payload.blind === true && payload.revealed !== true) return true
  }

  if (event.source === 'rooms') {
    const action = event.action.toLowerCase()
    if (
      (action.includes('blind') || action.includes('position.submit')) &&
      !action.includes('reveal') &&
      payload?.revealed !== true &&
      payload?.phase !== 'revealed_round_1' &&
      payload?.phase !== 'rebuttal_round_2' &&
      payload?.phase !== 'decided'
    ) {
      // Only mask when round 1 or unspecified blind phase
      const round = payload?.round
      if (round === undefined || round === 1 || action.includes('blind')) {
        return true
      }
    }
  }

  return false
}

export function sanitizeAndMaskEvent(
  event: LedgerEvent,
  revealedRoomIds: ReadonlySet<string>,
  isRoomRevealed?: (projectId: string, roomId: string) => boolean,
): { event: LedgerEvent; blindMasked: boolean } {
  const masked = isEventBlindMasked(event, revealedRoomIds, isRoomRevealed)
  const redactedSet = new Set<string>(event.redactedFields ?? [])

  if (event.isTombstoned) {
    return {
      blindMasked: false,
      event: {
        ...event,
        statedRationale: null,
        payload: null,
        evidenceRefs: sanitizeEvidenceRefs(event.evidenceRefs),
        redactedFields: [...redactedSet],
      },
    }
  }

  const actorIdRes = redactSensitiveText(event.actor.actorId, 200)
  if (actorIdRes.redacted) redactedSet.add('actor.actorId')
  const actorDisplayRes =
    event.actor.displayName !== undefined && event.actor.displayName !== null
      ? redactSensitiveText(event.actor.displayName, 200)
      : null
  if (actorDisplayRes?.redacted) redactedSet.add('actor.displayName')
  const safeActor: LedgerActor = {
    actorId: actorIdRes.text,
    actorKind: event.actor.actorKind,
    ...(actorDisplayRes !== null ? { displayName: actorDisplayRes.text } : {}),
  }

  if (masked) {
    const safePayload: Record<string, unknown> = { blindMasked: true }
    if (event.payload) {
      for (const [k, v] of Object.entries(event.payload)) {
        if (BLIND_SAFE_PAYLOAD_KEYS.has(k)) {
          safePayload[k] = v
        } else {
          redactedSet.add(`payload.${k}`)
        }
      }
    }
    const safeRefs: LedgerEvidenceRef[] = event.evidenceRefs.map((ref) => ({
      kind: ref.kind,
      id: ref.id,
      label: ref.kind === 'room' ? ref.label : BLIND_MASKED_LABEL,
      digest: null,
      uri: null,
    }))
    return {
      blindMasked: true,
      event: {
        ...event,
        actor: safeActor,
        summary: BLIND_MASKED_SUMMARY,
        statedRationale: null,
        evidenceRefs: safeRefs,
        payload: safePayload,
        redactedFields: [...redactedSet],
      },
    }
  }

  const summaryRes = redactSensitiveText(event.summary, 600)
  if (summaryRes.redacted) redactedSet.add('summary')
  let statedRationale: string | null = event.statedRationale
  if (statedRationale !== null) {
    const ratRes = redactSensitiveText(statedRationale, 600)
    if (ratRes.redacted) redactedSet.add('statedRationale')
    statedRationale = ratRes.text
  }
  const payloadRes = sanitizeRecord(event.payload, 'payload')
  for (const field of payloadRes.redactedFields) redactedSet.add(field)

  return {
    blindMasked: false,
    event: {
      ...event,
      actor: safeActor,
      summary: summaryRes.text,
      statedRationale,
      evidenceRefs: sanitizeEvidenceRefs(event.evidenceRefs),
      payload: payloadRes.sanitized,
      redactedFields: [...redactedSet],
    },
  }
}

function sanitizeCorrection(correction: LedgerCorrection): LedgerCorrection {
  const reasonRes = redactSensitiveText(correction.reason, 500)
  const fieldsRes = sanitizeRecord(correction.correctedFields, 'correctedFields')
  return {
    ...correction,
    reason: reasonRes.text,
    correctedFields: fieldsRes.sanitized ?? {},
    evidenceRefs: sanitizeEvidenceRefs(correction.evidenceRefs),
  }
}

function mapControlKindToEventType(kind: GovernanceControlKind): LedgerEventType {
  if (kind === 'approve') return 'approval'
  return 'human_intervention'
}

// ---------------------------------------------------------------------------
// Default in-memory stores (used when SQLite adapters are not supplied)
// ---------------------------------------------------------------------------

export function createInMemoryViewerGrantStore(): ViewerGrantStore {
  const byId = new Map<string, StoredViewerGrant>()
  const byHash = new Map<string, string>()

  return {
    insert(record) {
      const copy: StoredViewerGrant = { ...record, scopes: [...record.scopes] }
      byId.set(copy.id, copy)
      byHash.set(copy.tokenHash, copy.id)
      return { ...copy, scopes: [...copy.scopes] }
    },
    getById(grantId) {
      const found = byId.get(grantId)
      return found ? { ...found, scopes: [...found.scopes] } : null
    },
    getByTokenHash(tokenHash) {
      const id = byHash.get(tokenHash)
      if (!id) return null
      const found = byId.get(id)
      return found ? { ...found, scopes: [...found.scopes] } : null
    },
    findByIdempotencyKey(projectId, idempotencyKey) {
      for (const record of byId.values()) {
        if (record.projectId === projectId && record.idempotencyKey === idempotencyKey) {
          return { ...record, scopes: [...record.scopes] }
        }
      }
      return null
    },
    listByProject(projectId) {
      return [...byId.values()]
        .filter((g) => g.projectId === projectId)
        .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt) || a.id.localeCompare(b.id))
        .map((g) => ({ ...g, scopes: [...g.scopes] }))
    },
    updateStatus(grantId, patch) {
      const existing = byId.get(grantId)
      if (!existing) return null
      const updated: StoredViewerGrant = {
        ...existing,
        status: patch.status,
        revokedAt: patch.revokedAt !== undefined ? patch.revokedAt : existing.revokedAt,
        revokedBy: patch.revokedBy !== undefined ? patch.revokedBy : existing.revokedBy,
        revokeReason:
          patch.revokeReason !== undefined ? patch.revokeReason : existing.revokeReason,
        lastUsedAt: patch.lastUsedAt !== undefined ? patch.lastUsedAt : existing.lastUsedAt,
      }
      byId.set(grantId, updated)
      return { ...updated, scopes: [...updated.scopes] }
    },
  }
}

export function createInMemoryGovernanceControlStore(): GovernanceControlStore {
  const records: Array<{ record: GovernanceControlRecord; idempotencyKey: string }> = []

  return {
    insert(record, idempotencyKey) {
      const copy: GovernanceControlRecord = { ...record, actor: { ...record.actor } }
      records.push({ record: copy, idempotencyKey })
      return { ...copy, actor: { ...copy.actor } }
    },
    findByIdempotencyKey(projectId, idempotencyKey) {
      const found = records.find(
        (entry) =>
          entry.record.projectId === projectId && entry.idempotencyKey === idempotencyKey,
      )
      return found ? { ...found.record, actor: { ...found.record.actor } } : null
    },
    listByProject(projectId) {
      return records
        .filter((entry) => entry.record.projectId === projectId)
        .map((entry) => ({ ...entry.record, actor: { ...entry.record.actor } }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
    },
  }
}

export function createInMemoryGovernanceExportStore(): GovernanceExportStore {
  const receipts: GovernanceExportReceipt[] = []

  return {
    insert(receipt) {
      const copy: GovernanceExportReceipt = {
        ...receipt,
        generatedBy: { ...receipt.generatedBy },
      }
      receipts.push(copy)
      return { ...copy, generatedBy: { ...copy.generatedBy } }
    },
    listByProject(projectId) {
      return receipts
        .filter((r) => r.projectId === projectId)
        .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt) || a.exportId.localeCompare(b.exportId))
        .map((r) => ({ ...r, generatedBy: { ...r.generatedBy } }))
    },
  }
}

// ---------------------------------------------------------------------------
// Minimal in-memory GovernanceLedgerStore (handy for tests & standalone dev)
// ---------------------------------------------------------------------------

export function createInMemoryLedgerStore(clock: () => number = Date.now): GovernanceLedgerStore {
  const eventsByProject = new Map<string, LedgerEvent[]>()
  const correctionsByProject = new Map<string, LedgerCorrection[]>()
  const retentionByProject = new Map<string, LedgerRetentionPolicy>()

  function getEvents(projectId: string): LedgerEvent[] {
    let list = eventsByProject.get(projectId)
    if (!list) {
      list = []
      eventsByProject.set(projectId, list)
    }
    return list
  }

  function getCorrections(projectId: string): LedgerCorrection[] {
    let list = correctionsByProject.get(projectId)
    if (!list) {
      list = []
      correctionsByProject.set(projectId, list)
    }
    return list
  }

  function computeEventHash(event: Omit<LedgerEvent, 'eventHash'>): string {
    const canonical = JSON.stringify({
      projectId: event.projectId,
      sequence: event.sequence,
      prevHash: event.prevHash,
      idempotencyKey: event.idempotencyKey,
      timestamp: event.timestamp,
      actor: event.actor,
      correlationId: event.correlationId,
      source: event.source,
      action: event.action,
      eventType: event.eventType,
      result: event.result,
      highRisk: event.highRisk,
    })
    return createHash('sha256').update(canonical, 'utf8').digest('hex')
  }

  return {
    appendEvent(input) {
      const list = getEvents(input.projectId)
      const dup = list.find((e) => e.idempotencyKey === input.idempotencyKey)
      if (dup) return { ...dup }

      const sequence = list.length + 1
      const prevHash = list.length === 0 ? GENESIS_PREV_HASH : list[list.length - 1].eventHash
      const redactedFields = new Set<string>()
      const summaryRes = redactSensitiveText(input.summary, 600)
      if (summaryRes.redacted) redactedFields.add('summary')
      let statedRationale: string | null = input.statedRationale ?? null
      if (statedRationale !== null) {
        const ratRes = redactSensitiveText(statedRationale, 600)
        if (ratRes.redacted) redactedFields.add('statedRationale')
        statedRationale = ratRes.text
      }
      const payloadRes = sanitizeRecord(input.payload, 'payload')
      for (const f of payloadRes.redactedFields) redactedFields.add(f)

      const gap: LedgerGapMarker | null =
        input.gap ??
        (redactedFields.size > 0
          ? {
              code: 'redacted_secret',
              field: [...redactedFields][0],
              message: 'Sensitive value removed prior to ledger write.',
            }
          : null)

      const base: Omit<LedgerEvent, 'eventHash'> = {
        id: `evt-${input.projectId}-${String(sequence).padStart(4, '0')}`,
        projectId: input.projectId,
        sequence,
        prevHash,
        idempotencyKey: input.idempotencyKey,
        timestamp: input.timestamp ?? new Date(clock()).toISOString(),
        actor: { ...input.actor },
        correlationId: input.correlationId ?? null,
        source: input.source,
        action: input.action,
        eventType: input.eventType,
        summary: summaryRes.text,
        statedRationale,
        result: input.result,
        evidenceRefs: sanitizeEvidenceRefs(input.evidenceRefs),
        highRisk: Boolean(input.highRisk),
        gap,
        isTombstoned: false,
        tombstonedAt: null,
        pinnedVersions: input.pinnedVersions ? { ...input.pinnedVersions } : {},
        payload: payloadRes.sanitized,
        redactedFields: [...redactedFields],
      }
      const record: LedgerEvent = { ...base, eventHash: computeEventHash(base) }
      list.push(record)
      return { ...record }
    },
    appendCorrection(input) {
      const target = getEvents(input.projectId).find((e) => e.id === input.eventId)
      if (!target) {
        throw new GovernanceNotFoundError('Event not found')
      }
      const list = getCorrections(input.projectId)
      const dup = list.find((c) => c.idempotencyKey === input.idempotencyKey)
      if (dup) return { ...dup }
      const record: LedgerCorrection = {
        id: `lcorr-${input.projectId}-${String(list.length + 1).padStart(4, '0')}`,
        projectId: input.projectId,
        eventId: input.eventId,
        idempotencyKey: input.idempotencyKey,
        timestamp: input.timestamp ?? new Date(clock()).toISOString(),
        actor: { ...input.actor },
        reason: redactSensitiveText(input.reason, 500).text,
        correctedFields: sanitizeRecord(input.correctedFields, 'correctedFields').sanitized ?? {},
        evidenceRefs: sanitizeEvidenceRefs(input.evidenceRefs),
      }
      list.push(record)
      return { ...record }
    },
    getEvent(projectId, eventId) {
      const found = getEvents(projectId).find((e) => e.id === eventId)
      return found ? { ...found } : null
    },
    listEvents(query) {
      return getEvents(query.projectId).map((e) => ({ ...e }))
    },
    listCorrections(projectId, eventId) {
      return getCorrections(projectId)
        .filter((c) => (eventId ? c.eventId === eventId : true))
        .map((c) => ({ ...c }))
    },
    verifyChain(projectId) {
      const list = getEvents(projectId)
      let prevHash = GENESIS_PREV_HASH as string
      let tombstonedCount = 0
      for (let i = 0; i < list.length; i += 1) {
        const event = list[i]
        if (event.isTombstoned) tombstonedCount += 1
        const expectedSeq = i + 1
        if (event.sequence !== expectedSeq) {
          return {
            projectId,
            valid: false,
            checkedCount: i + 1,
            firstSequence: list[0]?.sequence ?? null,
            lastSequence: list[list.length - 1]?.sequence ?? null,
            headHash: list[list.length - 1]?.eventHash ?? null,
            tombstonedCount,
            brokenAtSequence: event.sequence,
            failureReason: `Sequence mismatch: expected ${expectedSeq}, got ${event.sequence}`,
            verifiedAt: new Date(clock()).toISOString(),
          }
        }
        if (event.prevHash !== prevHash) {
          return {
            projectId,
            valid: false,
            checkedCount: i + 1,
            firstSequence: list[0]?.sequence ?? null,
            lastSequence: list[list.length - 1]?.sequence ?? null,
            headHash: list[list.length - 1]?.eventHash ?? null,
            tombstonedCount,
            brokenAtSequence: event.sequence,
            failureReason: 'prevHash mismatch',
            verifiedAt: new Date(clock()).toISOString(),
          }
        }
        const { eventHash, ...rest } = event
        if (computeEventHash(rest) !== eventHash) {
          return {
            projectId,
            valid: false,
            checkedCount: i + 1,
            firstSequence: list[0]?.sequence ?? null,
            lastSequence: list[list.length - 1]?.sequence ?? null,
            headHash: list[list.length - 1]?.eventHash ?? null,
            tombstonedCount,
            brokenAtSequence: event.sequence,
            failureReason: 'eventHash mismatch',
            verifiedAt: new Date(clock()).toISOString(),
          }
        }
        prevHash = event.eventHash
      }
      return {
        projectId,
        valid: true,
        checkedCount: list.length,
        firstSequence: list.length > 0 ? list[0].sequence : null,
        lastSequence: list.length > 0 ? list[list.length - 1].sequence : null,
        headHash: list.length > 0 ? list[list.length - 1].eventHash : null,
        tombstonedCount,
        brokenAtSequence: null,
        failureReason: null,
        verifiedAt: new Date(clock()).toISOString(),
      }
    },
    getRetentionPolicy(projectId) {
      let policy = retentionByProject.get(projectId)
      if (!policy) {
        policy = {
          projectId,
          retentionDays: DEFAULT_RETENTION_DAYS,
          updatedBy: 'system',
          updatedAt: new Date(clock()).toISOString(),
          lastPrunedAt: null,
          tombstonedEventCount: getEvents(projectId).filter((e) => e.isTombstoned).length,
        }
        retentionByProject.set(projectId, policy)
      }
      return { ...policy }
    },
    setRetentionPolicy(projectId, retentionDays, updatedBy, nowIso) {
      const current = this.getRetentionPolicy(projectId)
      const updated: LedgerRetentionPolicy = {
        ...current,
        retentionDays,
        updatedBy,
        updatedAt: nowIso ?? new Date(clock()).toISOString(),
      }
      retentionByProject.set(projectId, updated)
      return { ...updated }
    },
    applyRetentionSweep(projectId, nowIso) {
      const sweptAt = nowIso ?? new Date(clock()).toISOString()
      const policy = this.getRetentionPolicy(projectId)
      const cutoffMs = Date.parse(sweptAt) - policy.retentionDays * 86_400_000
      const cutoffTimestamp = new Date(cutoffMs).toISOString()
      const list = getEvents(projectId)
      let newlyTombstoned = 0
      for (let i = 0; i < list.length; i += 1) {
        const event = list[i]
        if (!event.isTombstoned && Date.parse(event.timestamp) < cutoffMs) {
          list[i] = {
            ...event,
            isTombstoned: true,
            tombstonedAt: sweptAt,
            payload: null,
            statedRationale: null,
            summary: '[Tombstoned under retention policy]',
            gap: {
              code: 'retention_tombstone',
              field: 'payload',
              message: `Payload redacted per ${policy.retentionDays}-day retention policy.`,
            },
          }
          newlyTombstoned += 1
        }
      }
      const totalTombstoned = list.filter((e) => e.isTombstoned).length
      retentionByProject.set(projectId, {
        ...policy,
        lastPrunedAt: sweptAt,
        tombstonedEventCount: totalTombstoned,
      })
      const verified = this.verifyChain(projectId)
      return {
        projectId,
        cutoffTimestamp,
        tombstonedCount: newlyTombstoned,
        verifiedAfterSweep: verified.valid,
        sweptAt,
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Header extraction helper for viewer tokens (never query string!)
// ---------------------------------------------------------------------------

function getSingleHeader(req: IncomingMessage, name: string): string | null | undefined {
  const raw = req.headers[name]
  if (raw === undefined) return undefined
  if (Array.isArray(raw)) return raw.length === 1 ? raw[0] : null
  return raw
}

export function extractViewerTokenFromRequest(req: IncomingMessage): {
  present: boolean
  token: string | null
} {
  const customHeader = getSingleHeader(req, 'x-watchhouse-viewer-token')
  if (customHeader !== undefined) {
    const trimmed = customHeader ? customHeader.trim() : ''
    return { present: true, token: trimmed.length > 0 ? trimmed : null }
  }
  const authHeader = getSingleHeader(req, 'authorization')
  if (authHeader !== undefined) {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return { present: true, token: null }
    }
    const token = authHeader.slice('Bearer '.length).trim()
    return { present: true, token: token.length > 0 ? token : null }
  }
  return { present: false, token: null }
}

// ---------------------------------------------------------------------------
// Governance domain service
// ---------------------------------------------------------------------------

export function createGovernanceService(options: GovernanceServiceOptions) {
  const {
    ledgerStore,
    grantStore = createInMemoryViewerGrantStore(),
    controlStore = createInMemoryGovernanceControlStore(),
    exportStore = createInMemoryGovernanceExportStore(),
    controlAdapters = {},
    isRoomRevealed,
    evaluationCountProvider,
    isOwnerAuthorizedForProject,
    clock = Date.now,
  } = options

  function assertOwnerAuthorized(ownerId: string, projectId: string): void {
    if (isOwnerAuthorizedForProject && !isOwnerAuthorizedForProject(ownerId, projectId)) {
      throw new GovernanceForbiddenError('forbidden')
    }
  }

  function nowIso(): string {
    return new Date(clock()).toISOString()
  }

  function collectRevealedRoomIds(projectId: string): Set<string> {
    const all = ledgerStore.listEvents({ projectId, includeTombstoned: true })
    const revealed = new Set<string>()
    for (const event of all) {
      if (isRoomRevealEvent(event)) {
        const roomId = extractRoomId(event)
        if (roomId) revealed.add(roomId)
      }
    }
    return revealed
  }

  function matchesQuery(entry: GovernanceTimelineEntry, query: LedgerTimelineQuery): boolean {
    const { event } = entry
    if (query.includeTombstoned === false && event.isTombstoned) return false
    if (query.source && event.source !== query.source) return false
    if (query.eventType && event.eventType !== query.eventType) return false
    if (query.result && event.result !== query.result) return false
    if (query.actorKind && event.actor.actorKind !== query.actorKind) return false
    if (query.correlationId && event.correlationId !== query.correlationId) return false
    if (query.highRiskOnly && !event.highRisk) return false
    if (typeof query.afterSequence === 'number' && event.sequence <= query.afterSequence) {
      return false
    }
    if (query.from) {
      const fromMs = Date.parse(query.from)
      if (!Number.isNaN(fromMs) && Date.parse(event.timestamp) < fromMs) return false
    }
    if (query.to) {
      const toMs = Date.parse(query.to)
      if (!Number.isNaN(toMs) && Date.parse(event.timestamp) > toMs) return false
    }
    if (query.search && query.search.trim().length > 0) {
      const needle = query.search.trim().toLowerCase()
      // Match strictly against the masked/redacted projection so blind content never leaks.
      const haystack = [
        event.id,
        event.action,
        event.eventType,
        event.source,
        event.summary,
        event.statedRationale ?? '',
        event.actor.actorId,
        event.actor.displayName ?? '',
        event.correlationId ?? '',
        ...event.evidenceRefs.map((ref) => `${ref.kind} ${ref.id} ${ref.label ?? ''}`),
        ...entry.corrections.map((c) => c.reason),
      ]
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(needle)) return false
    }
    return true
  }

  function buildTimeline(query: LedgerTimelineQuery): GovernanceTimelineEntry[] {
    const projectId = safeId(query.projectId, 'projectId')
    const revealedRooms = collectRevealedRoomIds(projectId)
    const rawEvents = ledgerStore.listEvents({
      projectId,
      includeTombstoned: query.includeTombstoned ?? true,
    })
    const rawCorrections = ledgerStore.listCorrections(projectId)
    const correctionsByEvent = new Map<string, LedgerCorrection[]>()
    for (const corr of rawCorrections) {
      const list = correctionsByEvent.get(corr.eventId) ?? []
      list.push(sanitizeCorrection(corr))
      correctionsByEvent.set(corr.eventId, list)
    }

    const entries = rawEvents
      .slice()
      .sort((a, b) => a.sequence - b.sequence)
      .map((raw): GovernanceTimelineEntry => {
        const { event, blindMasked } = sanitizeAndMaskEvent(raw, revealedRooms, isRoomRevealed)
        return {
          event,
          corrections: correctionsByEvent.get(event.id) ?? [],
          blindMasked,
        }
      })
      .filter((entry) => matchesQuery(entry, query))

    if (typeof query.limit === 'number' && Number.isFinite(query.limit) && query.limit > 0) {
      return entries.slice(0, Math.floor(query.limit))
    }
    return entries
  }

  return {
    getTimeline(query: LedgerTimelineQuery): GovernanceTimelineEntry[] {
      return buildTimeline(query)
    },

    listEvents(query: LedgerTimelineQuery): LedgerEvent[] {
      return buildTimeline(query).map((entry) => entry.event)
    },

    appendEvent(input: LedgerEventAppendInput): LedgerEvent {
      const projectId = safeId(input.projectId, 'projectId')
      const idempotencyKey = nonEmptyString(input.idempotencyKey, 'idempotencyKey', 200)
      const action = nonEmptyString(input.action, 'action', 160)
      if (typeof input.summary !== 'string' || input.summary.trim().length === 0) {
        throw new GovernanceRequestError('summary must be a non-empty string')
      }
      const summaryRes = redactSensitiveText(input.summary, 600)
      const redactedFields = new Set<string>(
        Array.isArray(input.redactedFields)
          ? input.redactedFields.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
          : [],
      )
      if (summaryRes.redacted) redactedFields.add('summary')

      let statedRationale: string | null = null
      if (input.statedRationale !== undefined && input.statedRationale !== null) {
        const ratRes = redactSensitiveText(String(input.statedRationale), 600)
        if (ratRes.redacted) redactedFields.add('statedRationale')
        statedRationale = ratRes.text
      }
      const payloadRes = sanitizeRecord(input.payload, 'payload')
      for (const f of payloadRes.redactedFields) redactedFields.add(f)

      const redactedList = [...redactedFields].sort()
      const gap: LedgerGapMarker | null =
        input.gap ??
        (redactedList.length > 0
          ? {
              code: 'redacted_secret',
              field: redactedList[0],
              message: `Sensitive field(s) removed prior to ledger write: ${redactedList.join(', ')}.`,
            }
          : null)

      // High-risk writes propagate errors and fail closed.
      const appended = ledgerStore.appendEvent({
        ...input,
        projectId,
        idempotencyKey,
        timestamp: input.timestamp ?? nowIso(),
        action,
        summary: summaryRes.text,
        statedRationale,
        evidenceRefs: sanitizeEvidenceRefs(input.evidenceRefs),
        gap,
        payload: payloadRes.sanitized,
        ...(redactedList.length > 0 ? { redactedFields: redactedList } : {}),
      })

      const revealed = collectRevealedRoomIds(projectId)
      const sanitized = sanitizeAndMaskEvent(appended, revealed, isRoomRevealed).event
      const mergedRedacted = new Set<string>([...sanitized.redactedFields, ...redactedFields])
      return {
        ...sanitized,
        redactedFields: [...mergedRedacted],
      }
    },

    appendCorrection(input: LedgerCorrectionInput): LedgerCorrection {
      const projectId = safeId(input.projectId, 'projectId')
      const eventId = safeId(input.eventId, 'eventId')
      const idempotencyKey = nonEmptyString(input.idempotencyKey, 'idempotencyKey', 200)
      const target = ledgerStore.getEvent(projectId, eventId)
      if (!target) {
        throw new GovernanceNotFoundError('Event not found')
      }

      const reason = nonEmptyString(input.reason, 'reason', 500)
      const fieldsRes = sanitizeRecord(input.correctedFields, 'correctedFields')
      const correction = ledgerStore.appendCorrection({
        projectId,
        eventId,
        idempotencyKey,
        timestamp: input.timestamp ?? nowIso(),
        actor: input.actor,
        reason,
        correctedFields: fieldsRes.sanitized ?? {},
        evidenceRefs: sanitizeEvidenceRefs(input.evidenceRefs),
      })

      // Record an append-only audit entry linking to the correction without modifying target event.
      ledgerStore.appendEvent({
        projectId,
        idempotencyKey: `correction-audit:${idempotencyKey}`,
        timestamp: correction.timestamp,
        actor: input.actor,
        correlationId: target.correlationId,
        source: 'governance',
        action: 'governance.ledger.correction_appended',
        eventType: 'correction',
        summary: `Appended correction to event ${eventId}: ${reason}`,
        statedRationale: reason,
        result: 'recorded',
        evidenceRefs: [
          { kind: 'ledger_event', id: eventId, label: `Original event ${eventId}` },
          { kind: 'ledger_correction', id: correction.id, label: `Correction ${correction.id}` },
          ...sanitizeEvidenceRefs(input.evidenceRefs),
        ],
        highRisk: false,
        payload: {
          correctedEventId: eventId,
          correctionId: correction.id,
          correctedKeys: Object.keys(fieldsRes.sanitized ?? {}),
        },
      })

      return sanitizeCorrection(correction)
    },

    verifyChain(projectIdRaw: string): LedgerChainVerification {
      const projectId = safeId(projectIdRaw, 'projectId')
      return ledgerStore.verifyChain(projectId)
    },

    getControls(projectIdRaw: string): GovernanceControlRecord[] {
      const projectId = safeId(projectIdRaw, 'projectId')
      return controlStore.listByProject(projectId)
    },

    listDecisions(projectIdRaw: string): GovernanceTimelineEntry[] {
      const projectId = safeId(projectIdRaw, 'projectId')
      return buildTimeline({ projectId }).filter(
        (entry) =>
          entry.event.eventType === 'approval' ||
          entry.event.eventType === 'denial' ||
          entry.event.eventType === 'human_intervention' ||
          entry.event.eventType === 'override',
      )
    },

    listExceptions(projectIdRaw: string): GovernanceTimelineEntry[] {
      const projectId = safeId(projectIdRaw, 'projectId')
      return buildTimeline({ projectId }).filter(
        (entry) =>
          entry.event.gap !== null ||
          entry.event.result === 'denied' ||
          entry.event.result === 'blocked' ||
          entry.event.result === 'failed',
      )
    },

    listCriticalIncidents(projectIdRaw: string): CriticalGovernanceIncident[] {
      const projectId = safeId(projectIdRaw, 'projectId')
      const entries = buildTimeline({ projectId })
      const incidents: CriticalGovernanceIncident[] = []
      for (const { event } of entries) {
        const severity = event.payload?.severity
        const isCritical =
          severity === 'critical' ||
          severity === 'high' ||
          (event.eventType === 'incident' && severity !== 'medium' && severity !== 'low')
        if (!isCritical) continue
        incidents.push({
          incidentId: `inc-${event.id}`,
          ledgerEventId: event.id,
          severity: severity === 'high' ? 'high' : 'critical',
          title: event.action,
          summary: event.summary,
          occurredAt: event.timestamp,
          resolved: event.payload?.resolved === true,
        })
      }
      return incidents
    },

    async executeControl(
      rawReq: GovernanceControlRequest,
      actor: LedgerActor,
    ): Promise<GovernanceControlRecord> {
      const projectId = safeId(rawReq.projectId, 'projectId')
      if (!VALID_CONTROL_KINDS.has(rawReq.kind)) {
        throw new GovernanceRequestError('Invalid control kind')
      }
      if (!VALID_CONTROL_TARGET_KINDS.has(rawReq.targetKind)) {
        throw new GovernanceRequestError('Invalid control targetKind')
      }
      const targetId = safeId(rawReq.targetId, 'targetId')
      const scope = nonEmptyString(rawReq.scope, 'scope', 240)
      const impact = nonEmptyString(rawReq.impact, 'impact', 320)
      const rationale = nonEmptyString(rawReq.rationale, 'rationale', 500)
      const idempotencyKey = nonEmptyString(rawReq.idempotencyKey, 'idempotencyKey', 200)
      const correlationId = rawReq.correlationId ? safeId(rawReq.correlationId, 'correlationId') : null

      const existing = controlStore.findByIdempotencyKey(projectId, idempotencyKey)
      if (existing) return existing

      const createdAt = nowIso()
      const highRisk = HIGH_RISK_CONTROL_KINDS.has(rawReq.kind)
      const eventType = mapControlKindToEventType(rawReq.kind)

      // Validate target grant existence & project ownership BEFORE writing to the ledger
      // so missing or cross-project grant revocations never emit spurious audit rows.
      if (rawReq.kind === 'revoke' && rawReq.targetKind === 'grant') {
        const grant = grantStore.getById(targetId)
        if (!grant || grant.projectId !== projectId) {
          throw new GovernanceNotFoundError('Grant not found')
        }
      }

      // Fail closed: append high-risk audit ledger entry BEFORE running external control adapter.
      const auditEvent = ledgerStore.appendEvent({
        projectId,
        idempotencyKey: `control:${idempotencyKey}`,
        timestamp: createdAt,
        actor,
        correlationId,
        source: 'governance',
        action: `governance.control.${rawReq.kind}`,
        eventType,
        summary: `Control ${rawReq.kind} on ${rawReq.targetKind} ${targetId}: ${impact}`,
        statedRationale: rationale,
        result: 'recorded',
        evidenceRefs: [{ kind: rawReq.targetKind, id: targetId, label: scope }],
        highRisk,
        payload: {
          controlKind: rawReq.kind,
          targetKind: rawReq.targetKind,
          targetId,
          scope,
          impact,
        },
      })

      let status: GovernanceControlStatus = 'applied'
      let verificationStatus: GovernanceVerificationStatus = 'verified'

      const cleanReq: GovernanceControlRequest = {
        projectId,
        kind: rawReq.kind,
        targetKind: rawReq.targetKind,
        targetId,
        scope,
        impact,
        rationale,
        idempotencyKey,
        correlationId,
      }

      if (rawReq.kind === 'revoke' && rawReq.targetKind === 'grant') {
        const grant = grantStore.getById(targetId)
        if (!grant || grant.projectId !== projectId) {
          throw new GovernanceNotFoundError('Grant not found')
        }
        grantStore.updateStatus(targetId, {
          status: 'revoked',
          revokedAt: createdAt,
          revokedBy: actor.actorId,
          revokeReason: rationale,
        })
      }

      const adapter = controlAdapters[rawReq.kind]
      if (adapter) {
        try {
          const outcome = await adapter(cleanReq, actor)
          status = outcome.status
          verificationStatus = outcome.verificationStatus
          if (status === 'denied' || verificationStatus !== 'verified') {
            ledgerStore.appendEvent({
              projectId,
              idempotencyKey: `control-fail:${idempotencyKey}`,
              timestamp: nowIso(),
              actor,
              correlationId,
              source: 'governance',
              action: `governance.control.${rawReq.kind}.failed`,
              eventType: 'incident',
              summary: `Control ${rawReq.kind} on ${rawReq.targetKind} ${targetId} completed with status=${status}, verificationStatus=${verificationStatus}.`,
              statedRationale: outcome.detail ?? rationale,
              result: status === 'denied' ? 'denied' : 'unknown',
              evidenceRefs: [{ kind: rawReq.targetKind, id: targetId }],
              highRisk: true,
              payload: {
                controlKind: rawReq.kind,
                targetKind: rawReq.targetKind,
                targetId,
                status,
                verificationStatus,
                severity: status === 'denied' ? 'high' : 'medium',
              },
            })
          }
        } catch (err) {
          ledgerStore.appendEvent({
            projectId,
            idempotencyKey: `control-fail:${idempotencyKey}`,
            timestamp: nowIso(),
            actor,
            correlationId,
            source: 'governance',
            action: `governance.control.${rawReq.kind}.failed`,
            eventType: 'incident',
            summary: `Control ${rawReq.kind} on ${rawReq.targetKind} ${targetId} failed during execution.`,
            statedRationale: err instanceof Error ? err.message : 'Adapter error',
            result: 'failed',
            evidenceRefs: [{ kind: rawReq.targetKind, id: targetId }],
            highRisk: true,
            payload: {
              controlKind: rawReq.kind,
              targetKind: rawReq.targetKind,
              targetId,
              severity: 'high',
            },
          })
          throw err
        }
      } else if (rawReq.kind === 'rollback') {
        status = 'rolled_back'
        verificationStatus = 'verified'
      }

      const record: GovernanceControlRecord = {
        id: `ctrl-${projectId}-${randomBytes(4).toString('hex')}`,
        projectId,
        kind: rawReq.kind,
        targetKind: rawReq.targetKind,
        targetId,
        scope,
        impact,
        verificationStatus,
        status,
        actor,
        rationale,
        correlationId,
        ledgerEventId: auditEvent.id,
        createdAt,
      }
      return controlStore.insert(record, idempotencyKey)
    },

    getRetention(projectIdRaw: string): LedgerRetentionPolicy {
      const projectId = safeId(projectIdRaw, 'projectId')
      return ledgerStore.getRetentionPolicy(projectId)
    },

    updateRetention(
      projectIdRaw: string,
      retentionDays: number,
      updatedBy: string,
      opts?: { runSweep?: boolean; idempotencyKey?: string },
    ): { policy: LedgerRetentionPolicy; sweep?: LedgerRetentionSweepResult } {
      const projectId = safeId(projectIdRaw, 'projectId')
      if (
        typeof retentionDays !== 'number' ||
        !Number.isInteger(retentionDays) ||
        retentionDays < MIN_RETENTION_DAYS ||
        retentionDays > MAX_RETENTION_DAYS
      ) {
        throw new GovernanceRequestError(
          `retentionDays must be an integer between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS}`,
        )
      }
      const actorId = nonEmptyString(updatedBy, 'updatedBy', 128)
      const ts = nowIso()

      // Audit retention change (fail closed before applying policy change).
      ledgerStore.appendEvent({
        projectId,
        idempotencyKey:
          opts?.idempotencyKey ?? `retention-update:${projectId}:${retentionDays}:${ts}`,
        timestamp: ts,
        actor: { actorId, actorKind: 'owner' },
        source: 'governance',
        action: 'governance.retention.update',
        eventType: 'retention_tombstone',
        summary: `Updated retention policy to ${retentionDays} days.`,
        result: 'recorded',
        evidenceRefs: [{ kind: 'retention_policy', id: projectId, label: `${retentionDays} days` }],
        highRisk: true,
        payload: { retentionDays, runSweep: Boolean(opts?.runSweep) },
      })

      const policy = ledgerStore.setRetentionPolicy(projectId, retentionDays, actorId, ts)
      if (opts?.runSweep) {
        const sweep = this.applyRetention(projectId, actorId, {
          nowIso: ts,
          idempotencyKey: opts.idempotencyKey ? `${opts.idempotencyKey}:sweep` : undefined,
        })
        return { policy: ledgerStore.getRetentionPolicy(projectId), sweep }
      }
      return { policy }
    },

    applyRetention(
      projectIdRaw: string,
      actorId: string,
      opts?: { nowIso?: string; idempotencyKey?: string },
    ): LedgerRetentionSweepResult {
      const projectId = safeId(projectIdRaw, 'projectId')
      const safeActorId = nonEmptyString(actorId, 'actorId', 128)
      const ts = opts?.nowIso ?? nowIso()
      const sweep = ledgerStore.applyRetentionSweep(projectId, ts)

      ledgerStore.appendEvent({
        projectId,
        idempotencyKey: opts?.idempotencyKey ?? `retention-sweep:${projectId}:${ts}`,
        timestamp: ts,
        actor: { actorId: safeActorId, actorKind: 'owner' },
        source: 'governance',
        action: 'governance.retention.sweep',
        eventType: 'retention_tombstone',
        summary: `Retention sweep tombstoned ${sweep.tombstonedCount} expired event(s); chain verified=${sweep.verifiedAfterSweep}.`,
        result: sweep.verifiedAfterSweep ? 'succeeded' : 'failed',
        evidenceRefs: [{ kind: 'retention_sweep', id: `${projectId}:${ts}` }],
        highRisk: false,
        payload: {
          cutoffTimestamp: sweep.cutoffTimestamp,
          tombstonedCount: sweep.tombstonedCount,
          verifiedAfterSweep: sweep.verifiedAfterSweep,
        },
      })

      return sweep
    },

    issueGrant(req: ViewerGrantCreateRequest, actor: LedgerActor): ViewerGrantIssueResponse {
      const projectId = safeId(req.projectId, 'projectId')
      const label = nonEmptyString(req.label, 'label', 160)
      const idempotencyKey = nonEmptyString(req.idempotencyKey, 'idempotencyKey', 200)

      if (!Array.isArray(req.scopes) || req.scopes.length === 0) {
        throw new GovernanceRequestError('scopes must be a non-empty array')
      }
      const uniqueScopes = [...new Set(req.scopes)]
      for (const scope of uniqueScopes) {
        if (!VALID_VIEWER_SCOPES.has(scope)) {
          throw new GovernanceRequestError(`Invalid viewer grant scope: ${String(scope)}`)
        }
      }

      let expiresAt: string | null = null
      if (req.expiresAt !== undefined && req.expiresAt !== null) {
        const parsedMs = Date.parse(req.expiresAt)
        if (Number.isNaN(parsedMs)) {
          throw new GovernanceRequestError('expiresAt must be a valid ISO timestamp')
        }
        if (parsedMs <= clock()) {
          throw new GovernanceRequestError('expiresAt must be in the future')
        }
        expiresAt = new Date(parsedMs).toISOString()
      }

      const existing = grantStore.findByIdempotencyKey(projectId, idempotencyKey)
      if (existing) {
        throw new GovernanceConflictError(
          'Viewer grant with this idempotencyKey was already issued; plaintext tokens cannot be retrieved again.',
        )
      }

      const token = `whv_live_${randomBytes(24).toString('base64url')}`
      const tokenPrefix = token.slice(0, 14)
      const tokenHash = hashToken(token)
      const issuedAt = nowIso()
      const grantId = `grant-${projectId}-${randomBytes(6).toString('hex')}`

      // Fail closed: audit issuance in ledger WITHOUT plaintext token before persisting grant.
      const ledgerEvent = ledgerStore.appendEvent({
        projectId,
        idempotencyKey: `grant-issue:${idempotencyKey}`,
        timestamp: issuedAt,
        actor,
        source: 'governance',
        action: 'governance.grant.issue',
        eventType: 'viewer_grant',
        summary: `Issued project-scoped read-only viewer grant "${label}" (${tokenPrefix}...).`,
        result: 'recorded',
        evidenceRefs: [{ kind: 'viewer_grant', id: grantId, label }],
        highRisk: true,
        payload: {
          grantId,
          label,
          tokenPrefix,
          scopes: uniqueScopes,
          expiresAt,
        },
      })

      const stored = grantStore.insert({
        id: grantId,
        projectId,
        label,
        tokenPrefix,
        tokenHash,
        scopes: uniqueScopes,
        status: 'active',
        issuedBy: actor.actorId,
        issuedAt,
        expiresAt,
        revokedAt: null,
        revokedBy: null,
        revokeReason: null,
        lastUsedAt: null,
        idempotencyKey,
      })

      return {
        grant: stripGrantSecrets(stored),
        token,
        ledgerEventId: ledgerEvent.id,
      }
    },

    listGrants(projectIdRaw: string): ViewerGrant[] {
      const projectId = safeId(projectIdRaw, 'projectId')
      const nowMs = clock()
      return grantStore.listByProject(projectId).map((stored) => {
        if (stored.status === 'active' && stored.expiresAt && Date.parse(stored.expiresAt) <= nowMs) {
          const expired = grantStore.updateStatus(stored.id, { status: 'expired' })
          return stripGrantSecrets(expired ?? { ...stored, status: 'expired' })
        }
        return stripGrantSecrets(stored)
      })
    },

    revokeGrant(
      projectIdRaw: string | null,
      grantIdRaw: string,
      req: ViewerGrantRevokeRequest,
      actor: LedgerActor,
      authorizeOwnerForProject?: (ownerId: string, projectId: string) => boolean,
    ): { grant: ViewerGrant; ledgerEventId: string } {
      const grantId = safeId(grantIdRaw, 'grantId')
      const reason = nonEmptyString(req.reason, 'reason', 400)
      const idempotencyKey = nonEmptyString(req.idempotencyKey, 'idempotencyKey', 200)

      const existing = grantStore.getById(grantId)
      if (!existing) {
        throw new GovernanceNotFoundError('Grant not found')
      }
      if (projectIdRaw !== null && existing.projectId !== projectIdRaw) {
        throw new GovernanceNotFoundError('Grant not found')
      }
      if (actor.actorKind === 'owner') {
        if (projectIdRaw === null) {
          if (
            (isOwnerAuthorizedForProject && !isOwnerAuthorizedForProject(actor.actorId, existing.projectId)) ||
            (authorizeOwnerForProject && !authorizeOwnerForProject(actor.actorId, existing.projectId))
          ) {
            throw new GovernanceNotFoundError('Grant not found')
          }
        } else {
          assertOwnerAuthorized(actor.actorId, existing.projectId)
          if (authorizeOwnerForProject && !authorizeOwnerForProject(actor.actorId, existing.projectId)) {
            throw new GovernanceNotFoundError('Grant not found')
          }
        }
      }

      if (existing.status === 'revoked') {
        return { grant: stripGrantSecrets(existing), ledgerEventId: '' }
      }

      const revokedAt = existing.revokedAt ?? nowIso()
      // Fail closed: audit revocation BEFORE marking revoked.
      const ledgerEvent = ledgerStore.appendEvent({
        projectId: existing.projectId,
        idempotencyKey: `grant-revoke:${idempotencyKey}`,
        timestamp: revokedAt,
        actor,
        source: 'governance',
        action: 'governance.grant.revoke',
        eventType: 'viewer_grant',
        summary: `Revoked viewer grant "${existing.label}" (${existing.tokenPrefix}...).`,
        statedRationale: reason,
        result: 'recorded',
        evidenceRefs: [{ kind: 'viewer_grant', id: existing.id, label: existing.label }],
        highRisk: true,
        payload: {
          grantId: existing.id,
          tokenPrefix: existing.tokenPrefix,
          reason,
        },
      })

      const updated = grantStore.updateStatus(grantId, {
        status: 'revoked',
        revokedAt,
        revokedBy: actor.actorId,
        revokeReason: reason,
      })
      if (!updated) {
        throw new GovernanceNotFoundError('Grant not found')
      }
      return { grant: stripGrantSecrets(updated), ledgerEventId: ledgerEvent.id }
    },

    authenticateViewerToken(token: string | null): ViewerGrant | null {
      if (!token || token.trim().length < 8) return null
      const providedHash = hashToken(token.trim())
      const stored = grantStore.getByTokenHash(providedHash)
      if (!stored) return null
      if (!constantTimeHexEquals(providedHash, stored.tokenHash)) return null
      if (stored.status !== 'active' || stored.revokedAt !== null) return null
      const nowMs = clock()
      if (stored.expiresAt && Date.parse(stored.expiresAt) <= nowMs) {
        grantStore.updateStatus(stored.id, { status: 'expired' })
        return null
      }
      const touched = grantStore.updateStatus(stored.id, {
        status: 'active',
        lastUsedAt: new Date(nowMs).toISOString(),
      })
      return stripGrantSecrets(touched ?? stored)
    },

    authenticateViewer(req: IncomingMessage): ViewerGrant | null {
      const extracted = extractViewerTokenFromRequest(req)
      if (!extracted.present || !extracted.token) return null
      return this.authenticateViewerToken(extracted.token)
    },

    authorizeOwnerProject(ownerId: string, projectId: string): void {
      assertOwnerAuthorized(ownerId, projectId)
    },

    authorizeGovernanceRead(
      auth: GovernanceAuthContext,
      requestedProjectId: string,
      requiredScope: ViewerGrantScope,
    ): void {
      if (auth.kind === 'owner') {
        assertOwnerAuthorized(auth.ownerId, requestedProjectId)
        return
      }
      // Re-verify live status against the grant store so revocations take immediate effect.
      const live = grantStore.getById(auth.grant.id)
      if (!live || live.status !== 'active' || live.revokedAt !== null) {
        throw new GovernanceForbiddenError('forbidden')
      }
      if (live.expiresAt && Date.parse(live.expiresAt) <= clock()) {
        grantStore.updateStatus(live.id, { status: 'expired' })
        throw new GovernanceForbiddenError('forbidden')
      }
      // Strict single-project isolation with zero existence/count leaks.
      if (live.projectId !== requestedProjectId) {
        throw new GovernanceForbiddenError('forbidden')
      }
      if (!live.scopes.includes(requiredScope)) {
        throw new GovernanceForbiddenError('forbidden')
      }
    },

    recordExport(input: {
      projectId: string
      format: GovernanceExportReceipt['format']
      mimeType: GovernanceExportReceipt['mimeType']
      fileName: string
      byteLength: number
      sha256: string
      includedEventCount: number
      includedEvaluationCount: number
      generatedBy: LedgerActor
      generatedAt?: string
      idempotencyKey?: string
    }): GovernanceExportReceipt {
      const projectId = safeId(input.projectId, 'projectId')
      const generatedAt = input.generatedAt ?? nowIso()
      const exportId = `exp-${projectId}-${randomBytes(6).toString('hex')}`
      const idempotencyKey =
        input.idempotencyKey ?? `export:${projectId}:${input.format}:${input.sha256.slice(0, 16)}:${exportId}`

      const ledgerEvent = ledgerStore.appendEvent({
        projectId,
        idempotencyKey,
        timestamp: generatedAt,
        actor: input.generatedBy,
        source: 'governance',
        action: 'governance.export.generate',
        eventType: 'export',
        summary: `Exported ${input.format.toUpperCase()} governance report (${input.includedEventCount} events, redacted).`,
        result: 'succeeded',
        evidenceRefs: [{ kind: 'export', id: exportId, label: input.fileName, digest: `sha256:${input.sha256}` }],
        highRisk: false,
        payload: {
          exportId,
          format: input.format,
          mimeType: input.mimeType,
          fileName: input.fileName,
          byteLength: input.byteLength,
          sha256: input.sha256,
          includedEventCount: input.includedEventCount,
          includedEvaluationCount: input.includedEvaluationCount,
          redacted: true,
        },
      })

      const receipt: GovernanceExportReceipt = {
        exportId,
        projectId,
        format: input.format,
        mimeType: input.mimeType,
        fileName: input.fileName,
        byteLength: input.byteLength,
        sha256: input.sha256,
        includedEventCount: input.includedEventCount,
        includedEvaluationCount: input.includedEvaluationCount,
        redacted: true,
        generatedBy: { ...input.generatedBy },
        generatedAt,
        ledgerEventId: ledgerEvent.id,
      }
      return exportStore.insert(receipt)
    },

    listExports(projectIdRaw: string): GovernanceExportReceipt[] {
      const projectId = safeId(projectIdRaw, 'projectId')
      return exportStore.listByProject(projectId)
    },

    getEvaluationCount(projectId: string): number {
      return evaluationCountProvider ? evaluationCountProvider(projectId) : 0
    },

    getReviewPolicy(): ReviewApprovalPolicy {
      return DEFAULT_REVIEW_APPROVAL_POLICY
    },

    getSnapshot(projectIdRaw: string): GovernanceSnapshot {
      const projectId = safeId(projectIdRaw, 'projectId')
      return {
        schemaVersion: GOVERNANCE_SCHEMA_VERSION,
        source: 'live',
        snapshotAt: nowIso(),
        projectId,
        timeline: buildTimeline({ projectId }),
        verification: ledgerStore.verifyChain(projectId),
        controls: controlStore.listByProject(projectId),
        retention: ledgerStore.getRetentionPolicy(projectId),
        grants: this.listGrants(projectId),
        exports: exportStore.listByProject(projectId),
        reviewPolicy: DEFAULT_REVIEW_APPROVAL_POLICY,
      }
    },
  }
}

export type GovernanceService = ReturnType<typeof createGovernanceService>
export type { LedgerSource, LedgerResult, LedgerEventType }
