import { Manager } from './Manager.tsx'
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
import { Dialog, Pixel } from '../office/presentation.tsx'
import { onboardingClient, SetupError } from './client.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import { Findings } from './Report.tsx'
import { Team } from './Team.tsx'
import { MeetingPreview } from './MeetingPreview.tsx'
import './setup.css'

export type Entry = 'choose' | 'idea' | 'github' | 'team' | 'meeting'
export type Destination = 'memory' | 'registry' | 'rooms' | 'inbox'
const levels = ['Observe', 'Suggest', 'Develop', 'Deliver', 'Operate']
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
  const [step, setStep] = useState<Entry | 'review' | 'confirm'>(entry)
  const [controller] = useState(() => new AbortController())
  const api = onboardingClient(controller.signal)
  const [repositories, setRepositories] = useState(data.repositories)
  const [repo, select] = useState(data.repositories[0]?.id ?? '')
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
  const [decisions, review] = useState<Decision[]>([])
  const [busy, work] = useState(false)
  const [error, fail] = useState('')
  const [preview, plan] = useState<{
    previewId: string
    existingId: string | null
    key: string
  } | null>(null)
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
        if (!home) setName('')
        select(match.id)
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
        ? `${verb} ${repoFullName} and selected it for scanning.`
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
    if (busy && (step === 'confirm' || step === 'meeting')) return
    for (const draftId of [scan?.draftId, preview?.previewId])
      if (draftId)
        void onboardingClient(AbortSignal.timeout(3000))
          .discard(draftId)
          .catch(() => {})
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
        plan(null)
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
  function back() {
    fail('')
    if (step === 'confirm') {
      discard(preview?.previewId)
      plan(null)
      setStep('review')
    } else if (step === 'review') {
      setStep(scan ? 'github' : 'idea')
    } else if (entry === 'choose') {
      discard(scan?.draftId)
      setScan(null)
      review([])
      setName('')
      setStep('choose')
    } else cancel()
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
    } else if (step === 'idea') setStep('review')
    else if (step === 'review') {
      const response = await api.preview({
        revision: revision < 0 ? data.revision : revision,
        draftId: scan?.draftId ?? null,
        projectId: attach ? home.id : null,
        name: name.trim(),
        goal: goal.trim(),
        decisions,
      })
      plan({ ...response, key: crypto.randomUUID() })
      setStep('confirm')
    } else if (step === 'confirm' && preview) {
      if (preview.existingId) {
        discard(scan?.draftId)
        saved(preview.existingId)
        return
      }
      const result = await api.confirm(preview.previewId, preview.key)
      saved(result.projectId)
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
    review: scan ? 'Review assumptions' : 'Review project',
    confirm: attach ? 'Confirm repository' : 'Confirm project',
    team: 'Meet your team',
    meeting: 'First planning meeting',
  }
  const unavailable = step === 'github' && !repo
  const blocked = step === 'meeting' && !!home?.meeting.blockers.length
  return (
    <Dialog title={titles[step]} close={cancel}>
      <div className="intake">
        {step === 'choose' ? (
          <>
            <RuntimePicker
              runtime={data.runtime}
              onChange={onSelectRuntime}
              busy={runtimeBusy}
            />
            <Choices connected={!!repo} open={setStep} />
          </>
        ) : step === 'team' && home ? (
          <Team
            home={home}
            runtime={data.runtime}
            denied={denied}
            close={close}
            registry={() => visit('registry')}
          />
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
                  {repoNotice && (
                    <div
                      role="status"
                      className="team-alert ok"
                      aria-live="polite"
                    >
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
                      className={
                        'btn' + (repoMode === 'create' ? ' primary' : '')
                      }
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
                          Enter an existing GitHub repository as owner/repo (for
                          example, acme/watchhouse-app).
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
                          Creates a new repository under the server&apos;s
                          configured GitHub account with an initial README.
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
              )}
              {(step === 'idea' || step === 'review' || step === 'meeting') && (
                <>
                  {step === 'idea' && entry !== 'choose' && (
                    <RuntimePicker
                      runtime={data.runtime}
                      onChange={onSelectRuntime}
                      busy={runtimeBusy || busy}
                    />
                  )}
                  {step !== 'meeting' && (
                    <label>
                      Project name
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
                    {step === 'meeting'
                      ? 'Planning question'
                      : 'First goal' + (scan ? ' (optional)' : '')}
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
              {step === 'review' &&
                (scan ? (
                  <Findings
                    report={scan.report}
                    decisions={decisions}
                    change={review}
                  />
                ) : (
                  <p>
                    You can attach a repository and assign people after saving
                    this brief.
                  </p>
                ))}
              {step === 'confirm' && preview && (
                <>
                  <h3>{name}</h3>
                  <p>{goal}</p>
                  {preview.existingId ? (
                    <p>This repository is already in your portfolio.</p>
                  ) : (
                    <>
                      {scan && (() => {
                        const openQuestions = decisions.filter(
                          (d) =>
                            d.status === 'open' &&
                            scan.report.findings.some(
                              (f) => f.id === d.id && f.category === 'Assumption',
                            ),
                        ).length
                        return (
                          <p>
                            {scan.report.repository.name} ·{' '}
                            {scan.report.revision.slice(0, 8)} ·{' '}
                            {openQuestions}{' '}
                            {openQuestions === 1
                              ? 'open question'
                              : 'open questions'}
                          </p>
                        )
                      })()}
                      <div className="intake-fact">
                        {attach
                          ? 'Keep existing team, brief and limits.'
                          : 'Observe only · No agents assigned · No spend cap'}
                      </div>
                      <p>No runs or GitHub writes will start.</p>
                    </>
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
                  {step === 'review' || step === 'confirm' || entry === 'choose'
                    ? 'Back'
                    : 'Cancel'}
                </button>
                {!unavailable && !blocked && (
                  <button className="btn primary" disabled={busy}>
                    {busy
                      ? step === 'github'
                        ? 'Scanning…'
                        : 'Working…'
                      : step === 'github'
                        ? 'Authorize read-only scan'
                        : step === 'idea'
                          ? 'Review brief'
                          : step === 'review'
                            ? attach
                              ? 'Continue to connect repository'
                              : 'Continue to add project'
                            : step === 'meeting'
                              ? 'Start planning'
                              : preview?.existingId
                                ? 'Open project'
                                : attach
                                  ? 'Connect repository'
                                  : 'Add project'}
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
