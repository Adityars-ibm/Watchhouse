// Synthetic planning for offline edits and the loopback demo only. Live policy comes from /plan.
import {
  registryFixture,
  retiredBindingFixture,
  planTightenedPostureFixture,
  planEscalationRejectedFixture,
  planMissingIsolationFixture,
  planUnchangedReapplyFixture,
} from '../../contracts/registry-fixtures.ts'
import type {
  RegistrySnapshot,
  RegistryPlanRequest,
  RegistryPlanDiff,
  ProjectBindingConfig,
  EffectivePolicyPreview,
  PlanDiffItem,
  PolicyViolation,
} from '../../contracts/registry-v1.ts'

export const scenarios = [
  'Registry',
  'Tightened posture',
  'Rejected escalation',
  'Missing isolation',
  'Unchanged reapply',
  'Retired binding',
] as const
export type Scenario = (typeof scenarios)[number]

export function proposal(snapshot: RegistrySnapshot): RegistryPlanRequest {
  const { revision: expectedRevision, projects, profiles, bindings } = snapshot
  return { expectedRevision, projects, profiles, bindings }
}
export function fixtureScenario(name: Scenario) {
  const snapshot = structuredClone(
    name === 'Retired binding' ? retiredBindingFixture() : registryFixture(),
  )
  const draft = structuredClone(proposal(snapshot))
  let plan: RegistryPlanDiff | null = null
  if (name === 'Tightened posture') {
    plan = planTightenedPostureFixture()
    const flavour = draft.bindings[0].flavour
    flavour.version = '1.3.0'
    flavour.maxSpendUsd = 3
    flavour.additionalEvidence.push('ledger_diff')
  } else if (name === 'Rejected escalation') {
    plan = planEscalationRejectedFixture()
    const flavour = draft.bindings[2].flavour
    flavour.maxSpendUsd = 25
    flavour.restrictActionsTo?.push('merge_pr')
  } else if (name === 'Missing isolation') {
    // Only a proposed agent and project are given. Do not infer a profile or grant.
    plan = planMissingIsolationFixture()
  } else if (name === 'Unchanged reapply') plan = planUnchangedReapplyFixture()
  return { snapshot, draft, plan }
}

const examples = registryFixture()
const baseline = planUnchangedReapplyFixture().effectivePreviews
const tightened = fixtureScenario('Tightened posture')

function preview(
  draft: RegistryPlanRequest,
  b: ProjectBindingConfig,
): EffectivePolicyPreview {
  const project = draft.projects.find((x) => x.id === b.projectId)!
  const profile = draft.profiles.find((x) => x.id === b.profileId)!
  // The fixture carries effective caps beyond the editable inputs. Preserve its
  // supplied result for unmodified examples, including after a revision bump.
  if (
    same(
      project,
      examples.projects.find((x) => x.id === project.id),
    ) &&
    same(
      profile,
      examples.profiles.find((x) => x.id === profile.id),
    )
  ) {
    const matches = (x: ProjectBindingConfig) =>
      x.bindingId === b.bindingId &&
      same(x, { ...b, pinnedRevision: x.pinnedRevision })
    const provided = examples.bindings.some(matches)
      ? baseline
      : tightened.draft.bindings.some(matches)
        ? tightened.plan?.effectivePreviews
        : undefined
    const match = provided?.find((v) => v.bindingId === b.bindingId)
    if (match) return match
  }
  const f = b.flavour,
    l = project.limits
  return {
    bindingId: b.bindingId,
    projectId: b.projectId,
    profileId: b.profileId,
    pinnedVersions: {
      profileRevision: profile.revision,
      personalityVersion: profile.personality.version,
      preset: profile.preset,
      flavourVersion: f.version,
      skillVersions: Object.fromEntries(
        profile.skills.map((s) => [s.id, s.version]),
      ),
    },
    effectiveActions: l.allowedActions.filter(
      (a) => !f.restrictActionsTo || f.restrictActionsTo.includes(a),
    ),
    requiredEvidence: [
      ...new Set([...l.requiredEvidence, ...f.additionalEvidence]),
    ],
    effectiveLimits: {
      maxSpendUsd: Math.min(l.maxSpendUsd, f.maxSpendUsd ?? Infinity),
      maxTokens: Math.min(l.maxTokens, f.maxTokens ?? Infinity),
      maxConcurrentRuns: Math.min(
        l.maxConcurrentRuns,
        profile.maxConcurrentRuns,
      ),
    },
    renderedSummary:
      [profile.name, b.role, profile.preset, project.name, f.label].join(
        ' · ',
      ) +
      '. ' +
      f.instructionsSummary,
  }
}
// Form field order is independent of the server's JSON property order.
function canonical(value: unknown) {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((key) => [key, v[key]]),
        )
      : v,
  )
}
export const same = (a: unknown, b: unknown) => canonical(a) === canonical(b)
export function fixturePlan(
  base: RegistrySnapshot,
  draft: RegistryPlanRequest,
): RegistryPlanDiff {
  const items: PlanDiffItem[] = [],
    violations: PolicyViolation[] = []
  function compare(
    kind: PlanDiffItem['kind'],
    id: string,
    before: PlanDiffItem['before'],
    after: NonNullable<PlanDiffItem['after']>,
  ) {
    const classification = !before
      ? 'create'
      : same(before, after)
        ? 'unchanged'
        : 'update'
    const row: PlanDiffItem = {
      kind,
      id,
      classification,
      summary: id + ' · ' + kind,
      before,
      after,
    }
    items.push(row)
    return row
  }
  for (const p of draft.projects) {
    const old = base.projects.find((x) => x.id === p.id)
    const row = compare('project', p.id, old ?? null, p)
    if (
      old &&
      (p.limits.allowedActions.some(
        (a) => !old.limits.allowedActions.includes(a),
      ) ||
        old.limits.requiredEvidence.some(
          (e) => !p.limits.requiredEvidence.includes(e),
        ) ||
        p.limits.maxSpendUsd > old.limits.maxSpendUsd ||
        p.limits.maxTokens > old.limits.maxTokens ||
        p.limits.maxConcurrentRuns > old.limits.maxConcurrentRuns)
    ) {
      row.classification = 'rejected_escalation'
      violations.push({
        projectId: p.id,
        bindingId: null,
        code: 'privilege_escalation',
        message: 'Keep existing project ceilings and required evidence.',
      })
    }
  }
  for (const p of draft.profiles)
    compare(
      'profile',
      p.id,
      base.profiles.find((x) => x.id === p.id) ?? null,
      p,
    )
  const effectivePreviews: EffectivePolicyPreview[] = []
  for (const b of draft.bindings) {
    if (b.status === 'retired') continue
    const old = base.bindings.find((x) => x.bindingId === b.bindingId)
    const row = compare('binding', b.bindingId, old ?? null, b)
    const p = draft.projects.find((x) => x.id === b.projectId)!
    const profile = draft.profiles.find((x) => x.id === b.profileId)!
    const { flavour: f, isolation: i } = b
    const reject = (code: PolicyViolation['code'], message: string) => {
      row.classification =
        code === 'missing_isolation'
          ? 'blocked_isolation'
          : 'rejected_escalation'
      violations.push({
        bindingId: b.bindingId,
        projectId: b.projectId,
        code,
        message,
      })
    }
    if (
      f.restrictActionsTo?.some((a) => !p.limits.allowedActions.includes(a)) ||
      (f.maxTokens ?? 0) > p.limits.maxTokens ||
      (f.maxSpendUsd ?? 0) > p.limits.maxSpendUsd
    )
      reject(
        'privilege_escalation',
        'Actions and caps must stay within project limits.',
      )
    if (
      profile.preset === 'fast' &&
      (!f.reversibleOnly || p.riskTier === 'high')
    )
      reject(
        'fast_preset_non_reversible',
        'Fast requires reversible work outside high-risk projects.',
      )
    if (
      !i.proof ||
      !i.verified ||
      i.credentialBoundary !== 'isolated' ||
      draft.bindings.some(
        (other) =>
          other !== b &&
          other.status !== 'retired' &&
          (other.damAgentId === b.damAgentId ||
            (other.projectId !== b.projectId &&
              other.isolation.boundaryId === i.boundaryId)),
      )
    )
      reject(
        'missing_isolation',
        'Use a separate agent and an isolated boundary with verified proof.',
      )
    effectivePreviews.push(preview(draft, b))
  }
  const changes = items.filter((row) => row.classification !== 'unchanged')
  return {
    schemaVersion: 1,
    baseRevision: base.revision,
    targetRevision: base.revision + Number(!!changes.length),
    canApply: !violations.length,
    hasChanges: !!changes.length,
    items: changes.length ? changes : items,
    violations,
    effectivePreviews,
  }
}

export function updatedFixture(
  base: RegistrySnapshot,
  draft: RegistryPlanRequest,
): RegistrySnapshot {
  const revision = base.revision + 1
  return {
    ...base,
    revision,
    projects: draft.projects,
    profiles: draft.profiles,
    bindings: draft.bindings.map((b) =>
      b.status === 'retired' ||
      same(
        b,
        base.bindings.find((old) => old.bindingId === b.bindingId),
      )
        ? b
        : { ...b, status: 'active', pinnedRevision: revision },
    ),
    discoveredAgents: base.discoveredAgents.map((a) => ({
      ...a,
      alreadyBoundToProjectId:
        draft.bindings.find(
          (b) => b.status !== 'retired' && b.damAgentId === a.damAgentId,
        )?.projectId ?? a.alreadyBoundToProjectId,
    })),
  }
}
