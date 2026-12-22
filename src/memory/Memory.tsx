import { ReviewHistory } from '../onboarding/Report.tsx'
import { useEffect, useId, useRef, useState } from 'react'
import {
  BookOpen,
  Clock3,
  GitCompareArrows,
  Link2,
  LockKeyhole,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react'
import {
  memoryFixture,
  replacementHandoffFixture,
  untrustedLessonFixture,
  behaviorMismatchDriftFixture,
} from '../../contracts/memory-fixtures.ts'
import type {
  DriftConflict,
  MemoryRecord,
  MemorySnapshot,
  MemorySourceRef,
  OnboardingReport,
  RecallBundle,
} from '../../contracts/memory-v1.ts'
import { registryClient } from '../registry/client.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { MarkdownBlock, TechDetails } from '../ui/MarkdownBlock.tsx'
import { OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import { Panel } from './Panel'
import { ApiError, httpsUrl } from './shared'
import { createPrivateNote, loadLive, type Scope } from './client'
import {
  buildRecall,
  expiresAtMs,
  expiryLabel,
  filteredSnapshot,
  layers,
  recallRecords,
} from './validation'

const fixtures: Record<string, () => MemorySnapshot> = {
  Overview: memoryFixture,
  'Replacement handoff': replacementHandoffFixture,
  'Untrusted lesson': untrustedLessonFixture,
  'Code vs. spec drift': behaviorMismatchDriftFixture,
}

type AgentInfo = {
  name: string
  role?: string
}

function formatAgentLabel(bindingId: string, agentInfo: Map<string, AgentInfo>): string {
  const info = agentInfo.get(bindingId)
  if (!info) return bindingId
  return info.role ? `${info.name} (${info.role})` : info.name
}

const memoryLayersHelp = (
  <div>
    <strong>Four memory layers</strong>
    <ul style={{ margin: '6px 0 0', paddingLeft: 16 }}>
      <li>
        <strong>Private notes:</strong> Working notes for one agent. Expire
        after 30 days and are excluded from replacement handoffs.
      </li>
      <li>
        <strong>Assignment handoffs:</strong> Verified progress, dead ends, and
        next checks passed to the next agent on a task.
      </li>
      <li>
        <strong>Project decisions:</strong> Approved decisions and failed
        experiments scoped to this project.
      </li>
      <li>
        <strong>Organization lessons:</strong> Reviewed lessons safe to reuse
        across projects.
      </li>
    </ul>
  </div>
)

function Citation({ source }: { source: MemorySourceRef }) {
  return (
    <span className="mem-source">
      <Link2 aria-hidden="true" />
      {httpsUrl(source.uri) ? (
        <a href={source.uri} target="_blank" rel="noopener noreferrer">
          {source.label}
        </a>
      ) : (
        <span>{source.label}</span>
      )}
      <Timestamp value={source.recordedAt} />
    </span>
  )
}
function Drift({ conflict: d }: { conflict: DriftConflict }) {
  return (
    <article className="mem-card mem-drift">
      <div className="mem-line">
        <GitCompareArrows aria-hidden="true" />
        Code vs. spec drift{' '}
        <HelpTip
          label="About code vs. spec drift"
          align="left"
          content="Observed code behavior differs from the approved spec. Drift stays flagged as unresolved until a reviewer updates either the code or the spec."
        />
        <span className="mem-tag mem-warning">Unresolved</span>
      </div>
      <h2>{d.title}</h2>
      <MarkdownBlock content={d.summary} />
      <div className="mem-comparison">
        <div>
          <b>Observed code</b>
          <Citation source={d.observedCodeRef} />
        </div>
        <div>
          <b>Approved spec</b>
          <Citation source={d.approvedSpecRef} />
        </div>
      </div>
    </article>
  )
}
function Facts({
  title,
  items,
  tone,
}: {
  title: string
  items: string[]
  tone?: string
}) {
  if (!items.length) return null
  return (
    <div className="mem-facts">
      <h3 className={tone}>{title}</h3>
      <ul>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  )
}
function Onboarding({ report: r }: { report: OnboardingReport }) {
  return (
    <section className="mem-card mem-report">
      <div className="mem-line">
        <BookOpen aria-hidden="true" />
        <h2>Onboarding report</h2>
      </div>
      <small>
        Read-only · Scanned <Timestamp value={r.scannedAt} />
      </small>
      <Facts title="Architecture" items={r.architectureSummary} />
      <Facts title="Dependencies" items={r.dependencies} />
      <Facts title="Test entry points" items={r.testEntryPoints} />
      <Facts title="Risks" items={r.risks} />
      <Facts
        title="Unverified inferences"
        tone="mem-caution"
        items={r.unverifiedInferences}
      />
    </section>
  )
}

function RecordCard({
  record: r,
  nowMs,
  records,
  agentInfo,
}: {
  record: MemoryRecord
  nowMs: number
  records: Map<string, MemoryRecord>
  agentInfo: Map<string, AgentInfo>
}) {
  function related(label: string, id: string | null) {
    if (!id) return null
    const target = records.get(id)
    return (
      <div className="mem-related">
        {label}{' '}
        {target ? (
          <a href={'#memory-' + encodeURIComponent(id)}>{target.title}</a>
        ) : (
          <span>{id} · Outside results</span>
        )}
      </div>
    )
  }
  const resolvedAgent = r.bindingId
    ? formatAgentLabel(r.bindingId, agentInfo)
    : null
  return (
    <article
      id={'memory-' + r.id}
      tabIndex={-1}
      className="mem-card mem-record"
    >
      <div className="mem-line">
        <b>{layers[r.layer]}</b>
        {r.bindingId && (
          <span className="mem-tag" title={r.bindingId}>
            Agent {resolvedAgent}
          </span>
        )}
        {r.assignmentId && (
          <span className="mem-tag">Assignment {r.assignmentId}</span>
        )}
        {r.kind === 'failed_approach' && (
          <span className="mem-tag mem-warning">Dead end</span>
        )}
        {r.kind === 'open_question' && (
          <span className="mem-tag">Open question</span>
        )}
        {r.trustStatus === 'untrusted_evidence' ? (
          <span className="mem-tag mem-warning">
            <ShieldAlert aria-hidden="true" />
            Untrusted external evidence · Read-only
          </span>
        ) : (
          <span
            className={
              'mem-tag ' +
              (r.trustStatus === 'reviewed' ? 'mem-reviewed' : 'mem-warning')
            }
          >
            {r.trustStatus === 'reviewed' ? 'Reviewed' : 'Superseded'}
          </span>
        )}
        <Timestamp value={r.createdAt} />
      </div>
      <h2>{r.title}</h2>
      <MarkdownBlock content={r.summary} />
      {r.layer === 'private_note' && (
        <div className="mem-line mem-expiry">
          <Clock3 aria-hidden="true" />
          <span>{expiryLabel(r, nowMs)}</span>
          <Timestamp value={expiresAtMs(r)} />
        </div>
      )}
      {related('Supersedes', r.supersedesId)}
      {related('Superseded by', r.supersededById)}
      <Facts
        title="Verified progress"
        tone="mem-success"
        items={r.verifiedProgress}
      />
      <Facts
        title="Dead ends · Failed options"
        tone="mem-caution"
        items={r.failedOptions}
      />
      <Facts title="Open questions" items={r.openQuestions} />
      {r.nextCheck && (
        <div className="mem-next">
          <b>Next check</b> {r.nextCheck}
        </div>
      )}
      <div className="mem-foot">
        {r.sources.map((s, i) => (
          <Citation key={i} source={s} />
        ))}
        <small>
          {r.confidence} confidence{r.reviewedBy && ' · ' + r.reviewedBy}
        </small>
      </div>
      <div style={{ marginTop: 10 }}>
        <TechDetails label="Technical details">
          <div>
            Record ID: <code>{r.id}</code>
          </div>
          {r.bindingId && (
            <div>
              Agent binding ID: <code>{r.bindingId}</code>
            </div>
          )}
          {r.assignmentId && (
            <div>
              Assignment ID: <code>{r.assignmentId}</code>
            </div>
          )}
          {r.supersedesId && (
            <div>
              Supersedes ID: <code>{r.supersedesId}</code>
            </div>
          )}
          {r.supersededById && (
            <div>
              Superseded by ID: <code>{r.supersededById}</code>
            </div>
          )}
          {r.policyWriteBlocked && (
            <div>Policy updates from this record are disabled.</div>
          )}
        </TechDetails>
      </div>
    </article>
  )
}

type Result = { data: MemorySnapshot | RecallBundle; receivedAt: number }

function Results({
  result,
  scope,
  layer,
  live,
  agentInfo,
}: {
  result: Result
  scope: Scope
  layer: string
  live: boolean
  agentInfo: Map<string, AgentInfo>
}) {
  const { data, receivedAt } = result
  const snapshotMs = Date.parse(
    'snapshotAt' in data ? data.snapshotAt : data.generatedAt,
  )
  const [clock, setClock] = useState(Date.now)
  // Anchor to server time (or the synthetic fixture clock), then advance by elapsed time.
  const nowMs = snapshotMs + Math.max(0, clock - receivedAt)
  const scoped =
    'records' in data
      ? filteredSnapshot(
          data,
          scope.projectId,
          scope.query,
          nowMs,
          scope.bindingId,
        )
      : data
  const all = 'records' in scoped ? scoped.records : recallRecords(scoped)
  const rows = all.filter(
    (r) => (layer === 'all' || r.layer === layer) && expiresAtMs(r) > nowMs,
  )
  const records = new Map(rows.map((r) => [r.id, r]))
  // In live mode, onboarding reports live inside the single collapsible ReviewHistory section.
  const reports =
    !live && 'onboardingReports' in scoped ? scoped.onboardingReports : []
  const conflicts = scoped.driftConflicts.filter(
    (d) => d.status === 'unresolved',
  )
  const nextExpiry = all.reduce(
    (ms, r) => (expiresAtMs(r) > nowMs ? Math.min(ms, expiresAtMs(r)) : ms),
    Infinity,
  )
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return
    const timer = setTimeout(
      () => setClock(Date.now()),
      Math.max(1, Math.min(nextExpiry - nowMs, 60000)),
    )
    return () => clearTimeout(timer)
  }, [nextExpiry, nowMs])
  return (
    <>
      <div className="mem-summary" role="status">
        <b>
          {rows.length} {rows.length === 1 ? 'record' : 'records'}
          {scope.query && ' for “' + scope.query + '”'}
        </b>
        {scope.recall && (
          <span className="mem-line">
            <LockKeyhole aria-hidden="true" />
            Private notes excluded
          </span>
        )}
      </div>
      {conflicts.map((d) => (
        <Drift key={d.id} conflict={d} />
      ))}
      <div className={reports.length ? 'mem-columns' : ''}>
        <div className="mem-stack">
          {rows.map((r) => (
            <RecordCard
              key={r.id}
              record={r}
              records={records}
              nowMs={nowMs}
              agentInfo={agentInfo}
            />
          ))}
          {!rows.length && (
            <p className="mem-card">No matching records in this project.</p>
          )}
        </div>
        {reports.length > 0 && (
          <aside className="mem-stack">
            {reports.map((r) => (
              <Onboarding key={`${r.projectId}:${r.scannedAt}`} report={r} />
            ))}
          </aside>
        )}
      </div>
    </>
  )
}

function PrivateNoteForm({
  projectId,
  defaultBindingId,
  bindings,
  agentInfo,
  onSaved,
}: {
  projectId: string
  defaultBindingId: string
  bindings: string[]
  agentInfo: Map<string, AgentInfo>
  onSaved: (bindingId: string) => void
}) {
  const listId = useId()
  const abortRef = useRef<AbortController | null>(null)
  const [bindingId, setBindingId] = useState(defaultBindingId)
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  const [noteError, setNoteError] = useState('')
  useEffect(() => () => abortRef.current?.abort(), [])
  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const trimmedBinding = bindingId.trim()
    const trimmedTitle = title.trim()
    const trimmedSummary = summary.trim()
    if (!trimmedBinding || !trimmedTitle || !trimmedSummary) {
      setStatus('')
      setNoteError('Agent, title, and summary are required.')
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setSaving(true)
    setStatus('')
    setNoteError('')
    try {
      await createPrivateNote(
        {
          projectId,
          bindingId: trimmedBinding,
          title: trimmedTitle,
          summary: trimmedSummary,
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      setTitle('')
      setSummary('')
      setStatus(
        'Private note saved. It expires after 30 days and is excluded from replacement recall.',
      )
      onSaved(trimmedBinding)
    } catch (err) {
      if (controller.signal.aborted) return
      setNoteError(
        err instanceof ApiError
          ? err.message
          : 'Unable to save private note.',
      )
    } finally {
      if (!controller.signal.aborted) setSaving(false)
    }
  }
  const selectedName = bindingId.trim()
    ? agentInfo.get(bindingId.trim())
    : undefined
  return (
    <details className="mem-card" style={{ marginBottom: 16 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
        Add agent private note
      </summary>
      <form
        className="mem-stack"
        style={{ gap: 10, marginTop: 12 }}
        onSubmit={handleSubmit}
      >
        <p className="mem-line" style={{ margin: 0 }}>
          <span>
            Private notes expire after 30 days and are excluded from replacement
            recall.
          </span>
          <HelpTip
            label="About private notes"
            align="left"
            content="Private notes stay scoped to a single agent and project. They are automatically purged after 30 days and never appear in replacement handoff bundles."
          />
        </p>
        <label className="mem-stack" style={{ gap: 4 }}>
          <span>Agent</span>
          <input
            type="text"
            list={listId}
            value={bindingId}
            onChange={(e) => setBindingId(e.target.value)}
            placeholder="Select or enter an agent"
            required
          />
          {selectedName && (
            <small className="muted">
              Selected: {selectedName.name}
              {selectedName.role ? ` (${selectedName.role})` : ''}
            </small>
          )}
          <datalist id={listId}>
            {bindings.map((id) => (
              <option
                key={id}
                value={id}
                label={formatAgentLabel(id, agentInfo)}
              />
            ))}
          </datalist>
        </label>
        <label className="mem-stack" style={{ gap: 4 }}>
          <span>Title</span>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Short note title"
            required
          />
        </label>
        <label className="mem-stack" style={{ gap: 4 }}>
          <span>Summary</span>
          <textarea
            rows={3}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Working note scoped strictly to this agent and project"
            required
          />
        </label>
        <div className="mem-line">
          <button type="submit" className="btn" disabled={saving}>
            {saving ? 'Saving…' : 'Save private note'}
          </button>
          {status && <span role="status">{status}</span>}
          {noteError && (
            <span role="alert" className="mem-caution">
              {noteError}
            </span>
          )}
        </div>
      </form>
    </details>
  )
}

function Browser({
  live,
  scenario,
  initialProject,
}: {
  live: boolean
  scenario: string
  initialProject?: string
}) {
  const [fixture] = useState(() =>
    live ? null : { data: fixtures[scenario](), receivedAt: Date.now() },
  )
  const [projects, setProjects] = useState<MemorySnapshot['projects']>(
    fixture?.data.projects ?? [],
  )
  const [scope, setScope] = useState<Scope>({
    projectId: projects[0]?.id ?? '',
    query: '',
    recall: !live && scenario === 'Replacement handoff',
    bindingId: '',
  })
  const [seenBindings, setSeenBindings] = useState<string[]>([])
  const [agentInfo, setAgentInfo] = useState<Map<string, AgentInfo>>(
    () => new Map(),
  )
  const [draft, setDraft] = useState('')
  const [layer, setLayer] = useState('all')
  const [error, setError] = useState('')
  const [authRequired, setAuthRequired] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  function change(next: Scope) {
    setResult(null)
    setError('')
    setAuthRequired(false)
    if (next.projectId !== scope.projectId) setSeenBindings([])
    setScope(next)
    setDraft(next.query)
  }
  function recordBindings(data: MemorySnapshot | RecallBundle, projectId: string) {
    if (!('records' in data)) return
    const incoming = data.records
      .filter((r) => !projectId || r.projectId === projectId)
      .map((r) => r.bindingId)
      .filter((id): id is string => id !== null)
    if (!incoming.length) return
    setSeenBindings((prev) =>
      [...new Set([...prev, ...incoming])].sort((a, b) => a.localeCompare(b)),
    )
  }
  const bindingOptions = scope.bindingId
    ? [...new Set([...seenBindings, scope.bindingId])].sort((a, b) =>
        a.localeCompare(b),
      )
    : seenBindings
  useEffect(() => {
    if (!live || authRequired) return
    const controller = new AbortController()
    void registryClient(controller.signal)
      .load()
      .then((snap) => {
        if (controller.signal.aborted) return
        const profiles = new Map(snap.profiles.map((pr) => [pr.id, pr.name]))
        const discovered = new Map(
          snap.discoveredAgents.map((a) => [a.damAgentId, a.displayLabel]),
        )
        const next = new Map<string, AgentInfo>()
        for (const b of snap.bindings) {
          const name = profiles.get(b.profileId) ?? discovered.get(b.damAgentId)
          if (name) next.set(b.bindingId, { name, role: b.role })
        }
        setAgentInfo(next)
      })
      .catch(() => {
        // Non-fatal: fall back to raw binding IDs if registry lookup fails.
      })
    return () => controller.abort()
  }, [live, authRequired])
  useEffect(() => {
    if (fixture) {
      recordBindings(fixture.data, scope.projectId)
      setResult({
        data: scope.recall
          ? buildRecall(fixture.data, scope.projectId, scope.query)
          : fixture.data,
        receivedAt: fixture.receivedAt,
      })
      return
    }
    const controller = new AbortController()
    loadLive(scope, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        if (!scope.projectId && 'projects' in data) {
          setProjects(data.projects)
          if (data.projects.length) {
            const nextProjectId =
              data.projects.find((p) => p.id === initialProject)?.id ??
              data.projects[0].id
            setScope({
              ...scope,
              projectId: nextProjectId,
            })
            return
          }
        }
        recordBindings(data, scope.projectId)
        setResult({ data, receivedAt: Date.now() })
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setProjects([])
        setSeenBindings([])
        setDraft('')
        const is401 = err instanceof ApiError && err.status === 401
        setAuthRequired(is401)
        setError(
          err instanceof ApiError
            ? err.message
            : 'Unable to verify live memory. No data displayed.',
        )
      })
    return () => controller.abort()
  }, [scope, fixture, initialProject])
  const fallbackReports =
    live && result?.data && 'onboardingReports' in result.data
      ? result.data.onboardingReports.filter(
          (r) => r.projectId === scope.projectId,
        )
      : []
  return (
    <div className="mem-browser">
      {live && !scope.recall && scope.projectId && projects.length > 0 && !error && (
        <ReviewHistory
          key={'review-' + scope.projectId}
          projectId={scope.projectId}
          fallbackReports={fallbackReports}
          onDenied={() => {
            setResult(null)
            setProjects([])
            setSeenBindings([])
            setAuthRequired(true)
            setError('Owner session required.')
          }}
        />
      )}
      <div className="mem-controls">
        {projects.length > 0 && (
          <>
            <div className="mem-modes">
              {[false, true].map((recall) => (
                <button
                  key={String(recall)}
                  aria-pressed={recall === scope.recall}
                  onClick={() => {
                    setLayer('all')
                    change({ ...scope, recall, query: '', bindingId: '' })
                  }}
                >
                  {recall ? 'Replacement recall' : 'Project memory'}
                </button>
              ))}
            </div>
            <HelpTip
              label="About replacement recall"
              align="left"
              content="Project memory shows all active records for this project. Replacement recall builds a safe handoff bundle for an incoming agent and always excludes private notes."
            />
            <select
              aria-label="Memory project"
              value={scope.projectId}
              onChange={(e) =>
                change({
                  ...scope,
                  projectId: e.target.value,
                  query: '',
                  bindingId: '',
                })
              }
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <span className="mem-line" style={{ gap: 4 }}>
              <select
                aria-label="Memory layer"
                value={layer}
                onChange={(e) => setLayer(e.target.value)}
              >
                <option value="all">All layers</option>
                {Object.entries(layers).map(
                  ([id, name]) =>
                    (!scope.recall || id !== 'private_note') && (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ),
                )}
              </select>
              <HelpTip
                label="About the 4 memory layers"
                content={memoryLayersHelp}
              />
            </span>
            {!scope.recall && (
              <select
                aria-label="Memory agent"
                value={scope.bindingId ?? ''}
                onChange={(e) =>
                  change({ ...scope, bindingId: e.target.value })
                }
              >
                <option value="">All agents</option>
                {bindingOptions.map((id) => (
                  <option key={id} value={id}>
                    {formatAgentLabel(id, agentInfo)}
                  </option>
                ))}
              </select>
            )}
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault()
                change({ ...scope, query: draft.trim() })
              }}
            >
              <Search aria-hidden="true" />
              <input
                type="search"
                aria-label="Search memory"
                placeholder="Search memory"
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value)
                  if (!e.target.value && scope.query)
                    change({ ...scope, query: '' })
                }}
              />
              <button>Search</button>
            </form>
          </>
        )}
        {live && (
          <button
            className="mem-refresh"
            onClick={() =>
              change(
                error
                  ? { projectId: '', query: '', recall: false, bindingId: '' }
                  : { ...scope },
              )
            }
          >
            <RefreshCw aria-hidden="true" />
            {error ? 'Retry' : 'Refresh'}
          </button>
        )}
      </div>
      {live && !scope.recall && scope.projectId && projects.length > 0 && !error && (
        <PrivateNoteForm
          key={'private-note-' + scope.projectId}
          projectId={scope.projectId}
          defaultBindingId={scope.bindingId ?? ''}
          bindings={bindingOptions}
          agentInfo={agentInfo}
          onSaved={(savedBinding) => {
            setSeenBindings((prev) =>
              [...new Set([...prev, savedBinding])].sort((a, b) =>
                a.localeCompare(b),
              ),
            )
            change({ ...scope })
          }}
        />
      )}
      {error ? (
        <div className="mem-stack">
          {live && authRequired ? (
            <OwnerAuthPrompt
              title="Sign in to view team memory"
              description="Enter your local owner secret to load live handoffs, decisions, and evidence for your projects."
              onSignedIn={() => {
                setAuthRequired(false)
                change({
                  projectId: '',
                  query: '',
                  recall: false,
                  bindingId: '',
                })
              }}
            />
          ) : (
            <p role="alert" className="mem-card mem-caution">
              {error}
            </p>
          )}
        </div>
      ) : !result ? (
        <p role="status">Loading memory…</p>
      ) : !projects.length ? (
        <p role="status">No projects available.</p>
      ) : (
        <Results
          result={result}
          scope={scope}
          layer={layer}
          live={live}
          agentInfo={agentInfo}
        />
      )}
    </div>
  )
}
export function Memory({
  initialProject,
  back,
  live: controlledLive,
  onLiveChange,
}: {
  initialProject?: string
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
  const [scenario, setScenario] = useState('Overview')
  return (
    <Panel
      back={back}
      title="Team memory"
      sourceLabel="Memory"
      liveLabel="Live memory"
      live={live}
      onLive={setLive}
      scenarios={Object.keys(fixtures)}
      scenario={scenario}
      onScenario={setScenario}
      subtitle="Review handoffs, decisions and evidence for one project at a time."
    >
      <Browser
        initialProject={initialProject}
        key={live ? 'live' : scenario}
        live={live}
        scenario={scenario}
      />
    </Panel>
  )
}
