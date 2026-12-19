import { createHash } from 'node:crypto'
import type {
  AssignmentFlavour,
  AutonomyLevel,
  BindingStatus,
  CredentialRef,
  IsolationAttestation,
  PersonaPreset,
  PolicyLimits,
  ProfileConfig,
  ProjectBindingConfig,
  ProjectConfig,
  PromoteReviewerRequest,
  RegistryApplyRequest,
  RegistryPlanRequest,
  RegistryRole,
  RetireBindingRequest,
  ReviewMode,
  SkillRef,
} from '../../contracts/registry-v1.ts'

export class RegistryRequestError extends Error {
  readonly statusCode = 400
  readonly code = 'invalid_request'

  constructor(message: string) {
    super(message)
    this.name = 'RegistryRequestError'
  }
}

const VALID_ROLES = new Set<RegistryRole>([
  'manager',
  'research_lead',
  'research',
  'architect',
  'backend',
  'ui',
  'qa',
  'security',
])

const VALID_PRESETS = new Set<PersonaPreset>([
  'balanced',
  'cautious',
  'fast',
  'adversarial',
  'explorer',
  'closer',
])

const VALID_REVIEW_MODES = new Set<ReviewMode>(['shadow', 'active'])
const VALID_BINDING_STATUSES = new Set<BindingStatus>(['active', 'blocked_isolation', 'retired'])
const VALID_CREDENTIAL_KINDS = new Set<CredentialRef['kind']>([
  'dam_connection',
  'github_app',
  'secret_ref',
])
const VALID_WORKSPACE_TYPES = new Set<IsolationAttestation['workspaceType']>([
  'container',
  'sandbox',
  'shared_workspace',
])
const VALID_CREDENTIAL_BOUNDARIES = new Set<IsolationAttestation['credentialBoundary']>([
  'isolated',
  'shared',
])
const VALID_RISK_TIERS = new Set<ProjectConfig['riskTier']>(['low', 'medium', 'high'])

const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  'token',
  'secret',
  'apikey',
  'api_key',
  'password',
  'passwd',
  'privatekey',
  'private_key',
  'authorization',
  'auth',
  'value',
  'rawsecret',
  'raw_secret',
  'rawtoken',
  'raw_token',
  'credentials',
])

const SAFE_PROVIDER_REF_RE = /^[a-z][a-z0-9+.-]*:\/\/[A-Za-z0-9._:/@-]+$/
const RAW_SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}/i,
  /\bghp_[A-Za-z0-9]{10,}/i,
  /\bgho_[A-Za-z0-9]{10,}/i,
  /\bgithub_pat_[A-Za-z0-9_]{10,}/i,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/i,
  /\bAIza[0-9A-Za-z_-]{10,}/,
  /\bBearer\s+\S+/i,
  /-----BEGIN\s+[A-Z ]*PRIVATE KEY-----/i,
]
const CONTROL_OR_WHITESPACE_RE = /[\s\u0000-\u001f\u007f]/
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new RegistryRequestError(`${field} must be a non-empty string`)
  }
  return value.trim()
}

function asSafeId(value: unknown, field: string): string {
  const str = asNonEmptyString(value, field)
  if (!SAFE_ID_RE.test(str)) {
    throw new RegistryRequestError(`${field} contains invalid characters`)
  }
  return str
}

function asNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new RegistryRequestError(`${field} must be a non-negative integer`)
  }
  return value
}

function asNonNegativeNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RegistryRequestError(`${field} must be a non-negative finite number`)
  }
  return value
}

function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw new RegistryRequestError(`${field} must be an array of strings`)
  }
  return value.map((item, idx) => asNonEmptyString(item, `${field}[${idx}]`))
}

function asBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new RegistryRequestError(`${field} must be a boolean`)
  }
  return value
}

export function isValidCredentialRefShape(ref: unknown): { ok: true; value: CredentialRef } | { ok: false; reason: string } {
  if (!isRecord(ref)) {
    return { ok: false, reason: 'CredentialRef must be an object' }
  }

  for (const key of Object.keys(ref)) {
    if (FORBIDDEN_CREDENTIAL_KEYS.has(key.toLowerCase())) {
      return { ok: false, reason: `CredentialRef must be reference-only and cannot contain raw secret field "${key}"` }
    }
  }

  const allowedKeys = new Set(['id', 'kind', 'providerRef', 'scope'])
  for (const key of Object.keys(ref)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, reason: `CredentialRef contains unexpected field "${key}"` }
    }
  }

  if (typeof ref.id !== 'string' || !SAFE_ID_RE.test(ref.id.trim())) {
    return { ok: false, reason: 'CredentialRef id is invalid' }
  }
  if (typeof ref.kind !== 'string' || !VALID_CREDENTIAL_KINDS.has(ref.kind as CredentialRef['kind'])) {
    return { ok: false, reason: 'CredentialRef kind must be dam_connection, github_app, or secret_ref' }
  }
  if (typeof ref.scope !== 'string' || ref.scope.trim().length === 0) {
    return { ok: false, reason: 'CredentialRef scope must be a non-empty string' }
  }
  if (typeof ref.providerRef !== 'string' || ref.providerRef.trim().length === 0) {
    return { ok: false, reason: 'CredentialRef providerRef must be a non-empty reference URI' }
  }

  const providerRef = ref.providerRef.trim()
  if (CONTROL_OR_WHITESPACE_RE.test(providerRef)) {
    return { ok: false, reason: 'CredentialRef providerRef must not contain whitespace or control characters' }
  }
  if (RAW_SECRET_PATTERNS.some((pattern) => pattern.test(providerRef))) {
    return { ok: false, reason: 'CredentialRef providerRef appears to contain a raw token or secret' }
  }
  if (!SAFE_PROVIDER_REF_RE.test(providerRef)) {
    return { ok: false, reason: 'CredentialRef providerRef must be a valid reference URI (scheme://path)' }
  }

  return {
    ok: true,
    value: {
      id: ref.id.trim(),
      kind: ref.kind as CredentialRef['kind'],
      providerRef,
      scope: ref.scope.trim(),
    },
  }
}

export function sanitizeCredentialRefForDiff(ref: CredentialRef): Record<string, unknown> {
  const check = isValidCredentialRefShape(ref)
  if (!check.ok) {
    return {
      id: typeof ref.id === 'string' ? ref.id : 'invalid',
      kind: typeof ref.kind === 'string' ? ref.kind : 'invalid',
      providerRef: '[redacted]',
      scope: typeof ref.scope === 'string' ? ref.scope : '',
    }
  }
  return { ...check.value }
}

function parsePolicyLimits(raw: unknown, field: string): PolicyLimits {
  if (!isRecord(raw)) {
    throw new RegistryRequestError(`${field} must be an object`)
  }
  return {
    maxSpendUsd: asNonNegativeNumber(raw.maxSpendUsd, `${field}.maxSpendUsd`),
    maxTokens: asNonNegativeInt(raw.maxTokens, `${field}.maxTokens`),
    maxConcurrentRuns: asNonNegativeInt(raw.maxConcurrentRuns, `${field}.maxConcurrentRuns`),
    requiredEvidence: asStringArray(raw.requiredEvidence, `${field}.requiredEvidence`),
    allowedActions: asStringArray(raw.allowedActions, `${field}.allowedActions`),
  }
}

function parseSkillRef(raw: unknown, field: string): SkillRef {
  if (!isRecord(raw)) {
    throw new RegistryRequestError(`${field} must be an object`)
  }
  return {
    id: asSafeId(raw.id, `${field}.id`),
    version: asNonEmptyString(raw.version, `${field}.version`),
    name: asNonEmptyString(raw.name, `${field}.name`),
    summary: asNonEmptyString(raw.summary, `${field}.summary`),
    hasExample: asBoolean(raw.hasExample, `${field}.hasExample`),
    hasRegressionTest: asBoolean(raw.hasRegressionTest, `${field}.hasRegressionTest`),
  }
}

function parseAutonomyLevel(raw: unknown, field: string): AutonomyLevel {
  if (raw === undefined || raw === null) {
    // Default autonomyLevel is 0 (Observe).
    return 0
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 4) {
    throw new RegistryRequestError(`${field} must be an integer between 0 and 4`)
  }
  return raw as AutonomyLevel
}

function parseProjectConfig(raw: unknown, idx: number): ProjectConfig {
  const field = `projects[${idx}]`
  if (!isRecord(raw)) {
    throw new RegistryRequestError(`${field} must be an object`)
  }
  const riskTier = asNonEmptyString(raw.riskTier, `${field}.riskTier`)
  if (!VALID_RISK_TIERS.has(riskTier as ProjectConfig['riskTier'])) {
    throw new RegistryRequestError(`${field}.riskTier must be low, medium, or high`)
  }
  if (!Array.isArray(raw.credentialRefs)) {
    throw new RegistryRequestError(`${field}.credentialRefs must be an array`)
  }
  // Keep raw entries intact (with safe defaults) so policy evaluation can emit
  // invalid_credential_ref violations instead of leaking secret values.
  const credentialRefs = raw.credentialRefs.map((item) => item as CredentialRef)

  return {
    id: asSafeId(raw.id, `${field}.id`),
    name: asNonEmptyString(raw.name, `${field}.name`),
    revision: asNonNegativeInt(raw.revision, `${field}.revision`),
    autonomyLevel: parseAutonomyLevel(raw.autonomyLevel, `${field}.autonomyLevel`),
    riskTier: riskTier as ProjectConfig['riskTier'],
    limits: parsePolicyLimits(raw.limits, `${field}.limits`),
    credentialRefs,
  }
}

function parseProfileConfig(raw: unknown, idx: number): ProfileConfig {
  const field = `profiles[${idx}]`
  if (!isRecord(raw)) {
    throw new RegistryRequestError(`${field} must be an object`)
  }
  const defaultRole = asNonEmptyString(raw.defaultRole, `${field}.defaultRole`)
  if (!VALID_ROLES.has(defaultRole as RegistryRole)) {
    throw new RegistryRequestError(`${field}.defaultRole is invalid`)
  }
  const preset = asNonEmptyString(raw.preset, `${field}.preset`)
  if (!VALID_PRESETS.has(preset as PersonaPreset)) {
    throw new RegistryRequestError(`${field}.preset is invalid`)
  }
  if (!isRecord(raw.personality)) {
    throw new RegistryRequestError(`${field}.personality must be an object`)
  }
  if (!Array.isArray(raw.skills)) {
    throw new RegistryRequestError(`${field}.skills must be an array`)
  }
  const reservedReviewPercent = asNonNegativeNumber(
    raw.reservedReviewPercent,
    `${field}.reservedReviewPercent`,
  )
  if (reservedReviewPercent > 100) {
    throw new RegistryRequestError(`${field}.reservedReviewPercent must be <= 100`)
  }

  return {
    id: asSafeId(raw.id, `${field}.id`),
    name: asNonEmptyString(raw.name, `${field}.name`),
    revision: asNonNegativeInt(raw.revision, `${field}.revision`),
    defaultRole: defaultRole as RegistryRole,
    personality: {
      version: asNonEmptyString(raw.personality.version, `${field}.personality.version`),
      voice: asNonEmptyString(raw.personality.voice, `${field}.personality.voice`),
      values: asStringArray(raw.personality.values, `${field}.personality.values`),
      workingStyle: asNonEmptyString(
        raw.personality.workingStyle,
        `${field}.personality.workingStyle`,
      ),
      reviewLens: asNonEmptyString(raw.personality.reviewLens, `${field}.personality.reviewLens`),
      escalationCues: asStringArray(
        raw.personality.escalationCues,
        `${field}.personality.escalationCues`,
      ),
    },
    preset: preset as PersonaPreset,
    skills: raw.skills.map((skill, sIdx) => parseSkillRef(skill, `${field}.skills[${sIdx}]`)),
    maxConcurrentRuns: asNonNegativeInt(raw.maxConcurrentRuns, `${field}.maxConcurrentRuns`),
    reservedReviewPercent,
  }
}

function parseFlavour(raw: unknown, field: string): AssignmentFlavour {
  if (!isRecord(raw)) {
    throw new RegistryRequestError(`${field} must be an object`)
  }
  const flavour: AssignmentFlavour = {
    id: asSafeId(raw.id, `${field}.id`),
    version: asNonEmptyString(raw.version, `${field}.version`),
    label: asNonEmptyString(raw.label, `${field}.label`),
    additionalEvidence: asStringArray(raw.additionalEvidence, `${field}.additionalEvidence`),
    instructionsSummary: asNonEmptyString(
      raw.instructionsSummary,
      `${field}.instructionsSummary`,
    ),
  }
  if (raw.reversibleOnly !== undefined) {
    flavour.reversibleOnly = asBoolean(raw.reversibleOnly, `${field}.reversibleOnly`)
  }
  if (raw.maxSpendUsd !== undefined) {
    flavour.maxSpendUsd = asNonNegativeNumber(raw.maxSpendUsd, `${field}.maxSpendUsd`)
  }
  if (raw.maxTokens !== undefined) {
    flavour.maxTokens = asNonNegativeInt(raw.maxTokens, `${field}.maxTokens`)
  }
  if (raw.restrictActionsTo !== undefined) {
    flavour.restrictActionsTo = asStringArray(raw.restrictActionsTo, `${field}.restrictActionsTo`)
  }
  return flavour
}

function parseIsolation(raw: unknown, field: string): IsolationAttestation {
  if (!isRecord(raw)) {
    throw new RegistryRequestError(`${field} must be an object`)
  }
  const workspaceType = asNonEmptyString(raw.workspaceType, `${field}.workspaceType`)
  if (!VALID_WORKSPACE_TYPES.has(workspaceType as IsolationAttestation['workspaceType'])) {
    throw new RegistryRequestError(`${field}.workspaceType is invalid`)
  }
  const credentialBoundary = asNonEmptyString(
    raw.credentialBoundary,
    `${field}.credentialBoundary`,
  )
  if (
    !VALID_CREDENTIAL_BOUNDARIES.has(
      credentialBoundary as IsolationAttestation['credentialBoundary'],
    )
  ) {
    throw new RegistryRequestError(`${field}.credentialBoundary is invalid`)
  }
  let proof: string | null = null
  if (raw.proof !== null && raw.proof !== undefined) {
    if (typeof raw.proof !== 'string') {
      throw new RegistryRequestError(`${field}.proof must be a string or null`)
    }
    proof = raw.proof.trim().length > 0 ? raw.proof.trim() : null
  }
  return {
    boundaryId: asSafeId(raw.boundaryId, `${field}.boundaryId`),
    workspaceType: workspaceType as IsolationAttestation['workspaceType'],
    credentialBoundary: credentialBoundary as IsolationAttestation['credentialBoundary'],
    proof,
    verified: asBoolean(raw.verified, `${field}.verified`),
  }
}

function parseBindingConfig(raw: unknown, idx: number): ProjectBindingConfig {
  const field = `bindings[${idx}]`
  if (!isRecord(raw)) {
    throw new RegistryRequestError(`${field} must be an object`)
  }
  const role = asNonEmptyString(raw.role, `${field}.role`)
  if (!VALID_ROLES.has(role as RegistryRole)) {
    throw new RegistryRequestError(`${field}.role is invalid`)
  }
  const reviewMode = asNonEmptyString(raw.reviewMode, `${field}.reviewMode`)
  if (!VALID_REVIEW_MODES.has(reviewMode as ReviewMode)) {
    throw new RegistryRequestError(`${field}.reviewMode must be shadow or active`)
  }
  const status = asNonEmptyString(raw.status, `${field}.status`)
  if (!VALID_BINDING_STATUSES.has(status as BindingStatus)) {
    throw new RegistryRequestError(`${field}.status must be active, blocked_isolation, or retired`)
  }
  let retiredAt: string | null = null
  if (raw.retiredAt !== null && raw.retiredAt !== undefined) {
    retiredAt = asNonEmptyString(raw.retiredAt, `${field}.retiredAt`)
  }
  let retirementReason: string | null = null
  if (raw.retirementReason !== null && raw.retirementReason !== undefined) {
    retirementReason = asNonEmptyString(raw.retirementReason, `${field}.retirementReason`)
  }

  return {
    bindingId: asSafeId(raw.bindingId, `${field}.bindingId`),
    projectId: asSafeId(raw.projectId, `${field}.projectId`),
    profileId: asSafeId(raw.profileId, `${field}.profileId`),
    damAgentId: asSafeId(raw.damAgentId, `${field}.damAgentId`),
    role: role as RegistryRole,
    flavour: parseFlavour(raw.flavour, `${field}.flavour`),
    reviewMode: reviewMode as ReviewMode,
    status: status as BindingStatus,
    isolation: parseIsolation(raw.isolation, `${field}.isolation`),
    pinnedRevision: asNonNegativeInt(raw.pinnedRevision, `${field}.pinnedRevision`),
    retiredAt,
    retirementReason,
  }
}

export function validatePlanRequest(raw: unknown): RegistryPlanRequest {
  if (!isRecord(raw)) {
    throw new RegistryRequestError('Request body must be a JSON object')
  }
  if (!Array.isArray(raw.projects)) {
    throw new RegistryRequestError('projects must be an array')
  }
  if (!Array.isArray(raw.profiles)) {
    throw new RegistryRequestError('profiles must be an array')
  }
  if (!Array.isArray(raw.bindings)) {
    throw new RegistryRequestError('bindings must be an array')
  }

  return {
    expectedRevision: asNonNegativeInt(raw.expectedRevision, 'expectedRevision'),
    projects: raw.projects.map((p, idx) => parseProjectConfig(p, idx)),
    profiles: raw.profiles.map((p, idx) => parseProfileConfig(p, idx)),
    bindings: raw.bindings.map((b, idx) => parseBindingConfig(b, idx)),
  }
}

export function validateApplyRequest(raw: unknown): RegistryApplyRequest {
  const plan = validatePlanRequest(raw)
  const record = raw as Record<string, unknown>
  return {
    ...plan,
    idempotencyKey: asNonEmptyString(record.idempotencyKey, 'idempotencyKey'),
  }
}

export function validateRetireRequest(raw: unknown): RetireBindingRequest {
  if (!isRecord(raw)) {
    throw new RegistryRequestError('Request body must be a JSON object')
  }
  return {
    expectedRevision: asNonNegativeInt(raw.expectedRevision, 'expectedRevision'),
    reason: asNonEmptyString(raw.reason, 'reason'),
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey'),
  }
}

export function validatePromoteReviewerRequest(raw: unknown): PromoteReviewerRequest {
  if (!isRecord(raw)) {
    throw new RegistryRequestError('Request body must be a JSON object')
  }
  return {
    expectedRevision: asNonNegativeInt(raw.expectedRevision, 'expectedRevision'),
    evidenceSummary: asNonEmptyString(raw.evidenceSummary, 'evidenceSummary'),
    missedDefects: asNonNegativeInt(raw.missedDefects, 'missedDefects'),
    falsePositives: asNonNegativeInt(raw.falsePositives, 'falsePositives'),
    idempotencyKey: asNonEmptyString(raw.idempotencyKey, 'idempotencyKey'),
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize)
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const next = (value as Record<string, unknown>)[key]
      if (next !== undefined) {
        sorted[key] = canonicalize(next)
      }
    }
    return sorted
  }
  return value
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value))
}

export function hashRequestPayload(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex')
}
