import { useEffect, useState, type FormEvent } from 'react'
import {
  AlertTriangle,
  Archive,
  Ban,
  Check,
  Copy,
  KeyRound,
  Plus,
  X,
} from 'lucide-react'
import type {
  LedgerRetentionPolicy,
  LedgerRetentionSweepResult,
  ViewerGrant,
  ViewerGrantIssueResponse,
  ViewerGrantScope,
} from '../../contracts/governance-v1.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import {
  DEFAULT_RETENTION_DAYS,
  SCOPE_LABELS,
  VIEWER_GRANT_SCOPES,
} from './validation.ts'

export type AccessRetentionTabProps = {
  projectId: string
  grants: readonly ViewerGrant[]
  retention: LedgerRetentionPolicy | null
  lastSweep: LedgerRetentionSweepResult | null
  issuedToken: ViewerGrantIssueResponse | null
  busy: boolean
  onDismissIssuedToken: () => void
  onIssueGrant: (input: {
    label: string
    scopes: ViewerGrantScope[]
    expiresAt: string | null
  }) => Promise<boolean>
  onRevokeGrant: (input: { grantId: string; reason: string }) => Promise<boolean>
  onSaveRetention: (retentionDays: number) => Promise<boolean>
  onApplyRetention: (retentionDays: number) => Promise<boolean>
}

const viewerGrantHelp = (
  <span>
    Viewer grants are strictly <strong>read-only</strong> and scoped to one
    project. Watchhouse stores only the SHA-256 hash — plaintext tokens are
    displayed <strong>once</strong> at creation. Revoked or cross-project tokens
    immediately return 403/404 with zero cross-project counts.
  </span>
)

const retentionHelp = (
  <span>
    Default retention is <strong>{DEFAULT_RETENTION_DAYS} days</strong>. Applying
    retention redacts expired event payloads into tombstones while preserving{' '}
    <code>sequence</code>, <code>prevHash</code>, <code>eventHash</code>, and
    metadata so tamper verification still passes.
  </span>
)

export function AccessRetentionTab({
  projectId,
  grants,
  retention,
  lastSweep,
  issuedToken,
  busy,
  onDismissIssuedToken,
  onIssueGrant,
  onRevokeGrant,
  onSaveRetention,
  onApplyRetention,
}: AccessRetentionTabProps) {
  const [label, setLabel] = useState('')
  const [scopes, setScopes] = useState<ViewerGrantScope[]>([
    'timeline:read',
    'audit:read',
  ])
  const [expiresDate, setExpiresDate] = useState('')
  const [grantError, setGrantError] = useState('')
  const [copied, setCopied] = useState(false)

  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [revokeReason, setRevokeReason] = useState('')
  const [revokeError, setRevokeError] = useState('')

  const [daysInput, setDaysInput] = useState(
    String(retention?.retentionDays ?? DEFAULT_RETENTION_DAYS),
  )
  const [retentionError, setRetentionError] = useState('')
  const [confirmSweep, setConfirmSweep] = useState(false)

  useEffect(() => {
    if (retention) setDaysInput(String(retention.retentionDays))
  }, [retention])

  function toggleScope(scope: ViewerGrantScope) {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    )
  }

  async function handleCopyToken() {
    if (!issuedToken) return
    try {
      await navigator.clipboard.writeText(issuedToken.token)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2500)
    } catch {
      setCopied(false)
    }
  }

  async function handleIssue(e: FormEvent) {
    e.preventDefault()
    if (!label.trim()) {
      setGrantError('Provide a label identifying the viewer.')
      return
    }
    if (scopes.length === 0) {
      setGrantError('Select at least one read-only scope.')
      return
    }
    let expiresAt: string | null = null
    if (expiresDate.trim()) {
      const parsed = Date.parse(`${expiresDate.trim()}T23:59:59.000Z`)
      if (!Number.isFinite(parsed)) {
        setGrantError('Enter a valid expiration date.')
        return
      }
      expiresAt = new Date(parsed).toISOString()
    }
    setGrantError('')
    const ok = await onIssueGrant({ label: label.trim(), scopes, expiresAt })
    if (ok) {
      setLabel('')
      setExpiresDate('')
      setCopied(false)
    }
  }

  async function handleRevoke(e: FormEvent, grantId: string) {
    e.preventDefault()
    if (!revokeReason.trim()) {
      setRevokeError('Provide a reason for revocation.')
      return
    }
    setRevokeError('')
    const ok = await onRevokeGrant({ grantId, reason: revokeReason.trim() })
    if (ok) {
      setRevokingId(null)
      setRevokeReason('')
    }
  }

  function parseDays(): number | null {
    const num = Number(daysInput.trim())
    if (!Number.isSafeInteger(num) || num < 1 || num > 36500) {
      setRetentionError('Enter a whole number of days between 1 and 36500.')
      return null
    }
    setRetentionError('')
    return num
  }

  async function handleSaveRetention(e: FormEvent) {
    e.preventDefault()
    const days = parseDays()
    if (days === null) return
    await onSaveRetention(days)
  }

  async function handleApplySweep() {
    const days = parseDays()
    if (days === null) return
    setConfirmSweep(false)
    await onApplyRetention(days)
  }

  return (
    <section className="gov-section" aria-label="Access and Retention">
      {/* One-time token reveal banner */}
      {issuedToken && (
        <div className="gov-token-banner" role="alert">
          <div className="gov-card-head">
            <h3>
              <AlertTriangle aria-hidden="true" /> Copy viewer token now — shown
              once
            </h3>
            <button
              type="button"
              className="square"
              aria-label="Dismiss one-time token banner"
              onClick={onDismissIssuedToken}
            >
              <X aria-hidden="true" />
            </button>
          </div>
          <p>
            Issued for <strong>{issuedToken.grant.label}</strong> (project{' '}
            <code>{issuedToken.grant.projectId}</code>). Watchhouse stores only
            its SHA-256 hash. After you dismiss this banner, the plaintext token
            cannot be recovered.
          </p>
          <div className="gov-token-row">
            <code className="gov-token-value">{issuedToken.token}</code>
            <button
              type="button"
              className="btn primary gov-btn-compact"
              onClick={handleCopyToken}
            >
              {copied ? (
                <>
                  <Check aria-hidden="true" /> Copied
                </>
              ) : (
                <>
                  <Copy aria-hidden="true" /> Copy token
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Viewer grants */}
      <div className="gov-card">
        <div className="gov-card-head">
          <h3>
            <KeyRound aria-hidden="true" /> Project-Scoped Viewer Grants
            <HelpTip label="About viewer grants" content={viewerGrantHelp} />
          </h3>
          <span className="gov-badge neutral">
            {grants.filter((g) => g.status === 'active').length} active ·{' '}
            {grants.filter((g) => g.status === 'revoked').length} revoked
          </span>
        </div>

        <form className="gov-inline-form" onSubmit={handleIssue}>
          <h4>Issue read-only viewer grant for {projectId}</h4>
          {grantError && (
            <p className="gov-inline-error" role="alert">
              {grantError}
            </p>
          )}
          <div className="gov-form-grid">
            <label className="gov-field">
              <span>Label</span>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. External Auditor (Q1)"
                required
              />
            </label>
            <label className="gov-field">
              <span>Expires on (optional, UTC)</span>
              <input
                type="date"
                value={expiresDate}
                onChange={(e) => setExpiresDate(e.target.value)}
              />
            </label>
            <fieldset className="gov-field gov-field-wide gov-scope-fieldset">
              <legend>Allowed read-only scopes</legend>
              <div className="gov-check-row">
                {VIEWER_GRANT_SCOPES.map((s) => (
                  <label key={s} className="gov-checkbox">
                    <input
                      type="checkbox"
                      checked={scopes.includes(s)}
                      onChange={() => toggleScope(s)}
                    />
                    <span>
                      {SCOPE_LABELS[s]} (<code>{s}</code>)
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
          <div className="gov-form-actions">
            <button
              type="submit"
              className="btn primary gov-btn-compact"
              disabled={busy}
            >
              <Plus aria-hidden="true" /> Issue viewer grant
            </button>
          </div>
        </form>

        {grants.length === 0 ? (
          <div className="gov-empty">
            <p>No viewer grants issued for this project.</p>
          </div>
        ) : (
          <div className="gov-grant-list">
            {grants.map((grant) => (
              <article
                key={grant.id}
                className={
                  'gov-grant-item' + (grant.status !== 'active' ? ' inactive' : '')
                }
              >
                <div className="gov-event-head">
                  <div className="gov-event-badges">
                    <strong>{grant.label}</strong>
                    <code className="gov-mono muted">{grant.tokenPrefix}…</code>
                    <span
                      className={
                        'gov-badge ' +
                        (grant.status === 'active'
                          ? 'ok'
                          : grant.status === 'revoked'
                            ? 'danger'
                            : 'warn')
                      }
                    >
                      {grant.status}
                    </span>
                  </div>
                  {grant.status === 'active' && revokingId !== grant.id && (
                    <button
                      type="button"
                      className="btn gov-btn-compact gov-btn-danger"
                      disabled={busy}
                      onClick={() => {
                        setRevokingId(grant.id)
                        setRevokeReason('')
                        setRevokeError('')
                      }}
                    >
                      <Ban aria-hidden="true" /> Revoke
                    </button>
                  )}
                </div>

                <div className="gov-chip-row">
                  {grant.scopes.map((s) => (
                    <span key={s} className="gov-badge neutral">
                      {s}
                    </span>
                  ))}
                </div>

                <div className="gov-event-meta">
                  <span>
                    Issued by <strong>{grant.issuedBy}</strong>{' '}
                    <Timestamp value={grant.issuedAt} />
                  </span>
                  <span>
                    Expires:{' '}
                    {grant.expiresAt ? (
                      <Timestamp value={grant.expiresAt} />
                    ) : (
                      'No expiry'
                    )}
                  </span>
                  <span>
                    Last used:{' '}
                    {grant.lastUsedAt ? (
                      <Timestamp value={grant.lastUsedAt} />
                    ) : (
                      'Never'
                    )}
                  </span>
                </div>

                {grant.status === 'revoked' && (
                  <p className="gov-revoked-note">
                    Revoked by <strong>{grant.revokedBy ?? 'owner'}</strong>{' '}
                    <Timestamp value={grant.revokedAt} />
                    {grant.revokeReason ? ` — ${grant.revokeReason}` : ''}
                  </p>
                )}

                {revokingId === grant.id && (
                  <form
                    className="gov-inline-form gov-confirm-box"
                    onSubmit={(e) => handleRevoke(e, grant.id)}
                  >
                    <p>
                      <strong>Confirm immediate revocation:</strong> Future
                      reads and exports using <code>{grant.tokenPrefix}…</code>{' '}
                      will immediately return 403.
                    </p>
                    {revokeError && (
                      <p className="gov-inline-error" role="alert">
                        {revokeError}
                      </p>
                    )}
                    <label className="gov-field">
                      <span>Revocation reason</span>
                      <input
                        type="text"
                        value={revokeReason}
                        onChange={(e) => setRevokeReason(e.target.value)}
                        placeholder="e.g. Audit window closed"
                        required
                      />
                    </label>
                    <div className="gov-form-actions">
                      <button
                        type="button"
                        className="btn gov-btn-compact"
                        onClick={() => setRevokingId(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="btn gov-btn-compact gov-btn-danger"
                        disabled={busy}
                      >
                        <Ban aria-hidden="true" /> Confirm revoke
                      </button>
                    </div>
                  </form>
                )}
              </article>
            ))}
          </div>
        )}
      </div>

      {/* Retention policy & tombstoning */}
      <div className="gov-card">
        <div className="gov-card-head">
          <h3>
            <Archive aria-hidden="true" /> Retention Policy &amp; Tombstoning
            <HelpTip label="About retention tombstoning" content={retentionHelp} />
          </h3>
          <span className="gov-badge neutral">
            Default: {DEFAULT_RETENTION_DAYS} days
          </span>
        </div>

        {retention && (
          <dl className="gov-kv-grid">
            <dt>Current retention</dt>
            <dd>
              <strong>{retention.retentionDays} days</strong>
            </dd>
            <dt>Tombstoned events</dt>
            <dd>{retention.tombstonedEventCount}</dd>
            <dt>Updated by</dt>
            <dd>
              {retention.updatedBy} (<Timestamp value={retention.updatedAt} />)
            </dd>
            <dt>Last pruned</dt>
            <dd>
              {retention.lastPrunedAt ? (
                <Timestamp value={retention.lastPrunedAt} />
              ) : (
                'Never'
              )}
            </dd>
          </dl>
        )}

        <form className="gov-inline-form" onSubmit={handleSaveRetention}>
          {retentionError && (
            <p className="gov-inline-error" role="alert">
              {retentionError}
            </p>
          )}
          <div className="gov-retention-row">
            <label className="gov-field">
              <span>Retention days</span>
              <input
                type="number"
                min={1}
                max={36500}
                step={1}
                value={daysInput}
                onChange={(e) => setDaysInput(e.target.value)}
                required
              />
            </label>
            <button
              type="submit"
              className="btn gov-btn-compact"
              disabled={busy}
            >
              Save policy
            </button>
            <button
              type="button"
              className="btn gov-btn-compact gov-btn-warn"
              disabled={busy}
              onClick={() => setConfirmSweep(true)}
            >
              <Archive aria-hidden="true" /> Apply retention
            </button>
          </div>
        </form>

        {confirmSweep && (
          <div className="gov-inline-form gov-confirm-box" role="alertdialog" aria-label="Confirm retention tombstoning">
            <p>
              <strong>Apply retention tombstoning?</strong> Events older than{' '}
              <strong>{daysInput} days</strong> will have their payloads redacted
              to <code>null</code> while keeping sequence numbers, timestamps,
              and SHA-256 chain hashes intact.
            </p>
            <div className="gov-form-actions">
              <button
                type="button"
                className="btn gov-btn-compact"
                onClick={() => setConfirmSweep(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn gov-btn-compact gov-btn-warn"
                disabled={busy}
                onClick={handleApplySweep}
              >
                Confirm tombstone sweep
              </button>
            </div>
          </div>
        )}

        {lastSweep && (
          <div className="gov-sweep-result" role="status">
            <strong>Last sweep result:</strong> Tombstoned{' '}
            <strong>{lastSweep.tombstonedCount}</strong> event
            {lastSweep.tombstonedCount === 1 ? '' : 's'} older than{' '}
            <Timestamp value={lastSweep.cutoffTimestamp} /> · Verified after
            sweep:{' '}
            <span
              className={
                lastSweep.verifiedAfterSweep ? 'gov-text-ok' : 'gov-text-danger'
              }
            >
              {lastSweep.verifiedAfterSweep ? 'Yes (chain intact)' : 'Failed'}
            </span>
          </div>
        )}
      </div>
    </section>
  )
}
