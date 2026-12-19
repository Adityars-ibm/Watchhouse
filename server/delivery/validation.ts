import type { ReviewVerdict } from '../../contracts/delivery-v1.ts'
import { sanitizeSummary } from '../runs/validation.ts'

export class DeliveryRequestError extends Error {
  readonly statusCode = 400
  readonly code = 'invalid_request'

  constructor(message: string) {
    super(message)
    this.name = 'DeliveryRequestError'
  }
}

export class DeliveryForbiddenError extends Error {
  readonly statusCode = 403
  readonly code = 'forbidden'

  constructor(message: string) {
    super(message)
    this.name = 'DeliveryForbiddenError'
  }
}

export class DeliveryNotFoundError extends Error {
  readonly statusCode = 404
  readonly code = 'not_found'

  constructor(message: string) {
    super(message)
    this.name = 'DeliveryNotFoundError'
  }
}

export class DeliveryConflictError extends Error {
  readonly statusCode = 409
  readonly code = 'conflict'

  constructor(message: string) {
    super(message)
    this.name = 'DeliveryConflictError'
  }
}

export class DeliveryPolicyError extends Error {
  readonly statusCode = 422
  readonly code = 'policy_violation'

  constructor(message: string) {
    super(message)
    this.name = 'DeliveryPolicyError'
  }
}

const VALID_RISK_TIERS = new Set<'low' | 'medium' | 'high'>(['low', 'medium', 'high'])
const VALID_PR_KINDS = new Set<'spec' | 'implementation' | 'fast_path'>([
  'spec',
  'implementation',
  'fast_path',
])
const VALID_REVIEWER_ROLES = new Set<ReviewVerdict['role']>([
  'qa',
  'backend',
  'ui',
  'security',
  'architect',
  'manager',
  'research',
])
const VALID_VERDICTS = new Set<ReviewVerdict['verdict']>(['approve', 'request_changes', 'veto'])

export type CreateTraceRequest = {
  changeId: string
  projectId: string
  projectName?: string
  title: string
  decisionId: string
  parentIssueId: string
  riskTier: 'low' | 'medium' | 'high'
  autonomyLevel: 0 | 1 | 2 | 3 | 4
  specApproved: boolean
  approvedSpecDigest: string | null
  implementationPrsTotal: number
  shadowComparisonMode: boolean
  idempotencyKey?: string
}

export type RegisterPrRequest = {
  prId: string
  changeId: string
  projectId?: string
  kind: 'spec' | 'implementation' | 'fast_path'
  title: string
  headSha: string
  baseSha: string
  specDigest: string
  policyVersion: string
  ciPassed: boolean
  ownerDecisionSatisfied: boolean
  nonFunctionalLowRisk?: boolean
  idempotencyKey?: string
}

export type SubmitVerdictRequest = {
  verdictId?: string
  reviewerId: string
  role: ReviewVerdict['role']
  isIndependent: boolean
  isShadow: boolean
  isContributorOrAlias: boolean
  authorDelegate: boolean
  verdict: ReviewVerdict['verdict']
  headSha: string
  baseSha: string
  specDigest: string
  policyVersion: string
  scopeChecked: string
  omissions: string[]
  idempotencyKey?: string
}

export type QueueMergeRequest = {
  actor: string
  mergeNow: boolean
  headSha?: string
  baseSha?: string
  specDigest?: string
  policyVersion?: string
  idempotencyKey?: string
}

export type ArchiveTraceRequest = {
  actor: 'merge_service' | 'owner'
  summary?: string
  idempotencyKey?: string
}

export type RollbackTraceRequest = {
  actor: 'merge_service' | 'owner'
  candidateSha?: string
  reason?: string
  idempotencyKey?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(obj: Record<string, unknown>, key: string, maxLen = 200): string {
  const val = obj[key]
  if (typeof val !== 'string') {
    throw new DeliveryRequestError(`${key} must be a non-empty string`)
  }
  const trimmed = val.trim()
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    throw new DeliveryRequestError(`${key} must be between 1 and ${maxLen} characters`)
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
    throw new DeliveryRequestError(`${key} must be a string`)
  }
  const trimmed = val.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.length > maxLen) {
    throw new DeliveryRequestError(`${key} exceeds maximum length of ${maxLen}`)
  }
  return trimmed
}

function optionalBoolean(obj: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const val = obj[key]
  if (val === undefined) return fallback
  if (typeof val !== 'boolean') {
    throw new DeliveryRequestError(`${key} must be a boolean`)
  }
  return val
}

function optionalStringArray(obj: Record<string, unknown>, key: string): string[] {
  const val = obj[key]
  if (val === undefined) return []
  if (!Array.isArray(val)) {
    throw new DeliveryRequestError(`${key} must be an array of strings`)
  }
  return val.map((item) => {
    if (typeof item !== 'string') {
      throw new DeliveryRequestError(`${key} entries must be strings`)
    }
    return sanitizeSummary(item, 240)
  })
}

export function validateCreateTraceRequest(body: unknown): CreateTraceRequest {
  if (!isRecord(body)) {
    throw new DeliveryRequestError('Request body must be a JSON object')
  }
  const changeId = requireString(body, 'changeId', 120)
  const projectId = requireString(body, 'projectId', 120)
  const projectName = optionalString(body, 'projectName', 120)
  const title = sanitizeSummary(requireString(body, 'title', 240), 240)
  const decisionId = requireString(body, 'decisionId', 120)
  const parentIssueId = requireString(body, 'parentIssueId', 120)

  const riskTierRaw = optionalString(body, 'riskTier', 20) ?? 'low'
  if (!VALID_RISK_TIERS.has(riskTierRaw as 'low' | 'medium' | 'high')) {
    throw new DeliveryRequestError('riskTier must be low, medium, or high')
  }
  const riskTier = riskTierRaw as 'low' | 'medium' | 'high'

  let autonomyLevel: 0 | 1 | 2 | 3 | 4 = 3
  if (body.autonomyLevel !== undefined) {
    if (
      typeof body.autonomyLevel !== 'number' ||
      !Number.isInteger(body.autonomyLevel) ||
      body.autonomyLevel < 0 ||
      body.autonomyLevel > 4
    ) {
      throw new DeliveryRequestError('autonomyLevel must be an integer between 0 and 4')
    }
    autonomyLevel = body.autonomyLevel as 0 | 1 | 2 | 3 | 4
  }

  const specApproved = optionalBoolean(body, 'specApproved', false)
  const approvedSpecDigest =
    body.approvedSpecDigest === null
      ? null
      : (optionalString(body, 'approvedSpecDigest', 200) ?? null)

  let implementationPrsTotal = 1
  if (body.implementationPrsTotal !== undefined) {
    if (
      typeof body.implementationPrsTotal !== 'number' ||
      !Number.isInteger(body.implementationPrsTotal) ||
      body.implementationPrsTotal < 0 ||
      body.implementationPrsTotal > 100
    ) {
      throw new DeliveryRequestError('implementationPrsTotal must be an integer between 0 and 100')
    }
    implementationPrsTotal = body.implementationPrsTotal
  }

  const shadowComparisonMode = optionalBoolean(body, 'shadowComparisonMode', false)
  const idempotencyKey = optionalString(body, 'idempotencyKey', 200)

  return {
    changeId,
    projectId,
    projectName,
    title,
    decisionId,
    parentIssueId,
    riskTier,
    autonomyLevel,
    specApproved,
    approvedSpecDigest,
    implementationPrsTotal,
    shadowComparisonMode,
    idempotencyKey,
  }
}

export function validateRegisterPrRequest(body: unknown): RegisterPrRequest {
  if (!isRecord(body)) {
    throw new DeliveryRequestError('Request body must be a JSON object')
  }
  const prId = requireString(body, 'prId', 120)
  const changeId = requireString(body, 'changeId', 120)
  const projectId = optionalString(body, 'projectId', 120)
  const kindRaw = requireString(body, 'kind', 30)
  if (!VALID_PR_KINDS.has(kindRaw as 'spec' | 'implementation' | 'fast_path')) {
    throw new DeliveryRequestError('kind must be spec, implementation, or fast_path')
  }
  const kind = kindRaw as 'spec' | 'implementation' | 'fast_path'
  const title = sanitizeSummary(requireString(body, 'title', 240), 240)
  const headSha = requireString(body, 'headSha', 120)
  const baseSha = requireString(body, 'baseSha', 120)
  const specDigest = requireString(body, 'specDigest', 200)
  const policyVersion = requireString(body, 'policyVersion', 60)
  const ciPassed = optionalBoolean(body, 'ciPassed', false)
  const ownerDecisionSatisfied = optionalBoolean(body, 'ownerDecisionSatisfied', true)
  const nonFunctionalLowRisk =
    body.nonFunctionalLowRisk === undefined
      ? undefined
      : optionalBoolean(body, 'nonFunctionalLowRisk', false)
  const idempotencyKey = optionalString(body, 'idempotencyKey', 200)

  return {
    prId,
    changeId,
    projectId,
    kind,
    title,
    headSha,
    baseSha,
    specDigest,
    policyVersion,
    ciPassed,
    ownerDecisionSatisfied,
    nonFunctionalLowRisk,
    idempotencyKey,
  }
}

export function validateSubmitVerdictRequest(body: unknown): SubmitVerdictRequest {
  if (!isRecord(body)) {
    throw new DeliveryRequestError('Request body must be a JSON object')
  }
  const verdictId = optionalString(body, 'verdictId', 120)
  const reviewerId = requireString(body, 'reviewerId', 120)
  const roleRaw = requireString(body, 'role', 40)
  if (!VALID_REVIEWER_ROLES.has(roleRaw as ReviewVerdict['role'])) {
    throw new DeliveryRequestError('Invalid reviewer role')
  }
  const role = roleRaw as ReviewVerdict['role']
  const verdictRaw = requireString(body, 'verdict', 40)
  if (!VALID_VERDICTS.has(verdictRaw as ReviewVerdict['verdict'])) {
    throw new DeliveryRequestError('verdict must be approve, request_changes, or veto')
  }
  const verdict = verdictRaw as ReviewVerdict['verdict']

  const isIndependent = optionalBoolean(body, 'isIndependent', true)
  const isShadow = optionalBoolean(body, 'isShadow', false)
  const isContributorOrAlias = optionalBoolean(body, 'isContributorOrAlias', false)
  const authorDelegate = optionalBoolean(body, 'authorDelegate', false)
  const headSha = requireString(body, 'headSha', 120)
  const baseSha = requireString(body, 'baseSha', 120)
  const specDigest = requireString(body, 'specDigest', 200)
  const policyVersion = requireString(body, 'policyVersion', 60)
  const scopeChecked = sanitizeSummary(requireString(body, 'scopeChecked', 400), 400)
  const omissions = optionalStringArray(body, 'omissions')
  const idempotencyKey = optionalString(body, 'idempotencyKey', 200)

  return {
    verdictId,
    reviewerId,
    role,
    isIndependent,
    isShadow,
    isContributorOrAlias,
    authorDelegate,
    verdict,
    headSha,
    baseSha,
    specDigest,
    policyVersion,
    scopeChecked,
    omissions,
    idempotencyKey,
  }
}

export function validateQueueMergeRequest(body: unknown): QueueMergeRequest {
  if (body === undefined) {
    return { actor: 'merge_service', mergeNow: false }
  }
  if (!isRecord(body)) {
    throw new DeliveryRequestError('Request body must be a JSON object')
  }
  const actor = optionalString(body, 'actor', 60) ?? 'merge_service'
  const mergeNow = optionalBoolean(body, 'mergeNow', false)
  const headSha = optionalString(body, 'headSha', 120)
  const baseSha = optionalString(body, 'baseSha', 120)
  const specDigest = optionalString(body, 'specDigest', 200)
  const policyVersion = optionalString(body, 'policyVersion', 60)
  const idempotencyKey = optionalString(body, 'idempotencyKey', 200)

  return {
    actor,
    mergeNow,
    headSha,
    baseSha,
    specDigest,
    policyVersion,
    idempotencyKey,
  }
}

export function validateArchiveTraceRequest(body: unknown): ArchiveTraceRequest {
  if (body === undefined) {
    return { actor: 'merge_service' }
  }
  if (!isRecord(body)) {
    throw new DeliveryRequestError('Request body must be a JSON object')
  }
  const actorRaw = optionalString(body, 'actor', 40) ?? 'merge_service'
  if (actorRaw !== 'merge_service' && actorRaw !== 'owner') {
    throw new DeliveryRequestError('actor must be merge_service or owner')
  }
  const summaryRaw = optionalString(body, 'summary', 400)
  const idempotencyKey = optionalString(body, 'idempotencyKey', 200)
  return {
    actor: actorRaw,
    summary: summaryRaw ? sanitizeSummary(summaryRaw, 400) : undefined,
    idempotencyKey,
  }
}

export function validateRollbackTraceRequest(body: unknown): RollbackTraceRequest {
  if (body === undefined) {
    return { actor: 'owner' }
  }
  if (!isRecord(body)) {
    throw new DeliveryRequestError('Request body must be a JSON object')
  }
  const actorRaw = optionalString(body, 'actor', 40) ?? 'owner'
  if (actorRaw !== 'merge_service' && actorRaw !== 'owner') {
    throw new DeliveryRequestError('actor must be merge_service or owner')
  }
  const candidateSha = optionalString(body, 'candidateSha', 120)
  const reasonRaw = optionalString(body, 'reason', 400) ?? optionalString(body, 'summary', 400)
  const idempotencyKey = optionalString(body, 'idempotencyKey', 200)
  return {
    actor: actorRaw,
    candidateSha,
    reason: reasonRaw ? sanitizeSummary(reasonRaw, 400) : undefined,
    idempotencyKey,
  }
}
