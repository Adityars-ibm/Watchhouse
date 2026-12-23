import { useRef, useState, type FormEvent } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronRight,
  Clock3,
  ExternalLink,
  Eye,
  GitMerge,
  GitPullRequest,
  Layers,
  LockKeyhole,
  RotateCcw,
  Wrench,
} from 'lucide-react'
import type {
  DeliveryReceipt,
  DeliveryTraceRecord,
  PullRequestCandidate,
} from '../../contracts/delivery-v1.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import {
  CandidateCard,
  GATE_HELP,
  githubPrUrl,
  makeIdempotencyKey,
  REPO_SLUG_RE,
  type CandidateFeedback,
  type CiSyncInfo,
  type ConfirmRequest,
  type DeliveryClient,
  type MutationRunner,
  type RegistryReviewerOption,
} from './CandidateCard.tsx'
import { actorLabels, ReceiptList, shortSha } from './ReceiptList.tsx'
import { deliveryStageLabels, traceTimelineSteps } from './validation.ts'

export function githubIssueUrl(
  repoSlug: string | undefined,
  issueRef: string,
): string | null {
  if (!repoSlug || !REPO_SLUG_RE.test(repoSlug)) return null
  const m = /^#?(\d+)$/.exec(issueRef.trim())
  if (!m) return null
  return `https://github.com/${repoSlug}/issues/${m[1]}`
}

export function RegisterPrForm({
  client,
  trace,
  busy,
  runMutation,
  onRegistered,
}: {
  client: DeliveryClient
  trace: DeliveryTraceRecord
  busy: boolean
  runMutation: MutationRunner
  onRegistered?: () => void
}) {
  const defaultKind: PullRequestCandidate['kind'] = trace.specApproved
    ? 'implementation'
    : 'spec'

  const [prId, setPrId] = useState('')
  const [kind, setKind] = useState<PullRequestCandidate['kind']>(defaultKind)
  const [title, setTitle] = useState('')
  const [headSha, setHeadSha] = useState('')
  const [baseSha, setBaseSha] = useState('')
  const [specDigest, setSpecDigest] = useState(trace.approvedSpecDigest ?? '')
  const [policyVersion, setPolicyVersion] = useState('v1')
  const [ciPassed, setCiPassed] = useState(false)
  const [ownerDecisionSatisfied, setOwnerDecisionSatisfied] = useState(true)
  const [nonFunctionalLowRisk, setNonFunctionalLowRisk] = useState(
    trace.riskTier === 'low',
  )
  const [formError, setFormError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    setFormError(null)

    const trimmedPrId = prId.trim()
    const trimmedTitle = title.trim()
    const trimmedHeadSha = headSha.trim()
    const trimmedBaseSha = baseSha.trim()
    const trimmedDigest = specDigest.trim()
    const trimmedPolicy = policyVersion.trim()

    if (!trimmedPrId || trimmedPrId.length > 120) {
      setFormError('PR ID must be between 1 and 120 characters.')
      return
    }
    if (!trimmedTitle || trimmedTitle.length > 240) {
      setFormError('Title must be between 1 and 240 characters.')
      return
    }
    if (!trimmedHeadSha || trimmedHeadSha.length > 120) {
      setFormError('Head SHA must be between 1 and 120 characters.')
      return
    }
    if (!trimmedBaseSha || trimmedBaseSha.length > 120) {
      setFormError('Base SHA must be between 1 and 120 characters.')
      return
    }
    if (!trimmedDigest || trimmedDigest.length > 200) {
      setFormError('Spec digest must be between 1 and 200 characters.')
      return
    }
    if (!trimmedPolicy || trimmedPolicy.length > 60) {
      setFormError('Policy version must be between 1 and 60 characters.')
      return
    }

    const payload: Record<string, unknown> = {
      prId: trimmedPrId,
      changeId: trace.changeId,
      projectId: trace.projectId,
      kind,
      title: trimmedTitle,
      headSha: trimmedHeadSha,
      baseSha: trimmedBaseSha,
      specDigest: trimmedDigest,
      policyVersion: trimmedPolicy,
      ciPassed,
      ownerDecisionSatisfied,
      idempotencyKey: makeIdempotencyKey(),
    }
    if (kind === 'fast_path') {
      payload.nonFunctionalLowRisk = nonFunctionalLowRisk
    }

    const ok = await runMutation(
      async (signal) => {
        await client.registerPr(payload, signal)
      },
      {
        notice: `Registered PR candidate ${trimmedPrId} on ${trace.changeId}.`,
        selectChangeId: trace.changeId,
        onError: setFormError,
      },
    )
    if (ok) {
      setPrId('')
      setTitle('')
      setHeadSha('')
      setBaseSha('')
      setSpecDigest(trace.approvedSpecDigest ?? '')
      setPolicyVersion('v1')
      setCiPassed(false)
      setOwnerDecisionSatisfied(true)
      setNonFunctionalLowRisk(trace.riskTier === 'low')
      onRegistered?.()
    }
  }

  return (
    <form
      className="delivery-form delivery-form-embedded"
      onSubmit={(e) => void handleSubmit(e)}
    >
      <h4 className="delivery-manual-subheading">
        <GitPullRequest aria-hidden="true" />
        Register PR candidate
      </h4>
      {formError && (
        <div className="delivery-banner delivery-banner-danger" role="alert">
          <AlertOctagon aria-hidden="true" />
          <div>
            <strong>Could not register PR candidate</strong>
            <p>{formError}</p>
          </div>
        </div>
      )}
      {!trace.specApproved && kind === 'implementation' && (
        <p className="delivery-hint delivery-hint-warn">
          Spec-first gate: implementation PRs cannot proceed until the spec PR
          is approved and merged.
        </p>
      )}
      {kind === 'fast_path' && trace.riskTier !== 'low' && (
        <p className="delivery-hint delivery-hint-warn">
          Fast-path single approval is only allowed for non-functional low-risk
          changes (current trace risk tier: {trace.riskTier}).
        </p>
      )}
      <div className="delivery-form-grid">
        <label className="delivery-field">
          <span>PR ID *</span>
          <input
            type="text"
            required
            maxLength={120}
            disabled={busy}
            value={prId}
            onChange={(e) => setPrId(e.target.value)}
            placeholder="e.g. PR-108"
          />
        </label>
        <label className="delivery-field">
          <span className="delivery-field-label">
            <span>Kind *</span>
            <HelpTip
              label="PR kind help"
              content="Spec PR defines the change before coding. Implementation PR delivers the approved spec. Fast-path PR is only for non-functional low-risk updates and needs 1 approval."
            />
          </span>
          <select
            value={kind}
            disabled={busy}
            onChange={(e) =>
              setKind(e.target.value as PullRequestCandidate['kind'])
            }
          >
            <option value="spec">Spec PR</option>
            <option value="implementation">Implementation PR</option>
            <option value="fast_path">Fast-path PR</option>
          </select>
        </label>
        <label className="delivery-field delivery-field-wide">
          <span>Title *</span>
          <input
            type="text"
            required
            maxLength={240}
            disabled={busy}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Pull request title"
          />
        </label>
        <label className="delivery-field">
          <span>Head SHA *</span>
          <input
            type="text"
            required
            maxLength={120}
            disabled={busy}
            value={headSha}
            onChange={(e) => setHeadSha(e.target.value)}
            placeholder="e.g. a1b2c3d"
          />
        </label>
        <label className="delivery-field">
          <span>Base SHA *</span>
          <input
            type="text"
            required
            maxLength={120}
            disabled={busy}
            value={baseSha}
            onChange={(e) => setBaseSha(e.target.value)}
            placeholder="e.g. 9f8e7d6"
          />
        </label>
        <label className="delivery-field">
          <span>Spec digest *</span>
          <input
            type="text"
            required
            maxLength={200}
            disabled={busy}
            value={specDigest}
            onChange={(e) => setSpecDigest(e.target.value)}
            placeholder={trace.approvedSpecDigest ?? 'sha256:spec-v1'}
          />
        </label>
        <label className="delivery-field">
          <span>Policy version *</span>
          <input
            type="text"
            required
            maxLength={60}
            disabled={busy}
            value={policyVersion}
            onChange={(e) => setPolicyVersion(e.target.value)}
            placeholder="v1"
          />
        </label>
      </div>
      <div className="delivery-check-row">
        <label className="delivery-check">
          <input
            type="checkbox"
            checked={ciPassed}
            disabled={busy}
            onChange={(e) => setCiPassed(e.target.checked)}
          />
          <span>CI passed</span>
        </label>
        <label className="delivery-check">
          <input
            type="checkbox"
            checked={ownerDecisionSatisfied}
            disabled={busy}
            onChange={(e) => setOwnerDecisionSatisfied(e.target.checked)}
          />
          <span>Owner decision satisfied</span>
        </label>
        {kind === 'fast_path' && (
          <label className="delivery-check">
            <input
              type="checkbox"
              checked={nonFunctionalLowRisk}
              disabled={busy}
              onChange={(e) => setNonFunctionalLowRisk(e.target.checked)}
            />
            <span>Non-functional low-risk</span>
          </label>
        )}
      </div>
      <div className="delivery-form-actions">
        <button type="submit" className="btn primary" disabled={busy}>
          <GitPullRequest aria-hidden="true" />
          Register PR
        </button>
      </div>
    </form>
  )
}

export function TraceActions({
  client,
  trace,
  busy,
  archiveActor,
  rollbackActor,
  runMutation,
  requestConfirm,
}: {
  client: DeliveryClient
  trace: DeliveryTraceRecord
  busy: boolean
  archiveActor: 'merge_service' | 'owner'
  rollbackActor: 'owner' | 'merge_service'
  runMutation: MutationRunner
  requestConfirm: (req: ConfirmRequest) => void
}) {
  const [archiveSummary, setArchiveSummary] = useState('')
  const [candidateSha, setCandidateSha] = useState(trace.archiveCommitSha ?? '')
  const [rollbackReason, setRollbackReason] = useState('')

  function submitArchive() {
    if (busy || trace.archivedOnce) return
    const payload: Record<string, unknown> = {
      actor: archiveActor,
      idempotencyKey: makeIdempotencyKey(),
    }
    const trimmedSummary = archiveSummary.trim()
    if (trimmedSummary) {
      payload.summary = trimmedSummary
    }
    void runMutation(
      async (signal) => {
        await client.archiveTrace(trace.changeId, payload, signal)
      },
      {
        notice: `Archived delivery trace ${trace.changeId}.`,
        selectChangeId: trace.changeId,
      },
    ).then((ok) => {
      if (ok) {
        setArchiveSummary('')
      }
    })
  }

  function handleArchive(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || trace.archivedOnce) return
    const trimmedSummary = archiveSummary.trim()
    requestConfirm({
      title: 'Archive delivery trace?',
      description:
        'This records the single final archive commit for this delivery trace and closes out the change.',
      confirmLabel: 'Archive trace',
      details: [
        { label: 'Change', value: trace.changeId },
        { label: 'Actor', value: actorLabels[archiveActor] },
        ...(trimmedSummary ? [{ label: 'Summary', value: trimmedSummary }] : []),
      ],
      onConfirm: submitArchive,
    })
  }

  function submitRollback() {
    if (busy) return
    const payload: Record<string, unknown> = {
      actor: rollbackActor,
      idempotencyKey: makeIdempotencyKey(),
    }
    const trimmedSha = candidateSha.trim()
    const trimmedReason = rollbackReason.trim()
    if (trimmedSha) {
      payload.candidateSha = trimmedSha
    }
    if (trimmedReason) {
      payload.reason = trimmedReason
    }
    void runMutation(
      async (signal) => {
        await client.rollbackTrace(trace.changeId, payload, signal)
      },
      {
        notice: `Recorded rollback for delivery trace ${trace.changeId}.`,
        selectChangeId: trace.changeId,
      },
    ).then((ok) => {
      if (ok) {
        setRollbackReason('')
      }
    })
  }

  function handleRollback(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const trimmedSha = candidateSha.trim()
    const trimmedReason = rollbackReason.trim()
    requestConfirm({
      title: 'Rollback delivery trace?',
      description:
        'This records a rollback receipt and transitions the delivery trace to rolled back.',
      confirmLabel: 'Confirm rollback',
      danger: true,
      details: [
        { label: 'Change', value: trace.changeId },
        { label: 'Actor', value: actorLabels[rollbackActor] },
        ...(trimmedSha ? [{ label: 'Candidate SHA', value: trimmedSha }] : []),
        ...(trimmedReason ? [{ label: 'Reason', value: trimmedReason }] : []),
      ],
      onConfirm: submitRollback,
    })
  }

  const readyToArchive =
    trace.specApproved &&
    trace.implementationPrsMerged >= trace.implementationPrsTotal &&
    !trace.archivedOnce

  return (
    <div className="delivery-trace-actions">
      <form className="delivery-action-card" onSubmit={handleArchive}>
        <h4>
          <Archive aria-hidden="true" />
          Archive trace
          <HelpTip
            label="Archive trace help"
            content="Records the single final archive commit once the spec is approved and every implementation PR has merged. Unlike rollback, archiving marks the delivery complete."
          />
        </h4>
        <p className="delivery-hint">
          {trace.archivedOnce
            ? 'Already archived (final archive commit recorded).'
            : readyToArchive
              ? 'Ready for the single final archive commit.'
              : `Requires an approved spec and all implementation PRs merged (${trace.implementationPrsMerged}/${trace.implementationPrsTotal}).`}
        </p>
        {archiveActor !== 'merge_service' && (
          <p className="delivery-hint delivery-hint-warn">
            Actor override: {actorLabels[archiveActor]}
          </p>
        )}
        <label className="delivery-field">
          <span>Summary (optional)</span>
          <input
            type="text"
            maxLength={400}
            disabled={busy || trace.archivedOnce}
            value={archiveSummary}
            onChange={(e) => setArchiveSummary(e.target.value)}
            placeholder="Final archive commit summary"
          />
        </label>
        <div className="delivery-form-actions">
          <button
            type="submit"
            className="btn delivery-btn-compact"
            disabled={busy || trace.archivedOnce}
          >
            <Archive aria-hidden="true" />
            {trace.archivedOnce ? 'Archived' : 'Archive trace'}
          </button>
        </div>
      </form>

      <form
        className="delivery-action-card delivery-action-card-danger"
        onSubmit={handleRollback}
      >
        <h4>
          <RotateCcw aria-hidden="true" />
          Rollback trace
          <HelpTip
            label="Rollback trace help"
            content="Records a rollback receipt and marks this trace as rolled back if a merged change caused a regression or needs to be reverted. Unlike archive, this flags the delivery as reverted."
          />
        </h4>
        <p className="delivery-hint">
          Records a rollback receipt and transitions this trace to rolled back.
        </p>
        {rollbackActor !== 'owner' && (
          <p className="delivery-hint delivery-hint-warn">
            Actor override: {actorLabels[rollbackActor]}
          </p>
        )}
        <label className="delivery-field">
          <span>Candidate SHA (optional)</span>
          <input
            type="text"
            maxLength={120}
            disabled={busy}
            value={candidateSha}
            onChange={(e) => setCandidateSha(e.target.value)}
            placeholder={trace.archiveCommitSha ?? `head-${trace.changeId}`}
          />
        </label>
        <label className="delivery-field">
          <span>Reason (optional)</span>
          <input
            type="text"
            maxLength={400}
            disabled={busy}
            value={rollbackReason}
            onChange={(e) => setRollbackReason(e.target.value)}
            placeholder="Why this change is being rolled back"
          />
        </label>
        <div className="delivery-form-actions">
          <button
            type="submit"
            className="btn delivery-btn-compact delivery-btn-danger"
            disabled={busy}
          >
            <RotateCcw aria-hidden="true" />
            Rollback
          </button>
        </div>
      </form>
    </div>
  )
}

export function TraceDetail({
  trace,
  candidates,
  receipts,
  repoSlug,
  reviewers,
  agentNames,
  live,
  client,
  busy,
  syncingPrId,
  ciSyncByPr,
  actionError,
  actionNotice,
  candidateFeedback,
  onCandidateFeedback,
  onSyncCi,
  requestConfirm,
  runMutation,
}: {
  trace: DeliveryTraceRecord
  candidates: PullRequestCandidate[]
  receipts: DeliveryReceipt[]
  repoSlug?: string
  reviewers: RegistryReviewerOption[]
  agentNames: Record<string, string>
  live: boolean
  client: DeliveryClient
  busy: boolean
  syncingPrId: string | null
  ciSyncByPr: Record<string, CiSyncInfo | undefined>
  actionError: string | null
  actionNotice: string | null
  candidateFeedback: Record<string, CandidateFeedback | undefined>
  onCandidateFeedback: (prId: string, feedback: CandidateFeedback | null) => void
  onSyncCi: (candidate: PullRequestCandidate) => void
  requestConfirm: (req: ConfirmRequest) => void
  runMutation: MutationRunner
}) {
  const manualDetailsRef = useRef<HTMLDetailsElement>(null)
  const [archiveActor, setArchiveActor] = useState<'merge_service' | 'owner'>(
    'merge_service',
  )
  const [rollbackActor, setRollbackActor] = useState<'owner' | 'merge_service'>(
    'owner',
  )
  const [issueSyncNotice, setIssueSyncNotice] = useState<{
    kind: 'success' | 'warn' | 'info'
    message: string
  } | null>(null)

  const steps = traceTimelineSteps(trace, candidates)
  const multiPrOpen =
    trace.implementationPrsTotal > 1 && trace.parentIssueOpen
  const parentIssueHref = githubIssueUrl(repoSlug, trace.parentIssueId)
  const stepHelp: Record<string, string | undefined> = {
    'spec-pr': GATE_HELP.spec,
    'impl-prs': GATE_HELP.impl,
    'merge-queue': GATE_HELP.merge,
  }

  return (
    <article
      className="delivery-detail"
      aria-labelledby={`trace-title-${trace.changeId}`}
    >
      <div className="delivery-detail-head">
        <div className="delivery-line spread">
          <div className="delivery-line">
            <span className="delivery-chip">{trace.projectName}</span>
            <span className={`delivery-badge delivery-stage-${trace.stage}`}>
              {deliveryStageLabels[trace.stage]}
            </span>
            <span className="delivery-badge delivery-badge-neutral">
              Risk: {trace.riskTier}
            </span>
            <span className="delivery-badge delivery-badge-neutral">
              L{trace.autonomyLevel} autonomy
            </span>
          </div>
          <div className="delivery-line">
            {trace.shadowComparisonMode && (
              <span className="delivery-badge delivery-badge-shadow">
                <Eye aria-hidden="true" />
                Shadow comparison mode
              </span>
            )}
            {trace.specDriftDetected && (
              <span className="delivery-badge delivery-badge-danger">
                <AlertTriangle aria-hidden="true" />
                Spec drift detected
              </span>
            )}
          </div>
        </div>

        <h2 id={`trace-title-${trace.changeId}`}>{trace.title}</h2>

        {issueSyncNotice && (
          <div
            className={
              'delivery-banner ' +
              (issueSyncNotice.kind === 'warn'
                ? 'delivery-banner-warn'
                : issueSyncNotice.kind === 'info'
                  ? 'delivery-banner-info'
                  : 'delivery-banner-good')
            }
            role="status"
          >
            {issueSyncNotice.kind === 'warn' ? (
              <AlertTriangle aria-hidden="true" />
            ) : issueSyncNotice.kind === 'info' ? (
              <Clock3 aria-hidden="true" />
            ) : (
              <CheckCircle2 aria-hidden="true" />
            )}
            <div>
              <p>{issueSyncNotice.message}</p>
            </div>
          </div>
        )}

        <dl className="delivery-meta-grid">
          <div>
            <dt>Change ID</dt>
            <dd className="delivery-mono">{trace.changeId}</dd>
          </div>
          <div>
            <dt>Decision</dt>
            <dd className="delivery-mono">{trace.decisionId}</dd>
          </div>
          <div>
            <dt>Parent issue</dt>
            <dd>
              {parentIssueHref ? (
                <a
                  href={parentIssueHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="delivery-external-link delivery-mono"
                >
                  {trace.parentIssueId}
                  <ExternalLink aria-label="opens on GitHub in new tab" />
                </a>
              ) : (
                <code className="delivery-mono">{trace.parentIssueId}</code>
              )}{' '}
              · {trace.parentIssueOpen ? 'Open' : 'Closed'}
              {live && !trace.archivedOnce && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="btn delivery-btn-compact"
                    disabled={busy}
                    onClick={() => {
                      setIssueSyncNotice(null)
                      let nextNotice: {
                        kind: 'success' | 'warn' | 'info'
                        message: string
                      } | null = null
                      void runMutation(
                        async (signal) => {
                          const res = await client.syncIssue(trace.changeId, signal)
                          if (res.warning) {
                            nextNotice = { kind: 'warn', message: res.warning }
                          } else if (res.sync.state === 'closed') {
                            nextNotice = {
                              kind: 'success',
                              message: `Parent issue ${trace.parentIssueId} synced: closed.`,
                            }
                          } else if (res.sync.state === 'open') {
                            nextNotice = {
                              kind: 'info',
                              message: `Parent issue ${trace.parentIssueId} synced: open.`,
                            }
                          } else {
                            nextNotice = {
                              kind: 'warn',
                              message: `Parent issue ${trace.parentIssueId} status is unknown.`,
                            }
                          }
                        },
                        { selectChangeId: trace.changeId },
                      ).then((ok) => {
                        if (ok && nextNotice) {
                          setIssueSyncNotice(nextNotice)
                        }
                      })
                    }}
                  >
                    Sync issue
                  </button>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Spec digest</dt>
            <dd className="delivery-mono">
              {trace.approvedSpecDigest ?? 'Unapproved'}
            </dd>
          </div>
          <div>
            <dt>Impl PRs merged</dt>
            <dd>
              {trace.implementationPrsMerged}/{trace.implementationPrsTotal}
            </dd>
          </div>
          <div>
            <dt>Archive commit</dt>
            <dd className="delivery-mono">
              {trace.archivedOnce && trace.archiveCommitSha
                ? shortSha(trace.archiveCommitSha)
                : 'Not archived'}
            </dd>
          </div>
          <div className="delivery-meta-wide">
            <dt>Linked PRs</dt>
            <dd className="delivery-line">
              {trace.prIds.map((prId) => {
                const href = githubPrUrl(repoSlug, prId)
                return href ? (
                  <a
                    key={prId}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="delivery-external-link delivery-mono delivery-pr-chip"
                  >
                    {prId}
                    <ExternalLink aria-label="opens on GitHub in new tab" />
                  </a>
                ) : (
                  <code key={prId} className="delivery-mono delivery-pr-chip">
                    {prId}
                  </code>
                )
              })}
            </dd>
          </div>
        </dl>
      </div>

      <section className="delivery-section" aria-label="Delivery trace timeline">
        <div className="delivery-line spread">
          <h3>
            <Layers aria-hidden="true" />
            End-to-end trace timeline
          </h3>
          <span className="muted">
            Updated <Timestamp value={trace.updatedAt} />
          </span>
        </div>
        <ol className="delivery-timeline">
          {steps.map((step) => {
            const tip = stepHelp[step.id]
            return (
              <li
                key={step.id}
                className={`delivery-step delivery-step-${step.state}`}
              >
                <span className="delivery-step-label-row">
                  <span className="delivery-step-label">{step.label}</span>
                  {tip && <HelpTip label={`${step.label} help`} content={tip} />}
                </span>
                <span className="delivery-step-detail delivery-mono">
                  {step.detail}
                </span>
              </li>
            )
          })}
        </ol>
      </section>

      {!trace.specApproved && (
        <div className="delivery-banner delivery-banner-warn" role="alert">
          <LockKeyhole aria-hidden="true" />
          <div>
            <strong>Spec-first gate active — spec PR not yet merged</strong>
            <p>
              No implementation PR may start or enter the merge queue until the
              spec PR merges and sets an approved spec digest.
            </p>
          </div>
        </div>
      )}

      {multiPrOpen && (
        <div className="delivery-banner delivery-banner-info" role="status">
          <Archive aria-hidden="true" />
          <div>
            <strong>
              Multi-PR delivery in progress — parent issue stays open
            </strong>
            <p>
              {trace.implementationPrsMerged} of {trace.implementationPrsTotal}{' '}
              implementation PRs merged. Parent issue{' '}
              <code className="delivery-mono">{trace.parentIssueId}</code>{' '}
              remains open until all required implementation PRs merge and the
              final archive commit is recorded.
            </p>
          </div>
        </div>
      )}

      {trace.stage === 'rolled_back' && trace.rollbackReceiptId && (
        <div className="delivery-banner delivery-banner-danger" role="alert">
          <RotateCcw aria-hidden="true" />
          <div>
            <strong>Delivery rolled back</strong>
            <p>
              Rollback receipt:{' '}
              <code className="delivery-mono">{trace.rollbackReceiptId}</code>
            </p>
          </div>
        </div>
      )}

      {live && actionError && (
        <div className="delivery-banner delivery-banner-danger" role="alert">
          <AlertOctagon aria-hidden="true" />
          <div>
            <strong>Delivery action rejected</strong>
            <p>{actionError}</p>
          </div>
        </div>
      )}

      {live && actionNotice && (
        <div className="delivery-banner delivery-banner-good" role="status">
          <CheckCircle2 aria-hidden="true" />
          <div>
            <strong>{actionNotice}</strong>
          </div>
        </div>
      )}

      {live && (
        <section className="delivery-section" aria-label="Live delivery actions">
          <div className="delivery-line spread">
            <h3>
              <GitMerge aria-hidden="true" />
              Live delivery actions
            </h3>
            <span className="muted">
              Server-enforced delivery gate invariants
            </span>
          </div>
          <TraceActions
            client={client}
            trace={trace}
            busy={busy}
            archiveActor={archiveActor}
            rollbackActor={rollbackActor}
            runMutation={runMutation}
            requestConfirm={requestConfirm}
          />
          <details
            ref={manualDetailsRef}
            className="delivery-details delivery-details-nested delivery-manual-disclosure"
          >
            <summary>
              <Wrench aria-hidden="true" />
              <span>Manual / developer registration</span>
              <ChevronRight
                className="delivery-summary-chevron"
                aria-hidden="true"
              />
            </summary>
            <div className="delivery-manual-body">
              <p className="delivery-hint">
                Normally PRs register automatically from GitHub and actions use
                their default trusted actors. Expand only for manual
                registration or developer harness testing.
              </p>
              <RegisterPrForm
                client={client}
                trace={trace}
                busy={busy}
                runMutation={runMutation}
                onRegistered={() => {
                  if (manualDetailsRef.current) {
                    manualDetailsRef.current.open = false
                  }
                }}
              />
              <div className="delivery-actor-overrides">
                <h4 className="delivery-manual-subheading">Actor overrides</h4>
                <div className="delivery-form-grid">
                  <label className="delivery-field">
                    <span>Archive actor</span>
                    <select
                      aria-label="Archive actor override"
                      value={archiveActor}
                      disabled={busy || trace.archivedOnce}
                      onChange={(e) =>
                        setArchiveActor(
                          e.target.value as 'merge_service' | 'owner',
                        )
                      }
                    >
                      <option value="merge_service">
                        Merge service (default)
                      </option>
                      <option value="owner">Owner</option>
                    </select>
                  </label>
                  <label className="delivery-field">
                    <span>Rollback actor</span>
                    <select
                      aria-label="Rollback actor override"
                      value={rollbackActor}
                      disabled={busy}
                      onChange={(e) =>
                        setRollbackActor(
                          e.target.value as 'owner' | 'merge_service',
                        )
                      }
                    >
                      <option value="owner">Owner (default)</option>
                      <option value="merge_service">Merge service</option>
                    </select>
                  </label>
                </div>
              </div>
            </div>
          </details>
        </section>
      )}

      {(() => {
        const requiresHumanMerge =
          trace.changeId.startsWith('goal-') &&
          (trace.autonomyLevel < 3 || trace.riskTier !== 'low')
        const humanMergeMeta = requiresHumanMerge
          ? { autonomyLevel: trace.autonomyLevel, riskTier: trace.riskTier }
          : undefined
        return candidates.map((candidate) => (
          <CandidateCard
            key={candidate.prId}
            candidate={candidate}
            repoSlug={repoSlug}
            reviewers={reviewers}
            agentNames={agentNames}
            live={live}
            client={client}
            busy={busy}
            syncing={syncingPrId === candidate.prId}
            ciSync={ciSyncByPr[candidate.prId]}
            feedback={candidateFeedback[candidate.prId] ?? null}
            onFeedback={(fb) => onCandidateFeedback(candidate.prId, fb)}
            onSyncCi={live ? onSyncCi : undefined}
            onRequestAgentReviews={
              live
                ? (cand) => {
                    onCandidateFeedback(cand.prId, null)
                    void client
                      .requestAgentReviews(cand.prId, new AbortController().signal)
                      .then((res) => {
                        onCandidateFeedback(cand.prId, {
                          kind: res.dispatched.length > 0 ? 'info' : res.alreadySatisfied ? 'success' : 'warn',
                          message: res.message,
                        })
                      })
                      .catch((err) => {
                        onCandidateFeedback(cand.prId, {
                          kind: 'error',
                          message:
                            err instanceof Error
                              ? err.message
                              : 'Failed to request floor-agent reviews.',
                        })
                      })
                  }
                : undefined
            }
            humanMergeMeta={humanMergeMeta}
            onVerifyHumanMerge={
              live && requiresHumanMerge
                ? (cand) => {
                    onCandidateFeedback(cand.prId, null)
                    void runMutation(
                      async (signal) => {
                        await client.verifyHumanMerge(trace.projectId, trace.changeId, signal)
                      },
                      {
                        selectChangeId: trace.changeId,
                        onError: (message) =>
                          onCandidateFeedback(cand.prId, {
                            kind: 'error',
                            message,
                          }),
                      },
                    ).then((ok) => {
                      if (ok) {
                        onCandidateFeedback(cand.prId, {
                          kind: 'success',
                          message: `Verified human merge for ${cand.prId}.`,
                        })
                      }
                    })
                  }
                : undefined
            }
            runMutation={runMutation}
            onQueueMerge={
              live
                ? (cand, mergeNow) => {
                    const execute = () => {
                      onCandidateFeedback(cand.prId, null)
                      const payload: Record<string, unknown> = {
                        actor: 'merge_service',
                        mergeNow,
                        headSha: cand.headSha,
                        baseSha: cand.baseSha,
                        specDigest: cand.specDigest,
                        policyVersion: cand.policyVersion,
                        idempotencyKey: makeIdempotencyKey(),
                      }
                      void runMutation(
                        async (signal) => {
                          await client.queueMerge(cand.prId, payload, signal)
                        },
                        {
                          selectChangeId: trace.changeId,
                          onError: (message) =>
                            onCandidateFeedback(cand.prId, {
                              kind: 'error',
                              message,
                            }),
                        },
                      ).then((ok) => {
                        if (ok) {
                          onCandidateFeedback(cand.prId, {
                            kind: 'success',
                            message: mergeNow
                              ? `Merged ${cand.prId} (or recorded shadow verdict if shadow mode is enabled).`
                              : `Queued merge for ${cand.prId}.`,
                          })
                        }
                      })
                    }
                    if (mergeNow) {
                      requestConfirm({
                        title: 'Merge PR now?',
                        description:
                          'This attempts an immediate merge for this pull request if all delivery gates pass.',
                        confirmLabel: 'Merge now',
                        details: [
                          { label: 'PR', value: cand.prId },
                          { label: 'Title', value: cand.title },
                          { label: 'Head SHA', value: shortSha(cand.headSha) },
                        ],
                        onConfirm: execute,
                      })
                    } else {
                      execute()
                    }
                  }
                : undefined
            }
          />
        ))
      })()}

      <ReceiptList receipts={receipts} />
    </article>
  )
}
