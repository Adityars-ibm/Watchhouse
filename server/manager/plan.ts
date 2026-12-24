import { actions, modes, type Policy, type Step, type Work } from '../../contracts/manager-v1.ts'
import type { ProjectConfig, ProjectBindingConfig } from '../../contracts/registry-v1.ts'
import { sanitizeSummary } from '../runs/validation.ts'
import { IntakeError } from '../onboarding/github.ts'
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new IntakeError(422, message)
}
export function clean(value: unknown, max = 500, label = 'Text') {
  if (typeof value !== 'string' || !value.trim())
    throw new IntakeError(422, `${label} must be non-empty text.`)
  check(value.length <= max, `${label} exceeds ${max} characters.`)
  const sanitized = sanitizeSummary(value, max)
  check(!sanitized.includes('[redacted]'), `${label} contains sensitive text.`)
  return sanitized
}
export function shortenTitle(value: string, max = 120): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (normalized.length <= max) return normalized
  const limit = Math.max(1, max - 1)
  const slice = normalized.slice(0, limit)
  const lastSpace = slice.lastIndexOf(' ')
  const cut = lastSpace > 0 ? slice.slice(0, lastSpace) : slice
  const trimmed = cut.replace(/[\s,.;:!?·—–/-]+$/, '')
  return (trimmed || cut.trimEnd()) + '…'
}
export function unattended(p: Policy) {
  return p.mode === 'Scheduled' || p.mode === 'Continuous'
}
export function validate(policy: Policy, p: ProjectConfig, team: ProjectBindingConfig[]) {
  check(
    policy &&
      Object.keys(policy).every((k) =>
        [
          'mode',
          'autoAdvance',
          'rules',
          'maxCycles',
          'cooldownMinutes',
          'dailyAt',
          'timezone',
          'spend',
          'tokens',
        ].includes(k),
      ) &&
      modes.includes(policy.mode) &&
      (policy.autoAdvance === undefined || typeof policy.autoAdvance === 'boolean') &&
      Array.isArray(policy.rules) &&
      policy.rules.length <= 100,
    'Invalid policy.',
  )
  check(
    Number.isSafeInteger(policy.maxCycles) &&
      policy.maxCycles > 0 &&
      policy.maxCycles <= 100 &&
      Number.isSafeInteger(policy.cooldownMinutes) &&
      policy.cooldownMinutes >= 1 &&
      policy.cooldownMinutes <= 10080,
    'Set finite cycle limits.',
  )
  check(
    Number.isFinite(policy.spend) &&
      policy.spend > 0 &&
      Number.isSafeInteger(policy.tokens) &&
      policy.tokens > 0,
    'Enter positive per-run reservations.',
  )
  check(
    typeof policy.dailyAt === 'string' &&
      /^([01]\d|2[0-3]):[0-5]\d$/.test(policy.dailyAt) &&
      typeof policy.timezone === 'string' &&
      policy.timezone.length > 0,
    'Provide local HH:mm and timezone.',
  )
  try {
    new Intl.DateTimeFormat('en', { timeZone: policy.timezone })
  } catch {
    check(false, 'Unknown timezone.')
  }
  check(
    !unattended(policy) ||
      (p.autonomyLevel === 4 && p.limits.maxSpendUsd > 0 && p.limits.maxTokens > 0),
    'Unattended cycles require L4 and finite project caps.',
  )
  for (const r of policy.rules)
    check(
      r &&
        Object.keys(r).every((k) => ['action', 'rule', 'binding', 'task', 'until'].includes(k)) &&
        actions.includes(r.action) &&
        ['automatic', 'approval', 'disabled'].includes(r.rule) &&
        (r.binding === undefined || team.some((b) => b.bindingId === r.binding)) &&
        (r.task === undefined ||
          (typeof r.task === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(r.task))) &&
        (r.until === undefined ||
          (typeof r.until === 'number' &&
            Number.isSafeInteger(r.until) &&
            r.until > 0 &&
            r.until <= 8640000000000000)),
      'Invalid action restriction.',
    )
}
export const roles: Record<Work, string[]> = {
  manage: ['manager'],
  research: ['research', 'research_lead'],
  spec: ['architect'],
  implement: ['backend', 'ui'],
  review: ['security', 'qa', 'architect'],
}
export function parsePlan(raw: string, team: ProjectBindingConfig[]) {
  const plan = JSON.parse(raw)
  check(
    plan && Array.isArray(plan.steps) && plan.steps.length > 0 && plan.steps.length <= 16,
    'Expected 1–16 tasks.',
  )
  const steps: Step[] = [],
    seen = new Set<string>(['manager'])
  for (const s of plan.steps) {
    check(
      s &&
        typeof s.id === 'string' &&
        /^[a-z][a-z0-9-]{0,39}$/.test(s.id) &&
        !seen.has(s.id) &&
        s.id !== 'meeting',
      'Invalid step ID.',
    )
    check(
      ['research', 'spec', 'implement', 'review'].includes(s.action) &&
        team.some((b) => b.bindingId === s.binding && roles[s.action as Work].includes(b.role)),
      'Invalid assignment.',
    )
    check(
      Array.isArray(s.depends) &&
        s.depends.length <= 16 &&
        new Set(s.depends).size === s.depends.length &&
        s.depends.every((d: unknown) => typeof d === 'string' && seen.has(d)),
      'Order tasks after dependencies.',
    )
    check(s.sensitive === undefined || typeof s.sensitive === 'boolean', 'Invalid sensitivity.')
    seen.add(s.id)
    steps.push({
      id: s.id,
      action: s.action,
      binding: s.binding,
      depends: s.depends,
      instruction: clean(s.instruction, 1500, 'Step instruction'),
      check: clean(s.check, 1000, 'Step check'),
      ...(s.sensitive ? { sensitive: true } : {}),
    })
  }
  check(steps.filter((s) => s.action === 'spec').length <= 1, 'Only one spec per goal.')
  const ancestors = new Map<string, Set<Work>>()
  for (const s of steps) {
    const kinds = new Set<Work>()
    for (const prior of steps.filter((t) => s.depends.includes(t.id))) {
      kinds.add(prior.action)
      for (const action of ancestors.get(prior.id) ?? []) kinds.add(action)
    }
    ancestors.set(s.id, kinds)
  }
  const has = (s: Step, a: Work) => ancestors.get(s.id)?.has(a)
  for (const s of steps) {
    if (s.action === 'implement')
      check(has(s, 'spec'), 'Implementation requires a spec dependency.')
    if (s.action === 'review') {
      check(has(s, 'implement'), 'Review requires an implementation.')
      const reviewer = team.find((b) => b.bindingId === s.binding)!
      check(
        !steps
          .filter((t) => t.action === 'implement' || t.action === 'spec')
          .some((t) =>
            team.some(
              (b) =>
                b.bindingId === t.binding &&
                (b.profileId === reviewer.profileId || b.damAgentId === reviewer.damAgentId),
            ),
          ),
        'Use an independent reviewer.',
      )
    }
  }
  return { steps, rationale: clean(plan.rationale, 1500, 'Plan rationale') }
}
export function occurrence(policy: Policy, time: number) {
  const fields = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: policy.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(time)
      .map((f) => [f.type, f.value]),
  )
  return fields.hour + ':' + fields.minute >= policy.dailyAt
    ? [fields.year, fields.month, fields.day].join('-')
    : ''
}
