import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ClipboardList,
  FlaskConical,
  KeyRound,
  Radio,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react'
import {
  DEFAULT_RETENTION_DAYS,
  DEFAULT_REVIEW_APPROVAL_POLICY,
  type EvaluationDimensionKey,
  type EvaluationDimensionStatus,
  type EvaluationRecord,
  type EvaluationRubric,
  type GovernanceControlKind,
  type GovernanceControlRecord,
  type GovernanceControlTargetKind,
  type GovernanceExportFormat,
  type GovernanceExportReceipt,
  type GovernanceSubTab,
  type GovernanceTimelineEntry,
  type LedgerChainVerification,
  type LedgerRetentionPolicy,
  type LedgerRetentionSweepResult,
  type ViewerGrant,
  type ViewerGrantIssueResponse,
  type ViewerGrantScope,
} from '../../contracts/governance-v1.ts'
import { Panel } from '../memory/Panel.tsx'
import { notifyAuthStatus, OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { AccessRetentionTab } from './AccessRetentionTab.tsx'
import { createGovernanceClient, GovernanceApiError } from './api.ts'
import { ControlsExportsTab } from './ControlsExportsTab.tsx'
import { EvaluationsRubricsTab } from './EvaluationsRubricsTab.tsx'
import { GOVERNANCE_FIXTURES, loadGovernanceFixture } from './preview.ts'
import { TimelineAuditTab } from './TimelineAuditTab.tsx'
import {
  GOVERNANCE_SUB_TABS,
  makeIdempotencyKey,
  summarizeGovernanceMetrics,
} from './validation.ts'

export type GovernanceProps = {
  initialProject?: string
  back: () => void
  live: boolean
  onLiveChange: (live: boolean) => void
  onSignedIn?: () => void
}

function triggerDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function buildFixtureMarkdown(
  projectId: string,
  timeline: readonly GovernanceTimelineEntry[],
  verification: LedgerChainVerification | null,
): string {
  const lines = [
    `# Watchhouse Governance Report — ${projectId}`,
    '',
    `- Mode: Fixture preview (redacted)`,
    `- Chain verified: ${verification?.valid ? 'Yes' : 'No'}`,
    `- Events: ${timeline.length}`,
    '',
    '## Timeline',
    '',
  ]
  for (const { event, blindMasked } of timeline) {
    lines.push(
      `- **#${event.sequence}** [${event.eventType}/${event.result}] ${event.timestamp} — ${event.summary}${blindMasked ? ' _(blind masked)_' : ''}${event.isTombstoned ? ' _(tombstoned)_' : ''}`,
    )
  }
  return lines.join('\n')
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function buildFixtureHtml(
  projectId: string,
  timeline: readonly GovernanceTimelineEntry[],
  verification: LedgerChainVerification | null,
): string {
  const rows = timeline
    .map(
      ({ event }) =>
        `<tr><td>#${event.sequence}</td><td>${escapeHtml(event.eventType)}</td><td>${escapeHtml(event.result)}</td><td>${escapeHtml(event.timestamp)}</td><td>${escapeHtml(event.summary)}</td></tr>`,
    )
    .join('\n')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Governance Report - ${escapeHtml(projectId)}</title><style>body{font-family:system-ui,sans-serif;margin:2rem;color:#111}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:6px 8px;text-align:left;font-size:13px}th{background:#f3f4f6}</style></head><body><h1>Watchhouse Governance Report: ${escapeHtml(projectId)}</h1><p>Fixture preview (redacted) · Chain verified: ${verification?.valid ? 'Yes' : 'No'} · Events: ${timeline.length}</p><table><thead><tr><th>Seq</th><th>Type</th><th>Result</th><th>Timestamp</th><th>Summary</th></tr></thead><tbody>${rows}</tbody></table></body></html>`
}

const SUB_TAB_ICONS: Record<GovernanceSubTab, typeof ClipboardList> = {
  timeline: ClipboardList,
  controls: SlidersHorizontal,
  access: KeyRound,
  evaluations: Award,
}

export function Governance({
  initialProject,
  back,
  live,
  onLiveChange,
  onSignedIn,
}: GovernanceProps) {
  const [scenario, setScenario] = useState<string>(GOVERNANCE_FIXTURES[0])
  const [subTab, setSubTab] = useState<GovernanceSubTab>('timeline')
  const [client] = useState(() => createGovernanceClient())
  const abortRef = useRef<AbortController | null>(null)

  const activeProjectId = live ? initialProject?.trim() || 'atlas' : 'atlas'

  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [exportingFormat, setExportingFormat] =
    useState<GovernanceExportFormat | null>(null)
  const [authRequired, setAuthRequired] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [timeline, setTimeline] = useState<GovernanceTimelineEntry[]>([])
  const [verification, setVerification] =
    useState<LedgerChainVerification | null>(null)
  const [controls, setControls] = useState<GovernanceControlRecord[]>([])
  const [exportsList, setExportsList] = useState<GovernanceExportReceipt[]>([])
  const [retention, setRetention] = useState<LedgerRetentionPolicy | null>(null)
  const [lastSweep, setLastSweep] =
    useState<LedgerRetentionSweepResult | null>(null)
  const [grants, setGrants] = useState<ViewerGrant[]>([])
  const [issuedToken, setIssuedToken] =
    useState<ViewerGrantIssueResponse | null>(null)
  const [reviewPolicy, setReviewPolicy] = useState(
    DEFAULT_REVIEW_APPROVAL_POLICY,
  )
  const [rubrics, setRubrics] = useState<EvaluationRubric[]>([])
  const [evaluations, setEvaluations] = useState<EvaluationRecord[]>([])

  const applyFixture = useCallback((name: string) => {
    const data = loadGovernanceFixture(name)
    setTimeline(data.governance.timeline)
    setVerification(data.governance.verification)
    setControls(data.governance.controls)
    setExportsList(data.governance.exports)
    setRetention(data.governance.retention)
    setGrants(data.governance.grants)
    setReviewPolicy(data.governance.reviewPolicy)
    setRubrics(data.evaluations.rubrics)
    setEvaluations(data.evaluations.evaluations)
    setLastSweep(null)
    setIssuedToken(null)
    setAuthRequired(false)
    setError('')
    setNotice('')
  }, [])

  const loadLive = useCallback(async (opts?: { resetTransient?: boolean }) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setError('')
    setAuthRequired(false)
    if (opts?.resetTransient) {
      setExportsList([])
      setLastSweep(null)
      setIssuedToken(null)
      setNotice('')
      setTimeline([])
      setVerification(null)
      setControls([])
      setRetention(null)
      setGrants([])
      setRubrics([])
      setEvaluations([])
    }

    try {
      const [
        nextTimeline,
        nextVerify,
        nextControls,
        nextRetention,
        nextGrants,
        nextRubrics,
        nextEvaluations,
      ] = await Promise.all([
        client.getTimeline(activeProjectId, {}, controller.signal),
        client.verifyChain(activeProjectId, controller.signal),
        client.getControls(activeProjectId, controller.signal),
        client.getRetention(activeProjectId, controller.signal),
        client.getGrants(activeProjectId, controller.signal),
        client.getRubrics(activeProjectId, controller.signal),
        client.getEvaluations(activeProjectId, controller.signal),
      ])
      if (controller.signal.aborted) return
      setTimeline(nextTimeline)
      setVerification(nextVerify)
      setControls(nextControls)
      setRetention(nextRetention)
      setGrants(nextGrants)
      setRubrics(nextRubrics)
      setEvaluations(nextEvaluations)
      setReviewPolicy(DEFAULT_REVIEW_APPROVAL_POLICY)
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof GovernanceApiError) {
        if (err.status === 401) {
          setAuthRequired(true)
          notifyAuthStatus('signed_out')
          setError(err.message)
        } else {
          setError(err.message)
        }
      } else {
        setError('Unable to load live governance data.')
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [activeProjectId, client])

  useEffect(() => {
    if (live) {
      void loadLive({ resetTransient: true })
    } else {
      abortRef.current?.abort()
      setLoading(false)
      applyFixture(scenario)
    }
    return () => abortRef.current?.abort()
  }, [live, scenario, activeProjectId, applyFixture, loadLive])

  const metrics = useMemo(
    () => summarizeGovernanceMetrics(timeline, grants, evaluations, rubrics),
    [timeline, grants, evaluations, rubrics],
  )

  function handleMutationError(err: unknown, fallback: string) {
    if (err instanceof GovernanceApiError) {
      if (err.status === 401) {
        setAuthRequired(true)
        notifyAuthStatus('signed_out')
      }
      setError(err.message)
      return
    }
    setError(fallback)
  }

  async function handleVerifyChain() {
    setError('')
    setNotice('')
    if (!live) {
      setVerification((prev) =>
        prev
          ? { ...prev, verifiedAt: new Date().toISOString() }
          : {
              projectId: activeProjectId,
              valid: true,
              checkedCount: timeline.length,
              firstSequence: timeline[0]?.event.sequence ?? null,
              lastSequence: timeline[timeline.length - 1]?.event.sequence ?? null,
              headHash: timeline[timeline.length - 1]?.event.eventHash ?? null,
              tombstonedCount: timeline.filter((t) => t.event.isTombstoned).length,
              brokenAtSequence: null,
              failureReason: null,
              verifiedAt: new Date().toISOString(),
            },
      )
      setNotice('Fixture preview hash chain verified intact.')
      return
    }
    setVerifying(true)
    try {
      const res = await client.verifyChain(
        activeProjectId,
        new AbortController().signal,
      )
      setVerification(res)
      setNotice(
        res.valid
          ? `Chain verified intact (${res.checkedCount} events checked).`
          : `Chain verification FAILED at sequence #${res.brokenAtSequence ?? '?'}.`,
      )
    } catch (err) {
      handleMutationError(err, 'Failed to verify hash chain.')
    } finally {
      setVerifying(false)
    }
  }

  async function handleAppendLedgerCorrection(input: {
    eventId: string
    reason: string
    correctedFields: Record<string, unknown>
    evidenceId?: string
  }): Promise<boolean> {
    setError('')
    setNotice('')
    const evidenceRefs = input.evidenceId
      ? [{ kind: 'evidence', id: input.evidenceId, label: input.evidenceId }]
      : []

    if (!live) {
      const corr = {
        id: `lcorr-prev-${Date.now()}`,
        projectId: activeProjectId,
        eventId: input.eventId,
        idempotencyKey: makeIdempotencyKey('lcorr'),
        timestamp: new Date().toISOString(),
        actor: {
          actorId: 'owner',
          actorKind: 'owner' as const,
          displayName: 'Project Owner',
        },
        reason: input.reason,
        correctedFields: input.correctedFields,
        evidenceRefs,
      }
      setTimeline((prev) =>
        prev.map((entry) =>
          entry.event.id === input.eventId
            ? { ...entry, corrections: [...entry.corrections, corr] }
            : entry,
        ),
      )
      setNotice('Preview correction appended without mutating the original event.')
      return true
    }

    setBusy(true)
    try {
      const saved = await client.appendCorrection(
        input.eventId,
        {
          projectId: activeProjectId,
          idempotencyKey: makeIdempotencyKey('lcorr'),
          reason: input.reason,
          correctedFields: input.correctedFields,
          evidenceRefs,
        },
        new AbortController().signal,
      )
      setTimeline((prev) =>
        prev.map((entry) =>
          entry.event.id === input.eventId
            ? { ...entry, corrections: [...entry.corrections, saved] }
            : entry,
        ),
      )
      setNotice('Append-only correction recorded.')
      return true
    } catch (err) {
      handleMutationError(err, 'Failed to record ledger correction.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmitControl(input: {
    kind: GovernanceControlKind
    targetKind: GovernanceControlTargetKind
    targetId: string
    scope: string
    impact: string
    rationale: string
  }): Promise<boolean> {
    setError('')
    setNotice('')
    if (!live) {
      const record: GovernanceControlRecord = {
        id: `ctrl-prev-${Date.now()}`,
        projectId: activeProjectId,
        ...input,
        verificationStatus: 'verified',
        status: 'applied',
        actor: {
          actorId: 'owner',
          actorKind: 'owner',
          displayName: 'Project Owner',
        },
        correlationId: null,
        ledgerEventId: timeline[timeline.length - 1]?.event.id ?? null,
        createdAt: new Date().toISOString(),
      }
      setControls((prev) => [record, ...prev])
      setNotice(`Preview control action "${input.kind}" recorded.`)
      return true
    }
    setBusy(true)
    try {
      await client.submitControl(
        {
          projectId: activeProjectId,
          ...input,
          idempotencyKey: makeIdempotencyKey('ctrl'),
        },
        new AbortController().signal,
      )
      setNotice(`Control action "${input.kind}" recorded and audited.`)
      await loadLive()
      return true
    } catch (err) {
      handleMutationError(err, 'Failed to record control action.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function handleExport(format: GovernanceExportFormat) {
    setError('')
    setNotice('')
    setExportingFormat(format)
    try {
      if (!live) {
        if (format === 'pdf') {
          setNotice(
            'PDF 1.4 generation runs on the live server exporter. Switch to Live mode to download a server-signed PDF.',
          )
          return
        }
        const content =
          format === 'md'
            ? buildFixtureMarkdown(activeProjectId, timeline, verification)
            : buildFixtureHtml(activeProjectId, timeline, verification)
        const mime = format === 'md' ? 'text/markdown' : 'text/html'
        const fileName = `watchhouse-${activeProjectId}-preview.${format}`
        const blob = new Blob([content], { type: `${mime};charset=utf-8` })
        triggerDownload(blob, fileName)
        setExportsList((prev) => [
          {
            exportId: `exp-prev-${Date.now()}`,
            projectId: activeProjectId,
            format,
            mimeType: mime,
            fileName,
            byteLength: blob.size,
            sha256: 'preview-client-export',
            includedEventCount: timeline.length,
            includedEvaluationCount: evaluations.length,
            redacted: true,
            generatedBy: {
              actorId: 'owner',
              actorKind: 'owner',
              displayName: 'Project Owner',
            },
            generatedAt: new Date().toISOString(),
            ledgerEventId: timeline[timeline.length - 1]?.event.id ?? 'preview',
          },
          ...prev,
        ])
        setNotice(`Downloaded preview ${format.toUpperCase()} report (${fileName}).`)
        return
      }

      const downloaded = await client.exportReport(
        activeProjectId,
        format,
        new AbortController().signal,
      )
      triggerDownload(downloaded.blob, downloaded.fileName)
      if (downloaded.exportId && downloaded.sha256 && downloaded.ledgerEventId) {
        const mimeType: GovernanceExportReceipt['mimeType'] =
          format === 'pdf'
            ? 'application/pdf'
            : format === 'html'
              ? 'text/html'
              : 'text/markdown'
        setExportsList((prev) => [
          {
            exportId: downloaded.exportId!,
            projectId: activeProjectId,
            format,
            mimeType,
            fileName: downloaded.fileName,
            byteLength: downloaded.byteLength,
            sha256: downloaded.sha256!,
            includedEventCount: timeline.length,
            includedEvaluationCount: evaluations.length,
            redacted: true,
            generatedBy: { actorId: 'owner', actorKind: 'owner' },
            generatedAt: new Date().toISOString(),
            ledgerEventId: downloaded.ledgerEventId!,
          },
          ...prev,
        ])
      }
      setNotice(
        `Exported ${downloaded.fileName} (${downloaded.byteLength} bytes). Export recorded in audit ledger.`,
      )
      await loadLive()
    } catch (err) {
      handleMutationError(err, `Failed to export ${format.toUpperCase()} report.`)
    } finally {
      setExportingFormat(null)
    }
  }

  async function handleIssueGrant(input: {
    label: string
    scopes: ViewerGrantScope[]
    expiresAt: string | null
  }): Promise<boolean> {
    setError('')
    setNotice('')
    if (!live) {
      const token = `whv_preview_${makeIdempotencyKey('tok').replaceAll('-', '').slice(0, 24)}`
      const grant: ViewerGrant = {
        id: `grant-prev-${Date.now()}`,
        projectId: activeProjectId,
        label: input.label,
        tokenPrefix: token.slice(0, 14),
        scopes: input.scopes,
        status: 'active',
        issuedBy: 'owner',
        issuedAt: new Date().toISOString(),
        expiresAt: input.expiresAt,
        revokedAt: null,
        revokedBy: null,
        revokeReason: null,
        lastUsedAt: null,
      }
      setGrants((prev) => [grant, ...prev])
      setIssuedToken({ grant, token, ledgerEventId: 'preview-grant-evt' })
      setNotice('Preview viewer grant issued — token displayed once above.')
      return true
    }

    setBusy(true)
    try {
      const issued = await client.issueGrant(
        {
          projectId: activeProjectId,
          label: input.label,
          scopes: input.scopes,
          expiresAt: input.expiresAt,
          idempotencyKey: makeIdempotencyKey('grant'),
        },
        new AbortController().signal,
      )
      setIssuedToken(issued)
      setGrants((prev) => [issued.grant, ...prev])
      setNotice('Viewer grant issued and audited. Copy the token now.')
      return true
    } catch (err) {
      handleMutationError(err, 'Failed to issue viewer grant.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function handleRevokeGrant(input: {
    grantId: string
    reason: string
  }): Promise<boolean> {
    setError('')
    setNotice('')
    if (!live) {
      setGrants((prev) =>
        prev.map((g) =>
          g.id === input.grantId
            ? {
                ...g,
                status: 'revoked',
                revokedAt: new Date().toISOString(),
                revokedBy: 'owner',
                revokeReason: input.reason,
              }
            : g,
        ),
      )
      setNotice('Preview viewer grant revoked immediately.')
      return true
    }

    setBusy(true)
    try {
      await client.revokeGrant(
        input.grantId,
        { reason: input.reason, idempotencyKey: makeIdempotencyKey('revoke') },
        new AbortController().signal,
        activeProjectId,
      )
      setNotice('Viewer grant revoked immediately and audited.')
      await loadLive()
      return true
    } catch (err) {
      handleMutationError(err, 'Failed to revoke viewer grant.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveRetention(retentionDays: number): Promise<boolean> {
    setError('')
    setNotice('')
    if (!live) {
      setRetention((prev) => ({
        projectId: activeProjectId,
        retentionDays,
        updatedBy: 'owner',
        updatedAt: new Date().toISOString(),
        lastPrunedAt: prev?.lastPrunedAt ?? null,
        tombstonedEventCount: prev?.tombstonedEventCount ?? 0,
      }))
      setNotice(`Preview retention policy updated to ${retentionDays} days.`)
      return true
    }
    setBusy(true)
    try {
      const res = await client.updateRetention(
        { projectId: activeProjectId, retentionDays, runSweep: false },
        new AbortController().signal,
      )
      if (res.retention) setRetention(res.retention)
      setNotice(`Retention policy saved (${retentionDays} days).`)
      return true
    } catch (err) {
      handleMutationError(err, 'Failed to update retention policy.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function handleApplyRetention(retentionDays: number): Promise<boolean> {
    setError('')
    setNotice('')
    if (!live) {
      const nowIso = new Date().toISOString()
      const cutoffMs = Date.now() - retentionDays * 86_400_000
      let newlyTombstoned = 0
      const nextTimeline = timeline.map((entry) => {
        if (
          !entry.event.isTombstoned &&
          Date.parse(entry.event.timestamp) < cutoffMs
        ) {
          newlyTombstoned += 1
          return {
            ...entry,
            event: {
              ...entry.event,
              isTombstoned: true,
              tombstonedAt: nowIso,
              payload: null,
              statedRationale: null,
              gap: {
                code: 'retention_tombstone' as const,
                field: 'payload',
                message: `Payload redacted under ${retentionDays}-day retention policy; hash chain metadata preserved.`,
              },
            },
          }
        }
        return entry
      })
      setTimeline(nextTimeline)
      setLastSweep({
        projectId: activeProjectId,
        cutoffTimestamp: new Date(cutoffMs).toISOString(),
        tombstonedCount: newlyTombstoned,
        verifiedAfterSweep: true,
        sweptAt: nowIso,
      })
      setRetention((prev) => ({
        projectId: activeProjectId,
        retentionDays,
        updatedBy: 'owner',
        updatedAt: nowIso,
        lastPrunedAt: nowIso,
        tombstonedEventCount:
          (prev?.tombstonedEventCount ?? 0) + newlyTombstoned,
      }))
      setNotice(
        `Preview retention sweep complete (${newlyTombstoned} event${newlyTombstoned === 1 ? '' : 's'} tombstoned; chain intact).`,
      )
      return true
    }
    setBusy(true)
    try {
      const res = await client.updateRetention(
        { projectId: activeProjectId, retentionDays, runSweep: true },
        new AbortController().signal,
      )
      if (res.retention) setRetention(res.retention)
      if (res.sweep) setLastSweep(res.sweep)
      setNotice(
        res.sweep?.verifiedAfterSweep === false
          ? 'Retention tombstoning sweep completed, but chain verification reported an issue. Inspect Chain status.'
          : 'Retention tombstoning sweep completed and verified.',
      )
      await loadLive()
      return true
    } catch (err) {
      handleMutationError(err, 'Failed to apply retention sweep.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function handlePublishRubric(rubricId: string): Promise<boolean> {
    setError('')
    setNotice('')
    if (!live) {
      const nowIso = new Date().toISOString()
      setRubrics((prev) =>
        prev.map((r) =>
          r.id === rubricId
            ? {
                ...r,
                status: 'published',
                approvedBy: 'owner',
                publishedAt: nowIso,
                updatedAt: nowIso,
              }
            : r,
        ),
      )
      setNotice('Preview rubric approved and published.')
      return true
    }
    setBusy(true)
    try {
      await client.publishRubric(
        rubricId,
        { idempotencyKey: makeIdempotencyKey('rubpub') },
        new AbortController().signal,
        activeProjectId,
      )
      setNotice('Rubric approved, published, and audited in ledger.')
      await loadLive()
      return true
    } catch (err) {
      handleMutationError(err, 'Failed to publish rubric.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmitDispute(input: {
    evaluationId: string
    reason: string
    contestedDimensions: EvaluationDimensionKey[]
  }): Promise<boolean> {
    setError('')
    setNotice('')
    if (!live) {
      const disp = {
        id: `disp-prev-${Date.now()}`,
        evaluationId: input.evaluationId,
        projectId: activeProjectId,
        raisedBy: {
          actorId: 'owner',
          actorKind: 'owner' as const,
          displayName: 'Project Owner',
        },
        reason: input.reason,
        contestedDimensions: input.contestedDimensions,
        evidenceRefs: [],
        status: 'open' as const,
        createdAt: new Date().toISOString(),
        resolvedAt: null,
        resolvedBy: null,
        resolutionNote: null,
      }
      setEvaluations((prev) =>
        prev.map((ev) =>
          ev.id === input.evaluationId
            ? { ...ev, disputes: [...ev.disputes, disp] }
            : ev,
        ),
      )
      setNotice('Preview dispute recorded.')
      return true
    }
    setBusy(true)
    try {
      await client.submitDispute(
        input.evaluationId,
        {
          reason: input.reason,
          contestedDimensions: input.contestedDimensions,
          idempotencyKey: makeIdempotencyKey('disp'),
        },
        new AbortController().signal,
        activeProjectId,
      )
      setNotice('Dispute recorded and audited in ledger.')
      await loadLive()
      return true
    } catch (err) {
      handleMutationError(err, 'Failed to submit dispute.')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function handleAppendEvalCorrection(input: {
    evaluationId: string
    dimensionKey: EvaluationDimensionKey
    rawScore: number | null
    status: EvaluationDimensionStatus
    reason: string
  }): Promise<boolean> {
    setError('')
    setNotice('')
    if (!live) {
      setEvaluations((prev) =>
        prev.map((ev) => {
          if (ev.id !== input.evaluationId) return ev
          const prevDim = ev.dimensions.find((d) => d.key === input.dimensionKey)
          const corr = {
            id: `ecorr-prev-${Date.now()}`,
            evaluationId: ev.id,
            projectId: ev.projectId,
            idempotencyKey: makeIdempotencyKey('ecorr'),
            previousTotalScore: ev.normalizedTotalScore,
            correctedTotalScore: ev.normalizedTotalScore,
            previousStatus: ev.status,
            correctedStatus: 'corrected' as const,
            changedDimensions: [
              {
                key: input.dimensionKey,
                previousRawScore: prevDim?.rawScore ?? null,
                correctedRawScore: input.rawScore,
                previousStatus: prevDim?.status ?? 'scored',
                correctedStatus: input.status,
              },
            ],
            reason: input.reason,
            actor: {
              actorId: 'owner',
              actorKind: 'owner' as const,
              displayName: 'Project Owner',
            },
            evidenceRefs: [],
            ledgerEventId: null,
            createdAt: new Date().toISOString(),
          }
          return {
            ...ev,
            status: 'corrected',
            corrections: [...ev.corrections, corr],
          }
        }),
      )
      setNotice('Preview evaluation correction appended (original preserved).')
      return true
    }
    setBusy(true)
    try {
      await client.appendEvalCorrection(
        input.evaluationId,
        {
          reason: input.reason,
          dimensionOverrides: [
            {
              key: input.dimensionKey,
              rawScore: input.rawScore,
              status: input.status,
            },
          ],
          idempotencyKey: makeIdempotencyKey('ecorr'),
        },
        new AbortController().signal,
        activeProjectId,
      )
      setNotice('Attributed evaluation correction recorded and audited.')
      await loadLive()
      return true
    } catch (err) {
      handleMutationError(err, 'Failed to append evaluation correction.')
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel
      back={back}
      title="Governance"
      subtitle={
        <span className="gov-subtitle">
          <span>
            Append-only audit ledger, human controls, viewer grants, retention
            tombstoning, and owner-only evaluations for{' '}
            <strong>{activeProjectId}</strong>.
          </span>
          <span className={'gov-badge ' + (live ? 'ok' : 'info')}>
            {live ? (
              <>
                <Radio aria-hidden="true" /> Live
              </>
            ) : (
              <>
                <FlaskConical aria-hidden="true" /> Fixture preview
              </>
            )}
          </span>
        </span>
      }
      sourceLabel="Governance"
      liveLabel="Live server"
      live={live}
      onLive={onLiveChange}
      scenarios={GOVERNANCE_FIXTURES}
      scenario={scenario}
      onScenario={setScenario}
      actions={
        live && (
          <button
            type="button"
            className="btn gov-btn-compact"
            onClick={() => void loadLive()}
            disabled={loading || busy}
          >
            <RefreshCw aria-hidden="true" />
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        )
      }
    >
      <div className="gov-shell">
        {authRequired && live ? (
          <OwnerAuthPrompt
            title="Owner sign-in required"
            description="Sign in as the local owner to view live governance data, viewer grants, and owner-only evaluations."
            onSignedIn={() => {
              setAuthRequired(false)
              onSignedIn?.()
              void loadLive()
            }}
          />
        ) : (
          <>
            {/* Top summary KPI strip */}
            <div className="gov-kpi-strip" role="region" aria-label="Governance summary">
              <div className="gov-kpi">
                <span className="gov-kpi-label">Ledger events</span>
                <strong>{metrics.totalEvents}</strong>
                <span className="muted">
                  {metrics.highRiskCount} high-risk · {metrics.tombstonedCount}{' '}
                  tombstoned
                </span>
              </div>
              <div className="gov-kpi">
                <span className="gov-kpi-label">Chain status</span>
                <strong
                  className={
                    verification?.valid ? 'gov-text-ok' : 'gov-text-danger'
                  }
                >
                  {verification === null
                    ? 'Pending'
                    : verification.valid
                      ? 'Verified'
                      : 'Broken'}
                </strong>
                <span className="muted">
                  Retention: {retention?.retentionDays ?? DEFAULT_RETENTION_DAYS}d
                </span>
              </div>
              <div className="gov-kpi">
                <span className="gov-kpi-label">Viewer grants</span>
                <strong>{metrics.activeGrants} active</strong>
                <span className="muted">{metrics.revokedGrants} revoked</span>
              </div>
              <div className="gov-kpi">
                <span className="gov-kpi-label">Rubrics</span>
                <strong>
                  {metrics.publishedRubrics} / {rubrics.length}
                </strong>
                <span className="muted">
                  published · {metrics.draftRubrics} draft
                </span>
              </div>
              <div className="gov-kpi">
                <span className="gov-kpi-label">Evaluations</span>
                <strong>{metrics.totalEvaluations}</strong>
                <span className="muted">
                  {metrics.incidentEvalCount} w/ incident ·{' '}
                  {metrics.insufficientEvalCount} withheld
                </span>
              </div>
            </div>

            {error && (
              <div className="gov-alert danger" role="alert">
                <AlertTriangle aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {notice && (
              <div className="gov-alert ok" role="status">
                <CheckCircle2 aria-hidden="true" />
                <span>{notice}</span>
              </div>
            )}

            {/* 4 internal sub-tabs */}
            <nav
              className="gov-subtabs"
              role="tablist"
              aria-label="Governance sections"
            >
              {GOVERNANCE_SUB_TABS.map((tab) => {
                const Icon = SUB_TAB_ICONS[tab.id]
                const selected = subTab === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`gov-tab-${tab.id}`}
                    aria-selected={selected}
                    aria-controls={`gov-panel-${tab.id}`}
                    className={selected ? 'gov-subtab active' : 'gov-subtab'}
                    onClick={() => setSubTab(tab.id)}
                  >
                    <Icon aria-hidden="true" />
                    <span>{tab.label}</span>
                  </button>
                )
              })}
            </nav>

            {loading && timeline.length === 0 ? (
              <div className="gov-empty" role="status">
                <ShieldCheck aria-hidden="true" />
                <p>Loading governance ledger and evaluations…</p>
              </div>
            ) : (
              <div
                id={`gov-panel-${subTab}`}
                role="tabpanel"
                aria-labelledby={`gov-tab-${subTab}`}
              >
                {subTab === 'timeline' && (
                  <TimelineAuditTab
                    entries={timeline}
                    verification={verification}
                    verifying={verifying}
                    busy={busy}
                    onVerifyChain={() => void handleVerifyChain()}
                    onAppendCorrection={handleAppendLedgerCorrection}
                  />
                )}
                {subTab === 'controls' && (
                  <ControlsExportsTab
                    projectId={activeProjectId}
                    controls={controls}
                    exports={exportsList}
                    reviewPolicy={reviewPolicy}
                    busy={busy}
                    exportingFormat={exportingFormat}
                    onSubmitControl={handleSubmitControl}
                    onExport={handleExport}
                  />
                )}
                {subTab === 'access' && (
                  <AccessRetentionTab
                    projectId={activeProjectId}
                    grants={grants}
                    retention={retention}
                    lastSweep={lastSweep}
                    issuedToken={issuedToken}
                    busy={busy}
                    onDismissIssuedToken={() => setIssuedToken(null)}
                    onIssueGrant={handleIssueGrant}
                    onRevokeGrant={handleRevokeGrant}
                    onSaveRetention={handleSaveRetention}
                    onApplyRetention={handleApplyRetention}
                  />
                )}
                {subTab === 'evaluations' && (
                  <EvaluationsRubricsTab
                    rubrics={rubrics}
                    evaluations={evaluations}
                    busy={busy}
                    onPublishRubric={handlePublishRubric}
                    onSubmitDispute={handleSubmitDispute}
                    onAppendCorrection={handleAppendEvalCorrection}
                  />
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Panel>
  )
}
