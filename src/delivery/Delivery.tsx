import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Eye,
  GitMerge,
  GitPullRequest,
  Layers,
  LockKeyhole,
  Plus,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import type {
  DeliveryReceipt,
  DeliverySnapshot,
  DeliveryTraceRecord,
  PullRequestCandidate,
  ReviewVerdict,
} from '../../contracts/delivery-v1.ts'
import { Panel } from '../memory/Panel.tsx'
import { createDeliveryClient, DeliveryApiError } from './client.ts'
import './delivery.css'
import {
  DELIVERY_FIXTURES,
  loadDeliveryFixture,
  type DeliveryFixtureName,
} from './preview.ts'
import {
  checkStatusLabels,
  deliveryStageLabels,
  filterDeliveryTraces,
  ineligibleVerdictFlags,
  isVerdictStale,
  mergeQueueStatusLabels,
  prKindLabels,
  receiptKindLabels,
  REVIEW_ROLES,
  traceTimelineSteps,
  verdictMismatchFields,
} from './validation.ts'

const CUSTOM_PROJECT_OPTION = '__custom__'

function makeIdempotencyKey(): string {
  return crypto.randomUUID()
}

type DeliveryClient = ReturnType<typeof createDeliveryClient>

type CandidateFeedback = {
  kind: 'error' | 'success'
  message: string
}

type MutationRunner = (
  operation: (signal: AbortSignal) => Promise<void>,
  options?: {
    notice?: string
    nextProjectId?: string
    selectChangeId?: string
    onError?: (message: string) => void
  },
) => Promise<boolean>

type ProjectOption = DeliverySnapshot['projects'][number]

function NewTraceForm({
  client,
  projects,
  defaultProjectId,
  busy,
  runMutation,
}: {
  client: DeliveryClient
  projects: ProjectOption[]
  defaultProjectId: string
  busy: boolean
  runMutation: MutationRunner
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const initialSelection =
    projects.length > 0
      ? projects.some((p) => p.id === defaultProjectId)
        ? defaultProjectId
        : projects[0].id
      : CUSTOM_PROJECT_OPTION

  const [projectChoice, setProjectChoice] = useState(initialSelection)
  const [customProjectId, setCustomProjectId] = useState('')
  const [projectName, setProjectName] = useState('')
  const [changeId, setChangeId] = useState('')
  const [title, setTitle] = useState('')
  const [decisionId, setDecisionId] = useState('')
  const [parentIssueId, setParentIssueId] = useState('')
  const [riskTier, setRiskTier] = useState<'low' | 'medium' | 'high'>('low')
  const [autonomyLevel, setAutonomyLevel] = useState<0 | 1 | 2 | 3 | 4>(3)
  const [implementationPrsTotal, setImplementationPrsTotal] = useState('1')
  const [specApproved, setSpecApproved] = useState(false)
  const [approvedSpecDigest, setApprovedSpecDigest] = useState('')
  const [shadowComparisonMode, setShadowComparisonMode] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (projects.length === 0) return
    if (projectChoice === CUSTOM_PROJECT_OPTION) return
    if (!projects.some((p) => p.id === projectChoice)) {
      setProjectChoice(
        projects.some((p) => p.id === defaultProjectId)
          ? defaultProjectId
          : projects[0].id,
      )
    }
  }, [projects, defaultProjectId, projectChoice])

  const useCustomProject =
    projects.length === 0 || projectChoice === CUSTOM_PROJECT_OPTION
  const selectedProject = !useCustomProject
    ? projects.find((p) => p.id === projectChoice)
    : undefined

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    setFormError(null)

    const trimmedProjectId = (
      useCustomProject ? customProjectId : projectChoice
    ).trim()
    const trimmedProjectName = projectName.trim()
    const trimmedChangeId = changeId.trim()
    const trimmedTitle = title.trim()
    const trimmedDecisionId = decisionId.trim()
    const trimmedParentIssueId = parentIssueId.trim()
    const trimmedDigest = approvedSpecDigest.trim()
    const parsedImplTotal = Number(implementationPrsTotal)

    if (!trimmedProjectId || trimmedProjectId.length > 120) {
      setFormError('Project ID must be between 1 and 120 characters.')
      return
    }
    if (trimmedProjectName.length > 120) {
      setFormError('Project name must be at most 120 characters.')
      return
    }
    if (!trimmedChangeId || trimmedChangeId.length > 120) {
      setFormError('Change ID must be between 1 and 120 characters.')
      return
    }
    if (!trimmedTitle || trimmedTitle.length > 240) {
      setFormError('Title must be between 1 and 240 characters.')
      return
    }
    if (!trimmedDecisionId || trimmedDecisionId.length > 120) {
      setFormError('Decision ID must be between 1 and 120 characters.')
      return
    }
    if (!trimmedParentIssueId || trimmedParentIssueId.length > 120) {
      setFormError('Parent issue ID must be between 1 and 120 characters.')
      return
    }
    if (
      !Number.isInteger(parsedImplTotal) ||
      parsedImplTotal < 0 ||
      parsedImplTotal > 100
    ) {
      setFormError(
        'Implementation PRs total must be an integer between 0 and 100.',
      )
      return
    }
    if (specApproved && (!trimmedDigest || trimmedDigest.length > 200)) {
      setFormError(
        'Approved spec digest (1–200 characters) is required when Spec approved is checked.',
      )
      return
    }

    const payload: Record<string, unknown> = {
      changeId: trimmedChangeId,
      projectId: trimmedProjectId,
      title: trimmedTitle,
      decisionId: trimmedDecisionId,
      parentIssueId: trimmedParentIssueId,
      riskTier,
      autonomyLevel,
      specApproved,
      approvedSpecDigest: specApproved ? trimmedDigest : null,
      implementationPrsTotal: parsedImplTotal,
      shadowComparisonMode,
      idempotencyKey: makeIdempotencyKey(),
    }
    const resolvedName =
      trimmedProjectName || selectedProject?.name || undefined
    if (resolvedName) {
      payload.projectName = resolvedName
    }

    const ok = await runMutation(
      async (signal) => {
        await client.createTrace(payload, signal)
      },
      {
        notice: `Created delivery trace ${trimmedChangeId}.`,
        selectChangeId: trimmedChangeId,
        nextProjectId:
          defaultProjectId && defaultProjectId !== trimmedProjectId
            ? ''
            : defaultProjectId,
        onError: setFormError,
      },
    )
    if (ok) {
      setChangeId('')
      setTitle('')
      setDecisionId('')
      setParentIssueId('')
      setProjectName('')
      setRiskTier('low')
      setAutonomyLevel(3)
      setImplementationPrsTotal('1')
      setSpecApproved(false)
      setApprovedSpecDigest('')
      setShadowComparisonMode(false)
      if (useCustomProject) setCustomProjectId('')
      if (detailsRef.current) detailsRef.current.open = false
    }
  }

  return (
    <details ref={detailsRef} className="delivery-details">
      <summary>
        <Plus aria-hidden="true" />
        <span>New delivery trace</span>
        <ChevronRight className="delivery-summary-chevron" aria-hidden="true" />
      </summary>
      <form className="delivery-form" onSubmit={(e) => void handleSubmit(e)}>
        {formError && (
          <div className="delivery-banner delivery-banner-danger" role="alert">
            <AlertOctagon aria-hidden="true" />
            <div>
              <strong>Could not create delivery trace</strong>
              <p>{formError}</p>
            </div>
          </div>
        )}
        <div className="delivery-form-grid">
          {projects.length > 0 && (
            <label className="delivery-field">
              <span>Project</span>
              <select
                value={projectChoice}
                disabled={busy}
                onChange={(e) => setProjectChoice(e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.id})
                  </option>
                ))}
                <option value={CUSTOM_PROJECT_OPTION}>
                  Other project ID…
                </option>
              </select>
            </label>
          )}
          {useCustomProject && (
            <label className="delivery-field">
              <span>Project ID *</span>
              <input
                type="text"
                required
                maxLength={120}
                disabled={busy}
                value={customProjectId}
                onChange={(e) => setCustomProjectId(e.target.value)}
                placeholder="e.g. atlas"
              />
            </label>
          )}
          <label className="delivery-field">
            <span>Project name (optional)</span>
            <input
              type="text"
              maxLength={120}
              disabled={busy}
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder={selectedProject?.name ?? 'Defaults to registry name'}
            />
          </label>
          <label className="delivery-field">
            <span>Change ID *</span>
            <input
              type="text"
              required
              maxLength={120}
              disabled={busy}
              value={changeId}
              onChange={(e) => setChangeId(e.target.value)}
              placeholder="e.g. add-audit-export"
            />
          </label>
          <label className="delivery-field delivery-field-wide">
            <span>Title *</span>
            <input
              type="text"
              required
              maxLength={240}
              disabled={busy}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Describe the governed change"
            />
          </label>
          <label className="delivery-field">
            <span>Decision ID *</span>
            <input
              type="text"
              required
              maxLength={120}
              disabled={busy}
              value={decisionId}
              onChange={(e) => setDecisionId(e.target.value)}
              placeholder="e.g. dec-1042"
            />
          </label>
          <label className="delivery-field">
            <span>Parent issue ID *</span>
            <input
              type="text"
              required
              maxLength={120}
              disabled={busy}
              value={parentIssueId}
              onChange={(e) => setParentIssueId(e.target.value)}
              placeholder="e.g. ISS-42"
            />
          </label>
          <label className="delivery-field">
            <span>Risk tier</span>
            <select
              value={riskTier}
              disabled={busy}
              onChange={(e) =>
                setRiskTier(e.target.value as 'low' | 'medium' | 'high')
              }
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </label>
          <label className="delivery-field">
            <span>Autonomy level</span>
            <select
              value={autonomyLevel}
              disabled={busy}
              onChange={(e) =>
                setAutonomyLevel(Number(e.target.value) as 0 | 1 | 2 | 3 | 4)
              }
            >
              <option value={0}>L0</option>
              <option value={1}>L1</option>
              <option value={2}>L2</option>
              <option value={3}>L3</option>
              <option value={4}>L4</option>
            </select>
          </label>
          <label className="delivery-field">
            <span>Implementation PRs total</span>
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              required
              disabled={busy}
              value={implementationPrsTotal}
              onChange={(e) => setImplementationPrsTotal(e.target.value)}
            />
          </label>
          <label className="delivery-field">
            <span>
              Approved spec digest{specApproved ? ' *' : ' (if approved)'}
            </span>
            <input
              type="text"
              maxLength={200}
              required={specApproved}
              disabled={busy || !specApproved}
              value={approvedSpecDigest}
              onChange={(e) => setApprovedSpecDigest(e.target.value)}
              placeholder="sha256:spec-v1"
            />
          </label>
        </div>
        <div className="delivery-check-row">
          <label className="delivery-check">
            <input
              type="checkbox"
              checked={specApproved}
              disabled={busy}
              onChange={(e) => setSpecApproved(e.target.checked)}
            />
            <span>Spec already approved (G1 merged)</span>
          </label>
          <label className="delivery-check">
            <input
              type="checkbox"
              checked={shadowComparisonMode}
              disabled={busy}
              onChange={(e) => setShadowComparisonMode(e.target.checked)}
            />
            <span>Shadow comparison mode</span>
          </label>
        </div>
        <div className="delivery-form-actions">
          <button type="submit" className="btn primary" disabled={busy}>
            <Plus aria-hidden="true" />
            Create trace
          </button>
        </div>
      </form>
    </details>
  )
}

function RegisterPrForm({
  client,
  trace,
  busy,
  runMutation,
}: {
  client: DeliveryClient
  trace: DeliveryTraceRecord
  busy: boolean
  runMutation: MutationRunner
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const defaultKind: PullRequestCandidate['kind'] = trace.specApproved
    ? 'implementation'
    : 'spec'

  const [prId, setPrId] = useState('')
  const [kind, setKind] = useState<PullRequestCandidate['kind']>(defaultKind)
  const [title, setTitle] = useState('')
  const [headSha, setHeadSha] = useState('')
  const [baseSha, setBaseSha] = useState('')
  const [specDigest, setSpecDigest] = useState(trace.approvedSpecDigest ?? '')
  const [policyVersion, setPolicyVersion] = useState('v1')
  const [ciPassed, setCiPassed] = useState(false)
  const [ownerDecisionSatisfied, setOwnerDecisionSatisfied] = useState(true)
  const [nonFunctionalLowRisk, setNonFunctionalLowRisk] = useState(
    trace.riskTier === 'low',
  )
  const [formError, setFormError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    setFormError(null)

    const trimmedPrId = prId.trim()
    const trimmedTitle = title.trim()
    const trimmedHeadSha = headSha.trim()
    const trimmedBaseSha = baseSha.trim()
    const trimmedDigest = specDigest.trim()
    const trimmedPolicy = policyVersion.trim()

    if (!trimmedPrId || trimmedPrId.length > 120) {
      setFormError('PR ID must be between 1 and 120 characters.')
      return
    }
    if (!trimmedTitle || trimmedTitle.length > 240) {
      setFormError('Title must be between 1 and 240 characters.')
      return
    }
    if (!trimmedHeadSha || trimmedHeadSha.length > 120) {
      setFormError('Head SHA must be between 1 and 120 characters.')
      return
    }
    if (!trimmedBaseSha || trimmedBaseSha.length > 120) {
      setFormError('Base SHA must be between 1 and 120 characters.')
      return
    }
    if (!trimmedDigest || trimmedDigest.length > 200) {
      setFormError('Spec digest must be between 1 and 200 characters.')
      return
    }
    if (!trimmedPolicy || trimmedPolicy.length > 60) {
      setFormError('Policy version must be between 1 and 60 characters.')
      return
    }

    const payload: Record<string, unknown> = {
      prId: trimmedPrId,
      changeId: trace.changeId,
      projectId: trace.projectId,
      kind,
      title: trimmedTitle,
      headSha: trimmedHeadSha,
      baseSha: trimmedBaseSha,
      specDigest: trimmedDigest,
      policyVersion: trimmedPolicy,
      ciPassed,
      ownerDecisionSatisfied,
      idempotencyKey: makeIdempotencyKey(),
    }
    if (kind === 'fast_path') {
      payload.nonFunctionalLowRisk = nonFunctionalLowRisk
    }

    const ok = await runMutation(
      async (signal) => {
        await client.registerPr(payload, signal)
      },
      {
        notice: `Registered PR candidate ${trimmedPrId} on ${trace.changeId}.`,
        selectChangeId: trace.changeId,
        onError: setFormError,
      },
    )
    if (ok) {
      setPrId('')
      setTitle('')
      setHeadSha('')
      setBaseSha('')
      setSpecDigest(trace.approvedSpecDigest ?? '')
      setPolicyVersion('v1')
      setCiPassed(false)
      setOwnerDecisionSatisfied(true)
      setNonFunctionalLowRisk(trace.riskTier === 'low')
      if (detailsRef.current) detailsRef.current.open = false
    }
  }

  return (
    <details
      ref={detailsRef}
      className="delivery-details delivery-details-nested"
    >
      <summary>
        <GitPullRequest aria-hidden="true" />
        <span>Register PR candidate</span>
        <ChevronRight className="delivery-summary-chevron" aria-hidden="true" />
      </summary>
      <form className="delivery-form" onSubmit={(e) => void handleSubmit(e)}>
        {formError && (
          <div className="delivery-banner delivery-banner-danger" role="alert">
            <AlertOctagon aria-hidden="true" />
            <div>
              <strong>Could not register PR candidate</strong>
              <p>{formError}</p>
            </div>
          </div>
        )}
        {!trace.specApproved && kind === 'implementation' && (
          <p className="delivery-hint delivery-hint-warn">
            Spec-first gate: backend rejects implementation PRs until the G1
            spec PR is approved and merged.
          </p>
        )}
        {kind === 'fast_path' && trace.riskTier !== 'low' && (
          <p className="delivery-hint delivery-hint-warn">
            Fast-path single approval is only allowed for non-functional
            low-risk changes (current trace risk tier: {trace.riskTier}).
          </p>
        )}
        <div className="delivery-form-grid">
          <label className="delivery-field">
            <span>PR ID *</span>
            <input
              type="text"
              required
              maxLength={120}
              disabled={busy}
              value={prId}
              onChange={(e) => setPrId(e.target.value)}
              placeholder="e.g. PR-108"
            />
          </label>
          <label className="delivery-field">
            <span>Kind *</span>
            <select
              value={kind}
              disabled={busy}
              onChange={(e) =>
                setKind(e.target.value as PullRequestCandidate['kind'])
              }
            >
              <option value="spec">Spec PR (G1)</option>
              <option value="implementation">Implementation PR (G2)</option>
              <option value="fast_path">Fast-path PR</option>
            </select>
          </label>
          <label className="delivery-field delivery-field-wide">
            <span>Title *</span>
            <input
              type="text"
              required
              maxLength={240}
              disabled={busy}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Pull request title"
            />
          </label>
          <label className="delivery-field">
            <span>Head SHA *</span>
            <input
              type="text"
              required
              maxLength={120}
              disabled={busy}
              value={headSha}
              onChange={(e) => setHeadSha(e.target.value)}
              placeholder="e.g. a1b2c3d"
            />
          </label>
          <label className="delivery-field">
            <span>Base SHA *</span>
            <input
              type="text"
              required
              maxLength={120}
              disabled={busy}
              value={baseSha}
              onChange={(e) => setBaseSha(e.target.value)}
              placeholder="e.g. 9f8e7d6"
            />
          </label>
          <label className="delivery-field">
            <span>Spec digest *</span>
            <input
              type="text"
              required
              maxLength={200}
              disabled={busy}
              value={specDigest}
              onChange={(e) => setSpecDigest(e.target.value)}
              placeholder={trace.approvedSpecDigest ?? 'sha256:spec-v1'}
            />
          </label>
          <label className="delivery-field">
            <span>Policy version *</span>
            <input
              type="text"
              required
              maxLength={60}
              disabled={busy}
              value={policyVersion}
              onChange={(e) => setPolicyVersion(e.target.value)}
              placeholder="v1"
            />
          </label>
        </div>
        <div className="delivery-check-row">
          <label className="delivery-check">
            <input
              type="checkbox"
              checked={ciPassed}
              disabled={busy}
              onChange={(e) => setCiPassed(e.target.checked)}
            />
            <span>CI passed</span>
          </label>
          <label className="delivery-check">
            <input
              type="checkbox"
              checked={ownerDecisionSatisfied}
              disabled={busy}
              onChange={(e) => setOwnerDecisionSatisfied(e.target.checked)}
            />
            <span>Owner decision satisfied</span>
          </label>
          {kind === 'fast_path' && (
            <label className="delivery-check">
              <input
                type="checkbox"
                checked={nonFunctionalLowRisk}
                disabled={busy}
                onChange={(e) => setNonFunctionalLowRisk(e.target.checked)}
              />
              <span>Non-functional low-risk</span>
            </label>
          )}
        </div>
        <div className="delivery-form-actions">
          <button type="submit" className="btn primary" disabled={busy}>
            <GitPullRequest aria-hidden="true" />
            Register PR
          </button>
        </div>
      </form>
    </details>
  )
}

function TraceActions({
  client,
  trace,
  busy,
  runMutation,
}: {
  client: DeliveryClient
  trace: DeliveryTraceRecord
  busy: boolean
  runMutation: MutationRunner
}) {
  const [archiveActor, setArchiveActor] = useState<'merge_service' | 'owner'>(
    'merge_service',
  )
  const [archiveSummary, setArchiveSummary] = useState('')
  const [rollbackActor, setRollbackActor] = useState<'owner' | 'merge_service'>(
    'owner',
  )
  const [candidateSha, setCandidateSha] = useState(trace.archiveCommitSha ?? '')
  const [rollbackReason, setRollbackReason] = useState('')

  async function handleArchive(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy || trace.archivedOnce) return
    const payload: Record<string, unknown> = {
      actor: archiveActor,
      idempotencyKey: makeIdempotencyKey(),
    }
    const trimmedSummary = archiveSummary.trim()
    if (trimmedSummary) {
      payload.summary = trimmedSummary
    }
    const ok = await runMutation(
      async (signal) => {
        await client.archiveTrace(trace.changeId, payload, signal)
      },
      {
        notice: `Archived delivery trace ${trace.changeId}.`,
        selectChangeId: trace.changeId,
      },
    )
    if (ok) {
      setArchiveSummary('')
    }
  }

  async function handleRollback(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const payload: Record<string, unknown> = {
      actor: rollbackActor,
      idempotencyKey: makeIdempotencyKey(),
    }
    const trimmedSha = candidateSha.trim()
    const trimmedReason = rollbackReason.trim()
    if (trimmedSha) {
      payload.candidateSha = trimmedSha
    }
    if (trimmedReason) {
      payload.reason = trimmedReason
    }
    const ok = await runMutation(
      async (signal) => {
        await client.rollbackTrace(trace.changeId, payload, signal)
      },
      {
        notice: `Recorded rollback for delivery trace ${trace.changeId}.`,
        selectChangeId: trace.changeId,
      },
    )
    if (ok) {
      setRollbackReason('')
    }
  }

  const readyToArchive =
    trace.specApproved &&
    trace.implementationPrsMerged >= trace.implementationPrsTotal &&
    !trace.archivedOnce

  return (
    <div className="delivery-trace-actions">
      <form
        className="delivery-action-card"
        onSubmit={(e) => void handleArchive(e)}
      >
        <h4>
          <Archive aria-hidden="true" />
          Archive trace
        </h4>
        <p className="delivery-hint">
          {trace.archivedOnce
            ? 'Already archived once (idempotent final commit recorded).'
            : readyToArchive
              ? 'Ready for single final archive commit.'
              : `Requires approved spec and all implementation PRs merged (${trace.implementationPrsMerged}/${trace.implementationPrsTotal}).`}
        </p>
        <label className="delivery-field">
          <span>Actor</span>
          <select
            value={archiveActor}
            disabled={busy || trace.archivedOnce}
            onChange={(e) =>
              setArchiveActor(e.target.value as 'merge_service' | 'owner')
            }
          >
            <option value="merge_service">merge_service</option>
            <option value="owner">owner</option>
          </select>
        </label>
        <label className="delivery-field">
          <span>Summary (optional)</span>
          <input
            type="text"
            maxLength={400}
            disabled={busy || trace.archivedOnce}
            value={archiveSummary}
            onChange={(e) => setArchiveSummary(e.target.value)}
            placeholder="Final archive commit summary"
          />
        </label>
        <div className="delivery-form-actions">
          <button
            type="submit"
            className="btn delivery-btn-compact"
            disabled={busy || trace.archivedOnce}
          >
            <Archive aria-hidden="true" />
            {trace.archivedOnce ? 'Archived' : 'Archive trace'}
          </button>
        </div>
      </form>

      <form
        className="delivery-action-card delivery-action-card-danger"
        onSubmit={(e) => void handleRollback(e)}
      >
        <h4>
          <RotateCcw aria-hidden="true" />
          Rollback trace
        </h4>
        <p className="delivery-hint">
          Records a rollback receipt and transitions this trace to rolled back.
        </p>
        <label className="delivery-field">
          <span>Actor</span>
          <select
            value={rollbackActor}
            disabled={busy}
            onChange={(e) =>
              setRollbackActor(e.target.value as 'owner' | 'merge_service')
            }
          >
            <option value="owner">owner</option>
            <option value="merge_service">merge_service</option>
          </select>
        </label>
        <label className="delivery-field">
          <span>Candidate SHA (optional)</span>
          <input
            type="text"
            maxLength={120}
            disabled={busy}
            value={candidateSha}
            onChange={(e) => setCandidateSha(e.target.value)}
            placeholder={trace.archiveCommitSha ?? `head-${trace.changeId}`}
          />
        </label>
        <label className="delivery-field">
          <span>Reason (optional)</span>
          <input
            type="text"
            maxLength={400}
            disabled={busy}
            value={rollbackReason}
            onChange={(e) => setRollbackReason(e.target.value)}
            placeholder="Why this change is being rolled back"
          />
        </label>
        <div className="delivery-form-actions">
          <button
            type="submit"
            className="btn delivery-btn-compact delivery-btn-danger"
            disabled={busy}
          >
            <RotateCcw aria-hidden="true" />
            Rollback
          </button>
        </div>
      </form>
    </div>
  )
}

const utcFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})

function Timestamp({ at }: { at: string }) {
  return <time dateTime={at}>{utcFormat.format(Date.parse(at))} UTC</time>
}

function PeerReviewBadge({
  status,
}: {
  status: PullRequestCandidate['peerReviewCheck']
}) {
  const Icon =
    status === 'passed'
      ? ShieldCheck
      : status === 'failed'
        ? ShieldAlert
        : Clock3
  return (
    <span className={`delivery-badge delivery-check-${status}`}>
      <Icon aria-hidden="true" />
      <code>dam/peer-review</code> · {checkStatusLabels[status]}
    </span>
  )
}

function VerdictRow({
  candidate,
  verdict,
}: {
  candidate: PullRequestCandidate
  verdict: ReviewVerdict
}) {
  const stale = isVerdictStale(candidate, verdict)
  const mismatches = verdictMismatchFields(candidate, verdict)
  const flags = ineligibleVerdictFlags(candidate, verdict)
  const invalid = !verdict.eligible || stale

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
          <strong>{verdict.reviewerId}</strong>
          <span className="delivery-role">{verdict.role}</span>
          <span
            className={`delivery-badge delivery-vote-${verdict.verdict}`}
          >
            {verdict.verdict === 'approve'
              ? 'Approve'
              : verdict.verdict === 'veto'
                ? 'Security veto'
                : 'Request changes'}
          </span>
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
        <div className="delivery-line delivery-flags" aria-label="Ineligibility flags">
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
          <strong>Revision mismatch ({mismatches.join(', ')}):</strong>{' '}
          verdict recorded on <code className="delivery-mono">{verdict.headSha}</code>{' '}
          / <code className="delivery-mono">{verdict.specDigest}</code>, current PR is{' '}
          <code className="delivery-mono">{candidate.headSha}</code> /{' '}
          <code className="delivery-mono">{candidate.specDigest}</code>.
        </p>
      )}

      <div className="delivery-line spread delivery-verdict-foot">
        <span className="muted">Scope: {verdict.scopeChecked}</span>
        <small className="muted">
          <Timestamp at={verdict.recordedAt} />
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

function RecordVerdictForm({
  candidate,
  client,
  busy,
  runMutation,
  onFeedback,
}: {
  candidate: PullRequestCandidate
  client: DeliveryClient
  busy: boolean
  runMutation: MutationRunner
  onFeedback: (feedback: CandidateFeedback | null) => void
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const idempotencyRef = useRef<{ signature: string; key: string } | null>(null)
  const [reviewerId, setReviewerId] = useState('')
  const [role, setRole] = useState<ReviewVerdict['role']>('qa')
  const [verdict, setVerdict] = useState<ReviewVerdict['verdict']>('approve')
  const [isIndependent, setIsIndependent] = useState(true)
  const [isShadow, setIsShadow] = useState(false)
  const [isContributorOrAlias, setIsContributorOrAlias] = useState(false)
  const [scopeChecked, setScopeChecked] = useState('')
  const [omissionsText, setOmissionsText] = useState('')

  function idempotencyKeyFor(payloadWithoutKey: Record<string, unknown>): string {
    const signature = JSON.stringify(payloadWithoutKey)
    if (idempotencyRef.current?.signature === signature) {
      return idempotencyRef.current.key
    }
    const key = makeIdempotencyKey()
    idempotencyRef.current = { signature, key }
    return key
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    onFeedback(null)

    const trimmedReviewerId = reviewerId.trim()
    const trimmedScope = scopeChecked.trim()
    const omissions = omissionsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)

    if (!trimmedReviewerId || trimmedReviewerId.length > 120) {
      onFeedback({
        kind: 'error',
        message: 'Reviewer ID must be between 1 and 120 characters.',
      })
      return
    }
    if (!trimmedScope || trimmedScope.length > 400) {
      onFeedback({
        kind: 'error',
        message: 'Scope checked must be between 1 and 400 characters.',
      })
      return
    }

    const basePayload: Record<string, unknown> = {
      reviewerId: trimmedReviewerId,
      role,
      verdict,
      isIndependent,
      isShadow,
      isContributorOrAlias,
      headSha: candidate.headSha,
      baseSha: candidate.baseSha,
      specDigest: candidate.specDigest,
      policyVersion: candidate.policyVersion,
      scopeChecked: trimmedScope,
      omissions,
    }
    const payload: Record<string, unknown> = {
      ...basePayload,
      idempotencyKey: idempotencyKeyFor(basePayload),
    }

    const ok = await runMutation(
      async (signal) => {
        await client.recordVerdict(candidate.prId, payload, signal)
      },
      {
        selectChangeId: candidate.changeId,
        onError: (message) => onFeedback({ kind: 'error', message }),
      },
    )
    if (ok) {
      idempotencyRef.current = null
      setReviewerId('')
      setRole('qa')
      setVerdict('approve')
      setIsIndependent(true)
      setIsShadow(false)
      setIsContributorOrAlias(false)
      setScopeChecked('')
      setOmissionsText('')
      if (detailsRef.current) detailsRef.current.open = false
      onFeedback({
        kind: 'success',
        message: 'Verdict recorded · dam/peer-review updated',
      })
    }
  }

  return (
    <details
      ref={detailsRef}
      className="delivery-details delivery-details-nested delivery-verdict-form"
    >
      <summary>
        <ShieldCheck aria-hidden="true" />
        <span>Record review verdict</span>
        <ChevronRight className="delivery-summary-chevron" aria-hidden="true" />
      </summary>
      <form className="delivery-form" onSubmit={(e) => void handleSubmit(e)}>
        <p className="delivery-hint">
          Bound to <code className="delivery-mono">{candidate.headSha}</code> ·
          base <code className="delivery-mono">{candidate.baseSha}</code> ·{' '}
          <code className="delivery-mono">{candidate.specDigest}</code> · policy{' '}
          <code className="delivery-mono">{candidate.policyVersion}</code>
        </p>
        <div className="delivery-form-grid">
          <label className="delivery-field">
            <span>Reviewer ID *</span>
            <input
              type="text"
              required
              maxLength={120}
              disabled={busy}
              value={reviewerId}
              onChange={(e) => setReviewerId(e.target.value)}
              placeholder="bob-reviewer"
            />
          </label>
          <label className="delivery-field">
            <span>Role *</span>
            <select
              value={role}
              disabled={busy}
              onChange={(e) =>
                setRole(e.target.value as ReviewVerdict['role'])
              }
            >
              {REVIEW_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
          <label className="delivery-field">
            <span>Verdict *</span>
            <select
              value={verdict}
              disabled={busy}
              onChange={(e) =>
                setVerdict(e.target.value as ReviewVerdict['verdict'])
              }
            >
              <option value="approve">approve</option>
              <option value="request_changes">request_changes</option>
              <option value="veto">veto</option>
            </select>
          </label>
          <label className="delivery-field delivery-field-wide">
            <span>Scope checked *</span>
            <textarea
              required
              maxLength={400}
              disabled={busy}
              value={scopeChecked}
              onChange={(e) => setScopeChecked(e.target.value)}
              placeholder="Describe the files, invariants, and checks verified"
            />
          </label>
          <label className="delivery-field delivery-field-wide">
            <span>Omissions (one per line, optional)</span>
            <textarea
              disabled={busy}
              value={omissionsText}
              onChange={(e) => setOmissionsText(e.target.value)}
              placeholder="List any areas not reviewed, one per line"
            />
          </label>
        </div>
        <div className="delivery-check-row">
          <label className="delivery-check">
            <input
              type="checkbox"
              checked={isIndependent}
              disabled={busy}
              onChange={(e) => setIsIndependent(e.target.checked)}
            />
            <span>Independent reviewer</span>
          </label>
          <label className="delivery-check">
            <input
              type="checkbox"
              checked={isShadow}
              disabled={busy}
              onChange={(e) => setIsShadow(e.target.checked)}
            />
            <span>Shadow reviewer</span>
          </label>
          <label className="delivery-check">
            <input
              type="checkbox"
              checked={isContributorOrAlias}
              disabled={busy}
              onChange={(e) => setIsContributorOrAlias(e.target.checked)}
            />
            <span>Contributor or alias</span>
          </label>
        </div>
        <div className="delivery-form-actions">
          <button
            type="submit"
            className="btn primary delivery-btn-compact"
            disabled={busy}
          >
            <ShieldCheck aria-hidden="true" />
            Submit verdict
          </button>
        </div>
      </form>
    </details>
  )
}

function CandidateCard({
  candidate,
  live,
  client,
  busy,
  feedback,
  onFeedback,
  runMutation,
  onQueueMerge,
}: {
  candidate: PullRequestCandidate
  live: boolean
  client: DeliveryClient
  busy: boolean
  feedback: CandidateFeedback | null
  onFeedback: (feedback: CandidateFeedback | null) => void
  runMutation: MutationRunner
  onQueueMerge?: (candidate: PullRequestCandidate, mergeNow: boolean) => void
}) {
  const hasStaleVerdict = candidate.verdicts.some((v) =>
    isVerdictStale(candidate, v),
  )
  const isStale = candidate.staleReason !== null || hasStaleVerdict

  return (
    <section
      className="delivery-section delivery-candidate"
      aria-labelledby={`pr-title-${candidate.prId}`}
    >
      <div className="delivery-line spread">
        <div className="delivery-line">
          <span className={`delivery-badge delivery-kind-${candidate.kind}`}>
            <GitPullRequest aria-hidden="true" />
            {prKindLabels[candidate.kind]}
          </span>
          <code className="delivery-mono muted">{candidate.prId}</code>
          <span
            className={`delivery-badge delivery-queue-${candidate.mergeQueueStatus}`}
          >
            <GitMerge aria-hidden="true" />
            {mergeQueueStatusLabels[candidate.mergeQueueStatus]}
          </span>
        </div>
        <PeerReviewBadge status={candidate.peerReviewCheck} />
      </div>

      <h3 id={`pr-title-${candidate.prId}`}>{candidate.title}</h3>

      <div className="delivery-line delivery-flags">
        <span
          className={
            'delivery-badge ' +
            (candidate.ciPassed ? 'delivery-badge-good' : 'delivery-badge-danger')
          }
        >
          CI {candidate.ciPassed ? 'passed' : 'failed'}
        </span>
        <span className="delivery-badge delivery-badge-neutral">
          Approvals: {candidate.eligibleApprovalCount}/{candidate.requiredApprovals}
          {candidate.kind === 'fast_path' ? ' (fast path)' : ' distinct'}
        </span>
        <span
          className={
            'delivery-badge ' +
            (candidate.ownerDecisionSatisfied
              ? 'delivery-badge-good'
              : 'delivery-badge-warn')
          }
        >
          Owner decision:{' '}
          {candidate.ownerDecisionSatisfied ? 'Satisfied' : 'Pending'}
        </span>
        {candidate.hasSecurityVeto && (
          <span className="delivery-badge delivery-badge-danger">
            <AlertOctagon aria-hidden="true" />
            Security veto active
          </span>
        )}
      </div>

      <dl className="delivery-meta-grid">
        <div>
          <dt>Head SHA</dt>
          <dd className="delivery-mono">{candidate.headSha}</dd>
        </div>
        <div>
          <dt>Base SHA</dt>
          <dd className="delivery-mono">{candidate.baseSha}</dd>
        </div>
        <div>
          <dt>Spec digest</dt>
          <dd className="delivery-mono">{candidate.specDigest}</dd>
        </div>
        <div>
          <dt>Policy version</dt>
          <dd className="delivery-mono">{candidate.policyVersion}</dd>
        </div>
      </dl>

      {isStale && (
        <div className="delivery-banner delivery-banner-danger" role="alert">
          <AlertTriangle aria-hidden="true" />
          <div>
            <strong>Stale revision — prior approvals invalidated</strong>
            <p>
              {candidate.staleReason ??
                'Candidate revision changed after recorded verdicts. Fresh independent approvals are required.'}
            </p>
          </div>
        </div>
      )}

      {candidate.unresolvedBlockers.length > 0 && (
        <div className="delivery-blockers" role="status">
          <h4>Unresolved blockers</h4>
          <ul>
            {candidate.unresolvedBlockers.map((blocker, idx) => (
              <li key={idx}>{blocker}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="delivery-verdicts-group">
        <div className="delivery-line spread">
          <h4>Review verdicts ({candidate.verdicts.length})</h4>
          <span className="muted">
            Shadow, contributor, alias &amp; stale votes carry zero gate authority
          </span>
        </div>
        {candidate.verdicts.length === 0 ? (
          <p className="delivery-empty">No review verdicts recorded yet.</p>
        ) : (
          <div className="delivery-verdicts-list">
            {candidate.verdicts.map((v) => (
              <VerdictRow key={v.verdictId} candidate={candidate} verdict={v} />
            ))}
          </div>
        )}
        {live && (
          <RecordVerdictForm
            candidate={candidate}
            client={client}
            busy={busy}
            runMutation={runMutation}
            onFeedback={onFeedback}
          />
        )}
      </div>

      {live && feedback && (
        <div
          className={
            'delivery-banner ' +
            (feedback.kind === 'error'
              ? 'delivery-banner-danger'
              : 'delivery-banner-good')
          }
          role={feedback.kind === 'error' ? 'alert' : 'status'}
        >
          {feedback.kind === 'error' ? (
            <AlertOctagon aria-hidden="true" />
          ) : (
            <CheckCircle2 aria-hidden="true" />
          )}
          <div>
            <strong>
              {feedback.kind === 'error'
                ? 'PR action rejected'
                : feedback.message}
            </strong>
            {feedback.kind === 'error' && <p>{feedback.message}</p>}
          </div>
        </div>
      )}

      {live && onQueueMerge && (
        <div className="delivery-candidate-actions">
          <span className="muted">
            {candidate.mergeQueueStatus === 'merged'
              ? candidate.mergedCommitSha
                ? `Merged at ${candidate.mergedCommitSha}`
                : 'Already merged'
              : `Bound to ${candidate.headSha} · ${candidate.specDigest}`}
          </span>
          <div className="delivery-line">
            <button
              type="button"
              className="btn delivery-btn-compact"
              disabled={busy || candidate.mergeQueueStatus === 'merged'}
              onClick={() => onQueueMerge(candidate, false)}
            >
              <GitMerge aria-hidden="true" />
              Queue merge
            </button>
            <button
              type="button"
              className="btn primary delivery-btn-compact"
              disabled={busy || candidate.mergeQueueStatus === 'merged'}
              onClick={() => onQueueMerge(candidate, true)}
            >
              <GitMerge aria-hidden="true" />
              Merge now
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function TraceDetail({
  trace,
  candidates,
  receipts,
  live,
  client,
  busy,
  actionError,
  actionNotice,
  candidateFeedback,
  onCandidateFeedback,
  runMutation,
}: {
  trace: DeliveryTraceRecord
  candidates: PullRequestCandidate[]
  receipts: DeliveryReceipt[]
  live: boolean
  client: DeliveryClient
  busy: boolean
  actionError: string | null
  actionNotice: string | null
  candidateFeedback: Record<string, CandidateFeedback | undefined>
  onCandidateFeedback: (prId: string, feedback: CandidateFeedback | null) => void
  runMutation: MutationRunner
}) {
  const steps = traceTimelineSteps(trace, candidates)
  const multiPrOpen =
    trace.implementationPrsTotal > 1 && trace.parentIssueOpen

  return (
    <article
      className="delivery-detail"
      aria-labelledby={`trace-title-${trace.changeId}`}
    >
      <div className="delivery-detail-head">
        <div className="delivery-line spread">
          <div className="delivery-line">
            <span className="delivery-chip">{trace.projectName}</span>
            <span className={`delivery-badge delivery-stage-${trace.stage}`}>
              {deliveryStageLabels[trace.stage]}
            </span>
            <span className="delivery-badge delivery-badge-neutral">
              Risk: {trace.riskTier}
            </span>
            <span className="delivery-badge delivery-badge-neutral">
              L{trace.autonomyLevel} autonomy
            </span>
          </div>
          <div className="delivery-line">
            {trace.shadowComparisonMode && (
              <span className="delivery-badge delivery-badge-shadow">
                <Eye aria-hidden="true" />
                Shadow comparison mode
              </span>
            )}
            {trace.specDriftDetected && (
              <span className="delivery-badge delivery-badge-danger">
                <AlertTriangle aria-hidden="true" />
                Spec drift detected
              </span>
            )}
          </div>
        </div>

        <h2 id={`trace-title-${trace.changeId}`}>{trace.title}</h2>

        <dl className="delivery-meta-grid">
          <div>
            <dt>Change ID</dt>
            <dd className="delivery-mono">{trace.changeId}</dd>
          </div>
          <div>
            <dt>Decision</dt>
            <dd className="delivery-mono">{trace.decisionId}</dd>
          </div>
          <div>
            <dt>Parent issue</dt>
            <dd>
              <code className="delivery-mono">{trace.parentIssueId}</code> ·{' '}
              {trace.parentIssueOpen ? 'Open' : 'Closed'}
            </dd>
          </div>
          <div>
            <dt>Spec digest</dt>
            <dd className="delivery-mono">
              {trace.approvedSpecDigest ?? 'Unapproved'}
            </dd>
          </div>
          <div>
            <dt>Impl PRs merged</dt>
            <dd>
              {trace.implementationPrsMerged}/{trace.implementationPrsTotal}
            </dd>
          </div>
          <div>
            <dt>Archive commit</dt>
            <dd className="delivery-mono">
              {trace.archivedOnce && trace.archiveCommitSha
                ? `${trace.archiveCommitSha} (once)`
                : 'Not archived'}
            </dd>
          </div>
          <div className="delivery-meta-wide">
            <dt>Linked PRs</dt>
            <dd className="delivery-line">
              {trace.prIds.map((prId) => (
                <code key={prId} className="delivery-mono delivery-pr-chip">
                  {prId}
                </code>
              ))}
            </dd>
          </div>
        </dl>
      </div>

      <section className="delivery-section" aria-label="Delivery trace timeline">
        <div className="delivery-line spread">
          <h3>
            <Layers aria-hidden="true" />
            End-to-end trace timeline
          </h3>
          <span className="muted">
            Updated <Timestamp at={trace.updatedAt} />
          </span>
        </div>
        <ol className="delivery-timeline">
          {steps.map((step) => (
            <li
              key={step.id}
              className={`delivery-step delivery-step-${step.state}`}
            >
              <span className="delivery-step-label">{step.label}</span>
              <span className="delivery-step-detail delivery-mono">
                {step.detail}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {!trace.specApproved && (
        <div className="delivery-banner delivery-banner-warn" role="alert">
          <LockKeyhole aria-hidden="true" />
          <div>
            <strong>Spec-first gate active — G1 spec PR not yet merged</strong>
            <p>
              No implementation PR may start or enter the merge queue until the
              G1 spec PR merges and sets an approved spec digest.
            </p>
          </div>
        </div>
      )}

      {multiPrOpen && (
        <div className="delivery-banner delivery-banner-info" role="status">
          <Archive aria-hidden="true" />
          <div>
            <strong>
              Multi-PR delivery in progress — parent issue stays open
            </strong>
            <p>
              {trace.implementationPrsMerged} of {trace.implementationPrsTotal}{' '}
              implementation PRs merged. Parent issue{' '}
              <code className="delivery-mono">{trace.parentIssueId}</code>{' '}
              remains open until all required implementation PRs merge and the
              single final archive commit lands (<code>archivedOnce: false</code>
              ).
            </p>
          </div>
        </div>
      )}

      {trace.stage === 'rolled_back' && trace.rollbackReceiptId && (
        <div className="delivery-banner delivery-banner-danger" role="alert">
          <RotateCcw aria-hidden="true" />
          <div>
            <strong>Delivery rolled back</strong>
            <p>
              Rollback receipt:{' '}
              <code className="delivery-mono">{trace.rollbackReceiptId}</code>
            </p>
          </div>
        </div>
      )}

      {live && actionError && (
        <div className="delivery-banner delivery-banner-danger" role="alert">
          <AlertOctagon aria-hidden="true" />
          <div>
            <strong>Delivery action rejected</strong>
            <p>{actionError}</p>
          </div>
        </div>
      )}

      {live && actionNotice && (
        <div className="delivery-banner delivery-banner-good" role="status">
          <CheckCircle2 aria-hidden="true" />
          <div>
            <strong>{actionNotice}</strong>
          </div>
        </div>
      )}

      {live && (
        <section className="delivery-section" aria-label="Live delivery actions">
          <div className="delivery-line spread">
            <h3>
              <GitMerge aria-hidden="true" />
              Live delivery actions
            </h3>
            <span className="muted">
              Server-enforced delivery gate invariants
            </span>
          </div>
          <RegisterPrForm
            client={client}
            trace={trace}
            busy={busy}
            runMutation={runMutation}
          />
          <TraceActions
            client={client}
            trace={trace}
            busy={busy}
            runMutation={runMutation}
          />
        </section>
      )}

      {candidates.map((candidate) => (
        <CandidateCard
          key={candidate.prId}
          candidate={candidate}
          live={live}
          client={client}
          busy={busy}
          feedback={candidateFeedback[candidate.prId] ?? null}
          onFeedback={(fb) => onCandidateFeedback(candidate.prId, fb)}
          runMutation={runMutation}
          onQueueMerge={
            live
              ? (cand, mergeNow) => {
                  onCandidateFeedback(cand.prId, null)
                  const payload: Record<string, unknown> = {
                    actor: 'merge_service',
                    mergeNow,
                    headSha: cand.headSha,
                    baseSha: cand.baseSha,
                    specDigest: cand.specDigest,
                    policyVersion: cand.policyVersion,
                    idempotencyKey: makeIdempotencyKey(),
                  }
                  void runMutation(
                    async (signal) => {
                      await client.queueMerge(cand.prId, payload, signal)
                    },
                    {
                      selectChangeId: trace.changeId,
                      onError: (message) =>
                        onCandidateFeedback(cand.prId, {
                          kind: 'error',
                          message,
                        }),
                    },
                  ).then((ok) => {
                    if (ok) {
                      onCandidateFeedback(cand.prId, {
                        kind: 'success',
                        message: mergeNow
                          ? `Merged ${cand.prId} (or recorded shadow verdict if shadow mode is enabled).`
                          : `Queued merge for ${cand.prId}.`,
                      })
                    }
                  })
                }
              : undefined
          }
        />
      ))}

      <section className="delivery-section" aria-label="Delivery receipts">
        <div className="delivery-line spread">
          <h3>
            <ReceiptText aria-hidden="true" />
            Receipts ({receipts.length})
          </h3>
          <span className="muted">
            Trusted merge service &amp; owner audit log
          </span>
        </div>
        {receipts.length === 0 ? (
          <p className="delivery-empty">
            No merge, archive, or rollback receipts recorded yet.
          </p>
        ) : (
          <ul className="delivery-receipts">
            {receipts.map((rcpt) => (
              <li key={rcpt.receiptId} className="delivery-receipt">
                <div className="delivery-line spread">
                  <div className="delivery-line">
                    <span
                      className={`delivery-badge delivery-rcpt-${rcpt.kind}`}
                    >
                      {receiptKindLabels[rcpt.kind]}
                    </span>
                    <span className="delivery-role">{rcpt.actor}</span>
                    <code className="delivery-mono muted">{rcpt.receiptId}</code>
                  </div>
                  <small className="muted">
                    <Timestamp at={rcpt.recordedAt} />
                  </small>
                </div>
                <p>{rcpt.summary}</p>
                <div className="delivery-line muted">
                  <span>
                    Candidate:{' '}
                    <code className="delivery-mono">{rcpt.candidateSha}</code>
                  </span>
                  <span>·</span>
                  <span>
                    Spec: <code className="delivery-mono">{rcpt.specDigest}</code>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  )
}

function DeliveryWorkspace({
  live,
  fixtureName,
}: {
  live: boolean
  fixtureName: DeliveryFixtureName
}) {
  const [client] = useState(() => createDeliveryClient())
  const [data, setData] = useState<DeliverySnapshot | null>(() =>
    live ? null : loadDeliveryFixture(fixtureName),
  )
  const [error, setError] = useState<DeliveryApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [candidateFeedback, setCandidateFeedback] = useState<
    Record<string, CandidateFeedback | undefined>
  >({})
  const [projectFilter, setProjectFilter] = useState('')
  const [selectedId, setSelectedId] = useState('')

  function handleCandidateFeedback(
    prId: string,
    feedback: CandidateFeedback | null,
  ) {
    setCandidateFeedback((prev) => {
      if (feedback === null) {
        if (!(prId in prev)) return prev
        const next = { ...prev }
        delete next[prId]
        return next
      }
      return { ...prev, [prId]: feedback }
    })
  }
  const current = useRef<AbortController | null>(null)
  const mutationController = useRef<AbortController | null>(null)

  async function load(
    operation?: (signal: AbortSignal) => Promise<void>,
    nextProjectId = projectFilter,
  ) {
    if (!live) {
      setData(loadDeliveryFixture(fixtureName))
      setError(null)
      return
    }
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setBusy(true)
    setError(null)
    try {
      await operation?.(signal)
      if (signal.aborted) return
      const snapshot = await client.load(signal, nextProjectId || undefined)
      if (signal.aborted) return
      setData(snapshot)
      setError(null)
    } catch (err) {
      if (signal.aborted) return
      const apiErr =
        err instanceof DeliveryApiError ? err : new DeliveryApiError(503)
      setData(null)
      setError(apiErr)
    } finally {
      if (!signal.aborted) {
        current.current = null
        setBusy(false)
      }
    }
  }

  const runMutation: MutationRunner = async (operation, options) => {
    if (!live) return false
    mutationController.current?.abort()
    const controller = new AbortController()
    mutationController.current = controller
    const { signal } = controller
    setActionBusy(true)
    setActionError(null)
    setActionNotice(null)
    try {
      await operation(signal)
      if (signal.aborted) return false
      const targetProject =
        options?.nextProjectId !== undefined
          ? options.nextProjectId
          : projectFilter
      if (options?.nextProjectId !== undefined && options.nextProjectId !== projectFilter) {
        setProjectFilter(options.nextProjectId)
      }
      if (options?.selectChangeId) {
        setSelectedId(options.selectChangeId)
      }
      if (options?.notice) {
        setActionNotice(options.notice)
      }
      await load(undefined, targetProject)
      return true
    } catch (err) {
      if (signal.aborted) return false
      const apiErr =
        err instanceof DeliveryApiError ? err : new DeliveryApiError(503)
      if (apiErr.status === 401) {
        setError(apiErr)
      }
      if (options?.onError) {
        options.onError(apiErr.message)
      } else {
        setActionError(apiErr.message)
      }
      return false
    } finally {
      if (!signal.aborted) {
        mutationController.current = null
        setActionBusy(false)
      }
    }
  }

  useEffect(() => {
    if (!live) return
    void load()
    return () => {
      current.current?.abort()
      current.current = null
      mutationController.current?.abort()
      mutationController.current = null
    }
  }, [live])

  const anyBusy = busy || actionBusy

  const traces = data ? filterDeliveryTraces(data, projectFilter) : []
  const activeTrace =
    traces.find((t) => t.changeId === selectedId) ?? traces[0] ?? null
  const activeCandidates =
    data && activeTrace
      ? data.candidates.filter((c) => c.changeId === activeTrace.changeId)
      : []
  const activeReceipts =
    data && activeTrace
      ? data.receipts.filter((r) => r.changeId === activeTrace.changeId)
      : []

  const blockedCount = data
    ? data.candidates.filter(
        (c) =>
          c.mergeQueueStatus === 'blocked' ||
          c.staleReason !== null ||
          c.hasSecurityVeto,
      ).length
    : 0
  const shadowCount = data
    ? data.traces.filter((t) => t.shadowComparisonMode).length
    : 0

  return (
    <div className="delivery-workspace">
      <div className="delivery-toolbar">
        <div className="delivery-stats" role="status">
          {busy ? (
            <span>Loading delivery traces…</span>
          ) : data ? (
            <>
              <span className="delivery-stat-pill">
                <GitPullRequest aria-hidden="true" />
                {data.traces.length}{' '}
                {data.traces.length === 1 ? 'trace' : 'traces'}
              </span>
              <span className="delivery-stat-pill">
                <GitMerge aria-hidden="true" />
                {data.candidates.length}{' '}
                {data.candidates.length === 1 ? 'candidate' : 'candidates'}
              </span>
              {blockedCount > 0 && (
                <span className="delivery-stat-pill delivery-stat-danger">
                  <ShieldAlert aria-hidden="true" />
                  {blockedCount} blocked
                </span>
              )}
              {shadowCount > 0 && (
                <span className="delivery-stat-pill delivery-stat-shadow">
                  <Eye aria-hidden="true" />
                  {shadowCount} shadow mode
                </span>
              )}
              <span className="muted">
                Snapshot <Timestamp at={data.snapshotAt} />
              </span>
            </>
          ) : null}
        </div>
        <div className="delivery-line delivery-controls">
          {data && data.projects.length > 0 && (
            <select
              aria-label="Filter delivery by project"
              value={projectFilter}
              onChange={(e) => {
                const next = e.target.value
                setProjectFilter(next)
                setSelectedId('')
                setActionError(null)
                setActionNotice(null)
                setCandidateFeedback({})
                if (live) void load(undefined, next)
              }}
            >
              <option value="">All projects</option>
              {data.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <button
            className="btn"
            disabled={anyBusy}
            onClick={() => {
              setActionError(null)
              setActionNotice(null)
              setCandidateFeedback({})
              void load()
            }}
          >
            <RefreshCw aria-hidden="true" />
            {live ? 'Refresh' : 'Reset preview'}
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="delivery-banner delivery-banner-danger">
          <AlertOctagon aria-hidden="true" />
          <div>
            <strong>{error.message}</strong>
            {live && (
              <p>
                No fixture fallback is shown in live mode. Confirm server
                connection or owner session and retry.
              </p>
            )}
          </div>
        </div>
      )}

      {live && error?.status === 401 && (
        <form
          className="delivery-login"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            if (anyBusy) return
            const input = e.currentTarget.querySelector('input')
            if (!input) return
            const secret = input.value
            input.value = ''
            if (secret) {
              void load((signal) => client.session(secret, signal))
            }
          }}
        >
          <h3>Owner session required</h3>
          <p className="muted">
            Enter the Watchhouse owner secret to start a same-origin{' '}
            <code>HttpOnly</code> session. The secret is never saved in browser
            storage.
          </p>
          <div className="delivery-line">
            <label htmlFor="delivery-owner-secret">
              Owner secret
              <input
                id="delivery-owner-secret"
                type="password"
                autoComplete="off"
                required
                disabled={anyBusy}
                placeholder="Paste owner secret"
              />
            </label>
            <button className="btn primary" disabled={anyBusy}>
              Start owner session
            </button>
          </div>
        </form>
      )}

      {live && error?.status !== 401 && (
        <NewTraceForm
          client={client}
          projects={data?.projects ?? []}
          defaultProjectId={projectFilter}
          busy={anyBusy}
          runMutation={runMutation}
        />
      )}

      {live && actionNotice && (!data || traces.length === 0) && (
        <div className="delivery-banner delivery-banner-good" role="status">
          <CheckCircle2 aria-hidden="true" />
          <div>
            <strong>{actionNotice}</strong>
          </div>
        </div>
      )}

      {live && actionError && (!data || traces.length === 0) && (
        <div className="delivery-banner delivery-banner-danger" role="alert">
          <AlertOctagon aria-hidden="true" />
          <div>
            <strong>Delivery action rejected</strong>
            <p>{actionError}</p>
          </div>
        </div>
      )}

      {data && traces.length === 0 && (
        <p className="delivery-empty delivery-card">
          No delivery traces match the current filter.
        </p>
      )}

      {data && traces.length > 0 && (
        <div className="delivery-layout">
          <aside className="delivery-sidebar" aria-label="Delivery traces">
            {traces.map((trace) => {
              const selected = activeTrace?.changeId === trace.changeId
              const traceCandidates = data.candidates.filter(
                (c) => c.changeId === trace.changeId,
              )
              const primaryCandidate = traceCandidates[0]
              return (
                <button
                  key={trace.changeId}
                  className={
                    'delivery-trace-item' + (selected ? ' active' : '')
                  }
                  aria-current={selected ? 'true' : undefined}
                  onClick={() => {
                    setSelectedId(trace.changeId)
                    setActionError(null)
                    setActionNotice(null)
                    setCandidateFeedback({})
                  }}
                >
                  <div className="delivery-line spread">
                    <span className="delivery-chip">{trace.projectName}</span>
                    <span
                      className={`delivery-badge delivery-stage-${trace.stage}`}
                    >
                      {deliveryStageLabels[trace.stage]}
                    </span>
                  </div>
                  <strong>{trace.title}</strong>
                  <div className="delivery-line muted">
                    <code className="delivery-mono">{trace.changeId}</code>
                    <span>·</span>
                    <code className="delivery-mono">{trace.parentIssueId}</code>
                  </div>
                  <div className="delivery-line spread delivery-trace-foot">
                    <small>
                      {trace.implementationPrsMerged}/
                      {trace.implementationPrsTotal} impl merged
                    </small>
                    {primaryCandidate && (
                      <small
                        className={`delivery-flag-${primaryCandidate.peerReviewCheck}`}
                      >
                        dam/peer-review: {primaryCandidate.peerReviewCheck}
                      </small>
                    )}
                  </div>
                </button>
              )
            })}
          </aside>

          {activeTrace && (
            <TraceDetail
              key={activeTrace.changeId}
              trace={activeTrace}
              candidates={activeCandidates}
              receipts={activeReceipts}
              live={live}
              client={client}
              busy={anyBusy}
              actionError={actionError}
              actionNotice={actionNotice}
              candidateFeedback={candidateFeedback}
              onCandidateFeedback={handleCandidateFeedback}
              runMutation={runMutation}
            />
          )}
        </div>
      )}
    </div>
  )
}

export function Delivery({
  back,
  live: controlledLive,
  onLiveChange,
}: {
  back: () => void
  live?: boolean
  onLiveChange?: (live: boolean) => void
}) {
  const [localLive, setLocalLive] = useState(false)
  const live = controlledLive ?? localLive
  const setLive = (next: boolean) => {
    if (onLiveChange) onLiveChange(next)
    else setLocalLive(next)
  }
  const [scenario, setScenario] =
    useState<DeliveryFixtureName>('Queued merge')
  return (
    <Panel
      back={back}
      title="Governed delivery"
      sourceLabel="Delivery"
      liveLabel="Live delivery"
      live={live}
      onLive={setLive}
      scenarios={Object.keys(DELIVERY_FIXTURES)}
      scenario={scenario}
      onScenario={(next) => setScenario(next as DeliveryFixtureName)}
      subtitle={
        live
          ? 'OpenSpec-first trace, independent peer reviews, merge queue gates, and archive receipts synced from /api/v1/delivery.'
          : 'Preview all five governed delivery scenarios offline. No live requests or merge actions leave this page.'
      }
    >
      <DeliveryWorkspace
        key={live ? 'live' : scenario}
        live={live}
        fixtureName={scenario}
      />
    </Panel>
  )
}
