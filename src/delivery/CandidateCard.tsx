import { useRef, useState, type FormEvent } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock3,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import type {
  PullRequestCandidate,
  ReviewVerdict,
} from '../../contracts/delivery-v1.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import type { createDeliveryClient, SyncPrCiState } from './client.ts'
import { shortSha } from './ReceiptList.tsx'
import { VerdictRow } from './VerdictRow.tsx'
import {
  checkStatusLabels,
  isVerdictStale,
  mergeQueueStatusLabels,
  prKindLabels,
  REVIEW_ROLES,
} from './validation.ts'

export const REPO_SLUG_RE = /^[\w-]+\/[\w.-]+$/

export function makeIdempotencyKey(): string {
  return crypto.randomUUID()
}

export type DeliveryClient = ReturnType<typeof createDeliveryClient>

export type CandidateFeedback = {
  kind: 'error' | 'success' | 'warn' | 'info'
  message: string
}

export type CiSyncInfo = {
  state: SyncPrCiState
  summary: string
  checkCount: number
  recordedAt: string
}

export type RegistryReviewerOption = {
  bindingId: string
  reviewerId: string
  displayName: string
  role: ReviewVerdict['role']
  isShadow: boolean
}

export type ConfirmRequest = {
  title: string
  description: string
  confirmLabel: string
  danger?: boolean
  details: Array<{ label: string; value: string }>
  onConfirm: () => void
}

export type MutationRunner = (
  operation: (signal: AbortSignal) => Promise<void>,
  options?: {
    notice?: string
    nextProjectId?: string
    selectChangeId?: string
    onError?: (message: string) => void
  },
) => Promise<boolean>

export const GATE_HELP = {
  spec: 'Spec PR gate: the specification PR must be reviewed, approved, and merged before implementation PRs can move forward.',
  impl: 'Implementation PR gate: code changes linked to the approved spec digest. All required implementation PRs must merge before archiving.',
  merge:
    'Merge queue gate: checks passing CI, required peer reviews, owner decision, and matching commit revision before merging.',
  peerReview:
    'Requires 2 distinct, active, independent approvals matching the current commit revision (or 1 for low-risk fast-path PRs). Shadow, contributor, alias, and stale votes never count.',
} as const

export function githubPrUrl(
  repoSlug: string | undefined,
  prId: string,
): string | null {
  if (!repoSlug || !REPO_SLUG_RE.test(repoSlug)) return null
  const m = /^(?:PR[-_#]?)?(\d+)$/i.exec(prId.trim())
  if (!m) return null
  return `https://github.com/${repoSlug}/pull/${m[1]}`
}

export function formatCiSyncBanner(
  summary: string,
  checkCount: number,
  changed = false,
): string {
  const trimmed = summary.trim()
  const alreadyHasCount =
    /\(\d+(?:\/\d+)?\s+checks?\b|\(\d+\/\d+\)/.test(trimmed)
  const countSuffix = alreadyHasCount
    ? ''
    : ` (${checkCount} ${checkCount === 1 ? 'check' : 'checks'})`
  const updatedSuffix = changed
    ? trimmed.endsWith('.') && !countSuffix
      ? ' PR state updated.'
      : ' — PR state updated.'
    : ''
  return `${trimmed}${countSuffix}${updatedSuffix}`
}

export function PeerReviewBadge({
  status,
  showHelp = false,
}: {
  status: PullRequestCandidate['peerReviewCheck']
  showHelp?: boolean
}) {
  const Icon =
    status === 'passed'
      ? ShieldCheck
      : status === 'failed'
        ? ShieldAlert
        : Clock3
  return (
    <span className="delivery-check-wrap">
      <span className={`delivery-badge delivery-check-${status}`}>
        <Icon aria-hidden="true" />
        <code>dam/peer-review</code> · {checkStatusLabels[status]}
      </span>
      {showHelp && (
        <HelpTip
          label="dam/peer-review check help"
          align="right"
          content={GATE_HELP.peerReview}
        />
      )}
    </span>
  )
}

export function RecordVerdictForm({
  candidate,
  client,
  reviewers,
  busy,
  runMutation,
  onFeedback,
}: {
  candidate: PullRequestCandidate
  client: DeliveryClient
  reviewers: RegistryReviewerOption[]
  busy: boolean
  runMutation: MutationRunner
  onFeedback: (feedback: CandidateFeedback | null) => void
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const idempotencyRef = useRef<{ signature: string; key: string } | null>(null)
  const [selectedBindingId, setSelectedBindingId] = useState('')
  const [reviewerId, setReviewerId] = useState('')
  const [role, setRole] = useState<ReviewVerdict['role']>('qa')
  const [verdict, setVerdict] = useState<ReviewVerdict['verdict']>('approve')
  const [isIndependent, setIsIndependent] = useState(true)
  const [isShadow, setIsShadow] = useState(false)
  const [isContributorOrAlias, setIsContributorOrAlias] = useState(false)
  const [scopeChecked, setScopeChecked] = useState('')
  const [omissionsText, setOmissionsText] = useState('')

  function idempotencyKeyFor(
    payloadWithoutKey: Record<string, unknown>,
  ): string {
    const signature = JSON.stringify(payloadWithoutKey)
    if (idempotencyRef.current?.signature === signature) {
      return idempotencyRef.current.key
    }
    const key = makeIdempotencyKey()
    idempotencyRef.current = { signature, key }
    return key
  }

  function handleSelectReviewer(bindingId: string) {
    setSelectedBindingId(bindingId)
    const picked = reviewers.find((r) => r.bindingId === bindingId)
    if (!picked) return
    setReviewerId(picked.reviewerId)
    setRole(picked.role)
    setIsShadow(picked.isShadow)
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    onFeedback(null)

    const trimmedReviewerId = reviewerId.trim()
    const trimmedScope = scopeChecked.trim()
    const omissions = omissionsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)

    if (!trimmedReviewerId || trimmedReviewerId.length > 120) {
      onFeedback({
        kind: 'error',
        message: 'Reviewer ID must be between 1 and 120 characters.',
      })
      return
    }
    if (!trimmedScope || trimmedScope.length > 400) {
      onFeedback({
        kind: 'error',
        message: 'Scope checked must be between 1 and 400 characters.',
      })
      return
    }

    const basePayload: Record<string, unknown> = {
      reviewerId: trimmedReviewerId,
      role,
      verdict,
      isIndependent,
      isShadow,
      isContributorOrAlias,
      headSha: candidate.headSha,
      baseSha: candidate.baseSha,
      specDigest: candidate.specDigest,
      policyVersion: candidate.policyVersion,
      scopeChecked: trimmedScope,
      omissions,
    }
    const payload: Record<string, unknown> = {
      ...basePayload,
      idempotencyKey: idempotencyKeyFor(basePayload),
    }

    const ok = await runMutation(
      async (signal) => {
        await client.recordVerdict(candidate.prId, payload, signal)
      },
      {
        selectChangeId: candidate.changeId,
        onError: (message) => onFeedback({ kind: 'error', message }),
      },
    )
    if (ok) {
      idempotencyRef.current = null
      setSelectedBindingId('')
      setReviewerId('')
      setRole('qa')
      setVerdict('approve')
      setIsIndependent(true)
      setIsShadow(false)
      setIsContributorOrAlias(false)
      setScopeChecked('')
      setOmissionsText('')
      if (detailsRef.current) detailsRef.current.open = false
      onFeedback({
        kind: 'success',
        message: 'Verdict recorded · dam/peer-review updated',
      })
    }
  }

  return (
    <details
      ref={detailsRef}
      className="delivery-details delivery-details-nested delivery-verdict-form"
    >
      <summary>
        <ShieldCheck aria-hidden="true" />
        <span>Manual verdict override</span>
        <ChevronRight className="delivery-summary-chevron" aria-hidden="true" />
      </summary>
      <form className="delivery-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="delivery-line spread">
          <span className="delivery-hint">
            Bound to revision{' '}
            <span className="delivery-sha-chip" title={candidate.headSha}>
              {shortSha(candidate.headSha)}
            </span>
          </span>
          <HelpTip
            label="Revision binding help"
            align="right"
            content="Verdicts are pinned to the exact head SHA, base SHA, spec digest, and policy version so stale reviews can never pass a newer revision."
          />
        </div>
        <div className="delivery-form-grid">
          {reviewers.length > 0 && (
            <label className="delivery-field">
              <span className="delivery-field-label">
                <span>Active Registry reviewer (optional)</span>
                <HelpTip
                  label="Registry reviewer help"
                  content="Pick an active reviewer from this project's Registry to auto-fill Reviewer ID, role, and shadow status. You can still enter any custom ID below."
                />
              </span>
              <select
                value={selectedBindingId}
                disabled={busy}
                onChange={(e) => handleSelectReviewer(e.target.value)}
              >
                <option value="">Custom Reviewer ID…</option>
                {reviewers.map((r) => (
                  <option key={r.bindingId} value={r.bindingId}>
                    {r.displayName} · {r.role} · {r.reviewerId}
                    {r.isShadow ? ' (shadow)' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="delivery-field">
            <span className="delivery-field-label">
              <span>Reviewer ID *</span>
              <HelpTip
                label="Reviewer ID help"
                content="Unique identifier for the reviewer recording this verdict. Two distinct eligible reviewers are needed for normal PRs."
              />
            </span>
            <input
              type="text"
              required
              maxLength={120}
              disabled={busy}
              value={reviewerId}
              onChange={(e) => {
                setSelectedBindingId('')
                setReviewerId(e.target.value)
              }}
              placeholder="Select a floor agent above or enter agent ID"
            />
          </label>
          <label className="delivery-field">
            <span className="delivery-field-label">
              <span>Role *</span>
              <HelpTip
                label="Role help"
                content="Review discipline used for this verdict (for example QA, security, backend, or UI)."
              />
            </span>
            <select
              value={role}
              disabled={busy}
              onChange={(e) =>
                setRole(e.target.value as ReviewVerdict['role'])
              }
            >
              {REVIEW_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
          <label className="delivery-field">
            <span className="delivery-field-label">
              <span>Verdict *</span>
              <HelpTip
                label="Verdict help"
                content="Approve adds an approval if eligible. Request changes blocks merging until addressed. Security veto immediately blocks the PR regardless of other approvals."
              />
            </span>
            <select
              value={verdict}
              disabled={busy}
              onChange={(e) =>
                setVerdict(e.target.value as ReviewVerdict['verdict'])
              }
            >
              <option value="approve">Approve</option>
              <option value="request_changes">Request changes</option>
              <option value="veto">Security veto (block)</option>
            </select>
          </label>
          <label className="delivery-field delivery-field-wide">
            <span className="delivery-field-label">
              <span>Scope checked *</span>
              <HelpTip
                label="Scope checked help"
                content="Summarize the exact files, invariants, tests, or acceptance criteria you personally verified."
              />
            </span>
            <textarea
              required
              maxLength={400}
              disabled={busy}
              value={scopeChecked}
              onChange={(e) => setScopeChecked(e.target.value)}
              placeholder="Describe the files, invariants, and checks verified"
            />
          </label>
          <label className="delivery-field delivery-field-wide">
            <span className="delivery-field-label">
              <span>Omissions (one per line, optional)</span>
              <HelpTip
                label="Omissions help"
                content="List anything intentionally skipped or not yet tested (such as load testing or browser checks) so reviewers and owners can judge risk."
              />
            </span>
            <textarea
              disabled={busy}
              value={omissionsText}
              onChange={(e) => setOmissionsText(e.target.value)}
              placeholder="List any areas not reviewed, one per line"
            />
          </label>
        </div>
        <div className="delivery-check-row">
          <span className="delivery-check-wrap">
            <label className="delivery-check">
              <input
                type="checkbox"
                checked={isIndependent}
                disabled={busy}
                onChange={(e) => setIsIndependent(e.target.checked)}
              />
              <span>Independent reviewer</span>
            </label>
            <HelpTip
              label="Independent reviewer help"
              content="Only independent reviewers count toward approval gates. Uncheck if the reviewer helped author or direct this change."
            />
          </span>
          <span className="delivery-check-wrap">
            <label className="delivery-check">
              <input
                type="checkbox"
                checked={isShadow}
                disabled={busy}
                onChange={(e) => setIsShadow(e.target.checked)}
              />
              <span>Shadow reviewer</span>
            </label>
            <HelpTip
              label="Shadow reviewer help"
              content="Shadow votes are recorded for calibration and comparison only. They never count toward dam/peer-review approvals."
            />
          </span>
          <span className="delivery-check-wrap">
            <label className="delivery-check">
              <input
                type="checkbox"
                checked={isContributorOrAlias}
                disabled={busy}
                onChange={(e) => setIsContributorOrAlias(e.target.checked)}
              />
              <span>Contributor or alias</span>
            </label>
            <HelpTip
              label="Contributor or alias help"
              content="Check this if the reviewer contributed commits or is an alias for an author. Contributor and alias votes are excluded from approval counts."
            />
          </span>
        </div>
        <div className="delivery-form-actions">
          <button
            type="submit"
            className="btn primary delivery-btn-compact"
            disabled={busy}
          >
            <ShieldCheck aria-hidden="true" />
            Submit verdict
          </button>
        </div>
      </form>
    </details>
  )
}

export function CandidateCard({
  candidate,
  repoSlug,
  reviewers,
  agentNames,
  live,
  client,
  busy,
  syncing,
  ciSync,
  feedback,
  onFeedback,
  onSyncCi,
  onRequestAgentReviews,
  humanMergeMeta,
  onVerifyHumanMerge,
  runMutation,
  onQueueMerge,
}: {
  candidate: PullRequestCandidate
  repoSlug?: string
  reviewers: RegistryReviewerOption[]
  agentNames: Record<string, string>
  live: boolean
  client: DeliveryClient
  busy: boolean
  syncing: boolean
  ciSync?: CiSyncInfo
  feedback: CandidateFeedback | null
  onFeedback: (feedback: CandidateFeedback | null) => void
  onSyncCi?: (candidate: PullRequestCandidate) => void
  onRequestAgentReviews?: (candidate: PullRequestCandidate) => void
  humanMergeMeta?: { autonomyLevel: number; riskTier: string }
  onVerifyHumanMerge?: (candidate: PullRequestCandidate) => void
  runMutation: MutationRunner
  onQueueMerge?: (candidate: PullRequestCandidate, mergeNow: boolean) => void
}) {
  const isRejected = candidate.mergeQueueStatus === 'rejected'
  const isMerged = candidate.mergeQueueStatus === 'merged'
  const hasStaleVerdict = candidate.verdicts.some((v) =>
    isVerdictStale(candidate, v),
  )
  const isStale = candidate.staleReason !== null || hasStaleVerdict
  const readyForHumanMerge =
    candidate.ciPassed &&
    candidate.peerReviewCheck === 'passed' &&
    candidate.eligibleApprovalCount >= candidate.requiredApprovals &&
    !candidate.hasSecurityVeto &&
    !isStale &&
    candidate.ownerDecisionSatisfied
  const humanMergeGuidance = (() => {
    if (!humanMergeMeta) return undefined
    if (readyForHumanMerge) {
      return `Ready for human merge (L${humanMergeMeta.autonomyLevel} · ${humanMergeMeta.riskTier} risk): merge this PR on GitHub, then click Verify human merge to reflect it here.`
    }
    const missing: string[] = []
    if (candidate.eligibleApprovalCount < candidate.requiredApprovals) {
      missing.push(
        `${candidate.eligibleApprovalCount}/${candidate.requiredApprovals} independent approvals`,
      )
    }
    if (!candidate.ciPassed) missing.push('passing CI')
    if (!candidate.ownerDecisionSatisfied) missing.push('owner decision')
    if (candidate.hasSecurityVeto) missing.push('security veto cleared')
    if (isStale) missing.push('fresh review for current revision')
    if (missing.length === 0) {
      missing.push('all review checks passing')
    }
    return `Human merge required (L${humanMergeMeta.autonomyLevel} · ${humanMergeMeta.riskTier} risk): still need ${missing.join(' and ')} before Watchhouse can verify your GitHub merge.`
  })()
  const prHref = githubPrUrl(repoSlug, candidate.prId)
  const hasCiFailureBlocker = candidate.unresolvedBlockers.some((b) =>
    /\bci\b.*fail/i.test(b),
  )
  const ciBadgeTone = candidate.ciPassed
    ? 'delivery-badge-good'
    : ciSync?.state === 'failed' || hasCiFailureBlocker
      ? 'delivery-badge-danger'
      : 'delivery-badge-warn'
  const ciBadgeLabel = candidate.ciPassed
    ? 'CI passed'
    : ciSync?.state === 'failed'
      ? 'CI failed'
      : ciSync?.state === 'pending' || ciSync?.state === 'unknown'
        ? 'CI pending'
        : hasCiFailureBlocker
          ? 'CI failed'
          : 'CI pending / not synced'

  return (
    <section
      className="delivery-section delivery-candidate"
      aria-labelledby={`pr-title-${candidate.prId}`}
    >
      <div className="delivery-line spread">
        <div className="delivery-line">
          <span className={`delivery-badge delivery-kind-${candidate.kind}`}>
            <GitPullRequest aria-hidden="true" />
            {prKindLabels[candidate.kind]}
          </span>
          {prHref ? (
            <a
              href={prHref}
              target="_blank"
              rel="noopener noreferrer"
              className="delivery-external-link delivery-mono"
            >
              {candidate.prId}
              <ExternalLink aria-label="opens on GitHub in new tab" />
            </a>
          ) : (
            <code className="delivery-mono muted">{candidate.prId}</code>
          )}
          <span
            className="delivery-sha-chip"
            title={`Head SHA: ${candidate.headSha}`}
          >
            {shortSha(candidate.headSha)}
          </span>
          <span
            className={`delivery-badge delivery-queue-${candidate.mergeQueueStatus}`}
          >
            <GitMerge aria-hidden="true" />
            {mergeQueueStatusLabels[candidate.mergeQueueStatus]}
          </span>
        </div>
        <PeerReviewBadge status={candidate.peerReviewCheck} showHelp />
      </div>

      <h3 id={`pr-title-${candidate.prId}`}>{candidate.title}</h3>

      <div className="delivery-line delivery-flags">
        <span
          className={`delivery-badge ${ciBadgeTone}`}
          title={ciSync?.summary}
        >
          {ciBadgeLabel}
        </span>
        <span className="delivery-badge delivery-badge-neutral">
          Approvals: {candidate.eligibleApprovalCount}/
          {candidate.requiredApprovals}
          {candidate.kind === 'fast_path' ? ' (fast path)' : ' distinct'}
        </span>
        <span
          className={
            'delivery-badge ' +
            (candidate.ownerDecisionSatisfied
              ? 'delivery-badge-good'
              : 'delivery-badge-warn')
          }
        >
          Owner decision:{' '}
          {candidate.ownerDecisionSatisfied ? 'Satisfied' : 'Pending'}
        </span>
        {candidate.hasSecurityVeto && (
          <span className="delivery-badge delivery-badge-danger">
            <AlertOctagon aria-hidden="true" />
            Security veto active
          </span>
        )}
      </div>

      <TechDetails label="Technical details">
        <dl className="delivery-tech-dl">
          <div>
            <dt>Head SHA</dt>
            <dd className="delivery-mono">{candidate.headSha}</dd>
          </div>
          <div>
            <dt>Base SHA</dt>
            <dd className="delivery-mono">{candidate.baseSha}</dd>
          </div>
          <div>
            <dt>Spec digest</dt>
            <dd className="delivery-mono">{candidate.specDigest}</dd>
          </div>
          <div>
            <dt>Policy version</dt>
            <dd className="delivery-mono">{candidate.policyVersion}</dd>
          </div>
          {ciSync && (
            <div>
              <dt>Last CI sync</dt>
              <dd>
                {formatCiSyncBanner(ciSync.summary, ciSync.checkCount)} ·{' '}
                <Timestamp value={ciSync.recordedAt} />
              </dd>
            </div>
          )}
        </dl>
      </TechDetails>

      {isStale && (
        <div className="delivery-banner delivery-banner-danger" role="alert">
          <AlertTriangle aria-hidden="true" />
          <div>
            <strong>Stale revision — prior approvals invalidated</strong>
            <p>
              {candidate.staleReason ??
                'Candidate revision changed after recorded verdicts. Fresh independent approvals are required.'}
            </p>
          </div>
        </div>
      )}

      {candidate.unresolvedBlockers.length > 0 && (
        <div className="delivery-blockers" role="status">
          <h4>Unresolved blockers</h4>
          <ul>
            {candidate.unresolvedBlockers.map((blocker, idx) => (
              <li key={idx}>{blocker}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="delivery-verdicts-group">
        <div className="delivery-line spread">
          <h4>Review verdicts ({candidate.verdicts.length})</h4>
          <div className="delivery-line">
            {live &&
              !isMerged &&
              !isRejected &&
              candidate.eligibleApprovalCount < candidate.requiredApprovals &&
              onRequestAgentReviews && (
                <button
                  type="button"
                  className="btn delivery-btn-compact"
                  disabled={busy}
                  onClick={() => onRequestAgentReviews(candidate)}
                >
                  <ShieldCheck aria-hidden="true" />
                  Request agent reviews
                </button>
              )}
            <span className="muted">
              Shadow, contributor, alias &amp; stale votes carry zero gate
            authority
          </span>
          </div>
        </div>
        {candidate.verdicts.length === 0 ? (
          <p className="delivery-empty">No review verdicts recorded yet.</p>
        ) : (
          <div className="delivery-verdicts-list">
            {candidate.verdicts.map((v) => (
              <VerdictRow
                key={v.verdictId}
                candidate={candidate}
                verdict={v}
                agentNames={agentNames}
              />
            ))}
          </div>
        )}
        {live && !isRejected && !isMerged && (
          <RecordVerdictForm
            candidate={candidate}
            client={client}
            reviewers={reviewers}
            busy={busy}
            runMutation={runMutation}
            onFeedback={onFeedback}
          />
        )}
      </div>

      {live && feedback && (
        <div
          className={
            'delivery-banner ' +
            (feedback.kind === 'error'
              ? 'delivery-banner-danger'
              : feedback.kind === 'warn'
                ? 'delivery-banner-warn'
                : feedback.kind === 'info'
                  ? 'delivery-banner-info'
                  : 'delivery-banner-good')
          }
          role={feedback.kind === 'error' ? 'alert' : 'status'}
        >
          {feedback.kind === 'error' ? (
            <AlertOctagon aria-hidden="true" />
          ) : feedback.kind === 'warn' ? (
            <AlertTriangle aria-hidden="true" />
          ) : feedback.kind === 'info' ? (
            <Clock3 aria-hidden="true" />
          ) : (
            <CheckCircle2 aria-hidden="true" />
          )}
          <div>
            <strong>
              {feedback.kind === 'error'
                ? 'PR action failed'
                : feedback.kind === 'warn'
                  ? 'CI status update'
                  : feedback.kind === 'info'
                    ? 'CI status update'
                    : feedback.message}
            </strong>
            {feedback.kind !== 'success' && <p>{feedback.message}</p>}
          </div>
        </div>
      )}

      {live && !isMerged && !isRejected && humanMergeGuidance && (
        <div className="delivery-banner delivery-banner-info" role="status">
          <Clock3 aria-hidden="true" />
          <div>
            <p>{humanMergeGuidance}</p>
          </div>
        </div>
      )}

      {live && (onSyncCi || onQueueMerge || onVerifyHumanMerge) && (
        <div className="delivery-candidate-actions">
          <span className="muted">
            {isMerged
              ? candidate.mergedCommitSha
                ? `Merged at ${shortSha(candidate.mergedCommitSha)}`
                : 'Already merged'
              : isRejected
                ? 'Closed / superseded'
                : `Revision ${shortSha(candidate.headSha)}`}
          </span>
          <div className="delivery-line">
            {onSyncCi && (
              <span className="delivery-check-wrap">
                <button
                  type="button"
                  className="btn delivery-btn-compact"
                  disabled={busy || syncing || isRejected}
                  onClick={() => onSyncCi(candidate)}
                >
                  <RefreshCw
                    className={syncing ? 'delivery-spin' : undefined}
                    aria-hidden="true"
                  />
                  {syncing ? 'Syncing CI…' : 'Sync CI'}
                </button>
                <HelpTip
                  label="Sync CI help"
                  content="Fetches the latest GitHub check-run results for this PR's head commit and updates whether CI passed, failed, or is still pending."
                />
              </span>
            )}
            {onVerifyHumanMerge && !isMerged && !isRejected ? (
              <>
                {prHref && (
                  <a
                    href={prHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn delivery-btn-compact"
                  >
                    <ExternalLink aria-hidden="true" />
                    Merge on GitHub
                  </a>
                )}
                <button
                  type="button"
                  className={
                    readyForHumanMerge
                      ? 'btn primary delivery-btn-compact'
                      : 'btn delivery-btn-compact'
                  }
                  disabled={busy || !readyForHumanMerge}
                  title={
                    readyForHumanMerge
                      ? 'Check GitHub and mark this PR as merged in Watchhouse'
                      : humanMergeGuidance
                  }
                  onClick={() => onVerifyHumanMerge(candidate)}
                >
                  <CheckCircle2 aria-hidden="true" />
                  Verify human merge
                </button>
                <HelpTip
                  label="Verify human merge help"
                  align="right"
                  content="At L0–L2 or medium/high risk, merge the PR yourself on GitHub after gates pass, then click Verify human merge so Watchhouse records the merge and advances the pipeline."
                />
              </>
            ) : (
              onQueueMerge && (
                <>
                  <button
                    type="button"
                    className="btn delivery-btn-compact"
                    disabled={busy || isMerged || isRejected}
                    title={isRejected ? 'PR was closed and superseded' : undefined}
                    onClick={() => onQueueMerge(candidate, false)}
                  >
                    <GitMerge aria-hidden="true" />
                    Queue merge
                  </button>
                  <button
                    type="button"
                    className="btn primary delivery-btn-compact"
                    disabled={busy || isMerged || isRejected}
                    title={isRejected ? 'PR was closed and superseded' : undefined}
                    onClick={() => onQueueMerge(candidate, true)}
                  >
                    <GitMerge aria-hidden="true" />
                    Merge now
                  </button>
                  <HelpTip
                    label="Queue merge vs Merge now help"
                    align="right"
                    content="Queue merge adds this PR to the merge queue to land once checks clear. Merge now attempts an immediate merge once gates pass and asks for confirmation."
                  />
                </>
              )
            )}
          </div>
        </div>
      )}
    </section>
  )
}
