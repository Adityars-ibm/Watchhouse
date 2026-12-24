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

export const PR_REVIEW_EVIDENCE_BUDGET_CHARS = 32_000

type EvidenceItem =
  | { kind: 'text'; text: string }
  | { kind: 'file'; path: string; content: string }

function parseProposedFilesJson(
  entry: string,
): Array<{ path: string; content: string }> | null {
  const cleaned = entry
    .trim()
    .replace(/^```(?:json)?\s*\n/i, '')
    .replace(/\n```$/, '')
    .trim()
  if (!cleaned.startsWith('{') || !cleaned.includes('"files"')) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const filesRaw = (parsed as Record<string, unknown>).files
  if (!Array.isArray(filesRaw) || filesRaw.length === 0) return null

  const files: Array<{ path: string; content: string }> = []
  for (const item of filesRaw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const rec = item as Record<string, unknown>
    if (
      typeof rec.path !== 'string' ||
      !rec.path.trim() ||
      typeof rec.content !== 'string'
    ) {
      return null
    }
    files.push({ path: rec.path, content: rec.content })
  }
  return files
}

function formatTruncatedBody(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= 0) return ''
  const worstMarkerLen = `\n... [truncated ${text.length} chars]`.length
  if (maxChars <= worstMarkerLen + 16) {
    const omitted = Math.max(1, text.length)
    return `[truncated ${omitted} chars]`
  }

  let cut = text.slice(0, maxChars - worstMarkerLen)
  const lastNewline = cut.lastIndexOf('\n')
  if (lastNewline > cut.length * 0.7) {
    cut = cut.slice(0, lastNewline)
  }
  let marker = `\n... [truncated ${text.length - cut.length} chars]`
  while (cut.length + marker.length > maxChars && cut.length > 0) {
    cut = cut.slice(0, Math.max(0, maxChars - marker.length))
    marker = `\n... [truncated ${text.length - cut.length} chars]`
  }
  return `${cut}${marker}`
}

/**
 * Expands any `{"files":[{"path","content"}]}` JSON evidence entries into
 * per-file entries and allocates the total character budget with water-filling
 * fairness so small files stay complete and later files are never silently dropped.
 */
export function budgetPrReviewEvidence(
  entries: readonly string[],
  budgetChars: number = PR_REVIEW_EVIDENCE_BUDGET_CHARS,
): string[] {
  const items: EvidenceItem[] = []
  for (const entry of entries) {
    if (typeof entry !== 'string' || entry.length === 0) continue
    const files = parseProposedFilesJson(entry)
    if (files) {
      for (const file of files) {
        items.push({ kind: 'file', path: file.path, content: file.content })
      }
    } else {
      items.push({ kind: 'text', text: entry })
    }
  }
  if (items.length === 0) return []

  const renderedFull = items.map((item) =>
    item.kind === 'file'
      ? `File: ${item.path} (${item.content.length} chars)\n${item.content}`
      : item.text,
  )
  const fullLengths = renderedFull.map((s) => s.length)
  const totalFull = fullLengths.reduce((sum, n) => sum + n, 0)
  if (totalFull <= budgetChars) {
    return renderedFull
  }

  const allocated = new Array<number>(items.length).fill(0)
  let remainingBudget = Math.max(0, budgetChars)
  let remainingCount = items.length
  const order = items.map((_, idx) => idx).sort((a, b) => fullLengths[a] - fullLengths[b])
  for (const idx of order) {
    const fairShare = Math.floor(remainingBudget / remainingCount)
    const share = Math.min(fullLengths[idx], fairShare)
    allocated[idx] = share
    remainingBudget -= share
    remainingCount -= 1
  }

  return items.map((item, idx) => {
    const budget = allocated[idx]
    if (budget >= fullLengths[idx]) return renderedFull[idx]
    if (item.kind === 'file') {
      const header = `File: ${item.path} (${item.content.length} chars)\n`
      const bodyBudget = Math.max(0, budget - header.length)
      return `${header}${formatTruncatedBody(item.content, bodyBudget)}`
    }
    return formatTruncatedBody(item.text, budget)
  })
}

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
    ...budgetPrReviewEvidence(extraEvidence ?? []),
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
