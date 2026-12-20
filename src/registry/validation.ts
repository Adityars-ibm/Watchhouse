import type {
  RegistrySnapshot,
  RegistryPlanDiff,
  RegistryApplyResult,
  RegistryRole,
  PersonaPreset,
  CredentialRef,
  RegistryPlanRequest,
} from '../../contracts/registry-v1.ts'

export const roles = [
  'manager',
  'research_lead',
  'research',
  'architect',
  'backend',
  'ui',
  'qa',
  'security',
] as const satisfies readonly RegistryRole[]
export const presets = [
  'balanced',
  'cautious',
  'fast',
  'adversarial',
  'explorer',
  'closer',
] as const satisfies readonly PersonaPreset[]
export const credentialKinds = [
  'dam_connection',
  'github_app',
  'secret_ref',
] as const satisfies readonly CredentialRef['kind'][]

type Check = (value: unknown) => boolean
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
const shape =
  (fields: Record<string, Check>): Check =>
  (v) =>
    record(v) &&
    Object.keys(v).every((key) => Object.hasOwn(fields, key)) &&
    Object.entries(fields).every(([key, check]) => check(v[key]))
const array =
  (check: Check): Check =>
  (v) =>
    Array.isArray(v) && v.every(check)
const nullable =
  (check: Check): Check =>
  (v) =>
    v === null || check(v)
const optional =
  (check: Check): Check =>
  (v) =>
    v === undefined || check(v)
const oneOf =
  (...choices: unknown[]): Check =>
  (v) =>
    choices.includes(v)
const bool: Check = (v) => typeof v === 'boolean'
const text: Check = (v) => typeof v === 'string' && !!v.trim()
const id: Check = (v) =>
  typeof v === 'string' &&
  !!v &&
  !/[\s\p{Cc}]/u.test(v) &&
  v !== '.' &&
  v !== '..'
const amount: Check = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0
const integer: Check = (v) => amount(v) && Number.isSafeInteger(v)
const date: Check = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 19) === v.slice(0, 19)
const list = array(text)
const role = oneOf(...roles)
const preset = oneOf(...presets)
const skill = shape({
  id,
  version: text,
  name: text,
  summary: text,
  hasExample: bool,
  hasRegressionTest: bool,
})

// Accept identifiers and provider paths only. No user-info, query, fragment or inline payload.
const secretPattern =
  /(?:bearer\s|-----BEGIN|(?:^|[^a-z0-9])(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AIza|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{8}))/i
export function safeRefInput(value: string) {
  return (
    /^[\w.:/-]*$/.test(value) &&
    !secretPattern.test(value) &&
    !/[a-z0-9]{32,}/i.test(value)
  )
}
const refPart: Check = (v) =>
  typeof v === 'string' &&
  safeRefInput(v) &&
  /^[\w.-]+(?:[:/][\w.-]+)*$/.test(v)
const providerRef: Check = (v) =>
  typeof v === 'string' &&
  safeRefInput(v) &&
  /^[a-z][a-z0-9+.-]*:\/\/[\w.-]+(?:\/[\w.-]+)*$/i.test(v)
const credential = shape({
  id: refPart,
  kind: oneOf(...credentialKinds),
  scope: refPart,
  providerRef,
})
const caps = {
  maxSpendUsd: amount,
  maxTokens: integer,
  maxConcurrentRuns: integer,
}
const project = shape({
  id,
  name: text,
  revision: integer,
  autonomyLevel: oneOf(0, 1, 2, 3, 4),
  riskTier: oneOf('low', 'medium', 'high'),
  limits: shape({ ...caps, requiredEvidence: list, allowedActions: list }),
  credentialRefs: array(credential),
})
const profile = shape({
  id,
  name: text,
  revision: integer,
  defaultRole: role,
  preset,
  skills: array(skill),
  maxConcurrentRuns: integer,
  reservedReviewPercent: (v) => amount(v) && Number(v) <= 100,
  personality: shape({
    version: text,
    voice: text,
    values: list,
    workingStyle: text,
    reviewLens: text,
    escalationCues: list,
  }),
})
const flavour = shape({
  id,
  version: text,
  label: text,
  reversibleOnly: optional(bool),
  additionalEvidence: list,
  maxSpendUsd: optional(amount),
  maxTokens: optional(integer),
  restrictActionsTo: optional(list),
  instructionsSummary: text,
})
const isolation = shape({
  boundaryId: id,
  workspaceType: oneOf('container', 'sandbox', 'shared_workspace'),
  credentialBoundary: oneOf('isolated', 'shared'),
  proof: nullable(text),
  verified: bool,
})
const bindingFields = shape({
  bindingId: id,
  projectId: id,
  profileId: id,
  damAgentId: id,
  role,
  flavour,
  isolation,
  reviewMode: oneOf('shadow', 'active'),
  status: oneOf('active', 'blocked_isolation', 'retired'),
  pinnedRevision: integer,
  retiredAt: nullable(date),
  retirementReason: nullable(text),
})
const binding: Check = (v) =>
  record(v) &&
  bindingFields(v) &&
  (v.status === 'retired'
    ? v.retiredAt !== null && v.retirementReason !== null
    : v.retiredAt === null && v.retirementReason === null)
const agent = shape({
  damAgentId: id,
  displayLabel: text,
  alreadyBoundToProjectId: nullable(id),
  disabled: bool,
  overBudget: bool,
  state: optional((v) => typeof v === 'string'),
})
const config = {
  projects: array(project),
  profiles: array(profile),
  bindings: array(binding),
}
const snapshot = shape({
  schemaVersion: oneOf(1),
  source: oneOf('registry', 'fixture'),
  generatedAt: date,
  revision: integer,
  ...config,
  skills: array(skill),
  discoveredAgents: array(agent),
})
function unique(ids: string[]) {
  return new Set(ids).size === ids.length
}
function linked({
  projects,
  profiles,
  bindings,
}: Pick<RegistrySnapshot, 'projects' | 'profiles' | 'bindings'>) {
  const projectIds = projects.map((p) => p.id),
    profileIds = profiles.map((p) => p.id)
  return (
    unique(projectIds) &&
    unique(profileIds) &&
    unique(bindings.map((b) => b.bindingId)) &&
    bindings.every(
      (b) =>
        projectIds.includes(b.projectId) && profileIds.includes(b.profileId),
    )
  )
}
export function isRegistrySnapshot(
  v: unknown,
  source: RegistrySnapshot['source'],
): v is RegistrySnapshot {
  if (!record(v) || v.source !== source || !snapshot(v)) return false
  const data = v as RegistrySnapshot
  return linked(data) && unique(data.discoveredAgents.map((a) => a.damAgentId))
}
const request = shape({ expectedRevision: integer, ...config })
export function isPlanRequest(v: unknown): v is RegistryPlanRequest {
  return request(v) && linked(v as RegistryPlanRequest)
}

const preview = shape({
  bindingId: id,
  projectId: id,
  profileId: id,
  pinnedVersions: shape({
    profileRevision: integer,
    personalityVersion: text,
    preset,
    flavourVersion: text,
    skillVersions: (v) =>
      record(v) && Object.entries(v).every(([k, x]) => id(k) && text(x)),
  }),
  effectiveActions: list,
  requiredEvidence: list,
  effectiveLimits: shape(caps),
  renderedSummary: text,
})
const violation = shape({
  bindingId: nullable(id),
  projectId: nullable(id),
  message: text,
  code: oneOf(
    'privilege_escalation',
    'incompatible_overlay',
    'fast_preset_non_reversible',
    'missing_isolation',
    'capacity_exceeded',
    'invalid_credential_ref',
  ),
})
function safeDiff(v: unknown, depth = 0): boolean {
  if (depth > 20) return false
  if (Array.isArray(v)) return v.every((x) => safeDiff(x, depth + 1))
  if (!record(v)) return typeof v !== 'string' || !secretPattern.test(v)
  return Object.entries(v).every(([k, value]) => {
    if (k === 'credentialRefs') return array(credential)(value)
    if (k === 'providerRef') return providerRef(value)
    return (
      !/^(?:token|api[_-]?key|password|secret|authorization|prompt|access[_-]?token)$/i.test(
        k,
      ) && safeDiff(value, depth + 1)
    )
  })
}
const fields = nullable((v) => record(v) && safeDiff(v))
const item = shape({
  kind: oneOf('project', 'profile', 'binding'),
  id,
  summary: text,
  before: fields,
  after: fields,
  classification: oneOf(
    'create',
    'update',
    'unchanged',
    'drift',
    'missing_access',
    'retire',
    'blocked_isolation',
    'rejected_escalation',
  ),
})
const plan = shape({
  schemaVersion: oneOf(1),
  baseRevision: integer,
  targetRevision: integer,
  canApply: bool,
  hasChanges: bool,
  items: array(item),
  violations: array(violation),
  effectivePreviews: array(preview),
})
const blocked = (c: string) =>
  c === 'blocked_isolation' || c === 'rejected_escalation'
export function isRegistryPlanDiff(v: unknown): v is RegistryPlanDiff {
  if (!plan(v)) return false
  const data = v as RegistryPlanDiff
  return data.items.every(
    (row) =>
      !blocked(row.classification) ||
      data.violations.some((issue) =>
        row.kind === 'binding'
          ? issue.bindingId === row.id
          : row.kind === 'project'
            ? issue.projectId === row.id
            : true,
      ),
  )
}
export function applyEnabled(v: unknown): v is RegistryPlanDiff {
  return (
    isRegistryPlanDiff(v) &&
    v.canApply &&
    v.hasChanges &&
    v.violations.length === 0 &&
    v.targetRevision > v.baseRevision &&
    v.items.some((row) => row.classification !== 'unchanged')
  )
}
const result = shape({
  schemaVersion: oneOf(1),
  applied: bool,
  noOp: bool,
  revision: integer,
  diff: isRegistryPlanDiff,
})
export function isApplyResult(v: unknown): v is RegistryApplyResult {
  return record(v) && result(v) && v.applied !== v.noOp
}
