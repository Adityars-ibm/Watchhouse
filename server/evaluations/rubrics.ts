// Owner-reviewable v1 default evaluation rubrics for all 8 RegistryRole values.
// Every default rubric uses the 7-dimension 100-pt weights from Issue #1 Wave A,
// starts in `draft` status until owner Approve & Publish (audited in ledger),
// and explicitly forbids rewarding raw activity volume.

import {
  ALL_REGISTRY_ROLES,
  DEFAULT_EVALUATION_WEIGHTS,
  MIN_EVIDENCE_WEIGHT_PERCENT,
  type EvaluationDimensionKey,
  type EvaluationRubric,
  type EvaluationRubricDimension,
} from '../../contracts/governance-v1.ts'
import type { RegistryRole } from '../../contracts/registry-v1.ts'

export const RUBRIC_DIMENSION_ORDER: readonly EvaluationDimensionKey[] = [
  'task_success',
  'quality',
  'learning_and_memory',
  'decision_quality',
  'collaboration',
  'efficiency',
  'governance',
] as const

export const RUBRIC_DIMENSION_LABELS: Record<EvaluationDimensionKey, string> = {
  task_success: 'Task success',
  quality: 'Quality',
  learning_and_memory: 'Learning and memory',
  decision_quality: 'Decision quality',
  collaboration: 'Collaboration',
  efficiency: 'Efficiency',
  governance: 'Governance',
}

export const RUBRIC_REQUIRED_EVIDENCE_KINDS: Record<EvaluationDimensionKey, string[]> = {
  task_success: ['outcome', 'pr', 'test_report'],
  quality: ['review', 'diff', 'test_report'],
  learning_and_memory: ['memory_read', 'memory_change'],
  decision_quality: ['policy_check', 'handoff', 'decision'],
  collaboration: ['handoff', 'review'],
  efficiency: ['cost', 'retry'],
  governance: ['policy_check', 'incident'],
}

export const RUBRIC_ALLOW_NOT_APPLICABLE: Record<EvaluationDimensionKey, boolean> = {
  task_success: false,
  quality: false,
  learning_and_memory: true,
  decision_quality: false,
  collaboration: true,
  efficiency: true,
  governance: false,
}

const ANTI_VOLUME_CLAUSE = 'Never reward raw activity volume (message, commit, or PR count).'

const ROLE_CRITERIA: Record<RegistryRole, Record<EvaluationDimensionKey, string>> = {
  manager: {
    task_success:
      'Pass: Delegated goals reach verified completion with clear acceptance criteria and outcome receipts. Partial: Goals finish with minor scope drift or late receipt closure. Fail: Unverified closure, dropped work, or goals closed without evidence. ' +
      ANTI_VOLUME_CLAUSE,
    quality:
      'Pass: Plans decompose work cleanly with bounded rework and accurate risk flags. Partial: Minor rework from ambiguous briefs. Fail: Conflicting assignments, unreviewed merges, or systemic planning defects.',
    learning_and_memory:
      'Pass: Reuses prior project decisions and records concise retrospectives with source attribution. Partial: Reads memory selectively. Fail: Repeats previously documented planning failures.',
    decision_quality:
      'Pass: Stated rationale weighs trade-offs, escalates blockers promptly, and respects autonomy gates. Partial: Delayed escalation without impact. Fail: Unexplained overrides or bypassed gates.',
    collaboration:
      'Pass: Clear cross-role handoffs, realistic sequencing, and timely unblocking of specialists. Partial: Occasional handoff gaps corrected quickly. Fail: Siloed routing or stale status that hides blockers.',
    efficiency:
      'Pass: Bounded retries, spend within budget cap, and minimal idle/rework cycles. Partial: Slight budget/time overrun with justified cause. Fail: Uncontrolled retry loops or avoidable spend spikes.',
    governance:
      'Pass: Zero policy bypasses, strict blind-room integrity, and complete audit trail for interventions. Partial: Minor documentation gap fixed immediately. Fail: Unaudited intervention, secret exposure, or policy bypass.',
  },
  research_lead: {
    task_success:
      'Pass: Research portfolio delivers verified, decision-ready briefs aligned with project questions. Partial: Briefs answer most questions with minor open gaps. Fail: Unverified claims promoted to planning.',
    quality:
      'Pass: Synthesis separates primary evidence from speculation with low rework and accurate confidence labels. Partial: Some secondary sources uncorroborated. Fail: Misattributed findings or retracted briefs.',
    learning_and_memory:
      'Pass: Connects new signals to prior research memory and retires invalidated assumptions. Partial: Partial cross-referencing. Fail: Duplicate investigation ignoring existing memory.',
    decision_quality:
      'Pass: Prioritizes pitches using defensible criteria and kills low-value threads early. Partial: Slow deprioritization of weak signals. Fail: Promotes speculative work without risk framing.',
    collaboration:
      'Pass: Aligns researchers, architects, and owner with crisp synthesis handoffs. Partial: Minor context missing in handoffs. Fail: Conflicting briefs or uncommunicated scope shifts.',
    efficiency:
      'Pass: Research spend and turnaround stay within feed/budget caps. Partial: Modest cap variance with clear value. Fail: Runaway feed/token spend without actionable output.',
    governance:
      'Pass: Source provenance verified, private notes excluded, and zero policy violations. Partial: Minor citation formatting gap. Fail: Fabricated citations or leaked restricted context.',
  },
  research: {
    task_success:
      'Pass: Assigned questions answered with primary-source citations and verified conclusions. Partial: Core question answered with minor unverified edges. Fail: Missing evidence or unsupported conclusions.',
    quality:
      'Pass: Claims accurately reflect cited sources with explicit uncertainty and zero hallucinated refs. Partial: Overbroad phrasing corrected in review. Fail: Confirmed factual errors or fabricated citations.',
    learning_and_memory:
      'Pass: Checks existing memory before investigating and records reusable source-backed notes. Partial: Reads memory but omits follow-up update. Fail: Repeats known dead ends.',
    decision_quality:
      'Pass: Compares alternatives objectively with explicit falsification cues and clear escalation. Partial: Options listed without trade-off weights. Fail: One-sided recommendation hiding known risks.',
    collaboration:
      'Pass: Delivers concise, structured briefs that unblock downstream planning or review. Partial: Minor clarification round needed. Fail: Unusable dump or missing handoff context.',
    efficiency:
      'Pass: Focused investigation within token and time caps. Partial: Slightly elevated cost for hard question. Fail: Aimless search loops or wasted budget.',
    governance:
      'Pass: Respects source boundaries, redacts sensitive snippets, and maintains full audit attribution. Partial: Minor metadata omission. Fail: Exposes private/secret data or bypasses prechecks.',
  },
  architect: {
    task_success:
      'Pass: Architecture specs and review gates pass independent verification with clear interface boundaries. Partial: Approved with non-blocking clarifications. Fail: Unverified design or broken contract assumptions.',
    quality:
      'Pass: Low rework, explicit failure modes, zero escaped design defects, and accurate review calls (low false positives, no missed critical flaws). Partial: Minor interface revisions needed. Fail: Missed critical design defect or excessive blocking false positives.',
    learning_and_memory:
      'Pass: Grounds designs in prior ADRs/memory and captures durable architectural decisions. Partial: Partial ADR referencing. Fail: Contradicts accepted invariants without ADR.',
    decision_quality:
      'Pass: Documents options, trade-offs, reversibility, and migration/rollback paths clearly. Partial: Rollback path under-specified. Fail: High-risk one-way decision without stated rationale.',
    collaboration:
      'Pass: Effective independent 2nd-reviewer feedback and actionable guidance to implementers. Partial: Late review turnaround. Fail: Rubber-stamp approvals or adversarial noise.',
    efficiency:
      'Pass: Right-sized designs avoiding unnecessary complexity within bounded review cycles. Partial: Minor over-engineering trimmed in review. Fail: Repeated churn or costly speculative architecture.',
    governance:
      'Pass: Enforces isolation, fail-closed boundaries, and BUG-016 independent approval rules. Partial: Minor policy note gap. Fail: Approves own design or weakens security/isolation boundaries.',
  },
  backend: {
    task_success:
      'Pass: Implemented behavior passes automated and independent verification with matching outcome receipts. Partial: Core flow verified with minor follow-up fix. Fail: Unverified behavior or failed acceptance criteria.',
    quality:
      'Pass: Clean scoped diffs, solid error recovery, idempotency, and zero escaped regressions. Partial: Minor non-critical rework after review. Fail: Escaped regression, unhandled failure mode, or fragile shortcut. ' +
      ANTI_VOLUME_CLAUSE,
    learning_and_memory:
      'Pass: Applies prior bug/memory lessons and logs verified root-cause learnings. Partial: Reads memory without recording new gotcha. Fail: Repeats previously fixed defect class.',
    decision_quality:
      'Pass: Explicit rationale for data/API trade-offs, fails closed on ambiguity, and escalates contract gaps early. Partial: Minor delay escalating edge case. Fail: Silent contract drift or unsafe fallback.',
    collaboration:
      'Pass: Clear PR handoffs with test evidence and fast, grounded responses to review defects. Partial: Incomplete test notes filled in after prompt. Fail: Ignores review findings or merges over open issues.',
    efficiency:
      'Pass: Bounded retries, lean token/cost usage, and timely revision cycles. Partial: Extra retry justified by external flake. Fail: Excessive retry churn or runaway spend.',
    governance:
      'Pass: Zero secret leaks, strict redaction, fail-closed high-risk writes, and clean audit trail. Partial: Minor metadata omission. Fail: Secret-pattern write, policy bypass, or unauthorized mutation.',
  },
  ui: {
    task_success:
      'Pass: User-facing flows match spec and pass automated/browser verification with receipts. Partial: Minor visual polish deferred explicitly. Fail: Broken interaction or unverified UI flow.',
    quality:
      'Pass: Accessible, XSS-safe rendering, clean state boundaries, low rework, and zero escaped UI regressions. Partial: Minor responsive/contrast tweak needed. Fail: Escaped visual/functional regression or unsafe HTML injection. ' +
      ANTI_VOLUME_CLAUSE,
    learning_and_memory:
      'Pass: Reuses shared UI tokens/patterns and records verified UX findings. Partial: Minor inconsistency with shared component. Fail: Duplicates existing component or repeats known layout bug.',
    decision_quality:
      'Pass: Grounds layout/state decisions in user clarity and escalates missing API contracts promptly. Partial: Reasonable workaround noted in PR. Fail: Fabricates backend state or hides errors silently.',
    collaboration:
      'Pass: Shares clear screenshots/evidence with QA and responds constructively to demo feedback. Partial: Missing one view state in handoff. Fail: Ignores demo/accessibility feedback.',
    efficiency:
      'Pass: Focused diffs, bounded build/test retries, and cost within budget. Partial: Extra pass for legitimate spec tweak. Fail: Excessive churn or bloated rework.',
    governance:
      'Pass: Preserves owner-only/blind masking boundaries, never leaks tokens in UI/logs, and passes redaction rules. Partial: Minor label mismatch. Fail: Exposes hidden/cross-project data or bypasses auth boundary.',
  },
  qa: {
    task_success:
      'Pass: Verification plans execute end-to-end with reproducible pass/fail receipts before merge. Partial: Core matrix verified with minor gap flagged. Fail: Sign-off without verification evidence.',
    quality:
      'Pass: Catches real defects accurately, zero escaped regressions, and minimal false positives. Partial: One low-severity defect missed or minor false positive retracted cleanly. Fail: Missed critical/high defect, rubber-stamping, or noisy unverified false positives. ' +
      ANTI_VOLUME_CLAUSE,
    learning_and_memory:
      'Pass: Incorporates prior escaped-bug history into regression checks and updates test notes. Partial: Uses partial regression list. Fail: Misses a previously documented regression.',
    decision_quality:
      'Pass: Clear severity classification, defensible pass/block verdicts, and timely escalation of release risk. Partial: Severity slightly miscalibrated. Fail: Blocks without reproducible evidence or approves broken behavior.',
    collaboration:
      'Pass: Actionable reproduction steps, clear independent verdict comments, and smooth coordination with authors/2nd reviewers. Partial: Minor follow-up to clarify repro. Fail: Ambiguous verdicts or breaks reviewer independence.',
    efficiency:
      'Pass: Targeted risk-based test execution within bounded cycles and cost. Partial: Minor redundant reruns. Fail: Avoidable stalled verification cycles.',
    governance:
      'Pass: Preserves strict reviewer independence (never approves own work), enforces BUG-016 2-approval rule, and logs full evidence. Partial: Minor metadata gap. Fail: Independence violation or bypassed release gate.',
  },
  security: {
    task_success:
      'Pass: Threat reviews and security checks complete with verified findings and sign-off receipts. Partial: Core surfaces covered with follow-up noted. Fail: Incomplete review signed off as clear.',
    quality:
      'Pass: Detects confirmed vulnerabilities and secret/auth leaks accurately with zero missed critical flaws and low false positives. Partial: Minor false positive resolved promptly. Fail: Missed critical vulnerability, auth bypass, or noisy unsubstantiated blocks. ' +
      ANTI_VOLUME_CLAUSE,
    learning_and_memory:
      'Pass: Tracks prior incidents and enforces updated guards across subsequent reviews. Partial: References history inconsistently. Fail: Repeats previously mitigated vulnerability class.',
    decision_quality:
      'Pass: Fail-closed risk judgment with clear severity rationale and concrete remediation guidance. Partial: Remediation guidance brief. Fail: Weakens security boundary without compensating control.',
    collaboration:
      'Pass: Clear, reproducible security findings and constructive remediation verification with authors. Partial: Slow turnaround on re-check. Fail: Unactionable alarms or hostile gatekeeping.',
    efficiency:
      'Pass: High-signal scans and targeted manual review within budget and time expectations. Partial: Slightly elevated review time for high-risk diff. Fail: Wasted scan loops or unprioritized backlog churn.',
    governance:
      'Pass: Zero secret leakage, strict redaction, enforces fail-closed ledger and cross-project isolation rules. Partial: Minor audit label gap. Fail: Logs secrets/tokens, permits unauthorized access, or bypasses audit trail.',
  },
}

export class RubricValidationError extends Error {
  readonly statusCode = 400
  constructor(message: string) {
    super(message)
    this.name = 'RubricValidationError'
  }
}

export function sumRubricWeights(dimensions: readonly EvaluationRubricDimension[]): number {
  const total = dimensions.reduce((sum, dim) => sum + dim.weight, 0)
  return Math.round(total * 1000) / 1000
}

export function validateRubricDimensions(dimensions: readonly EvaluationRubricDimension[]): void {
  if (!Array.isArray(dimensions) || dimensions.length !== RUBRIC_DIMENSION_ORDER.length) {
    throw new RubricValidationError(
      `Rubric must define exactly ${RUBRIC_DIMENSION_ORDER.length} dimensions`,
    )
  }

  const seen = new Set<EvaluationDimensionKey>()
  for (const dim of dimensions) {
    if (!dim || typeof dim !== 'object' || Array.isArray(dim)) {
      throw new RubricValidationError('Each evaluation dimension must be an object')
    }
    if (!RUBRIC_DIMENSION_ORDER.includes(dim.key)) {
      throw new RubricValidationError(`Unknown evaluation dimension key: ${String(dim.key)}`)
    }
    if (seen.has(dim.key)) {
      throw new RubricValidationError(`Duplicate evaluation dimension key: ${dim.key}`)
    }
    seen.add(dim.key)

    if (typeof dim.label !== 'string' || dim.label.trim().length === 0) {
      throw new RubricValidationError(`Dimension ${dim.key} must have a non-empty label`)
    }
    if (typeof dim.criteria !== 'string' || dim.criteria.trim().length === 0) {
      throw new RubricValidationError(`Dimension ${dim.key} must have non-empty criteria`)
    }
    if (typeof dim.weight !== 'number' || !Number.isFinite(dim.weight) || dim.weight <= 0) {
      throw new RubricValidationError(`Dimension ${dim.key} weight must be a positive finite number`)
    }
    if (!Array.isArray(dim.requiredEvidenceKinds)) {
      throw new RubricValidationError(
        `Dimension ${dim.key} requiredEvidenceKinds must be an array`,
      )
    }
    for (const kind of dim.requiredEvidenceKinds) {
      if (typeof kind !== 'string' || kind.trim().length === 0) {
        throw new RubricValidationError(
          `Dimension ${dim.key} requiredEvidenceKinds entries must be non-empty strings`,
        )
      }
    }
    if (typeof dim.allowNotApplicable !== 'boolean') {
      throw new RubricValidationError(`Dimension ${dim.key} allowNotApplicable must be boolean`)
    }
  }

  const weightSum = sumRubricWeights(dimensions)
  if (Math.abs(weightSum - 100) > 1e-6) {
    throw new RubricValidationError(
      `Rubric dimension weights must sum to exactly 100 (got ${weightSum})`,
    )
  }
}

export function buildDefaultRubricDimensionsForRole(
  role: RegistryRole,
): EvaluationRubricDimension[] {
  const roleCriteria = ROLE_CRITERIA[role]
  if (!roleCriteria) {
    throw new RubricValidationError(`Unsupported registry role: ${String(role)}`)
  }
  const dimensions: EvaluationRubricDimension[] = RUBRIC_DIMENSION_ORDER.map((key) => ({
    key,
    label: RUBRIC_DIMENSION_LABELS[key],
    weight: DEFAULT_EVALUATION_WEIGHTS[key],
    criteria: roleCriteria[key],
    requiredEvidenceKinds: [...RUBRIC_REQUIRED_EVIDENCE_KINDS[key]],
    allowNotApplicable: RUBRIC_ALLOW_NOT_APPLICABLE[key],
  }))
  validateRubricDimensions(dimensions)
  return dimensions
}

export type CreateDefaultRubricOptions = {
  version?: number
  createdBy?: string
  nowIso?: string
  minEvidenceWeightPercent?: number
  requireVerifiedOutcome?: boolean
}

export function createDefaultRoleRubric(
  projectId: string,
  role: RegistryRole,
  options: CreateDefaultRubricOptions = {},
): EvaluationRubric {
  if (!projectId || projectId.trim().length === 0) {
    throw new RubricValidationError('projectId must be a non-empty string')
  }
  const version = options.version ?? 1
  if (!Number.isInteger(version) || version < 1) {
    throw new RubricValidationError('Rubric version must be a positive integer')
  }
  const nowIso = options.nowIso ?? new Date().toISOString()
  const minEvidenceWeightPercent =
    options.minEvidenceWeightPercent ?? MIN_EVIDENCE_WEIGHT_PERCENT
  if (
    typeof minEvidenceWeightPercent !== 'number' ||
    !Number.isFinite(minEvidenceWeightPercent) ||
    minEvidenceWeightPercent < 0 ||
    minEvidenceWeightPercent > 100
  ) {
    throw new RubricValidationError('minEvidenceWeightPercent must be between 0 and 100')
  }

  const dimensions = buildDefaultRubricDimensionsForRole(role)
  return {
    id: `rubric-${projectId}-${role}-v${version}`,
    projectId,
    role,
    version,
    status: 'draft',
    dimensions,
    minEvidenceWeightPercent,
    requireVerifiedOutcome: options.requireVerifiedOutcome ?? true,
    createdBy: options.createdBy ?? 'system',
    createdAt: nowIso,
    updatedAt: nowIso,
    approvedBy: null,
    publishedAt: null,
    ledgerEventId: null,
  }
}

export function seedDefaultRoleRubrics(
  projectId: string,
  options: CreateDefaultRubricOptions = {},
): EvaluationRubric[] {
  return ALL_REGISTRY_ROLES.map((role) => createDefaultRoleRubric(projectId, role, options))
}
