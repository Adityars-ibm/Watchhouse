import { useEffect, useState } from 'react'
import type { OnboardingReport } from '../../contracts/memory-v1.ts'
import type { Report, Review, Decision } from '../../contracts/onboarding-v1.ts'
import { Timestamp } from '../ui/Timestamp.tsx'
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
        <p>
          Read-only scan · <Timestamp value={report.scannedAt} />
        </p>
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

function ReportSummarySection({
  title,
  items,
  tone,
}: {
  title: string
  items: string[]
  tone?: string
}) {
  if (!items.length) return null
  return (
    <div className="mem-facts">
      <h3 className={tone}>{title}</h3>
      <ul>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  )
}

export function ReviewHistory({
  projectId,
  fallbackReports = [],
  onDenied,
}: {
  projectId: string
  fallbackReports?: OnboardingReport[]
  onDenied: () => void
}) {
  const [review, set] = useState<Review | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [failed, fail] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    set(null)
    setLoaded(false)
    fail(false)
    onboardingClient(controller.signal)
      .portfolio()
      .then((data) => {
        if (!controller.signal.aborted) {
          set(data.projects.find((p) => p.id === projectId)?.review ?? null)
          setLoaded(true)
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        if (
          err &&
          typeof err === 'object' &&
          'status' in err &&
          (err.status === 401 || err.status === 403)
        ) {
          onDenied()
        } else {
          fail(true)
          setLoaded(true)
        }
      })
    return () => controller.abort()
  }, [projectId])

  const hasFallback = fallbackReports.length > 0
  if (!loaded && !hasFallback) return null
  if (!review && !hasFallback) {
    return failed ? (
      <p role="alert">Could not load the onboarding review history.</p>
    ) : null
  }

  return (
    <details className="mem-card intake" style={{ marginBottom: 16 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
        {review
          ? 'Onboarding report & review history'
          : 'Onboarding report'}
      </summary>
      {review ? (
        <>
          <p>
            Reviewed by {review.reviewedBy} ·{' '}
            <Timestamp value={review.reviewedAt} />
          </p>
          <Findings report={review.report} decisions={review.decisions} />
        </>
      ) : (
        <div className="mem-stack" style={{ marginTop: 12 }}>
          {failed && (
            <p role="alert" className="mem-caution">
              Detailed source links could not be loaded right now. Showing the
              saved onboarding summary.
            </p>
          )}
          {fallbackReports.map((r) => (
            <div key={`${r.projectId}:${r.scannedAt}`} className="mem-report">
              <small>
                Read-only · Scanned <Timestamp value={r.scannedAt} />
              </small>
              <ReportSummarySection
                title="Architecture"
                items={r.architectureSummary}
              />
              <ReportSummarySection
                title="Dependencies"
                items={r.dependencies}
              />
              <ReportSummarySection
                title="Test entry points"
                items={r.testEntryPoints}
              />
              <ReportSummarySection title="Risks" items={r.risks} />
              <ReportSummarySection
                title="Unverified inferences"
                tone="mem-caution"
                items={r.unverifiedInferences}
              />
            </div>
          ))}
        </div>
      )}
    </details>
  )
}
