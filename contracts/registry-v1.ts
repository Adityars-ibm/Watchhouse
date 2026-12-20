// Shared v1 contract for 03 add-team-registry.
// Reference-only credentials: never store raw secret values, tokens, or prompts here.

export type RegistryRole =
  | 'manager'
  | 'research_lead'
  | 'research'
  | 'architect'
  | 'backend'
  | 'ui'
  | 'qa'
  | 'security'

export type PersonaPreset =
  | 'balanced'
  | 'cautious'
  | 'fast'
  | 'adversarial'
  | 'explorer'
  | 'closer'

export type AutonomyLevel = 0 | 1 | 2 | 3 | 4

export type ReviewMode = 'shadow' | 'active'

export type BindingStatus = 'active' | 'blocked_isolation' | 'retired'

export type DriftClassification =
  | 'create'
  | 'update'
  | 'unchanged'
  | 'drift'
  | 'missing_access'
  | 'retire'
  | 'blocked_isolation'
  | 'rejected_escalation'

export type PolicyViolationCode =
  | 'privilege_escalation'
  | 'incompatible_overlay'
  | 'fast_preset_non_reversible'
  | 'missing_isolation'
  | 'capacity_exceeded'
  | 'invalid_credential_ref'

export type SkillRef = {
  id: string
  version: string
  name: string
  summary: string
  hasExample: boolean
  hasRegressionTest: boolean
}

export type CredentialRef = {
  id: string
  kind: 'dam_connection' | 'github_app' | 'secret_ref'
  providerRef: string
  scope: string
}

export type PolicyLimits = {
  maxSpendUsd: number
  maxTokens: number
  maxConcurrentRuns: number
  requiredEvidence: string[]
  allowedActions: string[]
}

export type PersonalityLayer = {
  version: string
  voice: string
  values: string[]
  workingStyle: string
  reviewLens: string
  escalationCues: string[]
}

export type AssignmentFlavour = {
  id: string
  version: string
  label: string
  reversibleOnly?: boolean
  additionalEvidence: string[]
  maxSpendUsd?: number
  maxTokens?: number
  restrictActionsTo?: string[]
  instructionsSummary: string
}

export type IsolationAttestation = {
  boundaryId: string
  workspaceType: 'container' | 'sandbox' | 'shared_workspace'
  credentialBoundary: 'isolated' | 'shared'
  proof: string | null
  verified: boolean
}

export type ProjectConfig = {
  id: string
  name: string
  revision: number
  autonomyLevel: AutonomyLevel
  riskTier: 'low' | 'medium' | 'high'
  limits: PolicyLimits
  credentialRefs: CredentialRef[]
}

export type ProfileConfig = {
  id: string
  name: string
  revision: number
  defaultRole: RegistryRole
  personality: PersonalityLayer
  preset: PersonaPreset
  skills: SkillRef[]
  maxConcurrentRuns: number
  reservedReviewPercent: number
}

export type ProjectBindingConfig = {
  bindingId: string
  projectId: string
  profileId: string
  damAgentId: string
  role: RegistryRole
  flavour: AssignmentFlavour
  reviewMode: ReviewMode
  status: BindingStatus
  isolation: IsolationAttestation
  pinnedRevision: number
  retiredAt: string | null
  retirementReason: string | null
}

// Private discovery view only; never expose raw prompts or provider tokens.
export type DiscoveredDamAgent = {
  damAgentId: string
  displayLabel: string
  alreadyBoundToProjectId: string | null
  disabled: boolean
  overBudget: boolean
  state?: string
}

export type PolicyViolation = {
  code: PolicyViolationCode
  bindingId: string | null
  projectId: string | null
  message: string
}

export type EffectivePolicyPreview = {
  bindingId: string
  projectId: string
  profileId: string
  pinnedVersions: {
    profileRevision: number
    personalityVersion: string
    preset: PersonaPreset
    flavourVersion: string
    skillVersions: Record<string, string>
  }
  effectiveActions: string[]
  requiredEvidence: string[]
  effectiveLimits: {
    maxSpendUsd: number
    maxTokens: number
    maxConcurrentRuns: number
  }
  renderedSummary: string
}

export type PlanDiffItem = {
  kind: 'project' | 'profile' | 'binding'
  id: string
  classification: DriftClassification
  summary: string
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
}

export type RegistrySnapshot = {
  schemaVersion: 1
  source: 'fixture' | 'registry'
  revision: number
  generatedAt: string
  projects: ProjectConfig[]
  profiles: ProfileConfig[]
  bindings: ProjectBindingConfig[]
  skills: SkillRef[]
  discoveredAgents: DiscoveredDamAgent[]
}

export type RegistryPlanRequest = {
  expectedRevision: number
  projects: ProjectConfig[]
  profiles: ProfileConfig[]
  bindings: ProjectBindingConfig[]
}

export type RegistryPlanDiff = {
  schemaVersion: 1
  baseRevision: number
  targetRevision: number
  canApply: boolean
  hasChanges: boolean
  items: PlanDiffItem[]
  violations: PolicyViolation[]
  effectivePreviews: EffectivePolicyPreview[]
}

export type RegistryApplyRequest = RegistryPlanRequest & {
  idempotencyKey: string
}

export type RegistryApplyResult = {
  schemaVersion: 1
  applied: boolean
  noOp: boolean
  revision: number
  diff: RegistryPlanDiff
}

export type RetireBindingRequest = {
  expectedRevision: number
  reason: string
  idempotencyKey: string
}

export type PromoteReviewerRequest = {
  expectedRevision: number
  evidenceSummary: string
  missedDefects: number
  falsePositives: number
  idempotencyKey: string
}
