import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Eye,
  GitMerge,
  GitPullRequest,
  Plus,
  RefreshCw,
  ShieldAlert,
  Wrench,
  X,
} from 'lucide-react'
import type {
  DeliverySnapshot,
  PullRequestCandidate,
  ReviewVerdict,
} from '../../contracts/delivery-v1.ts'
import type { RegistryRole } from '../../contracts/registry-v1.ts'
import { Panel } from '../memory/Panel.tsx'
import { registryClient } from '../registry/client.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { parseNavState, serializeNavSearch } from '../ui/navigation.ts'
import { OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import {
  formatCiSyncBanner,
  GATE_HELP,
  makeIdempotencyKey,
  REPO_SLUG_RE,
  type CandidateFeedback,
  type CiSyncInfo,
  type ConfirmRequest,
  type DeliveryClient,
  type MutationRunner,
  type RegistryReviewerOption,
} from './CandidateCard.tsx'
import { createDeliveryClient, DeliveryApiError } from './client.ts'
import './delivery.css'
import {
  DELIVERY_FIXTURES,
  loadDeliveryFixture,
  type DeliveryFixtureName,
} from './preview.ts'
import { TraceDetail } from './TraceDetail.tsx'
import {
  filterTracesByStage,
  TraceList,
  type StageFilter,
} from './TraceList.tsx'
import { filterDeliveryTraces } from './validation.ts'

const CUSTOM_PROJECT_OPTION = '__custom__'

const ARCHIVE_GATE_HELP =
  'Archive receipt: after every required implementation PR is merged and verified, the change is archived once and the linked parent issue is closed with a verifiable receipt.'

function mapRegistryRoleToReviewRole(role: RegistryRole): ReviewVerdict['role'] {
  return role === 'research_lead' ? 'research' : role
}

function ConfirmDialog({
  request,
  busy,
  onClose,
}: {
  request: ConfirmRequest | null
  busy: boolean
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (request && !dialog.open) {
      dialog.showModal()
    } else if (!request && dialog.open) {
      dialog.close()
    }
  }, [request])

  return (
    <dialog
      ref={dialogRef}
      className={
        'delivery-confirm-dialog' + (request?.danger ? ' danger' : '')
      }
      aria-label={request?.title ?? 'Confirm action'}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current && !busy) {
          onClose()
        }
      }}
    >
      {request && (
        <div className="delivery-confirm-body">
          <div className="delivery-confirm-head">
            <h3>
              {request.danger ? (
                <AlertTriangle aria-hidden="true" />
              ) : (
                <GitMerge aria-hidden="true" />
              )}
              {request.title}
            </h3>
            <button
              type="button"
              className="square"
              aria-label="Close confirmation dialog"
              disabled={busy}
              onClick={onClose}
            >
              <X aria-hidden="true" />
            </button>
          </div>
          <p className="delivery-confirm-copy">{request.description}</p>
          {request.details.length > 0 && (
            <div className="delivery-confirm-meta">
              {request.details.map((item) => (
                <div key={item.label}>
                  <strong>{item.label}:</strong>{' '}
                  <span className="delivery-mono">{item.value}</span>
                </div>
              ))}
            </div>
          )}
          <div className="delivery-confirm-actions">
            <button
              type="button"
              className="btn delivery-btn-compact"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className={
                request.danger
                  ? 'btn delivery-btn-compact delivery-btn-danger'
                  : 'btn primary delivery-btn-compact'
              }
              disabled={busy}
              onClick={() => {
                onClose()
                request.onConfirm()
              }}
            >
              {request.confirmLabel}
            </button>
          </div>
        </div>
      )}
    </dialog>
  )
}

type ProjectOption = DeliverySnapshot['projects'][number]

function NewTraceForm({
  client,
  projects,
  projectLevels,
  defaultProjectId,
  busy,
  runMutation,
  onCreated,
}: {
  client: DeliveryClient
  projects: ProjectOption[]
  projectLevels: Record<string, 0 | 1 | 2 | 3 | 4>
  defaultProjectId: string
  busy: boolean
  runMutation: MutationRunner
  onCreated?: () => void
}) {
  const initialSelection =
    projects.length > 0
      ? projects.some((p) => p.id === defaultProjectId)
        ? defaultProjectId
        : projects[0].id
      : CUSTOM_PROJECT_OPTION

  const resolveInitialLevel = (projId: string): 0 | 1 | 2 | 3 | 4 =>
    projId !== CUSTOM_PROJECT_OPTION && projId in projectLevels
      ? projectLevels[projId]
      : 1

  const [projectChoice, setProjectChoice] = useState(initialSelection)
  const [projectChoiceTouched, setProjectChoiceTouched] = useState(false)
  const [customProjectId, setCustomProjectId] = useState('')
  const [projectName, setProjectName] = useState('')
  const [changeId, setChangeId] = useState('')
  const [title, setTitle] = useState('')
  const [decisionId, setDecisionId] = useState('')
  const [parentIssueId, setParentIssueId] = useState('')
  const [riskTier, setRiskTier] = useState<'low' | 'medium' | 'high'>('low')
  const [autonomyLevel, setAutonomyLevel] = useState<0 | 1 | 2 | 3 | 4>(() =>
    resolveInitialLevel(initialSelection),
  )
  const [autonomyTouched, setAutonomyTouched] = useState(false)
  const [implementationPrsTotal, setImplementationPrsTotal] = useState('1')
  const [specApproved, setSpecApproved] = useState(false)
  const [approvedSpecDigest, setApprovedSpecDigest] = useState('')
  const [shadowComparisonMode, setShadowComparisonMode] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (projects.length === 0) return
    const preferred =
      defaultProjectId && projects.some((p) => p.id === defaultProjectId)
        ? defaultProjectId
        : projects[0].id
    if (!projectChoiceTouched) {
      if (projectChoice !== preferred) {
        setProjectChoice(preferred)
      }
      return
    }
    if (
      projectChoice !== CUSTOM_PROJECT_OPTION &&
      !projects.some((p) => p.id === projectChoice)
    ) {
      setProjectChoice(preferred)
    }
  }, [projects, defaultProjectId, projectChoice, projectChoiceTouched])

  useEffect(() => {
    if (autonomyTouched) return
    const activeProjId =
      projects.length === 0 || projectChoice === CUSTOM_PROJECT_OPTION
        ? customProjectId.trim()
        : projectChoice
    if (activeProjId && activeProjId in projectLevels) {
      setAutonomyLevel(projectLevels[activeProjId])
    }
  }, [projectChoice, customProjectId, projects, projectLevels, autonomyTouched])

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
      setAutonomyTouched(false)
      setProjectChoiceTouched(false)
      setAutonomyLevel(resolveInitialLevel(projectChoice))
      setImplementationPrsTotal('1')
      setSpecApproved(false)
      setApprovedSpecDigest('')
      setShadowComparisonMode(false)
      if (useCustomProject) setCustomProjectId('')
      onCreated?.()
    }
  }

  return (
    <form
      className="delivery-form delivery-form-embedded"
      onSubmit={(e) => void handleSubmit(e)}
    >
      <h4 className="delivery-manual-subheading">
        <Plus aria-hidden="true" />
        <span>New delivery trace</span>
        <HelpTip
          label="New delivery trace help"
          content="Creates a governed delivery trace linking an owner decision, parent issue, spec approval digest, and expected implementation PR count. Normally created automatically when a planning room accepts a plan and the Manager publishes to GitHub."
        />
      </h4>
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
            <span className="delivery-field-label">
              <span>Project</span>
              <HelpTip
                label="Project help"
                content="Choose a registered project to inherit its default autonomy level, or select Other project ID for manual testing."
              />
            </span>
            <select
              value={projectChoice}
              disabled={busy}
              onChange={(e) => {
                setProjectChoiceTouched(true)
                setProjectChoice(e.target.value)
              }}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.id})
                </option>
              ))}
              <option value={CUSTOM_PROJECT_OPTION}>Other project ID…</option>
            </select>
            <small className="field-hint">
              Pre-fills the project&apos;s current autonomy level until you change it.
            </small>
          </label>
        )}
        {useCustomProject && (
          <label className="delivery-field">
            <span className="delivery-field-label">
              <span>Project ID *</span>
            </span>
            <input
              type="text"
              required
              maxLength={120}
              disabled={busy}
              value={customProjectId}
              onChange={(e) => setCustomProjectId(e.target.value)}
              placeholder="e.g. atlas"
            />
            <small className="field-hint">
              Short unique slug for the project (1–120 characters).
            </small>
          </label>
        )}
        <label className="delivery-field">
          <span className="delivery-field-label">
            <span>Project name (optional)</span>
          </span>
          <input
            type="text"
            maxLength={120}
            disabled={busy}
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder={selectedProject?.name ?? 'Defaults to registry name'}
          />
          <small className="field-hint">
            Optional display name override shown in trace headers.
          </small>
        </label>
        <label className="delivery-field">
          <span className="delivery-field-label">
            <span>Change ID *</span>
            <HelpTip
              label="Change ID help"
              content="Unique slug identifying this OpenSpec change across spec PRs, implementation PRs, and the final archive receipt."
            />
          </span>
          <input
            type="text"
            required
            maxLength={120}
            disabled={busy}
            value={changeId}
            onChange={(e) => setChangeId(e.target.value)}
            placeholder="e.g. add-audit-export"
          />
          <small className="field-hint">
            Unique kebab-case identifier matching the OpenSpec change folder.
          </small>
        </label>
        <label className="delivery-field delivery-field-wide">
          <span className="delivery-field-label">
            <span>Title *</span>
          </span>
          <input
            type="text"
            required
            maxLength={240}
            disabled={busy}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Describe the governed change"
          />
          <small className="field-hint">
            Short human-readable summary shown in the trace list and detail header.
          </small>
        </label>
        <label className="delivery-field">
          <span className="delivery-field-label">
            <span>Decision ID *</span>
            <HelpTip
              label="Decision ID help"
              content="Reference to the planning room or owner decision authorizing this change."
            />
          </span>
          <input
            type="text"
            required
            maxLength={120}
            disabled={busy}
            value={decisionId}
            onChange={(e) => setDecisionId(e.target.value)}
            placeholder="e.g. dec-1042"
          />
          <small className="field-hint">
            Planning decision or approval reference authorizing this trace.
          </small>
        </label>
        <label className="delivery-field">
          <span className="delivery-field-label">
            <span>Parent issue ID *</span>
            <HelpTip
              label="Parent issue ID help"
              content="Tracking issue kept open across all implementation PRs and closed only after the final archive receipt is verified."
            />
          </span>
          <input
            type="text"
            required
            maxLength={120}
            disabled={busy}
            value={parentIssueId}
            onChange={(e) => setParentIssueId(e.target.value)}
            placeholder="e.g. ISS-42"
          />
          <small className="field-hint">
            GitHub issue number (e.g. #42) or external tracker ID.
          </small>
        </label>
        <label className="delivery-field">
          <span className="delivery-field-label">
            <span>Risk tier</span>
            <HelpTip
              label="Risk tier help"
              content="Low risk allows single-approval fast-path for non-functional changes. Medium requires 2 independent approvals. High always requires explicit owner approval."
            />
          </span>
          <select
            value={riskTier}
            disabled={busy}
            onChange={(e) =>
              setRiskTier(e.target.value as 'low' | 'medium' | 'high')
            }
          >
            <option value="low">Low — Fast-path eligible (non-functional)</option>
            <option value="medium">Medium — 2 independent approvals</option>
            <option value="high">High — Owner approval required</option>
          </select>
          <small className="field-hint">
            Sets approval and merge queue policy for PRs on this trace.
          </small>
        </label>
        <label className="delivery-field">
          <span className="delivery-field-label">
            <span>Autonomy level</span>
            <HelpTip
              label="Autonomy level help"
              content="L0 observe only, L1 planning and specs, L2 draft implementation and reviews, L3 merge queue for low risk, L4 full autonomy within Registry grants."
            />
          </span>
          <select
            value={autonomyLevel}
            disabled={busy}
            onChange={(e) => {
              setAutonomyTouched(true)
              setAutonomyLevel(Number(e.target.value) as 0 | 1 | 2 | 3 | 4)
            }}
          >
            <option value={0}>L0 — Observe only</option>
            <option value={1}>L1 — Plan &amp; draft specs</option>
            <option value={2}>L2 — Draft impl &amp; reviews</option>
            <option value={3}>L3 — Merge queue (low risk)</option>
            <option value={4}>L4 — Full autonomy in grants</option>
          </select>
          <small className="field-hint">
            Defaults to the selected project&apos;s autonomy ceiling.
          </small>
        </label>
        <label className="delivery-field">
          <span className="delivery-field-label">
            <span>Implementation PRs total</span>
            <HelpTip
              label="Implementation PRs total help"
              content="Number of implementation PRs expected to complete this change. The trace cannot be archived and the parent issue stays open until all expected PRs merge."
            />
          </span>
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
          <small className="field-hint">
            Integer 0–100. Parent issue stays open until every PR merges.
          </small>
        </label>
        <label className="delivery-field">
          <span className="delivery-field-label">
            <span>
              Approved spec digest{specApproved ? ' *' : ' (if approved)'}
            </span>
            <HelpTip
              label="Approved spec digest help"
              content="Cryptographic digest or version tag of the merged spec PR. Every implementation PR and review verdict pins to this exact digest."
            />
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
          <small className="field-hint">
            Required only when &ldquo;Spec already approved&rdquo; is checked below.
          </small>
        </label>
      </div>
      <div className="delivery-check-row">
        <span className="delivery-check-wrap">
          <label className="delivery-check">
            <input
              type="checkbox"
              checked={specApproved}
              disabled={busy}
              onChange={(e) => setSpecApproved(e.target.checked)}
            />
            <span>Spec already approved</span>
          </label>
          <HelpTip label="Spec PR gate help" content={GATE_HELP.spec} />
        </span>
        <span className="delivery-check-wrap">
          <label className="delivery-check">
            <input
              type="checkbox"
              checked={shadowComparisonMode}
              disabled={busy}
              onChange={(e) => setShadowComparisonMode(e.target.checked)}
            />
            <span>Shadow comparison mode</span>
          </label>
          <HelpTip
            label="Shadow comparison mode help"
            content="Runs review agents in observation mode for calibration. Shadow votes are recorded for comparison but never count toward approval gates."
          />
        </span>
      </div>
      <small className="field-hint">
        Leave &ldquo;Spec already approved&rdquo; unchecked to enforce the spec-first gate before implementation PRs.
      </small>
      <div className="delivery-form-actions">
        <button type="submit" className="btn primary" disabled={busy}>
          <Plus aria-hidden="true" />
          Create trace
        </button>
      </div>
    </form>
  )
}

function DeliveryWorkspace({
  projectId,
  live,
  fixtureName,
}: {
  projectId?: string
  live: boolean
  fixtureName: DeliveryFixtureName
}) {
  const manualDetailsRef = useRef<HTMLDetailsElement>(null)
  const [client] = useState(() => createDeliveryClient())
  const [data, setData] = useState<DeliverySnapshot | null>(() =>
    live ? null : loadDeliveryFixture(fixtureName),
  )
  const [error, setError] = useState<DeliveryApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [syncingPrId, setSyncingPrId] = useState<string | null>(null)
  const [ciSyncByPr, setCiSyncByPr] = useState<
    Record<string, CiSyncInfo | undefined>
  >({})
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [candidateFeedback, setCandidateFeedback] = useState<
    Record<string, CandidateFeedback | undefined>
  >({})
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(
    null,
  )
  const [projectRepos, setProjectRepos] = useState<Record<string, string>>({})
  const [projectLevels, setProjectLevels] = useState<
    Record<string, 0 | 1 | 2 | 3 | 4>
  >({})
  const [reviewersByProject, setReviewersByProject] = useState<
    Record<string, RegistryReviewerOption[]>
  >({})
  const [agentNames, setAgentNames] = useState<Record<string, string>>({})
  const [projectFilter, setProjectFilter] = useState(() => {
    if (!live) return ''
    return projectId !== undefined
      ? projectId
      : parseNavState(window.location.search).projectId
  })
  const [stageFilter, setStageFilter] = useState<StageFilter>('all')
  const [selectedId, setSelectedId] = useState('')
  const prevPropProjectId = useRef<string | undefined>(projectId)

  const strictlyScoped = live && Boolean(projectId)
  const activeProjectId = strictlyScoped ? projectId! : projectFilter

  useEffect(() => {
    if (!live || projectId === undefined) return
    if (prevPropProjectId.current === projectId) return
    prevPropProjectId.current = projectId
    setProjectFilter(projectId)
    setStageFilter('all')
    setSelectedId('')
    setActionError(null)
    setActionNotice(null)
    setCandidateFeedback({})
    void load(undefined, projectId)
  }, [live, projectId])

  useEffect(() => {
    if (!live || projectId !== undefined) return
    const handlePop = () => {
      const next = parseNavState(window.location.search).projectId
      setProjectFilter(next)
      setStageFilter('all')
      setSelectedId('')
      setActionError(null)
      setActionNotice(null)
      setCandidateFeedback({})
      void load(undefined, next)
    }
    window.addEventListener('popstate', handlePop)
    return () => window.removeEventListener('popstate', handlePop)
  }, [live, projectId])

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
  const syncController = useRef<AbortController | null>(null)

  // Non-fatal lookup for project GitHub repo slugs & autonomy levels.
  useEffect(() => {
    if (!live || error?.status === 401) return
    const controller = new AbortController()
    fetch('/api/v1/onboarding/portfolio', {
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'same-origin',
    })
      .then(async (res) => {
        if (controller.signal.aborted || !res.ok) return
        const payload = (await res.json().catch(() => null)) as {
          projects?: Array<{
            id?: unknown
            level?: unknown
            review?: {
              report?: { repository?: { name?: unknown } }
            } | null
          }>
          repositories?: Array<{ id?: unknown; name?: unknown }>
        } | null
        if (!payload || !Array.isArray(payload.projects)) return
        const repos: Record<string, string> = {}
        const levels: Record<string, 0 | 1 | 2 | 3 | 4> = {}
        const repoList = Array.isArray(payload.repositories)
          ? payload.repositories
          : []
        for (const proj of payload.projects) {
          if (!proj || typeof proj.id !== 'string' || !proj.id) continue
          if (
            typeof proj.level === 'number' &&
            Number.isInteger(proj.level) &&
            proj.level >= 0 &&
            proj.level <= 4
          ) {
            levels[proj.id] = proj.level as 0 | 1 | 2 | 3 | 4
          }
          const reviewRepo = proj.review?.report?.repository?.name
          if (typeof reviewRepo === 'string' && REPO_SLUG_RE.test(reviewRepo)) {
            repos[proj.id] = reviewRepo
          } else {
            const matched = repoList.find(
              (r) =>
                r &&
                typeof r.name === 'string' &&
                REPO_SLUG_RE.test(r.name) &&
                (r.id === proj.id || r.name.endsWith(`/${proj.id}`)),
            )
            if (matched && typeof matched.name === 'string') {
              repos[proj.id] = matched.name
            }
          }
        }
        if (!controller.signal.aborted) {
          setProjectRepos(repos)
          setProjectLevels(levels)
        }
      })
      .catch(() => {
        // Non-fatal: Delivery remains usable without portfolio metadata.
      })
    return () => controller.abort()
  }, [live, error?.status])

  // Non-fatal lookup for active Registry reviewers & human agent display names.
  useEffect(() => {
    if (!live || error?.status === 401) return
    const controller = new AbortController()
    registryClient(controller.signal)
      .load()
      .then((snapshot) => {
        if (controller.signal.aborted) return
        const profileNameById = new Map<string, string>()
        for (const p of snapshot.profiles) {
          profileNameById.set(p.id, p.name)
        }
        const discoveredLabelById = new Map<string, string>()
        for (const d of snapshot.discoveredAgents) {
          discoveredLabelById.set(d.damAgentId, d.displayLabel)
        }
        const names: Record<string, string> = {}
        const byProject: Record<string, RegistryReviewerOption[]> = {}
        const profileCountByProject = new Map<string, number>()

        for (const b of snapshot.bindings) {
          const displayName =
            profileNameById.get(b.profileId) ??
            discoveredLabelById.get(b.damAgentId) ??
            b.profileId
          names[b.bindingId] = displayName
          names[b.damAgentId] = displayName
          if (!names[b.profileId]) names[b.profileId] = displayName
          if (b.status === 'active') {
            const pk = `${b.projectId}::${b.profileId}`
            profileCountByProject.set(
              pk,
              (profileCountByProject.get(pk) ?? 0) + 1,
            )
          }
        }

        for (const b of snapshot.bindings) {
          if (b.status !== 'active') continue
          const displayName =
            profileNameById.get(b.profileId) ??
            discoveredLabelById.get(b.damAgentId) ??
            b.profileId
          const pk = `${b.projectId}::${b.profileId}`
          const useUniqueId = (profileCountByProject.get(pk) ?? 0) > 1
          const list = byProject[b.projectId] ?? []
          list.push({
            bindingId: b.bindingId,
            reviewerId: useUniqueId ? b.bindingId : b.profileId,
            displayName,
            role: mapRegistryRoleToReviewRole(b.role),
            isShadow: b.reviewMode === 'shadow',
          })
          byProject[b.projectId] = list
        }
        for (const list of Object.values(byProject)) {
          list.sort((a, b) => a.displayName.localeCompare(b.displayName))
        }
        setAgentNames(names)
        setReviewersByProject(byProject)
      })
      .catch(() => {
        // Non-fatal: falls back cleanly to free-text Reviewer ID input.
      })
    return () => controller.abort()
  }, [live, error?.status])

  async function handleSyncCi(candidate: PullRequestCandidate) {
    if (!live || syncingPrId) return
    syncController.current?.abort()
    const controller = new AbortController()
    syncController.current = controller
    const { signal } = controller
    setSyncingPrId(candidate.prId)
    handleCandidateFeedback(candidate.prId, null)
    try {
      const result = await client.syncPrCi(candidate.prId, signal)
      if (signal.aborted) return
      setCiSyncByPr((prev) => ({
        ...prev,
        [candidate.prId]: {
          state: result.sync.state,
          summary: result.sync.summary,
          checkCount: result.sync.checkCount,
          recordedAt: result.sync.recordedAt,
        },
      }))
      const feedbackKind: CandidateFeedback['kind'] =
        result.sync.state === 'passed'
          ? 'success'
          : result.sync.state === 'failed'
            ? 'error'
            : result.sync.state === 'pending'
              ? 'info'
              : 'warn'
      handleCandidateFeedback(candidate.prId, {
        kind: feedbackKind,
        message: formatCiSyncBanner(
          result.sync.summary,
          result.sync.checkCount,
          result.changed,
        ),
      })
      if (result.changed) {
        await load(undefined, activeProjectId)
      }
    } catch (err) {
      if (signal.aborted) return
      const apiErr =
        err instanceof DeliveryApiError ? err : new DeliveryApiError(503)
      if (apiErr.status === 401) {
        setError(apiErr)
      }
      handleCandidateFeedback(candidate.prId, {
        kind: 'error',
        message: apiErr.message,
      })
    } finally {
      if (!signal.aborted) {
        syncController.current = null
        setSyncingPrId(null)
      }
    }
  }

  async function load(
    operation?: (signal: AbortSignal) => Promise<void>,
    nextProjectId = activeProjectId,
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
      const targetProject = strictlyScoped
        ? activeProjectId
        : options?.nextProjectId !== undefined
          ? options.nextProjectId
          : activeProjectId
      if (
        !strictlyScoped &&
        options?.nextProjectId !== undefined &&
        options.nextProjectId !== projectFilter
      ) {
        setProjectFilter(options.nextProjectId)
      }
      if (options?.selectChangeId) {
        setSelectedId(options.selectChangeId)
        setStageFilter('all')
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
      syncController.current?.abort()
      syncController.current = null
    }
  }, [live])

  const anyBusy = busy || actionBusy || syncingPrId !== null

  const projectTraces = data ? filterDeliveryTraces(data, activeProjectId) : []
  const allowedChangeIds = new Set(projectTraces.map((t) => t.changeId))
  const projectCandidates = data
    ? data.candidates.filter(
        (c) =>
          (!activeProjectId || c.projectId === activeProjectId) &&
          allowedChangeIds.has(c.changeId),
      )
    : []
  const projectReceipts = data
    ? data.receipts.filter((r) => allowedChangeIds.has(r.changeId))
    : []
  const traces = filterTracesByStage(projectTraces, stageFilter)
  const activeTrace =
    traces.find((t) => t.changeId === selectedId) ?? traces[0] ?? null
  const activeCandidates = activeTrace
    ? projectCandidates.filter((c) => c.changeId === activeTrace.changeId)
    : []
  const activeReceipts = activeTrace
    ? projectReceipts.filter((r) => r.changeId === activeTrace.changeId)
    : []

  const blockedCount = projectCandidates.filter(
    (c) =>
      c.mergeQueueStatus === 'blocked' ||
      c.staleReason !== null ||
      c.hasSecurityVeto,
  ).length
  const shadowCount = projectTraces.filter(
    (t) => t.shadowComparisonMode,
  ).length

  const matchedFormProjects =
    strictlyScoped && data
      ? data.projects.filter((p) => p.id === activeProjectId)
      : []
  const formProjects =
    strictlyScoped && matchedFormProjects.length > 0
      ? matchedFormProjects
      : (data?.projects ?? [])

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
                {projectTraces.length}{' '}
                {projectTraces.length === 1 ? 'trace' : 'traces'}
              </span>
              <span className="delivery-stat-pill">
                <GitMerge aria-hidden="true" />
                {projectCandidates.length}{' '}
                {projectCandidates.length === 1 ? 'candidate' : 'candidates'}
              </span>
              {blockedCount > 0 && (
                <span className="delivery-stat-pill delivery-stat-danger">
                  <ShieldAlert aria-hidden="true" />
                  {blockedCount} blocked
                  <HelpTip
                    label="Blocked candidates help"
                    content="Candidates blocked by failing CI, missing or stale approvals, security veto, or an unapproved spec PR."
                  />
                </span>
              )}
              {shadowCount > 0 && (
                <span className="delivery-stat-pill delivery-stat-shadow">
                  <Eye aria-hidden="true" />
                  {shadowCount} shadow mode
                  <HelpTip
                    label="Shadow mode help"
                    content="Traces running shadow reviewers for calibration. Shadow votes never count toward approval gates."
                  />
                </span>
              )}
              <span className="muted">
                Snapshot <Timestamp value={data.snapshotAt} />
              </span>
            </>
          ) : null}
        </div>
        <div className="delivery-line delivery-controls">
          {!strictlyScoped && data && data.projects.length > 0 && (
            <select
              aria-label="Filter delivery by project"
              value={projectFilter}
              onChange={(e) => {
                const next = e.target.value
                setProjectFilter(next)
                setStageFilter('all')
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

      <div
        className="delivery-line"
        style={{ flexWrap: 'wrap', gap: 14, marginBottom: 12, fontSize: 12.5 }}
      >
        <span className="muted">Gates:</span>
        <span className="delivery-check-wrap">
          <span>Spec-first gate</span>
          <HelpTip label="Spec-first gate help" content={GATE_HELP.spec} />
        </span>
        <span className="delivery-check-wrap">
          <span>Peer review</span>
          <HelpTip label="Peer review gate help" content={GATE_HELP.peerReview} />
        </span>
        <span className="delivery-check-wrap">
          <span>Merge queue</span>
          <HelpTip label="Merge queue gate help" content={GATE_HELP.merge} />
        </span>
        <span className="delivery-check-wrap">
          <span>Archive receipt</span>
          <HelpTip label="Archive receipt help" content={ARCHIVE_GATE_HELP} />
        </span>
        <span className="field-hint" style={{ marginLeft: 'auto' }}>
          Select a trace below to inspect verdicts, CI sync, and receipts.
        </span>
      </div>

      {error && (
        <div role="alert" className="delivery-banner delivery-banner-danger">
          <AlertOctagon aria-hidden="true" />
          <div>
            <strong>{error.message}</strong>
            {live && (
              <p>
                Confirm the server is reachable or sign in again, then retry.
              </p>
            )}
          </div>
        </div>
      )}

      {live && error?.status === 401 && (
        <OwnerAuthPrompt
          onSignedIn={() => {
            if (!anyBusy) void load()
          }}
        />
      )}

      {live && error?.status !== 401 && (
        <details
          ref={manualDetailsRef}
          className="delivery-details delivery-manual-disclosure"
        >
          <summary>
            <Wrench aria-hidden="true" />
            <span>Manual / developer registration</span>
            <HelpTip
              label="Manual registration help"
              content="Use only for testing or registering external changes. Normal traces arrive automatically after a planning room accepts a plan and the Manager publishes to GitHub."
            />
            <ChevronRight
              className="delivery-summary-chevron"
              aria-hidden="true"
            />
          </summary>
          <div className="delivery-manual-body">
            <p className="delivery-hint">
              Delivery traces normally appear automatically from approved specs
              and GitHub PRs. Use this section only for manual registration or
              developer testing.
            </p>
            <NewTraceForm
              client={client}
              projects={formProjects}
              projectLevels={projectLevels}
              defaultProjectId={activeProjectId}
              busy={anyBusy}
              runMutation={runMutation}
              onCreated={() => {
                if (manualDetailsRef.current) {
                  manualDetailsRef.current.open = false
                }
              }}
            />
          </div>
        </details>
      )}

      {live && actionNotice && (!data || !activeTrace) && (
        <div className="delivery-banner delivery-banner-good" role="status">
          <CheckCircle2 aria-hidden="true" />
          <div>
            <strong>{actionNotice}</strong>
          </div>
        </div>
      )}

      {live && actionError && (!data || !activeTrace) && (
        <div className="delivery-banner delivery-banner-danger" role="alert">
          <AlertOctagon aria-hidden="true" />
          <div>
            <strong>Delivery action rejected</strong>
            <p>{actionError}</p>
          </div>
        </div>
      )}

      {data && projectTraces.length === 0 && (() => {
        const roomsHref = `${window.location.pathname}${serializeNavSearch(
          { tab: 'rooms', projectId: activeProjectId },
          window.location.search,
        )}`
        const officeHref = `${window.location.pathname}${serializeNavSearch(
          { tab: 'office', projectId: activeProjectId },
          window.location.search,
        )}`
        const go = (e: MouseEvent<HTMLAnchorElement>, href: string) => {
          e.preventDefault()
          window.history.pushState(null, '', href)
          window.dispatchEvent(new PopStateEvent('popstate'))
        }
        return (
          <div className="delivery-empty delivery-card" style={{ display: 'grid', gap: 10 }}>
            <strong>No delivery traces yet</strong>
            <p className="muted" style={{ margin: 0 }}>
              Delivery traces appear automatically after a planning room accepts
              a plan and the Manager publishes the issue or opens an OpenSpec PR.
            </p>
            <div className="delivery-line" style={{ gap: 8, flexWrap: 'wrap' }}>
              <a
                href={roomsHref}
                className="btn delivery-btn-compact"
                onClick={(e) => go(e, roomsHref)}
              >
                Open Rooms
              </a>
              <a
                href={officeHref}
                className="btn delivery-btn-compact"
                onClick={(e) => go(e, officeHref)}
              >
                Open Office / Manager
              </a>
            </div>
          </div>
        )
      })()}

      {data && projectTraces.length > 0 && (
        <div className="delivery-layout">
          <TraceList
            traces={traces}
            totalCount={projectTraces.length}
            candidates={projectCandidates}
            stageFilter={stageFilter}
            onStageFilterChange={(next) => {
              setStageFilter(next)
              setActionError(null)
              setActionNotice(null)
            }}
            selectedChangeId={activeTrace?.changeId ?? null}
            onSelect={(changeId) => {
              setSelectedId(changeId)
              setActionError(null)
              setActionNotice(null)
              setCandidateFeedback({})
            }}
          />

          {activeTrace ? (
            <TraceDetail
              key={activeTrace.changeId}
              trace={activeTrace}
              candidates={activeCandidates}
              receipts={activeReceipts}
              repoSlug={projectRepos[activeTrace.projectId]}
              reviewers={reviewersByProject[activeTrace.projectId] ?? []}
              agentNames={agentNames}
              live={live}
              client={client}
              busy={anyBusy}
              syncingPrId={syncingPrId}
              ciSyncByPr={ciSyncByPr}
              actionError={actionError}
              actionNotice={actionNotice}
              candidateFeedback={candidateFeedback}
              onCandidateFeedback={handleCandidateFeedback}
              onSyncCi={(cand) => void handleSyncCi(cand)}
              requestConfirm={setConfirmRequest}
              runMutation={runMutation}
            />
          ) : (
            <section className="delivery-card delivery-stage-empty">
              <p className="delivery-empty">
                No delivery traces match the selected stage filter.
              </p>
              <button
                type="button"
                className="btn delivery-btn-compact"
                onClick={() => setStageFilter('all')}
              >
                Show all stages
              </button>
            </section>
          )}
        </div>
      )}

      <ConfirmDialog
        request={confirmRequest}
        busy={anyBusy}
        onClose={() => setConfirmRequest(null)}
      />
    </div>
  )
}

export function Delivery({
  back,
  projectId,
  live: controlledLive,
  onLiveChange,
}: {
  back: () => void
  projectId?: string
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
          ? 'Track OpenSpec-first delivery traces, independent peer reviews, merge checks, and archive receipts.'
          : 'Preview all five governed delivery scenarios offline. No live requests or merge actions leave this page.'
      }
    >
      <DeliveryWorkspace
        key={live ? 'live' : scenario}
        projectId={projectId}
        live={live}
        fixtureName={scenario}
      />
    </Panel>
  )
}
