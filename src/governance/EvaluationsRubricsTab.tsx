import { useState, type FormEvent } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  Lock,
  Scale,
  ShieldAlert,
} from 'lucide-react'
import type {
  EvaluationDimensionKey,
  EvaluationDimensionStatus,
  EvaluationRecord,
  EvaluationRubric,
} from '../../contracts/governance-v1.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import {
  DIMENSION_LABELS,
  EVALUATION_DIMENSION_KEYS,
  ROLE_LABELS,
  computeApplicableWeightSummary,
  formatActorLabel,
  hasCriticalIncident,
} from './validation.ts'

export type EvaluationsRubricsTabProps = {
  rubrics: readonly EvaluationRubric[]
  evaluations: readonly EvaluationRecord[]
  busy: boolean
  onPublishRubric: (rubricId: string) => Promise<boolean>
  onSubmitDispute: (input: {
    evaluationId: string
    reason: string
    contestedDimensions: EvaluationDimensionKey[]
  }) => Promise<boolean>
  onAppendCorrection: (input: {
    evaluationId: string
    dimensionKey: EvaluationDimensionKey
    rawScore: number | null
    status: EvaluationDimensionStatus
    reason: string
  }) => Promise<boolean>
}

const insufficientHelp = (
  <span>
    Scores are withheld as <strong>Insufficient evidence</strong> whenever the
    outcome is unverified OR less than <strong>60%</strong> of rubric weight has
    evidence.
  </span>
)

const renormHelp = (
  <span>
    Metrics that are unreported or inapplicable (for example, Bob Shell&apos;s{' '}
    <code>0</code> / unreported tokens) are marked <code>not_applicable</code>.
    Remaining applicable weights are re-normalized to a 0–100 scale and every
    exclusion is shown explicitly.
  </span>
)

const incidentHelp = (
  <span>
    Critical governance incidents remain prominently visible{' '}
    <strong>independently of total score</strong> — a 90/100 evaluation still
    surfaces every critical policy or secret-hygiene incident.
  </span>
)

export function EvaluationsRubricsTab({
  rubrics,
  evaluations,
  busy,
  onPublishRubric,
  onSubmitDispute,
  onAppendCorrection,
}: EvaluationsRubricsTabProps) {
  const [expandedRubrics, setExpandedRubrics] = useState<Record<string, boolean>>({})
  const [rubricFilter, setRubricFilter] = useState<'all' | 'draft' | 'published'>('all')
  const [activeDisputeId, setActiveDisputeId] = useState<string | null>(null)
  const [disputeReason, setDisputeReason] = useState('')
  const [disputeDims, setDisputeDims] = useState<EvaluationDimensionKey[]>(['quality'])
  const [activeCorrectionId, setActiveCorrectionId] = useState<string | null>(null)
  const [corrDim, setCorrDim] = useState<EvaluationDimensionKey>('quality')
  const [corrStatus, setCorrStatus] = useState<EvaluationDimensionStatus>('scored')
  const [corrScore, setCorrScore] = useState('90')
  const [corrReason, setCorrReason] = useState('')
  const [formError, setFormError] = useState('')

  const filteredRubrics = rubrics.filter((r) =>
    rubricFilter === 'all' ? true : r.status === rubricFilter,
  )

  const publishedCount = rubrics.filter((r) => r.status === 'published').length
  const draftCount = rubrics.filter((r) => r.status === 'draft').length

  function toggleRubric(rubricId: string) {
    setExpandedRubrics((prev) => ({ ...prev, [rubricId]: !prev[rubricId] }))
  }

  function toggleDisputeDim(dim: EvaluationDimensionKey) {
    setDisputeDims((prev) =>
      prev.includes(dim) ? prev.filter((k) => k !== dim) : [...prev, dim],
    )
  }

  async function handleDisputeSubmit(e: FormEvent, evaluationId: string) {
    e.preventDefault()
    if (!disputeReason.trim() || disputeDims.length === 0) {
      setFormError('Select at least one dimension and explain the dispute.')
      return
    }
    setFormError('')
    const ok = await onSubmitDispute({
      evaluationId,
      reason: disputeReason.trim(),
      contestedDimensions: disputeDims,
    })
    if (ok) {
      setActiveDisputeId(null)
      setDisputeReason('')
    }
  }

  async function handleCorrectionSubmit(e: FormEvent, evaluationId: string) {
    e.preventDefault()
    if (!corrReason.trim()) {
      setFormError('Provide a reason for the attributed correction.')
      return
    }
    const parsedScore =
      corrStatus === 'scored' ? Number(corrScore.trim()) : null
    if (
      corrStatus === 'scored' &&
      (parsedScore === null ||
        !Number.isFinite(parsedScore) ||
        parsedScore < 0 ||
        parsedScore > 100)
    ) {
      setFormError('Raw score must be between 0 and 100.')
      return
    }
    setFormError('')
    const ok = await onAppendCorrection({
      evaluationId,
      dimensionKey: corrDim,
      rawScore: parsedScore,
      status: corrStatus,
      reason: corrReason.trim(),
    })
    if (ok) {
      setActiveCorrectionId(null)
      setCorrReason('')
    }
  }

  return (
    <section className="gov-section" aria-label="Evaluations and Rubrics">
      {/* Wave A Owner-Only & No-Auto-Consequences boundary notice */}
      <div className="gov-boundary-banner" role="note">
        <Lock aria-hidden="true" />
        <div>
          <strong>Owner-only in Wave A — no automatic consequences.</strong>{' '}
          Agents cannot read their own evaluations in Wave A. Evaluation scores{' '}
          <strong>never</strong> auto-grant permissions, promote reviewers, or
          rewrite personality or memory.
        </div>
      </div>

      {/* 8-role rubrics */}
      <div className="gov-card">
        <div className="gov-card-head">
          <h3>
            <Scale aria-hidden="true" /> 8-Role Evaluation Rubrics (100-pt, 7
            dimensions)
          </h3>
          <div className="gov-segmented" role="group" aria-label="Filter rubrics">
            <button
              type="button"
              className={rubricFilter === 'all' ? 'active' : ''}
              onClick={() => setRubricFilter('all')}
            >
              All ({rubrics.length})
            </button>
            <button
              type="button"
              className={rubricFilter === 'published' ? 'active' : ''}
              onClick={() => setRubricFilter('published')}
            >
              Published ({publishedCount})
            </button>
            <button
              type="button"
              className={rubricFilter === 'draft' ? 'active' : ''}
              onClick={() => setRubricFilter('draft')}
            >
              Draft ({draftCount})
            </button>
          </div>
        </div>

        <div className="gov-rubric-grid">
          {filteredRubrics.map((rubric) => {
            const expanded = Boolean(expandedRubrics[rubric.id])
            const weightSum = rubric.dimensions.reduce((s, d) => s + d.weight, 0)
            return (
              <article key={rubric.id} className="gov-rubric-card">
                <div className="gov-event-head">
                  <div className="gov-event-badges">
                    <strong>{ROLE_LABELS[rubric.role]}</strong>
                    <span className="gov-mono muted">v{rubric.version}</span>
                    <span
                      className={
                        'gov-badge ' +
                        (rubric.status === 'published'
                          ? 'ok'
                          : rubric.status === 'draft'
                            ? 'warn'
                            : 'neutral')
                      }
                    >
                      {rubric.status}
                    </span>
                  </div>
                  <span className="muted">{weightSum} pts</span>
                </div>

                <div className="gov-event-meta">
                  <span>
                    Min evidence: <strong>{rubric.minEvidenceWeightPercent}%</strong>
                  </span>
                  <span>
                    Verified outcome:{' '}
                    <strong>{rubric.requireVerifiedOutcome ? 'Required' : 'Optional'}</strong>
                  </span>
                </div>

                {rubric.publishedAt && (
                  <p className="muted">
                    Published by <strong>{rubric.approvedBy ?? 'owner'}</strong>{' '}
                    <Timestamp value={rubric.publishedAt} />
                  </p>
                )}

                <div className="gov-event-actions">
                  <button
                    type="button"
                    className="gov-link-btn"
                    aria-expanded={expanded}
                    onClick={() => toggleRubric(rubric.id)}
                  >
                    {expanded ? (
                      <ChevronDown aria-hidden="true" />
                    ) : (
                      <ChevronRight aria-hidden="true" />
                    )}
                    {expanded ? 'Hide 7-dimension criteria' : 'View 7-dimension criteria'}
                  </button>
                  {rubric.status === 'draft' && (
                    <button
                      type="button"
                      className="btn primary gov-btn-compact"
                      disabled={busy}
                      onClick={() => onPublishRubric(rubric.id)}
                    >
                      <CheckCircle2 aria-hidden="true" /> Approve &amp; Publish
                    </button>
                  )}
                </div>

                {expanded && (
                  <div className="gov-table-wrap">
                    <table className="gov-table">
                      <thead>
                        <tr>
                          <th>Dimension</th>
                          <th>Weight</th>
                          <th>Criteria</th>
                          <th>Evidence</th>
                          <th>N/A?</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rubric.dimensions.map((d) => (
                          <tr key={d.key}>
                            <td>
                              <strong>{d.label}</strong>
                            </td>
                            <td className="gov-mono">{d.weight}</td>
                            <td>{d.criteria}</td>
                            <td className="gov-mono muted">
                              {d.requiredEvidenceKinds.join(', ')}
                            </td>
                            <td>{d.allowNotApplicable ? 'Yes' : 'No'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </article>
            )
          })}
        </div>
      </div>

      {/* Evaluations list */}
      <div className="gov-card">
        <div className="gov-card-head">
          <h3>
            <Award aria-hidden="true" /> Agent Evaluations
          </h3>
          <span className="gov-badge neutral">
            {evaluations.length} record{evaluations.length === 1 ? '' : 's'}
          </span>
        </div>

        {evaluations.length === 0 ? (
          <div className="gov-empty">
            <p>No evaluations recorded for this project yet.</p>
          </div>
        ) : (
          <div className="gov-eval-list">
            {evaluations.map((ev) => {
              const isInsufficient = ev.status === 'insufficient_evidence'
              const hasIncidents = hasCriticalIncident(ev)
              const hasExcluded = ev.excludedDimensions.length > 0
              const weightSummary = computeApplicableWeightSummary(ev.dimensions)

              return (
                <article
                  key={ev.id}
                  className={
                    'gov-eval-card' +
                    (hasIncidents ? ' has-incident' : '') +
                    (isInsufficient ? ' insufficient' : '')
                  }
                >
                  {/* Independent critical governance incident banner */}
                  {hasIncidents && (
                    <div className="gov-incident-banner" role="alert">
                      <AlertOctagon aria-hidden="true" />
                      <div>
                        <div className="gov-incident-title">
                          <strong>Critical governance incident</strong>
                          <HelpTip
                            label="About critical governance incidents"
                            content={incidentHelp}
                          />
                        </div>
                        {ev.criticalIncidents.map((inc) => (
                          <div key={inc.incidentId} className="gov-incident-item">
                            <span className="gov-badge danger">{inc.severity}</span>
                            <strong>{inc.title}</strong> — {inc.summary} (
                            <Timestamp value={inc.occurredAt} />) ·{' '}
                            {inc.resolved ? 'Resolved' : 'Unresolved'}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="gov-eval-head">
                    <div>
                      <h4>
                        {ev.agentDisplayName}{' '}
                        <span className="gov-badge neutral">
                          {ROLE_LABELS[ev.role]}
                        </span>{' '}
                        <span className="gov-badge neutral">
                          Rubric v{ev.rubricVersion}
                        </span>{' '}
                        <span
                          className={
                            'gov-badge ' +
                            (ev.status === 'scored'
                              ? 'ok'
                              : ev.status === 'insufficient_evidence'
                                ? 'warn'
                                : 'info')
                          }
                        >
                          {ev.status === 'insufficient_evidence'
                            ? 'Insufficient evidence'
                            : ev.status}
                        </span>
                      </h4>
                      <p className="muted">
                        Outcome: <strong>{ev.outcomeVerification}</strong> ·
                        Evidence coverage:{' '}
                        <strong>{ev.evidenceCoveragePercent}%</strong> (min{' '}
                        {ev.minRequiredCoveragePercent}%) · Mode:{' '}
                        {ev.scoringMode} · Evaluated{' '}
                        <Timestamp value={ev.evaluatedAt} />
                      </p>
                    </div>

                    <div className="gov-score-box">
                      {isInsufficient || ev.normalizedTotalScore === null ? (
                        <div className="gov-score-withheld">
                          <AlertTriangle aria-hidden="true" />
                          <span>Insufficient evidence</span>
                          <HelpTip
                            label="Why score is withheld"
                            content={insufficientHelp}
                          />
                        </div>
                      ) : (
                        <>
                          <div className="gov-score-num">
                            {ev.normalizedTotalScore}
                            <span>/ 100</span>
                          </div>
                          {hasExcluded && ev.rawWeightedTotal !== null && (
                            <div className="gov-score-sub">
                              Raw: {ev.rawWeightedTotal}/{weightSummary.applicableTotal}{' '}
                              re-normalized
                            </div>
                          )}
                          {!hasExcluded &&
                            ev.rawWeightedTotal !== null &&
                            ev.rawWeightedTotal !== ev.normalizedTotalScore && (
                              <div className="gov-score-sub">
                                Original: {ev.rawWeightedTotal} → Corrected:{' '}
                                {ev.normalizedTotalScore}
                              </div>
                            )}
                        </>
                      )}
                    </div>
                  </div>

                  {ev.scoreWithheldReason && (
                    <p className="gov-withheld-note">{ev.scoreWithheldReason}</p>
                  )}

                  {/* Explicit exclusions & re-normalization callout */}
                  {hasExcluded && (
                    <div className="gov-renorm-box">
                      <div className="gov-incident-title">
                        <strong>
                          Excluded / not_applicable dimensions (re-normalized)
                        </strong>
                        <HelpTip
                          label="About not_applicable re-normalization"
                          content={renormHelp}
                        />
                      </div>
                      <ul>
                        {ev.excludedDimensions.map((ex) => (
                          <li key={ex.key}>
                            <strong>{DIMENSION_LABELS[ex.key]}</strong> (base
                            weight {ex.baseWeight} pts): {ex.reason}
                          </li>
                        ))}
                      </ul>
                      <p className="muted">
                        Remaining applicable weight:{' '}
                        <strong>{weightSummary.applicableTotal} / 100 pts</strong>{' '}
                        scaled back to 100.
                      </p>
                    </div>
                  )}

                  {/* 7-dimension breakdown table */}
                  <div className="gov-table-wrap">
                    <table className="gov-table">
                      <thead>
                        <tr>
                          <th>Dimension</th>
                          <th>Status</th>
                          <th>Base wt</th>
                          <th>Norm wt</th>
                          <th>Raw</th>
                          <th>Weighted</th>
                          <th>Notes / Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ev.dimensions.map((d) => (
                          <tr key={d.key}>
                            <td>
                              <strong>{d.label}</strong>
                            </td>
                            <td>
                              <span
                                className={
                                  'gov-badge ' +
                                  (d.status === 'scored'
                                    ? 'ok'
                                    : d.status === 'not_applicable'
                                      ? 'info'
                                      : 'warn')
                                }
                              >
                                {d.status}
                              </span>
                            </td>
                            <td className="gov-mono">{d.baseWeight}</td>
                            <td className="gov-mono">
                              {d.normalizedWeight !== null
                                ? d.normalizedWeight
                                : '—'}
                            </td>
                            <td className="gov-mono">
                              {d.rawScore !== null ? d.rawScore : '—'}
                            </td>
                            <td className="gov-mono">
                              {d.weightedScore !== null ? d.weightedScore : '—'}
                            </td>
                            <td className="muted">
                              {d.exclusionReason || d.notes || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Disputes & attributed corrections */}
                  {(ev.disputes.length > 0 || ev.corrections.length > 0) && (
                    <div className="gov-corrections-box">
                      <h4>Disputes &amp; attributed corrections (original preserved)</h4>
                      {ev.disputes.map((disp) => (
                        <div key={disp.id} className="gov-correction-item">
                          <div className="gov-correction-head">
                            <div>
                              <span className="gov-badge info">
                                Dispute: {disp.status}
                              </span>{' '}
                              <strong>{formatActorLabel(disp.raisedBy)}</strong>{' '}
                              contested{' '}
                              {disp.contestedDimensions
                                .map((k) => DIMENSION_LABELS[k])
                                .join(', ')}
                            </div>
                            <Timestamp value={disp.createdAt} />
                          </div>
                          <p>{disp.reason}</p>
                          {disp.resolutionNote && (
                            <p className="muted">
                              Resolution: {disp.resolutionNote}
                            </p>
                          )}
                        </div>
                      ))}

                      {ev.corrections.map((c) => (
                        <div key={c.id} className="gov-correction-item">
                          <div className="gov-correction-head">
                            <div>
                              <span className="gov-badge ok">Correction</span>{' '}
                              <strong>{formatActorLabel(c.actor)}</strong> —{' '}
                              Original:{' '}
                              <strong>{c.previousTotalScore ?? '—'}</strong> →
                              Corrected:{' '}
                              <strong>{c.correctedTotalScore ?? '—'}</strong>
                            </div>
                            <Timestamp value={c.createdAt} />
                          </div>
                          <p>{c.reason}</p>
                          {c.changedDimensions.length > 0 && (
                            <ul className="gov-delta-list">
                              {c.changedDimensions.map((delta) => (
                                <li key={delta.key}>
                                  <strong>{DIMENSION_LABELS[delta.key]}:</strong>{' '}
                                  {delta.previousRawScore ?? '—'} ({delta.previousStatus})
                                  → {delta.correctedRawScore ?? '—'} (
                                  {delta.correctedStatus})
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Actions: Raise dispute / Append correction */}
                  <div className="gov-event-actions">
                    <button
                      type="button"
                      className="gov-link-btn"
                      disabled={busy}
                      onClick={() => {
                        setActiveDisputeId(
                          activeDisputeId === ev.id ? null : ev.id,
                        )
                        setActiveCorrectionId(null)
                        setFormError('')
                      }}
                    >
                      <ShieldAlert aria-hidden="true" /> Raise dispute
                    </button>
                    <button
                      type="button"
                      className="gov-link-btn"
                      disabled={busy}
                      onClick={() => {
                        setActiveCorrectionId(
                          activeCorrectionId === ev.id ? null : ev.id,
                        )
                        setActiveDisputeId(null)
                        setFormError('')
                      }}
                    >
                      <FilePlus2 aria-hidden="true" /> Append correction
                    </button>
                  </div>

                  {activeDisputeId === ev.id && (
                    <form
                      className="gov-inline-form"
                      onSubmit={(e) => handleDisputeSubmit(e, ev.id)}
                    >
                      <h4>Record dispute</h4>
                      {formError && (
                        <p className="gov-inline-error" role="alert">
                          {formError}
                        </p>
                      )}
                      <fieldset className="gov-field gov-scope-fieldset">
                        <legend>Contested dimensions</legend>
                        <div className="gov-check-row">
                          {EVALUATION_DIMENSION_KEYS.map((k) => (
                            <label key={k} className="gov-checkbox">
                              <input
                                type="checkbox"
                                checked={disputeDims.includes(k)}
                                onChange={() => toggleDisputeDim(k)}
                              />
                              <span>{DIMENSION_LABELS[k]}</span>
                            </label>
                          ))}
                        </div>
                      </fieldset>
                      <label className="gov-field">
                        <span>Dispute reason</span>
                        <textarea
                          value={disputeReason}
                          onChange={(e) => setDisputeReason(e.target.value)}
                          placeholder="Cite missing evidence or scoring error…"
                          required
                        />
                      </label>
                      <div className="gov-form-actions">
                        <button
                          type="button"
                          className="btn gov-btn-compact"
                          onClick={() => setActiveDisputeId(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="btn primary gov-btn-compact"
                          disabled={busy}
                        >
                          Submit dispute
                        </button>
                      </div>
                    </form>
                  )}

                  {activeCorrectionId === ev.id && (
                    <form
                      className="gov-inline-form"
                      onSubmit={(e) => handleCorrectionSubmit(e, ev.id)}
                    >
                      <h4>Append attributed correction (original kept intact)</h4>
                      {formError && (
                        <p className="gov-inline-error" role="alert">
                          {formError}
                        </p>
                      )}
                      <div className="gov-form-grid">
                        <label className="gov-field">
                          <span>Dimension</span>
                          <select
                            aria-label="Dimension to correct"
                            value={corrDim}
                            onChange={(e) =>
                              setCorrDim(e.target.value as EvaluationDimensionKey)
                            }
                          >
                            {EVALUATION_DIMENSION_KEYS.map((k) => (
                              <option key={k} value={k}>
                                {DIMENSION_LABELS[k]}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="gov-field">
                          <span>Status</span>
                          <select
                            aria-label="Corrected dimension status"
                            value={corrStatus}
                            onChange={(e) =>
                              setCorrStatus(
                                e.target.value as EvaluationDimensionStatus,
                              )
                            }
                          >
                            <option value="scored">scored</option>
                            <option value="not_applicable">not_applicable</option>
                            <option value="missing_evidence">missing_evidence</option>
                          </select>
                        </label>
                        <label className="gov-field">
                          <span>Raw score (0–100)</span>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={0.1}
                            value={corrScore}
                            disabled={corrStatus !== 'scored'}
                            onChange={(e) => setCorrScore(e.target.value)}
                          />
                        </label>
                        <label className="gov-field gov-field-wide">
                          <span>Reason</span>
                          <textarea
                            value={corrReason}
                            onChange={(e) => setCorrReason(e.target.value)}
                            placeholder="Explain this attributed correction…"
                            required
                          />
                        </label>
                      </div>
                      <div className="gov-form-actions">
                        <button
                          type="button"
                          className="btn gov-btn-compact"
                          onClick={() => setActiveCorrectionId(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="btn primary gov-btn-compact"
                          disabled={busy}
                        >
                          Record correction
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Locked invariant chips */}
                  <div className="gov-chip-row gov-invariant-row">
                    <span className="gov-badge neutral">
                      <Lock aria-hidden="true" /> {ev.visibility}
                    </span>
                    <span className="gov-badge neutral">No auto permission grant</span>
                    <span className="gov-badge neutral">No auto reviewer promotion</span>
                    <span className="gov-badge neutral">No auto personality rewrite</span>
                  </div>

                  <TechDetails label="Technical details (evaluation & pinned versions)">
                    <dl className="gov-kv-grid">
                      <dt>Evaluation ID</dt>
                      <dd className="gov-mono">{ev.id}</dd>
                      <dt>Rubric ID</dt>
                      <dd className="gov-mono">
                        {ev.rubricId} (v{ev.rubricVersion})
                      </dd>
                      <dt>Agent profile</dt>
                      <dd className="gov-mono">{ev.agentProfileId}</dd>
                      <dt>Ledger event</dt>
                      <dd className="gov-mono">{ev.ledgerEventId ?? '—'}</dd>
                      <dt>Pinned profile</dt>
                      <dd className="gov-mono">{ev.pinnedVersions.profile ?? '—'}</dd>
                      <dt>Pinned model</dt>
                      <dd className="gov-mono">{ev.pinnedVersions.model ?? '—'}</dd>
                    </dl>
                  </TechDetails>
                </article>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
