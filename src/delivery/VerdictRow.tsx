import { useState } from 'react'
import { Check, CheckCircle2, Copy, XCircle } from 'lucide-react'
import type {
  PullRequestCandidate,
  ReviewVerdict,
} from '../../contracts/delivery-v1.ts'
import { Timestamp } from '../ui/Timestamp.tsx'
import { shortSha } from './ReceiptList.tsx'
import {
  ineligibleVerdictFlags,
  isVerdictStale,
  verdictMismatchFields,
} from './validation.ts'

export const verdictLabels: Record<ReviewVerdict['verdict'], string> = {
  approve: 'Approve',
  request_changes: 'Request changes',
  veto: 'Security veto',
}

export function CopyableVerdictId({ verdictId }: { verdictId: string }) {
  const [copied, setCopied] = useState(false)
  const display =
    verdictId.length > 18 ? `${verdictId.slice(0, 15)}…` : verdictId

  function handleCopy() {
    if (!navigator.clipboard?.writeText) return
    void navigator.clipboard.writeText(verdictId).then(
      () => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1800)
      },
      () => {
        // Ignore clipboard permission errors cleanly.
      },
    )
  }

  return (
    <button
      type="button"
      className="delivery-verdict-id"
      title={copied ? 'Copied verdict ID' : `Copy verdict ID: ${verdictId}`}
      aria-label={`Copy verdict ID ${verdictId}`}
      onClick={handleCopy}
    >
      <span>{copied ? 'Copied' : display}</span>
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </button>
  )
}

export function VerdictRow({
  candidate,
  verdict,
  agentNames,
}: {
  candidate: PullRequestCandidate
  verdict: ReviewVerdict
  agentNames: Record<string, string>
}) {
  const stale = isVerdictStale(candidate, verdict)
  const mismatches = verdictMismatchFields(candidate, verdict)
  const flags = ineligibleVerdictFlags(candidate, verdict)
  const invalid = !verdict.eligible || stale
  const displayName = agentNames[verdict.reviewerId] ?? verdict.reviewerId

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
          <strong
            title={
              displayName !== verdict.reviewerId ? verdict.reviewerId : undefined
            }
          >
            {displayName}
          </strong>
          <span className="delivery-role">{verdict.role}</span>
          <span className={`delivery-badge delivery-vote-${verdict.verdict}`}>
            {verdictLabels[verdict.verdict]}
          </span>
          <CopyableVerdictId verdictId={verdict.verdictId} />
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
        <div
          className="delivery-line delivery-flags"
          aria-label="Ineligibility flags"
        >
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
          <strong>Revision mismatch ({mismatches.join(', ')}):</strong> verdict
          recorded on{' '}
          <code className="delivery-mono" title={verdict.headSha}>
            {shortSha(verdict.headSha)}
          </code>{' '}
          / <code className="delivery-mono">{verdict.specDigest}</code>, current
          PR is{' '}
          <code className="delivery-mono" title={candidate.headSha}>
            {shortSha(candidate.headSha)}
          </code>{' '}
          / <code className="delivery-mono">{candidate.specDigest}</code>.
        </p>
      )}

      <div className="delivery-line spread delivery-verdict-foot">
        <span className="muted">Scope: {verdict.scopeChecked}</span>
        <small className="muted">
          <Timestamp value={verdict.recordedAt} />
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
