import { useEffect, useRef, useState } from 'react'
import {
  Brain,
  Copy,
  X,
  Clock,
  Zap,
  FileText,
  Database,
} from 'lucide-react'
import type { RunDetail, RunDetailHandoff } from '../../contracts/run-control-v2.ts'
import { registryClient } from '../registry/client.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import { formatUsd, summarizeStructuredJson } from '../ui/format.ts'
import { Timestamp } from '../ui/Timestamp.tsx'
import { label } from './Controls.tsx'
import { formatRunDuration, isTerminalRun } from './validation.ts'

export type InjectedSkillRef = {
  id: string
  version: string
  title: string
}

export type InjectedContext = {
  profileName: string
  role: string
  preset: string
  personalityVersion: string
  flavourName: string
  flavourVersion: string
  skills: InjectedSkillRef[]
  projectMemoryCount: number
  privateNoteCount: number
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function nonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return null
  }
  return value === 0 ? 0 : value
}

function parseInjectedSkill(value: unknown): InjectedSkillRef | null {
  if (!isPlainObject(value)) return null
  const id = nonEmptyString(value.id)
  const version = nonEmptyString(value.version)
  const title = nonEmptyString(value.title)
  if (!id || !version || !title) return null
  return { id, version, title }
}

/**
 * Validate and normalize an optional `injectedContext` payload into a safe shape.
 * Returns `null` when absent or malformed.
 */
export function parseInjectedContext(value: unknown): InjectedContext | null {
  if (!isPlainObject(value)) return null
  const profileName = nonEmptyString(value.profileName)
  const role = nonEmptyString(value.role)
  const preset = nonEmptyString(value.preset)
  const personalityVersion = nonEmptyString(value.personalityVersion)
  const flavourName = nonEmptyString(value.flavourName)
  const flavourVersion = nonEmptyString(value.flavourVersion)
  const projectMemoryCount = nonNegativeInt(value.projectMemoryCount)
  const privateNoteCount = nonNegativeInt(value.privateNoteCount)
  if (
    !profileName ||
    !role ||
    !preset ||
    !personalityVersion ||
    !flavourName ||
    !flavourVersion ||
    projectMemoryCount === null ||
    privateNoteCount === null ||
    !Array.isArray(value.skills)
  ) {
    return null
  }
  const skills: InjectedSkillRef[] = []
  for (const item of value.skills) {
    const parsed = parseInjectedSkill(item)
    if (!parsed) return null
    skills.push(parsed)
  }
  return {
    profileName,
    role,
    preset,
    personalityVersion,
    flavourName,
    flavourVersion,
    skills,
    projectMemoryCount,
    privateNoteCount,
  }
}

/**
 * Safely extract the latest valid `injectedContext` from a run's handoff details,
 * falling back to `inputSummary.injectedContext` when no handoff carries one.
 * Ordering prefers the newest valid `createdAt` timestamp, breaking ties by later
 * array position. Malformed or missing entries are ignored cleanly.
 */
export function extractInjectedContext(
  handoffs:
    | ReadonlyArray<{
        createdAt?: string
        details?: Record<string, unknown> | null
      } | null | undefined>
    | null
    | undefined,
  inputSummary?: Record<string, unknown> | null,
): InjectedContext | null {
  let best: InjectedContext | null = null
  let bestTime = Number.NaN

  if (Array.isArray(handoffs) && handoffs.length > 0) {
    for (const handoff of handoffs) {
      if (!handoff || !isPlainObject(handoff.details)) continue
      const parsed = parseInjectedContext(handoff.details.injectedContext)
      if (!parsed) continue
      const candidateTime =
        typeof handoff.createdAt === 'string' ? Date.parse(handoff.createdAt) : Number.NaN
      const candidateHasTime = Number.isFinite(candidateTime)
      const bestHasTime = Number.isFinite(bestTime)

      if (best === null) {
        best = parsed
        bestTime = candidateTime
      } else if (candidateHasTime && !bestHasTime) {
        best = parsed
        bestTime = candidateTime
      } else if (candidateHasTime && bestHasTime) {
        if (candidateTime >= bestTime) {
          best = parsed
          bestTime = candidateTime
        }
      } else if (!candidateHasTime && !bestHasTime) {
        best = parsed
      }
    }
  }

  if (best !== null) return best
  return isPlainObject(inputSummary)
    ? parseInjectedContext(inputSummary.injectedContext)
    : null
}

const money = { format: formatUsd }
const tokens = new Intl.NumberFormat('en-US')

function CopyButton({ text, copyLabel }: { text: string; copyLabel?: string }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current)
    }
  }, [])

  return (
    <button
      className="btn rd-copy"
      title="Copy"
      aria-label={copyLabel ? `Copy ${copyLabel}` : 'Copy to clipboard'}
      onClick={() => {
        navigator.clipboard.writeText(text).catch(() => null)
        setCopied(true)
        if (timerRef.current !== null) clearTimeout(timerRef.current)
        timerRef.current = setTimeout(() => {
          timerRef.current = null
          setCopied(false)
        }, 1500)
      }}
    >
      <Copy />
      {copied ? 'Copied' : ''}
    </button>
  )
}

function HandoffItem({ h }: { h: RunDetailHandoff }) {
  const hasDetails =
    h.details &&
    Object.values(h.details).some((v) =>
      Array.isArray(v) ? v.length > 0 : v != null,
    )
  const parsedSummary = summarizeStructuredJson(h.summary)
  return (
    <article className="rd-handoff">
      <div className="rc-line">
        <span className={'rc-badge ' + h.status}>{label(h.status)}</span>
        <span title={h.idempotencyKey}>
          <Timestamp value={h.createdAt} className="rd-ts" />
        </span>
      </div>
      <p>{parsedSummary.isJson ? parsedSummary.summary : h.summary}</p>
      {(hasDetails || parsedSummary.isJson) && (
        <TechDetails label="Technical details">
          {parsedSummary.isJson && (
            <pre className="rd-pre">{parsedSummary.pretty ?? h.summary}</pre>
          )}
          {hasDetails && (
            <pre className="rd-pre">{JSON.stringify(h.details, null, 2)}</pre>
          )}
        </TechDetails>
      )}
    </article>
  )
}

function AgentContextSection({
  context,
  contextSource,
  lookupPending,
}: {
  context: InjectedContext | null
  contextSource: 'recorded' | 'registry' | null
  lookupPending: boolean
}) {
  return (
    <section className="rd-section">
      <div
        className="rc-line"
        style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
      >
        <h3>
          <Brain /> Agent context (Persona, Skills &amp; Memory)
          <HelpTip
            label="Agent context"
            content="Watchhouse injects governed persona, pinned skills, and curated memory into every run and syncs them into the agent's persistent .bob/ workspace."
          />
        </h3>
        {context && contextSource && (
          <span
            className="rc-badge"
            style={{
              color: contextSource === 'recorded' ? '#75e3b0' : '#ffca79',
              background:
                contextSource === 'recorded' ? '#57dfa014' : '#ffbf5c15',
            }}
          >
            {contextSource === 'recorded'
              ? 'Pinned at run start'
              : 'Current registry profile'}
          </span>
        )}
      </div>

      {context ? (
        <div
          style={{
            background: '#12141a',
            border: '1px solid #2b2f38',
            borderRadius: 8,
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div className="rd-grid2">
            <div>
              <small>Profile</small>
              <p>{context.profileName}</p>
            </div>
            <div>
              <small>Role</small>
              <p>{label(context.role)}</p>
            </div>
            <div>
              <small>Preset</small>
              <p>{label(context.preset)}</p>
            </div>
            <div>
              <small>Personality</small>
              <p>
                <code style={{ fontSize: 12, color: '#aec6f0' }}>
                  {context.personalityVersion}
                </code>
              </p>
            </div>
            <div>
              <small>Flavour</small>
              <p>
                <code style={{ fontSize: 12, color: '#aec6f0' }}>
                  {context.flavourName}@{context.flavourVersion}
                </code>
              </p>
            </div>
            <div>
              <small>Memory</small>
              <p style={{ fontSize: 13 }}>
                {contextSource === 'recorded'
                  ? `${context.projectMemoryCount} reviewed project ${context.projectMemoryCount === 1 ? 'note' : 'notes'}, ${context.privateNoteCount} private ${context.privateNoteCount === 1 ? 'note' : 'notes'}`
                  : 'Not recorded for this run'}
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <small>Pinned skills</small>
            {context.skills.length === 0 ? (
              <p style={{ fontSize: 13, color: 'var(--secondary)' }}>
                No skills pinned
              </p>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {context.skills.map((skill) => (
                  <span
                    key={`${skill.id}@${skill.version}`}
                    title={skill.title}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      borderRadius: 6,
                      padding: '2px 8px',
                      fontSize: 11,
                      fontFamily: 'ui-monospace, monospace',
                      color: '#c8d0e0',
                      background: '#1c202a',
                      border: '1px solid #323641',
                    }}
                  >
                    {skill.id}@{skill.version}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <p
          style={{
            fontSize: 12.5,
            color: 'var(--secondary)',
            background: '#12141a',
            border: '1px solid #2b2f38',
            borderRadius: 8,
            padding: '10px 12px',
          }}
        >
          {lookupPending
            ? 'Checking current registry profile…'
            : 'No pinned agent context snapshot recorded for this run (older run or fixture preview).'}
        </p>
      )}
    </section>
  )
}

export function RunDetailDrawer({
  detail,
  loading,
  error,
  onClose,
  onCancel,
  onReconcile,
  canCancel,
  canReconcile,
  source,
}: {
  detail: RunDetail | null
  loading: boolean
  error: string | null
  onClose: () => void
  onCancel?: () => void
  onReconcile?: () => void
  canCancel?: boolean
  canReconcile?: boolean
  source?: 'fixture' | 'live'
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [registryFallback, setRegistryFallback] = useState<{
    key: string
    context: InjectedContext | null
  } | null>(null)
  const [registryLookupKey, setRegistryLookupKey] = useState<string | null>(null)

  // Close on Escape unless a modal <dialog> is open on top
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !document.querySelector('dialog[open]')
      ) {
        onClose()
      }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [onClose])

  // Move focus into the drawer when a run opens or switches.
  const activeRunId = detail?.run.runId
  useEffect(() => {
    if (activeRunId) ref.current?.focus()
  }, [activeRunId])

  const run = detail?.run
  const recordedContext = detail
    ? extractInjectedContext(detail.handoffs, detail.inputSummary)
    : null
  const fallbackKey =
    source === 'live' && run && !recordedContext && run.projectId && run.bindingId
      ? `${run.projectId}:${run.bindingId}`
      : null

  // Optional non-fatal fallback to current registry profile in live mode when
  // a run has no recorded `injectedContext` snapshot.
  useEffect(() => {
    if (!fallbackKey || !run) return
    const ac = new AbortController()
    setRegistryLookupKey(fallbackKey)
    registryClient(ac.signal)
      .load()
      .then((snapshot) => {
        if (ac.signal.aborted) return
        const binding = snapshot.bindings.find(
          (b) => b.bindingId === run.bindingId && b.projectId === run.projectId,
        )
        const profile = binding
          ? snapshot.profiles.find((p) => p.id === binding.profileId)
          : undefined
        if (!binding || !profile) {
          setRegistryFallback({ key: fallbackKey, context: null })
          return
        }
        setRegistryFallback({
          key: fallbackKey,
          context: {
            profileName: profile.name,
            role: binding.role,
            preset: profile.preset,
            personalityVersion: profile.personality.version,
            flavourName: binding.flavour.label,
            flavourVersion: binding.flavour.version,
            skills: profile.skills.map((s) => ({
              id: s.id,
              version: s.version,
              title: s.name,
            })),
            projectMemoryCount: 0,
            privateNoteCount: 0,
          },
        })
      })
      .catch(() => {
        if (!ac.signal.aborted) {
          setRegistryFallback({ key: fallbackKey, context: null })
        }
      })
      .finally(() => {
        if (!ac.signal.aborted) {
          setRegistryLookupKey((prev) => (prev === fallbackKey ? null : prev))
        }
      })
    return () => {
      ac.abort()
    }
  }, [fallbackKey, run?.bindingId, run?.projectId])

  const inferredContext =
    fallbackKey && registryFallback?.key === fallbackKey
      ? registryFallback.context
      : null
  const displayedContext = recordedContext ?? inferredContext
  const displayedContextSource = recordedContext
    ? 'recorded'
    : inferredContext
      ? 'registry'
      : null
  const lookupPending = Boolean(
    fallbackKey &&
      registryLookupKey === fallbackKey &&
      registryFallback?.key !== fallbackKey,
  )

  return (
    <div
      className="rd-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="rd-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={run ? `Run details: ${run.taskLabel}` : 'Run details'}
        ref={ref}
        tabIndex={-1}
      >
        <div className="rd-header">
          <div>
            {run && <span className={'rc-badge ' + run.state}>{label(run.state)}</span>}
            <h2>{run?.taskLabel ?? (loading ? 'Loading…' : 'Run detail')}</h2>
          </div>
          <button className="btn" onClick={onClose} aria-label="Close">
            <X />
          </button>
        </div>

        {loading && !run && (
          <p className="rd-status" role="status">Loading run details…</p>
        )}
        {error && (
          <p className="rd-status rd-error" role="alert">{error}</p>
        )}

        {run && (
          <div className="rd-body">
            {/* Technical details (IDs, pins, fencing token) */}
            <section className="rd-section">
              <TechDetails label="Technical details">
                <div className="rd-ids">
                  <div className="rd-id-row">
                    <span>Pinned</span>
                    <code>r{run.pinnedRevision}</code>
                  </div>
                  <div className="rd-id-row">
                    <span>
                      Fence{' '}
                      <HelpTip
                        label="Fencing tokens"
                        content="Monotonically increasing lease token that prevents stale or superseded workers from overwriting newer state."
                      />
                    </span>
                    <code>{run.leaseFencingToken ?? '—'}</code>
                  </div>
                  {(
                    [
                      ['Run', run.runId],
                      ['Assignment', run.assignmentId],
                      ['Binding', run.bindingId],
                      run.damSessionId ? ['Session', run.damSessionId] : null,
                    ] as Array<[string, string] | null>
                  )
                    .filter((x): x is [string, string] => x !== null)
                    .map(([lbl, val]) => (
                      <div key={lbl} className="rd-id-row">
                        <span>{lbl}</span>
                        <code>{val}</code>
                        <CopyButton text={val} copyLabel={lbl} />
                      </div>
                    ))}
                </div>
              </TechDetails>
            </section>

            {/* Timing & Budget */}
            <section className="rd-section">
              <h3>
                <Clock /> Timing &amp; Budget{' '}
                <HelpTip
                  label="Timing and budget"
                  content="Duration ticks live while a run is active and locks to the terminal confirmation time once completed, failed, or cancelled. Spend shows reported USD usage; when a runtime reports spend without token counts, Tokens displays Not reported by runtime."
                />
              </h3>
              <div className="rd-grid2">
                <div>
                  <small>Started</small>
                  <p>
                    <Timestamp value={run.startedAt} />
                  </p>
                </div>
                <div>
                  <small>Duration</small>
                  {/* For terminal runs use terminalConfirmedAt (or '—' if null); for active runs
                      let the helper fall back to Date.now() — not updatedAt,
                      which is a DB write time and may be stale. */}
                  <p>
                    {formatRunDuration(
                      run.startedAt,
                      isTerminalRun(run.state) ? run.terminalConfirmedAt : null,
                      isTerminalRun(run.state),
                      '—',
                    )}
                  </p>
                </div>
                <div>
                  <small>Spend</small>
                  <p>{money.format(run.usage.spendUsd)}</p>
                </div>
                <div>
                  <small>Tokens</small>
                  <p>
                    {run.usage.tokensUsed === 0 && run.usage.spendUsd > 0
                      ? 'Not reported by runtime'
                      : tokens.format(run.usage.tokensUsed)}
                  </p>
                </div>
              </div>
              <small className="field-hint">
                Live duration runs until terminal confirmation; token counts depend on runtime reporting.
              </small>
            </section>

            {/* Blocker / note */}
            {run.blocker && (
              <p className="rc-blocker rd-blocker">{run.blocker}</p>
            )}

            {/* Agent context (Persona, Skills & Memory) */}
            <AgentContextSection
              context={displayedContext}
              contextSource={displayedContextSource}
              lookupPending={lookupPending}
            />

            {/* Final output */}
            {detail.finalText && (() => {
              const parsedOutput = summarizeStructuredJson(detail.finalText, 360)
              return (
                <section className="rd-section">
                  <div className="rc-line">
                    <h3>
                      <FileText /> Output{' '}
                      <HelpTip
                        label="Run output"
                        content="Final text returned by the runtime for this run (capped at 100 KB). Structured JSON outputs are summarized automatically with expandable formatted JSON below. Use Copy to grab the full raw output."
                      />
                    </h3>
                    <div className="row">
                      {detail.outputTruncated && (
                        <small className="rd-trunc">Truncated at 100 KB</small>
                      )}
                      <CopyButton text={detail.finalText} copyLabel="output" />
                    </div>
                  </div>
                  <small className="field-hint">
                    {parsedOutput.isJson
                      ? 'Structured JSON is summarized above; expand below for formatted JSON.'
                      : 'Final text captured from the runtime (up to 100 KB).'}
                  </small>
                  {parsedOutput.isJson ? (
                    <>
                      <p style={{ marginBottom: 8 }}>{parsedOutput.summary}</p>
                      <TechDetails label={parsedOutput.pretty ? 'Formatted JSON' : 'Raw output'}>
                        <pre className="rd-pre rd-output">
                          {parsedOutput.pretty ?? detail.finalText}
                        </pre>
                      </TechDetails>
                    </>
                  ) : (
                    <pre className="rd-pre rd-output">{detail.finalText}</pre>
                  )}
                </section>
              )
            })()}

            {/* MCP Handoffs */}
            {detail.handoffs.length > 0 && (
              <section className="rd-section">
                <h3>
                  <Zap /> MCP Handoffs ({detail.handoffs.length}){' '}
                  <HelpTip
                    label="MCP handoffs"
                    content="Structured progress, blocker, and completion reports emitted by the agent via MCP tools during the run. Each handoff is deduplicated by its idempotency key and may carry pinned context or artifacts."
                  />
                </h3>
                <small className="field-hint">
                  Structured progress and completion notes reported by the agent via MCP.
                </small>
                {detail.handoffs.map((h) => (
                  <HandoffItem key={h.idempotencyKey} h={h} />
                ))}
              </section>
            )}

            {/* Input summary */}
            {Object.keys(detail.inputSummary).length > 0 && (
              <section className="rd-section">
                <h3>
                  <Database /> Input Summary{' '}
                  <HelpTip
                    label="Input summary"
                    content="Sanitized dispatch metadata recorded at run start (such as prompt size or pinned context). Raw secrets are never stored here."
                  />
                </h3>
                <TechDetails label="Technical details">
                  <pre className="rd-pre">{JSON.stringify(detail.inputSummary, null, 2)}</pre>
                </TechDetails>
              </section>
            )}

            {/* Per-run activity */}
            {detail.activityEvents.length > 0 && (
              <section className="rd-section">
                <h3>
                  Activity Timeline{' '}
                  <HelpTip
                    label="Run activity timeline"
                    content="Chronological lifecycle events recorded strictly for this run."
                  />
                </h3>
                {detail.activityEvents.map((e) => {
                  const parsed = summarizeStructuredJson(e.summary)
                  return (
                    <div key={e.id} className="rd-event">
                      <div className="rc-line">
                        <small>{label(e.kind)}</small>
                        <Timestamp value={e.timestamp} className="rd-ts" />
                      </div>
                      <p>{parsed.isJson ? parsed.summary : e.summary}</p>
                    </div>
                  )
                })}
              </section>
            )}

            {/* Actions */}
            {((canCancel && onCancel) || (canReconcile && onReconcile)) && (
              <div className="rd-actions">
                <HelpTip
                  label="Reconcile vs Cancel"
                  content="Reconcile checks an unconfirmed run's provider state without re-submitting it. Cancel opens a confirmation dialog requiring a reason before stopping the run."
                />
                {canReconcile && onReconcile && (
                  <button className="btn reconcile" onClick={onReconcile}>
                    Reconcile
                  </button>
                )}
                {canCancel && onCancel && (
                  <button className="btn cancel" onClick={onCancel}>
                    Cancel
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
