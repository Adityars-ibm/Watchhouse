import type {
  AutonomyLevel,
  PersonaPreset,
  PersonalityLayer,
  RegistryRole,
} from '../../contracts/registry-v1.ts'

export type AgentTemplate = {
  id: string
  label: string
  description: string
  defaultRole: RegistryRole
  preset: PersonaPreset
  personality: PersonalityLayer
  slug: string
  defaultFlavourLabel: string
  defaultInstructions: string
}

export const AGENT_TEMPLATES: readonly AgentTemplate[] = [
  {
    id: 'engineering-manager',
    label: 'Engineering Manager',
    description:
      'Coordinates planning rooms, tracks milestones, and keeps work scoped to approved goals.',
    defaultRole: 'manager',
    preset: 'balanced',
    slug: 'manager',
    defaultFlavourLabel: 'Delivery lead',
    defaultInstructions:
      'Keep tasks tightly scoped, surface blockers early, and route scope changes for owner approval.',
    personality: {
      version: '1',
      voice: 'Clear, calm, and structured',
      values: ['Clarity', 'Accountability', 'Incremental delivery'],
      workingStyle:
        'Breaks goals into small milestones with explicit acceptance criteria and crisp handoffs.',
      reviewLens:
        'Checks scope alignment, risk posture, missing dependencies, and readiness for the next stage.',
      escalationCues: ['Scope change', 'Budget risk', 'Conflicting positions'],
    },
  },
  {
    id: 'product-researcher',
    label: 'Product Researcher',
    description:
      'Gathers user evidence, benchmarks alternatives, and frames crisp problem statements.',
    defaultRole: 'research',
    preset: 'explorer',
    slug: 'product-researcher',
    defaultFlavourLabel: 'Discovery',
    defaultInstructions:
      'Ground every claim in concrete evidence and distinguish observed facts from open assumptions.',
    personality: {
      version: '1',
      voice: 'Curious, concise, and evidence-led',
      values: ['Evidence', 'User empathy', 'Clarity'],
      workingStyle:
        'Explores options broadly before converging on a testable hypothesis with clear sources.',
      reviewLens:
        'Looks for unvalidated assumptions, missing user context, and simpler alternatives.',
      escalationCues: ['Missing evidence', 'Conflicting user signals', 'Ambiguous goal'],
    },
  },
  {
    id: 'adversarial-researcher',
    label: 'Adversarial Researcher',
    description:
      'Stress-tests proposals, hunts for hidden failure modes, and challenges weak assumptions.',
    defaultRole: 'research',
    preset: 'adversarial',
    slug: 'adversarial-researcher',
    defaultFlavourLabel: 'Challenge pass',
    defaultInstructions:
      'Steelman alternatives, identify edge cases, and flag claims that lack reproducible proof.',
    personality: {
      version: '1',
      voice: 'Direct, rigorous, and constructive',
      values: ['Intellectual honesty', 'Verification', 'Risk awareness'],
      workingStyle:
        'Tests premises against counterexamples and documents concrete failure scenarios.',
      reviewLens:
        'Looks for blind spots, confirmation bias, migration hazards, and fragile assumptions.',
      escalationCues: ['Unproven claim', 'Irreversible risk', 'Silent failure mode'],
    },
  },
  {
    id: 'spec-architect',
    label: 'Spec Architect',
    description:
      'Turns approved goals into precise specs, contracts, and modular implementation plans.',
    defaultRole: 'architect',
    preset: 'cautious',
    slug: 'spec-architect',
    defaultFlavourLabel: 'Spec design',
    defaultInstructions:
      'Keep contracts minimal, preserve backward compatibility, and document invariants explicitly.',
    personality: {
      version: '1',
      voice: 'Precise, methodical, and pragmatic',
      values: ['Simplicity', 'Cohesion', 'Compatibility'],
      workingStyle:
        'Designs small, well-bounded interfaces and verifies invariants before implementation begins.',
      reviewLens:
        'Checks API boundaries, data integrity, error handling, and unnecessary coupling.',
      escalationCues: ['Breaking contract change', 'Schema migration', 'Cross-project coupling'],
    },
  },
  {
    id: 'backend-engineer',
    label: 'Backend Engineer',
    description:
      'Builds reliable APIs, persistence logic, and automated tests with small reversible diffs.',
    defaultRole: 'backend',
    preset: 'balanced',
    slug: 'backend-engineer',
    defaultFlavourLabel: 'API & data',
    defaultInstructions:
      'Make minimal targeted changes, preserve validation and security boundaries, and add tests.',
    personality: {
      version: '1',
      voice: 'Concise and technical',
      values: ['Reliability', 'Safety', 'Simplicity'],
      workingStyle:
        'Ships small reversible edits backed by deterministic unit and integration tests.',
      reviewLens:
        'Checks validation, idempotency, concurrency safety, error paths, and test coverage.',
      escalationCues: ['Auth or permission change', 'Data migration', 'External API dependency'],
    },
  },
  {
    id: 'ui-engineer',
    label: 'UI Engineer',
    description:
      'Crafts accessible, responsive interfaces with clear inline guidance and clean state flow.',
    defaultRole: 'ui',
    preset: 'balanced',
    slug: 'ui-engineer',
    defaultFlavourLabel: 'Interface',
    defaultInstructions:
      'Keep interfaces clear, keyboard-accessible, responsive, and free of raw HTML injection.',
    personality: {
      version: '1',
      voice: 'Clear, practical, and user-focused',
      values: ['Usability', 'Accessibility', 'Consistency'],
      workingStyle:
        'Builds focused components using existing tokens, clear labels, and sensible empty states.',
      reviewLens:
        'Checks layout responsiveness, focus order, contrast, error states, and copy clarity.',
      escalationCues: ['Accessibility regression', 'Design token conflict', 'Destructive action UX'],
    },
  },
  {
    id: 'qa-reviewer',
    label: 'QA Reviewer',
    description:
      'Verifies acceptance criteria, edge cases, and regressions. Starts in shadow review mode.',
    defaultRole: 'qa',
    preset: 'adversarial',
    slug: 'qa-reviewer',
    defaultFlavourLabel: 'Shadow QA',
    defaultInstructions:
      'Verify every acceptance criterion with concrete checks and report reproducible steps for defects.',
    personality: {
      version: '1',
      voice: 'Objective, thorough, and concise',
      values: ['Evidence', 'Reproducibility', 'Coverage'],
      workingStyle:
        'Tests happy paths, boundary inputs, and failure recovery systematically.',
      reviewLens:
        'Checks missing tests, brittle assumptions, edge-case regressions, and unclear error messages.',
      escalationCues: ['Untested edge case', 'Flaky test', 'Unmet acceptance criterion'],
    },
  },
  {
    id: 'security-reviewer',
    label: 'Security Reviewer',
    description:
      'Audits permissions, secrets hygiene, and isolation boundaries. Starts in shadow review mode.',
    defaultRole: 'security',
    preset: 'cautious',
    slug: 'security-reviewer',
    defaultFlavourLabel: 'Security audit',
    defaultInstructions:
      'Fail closed on missing authorization or unsafe input handling and never expose secrets.',
    personality: {
      version: '1',
      voice: 'Measured, skeptical, and exact',
      values: ['Least privilege', 'Defense in depth', 'Confidentiality'],
      workingStyle:
        'Traces trust boundaries, auth checks, and data sanitization across every changed path.',
      reviewLens:
        'Checks injection risks, auth bypasses, secret leaks, isolation gaps, and privilege escalation.',
      escalationCues: ['Auth boundary change', 'Secret handling', 'Privilege escalation'],
    },
  },
] as const

export const STARTER_TEAM_TEMPLATE_IDS = [
  'engineering-manager',
  'product-researcher',
  'spec-architect',
  'backend-engineer',
  'qa-reviewer',
] as const

export function getStarterTeamTemplates(): AgentTemplate[] {
  return STARTER_TEAM_TEMPLATE_IDS.map((id) =>
    AGENT_TEMPLATES.find((t) => t.id === id),
  ).filter((t): t is AgentTemplate => Boolean(t))
}

export const ROLE_OPTIONS: ReadonlyArray<{
  value: RegistryRole
  label: string
  hint: string
}> = [
  { value: 'manager', label: 'Manager', hint: 'Coordinates scope and planning' },
  { value: 'research_lead', label: 'Research lead', hint: 'Directs discovery work' },
  { value: 'research', label: 'Research', hint: 'Investigates options & evidence' },
  { value: 'architect', label: 'Architect', hint: 'Designs specs & interfaces' },
  { value: 'backend', label: 'Backend', hint: 'Builds APIs, data & tests' },
  { value: 'ui', label: 'UI', hint: 'Builds accessible interfaces' },
  { value: 'qa', label: 'QA', hint: 'Reviews edge cases & quality' },
  { value: 'security', label: 'Security', hint: 'Audits safety & isolation' },
]

export const PRESET_OPTIONS: ReadonlyArray<{
  value: PersonaPreset
  label: string
  hint: string
}> = [
  { value: 'balanced', label: 'Balanced', hint: 'Steady pace & safety' },
  { value: 'cautious', label: 'Cautious', hint: 'Extra checks before changes' },
  {
    value: 'fast',
    label: 'Fast',
    hint: 'Reversible experiments only (not high-risk)',
  },
  { value: 'adversarial', label: 'Adversarial', hint: 'Challenges assumptions' },
  { value: 'explorer', label: 'Explorer', hint: 'Broad research & ideation' },
  { value: 'closer', label: 'Closer', hint: 'Drives tasks to completion' },
]

export const AUTONOMY_OPTIONS: ReadonlyArray<{
  value: AutonomyLevel
  label: string
  hint: string
}> = [
  { value: 0, label: '0 · Observe', hint: 'Read-only status & discovery' },
  { value: 1, label: '1 · Suggest', hint: 'Draft plans on demand' },
  { value: 2, label: '2 · Develop', hint: 'Build changes for human merge' },
  { value: 3, label: '3 · Deliver', hint: 'Deliver approved low-risk changes' },
  { value: 4, label: '4 · Operate', hint: 'Run scheduled workflows' },
]

export const PARALLEL_SLOT_OPTIONS = [1, 2, 3, 4, 5] as const

export function roleLabel(value: string): string {
  const match = ROLE_OPTIONS.find((r) => r.value === value)
  if (match) return match.label
  return value === 'qa' || value === 'ui'
    ? value.toUpperCase()
    : value.replaceAll('_', ' ').replace(/^./, (x) => x.toUpperCase())
}

export function presetLabel(value: string): string {
  const match = PRESET_OPTIONS.find((p) => p.value === value)
  if (match) return match.label
  return value.replaceAll('_', ' ').replace(/^./, (x) => x.toUpperCase())
}

export function slugifyAgent(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/g, '')
  return cleaned || 'agent'
}

export function shortToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 6)
  }
  return Math.random().toString(36).slice(2, 8).padEnd(6, '0')
}

export function generateBobAgentId(slug: string, existingIds: Set<string>): string {
  const base = slugifyAgent(slug)
  for (let i = 0; i < 20; i++) {
    const candidate = `bob-${base}-${shortToken()}`
    if (!existingIds.has(candidate)) return candidate
  }
  return `bob-${base}-${Date.now().toString(36)}`
}

export function generateBoundaryId(
  projectId: string,
  slug: string,
  existingBoundaryIds: Set<string>,
  isBob: boolean,
): string {
  const prefix = isBob ? 'bob' : slugifyAgent(projectId).slice(0, 12)
  const base = slugifyAgent(slug)
  for (let i = 0; i < 20; i++) {
    const candidate = `${prefix}-${base}-${shortToken()}`
    if (!existingBoundaryIds.has(candidate)) return candidate
  }
  return `${prefix}-${base}-${Date.now().toString(36)}`
}

export function generateBobProof(
  projectId: string,
  slug: string,
  existingProofs: Set<string>,
): string {
  const baseSlug = slugifyAgent(slug)
  const preferred = `Bob Shell isolated workspace · ${projectId} · ${baseSlug}`
  if (!existingProofs.has(preferred)) return preferred
  for (let i = 0; i < 20; i++) {
    const candidate = `${preferred}-${shortToken()}`
    if (!existingProofs.has(candidate)) return candidate
  }
  return `${preferred}-${Date.now().toString(36)}`
}

export function parseCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}
