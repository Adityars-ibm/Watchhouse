import { useMemo, useState, type FormEvent } from 'react'
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  EyeOff,
  FilePlus2,
  Filter,
  GitCommitHorizontal,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react'
import type {
  GovernanceTimelineEntry,
  LedgerChainVerification,
  LedgerEventType,
  LedgerResult,
  LedgerSource,
  LedgerActorKind,
} from '../../contracts/governance-v1.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import {
  EMPTY_TIMELINE_FILTERS,
  EVENT_TYPE_LABELS,
  LEDGER_ACTOR_KINDS,
  LEDGER_EVENT_TYPES,
  LEDGER_RESULTS,
  LEDGER_SOURCES,
  RESULT_LABELS,
  SOURCE_LABELS,
  filterTimelineEntries,
  formatActorLabel,
  truncateDigest,
  type TimelineFilters,
} from './validation.ts'

export type TimelineAuditTabProps = {
  entries: readonly GovernanceTimelineEntry[]
  verification: LedgerChainVerification | null
  verifying: boolean
  busy: boolean
  onVerifyChain: () => void
  onAppendCorrection: (input: {
    eventId: string
    reason: string
    correctedFields: Record<string, unknown>
    evidenceId?: string
  }) => Promise<boolean>
}

const hashChainHelp = (
  <span>
    Each event links to the previous event&apos;s SHA-256{' '}
    <strong>eventHash</strong> (<code>prevHash</code>). Recomputing the chain
    detects tampered payloads, sequence gaps, or deleted rows. Retention
    tombstones redact payloads while preserving chain metadata so verification
    stays valid.
  </span>
)

const tombstoneHelp = (
  <span>
    After a project&apos;s retention period expires, event payloads are redacted
    to <code>null</code> and marked <strong>tombstoned</strong>. The sequence
    number, timestamps, and hashes remain intact for audit continuity.
  </span>
)

const blindHelp = (
  <span>
    Unrevealed room submissions stay masked in the timeline and exports until
    the room reveals them.
  </span>
)

function resultTone(result: LedgerResult): 'ok' | 'warn' | 'danger' | 'neutral' {
  if (result === 'allowed' || result === 'succeeded') return 'ok'
  if (result === 'denied' || result === 'failed' || result === 'blocked') {
    return 'danger'
  }
  if (result === 'unknown') return 'warn'
  return 'neutral'
}

export function TimelineAuditTab({
  entries,
  verification,
  verifying,
  busy,
  onVerifyChain,
  onAppendCorrection,
}: TimelineAuditTabProps) {
  const [filters, setFilters] = useState<TimelineFilters>(EMPTY_TIMELINE_FILTERS)
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [correctingId, setCorrectingId] = useState<string | null>(null)
  const [corrReason, setCorrReason] = useState('')
  const [corrFieldKey, setCorrFieldKey] = useState('summaryNote')
  const [corrFieldValue, setCorrFieldValue] = useState('')
  const [corrEvidenceId, setCorrEvidenceId] = useState('')
  const [corrError, setCorrError] = useState('')

  const filtered = useMemo(
    () => filterTimelineEntries(entries, filters),
    [entries, filters],
  )

  const hasActiveFilter =
    filters.search !== '' ||
    filters.eventType !== '' ||
    filters.source !== '' ||
    filters.actorKind !== '' ||
    filters.result !== '' ||
    filters.correlationId !== '' ||
    filters.highRiskOnly ||
    !filters.includeTombstoned

  function toggleExpanded(eventId: string) {
    setExpandedIds((prev) => ({ ...prev, [eventId]: !prev[eventId] }))
  }

  function openCorrectionForm(eventId: string) {
    setCorrectingId(eventId)
    setCorrReason('')
    setCorrFieldKey('note')
    setCorrFieldValue('')
    setCorrEvidenceId('')
    setCorrError('')
    setExpandedIds((prev) => ({ ...prev, [eventId]: true }))
  }

  async function handleSubmitCorrection(e: FormEvent, eventId: string) {
    e.preventDefault()
    const reason = corrReason.trim()
    const key = corrFieldKey.trim()
    const rawVal = corrFieldValue.trim()
    if (!reason) {
      setCorrError('Provide a reason explaining this correction.')
      return
    }
    if (!key) {
      setCorrError('Specify the field key being corrected or annotated.')
      return
    }
    let parsedVal: unknown = rawVal
    if (rawVal === '') {
      setCorrError('Provide a corrected value or note.')
      return
    }
    if (
      rawVal.startsWith('{') ||
      rawVal.startsWith('[') ||
      rawVal === 'true' ||
      rawVal === 'false' ||
      rawVal === 'null' ||
      /^-?\d+(?:\.\d+)?$/.test(rawVal)
    ) {
      try {
        parsedVal = JSON.parse(rawVal)
      } catch {
        parsedVal = rawVal
      }
    }
    setCorrError('')
    const ok = await onAppendCorrection({
      eventId,
      reason,
      correctedFields: { [key]: parsedVal },
      evidenceId: corrEvidenceId.trim() || undefined,
    })
    if (ok) {
      setCorrectingId(null)
    }
  }

  return (
    <section className="gov-section" aria-label="Timeline and Audit">
      {/* Hash-chain verification banner */}
      <div
        className={
          'gov-verify-banner ' +
          (verification === null
            ? 'neutral'
            : verification.valid
              ? 'ok'
              : 'danger')
        }
        role="status"
      >
        <div className="gov-verify-main">
          <div className="gov-verify-title">
            {verification === null ? (
              <GitCommitHorizontal aria-hidden="true" />
            ) : verification.valid ? (
              <ShieldCheck aria-hidden="true" />
            ) : (
              <ShieldAlert aria-hidden="true" />
            )}
            <strong>
              {verification === null
                ? 'Hash chain not yet verified'
                : verification.valid
                  ? 'Hash chain verified — intact'
                  : `Hash chain broken at sequence #${verification.brokenAtSequence ?? '?'}`}
            </strong>
            <HelpTip label="About hash chain verification" content={hashChainHelp} />
          </div>
          {verification && (
            <div className="gov-verify-meta">
              <span>
                Checked <strong>{verification.checkedCount}</strong> events
              </span>
              {verification.firstSequence !== null &&
                verification.lastSequence !== null && (
                  <span>
                    Seq #{verification.firstSequence}–#{verification.lastSequence}
                  </span>
                )}
              <span>
                Tombstoned: <strong>{verification.tombstonedCount}</strong>
              </span>
              <span className="gov-mono" title={verification.headHash ?? undefined}>
                Head: {truncateDigest(verification.headHash, 8)}
              </span>
              <Timestamp value={verification.verifiedAt} />
            </div>
          )}
          {verification && !verification.valid && verification.failureReason && (
            <p className="gov-verify-failure">{verification.failureReason}</p>
          )}
        </div>
        <button
          type="button"
          className="btn gov-btn-compact"
          onClick={onVerifyChain}
          disabled={verifying || busy}
        >
          {verifying ? 'Verifying…' : 'Verify chain'}
        </button>
      </div>

      {/* Filters */}
      <div className="gov-card gov-filters">
        <div className="gov-filters-grid">
          <label className="gov-field gov-field-search">
            <span>
              <Search aria-hidden="true" /> Search timeline
            </span>
            <input
              type="search"
              placeholder="Search summary, actor, action, evidence ID…"
              value={filters.search}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, search: e.target.value }))
              }
            />
          </label>

          <label className="gov-field">
            <span>Event type</span>
            <select
              aria-label="Filter by event type"
              value={filters.eventType}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  eventType: e.target.value as '' | LedgerEventType,
                }))
              }
            >
              <option value="">All types</option>
              {LEDGER_EVENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {EVENT_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </label>

          <label className="gov-field">
            <span>Source</span>
            <select
              aria-label="Filter by source"
              value={filters.source}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  source: e.target.value as '' | LedgerSource,
                }))
              }
            >
              <option value="">All sources</option>
              {LEDGER_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {SOURCE_LABELS[s]}
                </option>
              ))}
            </select>
          </label>

          <label className="gov-field">
            <span>Actor kind</span>
            <select
              aria-label="Filter by actor kind"
              value={filters.actorKind}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  actorKind: e.target.value as '' | LedgerActorKind,
                }))
              }
            >
              <option value="">All actors</option>
              {LEDGER_ACTOR_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {kind}
                </option>
              ))}
            </select>
          </label>

          <label className="gov-field">
            <span>Result</span>
            <select
              aria-label="Filter by result"
              value={filters.result}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  result: e.target.value as '' | LedgerResult,
                }))
              }
            >
              <option value="">All results</option>
              {LEDGER_RESULTS.map((r) => (
                <option key={r} value={r}>
                  {RESULT_LABELS[r]}
                </option>
              ))}
            </select>
          </label>

          <label className="gov-field">
            <span>Correlation ID</span>
            <input
              type="text"
              placeholder="e.g. corr-assign-auth-guard-42"
              value={filters.correlationId}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  correlationId: e.target.value,
                }))
              }
            />
          </label>
        </div>

        <div className="gov-filters-footer">
          <div className="gov-check-row">
            <label className="gov-checkbox">
              <input
                type="checkbox"
                checked={filters.highRiskOnly}
                onChange={(e) =>
                  setFilters((prev) => ({
                    ...prev,
                    highRiskOnly: e.target.checked,
                  }))
                }
              />
              <span>High-risk only</span>
            </label>
            <label className="gov-checkbox">
              <input
                type="checkbox"
                checked={filters.includeTombstoned}
                onChange={(e) =>
                  setFilters((prev) => ({
                    ...prev,
                    includeTombstoned: e.target.checked,
                  }))
                }
              />
              <span>Include tombstoned</span>
            </label>
          </div>
          <div className="gov-filter-summary">
            <Filter aria-hidden="true" />
            <span>
              Showing <strong>{filtered.length}</strong> of {entries.length}{' '}
              events
            </span>
            {hasActiveFilter && (
              <button
                type="button"
                className="gov-link-btn"
                onClick={() => setFilters(EMPTY_TIMELINE_FILTERS)}
              >
                <X aria-hidden="true" /> Clear filters
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Timeline list */}
      {filtered.length === 0 ? (
        <div className="gov-empty">
          <p>No ledger events match the current filters.</p>
        </div>
      ) : (
        <ol className="gov-timeline">
          {filtered.map(({ event, corrections, blindMasked }) => {
            const expanded = Boolean(expandedIds[event.id])
            const tone = resultTone(event.result)
            const hasPinned = Object.values(event.pinnedVersions).some(
              (v) => v !== null && v !== undefined,
            )

            return (
              <li
                key={event.id}
                className={
                  'gov-event-card' +
                  (event.isTombstoned ? ' tombstoned' : '') +
                  (event.highRisk ? ' high-risk' : '')
                }
              >
                <div className="gov-event-head">
                  <div className="gov-event-badges">
                    <span className="gov-seq">#{event.sequence}</span>
                    <span className="gov-badge neutral">
                      {EVENT_TYPE_LABELS[event.eventType]}
                    </span>
                    <span className="gov-badge source">
                      {SOURCE_LABELS[event.source]}
                    </span>
                    <span className={`gov-badge ${tone}`}>
                      {RESULT_LABELS[event.result]}
                    </span>
                    {event.highRisk && (
                      <span className="gov-badge danger">
                        <AlertTriangle aria-hidden="true" /> High risk
                      </span>
                    )}
                    {blindMasked && (
                      <span className="gov-badge masked">
                        <EyeOff aria-hidden="true" /> Blind submission masked
                        <HelpTip label="About blind masking" content={blindHelp} />
                      </span>
                    )}
                    {event.isTombstoned && (
                      <span className="gov-badge tombstone">
                        <Archive aria-hidden="true" /> Tombstoned
                        <HelpTip label="About tombstoning" content={tombstoneHelp} />
                      </span>
                    )}
                    {event.gap && !event.isTombstoned && (
                      <span className="gov-badge warn">
                        Gap: {event.gap.code}
                      </span>
                    )}
                    {corrections.length > 0 && (
                      <span className="gov-badge info">
                        {corrections.length} correction
                        {corrections.length === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>
                  <Timestamp value={event.timestamp} />
                </div>

                <p className="gov-event-summary">{event.summary}</p>

                <div className="gov-event-meta">
                  <span>
                    Actor: <strong>{formatActorLabel(event.actor)}</strong>
                  </span>
                  <span className="gov-mono">{event.action}</span>
                  {event.correlationId && (
                    <button
                      type="button"
                      className="gov-corr-chip"
                      title="Filter timeline by this correlation ID"
                      onClick={() =>
                        setFilters((prev) => ({
                          ...prev,
                          correlationId: event.correlationId ?? '',
                        }))
                      }
                    >
                      {event.correlationId}
                    </button>
                  )}
                </div>

                {event.gap && (
                  <p className="gov-gap-note">
                    <strong>{event.gap.field}:</strong> {event.gap.message}
                  </p>
                )}

                <div className="gov-event-actions">
                  <button
                    type="button"
                    className="gov-link-btn"
                    aria-expanded={expanded}
                    onClick={() => toggleExpanded(event.id)}
                  >
                    {expanded ? (
                      <ChevronDown aria-hidden="true" />
                    ) : (
                      <ChevronRight aria-hidden="true" />
                    )}
                    {expanded ? 'Hide details' : 'View evidence & versions'}
                  </button>
                  <button
                    type="button"
                    className="gov-link-btn"
                    disabled={busy}
                    onClick={() => openCorrectionForm(event.id)}
                  >
                    <FilePlus2 aria-hidden="true" /> Append correction
                  </button>
                </div>

                {expanded && (
                  <div className="gov-event-detail">
                    {event.statedRationale && (
                      <div className="gov-detail-block">
                        <h4>Stated rationale</h4>
                        <p>{event.statedRationale}</p>
                      </div>
                    )}

                    {event.evidenceRefs.length > 0 && (
                      <div className="gov-detail-block">
                        <h4>Evidence references</h4>
                        <ul className="gov-evidence-list">
                          {event.evidenceRefs.map((ref) => (
                            <li key={`${ref.kind}:${ref.id}`}>
                              <span className="gov-badge neutral">{ref.kind}</span>
                              <span>{ref.label || ref.id}</span>
                              <code className="gov-mono">{ref.id}</code>
                              {ref.digest && (
                                <code className="gov-mono muted">
                                  {truncateDigest(ref.digest, 10)}
                                </code>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {hasPinned && (
                      <div className="gov-detail-block">
                        <h4>Pinned versions</h4>
                        <dl className="gov-kv-grid">
                          {event.pinnedVersions.profile && (
                            <>
                              <dt>Profile</dt>
                              <dd className="gov-mono">{event.pinnedVersions.profile}</dd>
                            </>
                          )}
                          {event.pinnedVersions.personality && (
                            <>
                              <dt>Personality</dt>
                              <dd className="gov-mono">
                                {event.pinnedVersions.personality}
                              </dd>
                            </>
                          )}
                          {event.pinnedVersions.preset && (
                            <>
                              <dt>Preset</dt>
                              <dd className="gov-mono">{event.pinnedVersions.preset}</dd>
                            </>
                          )}
                          {event.pinnedVersions.assignmentFlavour && (
                            <>
                              <dt>Assignment flavour</dt>
                              <dd className="gov-mono">
                                {event.pinnedVersions.assignmentFlavour}
                              </dd>
                            </>
                          )}
                          {event.pinnedVersions.model && (
                            <>
                              <dt>Model</dt>
                              <dd className="gov-mono">{event.pinnedVersions.model}</dd>
                            </>
                          )}
                          {event.pinnedVersions.policy && (
                            <>
                              <dt>Policy</dt>
                              <dd className="gov-mono">{event.pinnedVersions.policy}</dd>
                            </>
                          )}
                          {event.pinnedVersions.memorySnapshot && (
                            <>
                              <dt>Memory snapshot</dt>
                              <dd className="gov-mono">
                                {event.pinnedVersions.memorySnapshot}
                              </dd>
                            </>
                          )}
                          {event.pinnedVersions.rubric && (
                            <>
                              <dt>Rubric</dt>
                              <dd className="gov-mono">{event.pinnedVersions.rubric}</dd>
                            </>
                          )}
                          {event.pinnedVersions.skills &&
                            Object.keys(event.pinnedVersions.skills).length > 0 && (
                              <>
                                <dt>Skills</dt>
                                <dd className="gov-mono">
                                  {Object.entries(event.pinnedVersions.skills)
                                    .map(([k, v]) => `${k}@${v}`)
                                    .join(', ')}
                                </dd>
                              </>
                            )}
                        </dl>
                      </div>
                    )}

                    {event.redactedFields.length > 0 && (
                      <div className="gov-detail-block">
                        <h4>Redacted fields</h4>
                        <div className="gov-chip-row">
                          {event.redactedFields.map((f) => (
                            <code key={f} className="gov-badge tombstone">
                              {f}
                            </code>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Original vs append-only corrections */}
                    {corrections.length > 0 && (
                      <div className="gov-detail-block gov-corrections-box">
                        <h4>Original event vs append-only corrections</h4>
                        <div className="gov-compare-grid">
                          <div className="gov-compare-col">
                            <span className="gov-compare-label">
                              Original (immutable)
                            </span>
                            <p>{event.summary}</p>
                            {event.payload && (
                              <pre className="gov-code">
                                {JSON.stringify(event.payload, null, 2)}
                              </pre>
                            )}
                          </div>
                          <div className="gov-compare-col">
                            <span className="gov-compare-label">
                              Corrections ({corrections.length})
                            </span>
                            {corrections.map((c) => (
                              <div key={c.id} className="gov-correction-item">
                                <div className="gov-correction-head">
                                  <strong>{formatActorLabel(c.actor)}</strong>
                                  <Timestamp value={c.timestamp} />
                                </div>
                                <p>{c.reason}</p>
                                <pre className="gov-code">
                                  {JSON.stringify(c.correctedFields, null, 2)}
                                </pre>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Append-only correction form */}
                    {correctingId === event.id && (
                      <form
                        className="gov-inline-form"
                        onSubmit={(e) => handleSubmitCorrection(e, event.id)}
                      >
                        <h4>Append correction (original stays unchanged)</h4>
                        {corrError && (
                          <p className="gov-inline-error" role="alert">
                            {corrError}
                          </p>
                        )}
                        <div className="gov-form-grid">
                          <label className="gov-field">
                            <span>Field key</span>
                            <input
                              type="text"
                              value={corrFieldKey}
                              onChange={(e) => setCorrFieldKey(e.target.value)}
                              placeholder="e.g. testsPassed"
                              required
                            />
                          </label>
                          <label className="gov-field">
                            <span>Corrected value (text or JSON)</span>
                            <input
                              type="text"
                              value={corrFieldValue}
                              onChange={(e) => setCorrFieldValue(e.target.value)}
                              placeholder="e.g. 42 or clarified note"
                              required
                            />
                          </label>
                          <label className="gov-field">
                            <span>Evidence ref ID (optional)</span>
                            <input
                              type="text"
                              value={corrEvidenceId}
                              onChange={(e) => setCorrEvidenceId(e.target.value)}
                              placeholder="e.g. ci-run-881"
                            />
                          </label>
                          <label className="gov-field gov-field-wide">
                            <span>Reason for correction</span>
                            <textarea
                              value={corrReason}
                              onChange={(e) => setCorrReason(e.target.value)}
                              placeholder="Explain why this append-only correction is being recorded…"
                              required
                            />
                          </label>
                        </div>
                        <div className="gov-form-actions">
                          <button
                            type="button"
                            className="btn gov-btn-compact"
                            onClick={() => setCorrectingId(null)}
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            className="btn primary gov-btn-compact"
                            disabled={busy}
                          >
                            <CheckCircle2 aria-hidden="true" /> Record correction
                          </button>
                        </div>
                      </form>
                    )}

                    <TechDetails label="Technical details (hash chain & payload)">
                      <dl className="gov-kv-grid">
                        <dt>Event ID</dt>
                        <dd className="gov-mono">{event.id}</dd>
                        <dt>Sequence</dt>
                        <dd className="gov-mono">{event.sequence}</dd>
                        <dt>Idempotency key</dt>
                        <dd className="gov-mono">{event.idempotencyKey}</dd>
                        <dt>prevHash</dt>
                        <dd className="gov-mono gov-wrap">{event.prevHash}</dd>
                        <dt>eventHash</dt>
                        <dd className="gov-mono gov-wrap">{event.eventHash}</dd>
                        {event.isTombstoned && (
                          <>
                            <dt>Tombstoned at</dt>
                            <dd>
                              <Timestamp value={event.tombstonedAt} />
                            </dd>
                          </>
                        )}
                      </dl>
                      {event.payload ? (
                        <pre className="gov-code">
                          {JSON.stringify(event.payload, null, 2)}
                        </pre>
                      ) : (
                        <p className="muted">
                          Payload is null ({event.isTombstoned ? 'retention tombstone' : 'none recorded'}).
                        </p>
                      )}
                    </TechDetails>
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
