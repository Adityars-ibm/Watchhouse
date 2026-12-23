import type {
  DiscoveredDamAgent,
  DriftClassification,
  PlanDiffItem,
  PolicyViolationCode,
  ProfileConfig,
  ProjectBindingConfig,
  ProjectConfig,
  PromoteReviewerRequest,
  RegistryApplyRequest,
  RegistryApplyResult,
  RegistryPlanDiff,
  RegistryPlanRequest,
  RegistrySnapshot,
  RetireBindingRequest,
  SkillRef,
} from '../../contracts/registry-v1.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import {
  buildIdempotencyKey,
  buildPinnedVersions,
  type LedgerService,
} from '../governance/ledger-service.ts'
import { evaluateRegistryPolicy } from './policy.ts'
import {
  RegistryRequestError,
  hashRequestPayload,
  sanitizeCredentialRefForDiff,
  stableStringify,
} from './validation.ts'

export class RegistryNotFoundError extends Error {
  readonly statusCode = 404
  readonly code = 'not_found'

  constructor(message: string) {
    super(message)
    this.name = 'RegistryNotFoundError'
  }
}

export class RegistryConflictError extends Error {
  readonly statusCode = 409
  readonly code = 'conflict'

  constructor(message: string) {
    super(message)
    this.name = 'RegistryConflictError'
  }
}

export class RegistryPolicyError extends Error {
  readonly statusCode = 422
  readonly code = 'policy_violation'
  readonly diff: RegistryPlanDiff | null

  constructor(message: string, diff: RegistryPlanDiff | null = null) {
    super(message)
    this.name = 'RegistryPolicyError'
    this.diff = diff
  }
}

export type RetireBindingResult = {
  schemaVersion: 1
  applied: boolean
  noOp: boolean
  revision: number
  binding: ProjectBindingConfig
  closedLeaseCount: number
}

export type PromoteReviewerResult = {
  schemaVersion: 1
  applied: boolean
  noOp: boolean
  revision: number
  binding: ProjectBindingConfig
}

export type RegistryServiceOptions = {
  store: RegistryStore
  getDiscoveredAgents?: () => DiscoveredDamAgent[]
  clock?: () => number
  ledger?: LedgerService
}

export type RegistryService = {
  getSnapshot(): RegistrySnapshot
  plan(request: RegistryPlanRequest): RegistryPlanDiff
  apply(request: RegistryApplyRequest, actorId?: string | null): RegistryApplyResult
  retireBinding(
    bindingId: string,
    request: RetireBindingRequest,
    actorId?: string | null,
  ): RetireBindingResult
  promoteReviewer(
    bindingId: string,
    request: PromoteReviewerRequest,
    actorId?: string | null,
  ): PromoteReviewerResult
}

function projectToDiffSummary(project: ProjectConfig): Record<string, unknown> {
  return {
    id: project.id,
    name: project.name,
    revision: project.revision,
    autonomyLevel: project.autonomyLevel,
    riskTier: project.riskTier,
    limits: project.limits,
    credentialRefs: project.credentialRefs.map(sanitizeCredentialRefForDiff),
  }
}

function profileToDiffSummary(profile: ProfileConfig): Record<string, unknown> {
  return {
    id: profile.id,
    name: profile.name,
    revision: profile.revision,
    defaultRole: profile.defaultRole,
    personalityVersion: profile.personality.version,
    preset: profile.preset,
    maxConcurrentRuns: profile.maxConcurrentRuns,
    reservedReviewPercent: profile.reservedReviewPercent,
    skillIds: profile.skills.map((s) => `${s.id}@${s.version}`),
  }
}

function bindingToDiffSummary(binding: ProjectBindingConfig): Record<string, unknown> {
  return {
    bindingId: binding.bindingId,
    projectId: binding.projectId,
    profileId: binding.profileId,
    damAgentId: binding.damAgentId,
    role: binding.role,
    flavourId: binding.flavour.id,
    flavourVersion: binding.flavour.version,
    maxSpendUsd: binding.flavour.maxSpendUsd ?? null,
    maxTokens: binding.flavour.maxTokens ?? null,
    restrictActionsTo: binding.flavour.restrictActionsTo ?? null,
    additionalEvidence: binding.flavour.additionalEvidence,
    reviewMode: binding.reviewMode,
    status: binding.status,
    credentialBoundary: binding.isolation.credentialBoundary,
    workspaceType: binding.isolation.workspaceType,
    verified: binding.isolation.verified,
    pinnedRevision: binding.pinnedRevision,
  }
}

function stripBindingForContentCompare(binding: ProjectBindingConfig): Record<string, unknown> {
  return {
    bindingId: binding.bindingId,
    projectId: binding.projectId,
    profileId: binding.profileId,
    damAgentId: binding.damAgentId,
    role: binding.role,
    flavour: binding.flavour,
    reviewMode: binding.reviewMode,
    status: binding.status,
    isolation: binding.isolation,
    retiredAt: binding.retiredAt,
    retirementReason: binding.retirementReason,
  }
}

function classifyViolationCodes(codes: Set<PolicyViolationCode> | undefined): DriftClassification | null {
  if (!codes || codes.size === 0) return null
  if (codes.has('missing_isolation')) return 'blocked_isolation'
  if (
    codes.has('privilege_escalation') ||
    codes.has('fast_preset_non_reversible') ||
    codes.has('incompatible_overlay') ||
    codes.has('capacity_exceeded') ||
    codes.has('invalid_credential_ref')
  ) {
    return 'rejected_escalation'
  }
  return 'rejected_escalation'
}

function collectSkills(existing: SkillRef[], profiles: ProfileConfig[]): SkillRef[] {
  const byId = new Map<string, SkillRef>()
  for (const skill of existing) {
    byId.set(skill.id, skill)
  }
  for (const profile of profiles) {
    for (const skill of profile.skills) {
      byId.set(skill.id, skill)
    }
  }
  return Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id))
}

function sanitizeDiscoveredAgent(
  raw: DiscoveredDamAgent,
  activeDamToProject: Map<string, string>,
): DiscoveredDamAgent {
  const state =
    typeof raw.state === 'string' && raw.state.trim().length > 0
      ? raw.state.trim()
      : undefined
  return {
    damAgentId: String(raw.damAgentId),
    displayLabel: String(raw.displayLabel),
    alreadyBoundToProjectId: activeDamToProject.get(raw.damAgentId) ?? raw.alreadyBoundToProjectId ?? null,
    disabled: Boolean(raw.disabled),
    overBudget: Boolean(raw.overBudget),
    ...(state !== undefined ? { state } : {}),
  }
}

export function createRegistryService(options: RegistryServiceOptions): RegistryService {
  const { store, clock = Date.now, ledger } = options

  function getMergedDiscoveredAgents(bindings: ProjectBindingConfig[]): DiscoveredDamAgent[] {
    const raw = options.getDiscoveredAgents?.() ?? []
    const activeDamToProject = new Map<string, string>()
    for (const binding of bindings) {
      if (binding.status === 'active') {
        activeDamToProject.set(binding.damAgentId, binding.projectId)
      }
    }
    return raw.map((agent) => sanitizeDiscoveredAgent(agent, activeDamToProject))
  }

  function getSnapshot(): RegistrySnapshot {
    const base = store.getSnapshot([])
    const discoveredAgents = getMergedDiscoveredAgents(base.bindings)
    return {
      ...base,
      discoveredAgents,
    }
  }

  function buildPlanDiff(
    current: RegistrySnapshot,
    request: RegistryPlanRequest,
  ): RegistryPlanDiff {
    const discoveredAgents = getMergedDiscoveredAgents(current.bindings)
    const discoveredById = new Map(discoveredAgents.map((a) => [a.damAgentId, a]))

    const policyResult = evaluateRegistryPolicy({
      current,
      proposed: {
        projects: request.projects,
        profiles: request.profiles,
        bindings: request.bindings,
      },
      discoveredAgents,
    })

    const items: PlanDiffItem[] = []

    const currentProjects = new Map(current.projects.map((p) => [p.id, p]))
    const changedProjectIds = new Set<string>()
    for (const project of request.projects) {
      const before = currentProjects.get(project.id)
      const projectViolationClass = classifyViolationCodes(
        policyResult.projectViolationCodes.get(project.id),
      )

      if (projectViolationClass) {
        items.push({
          kind: 'project',
          id: project.id,
          classification: projectViolationClass,
          summary: `Project "${project.name}" failed policy validation.`,
          before: before ? projectToDiffSummary(before) : null,
          after: projectToDiffSummary(project),
        })
        continue
      }

      const projectActiveBindings = request.bindings.filter(
        (b) => b.projectId === project.id && b.status !== 'retired',
      )
      const isLocalOrSandboxPilot =
        projectActiveBindings.length === 0 ||
        projectActiveBindings.every((b) => b.isolation.workspaceType === 'sandbox')
      const requiresCredentialRefs =
        !isLocalOrSandboxPilot || Boolean(before && before.credentialRefs.length > 0)
      const missingCreds = project.credentialRefs.length === 0 && requiresCredentialRefs

      if (!before) {
        changedProjectIds.add(project.id)
        items.push({
          kind: 'project',
          id: project.id,
          classification: missingCreds ? 'missing_access' : 'create',
          summary: missingCreds
            ? `Project "${project.name}" has no credential references configured.`
            : project.credentialRefs.length === 0
              ? `Create project "${project.name}" (rev ${project.revision}). No credential references configured (optional for local/sandbox pilots).`
              : `Create project "${project.name}" (rev ${project.revision}).`,
          before: null,
          after: projectToDiffSummary(project),
        })
        continue
      }

      const equal = stableStringify(before) === stableStringify(project)
      if (equal) {
        if (missingCreds) {
          items.push({
            kind: 'project',
            id: project.id,
            classification: 'missing_access',
            summary: `Project "${project.name}" has no credential references configured.`,
            before: projectToDiffSummary(before),
            after: projectToDiffSummary(project),
          })
        } else {
          items.push({
            kind: 'project',
            id: project.id,
            classification: 'unchanged',
            summary:
              project.credentialRefs.length === 0
                ? `No changes to ${project.name} (rev ${project.revision}). Credential references are optional for local/sandbox pilots.`
                : `No changes to ${project.name} (rev ${project.revision}).`,
            before: projectToDiffSummary(before),
            after: projectToDiffSummary(project),
          })
        }
      } else {
        changedProjectIds.add(project.id)
        items.push({
          kind: 'project',
          id: project.id,
          classification: missingCreds ? 'missing_access' : 'update',
          summary: missingCreds
            ? `Project "${project.name}" updated without credential references.`
            : project.credentialRefs.length === 0
              ? `Update project "${project.name}" (rev ${before.revision} -> ${project.revision}). Credential references are optional for local/sandbox pilots.`
              : `Update project "${project.name}" (rev ${before.revision} -> ${project.revision}).`,
          before: projectToDiffSummary(before),
          after: projectToDiffSummary(project),
        })
      }
    }

    const currentProfiles = new Map(current.profiles.map((p) => [p.id, p]))
    const changedProfileIds = new Set<string>()
    for (const profile of request.profiles) {
      const before = currentProfiles.get(profile.id)
      if (!before) {
        changedProfileIds.add(profile.id)
        items.push({
          kind: 'profile',
          id: profile.id,
          classification: 'create',
          summary: `Create profile "${profile.name}" (rev ${profile.revision}).`,
          before: null,
          after: profileToDiffSummary(profile),
        })
        continue
      }

      const equal = stableStringify(before) === stableStringify(profile)
      if (equal) {
        items.push({
          kind: 'profile',
          id: profile.id,
          classification: 'unchanged',
          summary: `No changes to profile "${profile.name}" (rev ${profile.revision}).`,
          before: profileToDiffSummary(before),
          after: profileToDiffSummary(profile),
        })
      } else {
        changedProfileIds.add(profile.id)
        items.push({
          kind: 'profile',
          id: profile.id,
          classification: 'update',
          summary: `Update profile "${profile.name}" (rev ${before.revision} -> ${profile.revision}).`,
          before: profileToDiffSummary(before),
          after: profileToDiffSummary(profile),
        })
      }
    }

    const currentBindings = new Map(current.bindings.map((b) => [b.bindingId, b]))
    const proposedBindingIds = new Set<string>()
    for (const binding of request.bindings) {
      proposedBindingIds.add(binding.bindingId)
      const before = currentBindings.get(binding.bindingId)
      const violationClass = classifyViolationCodes(
        policyResult.bindingViolationCodes.get(binding.bindingId),
      )

      if (violationClass) {
        items.push({
          kind: 'binding',
          id: binding.bindingId,
          classification: violationClass,
          summary:
            violationClass === 'blocked_isolation'
              ? `Binding "${binding.bindingId}" blocked due to missing or invalid isolation.`
              : `Binding "${binding.bindingId}" rejected by policy validation.`,
          before: before ? bindingToDiffSummary(before) : null,
          after: bindingToDiffSummary(binding),
        })
        continue
      }

      if (binding.status === 'retired') {
        if (!before || before.status !== 'retired') {
          items.push({
            kind: 'binding',
            id: binding.bindingId,
            classification: 'retire',
            summary: `Retire binding "${binding.bindingId}".`,
            before: before ? bindingToDiffSummary(before) : null,
            after: bindingToDiffSummary(binding),
          })
        } else {
          items.push({
            kind: 'binding',
            id: binding.bindingId,
            classification: 'unchanged',
            summary: `Retired binding "${binding.bindingId}" preserved for audit history.`,
            before: bindingToDiffSummary(before),
            after: bindingToDiffSummary(binding),
          })
        }
        continue
      }

      if (!before) {
        const discovered = discoveredById.get(binding.damAgentId)
        const isBobRuntime =
          discoveredAgents.length > 0 &&
          discoveredAgents.every((a) => a.damAgentId.startsWith('bob-'))
        const isDynamicLocalBob =
          isBobRuntime &&
          binding.isolation.workspaceType === 'sandbox' &&
          binding.damAgentId.startsWith('bob-')
        const missingInDiscovery =
          discoveredAgents.length > 0 && !discovered && !isDynamicLocalBob
        items.push({
          kind: 'binding',
          id: binding.bindingId,
          classification: missingInDiscovery ? 'missing_access' : 'create',
          summary: missingInDiscovery
            ? `Binding "${binding.bindingId}" references undiscovered DAM agent "${binding.damAgentId}".`
            : `Create binding "${binding.bindingId}" (${binding.projectId}/${binding.profileId}).`,
          before: null,
          after: bindingToDiffSummary(binding),
        })
        continue
      }

      const equal =
        stableStringify(stripBindingForContentCompare(before)) ===
        stableStringify(stripBindingForContentCompare(binding))

      if (!equal) {
        items.push({
          kind: 'binding',
          id: binding.bindingId,
          classification: 'update',
          summary: `Update binding "${binding.bindingId}" (${before.flavour.id} v${before.flavour.version} -> ${binding.flavour.id} v${binding.flavour.version}).`,
          before: bindingToDiffSummary(before),
          after: bindingToDiffSummary(binding),
        })
        continue
      }

      // Detect drift on unchanged binding if upstream project/profile changed or
      // discovered DAM agent is disabled/over-budget.
      const discovered = discoveredById.get(binding.damAgentId)
      const upstreamChanged =
        changedProjectIds.has(binding.projectId) || changedProfileIds.has(binding.profileId)
      const discoveryDrifted = Boolean(discovered && (discovered.disabled || discovered.overBudget))
      const pinnedLag = binding.pinnedRevision < before.pinnedRevision

      if (upstreamChanged || discoveryDrifted || pinnedLag) {
        items.push({
          kind: 'binding',
          id: binding.bindingId,
          classification: 'drift',
          summary: discoveryDrifted
            ? `Binding "${binding.bindingId}" drifted: discovered DAM agent is disabled or over budget.`
            : `Binding "${binding.bindingId}" pinned at rev ${binding.pinnedRevision} behind updated project/profile.`,
          before: bindingToDiffSummary(before),
          after: bindingToDiffSummary(binding),
        })
      } else {
        items.push({
          kind: 'binding',
          id: binding.bindingId,
          classification: 'unchanged',
          summary: `No changes to binding "${binding.bindingId}".`,
          before: bindingToDiffSummary(before),
          after: bindingToDiffSummary(binding),
        })
      }
    }

    // Active existing bindings omitted from proposed state are classified as retire
    // (history preserved, never deleted).
    for (const existingBinding of current.bindings) {
      if (existingBinding.status === 'active' && !proposedBindingIds.has(existingBinding.bindingId)) {
        items.push({
          kind: 'binding',
          id: existingBinding.bindingId,
          classification: 'retire',
          summary: `Retire omitted binding "${existingBinding.bindingId}" (history preserved).`,
          before: bindingToDiffSummary(existingBinding),
          after: {
            ...bindingToDiffSummary(existingBinding),
            status: 'retired',
          },
        })
      }
    }

    const canApply = policyResult.violations.length === 0
    const hasChanges = items.some(
      (item) =>
        item.classification !== 'unchanged' &&
        !(
          item.classification === 'missing_access' &&
          item.kind === 'project' &&
          stableStringify(item.before) === stableStringify(item.after)
        ),
    )
    const baseRevision = current.revision
    const targetRevision = hasChanges ? baseRevision + 1 : baseRevision

    return {
      schemaVersion: 1,
      baseRevision,
      targetRevision,
      canApply,
      hasChanges,
      items,
      violations: policyResult.violations,
      effectivePreviews: policyResult.effectivePreviews,
    }
  }

  function plan(request: RegistryPlanRequest): RegistryPlanDiff {
    const current = store.getSnapshot([])
    return buildPlanDiff(current, request)
  }

  function apply(request: RegistryApplyRequest, actorId: string | null = 'local-owner'): RegistryApplyResult {
    const requestHash = hashRequestPayload({
      expectedRevision: request.expectedRevision,
      projects: request.projects,
      profiles: request.profiles,
      bindings: request.bindings,
    })

    const existingIdem = store.getIdempotencyRecord(request.idempotencyKey)
    if (existingIdem) {
      if (existingIdem.operation !== 'apply' || existingIdem.requestHash !== requestHash) {
        throw new RegistryConflictError(
          'Idempotency key already used with a different request payload',
        )
      }
      const saved = JSON.parse(existingIdem.responseJson) as RegistryApplyResult
      return {
        ...saved,
        applied: false,
        noOp: true,
      }
    }

    const current = store.getSnapshot([])
    if (request.expectedRevision !== current.revision) {
      throw new RegistryConflictError(
        `Revision conflict: expected ${request.expectedRevision}, current is ${current.revision}`,
      )
    }

    const diff = buildPlanDiff(current, request)
    if (!diff.canApply) {
      if (ledger) {
        const affectedProjects = new Set<string>(request.projects.map((p) => p.id))
        if (affectedProjects.size === 0) affectedProjects.add('global')
        for (const projectId of affectedProjects) {
          ledger.recordLedgerEvent({
            projectId,
            idempotencyKey: buildIdempotencyKey('registry', 'apply_denied', request.idempotencyKey, projectId),
            actor: { actorId: actorId ?? 'local-owner', actorKind: 'owner' },
            source: 'registry',
            action: 'registry.apply',
            eventType: 'policy_check',
            summary: `Registry proposal rejected by policy checks (${diff.violations.length} violation${diff.violations.length === 1 ? '' : 's'}).`,
            result: 'denied',
            highRisk: false,
            payload: {
              expectedRevision: request.expectedRevision,
              violationCodes: diff.violations.map((v) => v.code),
            },
          })
        }
      }
      throw new RegistryPolicyError('Registry proposal rejected by policy checks', diff)
    }

    if (!diff.hasChanges) {
      const noOpResult: RegistryApplyResult = {
        schemaVersion: 1,
        applied: false,
        noOp: true,
        revision: current.revision,
        diff,
      }
      store.saveIdempotencyRecord(request.idempotencyKey, 'apply', requestHash, noOpResult)
      return noOpResult
    }

    const newRevision = diff.targetRevision
    const nowIso = new Date(clock()).toISOString()
    const currentBindings = new Map(current.bindings.map((b) => [b.bindingId, b]))
    const itemByBindingId = new Map<string, PlanDiffItem>()
    const changedProjectIds = new Set<string>()
    const changedProfileIds = new Set<string>()
    for (const item of diff.items) {
      if (item.kind === 'binding') {
        itemByBindingId.set(item.id, item)
      }
      if (item.classification === 'unchanged') continue
      if (
        item.classification === 'missing_access' &&
        item.kind === 'project' &&
        stableStringify(item.before) === stableStringify(item.after)
      ) {
        continue
      }
      if (item.kind === 'project') changedProjectIds.add(item.id)
      if (item.kind === 'profile') changedProfileIds.add(item.id)
    }

    const nextProjects = request.projects.map((project) =>
      changedProjectIds.has(project.id) ? { ...project, revision: newRevision } : project,
    )

    const retiredBindingIds: string[] = []
    const nextBindings: ProjectBindingConfig[] = []
    const proposedIds = new Set<string>()

    for (const binding of request.bindings) {
      proposedIds.add(binding.bindingId)
      const before = currentBindings.get(binding.bindingId)
      const diffItem = itemByBindingId.get(binding.bindingId)

      if (binding.status === 'retired') {
        if (!before || before.status !== 'retired') {
          retiredBindingIds.push(binding.bindingId)
        }
        nextBindings.push({
          ...binding,
          status: 'retired',
          retiredAt: binding.retiredAt ?? before?.retiredAt ?? nowIso,
          retirementReason:
            binding.retirementReason ?? before?.retirementReason ?? 'Retired via registry apply.',
          pinnedRevision: before?.pinnedRevision ?? binding.pinnedRevision,
        })
        continue
      }

      const isCreatedOrUpdated =
        diffItem?.classification === 'create' ||
        diffItem?.classification === 'update' ||
        diffItem?.classification === 'missing_access'
      const upstreamChanged =
        changedProjectIds.has(binding.projectId) || changedProfileIds.has(binding.profileId)

      nextBindings.push({
        ...binding,
        // Keep unchanged active bindings pinned at their prior revision;
        // advance pins when the binding or its project/profile changed.
        pinnedRevision:
          isCreatedOrUpdated || upstreamChanged
            ? newRevision
            : (before?.pinnedRevision ?? binding.pinnedRevision),
        retiredAt: null,
        retirementReason: null,
      })
    }

    // Preserve any existing bindings omitted from request (retiring active ones).
    for (const existingBinding of current.bindings) {
      if (!proposedIds.has(existingBinding.bindingId)) {
        if (existingBinding.status === 'active') {
          retiredBindingIds.push(existingBinding.bindingId)
          nextBindings.push({
            ...existingBinding,
            status: 'retired',
            retiredAt: nowIso,
            retirementReason: 'Retired (omitted from applied registry revision).',
          })
        } else {
          nextBindings.push(existingBinding)
        }
      }
    }

    const result: RegistryApplyResult = {
      schemaVersion: 1,
      applied: true,
      noOp: false,
      revision: newRevision,
      diff,
    }

    if (ledger) {
      const affectedProjectIds = new Set<string>(changedProjectIds)
      for (const binding of nextBindings) {
        const diffItem = itemByBindingId.get(binding.bindingId)
        if (diffItem && diffItem.classification !== 'unchanged') {
          affectedProjectIds.add(binding.projectId)
        }
      }
      if (affectedProjectIds.size === 0) {
        for (const project of nextProjects) {
          affectedProjectIds.add(project.id)
        }
      }
      if (affectedProjectIds.size === 0) {
        affectedProjectIds.add('global')
      }
      for (const projectId of affectedProjectIds) {
        const hasProjectChange = changedProjectIds.has(projectId)
        const changedBindingsForProject = nextBindings.filter((b) => {
          const item = itemByBindingId.get(b.bindingId)
          return b.projectId === projectId && item && item.classification !== 'unchanged'
        })
        const projectItem = nextProjects.find((p) => p.id === projectId)
        ledger.recordLedgerEvent({
          projectId,
          idempotencyKey: buildIdempotencyKey('registry', 'apply', request.idempotencyKey, projectId),
          timestamp: nowIso,
          actor: { actorId: actorId ?? 'local-owner', actorKind: 'owner' },
          correlationId: request.idempotencyKey,
          source: 'registry',
          action: 'registry.apply',
          eventType: hasProjectChange ? 'policy_check' : 'assignment',
          summary: `Registry revision ${newRevision} applied (${changedBindingsForProject.length} binding change${changedBindingsForProject.length === 1 ? '' : 's'}, ${changedProfileIds.size} profile change${changedProfileIds.size === 1 ? '' : 's'}).`,
          result: 'succeeded',
          highRisk: hasProjectChange || changedBindingsForProject.length > 0,
          pinnedVersions: buildPinnedVersions({
            policy: projectItem ? `registry@r${projectItem.revision}` : `registry@r${newRevision}`,
          }),
          payload: {
            revision: newRevision,
            changedProjectIds: Array.from(changedProjectIds),
            changedProfileIds: Array.from(changedProfileIds),
            changedBindingIds: changedBindingsForProject.map((b) => b.bindingId),
            retiredBindingIds: retiredBindingIds.filter((id) =>
              nextBindings.some((b) => b.bindingId === id && b.projectId === projectId),
            ),
          },
        })
      }
    }

    store.applyRevisionState({
      newRevision,
      projects: nextProjects,
      profiles: request.profiles,
      skills: collectSkills(current.skills, request.profiles),
      bindings: nextBindings,
      retiredBindingIds,
      diff,
      idempotencyKey: request.idempotencyKey,
      requestHash,
      response: result,
      actorId,
    })

    return result
  }

  function retireBinding(
    bindingId: string,
    request: RetireBindingRequest,
    actorId: string | null = 'local-owner',
  ): RetireBindingResult {
    const requestHash = hashRequestPayload({
      bindingId,
      expectedRevision: request.expectedRevision,
      reason: request.reason,
    })

    const existingIdem = store.getIdempotencyRecord(request.idempotencyKey)
    if (existingIdem) {
      if (existingIdem.operation !== 'retire' || existingIdem.requestHash !== requestHash) {
        throw new RegistryConflictError(
          'Idempotency key already used with a different request payload',
        )
      }
      const saved = JSON.parse(existingIdem.responseJson) as RetireBindingResult
      return {
        ...saved,
        applied: false,
        noOp: true,
      }
    }

    const currentRev = store.getRevision()
    if (request.expectedRevision !== currentRev) {
      throw new RegistryConflictError(
        `Revision conflict: expected ${request.expectedRevision}, current is ${currentRev}`,
      )
    }

    const existing = store.getBinding(bindingId)
    if (!existing) {
      throw new RegistryNotFoundError(`Binding "${bindingId}" not found`)
    }

    if (existing.status === 'retired') {
      const noOp: RetireBindingResult = {
        schemaVersion: 1,
        applied: false,
        noOp: true,
        revision: currentRev,
        binding: existing,
        closedLeaseCount: 0,
      }
      store.saveIdempotencyRecord(request.idempotencyKey, 'retire', requestHash, noOp)
      return noOp
    }

    const newRevision = currentRev + 1
    if (ledger) {
      const profile = store.getSnapshot([]).profiles.find((p) => p.id === existing.profileId) ?? null
      ledger.recordLedgerEvent({
        projectId: existing.projectId,
        idempotencyKey: buildIdempotencyKey('registry', 'retire_binding', request.idempotencyKey, bindingId),
        actor: { actorId: actorId ?? 'local-owner', actorKind: 'owner' },
        correlationId: bindingId,
        source: 'registry',
        action: 'registry.retire_binding',
        eventType: 'override',
        summary: `Retired binding "${bindingId}" (${existing.role}) at revision ${newRevision}.`,
        statedRationale: request.reason,
        result: 'succeeded',
        highRisk: true,
        pinnedVersions: buildPinnedVersions({
          profile,
          binding: existing,
          policy: `registry@r${newRevision}`,
        }),
        payload: {
          bindingId,
          profileId: existing.profileId,
          role: existing.role,
          previousRevision: currentRev,
          revision: newRevision,
        },
      })
    }
    let response!: RetireBindingResult
    store.retireBindingRecord({
      bindingId,
      newRevision,
      reason: request.reason,
      idempotencyKey: request.idempotencyKey,
      requestHash,
      actorId,
      buildResponse: ({ binding, revision, closedLeaseCount }) => {
        response = {
          schemaVersion: 1,
          applied: true,
          noOp: false,
          revision,
          binding,
          closedLeaseCount,
        }
        return response
      },
    })

    return response
  }

  function promoteReviewer(
    bindingId: string,
    request: PromoteReviewerRequest,
    actorId: string | null = 'local-owner',
  ): PromoteReviewerResult {
    if (!actorId) {
      throw new RegistryRequestError('Owner actor identity is required for reviewer promotion')
    }

    const requestHash = hashRequestPayload({
      bindingId,
      expectedRevision: request.expectedRevision,
      evidenceSummary: request.evidenceSummary,
      missedDefects: request.missedDefects,
      falsePositives: request.falsePositives,
    })

    const existingIdem = store.getIdempotencyRecord(request.idempotencyKey)
    if (existingIdem) {
      if (
        existingIdem.operation !== 'promote_reviewer' ||
        existingIdem.requestHash !== requestHash
      ) {
        throw new RegistryConflictError(
          'Idempotency key already used with a different request payload',
        )
      }
      const saved = JSON.parse(existingIdem.responseJson) as PromoteReviewerResult
      return {
        ...saved,
        applied: false,
        noOp: true,
      }
    }

    const currentRev = store.getRevision()
    if (request.expectedRevision !== currentRev) {
      throw new RegistryConflictError(
        `Revision conflict: expected ${request.expectedRevision}, current is ${currentRev}`,
      )
    }

    const existing = store.getBinding(bindingId)
    if (!existing) {
      throw new RegistryNotFoundError(`Binding "${bindingId}" not found`)
    }

    if (existing.status !== 'active') {
      throw new RegistryPolicyError(
        `Cannot promote non-active binding "${bindingId}" (status: ${existing.status})`,
      )
    }

    if (existing.reviewMode !== 'shadow') {
      throw new RegistryPolicyError(
        `Binding "${bindingId}" is not in shadow review mode (current: ${existing.reviewMode})`,
      )
    }

    const newRevision = currentRev + 1
    if (ledger) {
      const profile = store.getSnapshot([]).profiles.find((p) => p.id === existing.profileId) ?? null
      ledger.recordLedgerEvent({
        projectId: existing.projectId,
        idempotencyKey: buildIdempotencyKey('registry', 'promote_reviewer', request.idempotencyKey, bindingId),
        actor: { actorId, actorKind: 'owner' },
        correlationId: bindingId,
        source: 'registry',
        action: 'registry.promote_reviewer',
        eventType: 'review',
        summary: `Promoted reviewer binding "${bindingId}" (${existing.role}) from shadow to active at revision ${newRevision}.`,
        statedRationale: request.evidenceSummary,
        result: 'succeeded',
        highRisk: true,
        pinnedVersions: buildPinnedVersions({
          profile,
          binding: existing,
          policy: `registry@r${newRevision}`,
        }),
        payload: {
          bindingId,
          profileId: existing.profileId,
          role: existing.role,
          previousMode: existing.reviewMode,
          newMode: 'active',
          missedDefects: request.missedDefects,
          falsePositives: request.falsePositives,
          revision: newRevision,
        },
      })
    }
    let response!: PromoteReviewerResult
    store.promoteReviewerRecord({
      bindingId,
      newRevision,
      evidenceSummary: request.evidenceSummary,
      missedDefects: request.missedDefects,
      falsePositives: request.falsePositives,
      idempotencyKey: request.idempotencyKey,
      requestHash,
      actorId,
      buildResponse: ({ binding, revision }) => {
        response = {
          schemaVersion: 1,
          applied: true,
          noOp: false,
          revision,
          binding,
        }
        return response
      },
    })

    return response
  }

  return {
    getSnapshot,
    plan,
    apply,
    retireBinding,
    promoteReviewer,
  }
}
