import { Manager } from './Manager.tsx'
import { WorkspaceSetupCard } from './WorkspaceSetupCard.tsx'
import { useEffect, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  Lightbulb,
  LockKeyhole,
  Plus,
  Server,
  Terminal,
  Users,
} from 'lucide-react'
import type {
  Portfolio,
  Home,
  Scan,
  Decision,
  RuntimeProvider,
  RuntimeState,
} from '../../contracts/onboarding-v1.ts'
import type { AutonomyLevel } from '../../contracts/registry-v1.ts'
import { Dialog, Pixel } from '../office/presentation.tsx'
import { onboardingClient, SetupError } from './client.ts'
import { registryClient, RegistryError } from '../registry/client.ts'
import { applyEnabled } from '../registry/validation.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import { Findings } from './Report.tsx'
import { Team } from './Team.tsx'
import { MeetingPreview } from './MeetingPreview.tsx'
import './setup.css'

export type Entry = 'choose' | 'idea' | 'github' | 'team' | 'meeting'
export type Destination = 'memory' | 'registry' | 'rooms' | 'inbox'
const levels = ['Observe', 'Suggest', 'Develop', 'Deliver', 'Operate']
function managerModeForLevel(level: AutonomyLevel): string {
  if (level >= 4) return 'Continuous'
  if (level >= 2) return 'Goal-driven'
  return 'Manual'
}
function defaultActionsForLevel(level: AutonomyLevel): string[] {
  if (level === 0) return ['observe']
  if (level === 1) return ['observe', 'plan']
  return ['observe', 'plan', 'implement', 'review', 'publish']
}
export function Choices({
  open,
  connected,
}: {
  open: (entry: Entry) => void
  connected: boolean
}) {
  return (
    <div className="intake-choices">
      <button onClick={() => open('idea')}>
        <Lightbulb />
        <b>Start from an idea</b>
        <span>
          Give your project a name and a first goal. Connect code later.
        </span>
        <ArrowRight />
      </button>
      <button onClick={() => open('github')}>
        <GitBranch />
        <b>Import from GitHub</b>
        <span>
          {connected
            ? 'Review the codebase and open questions before adding it.'
            : 'Set up read access to bring in an existing repository.'}
        </span>
        <ArrowRight />
      </button>
    </div>
  )
}
export function RuntimePicker({
  runtime,
  onChange,
  busy = false,
  compact = false,
}: {
  runtime: RuntimeState
  onChange: (provider: RuntimeProvider) => Promise<void> | void
  busy?: boolean
  compact?: boolean
}) {
  return (
    <div
      className={'intake-runtime' + (compact ? ' compact' : '')}
      role="group"
      aria-label="Agent runtime"
    >
      <div className="intake-runtime-label">Agent runtime</div>
      <div className="intake-runtime-options">
        <button
          type="button"
          className="intake-runtime-option"
          aria-pressed={runtime.provider === 'bob'}
          disabled={busy || !runtime.bobAvailable}
          onClick={() => {
            if (runtime.provider !== 'bob') void onChange('bob')
          }}
        >
          <Terminal />
          <b>Bob Shell (Local)</b>
          <span>
            Run local Bob Shell agents on this machine to test planning, specs,
            prototypes and reviews without a remote server.
          </span>
          {!runtime.bobAvailable && (
            <small className="intake-runtime-note">Bob CLI unavailable</small>
          )}
        </button>
        <button
          type="button"
          className="intake-runtime-option"
          aria-pressed={runtime.provider === 'dam'}
          disabled={busy}
          onClick={() => {
            if (runtime.provider !== 'dam') void onChange('dam')
          }}
        >
          <Server />
          <b>Remote server (DAM)</b>
          <span>
            Connect to a deployed Distributed Agent Mesh (DAM) server to observe
            and run isolated agents.
          </span>
          {!runtime.damConfigured && (
            <small className="intake-runtime-note">
              Remote server not configured
            </small>
          )}
        </button>
      </div>
    </div>
  )
}
export function Welcome({
  runtime,
  onSelectRuntime,
  runtimeBusy,
  ...props
}: Parameters<typeof Choices>[0] & {
  runtime: RuntimeState
  onSelectRuntime: (provider: RuntimeProvider) => Promise<void> | void
  runtimeBusy?: boolean
}) {
  return (
    <section className="intake intake-welcome">
      <Pixel />
      <h1>Bring your first project to Watchhouse</h1>
      <p>Start in Observe mode. You decide when agents can begin work.</p>
      <RuntimePicker
        runtime={runtime}
        onChange={onSelectRuntime}
        busy={runtimeBusy}
      />
      <Choices {...props} />
    </section>
  )
}
export function ProjectHome({
  home,
  open,
  visit,
  observing,
  runtime,
  onSelectRuntime,
  runtimeBusy,
}: {
  home: Home
  open: (entry: Entry) => void
  visit: (d: Destination, id?: string) => void
  observing: boolean
  runtime: RuntimeState
  onSelectRuntime: (provider: RuntimeProvider) => Promise<void> | void
  runtimeBusy?: boolean
}) {
  return (
    <section className="intake intake-home">
      <div>
        <div className="intake-kicker">
          {levels[home.level]} (L{home.level}) · Project brief
          <HelpTip
            label="Autonomy levels"
            content="L0 Observe (read-only) · L1 Suggest (plans on demand) · L2 Develop (changes for human merge) · L3 Deliver (approved low-risk changes) · L4 Operate (scheduled workflows)."
          />
        </div>
        <h2>{home.name}</h2>
        <p>{home.goal || 'Set a goal before your first meeting.'}</p>
        {home.review && (() => {
          const openQuestions = home.review.decisions.filter(
            (d) =>
              d.status === 'open' &&
              home.review?.report.findings.some(
                (f) => f.id === d.id && f.category === 'Assumption',
              ),
          ).length
          return (
            <p>
              {home.review.report.repository.name} · {openQuestions}{' '}
              {openQuestions === 1 ? 'open question' : 'open questions'}
            </p>
          )
        })()}
        {runtime.provider === 'bob' ? (
          <p>Runtime: Bob Shell (Local)</p>
        ) : (
          !observing && (
            <p>
              Remote server (DAM) is disconnected. Configure it on the host to
              discover agents, or switch to Bob Shell (Local).
            </p>
          )
        )}
        <details className="intake-runtime-details">
          <summary>Switch runtime</summary>
          <RuntimePicker
            runtime={runtime}
            onChange={onSelectRuntime}
            busy={runtimeBusy}
            compact
          />
        </details>
      </div>
      <div className="intake-actions">
        {home.review ? (
          <button className="btn" onClick={() => visit('memory')}>
            <BookOpen />
            View report
          </button>
        ) : (
          <button className="btn" onClick={() => open('github')}>
            <GitBranch />
            Connect repository
          </button>
        )}
        <button className="btn" onClick={() => open('team')}>
          <Users />
          Meet your team
        </button>
        <button
          className="btn primary"
          onClick={() =>
            home.meeting.roomId
              ? visit('rooms', home.meeting.roomId)
              : open('meeting')
          }
        >
          {home.meeting.roomId ? 'Open planning room' : 'First meeting'}
          <ArrowRight />
        </button>
      </div>
      <WorkspaceSetupCard key={home.id} home={home} />
      <Manager
        key={home.id + ':' + runtime.provider}
        home={home}
        room={(id) => visit('rooms', id)}
        inbox={() => visit('inbox')}
      />
    </section>
  )
}
export function Setup({
  entry,
  home,
  data,
  close,
  saved,
  denied,
  visit,
  refresh,
  onSelectRuntime,
  runtimeBusy,
}: {
  entry: Entry
  home?: Home
  data: Portfolio
  close: () => void
  saved: (id: string) => void
  denied: () => void
  visit: (d: Destination, id?: string) => void
  refresh: () => void
  onSelectRuntime: (provider: RuntimeProvider) => Promise<void> | void
  runtimeBusy?: boolean
}) {
  const [step, setStep] = useState<Entry | 'review'>(entry)
  const [controller] = useState(() => new AbortController())
  const api = onboardingClient(controller.signal)
  const [repositories, setRepositories] = useState(data.repositories)
  const [repo, select] = useState(data.repositories[0]?.id ?? '')
  const [ideaRepo, setIdeaRepo] = useState('')
  const [repoMode, setRepoMode] = useState<'none' | 'add' | 'create'>('none')
  const [addRepoInput, setAddRepoInput] = useState('')
  const [createName, setCreateName] = useState('')
  const [createDescription, setCreateDescription] = useState('')
  const [createPrivate, setCreatePrivate] = useState(true)
  const [repoBusy, setRepoBusy] = useState(false)
  const [repoError, setRepoError] = useState('')
  const [repoNotice, setRepoNotice] = useState<{
    text: string
    url?: string
  } | null>(null)
  const [scan, setScan] = useState<Scan | null>(null)
  const [name, setName] = useState(home?.name ?? '')
  const [goal, setGoal] = useState(home?.goal ?? '')
  const [autonomyLevel, setAutonomyLevel] = useState<AutonomyLevel>(0)
  const [maxSpendUsd, setMaxSpendUsd] = useState('')
  const [maxTokens, setMaxTokens] = useState('')
  const [openTeamAfter, setOpenTeamAfter] = useState(false)
  const [createdHome, setCreatedHome] = useState<Home | null>(null)
  const [createdWarning, setCreatedWarning] = useState('')
  const [pendingOpenId, setPendingOpenId] = useState('')
  const [decisions, review] = useState<Decision[]>([])
  const [busy, work] = useState(false)
  const [error, fail] = useState('')
  const [meetingKey, key] = useState(() => crypto.randomUUID())
  const [revision, setRevision] = useState(data.revision)
  useEffect(() => () => controller.abort(), [controller])
  useEffect(() => {
    setRepositories((prev) => {
      if (!data.repositories.length) return prev
      const byId = new Map(data.repositories.map((r) => [r.id, r]))
      for (const r of prev) {
        if (!byId.has(r.id)) byId.set(r.id, r)
      }
      return Array.from(byId.values())
    })
    if (!repo && data.repositories[0]?.id) {
      select(data.repositories[0].id)
    }
  }, [data.repositories])
  async function syncAddedRepo(
    repoFullName: string,
    verb: 'Added' | 'Created',
    url?: string,
  ) {
    refresh()
    let selected = false
    try {
      const updated = await api.portfolio()
      setRepositories(updated.repositories)
      setRevision(updated.revision)
      const match = updated.repositories.find(
        (r) => r.name.toLowerCase() === repoFullName.toLowerCase(),
      )
      if (match) {
        discard(scan?.draftId)
        setScan(null)
        if (!home && step === 'github') setName('')
        select(match.id)
        if (step === 'idea') setIdeaRepo(match.id)
        selected = true
      }
    } catch {
      // Keep confirmation notice even if immediate reload races.
    }
    setRepoMode('none')
    setAddRepoInput('')
    setCreateName('')
    setCreateDescription('')
    setCreatePrivate(true)
    setRepoError('')
    setRepoNotice({
      text: selected
        ? step === 'idea'
          ? `${verb} ${repoFullName} and selected it for this project.`
          : `${verb} ${repoFullName} and selected it for scanning.`
        : `${verb} ${repoFullName}. Refresh the repository list if it is not shown yet.`,
      url: url && /^https:\/\//i.test(url) ? url : undefined,
    })
  }
  async function handleAddRepo() {
    const trimmed = addRepoInput.trim()
    const parts = trimmed.split('/')
    if (
      parts.length !== 2 ||
      !/^[A-Za-z0-9._-]+$/.test(parts[0]) ||
      !/^[A-Za-z0-9._-]+$/.test(parts[1]) ||
      parts.some((p) => p === '.' || p === '..')
    ) {
      setRepoError('Enter a valid GitHub repository in owner/repo format.')
      return
    }
    setRepoBusy(true)
    setRepoError('')
    setRepoNotice(null)
    try {
      const result = await api.addGithubRepo(trimmed)
      await syncAddedRepo(result.repo, 'Added', result.url)
    } catch (e) {
      if (controller.signal.aborted) return
      if (e instanceof SetupError && (e.status === 401 || e.status === 403)) {
        denied()
        return
      }
      setRepoError(
        e instanceof SetupError
          ? e.message
          : 'Could not add repository. Please try again.',
      )
    } finally {
      setRepoBusy(false)
    }
  }
  async function handleCreateRepo() {
    const trimmedName = createName.trim()
    if (
      !/^[A-Za-z0-9._-]{1,100}$/.test(trimmedName) ||
      trimmedName === '.' ||
      trimmedName === '..'
    ) {
      setRepoError(
        'Enter a valid repository name (letters, numbers, ".", "_", or "-").',
      )
      return
    }
    setRepoBusy(true)
    setRepoError('')
    setRepoNotice(null)
    try {
      const result = await api.createGithubRepo({
        name: trimmedName,
        description: createDescription.trim() || undefined,
        private: createPrivate,
      })
      await syncAddedRepo(result.repo, 'Created', result.url)
    } catch (e) {
      if (controller.signal.aborted) return
      if (e instanceof SetupError && (e.status === 401 || e.status === 403)) {
        denied()
        return
      }
      setRepoError(
        e instanceof SetupError
          ? e.message
          : 'Could not create repository. Please try again.',
      )
    } finally {
      setRepoBusy(false)
    }
  }
  function discard(id?: string) {
    if (id) void api.discard(id).catch(() => {})
  }
  function cancel() {
    if (busy && (step === 'idea' || step === 'review' || step === 'meeting'))
      return
    if (scan?.draftId)
      void onboardingClient(AbortSignal.timeout(3000))
        .discard(scan.draftId)
        .catch(() => {})
    if (createdHome) {
      saved(createdHome.id)
      return
    }
    if (pendingOpenId) {
      saved(pendingOpenId)
      return
    }
    close()
  }
  async function run(fn: () => Promise<void>) {
    work(true)
    fail('')
    try {
      await fn()
    } catch (e) {
      if (controller.signal.aborted) return
      if (e instanceof SetupError && (e.status === 401 || e.status === 403)) {
        denied()
        return
      }
      if (e instanceof SetupError && e.status === 409) {
        refresh()
        setScan(null)
        review([])
        setStep(step === 'meeting' ? 'meeting' : scan ? 'github' : 'idea')
        setRevision(-1)
      }
      fail(
        e instanceof SetupError
          ? e.message
          : 'Could not reach Watchhouse. Please try again.',
      )
    } finally {
      work(false)
    }
  }
  const attach = !!home && entry === 'github'
  const activeHome = home ?? createdHome
  function back() {
    fail('')
    if (step === 'review') {
      setStep(scan ? 'github' : 'idea')
    } else if (entry === 'choose') {
      discard(scan?.draftId)
      setScan(null)
      review([])
      setName('')
      setStep('choose')
    } else cancel()
  }
  function parseOptionalCaps():
    | { ok: true; spend: number; tokens: number }
    | { ok: false; message: string } {
    const spendRaw = maxSpendUsd.trim()
    const tokensRaw = maxTokens.trim()
    let spend = 0
    if (spendRaw !== '') {
      const n = Number(spendRaw)
      if (!Number.isFinite(n) || n < 0) {
        return {
          ok: false,
          message: 'Spend cap must be a non-negative number.',
        }
      }
      spend = n
    }
    let tokens = 0
    if (tokensRaw !== '') {
      const n = Number(tokensRaw)
      if (!Number.isFinite(n) || n < 0 || !Number.isSafeInteger(n)) {
        return {
          ok: false,
          message: 'Token cap must be a non-negative whole number.',
        }
      }
      tokens = n
    }
    return { ok: true, spend, tokens }
  }
  async function applyOptionalProjectDefaults(
    projectId: string,
    spend: number,
    tokens: number,
  ): Promise<string | null> {
    if (autonomyLevel === 0 && spend === 0 && tokens === 0) return null
    const regApi = registryClient(controller.signal)
    const snap = await regApi.load()
    const target = snap.projects.find((p) => p.id === projectId)
    if (!target) {
      return 'Project created at L0 defaults. Could not locate it in Registry to apply optional settings.'
    }
    const mergedActions = [
      ...new Set([
        ...target.limits.allowedActions,
        ...defaultActionsForLevel(autonomyLevel),
      ]),
    ]
    const request = {
      expectedRevision: snap.revision,
      profiles: snap.profiles,
      bindings: snap.bindings,
      projects: snap.projects.map((p) =>
        p.id === projectId
          ? {
              ...p,
              autonomyLevel,
              limits: {
                ...p.limits,
                maxConcurrentRuns: Math.max(
                  p.limits.maxConcurrentRuns,
                  autonomyLevel >= 2 ? 2 : 1,
                ),
                maxSpendUsd: spend > 0 ? spend : p.limits.maxSpendUsd,
                maxTokens: tokens > 0 ? tokens : p.limits.maxTokens,
                allowedActions: mergedActions,
              },
            }
          : p,
      ),
    }
    const diff = await regApi.plan(request)
    if (!applyEnabled(diff)) {
      return 'Project created at L0 defaults. Optional autonomy/cap update was blocked by Registry policy checks.'
    }
    await regApi.apply(
      { ...request, idempotencyKey: crypto.randomUUID() },
      diff,
    )
    return null
  }
  async function finishCreatedProject(
    projectId: string,
    warning: string | null,
  ) {
    refresh()
    if (openTeamAfter) {
      try {
        const updated = await api.portfolio()
        setRepositories(updated.repositories)
        setRevision(updated.revision)
        const created = updated.projects.find((p) => p.id === projectId)
        if (created) {
          setCreatedHome(created)
          setCreatedWarning(warning ?? '')
          setStep('team')
          return
        }
      } catch {
        // Fall through to opening the new project directly.
      }
    }
    if (warning) {
      setPendingOpenId(projectId)
      setCreatedWarning(warning)
      return
    }
    saved(projectId)
  }
  async function createProject(
    activeScan: Scan | null,
    openDecisions: Decision[],
    caps: { spend: number; tokens: number },
  ) {
    const response = await api.preview({
      revision: revision < 0 ? data.revision : revision,
      draftId: activeScan?.draftId ?? null,
      projectId: attach ? home.id : null,
      name: name.trim(),
      goal: goal.trim(),
      decisions: openDecisions,
    })
    if (response.existingId) {
      discard(activeScan?.draftId)
      setScan(null)
      saved(response.existingId)
      return
    }
    const result = await api.confirm(response.previewId, crypto.randomUUID())
    setScan(null)
    if (attach) {
      saved(result.projectId)
      return
    }
    let warning: string | null = null
    try {
      warning = await applyOptionalProjectDefaults(
        result.projectId,
        caps.spend,
        caps.tokens,
      )
    } catch (e) {
      if (controller.signal.aborted) return
      if (
        e instanceof RegistryError &&
        (e.status === 401 || e.status === 403)
      ) {
        denied()
        return
      }
      warning =
        'Project created at L0 defaults. Could not apply optional autonomy/cap settings — update them in Registry.'
    }
    await finishCreatedProject(result.projectId, warning)
  }
  async function next() {
    if (step === 'github') {
      if (scan) discard(scan.draftId)
      const result = await api.scan(repo)
      setScan(result)
      if (!home && !name)
        setName(result.report.repository.name.split('/').pop()!)
      review(
        result.report.findings
          .filter((f) => f.category === 'Assumption')
          .map((f) => ({
            id: f.id,
            status: 'open',
            correction: '',
            conflictWith: '',
          })),
      )
      setStep('review')
    } else if (step === 'idea') {
      const caps = parseOptionalCaps()
      if (!caps.ok) throw new SetupError(400, caps.message)
      let activeScan: Scan | null = scan
      let openDecisions: Decision[] = []
      if (ideaRepo) {
        if (activeScan?.draftId) discard(activeScan.draftId)
        activeScan = await api.scan(ideaRepo)
        setScan(activeScan)
        openDecisions = activeScan.report.findings
          .filter((f) => f.category === 'Assumption')
          .map((f) => ({
            id: f.id,
            status: 'open',
            correction: '',
            conflictWith: '',
          }))
      }
      await createProject(activeScan, openDecisions, caps)
    } else if (step === 'review') {
      const caps = attach
        ? { ok: true as const, spend: 0, tokens: 0 }
        : parseOptionalCaps()
      if (!caps.ok) throw new SetupError(400, caps.message)
      await createProject(scan, decisions, caps)
    } else if (step === 'meeting' && home) {
      const result = await api.meeting({
        projectId: home.id,
        revision: data.revision,
        goal: goal.trim(),
        idempotencyKey: meetingKey,
        confirmed: true,
      })
      visit('rooms', result.roomId)
    }
  }
  const titles = {
    choose: 'Add project',
    idea: 'Start from an idea',
    github: attach ? 'Connect repository' : 'Import from GitHub',
    review: 'Review assumptions',
    team: 'Meet your team',
    meeting: 'First planning meeting',
  }
  const unavailable = step === 'github' && !repo
  const blocked = step === 'meeting' && !!home?.meeting.blockers.length
  const selectedIdeaRepo = repositories.find((r) => r.id === ideaRepo)
  const capsChanged =
    autonomyLevel > 0 || !!maxSpendUsd.trim() || !!maxTokens.trim()
  function renderRepoControls() {
    return (
      <>
        {repoNotice && (
          <div role="status" className="team-alert ok" aria-live="polite">
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                flexWrap: 'wrap',
              }}
            >
              <CheckCircle2 size={14} aria-hidden="true" />
              <span>{repoNotice.text}</span>
              {repoNotice.url && (
                <a
                  href={repoNotice.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  View on GitHub
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              )}
            </span>
          </div>
        )}
        <div
          className="intake-actions"
          role="group"
          aria-label="Manage GitHub repositories"
          style={{ justifyContent: 'flex-start', gap: 10 }}
        >
          <button
            type="button"
            className={'btn' + (repoMode === 'add' ? ' primary' : '')}
            aria-expanded={repoMode === 'add'}
            disabled={repoBusy || busy}
            onClick={() => {
              setRepoError('')
              setRepoNotice(null)
              setRepoMode((m) => (m === 'add' ? 'none' : 'add'))
            }}
          >
            <Plus size={14} aria-hidden="true" /> Add existing repo
          </button>
          <button
            type="button"
            className={'btn' + (repoMode === 'create' ? ' primary' : '')}
            aria-expanded={repoMode === 'create'}
            disabled={repoBusy || busy}
            onClick={() => {
              setRepoError('')
              setRepoNotice(null)
              setRepoMode((m) => (m === 'create' ? 'none' : 'create'))
            }}
          >
            <Plus size={14} aria-hidden="true" /> Create new repo
          </button>
        </div>
        {repoMode === 'add' && (
          <div
            className="intake-fact"
            role="region"
            aria-label="Add existing GitHub repository"
            style={{ gap: 10 }}
          >
            <label>
              Repository (owner/repo)
              <input
                value={addRepoInput}
                maxLength={140}
                disabled={repoBusy}
                placeholder="owner/repository"
                onChange={(e) => setAddRepoInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    e.stopPropagation()
                    if (!repoBusy) void handleAddRepo()
                  }
                }}
              />
              <small className="field-hint">
                Enter an existing GitHub repository as owner/repo (for example,
                acme/watchhouse-app).
              </small>
            </label>
            {repoError && <p role="alert">{repoError}</p>}
            <div
              className="intake-actions"
              style={{ justifyContent: 'flex-start', gap: 10 }}
            >
              <button
                type="button"
                className="btn primary"
                disabled={repoBusy || !addRepoInput.trim()}
                onClick={() => void handleAddRepo()}
              >
                {repoBusy ? 'Adding…' : 'Add repository'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={repoBusy}
                onClick={() => {
                  setRepoMode('none')
                  setRepoError('')
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        {repoMode === 'create' && (
          <div
            className="intake-fact"
            role="region"
            aria-label="Create new GitHub repository"
            style={{ gap: 10 }}
          >
            <label>
              Repository name
              <input
                value={createName}
                maxLength={100}
                disabled={repoBusy}
                placeholder="my-new-service"
                onChange={(e) => setCreateName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    e.stopPropagation()
                    if (!repoBusy) void handleCreateRepo()
                  }
                }}
              />
              <small className="field-hint">
                Creates a new repository under the server&apos;s configured
                GitHub account with an initial README.
              </small>
            </label>
            <label>
              Description (optional)
              <input
                value={createDescription}
                maxLength={350}
                disabled={repoBusy}
                placeholder="Short summary of what this repository contains"
                onChange={(e) => setCreateDescription(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    e.stopPropagation()
                    if (!repoBusy) void handleCreateRepo()
                  }
                }}
              />
            </label>
            <label>
              Visibility
              <select
                value={createPrivate ? 'private' : 'public'}
                disabled={repoBusy}
                onChange={(e) =>
                  setCreatePrivate(e.target.value === 'private')
                }
              >
                <option value="private">Private</option>
                <option value="public">Public</option>
              </select>
            </label>
            {repoError && <p role="alert">{repoError}</p>}
            <div
              className="intake-actions"
              style={{ justifyContent: 'flex-start', gap: 10 }}
            >
              <button
                type="button"
                className="btn primary"
                disabled={repoBusy || !createName.trim()}
                onClick={() => void handleCreateRepo()}
              >
                {repoBusy ? 'Creating…' : 'Create repository'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={repoBusy}
                onClick={() => {
                  setRepoMode('none')
                  setRepoError('')
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </>
    )
  }
  function renderAutonomyAndTeamOptionals() {
    return (
      <>
        <details className="intake-optional">
          <summary>
            Autonomy &amp; Manager defaults (optional)
            {capsChanged && (
              <span className="intake-optional-value">
                {' '}
                · L{autonomyLevel} {levels[autonomyLevel]} →{' '}
                {managerModeForLevel(autonomyLevel)}
              </span>
            )}
          </summary>
          <div className="intake-optional-body">
            <label>
              Autonomy level
              <select
                value={autonomyLevel}
                onChange={(e) =>
                  setAutonomyLevel(Number(e.target.value) as AutonomyLevel)
                }
              >
                {levels.map((label, idx) => (
                  <option key={label} value={idx}>
                    L{idx} {label}
                  </option>
                ))}
              </select>
              <small className="field-hint">
                Default Manager mode:{' '}
                <b>{managerModeForLevel(autonomyLevel)}</b>
                {autonomyLevel === 4 &&
                !(Number(maxSpendUsd) > 0 && Number(maxTokens) > 0)
                  ? ' (requires positive spend & token caps; otherwise starts in Goal-driven).'
                  : ''}
              </small>
            </label>
            <div className="intake-optional-grid">
              <label>
                Spend cap (USD, optional)
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="No cap"
                  value={maxSpendUsd}
                  onChange={(e) => setMaxSpendUsd(e.target.value)}
                />
              </label>
              <label>
                Token cap (optional)
                <input
                  type="number"
                  min="0"
                  step="1"
                  placeholder="No cap"
                  value={maxTokens}
                  onChange={(e) => setMaxTokens(e.target.value)}
                />
              </label>
            </div>
          </div>
        </details>
        <details className="intake-optional">
          <summary>
            Team setup (optional)
            {openTeamAfter && (
              <span className="intake-optional-value">
                {' '}
                · Open after creation
              </span>
            )}
          </summary>
          <div className="intake-optional-body">
            <label className="intake-check">
              <input
                type="checkbox"
                checked={openTeamAfter}
                onChange={(e) => setOpenTeamAfter(e.target.checked)}
              />
              <span>
                Open &ldquo;Meet your team&rdquo; immediately after creation
              </span>
            </label>
            <small className="field-hint">
              Assign existing agents or add a starter team right away. Leave
              unchecked to open Live Office directly.
            </small>
          </div>
        </details>
      </>
    )
  }
  return (
    <Dialog
      title={pendingOpenId ? 'Project created' : titles[step]}
      close={cancel}
    >
      <div className="intake">
        {pendingOpenId ? (
          <div className="intake-list">
            <p className="team-alert error" role="alert">
              {createdWarning}
            </p>
            <div className="intake-actions">
              <button
                type="button"
                className="btn primary"
                onClick={() => saved(pendingOpenId)}
              >
                Open project
              </button>
            </div>
          </div>
        ) : step === 'choose' ? (
          <>
            <RuntimePicker
              runtime={data.runtime}
              onChange={onSelectRuntime}
              busy={runtimeBusy}
            />
            <Choices connected={!!repo} open={setStep} />
          </>
        ) : step === 'team' && activeHome ? (
          <>
            {createdWarning && (
              <p className="team-alert error" role="alert">
                {createdWarning}
              </p>
            )}
            <Team
              home={activeHome}
              runtime={data.runtime}
              denied={denied}
              close={() => (createdHome ? saved(createdHome.id) : close())}
              registry={() => {
                if (createdHome) refresh()
                visit('registry')
              }}
            />
          </>
        ) : (
          <form
            key={step}
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy && !blocked && !unavailable) void run(next)
            }}
          >
            <fieldset disabled={busy}>
              {step === 'github' && (
                <>
                  {repo ? (
                    <>
                      <label>
                        Authorized repository
                        <select
                          value={repo}
                          onChange={(e) => {
                            select(e.target.value)
                            discard(scan?.draftId)
                            setScan(null)
                            if (!home) setName('')
                          }}
                        >
                          {repositories.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <p>
                        Scan the default branch, package metadata, OpenSpec
                        files and open issue counts. No code will run.
                      </p>
                      <div className="intake-kicker">
                        <LockKeyhole />
                        Read-only access to this repository
                      </div>
                    </>
                  ) : (
                    <>
                      <h3>Connect GitHub on the server</h3>
                      <p>
                        Read-only GitHub repository import is not configured on
                        this server yet. Add or create a repository below, or
                        keep credentials out of project descriptions.
                      </p>
                      <TechDetails label="Server configuration">
                        <p>
                          Set <code>WATCHHOUSE_IMPORT_REPOS</code> and{' '}
                          <code>WATCHHOUSE_IMPORT_TOKEN</code> on the API server
                          for read-only access, then restart the API.
                        </p>
                      </TechDetails>
                      {!home && (
                        <button
                          type="button"
                          className="btn primary"
                          onClick={() => setStep('idea')}
                        >
                          Start from an idea
                        </button>
                      )}
                    </>
                  )}
                  {repo ? (
                    <details className="intake-optional">
                      <summary>Add or create another repository</summary>
                      <div className="intake-optional-body">
                        {renderRepoControls()}
                      </div>
                    </details>
                  ) : (
                    renderRepoControls()
                  )}
                </>
              )}
              {(step === 'idea' || step === 'review' || step === 'meeting') && (
                <>
                  {step !== 'meeting' && (
                    <label>
                      <span>Project name *</span>
                      <input
                        autoFocus
                        required
                        maxLength={90}
                        value={name}
                        disabled={attach}
                        placeholder="Atlas notifications"
                        onChange={(e) => setName(e.target.value)}
                      />
                    </label>
                  )}
                  <label>
                    <span>
                      {step === 'meeting'
                        ? 'Planning question'
                        : 'First goal' + (scan ? ' (optional)' : ' *')}
                    </span>
                    <textarea
                      rows={3}
                      maxLength={500}
                      required={!scan}
                      disabled={attach}
                      value={goal}
                      placeholder="What would you like the team to investigate?"
                      onChange={(e) => {
                        setGoal(e.target.value.replace(/[\r\n]+/g, ' '))
                        key(crypto.randomUUID())
                      }}
                    />
                  </label>
                </>
              )}
              {step === 'idea' && (
                <div className="intake-optional-list">
                  {entry !== 'choose' && (
                    <details className="intake-optional">
                      <summary>
                        Agent runtime
                        <span className="intake-optional-value">
                          {' '}
                          ·{' '}
                          {data.runtime.provider === 'bob'
                            ? 'Bob Shell (Local)'
                            : 'Remote server (DAM)'}
                        </span>
                      </summary>
                      <div className="intake-optional-body">
                        <RuntimePicker
                          runtime={data.runtime}
                          onChange={onSelectRuntime}
                          busy={runtimeBusy || busy}
                          compact
                        />
                      </div>
                    </details>
                  )}
                  <details className="intake-optional">
                    <summary>
                      GitHub repository (optional)
                      {selectedIdeaRepo && (
                        <span className="intake-optional-value">
                          {' '}
                          · {selectedIdeaRepo.name}
                        </span>
                      )}
                    </summary>
                    <div className="intake-optional-body">
                      <label>
                        Authorized repository
                        <select
                          value={ideaRepo}
                          onChange={(e) => {
                            setIdeaRepo(e.target.value)
                            if (scan) {
                              discard(scan.draftId)
                              setScan(null)
                            }
                          }}
                        >
                          <option value="">None — connect later</option>
                          {repositories.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                        <small className="field-hint">
                          {ideaRepo
                            ? 'Will be scanned (read-only) and attached when you create the project.'
                            : 'Skip for now or attach an authorized repository.'}
                        </small>
                      </label>
                      {renderRepoControls()}
                    </div>
                  </details>
                  {renderAutonomyAndTeamOptionals()}
                </div>
              )}
              {step === 'review' && (
                <>
                  {scan && (
                    <Findings
                      report={scan.report}
                      decisions={decisions}
                      change={review}
                    />
                  )}
                  {!attach && (
                    <div className="intake-optional-list">
                      {renderAutonomyAndTeamOptionals()}
                    </div>
                  )}
                </>
              )}
              {step === 'meeting' && home && (
                <MeetingPreview
                  meeting={home.meeting}
                  onReviewLimits={() => visit('registry')}
                  suffixText=" Starting queues two agent runs for a blind first round."
                />
              )}
              {error && <p role="alert">{error}</p>}
              <div className="intake-actions">
                <button type="button" className="btn" onClick={back}>
                  {step === 'review' || entry === 'choose' ? 'Back' : 'Cancel'}
                </button>
                {!unavailable && !blocked && (
                  <button className="btn primary" disabled={busy}>
                    {busy
                      ? step === 'github'
                        ? 'Scanning…'
                        : step === 'idea'
                          ? 'Creating…'
                          : 'Working…'
                      : step === 'github'
                        ? 'Authorize read-only scan'
                        : step === 'idea'
                          ? 'Create project'
                          : step === 'review'
                            ? attach
                              ? 'Connect repository'
                              : 'Create project'
                            : 'Start planning'}
                  </button>
                )}
              </div>
            </fieldset>
          </form>
        )}
      </div>
    </Dialog>
  )
}
