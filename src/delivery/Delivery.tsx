import { useEffect, useRef, useState } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock3,
  Eye,
  GitMerge,
  GitPullRequest,
  Layers,
  LockKeyhole,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import type {
  DeliveryReceipt,
  DeliverySnapshot,
  DeliveryTraceRecord,
  PullRequestCandidate,
  ReviewVerdict,
} from '../../contracts/delivery-v1.ts'
import { Panel } from '../memory/Panel.tsx'
import { createDeliveryClient, DeliveryApiError } from './client.ts'
import {
  DELIVERY_FIXTURES,
  loadDeliveryFixture,
  type DeliveryFixtureName,
} from './preview.ts'
import {
  checkStatusLabels,
  deliveryStageLabels,
  filterDeliveryTraces,
  ineligibleVerdictFlags,
  isVerdictStale,
  mergeQueueStatusLabels,
  prKindLabels,
  receiptKindLabels,
  traceTimelineSteps,
  verdictMismatchFields,
} from './validation.ts'

const utcFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})

function Timestamp({ at }: { at: string }) {
  return <time dateTime={at}>{utcFormat.format(Date.parse(at))} UTC</time>
}

function PeerReviewBadge({
  status,
}: {
  status: PullRequestCandidate['peerReviewCheck']
}) {
  const Icon =
    status === 'passed'
      ? ShieldCheck
      : status === 'failed'
        ? ShieldAlert
        : Clock3
  return (
    <span className={`delivery-badge delivery-check-${status}`}>
      <Icon aria-hidden="true" />
      <code>dam/peer-review</code> · {checkStatusLabels[status]}
    </span>
  )
}

function VerdictRow({
  candidate,
  verdict,
}: {
  candidate: PullRequestCandidate
  verdict: ReviewVerdict
}) {
  const stale = isVerdictStale(candidate, verdict)
  const mismatches = verdictMismatchFields(candidate, verdict)
  const flags = ineligibleVerdictFlags(candidate, verdict)
  const invalid = !verdict.eligible || stale

  return (
    <article
      className={
        'delivery-verdict' +
        (verdict.verdict === 'veto' ? ' veto' : '') +
        (invalid ? ' ineligible' : ' eligible')
      }
    >
      <div className="delivery-line spread">
        <div className="delivery-line">
          <strong>{verdict.reviewerId}</strong>
          <span className="delivery-role">{verdict.role}</span>
          <span
            className={`delivery-badge delivery-vote-${verdict.verdict}`}
          >
            {verdict.verdict === 'approve'
              ? 'Approve'
              : verdict.verdict === 'veto'
                ? 'Security veto'
                : 'Request changes'}
          </span>
        </div>
        <span
          className={
            'delivery-badge ' +
            (invalid ? 'delivery-badge-danger' : 'delivery-badge-good')
          }
        >
          {invalid ? (
            <XCircle aria-hidden="true" />
          ) : (
            <CheckCircle2 aria-hidden="true" />
          )}
          {invalid ? 'Ineligible' : 'Eligible'}
        </span>
      </div>

      {flags.length > 0 && (
        <div className="delivery-line delivery-flags" aria-label="Ineligibility flags">
          {flags.map((flag) => (
            <span key={flag} className="delivery-badge delivery-badge-warn">
              {flag}
            </span>
          ))}
        </div>
      )}

      {verdict.ineligibilityReason && (
        <p className="delivery-reason">
          <strong>Excluded:</strong> {verdict.ineligibilityReason}
        </p>
      )}

      {stale && (
        <p className="delivery-reason">
          <strong>Revision mismatch ({mismatches.join(', ')}):</strong>{' '}
          verdict recorded on <code className="delivery-mono">{verdict.headSha}</code>{' '}
          / <code className="delivery-mono">{verdict.specDigest}</code>, current PR is{' '}
          <code className="delivery-mono">{candidate.headSha}</code> /{' '}
          <code className="delivery-mono">{candidate.specDigest}</code>.
        </p>
      )}

      <div className="delivery-line spread delivery-verdict-foot">
        <span className="muted">Scope: {verdict.scopeChecked}</span>
        <small className="muted">
          <Timestamp at={verdict.recordedAt} />
        </small>
      </div>

      {verdict.omissions.length > 0 && (
        <div className="delivery-omissions">
          <strong>Omissions noted:</strong> {verdict.omissions.join('; ')}
        </div>
      )}
    </article>
  )
}

function CandidateCard({ candidate }: { candidate: PullRequestCandidate }) {
  const hasStaleVerdict = candidate.verdicts.some((v) =>
    isVerdictStale(candidate, v),
  )
  const isStale = candidate.staleReason !== null || hasStaleVerdict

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
          <code className="delivery-mono muted">{candidate.prId}</code>
          <span
            className={`delivery-badge delivery-queue-${candidate.mergeQueueStatus}`}
          >
            <GitMerge aria-hidden="true" />
            {mergeQueueStatusLabels[candidate.mergeQueueStatus]}
          </span>
        </div>
        <PeerReviewBadge status={candidate.peerReviewCheck} />
      </div>

      <h3 id={`pr-title-${candidate.prId}`}>{candidate.title}</h3>

      <div className="delivery-line delivery-flags">
        <span
          className={
            'delivery-badge ' +
            (candidate.ciPassed ? 'delivery-badge-good' : 'delivery-badge-danger')
          }
        >
          CI {candidate.ciPassed ? 'passed' : 'failed'}
        </span>
        <span className="delivery-badge delivery-badge-neutral">
          Approvals: {candidate.eligibleApprovalCount}/{candidate.requiredApprovals}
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

      <dl className="delivery-meta-grid">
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
      </dl>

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
          <span className="muted">
            Shadow, contributor, alias &amp; stale votes carry zero gate authority
          </span>
        </div>
        {candidate.verdicts.length === 0 ? (
          <p className="delivery-empty">No review verdicts recorded yet.</p>
        ) : (
          <div className="delivery-verdicts-list">
            {candidate.verdicts.map((v) => (
              <VerdictRow key={v.verdictId} candidate={candidate} verdict={v} />
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

function TraceDetail({
  trace,
  candidates,
  receipts,
}: {
  trace: DeliveryTraceRecord
  candidates: PullRequestCandidate[]
  receipts: DeliveryReceipt[]
}) {
  const steps = traceTimelineSteps(trace, candidates)
  const multiPrOpen =
    trace.implementationPrsTotal > 1 && trace.parentIssueOpen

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
              <code className="delivery-mono">{trace.parentIssueId}</code> ·{' '}
              {trace.parentIssueOpen ? 'Open' : 'Closed'}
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
                ? `${trace.archiveCommitSha} (once)`
                : 'Not archived'}
            </dd>
          </div>
          <div className="delivery-meta-wide">
            <dt>Linked PRs</dt>
            <dd className="delivery-line">
              {trace.prIds.map((prId) => (
                <code key={prId} className="delivery-mono delivery-pr-chip">
                  {prId}
                </code>
              ))}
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
            Updated <Timestamp at={trace.updatedAt} />
          </span>
        </div>
        <ol className="delivery-timeline">
          {steps.map((step) => (
            <li
              key={step.id}
              className={`delivery-step delivery-step-${step.state}`}
            >
              <span className="delivery-step-label">{step.label}</span>
              <span className="delivery-step-detail delivery-mono">
                {step.detail}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {!trace.specApproved && (
        <div className="delivery-banner delivery-banner-warn" role="alert">
          <LockKeyhole aria-hidden="true" />
          <div>
            <strong>Spec-first gate active — G1 spec PR not yet merged</strong>
            <p>
              No implementation PR may start or enter the merge queue until the
              G1 spec PR merges and sets an approved spec digest.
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
              single final archive commit lands (<code>archivedOnce: false</code>
              ).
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

      {candidates.map((candidate) => (
        <CandidateCard key={candidate.prId} candidate={candidate} />
      ))}

      <section className="delivery-section" aria-label="Delivery receipts">
        <div className="delivery-line spread">
          <h3>
            <ReceiptText aria-hidden="true" />
            Receipts ({receipts.length})
          </h3>
          <span className="muted">
            Trusted merge service &amp; owner audit log
          </span>
        </div>
        {receipts.length === 0 ? (
          <p className="delivery-empty">
            No merge, archive, or rollback receipts recorded yet.
          </p>
        ) : (
          <ul className="delivery-receipts">
            {receipts.map((rcpt) => (
              <li key={rcpt.receiptId} className="delivery-receipt">
                <div className="delivery-line spread">
                  <div className="delivery-line">
                    <span
                      className={`delivery-badge delivery-rcpt-${rcpt.kind}`}
                    >
                      {receiptKindLabels[rcpt.kind]}
                    </span>
                    <span className="delivery-role">{rcpt.actor}</span>
                    <code className="delivery-mono muted">{rcpt.receiptId}</code>
                  </div>
                  <small className="muted">
                    <Timestamp at={rcpt.recordedAt} />
                  </small>
                </div>
                <p>{rcpt.summary}</p>
                <div className="delivery-line muted">
                  <span>
                    Candidate:{' '}
                    <code className="delivery-mono">{rcpt.candidateSha}</code>
                  </span>
                  <span>·</span>
                  <span>
                    Spec: <code className="delivery-mono">{rcpt.specDigest}</code>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  )
}

function DeliveryWorkspace({
  live,
  fixtureName,
}: {
  live: boolean
  fixtureName: DeliveryFixtureName
}) {
  const [client] = useState(() => createDeliveryClient())
  const [data, setData] = useState<DeliverySnapshot | null>(() =>
    live ? null : loadDeliveryFixture(fixtureName),
  )
  const [error, setError] = useState<DeliveryApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const [projectFilter, setProjectFilter] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const current = useRef<AbortController | null>(null)

  async function load(
    operation?: (signal: AbortSignal) => Promise<void>,
    nextProjectId = projectFilter,
  ) {
    if (!live) {
      setData(loadDeliveryFixture(fixtureName))
      setError(null)
      return
    }
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setBusy(true)
    setError(null)
    try {
      await operation?.(signal)
      if (signal.aborted) return
      const snapshot = await client.load(signal, nextProjectId || undefined)
      if (signal.aborted) return
      setData(snapshot)
      setError(null)
    } catch (err) {
      if (signal.aborted) return
      const apiErr =
        err instanceof DeliveryApiError ? err : new DeliveryApiError(503)
      setData(null)
      setError(apiErr)
    } finally {
      if (!signal.aborted) {
        current.current = null
        setBusy(false)
      }
    }
  }

  useEffect(() => {
    if (!live) return
    void load()
    return () => {
      current.current?.abort()
      current.current = null
    }
  }, [live])

  const traces = data ? filterDeliveryTraces(data, projectFilter) : []
  const activeTrace =
    traces.find((t) => t.changeId === selectedId) ?? traces[0] ?? null
  const activeCandidates =
    data && activeTrace
      ? data.candidates.filter((c) => c.changeId === activeTrace.changeId)
      : []
  const activeReceipts =
    data && activeTrace
      ? data.receipts.filter((r) => r.changeId === activeTrace.changeId)
      : []

  const blockedCount = data
    ? data.candidates.filter(
        (c) =>
          c.mergeQueueStatus === 'blocked' ||
          c.staleReason !== null ||
          c.hasSecurityVeto,
      ).length
    : 0
  const shadowCount = data
    ? data.traces.filter((t) => t.shadowComparisonMode).length
    : 0

  return (
    <div className="delivery-workspace">
      <div className="delivery-toolbar">
        <div className="delivery-stats" role="status">
          {busy ? (
            <span>Loading delivery traces…</span>
          ) : data ? (
            <>
              <span className="delivery-stat-pill">
                <GitPullRequest aria-hidden="true" />
                {data.traces.length}{' '}
                {data.traces.length === 1 ? 'trace' : 'traces'}
              </span>
              <span className="delivery-stat-pill">
                <GitMerge aria-hidden="true" />
                {data.candidates.length}{' '}
                {data.candidates.length === 1 ? 'candidate' : 'candidates'}
              </span>
              {blockedCount > 0 && (
                <span className="delivery-stat-pill delivery-stat-danger">
                  <ShieldAlert aria-hidden="true" />
                  {blockedCount} blocked
                </span>
              )}
              {shadowCount > 0 && (
                <span className="delivery-stat-pill delivery-stat-shadow">
                  <Eye aria-hidden="true" />
                  {shadowCount} shadow mode
                </span>
              )}
              <span className="muted">
                Snapshot <Timestamp at={data.snapshotAt} />
              </span>
            </>
          ) : null}
        </div>
        <div className="delivery-line delivery-controls">
          {data && data.projects.length > 0 && (
            <select
              aria-label="Filter delivery by project"
              value={projectFilter}
              onChange={(e) => {
                const next = e.target.value
                setProjectFilter(next)
                setSelectedId('')
                if (live) void load(undefined, next)
              }}
            >
              <option value="">All projects</option>
              {data.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <button
            className="btn"
            disabled={busy}
            onClick={() => void load()}
          >
            <RefreshCw aria-hidden="true" />
            {live ? 'Refresh' : 'Reset preview'}
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="delivery-banner delivery-banner-danger">
          <AlertOctagon aria-hidden="true" />
          <div>
            <strong>{error.message}</strong>
            {live && (
              <p>
                No fixture fallback is shown in live mode. Confirm server
                connection or owner session and retry.
              </p>
            )}
          </div>
        </div>
      )}

      {live && error?.status === 401 && (
        <form
          className="delivery-login"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            if (busy) return
            const input = e.currentTarget.querySelector('input')
            if (!input) return
            const secret = input.value
            input.value = ''
            if (secret) {
              void load((signal) => client.session(secret, signal))
            }
          }}
        >
          <h3>Owner session required</h3>
          <p className="muted">
            Enter the Watchhouse owner secret to start a same-origin{' '}
            <code>HttpOnly</code> session. The secret is never saved in browser
            storage.
          </p>
          <div className="delivery-line">
            <label htmlFor="delivery-owner-secret">
              Owner secret
              <input
                id="delivery-owner-secret"
                type="password"
                autoComplete="off"
                required
                disabled={busy}
                placeholder="Paste owner secret"
              />
            </label>
            <button className="btn primary" disabled={busy}>
              Start owner session
            </button>
          </div>
        </form>
      )}

      {data && traces.length === 0 && (
        <p className="delivery-empty delivery-card">
          No delivery traces match the current filter.
        </p>
      )}

      {data && traces.length > 0 && (
        <div className="delivery-layout">
          <aside className="delivery-sidebar" aria-label="Delivery traces">
            {traces.map((trace) => {
              const selected = activeTrace?.changeId === trace.changeId
              const traceCandidates = data.candidates.filter(
                (c) => c.changeId === trace.changeId,
              )
              const primaryCandidate = traceCandidates[0]
              return (
                <button
                  key={trace.changeId}
                  className={
                    'delivery-trace-item' + (selected ? ' active' : '')
                  }
                  aria-current={selected ? 'true' : undefined}
                  onClick={() => setSelectedId(trace.changeId)}
                >
                  <div className="delivery-line spread">
                    <span className="delivery-chip">{trace.projectName}</span>
                    <span
                      className={`delivery-badge delivery-stage-${trace.stage}`}
                    >
                      {deliveryStageLabels[trace.stage]}
                    </span>
                  </div>
                  <strong>{trace.title}</strong>
                  <div className="delivery-line muted">
                    <code className="delivery-mono">{trace.changeId}</code>
                    <span>·</span>
                    <code className="delivery-mono">{trace.parentIssueId}</code>
                  </div>
                  <div className="delivery-line spread delivery-trace-foot">
                    <small>
                      {trace.implementationPrsMerged}/
                      {trace.implementationPrsTotal} impl merged
                    </small>
                    {primaryCandidate && (
                      <small
                        className={`delivery-flag-${primaryCandidate.peerReviewCheck}`}
                      >
                        dam/peer-review: {primaryCandidate.peerReviewCheck}
                      </small>
                    )}
                  </div>
                </button>
              )
            })}
          </aside>

          {activeTrace && (
            <TraceDetail
              trace={activeTrace}
              candidates={activeCandidates}
              receipts={activeReceipts}
            />
          )}
        </div>
      )}
    </div>
  )
}

export function Delivery({
  back,
  live: controlledLive,
  onLiveChange,
}: {
  back: () => void
  live?: boolean
  onLiveChange?: (live: boolean) => void
}) {
  const [localLive, setLocalLive] = useState(false)
  const live = controlledLive ?? localLive
  const setLive = (next: boolean) => {
    if (onLiveChange) onLiveChange(next)
    else setLocalLive(next)
  }
  const [scenario, setScenario] =
    useState<DeliveryFixtureName>('Queued merge')
  return (
    <Panel
      back={back}
      title="Governed delivery"
      sourceLabel="Delivery"
      liveLabel="Live delivery"
      live={live}
      onLive={setLive}
      scenarios={Object.keys(DELIVERY_FIXTURES)}
      scenario={scenario}
      onScenario={(next) => setScenario(next as DeliveryFixtureName)}
      subtitle={
        live
          ? 'OpenSpec-first trace, independent peer reviews, merge queue gates, and archive receipts synced from /api/v1/delivery.'
          : 'Preview all five governed delivery scenarios offline. No live requests or merge actions leave this page.'
      }
    >
      <DeliveryWorkspace
        key={live ? 'live' : scenario}
        live={live}
        fixtureName={scenario}
      />
    </Panel>
  )
}
