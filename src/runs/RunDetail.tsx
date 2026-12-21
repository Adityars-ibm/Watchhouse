import { useEffect, useRef, useState } from 'react'
import {
  Copy,
  X,
  Clock,
  Zap,
  FileText,
  ChevronDown,
  ChevronRight,
  Database,
} from 'lucide-react'
import type { RunDetail, RunDetailHandoff } from '../../contracts/run-control-v2.ts'
import { label } from './Controls.tsx'
import { formatRunDuration, isTerminalRun } from './validation.ts'

const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 6,
})
const tokens = new Intl.NumberFormat('en-US')

function humanDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return iso
  }
}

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
  const [open, setOpen] = useState(false)
  const hasDetails =
    h.details &&
    Object.values(h.details).some((v) =>
      Array.isArray(v) ? v.length > 0 : v != null,
    )
  return (
    <article className="rd-handoff">
      <div className="rc-line">
        <span className={'rc-badge ' + h.status}>{label(h.status)}</span>
        <time className="rd-ts" title={h.idempotencyKey} dateTime={h.createdAt}>
          {humanDate(h.createdAt)}
        </time>
      </div>
      <p>{h.summary}</p>
      {hasDetails && (
        <>
          <button
            className="btn rd-expand"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <ChevronDown /> : <ChevronRight />}
            Details
          </button>
          {open && (
            <pre className="rd-pre">{JSON.stringify(h.details, null, 2)}</pre>
          )}
        </>
      )}
    </article>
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
}: {
  detail: RunDetail | null
  loading: boolean
  error: string | null
  onClose: () => void
  onCancel?: () => void
  onReconcile?: () => void
  canCancel?: boolean
  canReconcile?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)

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
            {/* IDs */}
            <section className="rd-section">
              <h3>Identifiers</h3>
              <div className="rd-ids">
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
            </section>

            {/* Timing & Budget */}
            <section className="rd-section">
              <h3>
                <Clock /> Timing &amp; Budget
              </h3>
              <div className="rd-grid2">
                <div>
                  <small>Started</small>
                  <p>{run.startedAt ? humanDate(run.startedAt) : '—'}</p>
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
                  <p>{tokens.format(run.usage.tokensUsed)}</p>
                </div>
              </div>
            </section>

            {/* Blocker / note */}
            {run.blocker && (
              <p className="rc-blocker rd-blocker">{run.blocker}</p>
            )}

            {/* Final output */}
            {detail.finalText && (
              <section className="rd-section">
                <div className="rc-line">
                  <h3><FileText /> Output</h3>
                  <div className="row">
                    {detail.outputTruncated && (
                      <small className="rd-trunc">Truncated at 100 KB</small>
                    )}
                    <CopyButton text={detail.finalText} copyLabel="output" />
                  </div>
                </div>
                <pre className="rd-pre rd-output">{detail.finalText}</pre>
              </section>
            )}

            {/* MCP Handoffs */}
            {detail.handoffs.length > 0 && (
              <section className="rd-section">
                <h3><Zap /> MCP Handoffs ({detail.handoffs.length})</h3>
                {detail.handoffs.map((h) => (
                  <HandoffItem key={h.idempotencyKey} h={h} />
                ))}
              </section>
            )}

            {/* Input summary */}
            {Object.keys(detail.inputSummary).length > 0 && (
              <section className="rd-section">
                <h3><Database /> Input Summary</h3>
                <pre className="rd-pre">{JSON.stringify(detail.inputSummary, null, 2)}</pre>
              </section>
            )}

            {/* Per-run activity */}
            {detail.activityEvents.length > 0 && (
              <section className="rd-section">
                <h3>Activity Timeline</h3>
                {detail.activityEvents.map((e) => (
                  <div key={e.id} className="rd-event">
                    <div className="rc-line">
                      <small>{label(e.kind)}</small>
                      <time className="rd-ts" dateTime={e.timestamp}>
                        {humanDate(e.timestamp)}
                      </time>
                    </div>
                    <p>{e.summary}</p>
                  </div>
                ))}
              </section>
            )}

            {/* Actions */}
            {(canCancel || canReconcile) && (
              <div className="rd-actions">
                {canReconcile && (
                  <button className="btn reconcile" onClick={onReconcile}>
                    Reconcile
                  </button>
                )}
                {canCancel && (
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
