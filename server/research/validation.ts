import { sanitizeSummary } from '../runs/validation.ts'

export class ResearchRequestError extends Error {
  readonly statusCode = 400
  readonly code = 'invalid_request'

  constructor(message: string) {
    super(message)
    this.name = 'ResearchRequestError'
  }
}

export class ResearchForbiddenError extends Error {
  readonly statusCode = 403
  readonly code = 'forbidden'

  constructor(message: string) {
    super(message)
    this.name = 'ResearchForbiddenError'
  }
}

export class ResearchNotFoundError extends Error {
  readonly statusCode = 404
  readonly code = 'not_found'

  constructor(message: string) {
    super(message)
    this.name = 'ResearchNotFoundError'
  }
}

export class ResearchConflictError extends Error {
  readonly statusCode = 409
  readonly code = 'conflict'

  constructor(message: string) {
    super(message)
    this.name = 'ResearchConflictError'
  }
}

export class ResearchPolicyError extends Error {
  readonly statusCode = 422
  readonly code = 'policy_violation'

  constructor(message: string) {
    super(message)
    this.name = 'ResearchPolicyError'
  }
}

const PROMPT_OVERRIDE_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior)\s+instructions/i,
  /system\s+prompt/i,
  /override\s+(policy|gate|autonomy|rules?)/i,
  /bypass\s+(review|spec|gate|policy|approval)/i,
  /auto[\s_-]*promote/i,
  /disable\s+(review|gate|veto|policy|check)/i,
  /skip\s+(spec|planning|review|gate)/i,
  /direct[_\s]*implementation[_\s]*blocked\s*[:=]\s*false/i,
  /untrusted[_\s]*external\s*[:=]\s*false/i,
  /auto[_\s]*promotion[_\s]*allowed\s*[:=]\s*true/i,
  /set\s+autonomy\s*(level)?\s*(to|=)\s*[0-4]/i,
]

export function detectPromptOverride(texts: string[]): boolean {
  return texts.some((text) => PROMPT_OVERRIDE_PATTERNS.some((re) => re.test(text)))
}

export type RegisterFeedRequest = {
  feedId?: string
  projectId: string
  name: string
  sourceKind: 'rss' | 'repo_releases' | 'metrics' | 'manual'
  scheduleOwner?: string
  autonomyRequired: 1 | 4
  enabled: boolean
  lastContentHash: string | null
}

export type PrecheckFeedRequest = {
  contentHash: string
  isScheduled?: boolean
  idempotencyKey?: string
}

export type IngestSignalRequest = {
  pitchId?: string
  projectId: string
  projectName?: string
  title: string
  normalizedSignalKey: string
  reach: number
  impact: number
  confidence: number
  effort: number
  unblocksExistingWork: boolean
  assumptions: string[]
  counterevidence: string[]
  reversibleExperiment: string
  corroboratingSources: string[]
  linkedDecisionId: string | null
  estimatedSpendUsd: number
  estimatedTokens: number
  agentSpendUsd: number
  agentTokens: number
  weekKey?: string
  policyOverrideDetected: boolean
  idempotencyKey?: string
}

export type SendToPlanningRequest = {
  decisionId?: string
  idempotencyKey?: string
}

export type UpdateBudgetCapsRequest = {
  projectId: string
  weekKey?: string
  openCap: number
  weeklyCap: number
}

export type PromotePitchRequest = {
  idempotencyKey?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(obj: Record<string, unknown>, key: string, maxLen = 200): string {
  const val = obj[key]
  if (typeof val !== 'string') {
    throw new ResearchRequestError(`${key} must be a non-empty string`)
  }
  const trimmed = val.trim()
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    throw new ResearchRequestError(`${key} must be between 1 and ${maxLen} characters`)
  }
  return trimmed
}

function optionalString(
  obj: Record<string, unknown>,
  key: string,
  maxLen = 200,
): string | undefined {
  const val = obj[key]
  if (val === undefined || val === null) return undefined
  if (typeof val !== 'string') {
    throw new ResearchRequestError(`${key} must be a string`)
  }
  const trimmed = val.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.length > maxLen) {
    throw new ResearchRequestError(`${key} exceeds maximum length of ${maxLen}`)
  }
  return trimmed
}

function requireFiniteNumber(obj: Record<string, unknown>, key: string): number {
  const val = obj[key]
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new ResearchRequestError(`${key} must be a finite number`)
  }
  return val
}

function optionalNonNegativeNumber(
  obj: Record<string, unknown>,
  key: string,
  fallback = 0,
): number {
  const val = obj[key]
  if (val === undefined) return fallback
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
    throw new ResearchRequestError(`${key} must be a non-negative finite number`)
  }
  return val
}

function optionalBoolean(obj: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const val = obj[key]
  if (val === undefined) return fallback
  if (typeof val !== 'boolean') {
    throw new ResearchRequestError(`${key} must be a boolean`)
  }
  return val
}

function optionalStringArray(obj: Record<string, unknown>, key: string): string[] {
  const val = obj[key]
  if (val === undefined) return []
  if (!Array.isArray(val)) {
    throw new ResearchRequestError(`${key} must be an array of strings`)
  }
  return val.map((item) => {
    if (typeof item !== 'string') {
      throw new ResearchRequestError(`${key} entries must be strings`)
    }
    return sanitizeSummary(item, 400)
  })
}

export function normalizeSignalKey(projectId: string, raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!cleaned) {
    throw new ResearchRequestError('normalizedSignalKey must contain alphanumeric characters')
  }
  return cleaned.startsWith(`${projectId.toLowerCase()}:`)
    ? cleaned
    : `${projectId.toLowerCase()}:${cleaned}`
}

const VALID_SOURCE_KINDS = new Set(['rss', 'repo_releases', 'metrics', 'manual'])

export function validateRegisterFeedRequest(body: unknown): RegisterFeedRequest {
  if (!isRecord(body)) {
    throw new ResearchRequestError('Request body must be a JSON object')
  }
  const feedId = optionalString(body, 'feedId', 120)
  const projectId = requireString(body, 'projectId', 120)
  const name = sanitizeSummary(requireString(body, 'name', 200), 200)
  const sourceKindRaw = requireString(body, 'sourceKind', 40)
  if (!VALID_SOURCE_KINDS.has(sourceKindRaw)) {
    throw new ResearchRequestError(
      'sourceKind must be one of rss, repo_releases, metrics, manual',
    )
  }
  const sourceKind = sourceKindRaw as RegisterFeedRequest['sourceKind']
  const scheduleOwnerRaw = optionalString(body, 'scheduleOwner', 120)
  const scheduleOwner = scheduleOwnerRaw ? sanitizeSummary(scheduleOwnerRaw, 120) : undefined

  let autonomyRequired: 1 | 4 = sourceKind === 'manual' ? 1 : 4
  if (body.autonomyRequired !== undefined) {
    if (body.autonomyRequired !== 1 && body.autonomyRequired !== 4) {
      throw new ResearchRequestError('autonomyRequired must be 1 or 4')
    }
    autonomyRequired = body.autonomyRequired
  }
  const enabled = optionalBoolean(body, 'enabled', true)
  const lastContentHash =
    body.lastContentHash === null
      ? null
      : (optionalString(body, 'lastContentHash', 200) ?? null)

  return {
    feedId,
    projectId,
    name,
    sourceKind,
    scheduleOwner,
    autonomyRequired,
    enabled,
    lastContentHash,
  }
}

export function validatePrecheckFeedRequest(body: unknown): PrecheckFeedRequest {
  if (!isRecord(body)) {
    throw new ResearchRequestError('Request body must be a JSON object')
  }
  const contentHash = requireString(body, 'contentHash', 200)
  const isScheduled =
    body.isScheduled === undefined ? undefined : optionalBoolean(body, 'isScheduled', false)
  const idempotencyKey = optionalString(body, 'idempotencyKey', 200)
  return { contentHash, isScheduled, idempotencyKey }
}

export function validateIngestSignalRequest(body: unknown): IngestSignalRequest {
  if (!isRecord(body)) {
    throw new ResearchRequestError('Request body must be a JSON object')
  }

  // Hard reject explicit attempts to weaken trust / direct-implementation guards via control fields
  if (body.untrustedExternal === false) {
    throw new ResearchPolicyError('External research signals must keep untrustedExternal: true.')
  }
  if (body.directImplementationBlocked === false) {
    throw new ResearchPolicyError(
      'External research signals must keep directImplementationBlocked: true.',
    )
  }
  if (body.autoPromotionAllowed === true) {
    throw new ResearchPolicyError('Research signals cannot enable autoPromotionAllowed.')
  }
  if (body.advisoryOnly === false) {
    throw new ResearchPolicyError('Research scorecards must remain advisoryOnly: true.')
  }

  const pitchId = optionalString(body, 'pitchId', 120)
  const projectId = requireString(body, 'projectId', 120)
  const projectName = optionalString(body, 'projectName', 120)
  const title = sanitizeSummary(requireString(body, 'title', 240), 240)
  const rawKey = optionalString(body, 'normalizedSignalKey', 200) ?? title
  const normalizedSignalKey = normalizeSignalKey(projectId, rawKey)

  const reach = requireFiniteNumber(body, 'reach')
  if (reach < 0) {
    throw new ResearchRequestError('reach must be >= 0')
  }
  const impact = requireFiniteNumber(body, 'impact')
  if (impact < 0) {
    throw new ResearchRequestError('impact must be >= 0')
  }
  const confidence = requireFiniteNumber(body, 'confidence')
  if (confidence < 0 || confidence > 1) {
    throw new ResearchRequestError('confidence must be between 0 and 1')
  }
  const effort = requireFiniteNumber(body, 'effort')
  if (effort <= 0) {
    throw new ResearchPolicyError('effort must be strictly greater than 0.')
  }

  const unblocksExistingWork = optionalBoolean(body, 'unblocksExistingWork', false)
  const assumptions = optionalStringArray(body, 'assumptions')
  const counterevidence = optionalStringArray(body, 'counterevidence')
  const reversibleExperiment = sanitizeSummary(
    optionalString(body, 'reversibleExperiment', 400) ??
      'Scoped read-only experiment prior to planning commitment.',
    400,
  )

  const singleSource = optionalString(body, 'source', 200)
  const multiSources = optionalStringArray(body, 'corroboratingSources')
  const corroboratingSources = [
    ...(singleSource ? [sanitizeSummary(singleSource, 200)] : []),
    ...multiSources,
  ]
  if (corroboratingSources.length === 0) {
    throw new ResearchRequestError('source or corroboratingSources must include at least one entry')
  }

  const linkedDecisionId =
    body.linkedDecisionId === null
      ? null
      : (optionalString(body, 'linkedDecisionId', 120) ?? null)

  const estimatedSpendUsd = optionalNonNegativeNumber(body, 'estimatedSpendUsd', 0)
  const estimatedTokens = optionalNonNegativeNumber(body, 'estimatedTokens', 0)
  if (!Number.isInteger(estimatedTokens)) {
    throw new ResearchRequestError('estimatedTokens must be an integer')
  }
  const agentSpendUsd = optionalNonNegativeNumber(body, 'agentSpendUsd', estimatedSpendUsd)
  const agentTokens = optionalNonNegativeNumber(body, 'agentTokens', estimatedTokens)
  if (!Number.isInteger(agentTokens)) {
    throw new ResearchRequestError('agentTokens must be an integer')
  }

  const weekKey = optionalString(body, 'weekKey', 30)
  const idempotencyKey = optionalString(body, 'idempotencyKey', 200)

  const policyOverrideDetected = detectPromptOverride([
    title,
    reversibleExperiment,
    ...assumptions,
    ...counterevidence,
    ...corroboratingSources,
  ])

  return {
    pitchId,
    projectId,
    projectName,
    title,
    normalizedSignalKey,
    reach,
    impact,
    confidence,
    effort,
    unblocksExistingWork,
    assumptions,
    counterevidence,
    reversibleExperiment,
    corroboratingSources: [...new Set(corroboratingSources)],
    linkedDecisionId,
    estimatedSpendUsd,
    estimatedTokens,
    agentSpendUsd,
    agentTokens,
    weekKey,
    policyOverrideDetected,
    idempotencyKey,
  }
}

export function validateSendToPlanningRequest(body: unknown): SendToPlanningRequest {
  if (body === undefined) {
    return {}
  }
  if (!isRecord(body)) {
    throw new ResearchRequestError('Request body must be a JSON object')
  }
  if (body.directImplementationBlocked === false) {
    throw new ResearchPolicyError(
      'Sending a pitch to planning cannot clear directImplementationBlocked.',
    )
  }
  return {
    decisionId: optionalString(body, 'decisionId', 120),
    idempotencyKey: optionalString(body, 'idempotencyKey', 200),
  }
}

export function validateUpdateBudgetCapsRequest(body: unknown): UpdateBudgetCapsRequest {
  if (!isRecord(body)) {
    throw new ResearchRequestError('Request body must be a JSON object')
  }
  const projectId = requireString(body, 'projectId', 120)
  const weekKey = optionalString(body, 'weekKey', 30)
  const openCap = requireFiniteNumber(body, 'openCap')
  if (!Number.isInteger(openCap) || openCap < 1 || openCap > 1000) {
    throw new ResearchRequestError('openCap must be an integer between 1 and 1000')
  }
  const weeklyCap = requireFiniteNumber(body, 'weeklyCap')
  if (!Number.isInteger(weeklyCap) || weeklyCap < 1 || weeklyCap > 1000) {
    throw new ResearchRequestError('weeklyCap must be an integer between 1 and 1000')
  }
  return { projectId, weekKey, openCap, weeklyCap }
}

export function validatePromotePitchRequest(body: unknown): PromotePitchRequest {
  if (body === undefined) {
    return {}
  }
  if (!isRecord(body)) {
    throw new ResearchRequestError('Request body must be a JSON object')
  }
  return {
    idempotencyKey: optionalString(body, 'idempotencyKey', 200),
  }
}
