import { useEffect, useState } from 'react'
import type { Report, Review, Decision } from '../../contracts/onboarding-v1.ts'
import { onboardingClient } from './client.ts'

export function Findings({
  report,
  decisions,
  change,
}: {
  report: Report
  decisions: Decision[]
  change?: (next: Decision[]) => void
}) {
  const specs = report.findings.filter((f) => f.category === 'OpenSpec')
  const base = 'https://github.com/' + report.repository.name
  return (
    <div className="intake-list">
      <div>
        <b>{report.repository.name}</b> ·{' '}
        <a
          href={base + '/commit/' + report.revision}
          target="_blank"
          rel="noreferrer"
        >
          {report.revision.slice(0, 8)}
        </a>
        <p>Read-only scan · {new Date(report.scannedAt).toLocaleString()}</p>
      </div>
      {report.findings.map((f) => {
        const decision = decisions.find((d) => d.id === f.id) ?? {
          id: f.id,
          status: 'open',
          correction: '',
          conflictWith: '',
        }
        function update(values: Partial<Decision>) {
          const next = { ...decision, ...values }
          const others = decisions.filter((d) => d.id !== f.id)
          change?.(
            f.category === 'Assumption' || next.conflictWith
              ? [...others, next]
              : others,
          )
        }
        const canFlag =
          f.path &&
          ['Tests', 'Risk', 'Assumption', 'Features'].includes(f.category) &&
          !f.path.startsWith('openspec/') &&
          specs.length > 0
        return (
          <div key={f.id} className="intake-fact">
            <small>{f.category}</small>
            <div>{f.text}</div>
            {f.path && (
              <a
                rel="noreferrer"
                target="_blank"
                href={
                  base +
                  '/' +
                  (f.text.endsWith(' directory') ? 'tree' : 'blob') +
                  '/' +
                  report.revision +
                  '/' +
                  f.path
                }
              >
                {f.path}
              </a>
            )}
            {change && f.category === 'Assumption' && (
              <>
                <label>
                  Owner review
                  <select
                    value={decision.status}
                    onChange={(e) =>
                      update({
                        status: e.target.value as Decision['status'],
                        correction: '',
                      })
                    }
                  >
                    <option value="open">Leave unverified</option>
                    <option value="confirmed">Confirm</option>
                    <option value="corrected">Correct</option>
                  </select>
                </label>
                {decision.status === 'corrected' && (
                  <label>
                    Correction
                    <input
                      required
                      maxLength={400}
                      value={decision.correction}
                      onChange={(e) => update({ correction: e.target.value })}
                    />
                  </label>
                )}
              </>
            )}
            {change && canFlag && (
              <details>
                <summary>Flag a spec conflict</summary>
                <label>
                  Approved requirement
                  <select
                    value={decision.conflictWith}
                    onChange={(e) => update({ conflictWith: e.target.value })}
                  >
                    <option value="">No conflict</option>
                    {specs.map((s) => (
                      <option value={s.path} key={s.id}>
                        {s.path}
                      </option>
                    ))}
                  </select>
                </label>
              </details>
            )}
            {!change && f.category === 'Assumption' && (
              <p>
                {decision.status === 'corrected'
                  ? 'Owner correction · ' + decision.correction
                  : decision.status === 'confirmed'
                    ? 'Owner confirmed'
                    : 'Unverified · open question'}
              </p>
            )}
            {!change && decision.conflictWith && (
              <p>Reported drift · {decision.conflictWith}</p>
            )}
          </div>
        )
      })}
      {!!report.gaps.length && (
        <details open>
          <summary>Coverage gaps ({report.gaps.length})</summary>
          {report.gaps.map((g) => (
            <p key={g}>{g}</p>
          ))}
        </details>
      )}
    </div>
  )
}

export function ReviewHistory({
  projectId,
  onDenied,
}: {
  projectId: string
  onDenied: () => void
}) {
  const [review, set] = useState<Review | null>(null)
  const [failed, fail] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    onboardingClient(controller.signal)
      .portfolio()
      .then((data) => {
        if (!controller.signal.aborted)
          set(data.projects.find((p) => p.id === projectId)?.review ?? null)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        if (err.status === 401 || err.status === 403) onDenied()
        else fail(true)
      })
    return () => controller.abort()
  }, [projectId])
  if (failed) return <p role="alert">Could not load the review history.</p>
  if (!review) return null
  return (
    <details className="mem-card intake">
      <summary>Source evidence and review history</summary>
      <p>
        Reviewed by {review.reviewedBy} ·{' '}
        {new Date(review.reviewedAt).toLocaleString()}
      </p>
      <Findings report={review.report} decisions={review.decisions} />
    </details>
  )
}
