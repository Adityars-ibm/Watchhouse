import { useEffect, useState, type FormEvent } from 'react'
import {
  CheckCircle2,
  Download,
  FileCode2,
  FileText,
  Scale,
  Shield,
  SlidersHorizontal,
} from 'lucide-react'
import type {
  GovernanceControlKind,
  GovernanceControlRecord,
  GovernanceControlTargetKind,
  GovernanceExportFormat,
  GovernanceExportReceipt,
  ReviewApprovalPolicy,
} from '../../contracts/governance-v1.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import {
  CONTROL_KINDS,
  CONTROL_KIND_LABELS,
  CONTROL_TARGET_KINDS,
  ROLE_LABELS,
  formatActorLabel,
  formatBytes,
  truncateDigest,
} from './validation.ts'

export type ControlsExportsTabProps = {
  projectId: string
  controls: readonly GovernanceControlRecord[]
  exports: readonly GovernanceExportReceipt[]
  reviewPolicy: ReviewApprovalPolicy
  busy: boolean
  exportingFormat: GovernanceExportFormat | null
  onSubmitControl: (input: {
    kind: GovernanceControlKind
    targetKind: GovernanceControlTargetKind
    targetId: string
    scope: string
    impact: string
    rationale: string
  }) => Promise<boolean>
  onExport: (format: GovernanceExportFormat) => Promise<void>
}

const bug016Help = (
  <span>
    <strong>BUG-016 policy:</strong> <code>fast_path</code> (1 approval) is
    strictly limited to non-functional, low-risk changes. Functional and spec
    PRs require <strong>2 distinct approvals</strong> from any active non-author
    independent role.
  </span>
)

const exportAuditHelp = (
  <span>
    Every Markdown, HTML, and PDF 1.4 export excludes secrets, raw prompts, and
    private notes, preserves blind submission masking, and appends an audit
    event to the ledger.
  </span>
)

function verificationTone(status: GovernanceControlRecord['verificationStatus']) {
  if (status === 'verified') return 'ok'
  if (status === 'failed') return 'danger'
  if (status === 'pending') return 'warn'
  return 'neutral'
}

export function ControlsExportsTab({
  projectId,
  controls,
  exports: exportReceipts,
  reviewPolicy,
  busy,
  exportingFormat,
  onSubmitControl,
  onExport,
}: ControlsExportsTabProps) {
  const [kind, setKind] = useState<GovernanceControlKind>('freeze')
  const [targetKind, setTargetKind] =
    useState<GovernanceControlTargetKind>('project')
  const [targetId, setTargetId] = useState(projectId)
  const [scope, setScope] = useState(`project:${projectId}`)
  const [impact, setImpact] = useState('')
  const [rationale, setRationale] = useState('')
  const [formError, setFormError] = useState('')

  useEffect(() => {
    setTargetId(projectId)
    setScope(`project:${projectId}`)
  }, [projectId])

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!targetId.trim() || !scope.trim() || !impact.trim() || !rationale.trim()) {
      setFormError('Fill in target, scope, impact, and rationale.')
      return
    }
    setFormError('')
    const ok = await onSubmitControl({
      kind,
      targetKind,
      targetId: targetId.trim(),
      scope: scope.trim(),
      impact: impact.trim(),
      rationale: rationale.trim(),
    })
    if (ok) {
      setImpact('')
      setRationale('')
    }
  }

  return (
    <section className="gov-section" aria-label="Controls and Exports">
      {/* BUG-016 Review-Approval Policy card */}
      <div className="gov-card gov-policy-card">
        <div className="gov-card-head">
          <h3>
            <Scale aria-hidden="true" /> Review-Approval Policy (BUG-016)
            <HelpTip label="About BUG-016 approval policy" content={bug016Help} />
          </h3>
          <span className="gov-badge ok">Active policy</span>
        </div>
        <p className="gov-policy-summary">{reviewPolicy.summary}</p>
        <div className="gov-policy-grid">
          <div className="gov-policy-box">
            <span className="gov-policy-label">Fast path (non-functional, low-risk only)</span>
            <strong>{reviewPolicy.fastPathRequiredApprovals} approval</strong>
            <span className="muted">
              Strictly forbidden for functional or spec PRs.
            </span>
          </div>
          <div className="gov-policy-box">
            <span className="gov-policy-label">Functional &amp; spec PRs</span>
            <strong>{reviewPolicy.functionalRequiredApprovals} distinct approvals</strong>
            <span className="muted">
              Any active non-author independent role may satisfy the 2nd approval.
            </span>
          </div>
        </div>
        <div className="gov-chip-row">
          <span className="muted">Eligible independent roles:</span>
          {reviewPolicy.eligibleSecondReviewerRoles.map((role) => (
            <span key={role} className="gov-badge neutral">
              {ROLE_LABELS[role]}
            </span>
          ))}
        </div>
      </div>

      {/* Exports card */}
      <div className="gov-card">
        <div className="gov-card-head">
          <h3>
            <Download aria-hidden="true" /> Audited Governance Exports
            <HelpTip label="About audited exports" content={exportAuditHelp} />
          </h3>
          <span className="gov-badge neutral">Zero-dep exporters</span>
        </div>
        <p className="muted">
          Export the redacted timeline, controls, hash-chain status, and
          evidence references for <strong>{projectId}</strong>. Every download
          is logged to the audit ledger.
        </p>
        <div className="gov-export-buttons">
          <button
            type="button"
            className="btn gov-btn-compact"
            disabled={busy || exportingFormat !== null}
            onClick={() => onExport('md')}
          >
            <FileText aria-hidden="true" />
            {exportingFormat === 'md' ? 'Exporting Markdown…' : 'Export Markdown (.md)'}
          </button>
          <button
            type="button"
            className="btn gov-btn-compact"
            disabled={busy || exportingFormat !== null}
            onClick={() => onExport('html')}
          >
            <FileCode2 aria-hidden="true" />
            {exportingFormat === 'html' ? 'Exporting HTML…' : 'Export HTML (.html)'}
          </button>
          <button
            type="button"
            className="btn primary gov-btn-compact"
            disabled={busy || exportingFormat !== null}
            onClick={() => onExport('pdf')}
          >
            <Shield aria-hidden="true" />
            {exportingFormat === 'pdf' ? 'Exporting PDF…' : 'Export PDF (.pdf)'}
          </button>
        </div>

        {exportReceipts.length > 0 && (
          <div className="gov-table-wrap">
            <table className="gov-table">
              <thead>
                <tr>
                  <th>Format</th>
                  <th>File</th>
                  <th>Size</th>
                  <th>Included</th>
                  <th>SHA-256</th>
                  <th>Generated</th>
                </tr>
              </thead>
              <tbody>
                {exportReceipts.map((r) => (
                  <tr key={r.exportId}>
                    <td>
                      <span className="gov-badge neutral">
                        {r.format.toUpperCase()}
                      </span>
                    </td>
                    <td className="gov-mono">{r.fileName}</td>
                    <td>{formatBytes(r.byteLength)}</td>
                    <td>
                      {r.includedEventCount} events · {r.includedEvaluationCount}{' '}
                      evals
                    </td>
                    <td className="gov-mono" title={r.sha256}>
                      {truncateDigest(r.sha256, 8)}
                    </td>
                    <td>
                      <Timestamp value={r.generatedAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Unified Control Surface */}
      <div className="gov-card">
        <div className="gov-card-head">
          <h3>
            <SlidersHorizontal aria-hidden="true" /> Unified Control Surface
          </h3>
          <span className="gov-badge neutral">
            {controls.length} recorded action{controls.length === 1 ? '' : 's'}
          </span>
        </div>

        <form className="gov-inline-form" onSubmit={handleSubmit}>
          <h4>Execute / record control action</h4>
          {formError && (
            <p className="gov-inline-error" role="alert">
              {formError}
            </p>
          )}
          <div className="gov-form-grid">
            <label className="gov-field">
              <span>Action</span>
              <select
                aria-label="Control action kind"
                value={kind}
                onChange={(e) => setKind(e.target.value as GovernanceControlKind)}
              >
                {CONTROL_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {CONTROL_KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="gov-field">
              <span>Target type</span>
              <select
                aria-label="Control target kind"
                value={targetKind}
                onChange={(e) =>
                  setTargetKind(e.target.value as GovernanceControlTargetKind)
                }
              >
                {CONTROL_TARGET_KINDS.map((tk) => (
                  <option key={tk} value={tk}>
                    {tk}
                  </option>
                ))}
              </select>
            </label>
            <label className="gov-field">
              <span>Target ID</span>
              <input
                type="text"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                placeholder="e.g. pr-42-auth-guard"
                required
              />
            </label>
            <label className="gov-field">
              <span>Scope</span>
              <input
                type="text"
                value={scope}
                onChange={(e) => setScope(e.target.value)}
                placeholder="e.g. project:atlas merge queue"
                required
              />
            </label>
            <label className="gov-field gov-field-wide">
              <span>Expected impact</span>
              <input
                type="text"
                value={impact}
                onChange={(e) => setImpact(e.target.value)}
                placeholder="Describe who/what is affected by this control…"
                required
              />
            </label>
            <label className="gov-field gov-field-wide">
              <span>Rationale</span>
              <textarea
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
                placeholder="Plain-language rationale recorded in the audit ledger…"
                required
              />
            </label>
          </div>
          <div className="gov-form-actions">
            <button
              type="submit"
              className="btn primary gov-btn-compact"
              disabled={busy}
            >
              <CheckCircle2 aria-hidden="true" /> Record control action
            </button>
          </div>
        </form>

        {controls.length === 0 ? (
          <div className="gov-empty">
            <p>No governance controls recorded yet for this project.</p>
          </div>
        ) : (
          <div className="gov-control-list">
            {controls.map((ctrl) => (
              <article key={ctrl.id} className="gov-control-item">
                <div className="gov-event-head">
                  <div className="gov-event-badges">
                    <span className="gov-badge info">
                      {CONTROL_KIND_LABELS[ctrl.kind]}
                    </span>
                    <span className="gov-badge neutral">
                      {ctrl.targetKind}: {ctrl.targetId}
                    </span>
                    <span className={`gov-badge ${verificationTone(ctrl.verificationStatus)}`}>
                      Verification: {ctrl.verificationStatus}
                    </span>
                    <span className="gov-badge neutral">
                      Status: {ctrl.status}
                    </span>
                  </div>
                  <Timestamp value={ctrl.createdAt} />
                </div>
                <p>
                  <strong>Scope:</strong> {ctrl.scope}
                </p>
                <p>
                  <strong>Impact:</strong> {ctrl.impact}
                </p>
                <p className="muted">
                  <strong>Rationale:</strong> {ctrl.rationale} · By{' '}
                  {formatActorLabel(ctrl.actor)}
                </p>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
