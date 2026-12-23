import type { PullRequestCandidate, ReviewVerdict } from '../../contracts/delivery-v1.ts'
import type { ProfileConfig, ProjectBindingConfig } from '../../contracts/registry-v1.ts'
import { formatLogError, logInfo, logWarn } from '../logger.ts'
import type { PlanningContext } from '../runs/provider.ts'
import type { RunSupervisor } from '../runs/supervisor.ts'
import type { RunRecord } from '../store/run-control-store.ts'
import { sanitizeSummary } from '../runs/validation.ts'
import type { DeliveryStore } from '../store/delivery-store.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import type { DeliveryService } from './service.ts'
import { DeliveryNotFoundError, DeliveryPolicyError } from './validation.ts'

export type EligibleFloorReviewer = {
  bindingId: string
  reviewerId: string
  displayName: string
  registryRole: string
  reviewRole: ReviewVerdict['role']
}

export type ParsedAgentPrVerdict = {
  verdict: ReviewVerdict['verdict']
  scopeChecked: string
  omissions: string[]
}

export type DispatchedPrReviewer = {
  bindingId: string
  reviewerId: string
  displayName: string
  reviewRole: ReviewVerdict['role']
  runId: string
}

export type RequestAgentPrReviewsResult = {
  dispatched: DispatchedPrReviewer[]
  alreadySatisfied: boolean
  message: string
}

const VALID_VERDICTS = new Set<ReviewVerdict['verdict']>(['approve', 'request_changes', 'veto'])

export function mapRegistryRoleToReviewRole(role: string): ReviewVerdict['role'] {
  switch (role) {
    case 'qa':
    case 'security':
    case 'backend':
    case 'ui':
    case 'architect':
    case 'manager':
      return role
    case 'research':
    case 'research_lead':
      return 'research'
    default:
      return 'qa'
  }
}

export function selectEligibleFloorReviewers(input: {
  pr: Pick<
    PullRequestCandidate,
    | 'projectId'
    | 'kind'
    | 'headSha'
    | 'baseSha'
    | 'specDigest'
    | 'policyVersion'
    | 'requiredApprovals'
    | 'eligibleApprovalCount'
  >
  bindings: ProjectBindingConfig[]
  profiles: ProfileConfig[]
  existingVerdicts: ReviewVerdict[]
  authorBindingId?: string
}): EligibleFloorReviewer[] {
  const { pr, bindings, profiles, existingVerdicts, authorBindingId } = input
  const needed = Math.max(0, pr.requiredApprovals - pr.eligibleApprovalCount)
  if (needed === 0) return []

  const profileById = new Map(profiles.map((p) => [p.id, p]))
  const activeProjectBindings = bindings.filter(
    (b) => b.projectId === pr.projectId && b.status === 'active' && b.reviewMode !== 'shadow',
  )

  const profileCount = new Map<string, number>()
  for (const b of activeProjectBindings) {
    profileCount.set(b.profileId, (profileCount.get(b.profileId) ?? 0) + 1)
  }

  const freshReviewerIds = new Set<string>()
  for (const v of existingVerdicts) {
    if (
      v.headSha === pr.headSha &&
      v.baseSha === pr.baseSha &&
      v.specDigest === pr.specDigest &&
      v.policyVersion === pr.policyVersion
    ) {
      freshReviewerIds.add(v.reviewerId)
    }
  }

  const roleOrder =
    pr.kind === 'spec'
      ? ['qa', 'security', 'research', 'research_lead', 'manager', 'backend', 'ui', 'architect']
      : ['qa', 'security', 'architect', 'research', 'research_lead', 'manager', 'backend', 'ui']
  const rankRole = (role: string): number => {
    const idx = roleOrder.indexOf(role)
    return idx === -1 ? roleOrder.length : idx
  }

  const candidates: EligibleFloorReviewer[] = []
  for (const b of activeProjectBindings) {
    if (authorBindingId && b.bindingId === authorBindingId) continue
    const useUniqueId = (profileCount.get(b.profileId) ?? 0) > 1
    const reviewerId = useUniqueId ? b.bindingId : b.profileId
    if (freshReviewerIds.has(reviewerId)) continue
    const profile = profileById.get(b.profileId)
    candidates.push({
      bindingId: b.bindingId,
      reviewerId,
      displayName: profile?.name ?? b.profileId,
      registryRole: b.role,
      reviewRole: mapRegistryRoleToReviewRole(b.role),
    })
  }

  candidates.sort((a, b) => {
    const diff = rankRole(a.registryRole) - rankRole(b.registryRole)
    if (diff !== 0) return diff
    return a.displayName.localeCompare(b.displayName)
  })

  const selected: EligibleFloorReviewer[] = []
  const seenReviewerIds = new Set<string>()
  for (const c of candidates) {
    if (seenReviewerIds.has(c.reviewerId)) continue
    seenReviewerIds.add(c.reviewerId)
    selected.push(c)
    if (selected.length >= needed) break
  }
  return selected
}

export function parseAgentPrVerdict(rawText: string): ParsedAgentPrVerdict | null {
  if (typeof rawText !== 'string' || !rawText.trim()) return null
  const stripped = rawText
    .trim()
    .replace(/^```(?:json)?\s*\n/i, '')
    .replace(/\n```$/, '')
    .trim()

  let parsed: unknown
  try {
    parsed = JSON.parse(stripped)
  } catch {
    const start = stripped.indexOf('{')
    const end = stripped.lastIndexOf('}')
    if (start === -1 || end <= start) return null
    try {
      parsed = JSON.parse(stripped.slice(start, end + 1))
    } catch {
      return null
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const obj = parsed as Record<string, unknown>
  const verdict = obj.verdict
  if (typeof verdict !== 'string' || !VALID_VERDICTS.has(verdict as ReviewVerdict['verdict'])) {
    return null
  }
  const rawScope = typeof obj.scopeChecked === 'string' ? obj.scopeChecked : ''
  const scopeChecked =
    sanitizeSummary(rawScope, 400).trim() || 'Independent automated PR review completed.'
  const omissions: string[] = []
  if (Array.isArray(obj.omissions)) {
    for (const item of obj.omissions) {
      if (typeof item !== 'string') continue
      const cleaned = sanitizeSummary(item, 200).trim()
      if (cleaned) omissions.push(cleaned)
      if (omissions.length >= 10) break
    }
  }
  return {
    verdict: verdict as ReviewVerdict['verdict'],
    scopeChecked,
    omissions,
  }
}

export function requestAgentPrReviews(input: {
  prId: string
  deliveryStore: DeliveryStore
  registryStore: RegistryStore
  supervisor: RunSupervisor
  ownerId: string
  extraEvidence?: string[]
  authorBindingId?: string
  spendCapUsd?: number
}): RequestAgentPrReviewsResult {
  const {
    prId,
    deliveryStore,
    registryStore,
    supervisor,
    ownerId,
    extraEvidence,
    authorBindingId,
    spendCapUsd,
  } = input

  const pr = deliveryStore.getPr(prId)
  if (!pr) {
    throw new DeliveryNotFoundError(`PR ${prId} not found`)
  }
  const trace = deliveryStore.getTrace(pr.changeId)
  if (!trace) {
    throw new DeliveryNotFoundError(`Delivery trace ${pr.changeId} not found`)
  }
  if (pr.mergeQueueStatus === 'merged' || pr.mergeQueueStatus === 'rejected') {
    throw new DeliveryPolicyError(`Cannot request reviews for ${pr.mergeQueueStatus} PR ${prId}.`)
  }
  if (pr.eligibleApprovalCount >= pr.requiredApprovals) {
    return {
      dispatched: [],
      alreadySatisfied: true,
      message: 'PR already has required eligible approvals.',
    }
  }

  const snapshot = registryStore.getSnapshot()
  const existingVerdicts = deliveryStore.listVerdictsByPr(pr.prId)
  const selected = selectEligibleFloorReviewers({
    pr,
    bindings: snapshot.bindings,
    profiles: snapshot.profiles,
    existingVerdicts,
    authorBindingId,
  })

  if (selected.length === 0) {
    return {
      dispatched: [],
      alreadySatisfied: false,
      message: 'No additional eligible active non-shadow floor agents available to review this PR.',
    }
  }

  const baseEvidence = [
    `PR: ${pr.prId} (${pr.kind})`,
    `Title: ${pr.title}`,
    `Change ID: ${pr.changeId}`,
    `Head SHA: ${pr.headSha}`,
    `Base SHA: ${pr.baseSha}`,
    `Spec digest: ${pr.specDigest}`,
    `Policy version: ${pr.policyVersion}`,
    ...(extraEvidence ?? []),
  ]

  const dispatched: DispatchedPrReviewer[] = []
  for (const agent of selected) {
    const planning: PlanningContext = {
      roomId: trace.changeId,
      role: agent.registryRole,
      goal: `Independently review ${pr.kind} PR ${pr.prId}: ${pr.title}`,
      evidence: baseEvidence,
      stage: 'pr_review',
      prReview: {
        prId: pr.prId,
        changeId: pr.changeId,
        kind: pr.kind,
        headSha: pr.headSha,
        baseSha: pr.baseSha,
        specDigest: pr.specDigest,
        policyVersion: pr.policyVersion,
        title: pr.title,
        reviewerId: agent.reviewerId,
        reviewRole: agent.reviewRole,
      },
    }
    const receipt = supervisor.dispatch(
      {
        projectId: pr.projectId,
        bindingId: agent.bindingId,
        taskLabel: `Review ${pr.kind} PR ${pr.prId}`,
        room: 'review',
        isReviewTask: true,
        estimatedSpendUsd: spendCapUsd ?? 1,
        estimatedTokens: 0,
        idempotencyKey: `pr-review-${pr.prId}-${pr.headSha}-${agent.bindingId}`,
      },
      ownerId,
      planning,
    )
    if (receipt.accepted && receipt.runId) {
      dispatched.push({
        bindingId: agent.bindingId,
        reviewerId: agent.reviewerId,
        displayName: agent.displayName,
        reviewRole: agent.reviewRole,
        runId: receipt.runId,
      })
      logInfo('pr_review_dispatched', {
        prId: pr.prId,
        projectId: pr.projectId,
        bindingId: agent.bindingId,
        reviewerId: agent.reviewerId,
        reviewRole: agent.reviewRole,
        runId: receipt.runId,
      })
    } else {
      logWarn('pr_review_dispatch_rejected', {
        prId: pr.prId,
        projectId: pr.projectId,
        bindingId: agent.bindingId,
        reason: receipt.summary,
      })
    }
  }

  if (dispatched.length === 0) {
    return {
      dispatched: [],
      alreadySatisfied: false,
      message: 'Could not dispatch floor-agent review runs (check agent capacity or run policy).',
    }
  }

  const names = dispatched.map((d) => `${d.displayName} (${d.reviewRole})`).join(', ')
  return {
    dispatched,
    alreadySatisfied: false,
    message: `Dispatched ${dispatched.length} floor-agent review${dispatched.length === 1 ? '' : 's'}: ${names}.`,
  }
}

export async function completeAgentPrReview(input: {
  delivery: DeliveryService
  registryStore: RegistryStore
  run: RunRecord
  context: PlanningContext
  text: string
  ownerId: string
}): Promise<boolean> {
  const { delivery, registryStore, run, context, text, ownerId } = input
  const prReview = context.prReview
  if (context.stage !== 'pr_review' || !prReview) return false

  const parsed = parseAgentPrVerdict(text)
  if (!parsed) {
    logWarn('pr_review_parse_failed', {
      runId: run.runId,
      prId: prReview.prId,
      reviewerId: prReview.reviewerId,
    })
    return false
  }

  try {
    const binding = registryStore
      .getSnapshot()
      .bindings.find((b) => b.bindingId === run.bindingId)
    await delivery.submitVerdict(
      prReview.prId,
      {
        reviewerId: prReview.reviewerId,
        role: prReview.reviewRole as ReviewVerdict['role'],
        verdict: parsed.verdict,
        isIndependent: true,
        isShadow: binding?.reviewMode === 'shadow',
        isContributorOrAlias: false,
        authorDelegate: false,
        headSha: prReview.headSha,
        baseSha: prReview.baseSha,
        specDigest: prReview.specDigest,
        policyVersion: prReview.policyVersion,
        scopeChecked: parsed.scopeChecked,
        omissions: parsed.omissions,
        idempotencyKey: `agent-verdict-${run.runId}`,
      },
      ownerId,
    )
    logInfo('pr_review_verdict_recorded', {
      runId: run.runId,
      prId: prReview.prId,
      reviewerId: prReview.reviewerId,
      verdict: parsed.verdict,
    })
    return true
  } catch (err) {
    logWarn('pr_review_verdict_failed', {
      runId: run.runId,
      prId: prReview.prId,
      reviewerId: prReview.reviewerId,
      error: formatLogError(err, 400),
    })
    return false
  }
}
