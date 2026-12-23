import { ReviewHistory } from '../onboarding/Report.tsx'
import { useEffect, useRef, useState } from 'react'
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
  MemoryKind,
  MemoryRecord,
  MemorySnapshot,
  MemorySourceRef,
  MemoryTrustStatus,
  OnboardingReport,
  RecallBundle,
} from '../../contracts/memory-v1.ts'
import { registryClient } from '../registry/client.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { MarkdownBlock, TechDetails } from '../ui/MarkdownBlock.tsx'
import {
  sanitizeNoteHtmlToMarkdown,
  summarizeStructuredJson,
} from '../ui/format.ts'
import { OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import { Panel } from './Panel'
import { ApiError, httpsUrl } from './shared'
import {
  createPrivateNote,
  loadLive,
  resolveDriftConflict,
  type Scope,
} from './client'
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

function isExternalEvidenceRecord(record: MemoryRecord): boolean {
  return (
    record.kind === 'research_evidence' ||
    record.sources.some((s) => s.kind === 'research')
  )
}

function prepareMemoryBody(raw: string): {
  markdown: string
  prettyJson: string | null
  rawJson: string | null
} {
  const parsed = summarizeStructuredJson(raw, 400)
  if (parsed.isJson) {
    return {
      markdown: sanitizeNoteHtmlToMarkdown(parsed.summary),
      prettyJson: parsed.pretty,
      rawJson: parsed.pretty ? null : raw,
    }
  }
  return {
    markdown: sanitizeNoteHtmlToMarkdown(raw),
    prettyJson: null,
    rawJson: null,
  }
}

const kindLabels: Record<MemoryKind, string> = {
  handoff: 'Handoff',
  decision: 'Decision',
  failed_approach: 'Dead end',
  open_question: 'Open question',
  lesson: 'Lesson',
  note: 'Note',
  research_evidence: 'Research evidence',
}

const trustLabels: Record<Exclude<MemoryTrustStatus, 'expired'>, string> = {
  reviewed: 'Reviewed',
  untrusted_evidence: 'Unreviewed / external',
  superseded: 'Superseded',
}

const layerHints: Record<string, string> = {
  all: 'Showing all active memory layers allowed in this mode.',
  private_note: 'Private notes belong to one agent, expire after 30 days, and stay out of replacement recall.',
  assignment_handoff: 'Assignment handoffs carry verified progress, dead ends, and next checks between agents.',
  project_decision: 'Project decisions record approved choices and failed experiments for this project.',
  org_lesson: 'Organization lessons are reviewed takeaways safe to reuse across projects.',
}

const CUSTOM_BINDING_OPTION = '__custom__'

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
function Drift({
  conflict: d,
  live,
  resolving,
  error,
  onResolve,
}: {
  conflict: DriftConflict
  live: boolean
  resolving?: boolean
  error?: string
  onResolve?: (conflictId: string) => void
}) {
  const resolved = d.status === 'resolved'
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
        <span
          className={
            'mem-tag ' + (resolved ? 'mem-reviewed' : 'mem-warning')
          }
        >
          {resolved ? 'Resolved' : 'Unresolved'}
        </span>
        {!resolved && onResolve && (
          <button
            type="button"
            className="btn"
            style={{
              marginLeft: 'auto',
              minHeight: 30,
              padding: '4px 10px',
              fontSize: 12,
            }}
            disabled={resolving}
            onClick={() => onResolve(d.id)}
          >
            {resolving
              ? 'Resolving…'
              : live
                ? 'Mark resolved'
                : 'Preview resolve'}
          </button>
        )}
      </div>
      <h2>{d.title}</h2>
      <MarkdownBlock content={prepareMemoryBody(d.summary).markdown} />
      <div className="mem-comparison">
        <div>
          <b>
            Observed code{' '}
            <HelpTip
              label="Observed code reference"
              content="Code path or commit where behavior diverges from the approved spec."
            />
          </b>
          <Citation source={d.observedCodeRef} />
        </div>
        <div>
          <b>
            Approved spec{' '}
            <HelpTip
              label="Approved spec reference"
              content="Baseline OpenSpec requirement or decision that the observed code should match."
            />
          </b>
          <Citation source={d.approvedSpecRef} />
        </div>
      </div>
      {!resolved && (
        <small className="field-hint">
          {live
            ? 'Marking resolved records that code and spec are aligned again. It does not edit git files or specs.'
            : 'Preview resolve simulates clearing this conflict offline.'}
        </small>
      )}
      {error && (
        <p role="alert" className="mem-caution" style={{ marginTop: 10 }}>
          {error}
        </p>
      )}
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
        <HelpTip
          label="About onboarding reports"
          content="Read-only repository scan capturing architecture, dependencies, test entry points, and risks. Items under Unverified inferences still need human confirmation."
        />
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
  const isExternal = isExternalEvidenceRecord(r)
  const body = prepareMemoryBody(r.summary)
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
          <span
            className={isExternal ? 'mem-tag mem-warning' : 'mem-tag'}
            title={
              isExternal
                ? 'External research evidence cannot automatically update policy.'
                : 'Automatically captured agent run note. Policy writes are disabled until reviewed.'
            }
          >
            <ShieldAlert aria-hidden="true" />
            {isExternal
              ? 'External evidence · Read-only'
              : 'Unreviewed agent note · Read-only'}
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
        <HelpTip
          label="About trust status"
          content={
            r.trustStatus === 'untrusted_evidence'
              ? isExternal
                ? 'External research evidence is read-only and cannot automatically update policy or rules.'
                : 'Automatically captured agent run notes are quarantined as read-only until reviewed.'
              : r.trustStatus === 'reviewed'
                ? 'Reviewed and safe to include in handoffs and replacement recall.'
                : 'Replaced by a newer decision or record; kept for audit history.'
          }
        />
        <Timestamp value={r.createdAt} />
      </div>
      <h2>{r.title}</h2>
      <MarkdownBlock content={body.markdown} />
      {(body.prettyJson || body.rawJson) && (
        <div style={{ marginTop: 8 }}>
          <TechDetails label={body.prettyJson ? 'Formatted JSON note' : 'Raw note payload'}>
            <pre
              style={{
                margin: 0,
                overflowX: 'auto',
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                fontSize: 12,
              }}
            >
              {body.prettyJson ?? body.rawJson}
            </pre>
          </TechDetails>
        </div>
      )}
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
  kindFilter,
  trustFilter,
  live,
  agentInfo,
  resolvingDriftId,
  driftError,
  onResolveDrift,
}: {
  result: Result
  scope: Scope
  layer: string
  kindFilter: string
  trustFilter: string
  live: boolean
  agentInfo: Map<string, AgentInfo>
  resolvingDriftId: string | null
  driftError: { id: string; message: string } | null
  onResolveDrift: (conflictId: string) => void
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
    (r) =>
      (layer === 'all' || r.layer === layer) &&
      (kindFilter === 'all' || r.kind === kindFilter) &&
      (trustFilter === 'all' || r.trustStatus === trustFilter) &&
      expiresAtMs(r) > nowMs,
  )
  const records = new Map(rows.map((r) => [r.id, r]))
  // In live mode, onboarding reports live inside the single collapsible ReviewHistory section.
  const reports =
    !live && 'onboardingReports' in scoped ? scoped.onboardingReports : []
  const conflicts = scoped.driftConflicts.filter(
    (d) => d.status === 'unresolved',
  )
  const resolvedConflicts = scoped.driftConflicts.filter(
    (d) => d.status === 'resolved',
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
            Private notes excluded — incoming agents receive only verified
            handoffs, project decisions, and organization lessons.
          </span>
        )}
      </div>
      {conflicts.map((d) => (
        <Drift
          key={d.id}
          conflict={d}
          live={live}
          resolving={resolvingDriftId === d.id}
          error={driftError?.id === d.id ? driftError.message : undefined}
          onResolve={onResolveDrift}
        />
      ))}
      {resolvedConflicts.length > 0 && (
        <details className="mem-card" style={{ marginBottom: 16 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
            Resolved drift ({resolvedConflicts.length}){' '}
            <HelpTip
              label="Resolved drift history"
              align="left"
              content="Previously flagged code vs. spec mismatches that were marked resolved. Kept here for audit history."
            />
          </summary>
          <div className="mem-stack" style={{ marginTop: 12 }}>
            {resolvedConflicts.map((d) => (
              <Drift key={d.id} conflict={d} live={live} />
            ))}
          </div>
        </details>
      )}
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
  const abortRef = useRef<AbortController | null>(null)
  const initialChoice =
    bindings.length === 0
      ? CUSTOM_BINDING_OPTION
      : defaultBindingId && bindings.includes(defaultBindingId)
        ? defaultBindingId
        : defaultBindingId
          ? CUSTOM_BINDING_OPTION
          : bindings[0]
  const [bindingChoice, setBindingChoice] = useState(initialChoice)
  const [bindingChoiceTouched, setBindingChoiceTouched] = useState(false)
  const [customBindingId, setCustomBindingId] = useState(
    initialChoice === CUSTOM_BINDING_OPTION ? defaultBindingId : '',
  )
  useEffect(() => {
    if (bindingChoiceTouched || bindings.length === 0) return
    const preferred =
      defaultBindingId && bindings.includes(defaultBindingId)
        ? defaultBindingId
        : defaultBindingId
          ? CUSTOM_BINDING_OPTION
          : bindings[0]
    if (bindingChoice !== preferred) setBindingChoice(preferred)
  }, [bindings, defaultBindingId, bindingChoice, bindingChoiceTouched])
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  const [noteError, setNoteError] = useState('')
  useEffect(() => () => abortRef.current?.abort(), [])
  const useCustomBinding =
    bindings.length === 0 || bindingChoice === CUSTOM_BINDING_OPTION
  const bindingId = useCustomBinding ? customBindingId : bindingChoice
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
        Add agent private note{' '}
        <HelpTip
          label="About adding private notes"
          align="left"
          content="Saves a scratch note scoped to one agent in this project. Automatically expires after 30 days and is excluded from replacement handoffs."
        />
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
          {bindings.length > 0 && (
            <select
              value={bindingChoice}
              onChange={(e) => {
                setBindingChoiceTouched(true)
                setBindingChoice(e.target.value)
              }}
            >
              {bindings.map((id) => (
                <option key={id} value={id}>
                  {formatAgentLabel(id, agentInfo)}
                </option>
              ))}
              <option value={CUSTOM_BINDING_OPTION}>
                Other agent binding ID…
              </option>
            </select>
          )}
          {useCustomBinding && (
            <input
              type="text"
              value={customBindingId}
              onChange={(e) => setCustomBindingId(e.target.value)}
              placeholder="Enter agent binding ID"
              required
            />
          )}
          <small className="field-hint">
            {selectedName
              ? `Scoped strictly to ${selectedName.name}${selectedName.role ? ` (${selectedName.role})` : ''} in this project.`
              : 'Select the agent binding that owns this private working note.'}
          </small>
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
          <small className="field-hint">
            Concise headline shown in the memory list (avoid secrets or tokens).
          </small>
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
          <small className="field-hint">
            Markdown supported. Automatically purged after 30 days.
          </small>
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
  const [kindFilter, setKindFilter] = useState('all')
  const [trustFilter, setTrustFilter] = useState('all')
  const [error, setError] = useState('')
  const [authRequired, setAuthRequired] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const [resolvingDriftId, setResolvingDriftId] = useState<string | null>(null)
  const [driftError, setDriftError] = useState<{
    id: string
    message: string
  } | null>(null)
  const driftAbortRef = useRef<AbortController | null>(null)
  useEffect(() => () => driftAbortRef.current?.abort(), [])
  async function handleResolveDrift(conflictId: string) {
    if (resolvingDriftId) return
    setDriftError(null)
    if (!live) {
      setResult((prev) => {
        if (!prev || !('driftConflicts' in prev.data)) return prev
        return {
          ...prev,
          data: {
            ...prev.data,
            driftConflicts: prev.data.driftConflicts.map((d) =>
              d.id === conflictId ? { ...d, status: 'resolved' } : d,
            ),
          },
        }
      })
      return
    }
    driftAbortRef.current?.abort()
    const controller = new AbortController()
    driftAbortRef.current = controller
    setResolvingDriftId(conflictId)
    try {
      const updated = await resolveDriftConflict(conflictId, controller.signal)
      if (controller.signal.aborted) return
      setResult((prev) => {
        if (!prev || !('driftConflicts' in prev.data)) return prev
        return {
          ...prev,
          data: {
            ...prev.data,
            driftConflicts: prev.data.driftConflicts.map((d) =>
              d.id === updated.id ? updated : d,
            ),
          },
        }
      })
      change({ ...scope })
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof ApiError && err.status === 401) {
        setAuthRequired(true)
        setError(err.message)
      } else {
        setDriftError({
          id: conflictId,
          message:
            err instanceof ApiError
              ? err.message
              : 'Unable to resolve drift conflict.',
        })
      }
    } finally {
      if (!controller.signal.aborted) setResolvingDriftId(null)
    }
  }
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
      <style>{`
        .mem-controls select:not([multiple]):not([size]) {
          -webkit-appearance: none;
          -moz-appearance: none;
          appearance: none;
          padding: 0 32px 0 12px;
          height: 42px;
          line-height: 40px;
          vertical-align: middle;
          background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%23a4abb9' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
          background-repeat: no-repeat;
          background-position: right 10px center;
          background-size: 14px 14px;
        }
        .mem-controls select:not([multiple]):not([size])::picker-icon {
          display: none;
          content: none;
        }
        .mem-card .wh-markdown h1 {
          font-size: 16px;
          line-height: 1.35;
          margin: 12px 0 6px;
          font-weight: 650;
        }
        .mem-card .wh-markdown h2 {
          font-size: 14.5px;
          line-height: 1.35;
          margin: 10px 0 5px;
          font-weight: 620;
        }
        .mem-card .wh-markdown h3,
        .mem-card .wh-markdown h4 {
          font-size: 13.5px;
          line-height: 1.35;
          margin: 8px 0 4px;
          font-weight: 600;
        }
        .mem-card .wh-markdown p {
          margin: 6px 0;
        }
        .mem-card .wh-markdown ul,
        .mem-card .wh-markdown ol {
          margin: 6px 0;
          padding-left: 18px;
        }
        .mem-card .wh-markdown pre {
          overflow-x: auto;
          padding: 10px 12px;
          border-radius: 8px;
          background: #111318;
          border: 1px solid var(--edge);
        }
      `}</style>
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
                    setKindFilter('all')
                    setTrustFilter('all')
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
              onChange={(e) => {
                setKindFilter('all')
                setTrustFilter('all')
                change({
                  ...scope,
                  projectId: e.target.value,
                  query: '',
                  bindingId: '',
                })
              }}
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
            <select
              aria-label="Memory kind"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
            >
              <option value="all">All kinds</option>
              {Object.entries(kindLabels).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            <select
              aria-label="Memory trust status"
              value={trustFilter}
              onChange={(e) => setTrustFilter(e.target.value)}
            >
              <option value="all">All trust levels</option>
              {Object.entries(trustLabels).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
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
      {projects.length > 0 && (
        <small className="field-hint" style={{ display: 'block', marginBottom: 12 }}>
          {scope.recall
            ? 'Replacement recall mode: private notes are always excluded so incoming agents receive only verified context. '
            : ''}
          {layerHints[layer] ?? layerHints.all}
        </small>
      )}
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
          kindFilter={kindFilter}
          trustFilter={trustFilter}
          live={live}
          agentInfo={agentInfo}
          resolvingDriftId={resolvingDriftId}
          driftError={driftError}
          onResolveDrift={(id) => void handleResolveDrift(id)}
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
