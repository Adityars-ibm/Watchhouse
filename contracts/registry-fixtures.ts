import type {
  EffectivePolicyPreview,
  RegistryPlanDiff,
  RegistrySnapshot,
  SkillRef,
} from './registry-v1.ts'

const DEFAULT_NOW = Date.parse('2026-12-19T11:00:00Z')

const BASE_SKILLS: SkillRef[] = [
  {
    id: 'recall-handoff',
    version: '1.0.0',
    name: 'Recall & Handoff',
    summary: 'Reads recent handoffs, decisions, and drift before starting work.',
    hasExample: true,
    hasRegressionTest: true,
  },
  {
    id: 'pr-protocol',
    version: '1.0.0',
    name: 'PR Protocol',
    summary: 'Maps scenario deltas to tests and prepares structured review evidence.',
    hasExample: true,
    hasRegressionTest: true,
  },
  {
    id: 'review-evidence',
    version: '1.0.0',
    name: 'Review Evidence',
    summary: 'Records scope checked, omissions, severity, and independent verdict.',
    hasExample: true,
    hasRegressionTest: true,
  },
  {
    id: 'openspec-authoring',
    version: '1.0.0',
    name: 'OpenSpec Authoring',
    summary: 'Drafts strict change proposals, design notes, and scenario deltas.',
    hasExample: true,
    hasRegressionTest: true,
  },
]

function baseEffectivePreviews(): EffectivePolicyPreview[] {
  return [
    {
      bindingId: 'agent-atlas-ada',
      projectId: 'atlas',
      profileId: 'ada',
      pinnedVersions: {
        profileRevision: 2,
        personalityVersion: '1.1.0',
        preset: 'cautious',
        flavourVersion: '1.2.0',
        skillVersions: {
          'recall-handoff': '1.0.0',
          'pr-protocol': '1.0.0',
        },
      },
      effectiveActions: ['observe', 'read_repo', 'propose_patch'],
      requiredEvidence: ['unit_tests', 'scenario_map', 'idempotency', 'rollback', 'audit_trail'],
      effectiveLimits: {
        maxSpendUsd: 5,
        maxTokens: 200_000,
        maxConcurrentRuns: 1,
      },
      renderedSummary:
        'Ada · backend (cautious) in Atlas with payments overlay: idempotency, rollback, and audit trail required.',
    },
    {
      bindingId: 'agent-beacon-ada',
      projectId: 'beacon',
      profileId: 'ada',
      pinnedVersions: {
        profileRevision: 2,
        personalityVersion: '1.1.0',
        preset: 'cautious',
        flavourVersion: '1.0.0',
        skillVersions: {
          'recall-handoff': '1.0.0',
          'pr-protocol': '1.0.0',
        },
      },
      effectiveActions: ['observe', 'read_repo', 'propose_patch'],
      requiredEvidence: ['unit_tests', 'scenario_map'],
      effectiveLimits: {
        maxSpendUsd: 8,
        maxTokens: 300_000,
        maxConcurrentRuns: 2,
      },
      renderedSummary:
        'Ada · backend (cautious) in Beacon with standard overlay: no payments evidence required.',
    },
    {
      bindingId: 'agent-atlas-nova',
      projectId: 'atlas',
      profileId: 'nova',
      pinnedVersions: {
        profileRevision: 1,
        personalityVersion: '1.0.0',
        preset: 'explorer',
        flavourVersion: '1.0.0',
        skillVersions: {
          'recall-handoff': '1.0.0',
          'openspec-authoring': '1.0.0',
        },
      },
      effectiveActions: ['observe', 'read_repo'],
      requiredEvidence: ['source_citations'],
      effectiveLimits: {
        maxSpendUsd: 4,
        maxTokens: 150_000,
        maxConcurrentRuns: 1,
      },
      renderedSummary: 'Nova · research (explorer) in Atlas with competitive research flavour.',
    },
    {
      bindingId: 'agent-atlas-sage',
      projectId: 'atlas',
      profileId: 'sage',
      pinnedVersions: {
        profileRevision: 1,
        personalityVersion: '1.0.0',
        preset: 'adversarial',
        flavourVersion: '1.0.0',
        skillVersions: {
          'recall-handoff': '1.0.0',
          'review-evidence': '1.0.0',
        },
      },
      effectiveActions: ['observe', 'read_repo'],
      requiredEvidence: ['repro_steps', 'severity_classification'],
      effectiveLimits: {
        maxSpendUsd: 3,
        maxTokens: 120_000,
        maxConcurrentRuns: 1,
      },
      renderedSummary:
        'Sage · qa (adversarial, shadow mode) in Atlas: findings visible, zero merge-gate vote authority.',
    },
  ]
}

export function registryFixture(now = DEFAULT_NOW): RegistrySnapshot {
  return {
    schemaVersion: 1,
    source: 'fixture',
    revision: 3,
    generatedAt: new Date(now).toISOString(),
    projects: [
      {
        id: 'atlas',
        name: 'Atlas',
        revision: 3,
        autonomyLevel: 0,
        riskTier: 'high',
        limits: {
          maxSpendUsd: 10,
          maxTokens: 400_000,
          maxConcurrentRuns: 2,
          requiredEvidence: ['unit_tests', 'scenario_map'],
          allowedActions: ['observe', 'read_repo', 'propose_patch'],
        },
        credentialRefs: [
          {
            id: 'cred-atlas-dam',
            kind: 'dam_connection',
            providerRef: 'dam://conn/atlas-observer',
            scope: 'read:atlas',
          },
        ],
      },
      {
        id: 'beacon',
        name: 'Beacon',
        revision: 2,
        autonomyLevel: 0,
        riskTier: 'medium',
        limits: {
          maxSpendUsd: 8,
          maxTokens: 300_000,
          maxConcurrentRuns: 2,
          requiredEvidence: ['unit_tests', 'scenario_map'],
          allowedActions: ['observe', 'read_repo', 'propose_patch'],
        },
        credentialRefs: [
          {
            id: 'cred-beacon-dam',
            kind: 'dam_connection',
            providerRef: 'dam://conn/beacon-observer',
            scope: 'read:beacon',
          },
        ],
      },
    ],
    profiles: [
      {
        id: 'ada',
        name: 'Ada',
        revision: 2,
        defaultRole: 'backend',
        personality: {
          version: '1.1.0',
          voice: 'Concise, explicit about invariants and failure paths.',
          values: ['correctness', 'reversibility', 'auditability'],
          workingStyle: 'Contract-first, small verifiable slices.',
          reviewLens: 'State transitions, idempotency, and rollback safety.',
          escalationCues: ['schema migration', 'credential scope change', 'money flow'],
        },
        preset: 'cautious',
        skills: [BASE_SKILLS[0], BASE_SKILLS[1]],
        maxConcurrentRuns: 2,
        reservedReviewPercent: 25,
      },
      {
        id: 'nova',
        name: 'Nova',
        revision: 1,
        defaultRole: 'research',
        personality: {
          version: '1.0.0',
          voice: 'Evidence-led, surfaces counterexamples before conclusions.',
          values: ['rigor', 'clarity', 'humility'],
          workingStyle: 'Source-cited briefs with confidence scores.',
          reviewLens: 'Missing counterevidence and unverified assumptions.',
          escalationCues: ['unverified external claim', 'license risk'],
        },
        preset: 'explorer',
        skills: [BASE_SKILLS[0], BASE_SKILLS[3]],
        maxConcurrentRuns: 1,
        reservedReviewPercent: 20,
      },
      {
        id: 'sage',
        name: 'Sage',
        revision: 1,
        defaultRole: 'qa',
        personality: {
          version: '1.0.0',
          voice: 'Direct, reproduces before filing.',
          values: ['independence', 'repeatability'],
          workingStyle: 'Negative-case testing and boundary checks.',
          reviewLens: 'Unchecked scenarios and silent fallback paths.',
          escalationCues: ['security boundary', 'flaky gate check'],
        },
        preset: 'adversarial',
        skills: [BASE_SKILLS[0], BASE_SKILLS[2]],
        maxConcurrentRuns: 1,
        reservedReviewPercent: 50,
      },
    ],
    bindings: [
      {
        bindingId: 'agent-atlas-ada',
        projectId: 'atlas',
        profileId: 'ada',
        damAgentId: 'agent-atlas-ada',
        role: 'backend',
        flavour: {
          id: 'payments',
          version: '1.2.0',
          label: 'Payments',
          additionalEvidence: ['idempotency', 'rollback', 'audit_trail'],
          maxSpendUsd: 5,
          maxTokens: 200_000,
          instructionsSummary: 'Require idempotency keys, rollback plan, and audit trail for every change.',
        },
        reviewMode: 'active',
        status: 'active',
        isolation: {
          boundaryId: 'env-atlas-01',
          workspaceType: 'container',
          credentialBoundary: 'isolated',
          proof: 'dam-container:atlas-isolated-v1',
          verified: true,
        },
        pinnedRevision: 3,
        retiredAt: null,
        retirementReason: null,
      },
      {
        bindingId: 'agent-beacon-ada',
        projectId: 'beacon',
        profileId: 'ada',
        damAgentId: 'agent-beacon-ada',
        role: 'backend',
        flavour: {
          id: 'standard',
          version: '1.0.0',
          label: 'Standard',
          additionalEvidence: [],
          instructionsSummary: 'Standard isolated backend workflow.',
        },
        reviewMode: 'active',
        status: 'active',
        isolation: {
          boundaryId: 'env-beacon-01',
          workspaceType: 'container',
          credentialBoundary: 'isolated',
          proof: 'dam-container:beacon-isolated-v1',
          verified: true,
        },
        pinnedRevision: 3,
        retiredAt: null,
        retirementReason: null,
      },
      {
        bindingId: 'agent-atlas-nova',
        projectId: 'atlas',
        profileId: 'nova',
        damAgentId: 'agent-atlas-nova',
        role: 'research',
        flavour: {
          id: 'competitive-research',
          version: '1.0.0',
          label: 'Competitive research',
          additionalEvidence: ['source_citations'],
          restrictActionsTo: ['observe', 'read_repo'],
          instructionsSummary: 'Read-only evidence gathering with citations and counterexamples.',
        },
        reviewMode: 'active',
        status: 'active',
        isolation: {
          boundaryId: 'env-atlas-02',
          workspaceType: 'container',
          credentialBoundary: 'isolated',
          proof: 'dam-container:atlas-nova-v1',
          verified: true,
        },
        pinnedRevision: 3,
        retiredAt: null,
        retirementReason: null,
      },
      {
        bindingId: 'agent-atlas-sage',
        projectId: 'atlas',
        profileId: 'sage',
        damAgentId: 'agent-atlas-sage',
        role: 'qa',
        flavour: {
          id: 'shadow-qa',
          version: '1.0.0',
          label: 'Shadow reviewer',
          additionalEvidence: ['repro_steps', 'severity_classification'],
          restrictActionsTo: ['observe', 'read_repo'],
          instructionsSummary: 'Shadow QA review; findings are logged without merge-gate vote authority.',
        },
        reviewMode: 'shadow',
        status: 'active',
        isolation: {
          boundaryId: 'env-atlas-03',
          workspaceType: 'container',
          credentialBoundary: 'isolated',
          proof: 'dam-container:atlas-sage-v1',
          verified: true,
        },
        pinnedRevision: 3,
        retiredAt: null,
        retirementReason: null,
      },
    ],
    skills: [...BASE_SKILLS],
    discoveredAgents: [
      {
        damAgentId: 'agent-4ef462ff77ae1639',
        displayLabel: 'Dammy',
        alreadyBoundToProjectId: null,
        disabled: false,
        overBudget: false,
      },
    ],
  }
}

export function planTightenedPostureFixture(): RegistryPlanDiff {
  return {
    schemaVersion: 1,
    baseRevision: 3,
    targetRevision: 4,
    canApply: true,
    hasChanges: true,
    items: [
      {
        kind: 'binding',
        id: 'agent-atlas-ada',
        classification: 'update',
        summary: 'Tighten Atlas Ada payments flavour (v1.2.0 -> v1.3.0) with stricter spend cap ($5 -> $3).',
        before: { flavourVersion: '1.2.0', maxSpendUsd: 5, requiredEvidence: ['idempotency', 'rollback', 'audit_trail'] },
        after: { flavourVersion: '1.3.0', maxSpendUsd: 3, requiredEvidence: ['idempotency', 'rollback', 'audit_trail', 'ledger_diff'] },
      },
      {
        kind: 'binding',
        id: 'agent-beacon-ada',
        classification: 'unchanged',
        summary: 'Beacon Ada stays on standard flavour (v1.0.0); unaffected by Atlas overlay.',
        before: { flavourVersion: '1.0.0', maxSpendUsd: 8 },
        after: { flavourVersion: '1.0.0', maxSpendUsd: 8 },
      },
    ],
    violations: [],
    effectivePreviews: baseEffectivePreviews().map((preview) =>
      preview.bindingId === 'agent-atlas-ada'
        ? {
            ...preview,
            pinnedVersions: { ...preview.pinnedVersions, flavourVersion: '1.3.0' },
            requiredEvidence: [...preview.requiredEvidence, 'ledger_diff'],
            effectiveLimits: { ...preview.effectiveLimits, maxSpendUsd: 3 },
            renderedSummary:
              'Ada · backend (cautious) in Atlas with payments overlay v1.3.0: ledger diff, idempotency, rollback, and audit trail required.',
          }
        : preview,
    ),
  }
}

export function planEscalationRejectedFixture(): RegistryPlanDiff {
  return {
    schemaVersion: 1,
    baseRevision: 3,
    targetRevision: 4,
    canApply: false,
    hasChanges: true,
    items: [
      {
        kind: 'binding',
        id: 'agent-atlas-nova',
        classification: 'rejected_escalation',
        summary: 'Flavour attempts to grant merge_pr and raise maxSpendUsd above Atlas policy limit.',
        before: { allowedActions: ['observe', 'read_repo'], maxSpendUsd: 4 },
        after: { allowedActions: ['observe', 'read_repo', 'merge_pr'], maxSpendUsd: 25 },
      },
    ],
    violations: [
      {
        code: 'privilege_escalation',
        bindingId: 'agent-atlas-nova',
        projectId: 'atlas',
        message: 'Proposed overlay expands allowedActions (merge_pr) beyond project ceiling.',
      },
      {
        code: 'privilege_escalation',
        bindingId: 'agent-atlas-nova',
        projectId: 'atlas',
        message: 'Proposed maxSpendUsd ($25) exceeds Atlas project limit ($10).',
      },
    ],
    effectivePreviews: baseEffectivePreviews(),
  }
}

export function planMissingIsolationFixture(): RegistryPlanDiff {
  return {
    schemaVersion: 1,
    baseRevision: 3,
    targetRevision: 4,
    canApply: false,
    hasChanges: true,
    items: [
      {
        kind: 'binding',
        id: 'agent-beacon-dammy',
        classification: 'blocked_isolation',
        summary: 'Second project requests shared credential boundary without isolation proof.',
        before: null,
        after: {
          projectId: 'beacon',
          damAgentId: 'agent-4ef462ff77ae1639',
          credentialBoundary: 'shared',
          verified: false,
        },
      },
    ],
    violations: [
      {
        code: 'missing_isolation',
        bindingId: 'agent-beacon-dammy',
        projectId: 'beacon',
        message: 'Binding blocked: credentialBoundary must be isolated with a verified proof.',
      },
    ],
    effectivePreviews: baseEffectivePreviews(),
  }
}

export function planUnchangedReapplyFixture(): RegistryPlanDiff {
  return {
    schemaVersion: 1,
    baseRevision: 3,
    targetRevision: 3,
    canApply: true,
    hasChanges: false,
    items: [
      {
        kind: 'project',
        id: 'atlas',
        classification: 'unchanged',
        summary: 'No changes to Atlas (rev 3).',
        before: { revision: 3 },
        after: { revision: 3 },
      },
      {
        kind: 'binding',
        id: 'agent-atlas-ada',
        classification: 'unchanged',
        summary: 'No changes to Atlas Ada binding.',
        before: { pinnedRevision: 3 },
        after: { pinnedRevision: 3 },
      },
      {
        kind: 'binding',
        id: 'agent-beacon-ada',
        classification: 'unchanged',
        summary: 'No changes to Beacon Ada binding.',
        before: { pinnedRevision: 3 },
        after: { pinnedRevision: 3 },
      },
    ],
    violations: [],
    effectivePreviews: baseEffectivePreviews(),
  }
}

export function retiredBindingFixture(now = DEFAULT_NOW): RegistrySnapshot {
  const snapshot = registryFixture(now)
  const retiredAt = new Date(now - 3600 * 1000).toISOString()
  snapshot.bindings.push({
    bindingId: 'agent-atlas-legacy',
    projectId: 'atlas',
    profileId: 'nova',
    damAgentId: 'agent-atlas-legacy',
    role: 'research',
    flavour: {
      id: 'initial-discovery',
      version: '0.9.0',
      label: 'Initial discovery',
      additionalEvidence: ['source_citations'],
      instructionsSummary: 'Legacy discovery binding retained strictly for audit history.',
    },
    reviewMode: 'active',
    status: 'retired',
    isolation: {
      boundaryId: 'env-atlas-legacy',
      workspaceType: 'container',
      credentialBoundary: 'isolated',
      proof: 'dam-container:atlas-legacy-v0',
      verified: true,
    },
    pinnedRevision: 1,
    retiredAt,
    retirementReason: 'Replaced by agent-atlas-nova with updated persona revision.',
  })
  return snapshot
}
