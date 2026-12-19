import type {
  DiscoveredDamAgent,
  EffectivePolicyPreview,
  PolicyViolation,
  PolicyViolationCode,
  ProfileConfig,
  ProjectBindingConfig,
  ProjectConfig,
  RegistrySnapshot,
} from '../../contracts/registry-v1.ts'
import { isValidCredentialRefShape } from './validation.ts'

export type PolicyEvaluationResult = {
  violations: PolicyViolation[]
  effectivePreviews: EffectivePolicyPreview[]
  bindingViolationCodes: Map<string, Set<PolicyViolationCode>>
  projectViolationCodes: Map<string, Set<PolicyViolationCode>>
}

function uniqueOrdered(items: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

function addCode(
  map: Map<string, Set<PolicyViolationCode>>,
  key: string,
  code: PolicyViolationCode,
): void {
  let set = map.get(key)
  if (!set) {
    set = new Set<PolicyViolationCode>()
    map.set(key, set)
  }
  set.add(code)
}

function pushViolation(
  violations: PolicyViolation[],
  bindingCodes: Map<string, Set<PolicyViolationCode>>,
  projectCodes: Map<string, Set<PolicyViolationCode>>,
  violation: PolicyViolation,
): void {
  violations.push(violation)
  if (violation.bindingId) {
    addCode(bindingCodes, violation.bindingId, violation.code)
  }
  if (violation.projectId) {
    addCode(projectCodes, violation.projectId, violation.code)
  }
}

export function composeEffectivePolicy(
  binding: ProjectBindingConfig,
  project: ProjectConfig,
  profile: ProfileConfig,
): {
  preview: EffectivePolicyPreview
  violations: PolicyViolation[]
} {
  const localViolations: PolicyViolation[] = []
  const projectActions = uniqueOrdered(project.limits.allowedActions)
  const projectActionSet = new Set(projectActions)

  let effectiveActions = projectActions
  if (binding.flavour.restrictActionsTo !== undefined) {
    const requestedActions = uniqueOrdered(binding.flavour.restrictActionsTo)
    const expandedActions = requestedActions.filter((action) => !projectActionSet.has(action))
    if (expandedActions.length > 0) {
      localViolations.push({
        code: 'privilege_escalation',
        bindingId: binding.bindingId,
        projectId: project.id,
        message: `Proposed overlay expands allowedActions (${expandedActions.join(', ')}) beyond project ceiling.`,
      })
    }
    effectiveActions = projectActions.filter((action) => requestedActions.includes(action))
    if (requestedActions.length === 0 || (effectiveActions.length === 0 && expandedActions.length === 0)) {
      localViolations.push({
        code: 'incompatible_overlay',
        bindingId: binding.bindingId,
        projectId: project.id,
        message: 'Flavour restrictActionsTo intersection with project allowedActions is empty.',
      })
    }
  }

  const requiredEvidence = uniqueOrdered([
    ...project.limits.requiredEvidence,
    ...binding.flavour.additionalEvidence,
  ])

  if (
    binding.flavour.maxSpendUsd !== undefined &&
    binding.flavour.maxSpendUsd > project.limits.maxSpendUsd
  ) {
    localViolations.push({
      code: 'privilege_escalation',
      bindingId: binding.bindingId,
      projectId: project.id,
      message: `Proposed maxSpendUsd ($${binding.flavour.maxSpendUsd}) exceeds ${project.name} project limit ($${project.limits.maxSpendUsd}).`,
    })
  }

  if (
    binding.flavour.maxTokens !== undefined &&
    binding.flavour.maxTokens > project.limits.maxTokens
  ) {
    localViolations.push({
      code: 'privilege_escalation',
      bindingId: binding.bindingId,
      projectId: project.id,
      message: `Proposed maxTokens (${binding.flavour.maxTokens}) exceeds ${project.name} project limit (${project.limits.maxTokens}).`,
    })
  }

  if (
    profile.preset === 'fast' &&
    (binding.flavour.reversibleOnly !== true || project.riskTier === 'high')
  ) {
    localViolations.push({
      code: 'fast_preset_non_reversible',
      bindingId: binding.bindingId,
      projectId: project.id,
      message: `Preset "fast" is disallowed for ${project.riskTier}-risk or non-reversible flavour "${binding.flavour.id}".`,
    })
  }

  const effectiveLimits = {
    maxSpendUsd: Math.min(
      project.limits.maxSpendUsd,
      binding.flavour.maxSpendUsd ?? project.limits.maxSpendUsd,
    ),
    maxTokens: Math.min(
      project.limits.maxTokens,
      binding.flavour.maxTokens ?? project.limits.maxTokens,
    ),
    maxConcurrentRuns: Math.min(
      project.limits.maxConcurrentRuns,
      profile.maxConcurrentRuns,
    ),
  }

  const skillVersions: Record<string, string> = {}
  for (const skill of profile.skills) {
    skillVersions[skill.id] = skill.version
  }

  const modeNote = binding.reviewMode === 'shadow' ? ', shadow mode' : ''
  const renderedSummary = `${profile.name} · ${binding.role} (${profile.preset}${modeNote}) in ${project.name} with ${binding.flavour.label.toLowerCase()} overlay v${binding.flavour.version}.`

  return {
    preview: {
      bindingId: binding.bindingId,
      projectId: project.id,
      profileId: profile.id,
      pinnedVersions: {
        profileRevision: profile.revision,
        personalityVersion: profile.personality.version,
        preset: profile.preset,
        flavourVersion: binding.flavour.version,
        skillVersions,
      },
      effectiveActions,
      requiredEvidence,
      effectiveLimits,
      renderedSummary,
    },
    violations: localViolations,
  }
}

export function evaluateRegistryPolicy(params: {
  current: RegistrySnapshot
  proposed: {
    projects: ProjectConfig[]
    profiles: ProfileConfig[]
    bindings: ProjectBindingConfig[]
  }
  discoveredAgents?: DiscoveredDamAgent[]
}): PolicyEvaluationResult {
  const { current, proposed } = params
  const violations: PolicyViolation[] = []
  const effectivePreviews: EffectivePolicyPreview[] = []
  const bindingViolationCodes = new Map<string, Set<PolicyViolationCode>>()
  const projectViolationCodes = new Map<string, Set<PolicyViolationCode>>()

  const currentProjectsById = new Map(current.projects.map((p) => [p.id, p]))
  const proposedProjectsById = new Map<string, ProjectConfig>()
  const proposedProfilesById = new Map<string, ProfileConfig>()

  // 1. Validate projects (duplicate IDs, CredentialRef hygiene, evidence floor).
  for (const project of proposed.projects) {
    if (proposedProjectsById.has(project.id)) {
      pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
        code: 'incompatible_overlay',
        bindingId: null,
        projectId: project.id,
        message: `Duplicate project ID "${project.id}".`,
      })
      continue
    }
    proposedProjectsById.set(project.id, project)

    for (const ref of project.credentialRefs) {
      const check = isValidCredentialRefShape(ref)
      if (!check.ok) {
        pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
          code: 'invalid_credential_ref',
          bindingId: null,
          projectId: project.id,
          message: check.reason,
        })
      }
    }

    const existingProject = currentProjectsById.get(project.id)
    if (existingProject) {
      const nextEvidence = new Set(project.limits.requiredEvidence)
      const dropped = existingProject.limits.requiredEvidence.filter(
        (ev) => !nextEvidence.has(ev),
      )
      if (dropped.length > 0) {
        pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
          code: 'privilege_escalation',
          bindingId: null,
          projectId: project.id,
          message: `Project "${project.id}" cannot drop requiredEvidence (${dropped.join(', ')}).`,
        })
      }
    }
  }

  // 2. Validate profiles (duplicate IDs).
  for (const profile of proposed.profiles) {
    if (proposedProfilesById.has(profile.id)) {
      pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
        code: 'incompatible_overlay',
        bindingId: null,
        projectId: null,
        message: `Duplicate profile ID "${profile.id}".`,
      })
      continue
    }
    proposedProfilesById.set(profile.id, profile)
  }

  // 3. Evaluate bindings: duplicate IDs, overlay composition, isolation, cross-project capacity.
  const seenBindingIds = new Set<string>()
  const damAgentToBinding = new Map<string, ProjectBindingConfig>()
  const boundaryIdToProject = new Map<string, { projectId: string; bindingId: string }>()
  const proofToProject = new Map<string, { projectId: string; bindingId: string }>()
  const activeBindingsByProfile = new Map<string, ProjectBindingConfig[]>()

  for (const binding of proposed.bindings) {
    if (seenBindingIds.has(binding.bindingId)) {
      pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
        code: 'incompatible_overlay',
        bindingId: binding.bindingId,
        projectId: binding.projectId,
        message: `Duplicate binding ID "${binding.bindingId}".`,
      })
      continue
    }
    seenBindingIds.add(binding.bindingId)

    // Retired bindings are retained for audit history and do not consume capacity
    // or require active isolation verification.
    if (binding.status === 'retired') {
      continue
    }

    const project = proposedProjectsById.get(binding.projectId)
    const profile = proposedProfilesById.get(binding.profileId)

    if (!project) {
      pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
        code: 'incompatible_overlay',
        bindingId: binding.bindingId,
        projectId: binding.projectId,
        message: `Binding "${binding.bindingId}" references unknown project "${binding.projectId}".`,
      })
    }
    if (!profile) {
      pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
        code: 'incompatible_overlay',
        bindingId: binding.bindingId,
        projectId: binding.projectId,
        message: `Binding "${binding.bindingId}" references unknown profile "${binding.profileId}".`,
      })
    }

    // Strict isolation checks.
    const hasVerifiedIsolation =
      binding.isolation.credentialBoundary === 'isolated' &&
      binding.isolation.workspaceType !== 'shared_workspace' &&
      binding.isolation.verified === true &&
      typeof binding.isolation.proof === 'string' &&
      binding.isolation.proof.trim().length > 0

    if (!hasVerifiedIsolation) {
      pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
        code: 'missing_isolation',
        bindingId: binding.bindingId,
        projectId: binding.projectId,
        message: 'Binding blocked: credentialBoundary must be isolated with a verified proof.',
      })
    }

    const existingDamOwner = damAgentToBinding.get(binding.damAgentId)
    if (existingDamOwner) {
      pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
        code: 'missing_isolation',
        bindingId: binding.bindingId,
        projectId: binding.projectId,
        message: `DAM agent "${binding.damAgentId}" is already bound to "${existingDamOwner.bindingId}"; separate damAgentId required per binding.`,
      })
    } else {
      damAgentToBinding.set(binding.damAgentId, binding)
    }

    const existingBoundary = boundaryIdToProject.get(binding.isolation.boundaryId)
    if (existingBoundary && existingBoundary.projectId !== binding.projectId) {
      pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
        code: 'missing_isolation',
        bindingId: binding.bindingId,
        projectId: binding.projectId,
        message: `Isolation boundary "${binding.isolation.boundaryId}" cannot be shared across projects "${existingBoundary.projectId}" and "${binding.projectId}".`,
      })
    } else if (!existingBoundary) {
      boundaryIdToProject.set(binding.isolation.boundaryId, {
        projectId: binding.projectId,
        bindingId: binding.bindingId,
      })
    }

    if (typeof binding.isolation.proof === 'string' && binding.isolation.proof.trim().length > 0) {
      const normalizedProof = binding.isolation.proof.trim()
      const existingProof = proofToProject.get(normalizedProof)
      if (existingProof && existingProof.projectId !== binding.projectId) {
        pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
          code: 'missing_isolation',
          bindingId: binding.bindingId,
          projectId: binding.projectId,
          message: `Isolation proof cannot be reused across projects "${existingProof.projectId}" and "${binding.projectId}".`,
        })
      } else if (!existingProof) {
        proofToProject.set(normalizedProof, {
          projectId: binding.projectId,
          bindingId: binding.bindingId,
        })
      }
    }

    // Track profile capacity across projects.
    if (profile) {
      let list = activeBindingsByProfile.get(profile.id)
      if (!list) {
        list = []
        activeBindingsByProfile.set(profile.id, list)
      }
      list.push(binding)
    }

    // Compose 4-layer policy overlay.
    if (project && profile) {
      const composed = composeEffectivePolicy(binding, project, profile)
      effectivePreviews.push(composed.preview)
      for (const v of composed.violations) {
        pushViolation(violations, bindingViolationCodes, projectViolationCodes, v)
      }
    }
  }

  // 4. Enforce profile capacity across projects.
  for (const [profileId, activeBindings] of activeBindingsByProfile.entries()) {
    const profile = proposedProfilesById.get(profileId)
    if (!profile) continue
    if (activeBindings.length > profile.maxConcurrentRuns) {
      for (let i = profile.maxConcurrentRuns; i < activeBindings.length; i += 1) {
        const excess = activeBindings[i]
        pushViolation(violations, bindingViolationCodes, projectViolationCodes, {
          code: 'capacity_exceeded',
          bindingId: excess.bindingId,
          projectId: excess.projectId,
          message: `Profile "${profile.id}" exceeds maxConcurrentRuns (${profile.maxConcurrentRuns}) across projects (${activeBindings.length} active bindings).`,
        })
      }
    }
  }

  return {
    violations,
    effectivePreviews,
    bindingViolationCodes,
    projectViolationCodes,
  }
}
