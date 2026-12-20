import { ReviewHistory } from '../onboarding/Report.tsx'
import { useEffect, useState } from 'react'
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
  behaviorMismatchDriftFixture,
  memoryFixture,
  replacementHandoffFixture,
  untrustedLessonFixture,
} from '../../contracts/memory-fixtures.ts'
import type {
  DriftConflict,
  MemoryRecord,
  MemorySnapshot,
  MemorySourceRef,
  OnboardingReport,
  RecallBundle,
} from '../../contracts/memory-v1.ts'
import { Panel } from './Panel'
import { ApiError, httpsUrl } from './shared'
import { loadLive, type Scope } from './client'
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
const dateFormat = new Intl.DateTimeFormat('en', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})
function date(value: string | number) {
  return dateFormat.format(new Date(value))
}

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
      <time dateTime={source.recordedAt}>{date(source.recordedAt)}</time>
    </span>
  )
}
function Drift({ conflict: d }: { conflict: DriftConflict }) {
  return (
    <article className="mem-card mem-drift">
      <div className="mem-line">
        <GitCompareArrows aria-hidden="true" />
        Code vs. spec drift{' '}
        <span className="mem-tag mem-warning">Unresolved</span>
      </div>
      <h2>{d.title}</h2>
      <p>{d.summary}</p>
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
      <small>Read-only · Scanned {date(r.scannedAt)}</small>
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
}: {
  record: MemoryRecord
  nowMs: number
  records: Map<string, MemoryRecord>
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
  return (
    <article
      id={'memory-' + r.id}
      tabIndex={-1}
      className="mem-card mem-record"
    >
      <div className="mem-line">
        <b>{layers[r.layer]}</b>
        {r.kind === 'failed_approach' && (
          <span className="mem-tag mem-warning">Dead end</span>
        )}
        {r.kind === 'open_question' && (
          <span className="mem-tag">Open question</span>
        )}
        {r.trustStatus === 'untrusted_evidence' ? (
          <span className="mem-tag mem-warning">
            <ShieldAlert aria-hidden="true" />
            Untrusted evidence · Policy writes blocked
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
        <time dateTime={r.createdAt}>{date(r.createdAt)}</time>
      </div>
      <h2>{r.title}</h2>
      <p>{r.summary}</p>
      {r.layer === 'private_note' && (
        <div className="mem-line mem-expiry">
          <Clock3 aria-hidden="true" />
          {expiryLabel(r, nowMs)} · {date(expiresAtMs(r))} UTC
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
    </article>
  )
}

type Result = { data: MemorySnapshot | RecallBundle; receivedAt: number }

function Results({
  result,
  scope,
  layer,
}: {
  result: Result
  scope: Scope
  layer: string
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
      ? filteredSnapshot(data, scope.projectId, scope.query, nowMs)
      : data
  const all = 'records' in scoped ? scoped.records : recallRecords(scoped)
  const rows = all.filter(
    (r) => (layer === 'all' || r.layer === layer) && expiresAtMs(r) > nowMs,
  )
  const records = new Map(rows.map((r) => [r.id, r]))
  const reports = 'onboardingReports' in scoped ? scoped.onboardingReports : []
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
            <RecordCard key={r.id} record={r} records={records} nowMs={nowMs} />
          ))}
          {!rows.length && (
            <p className="mem-card">No matching records in this project.</p>
          )}
        </div>
        {reports.length > 0 && (
          <aside className="mem-stack">
            {reports.map((r) => (
              <Onboarding key={r.scannedAt} report={r} />
            ))}
          </aside>
        )}
      </div>
    </>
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
  })
  const [draft, setDraft] = useState('')
  const [layer, setLayer] = useState('all')
  const [error, setError] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  function change(next: Scope) {
    setResult(null)
    setError('')
    setScope(next)
    setDraft(next.query)
  }
  useEffect(() => {
    if (fixture) {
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
            setScope({
              ...scope,
              projectId:
                data.projects.find((p) => p.id === initialProject)?.id ??
                data.projects[0].id,
            })
            return
          }
        }
        setResult({ data, receivedAt: Date.now() })
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setProjects([])
        setDraft('')
        setError(
          err instanceof ApiError
            ? err.message
            : 'Unable to verify live memory. No data displayed.',
        )
      })
    return () => controller.abort()
  }, [scope, fixture])
  return (
    <div className="mem-browser">
      {live && result && !scope.recall && scope.projectId && (
        <ReviewHistory
          key={scope.projectId}
          projectId={scope.projectId}
          onDenied={() => {
            setResult(null)
            setProjects([])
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
                    change({ ...scope, recall, query: '' })
                  }}
                >
                  {recall ? 'Replacement recall' : 'Project memory'}
                </button>
              ))}
            </div>
            <select
              aria-label="Memory project"
              value={scope.projectId}
              onChange={(e) =>
                change({ ...scope, projectId: e.target.value, query: '' })
              }
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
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
                  ? { projectId: '', query: '', recall: false }
                  : { ...scope },
              )
            }
          >
            <RefreshCw aria-hidden="true" />
            {error ? 'Retry' : 'Refresh'}
          </button>
        )}
      </div>
      {error ? (
        <p role="alert" className="mem-card mem-caution">
          {error}
        </p>
      ) : !result ? (
        <p role="status">Loading memory…</p>
      ) : !projects.length ? (
        <p role="status">No projects available.</p>
      ) : (
        <Results result={result} scope={scope} layer={layer} />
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
