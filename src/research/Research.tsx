import { NewPitch, PlanPitch } from '../onboarding/Workflow.tsx'
import { useEffect, useRef, useState } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  Award,
  CheckCircle2,
  ClipboardList,
  FlaskConical,
  Gauge,
  GitBranch,
  Link2,
  LockKeyhole,
  Plus,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import type {
  ResearchBudgetSummary,
  ResearchFeedConfig,
  ResearchPitch,
  ResearchSnapshot,
  ReviewerScorecard,
} from '../../contracts/research-v1.ts'
import { Panel } from '../memory/Panel.tsx'
import { Dialog } from '../office/presentation.tsx'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import { parseNavState } from '../ui/navigation.ts'
import { OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import { createResearchClient, ResearchApiError } from './client.ts'
import {
  loadResearchFixture,
  RESEARCH_FIXTURES,
  type ResearchFixtureName,
} from './preview.ts'
import {
  feedSourceKindLabels,
  filterResearchSnapshot,
  isBudgetAtCap,
  pitchStatusLabels,
  usagePercent,
} from './validation.ts'

const autonomyLabels: Record<ResearchFeedConfig['autonomyRequired'], string> = {
  1: 'On-demand checks (L1)',
  4: 'Scheduled checks (L4)',
}

const riceFormulaHelp = (
  <span>
    RICE score = <strong>(Reach × Impact × Confidence) / Effort</strong>. Higher
    scores sort first. Effort must be greater than zero.
  </span>
)

const planningRoomHelp = (
  <span>
    Research signals and owner pitches are treated as unverified evidence until
    reviewed in a Planning Room, so shortlisted pitches always go through team
    review before any code work starts.
  </span>
)

function isManualOwnerPitch(pitch: ResearchPitch): boolean {
  return pitch.corroboratingSources.some((src) =>
    /\b(manual|owner|brief|pitch)\b/i.test(src),
  )
}

const SUMMARY_PREFIX_RE = /^summary\s*:\s*/i

function splitPitchSummaryAndAssumptions(pitch: ResearchPitch): {
  summary: string[]
  assumptions: string[]
} {
  const summary: string[] = []
  const assumptions: string[] = []
  for (const item of pitch.assumptions) {
    if (SUMMARY_PREFIX_RE.test(item)) {
      const text = item.replace(SUMMARY_PREFIX_RE, '').trim()
      if (text) summary.push(text)
    } else {
      assumptions.push(item)
    }
  }
  return { summary, assumptions }
}

function MeterBar({
  label,
  valueText,
  used,
  cap,
  tone,
}: {
  label: string
  valueText: string
  used: number
  cap: number
  tone: 'default' | 'warn' | 'danger'
}) {
  const pct = usagePercent(used, cap)
  return (
    <div className="research-meter">
      <div className="research-line spread">
        <span className="research-meter-label">{label}</span>
        <span className="research-mono">{valueText}</span>
      </div>
      <div
        className="research-meter-track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={cap}
        aria-valuenow={Math.min(used, cap)}
      >
        <div
          className={`research-meter-fill research-meter-${tone}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

function BudgetCard({
  budget,
  projectName,
  live,
  onSaveCaps,
}: {
  budget: ResearchBudgetSummary
  projectName: string
  live?: boolean
  onSaveCaps?: (next: {
    projectId: string
    weekKey: string
    openCap: number
    weeklyCap: number
  }) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [openCapInput, setOpenCapInput] = useState(String(budget.openCap))
  const [weeklyCapInput, setWeeklyCapInput] = useState(String(budget.weeklyCap))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  useEffect(() => {
    setOpenCapInput(String(budget.openCap))
    setWeeklyCapInput(String(budget.weeklyCap))
  }, [budget.openCap, budget.weeklyCap])

  const atCap = isBudgetAtCap(budget)
  const openTone = budget.openPitches >= budget.openCap ? 'danger' : 'default'
  const weeklyTone =
    budget.weeklyPitches >= budget.weeklyCap ? 'danger' : 'default'
  const spendPct = usagePercent(budget.spendUsd, budget.spendCapUsd)
  const tokenPct = usagePercent(budget.tokensUsed, budget.tokenCap)
  const spendTone =
    spendPct >= 100 ? 'danger' : spendPct >= 80 ? 'warn' : 'default'
  const tokenTone =
    tokenPct >= 100 ? 'danger' : tokenPct >= 80 ? 'warn' : 'default'

  return (
    <article className={'research-budget-card' + (atCap ? ' at-cap' : '')}>
      <div className="research-line spread">
        <div className="research-line">
          <span className="research-chip">{projectName}</span>
          <span className="muted">Weekly budget window</span>
        </div>
        {atCap ? (
          <span className="research-badge research-badge-danger">
            <AlertTriangle aria-hidden="true" />
            Cap reached
          </span>
        ) : (
          <span className="research-badge research-badge-good">
            <CheckCircle2 aria-hidden="true" />
            Within bounds
          </span>
        )}
      </div>

      <div className="research-meters-grid">
        <MeterBar
          label="Open pitches"
          valueText={`${budget.openPitches}/${budget.openCap}`}
          used={budget.openPitches}
          cap={budget.openCap}
          tone={openTone}
        />
        <MeterBar
          label="Weekly pitches"
          valueText={`${budget.weeklyPitches}/${budget.weeklyCap}`}
          used={budget.weeklyPitches}
          cap={budget.weeklyCap}
          tone={weeklyTone}
        />
        <MeterBar
          label="Spend budget"
          valueText={`$${budget.spendUsd.toFixed(2)} / $${budget.spendCapUsd.toFixed(2)}`}
          used={budget.spendUsd}
          cap={budget.spendCapUsd}
          tone={spendTone}
        />
        <MeterBar
          label="Token budget"
          valueText={`${budget.tokensUsed.toLocaleString('en-US')} / ${budget.tokenCap.toLocaleString('en-US')}`}
          used={budget.tokensUsed}
          cap={budget.tokenCap}
          tone={tokenTone}
        />
      </div>

      {live && onSaveCaps && (
        <div className="research-budget-caps-control">
          {!editing ? (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setOpenCapInput(String(budget.openCap))
                setWeeklyCapInput(String(budget.weeklyCap))
                setSaveError('')
                setEditing(true)
              }}
            >
              Edit pitch caps
            </button>
          ) : (
            <form
              className="research-line"
              onSubmit={async (e) => {
                e.preventDefault()
                const openCap = Number(openCapInput)
                const weeklyCap = Number(weeklyCapInput)
                if (
                  !Number.isInteger(openCap) ||
                  openCap < 1 ||
                  openCap > 1000 ||
                  !Number.isInteger(weeklyCap) ||
                  weeklyCap < 1 ||
                  weeklyCap > 1000
                ) {
                  setSaveError('Caps must be integers between 1 and 1000.')
                  return
                }
                setSaving(true)
                setSaveError('')
                try {
                  await onSaveCaps({
                    projectId: budget.projectId,
                    weekKey: budget.weekKey,
                    openCap,
                    weeklyCap,
                  })
                  setEditing(false)
                } catch (err) {
                  setSaveError(
                    err instanceof Error ? err.message : 'Unable to save caps.',
                  )
                } finally {
                  setSaving(false)
                }
              }}
            >
              <label>
                <span>
                  Open cap{' '}
                  <HelpTip
                    label="About open pitch cap"
                    content="Maximum active unclosed pitches allowed for this project before new pitches go to backlog overflow."
                  />
                </span>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  step={1}
                  value={openCapInput}
                  disabled={saving}
                  onChange={(e) => setOpenCapInput(e.target.value)}
                />
              </label>
              <label>
                <span>
                  Weekly cap{' '}
                  <HelpTip
                    label="About weekly pitch cap"
                    content="Maximum new pitches accepted into the shortlist during this weekly window."
                  />
                </span>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  step={1}
                  value={weeklyCapInput}
                  disabled={saving}
                  onChange={(e) => setWeeklyCapInput(e.target.value)}
                />
              </label>
              <button className="btn primary" disabled={saving}>
                Save caps
              </button>
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={() => {
                  setEditing(false)
                  setSaveError('')
                }}
              >
                Cancel
              </button>
              {saveError && <span role="alert">{saveError}</span>}
            </form>
          )}
        </div>
      )}

      <TechDetails label="Technical details">
        <div>
          Week key: <code>{budget.weekKey}</code>
        </div>
      </TechDetails>
    </article>
  )
}

function FeedCard({
  feed,
  projectName,
}: {
  feed: ResearchFeedConfig
  projectName: string
}) {
  return (
    <article className="research-feed-card">
      <div className="research-line spread">
        <div className="research-line">
          <span className="research-chip">{projectName}</span>
          <span className="research-role">
            {feedSourceKindLabels[feed.sourceKind]}
          </span>
        </div>
        <span
          className={
            'research-badge ' +
            (feed.autonomyRequired === 4
              ? 'research-badge-autonomy-4'
              : 'research-badge-autonomy-1')
          }
        >
          {autonomyLabels[feed.autonomyRequired]}
        </span>
        <HelpTip
          label="About check autonomy levels"
          content="On-demand checks (L1) only run when requested. Scheduled checks (L4) run automatically on a cadence and still skip unchanged sources."
        />
      </div>

      <h3>{feed.name}</h3>

      <div className="research-line research-flags">
        {feed.quietNoChange ? (
          <span className="research-badge research-badge-quiet">
            <CheckCircle2 aria-hidden="true" />
            {feed.runsSubmitted === 0
              ? 'Quiet · No change · 0 runs submitted'
              : `Quiet · No change · 0 new runs (${feed.runsSubmitted} total)`}
          </span>
        ) : (
          <span className="research-badge research-badge-active">
            <Radio aria-hidden="true" />
            {feed.runsSubmitted}{' '}
            {feed.runsSubmitted === 1 ? 'run submitted' : 'runs submitted'}
          </span>
        )}
        <span className="research-badge research-badge-neutral">
          Owner: {feed.scheduleOwner}
        </span>
      </div>

      <div className="research-line spread research-feed-foot muted">
        <small>
          {feed.lastCheckedAt ? (
            <>
              Last checked <Timestamp value={feed.lastCheckedAt} />
            </>
          ) : (
            'Never checked'
          )}
        </small>
      </div>

      <TechDetails label="Technical details">
        <div>
          Content fingerprint:{' '}
          <code>{feed.lastContentHash ?? 'none recorded'}</code>
        </div>
      </TechDetails>
    </article>
  )
}

function PitchCard({
  pitch,
  live,
  onPromote,
}: {
  pitch: ResearchPitch
  live?: boolean
  onPromote?: (pitchId: string) => Promise<void>
}) {
  const [promoting, setPromoting] = useState(false)
  const [promoteError, setPromoteError] = useState('')
  const isOverflow = pitch.status === 'backlog_overflow'
  const isReconsideration =
    pitch.status === 'reconsideration' || pitch.linkedDecisionId !== null
  const { summary, assumptions } = splitPitchSummaryAndAssumptions(pitch)

  return (
    <article
      className={
        'research-pitch' +
        (isOverflow ? ' overflow' : '') +
        (isReconsideration ? ' reconsideration' : '')
      }
    >
      <div className="research-line spread">
        <div className="research-line">
          <span className="research-chip">{pitch.projectName}</span>
          <span className={`research-badge research-status-${pitch.status}`}>
            {pitchStatusLabels[pitch.status]}
          </span>
          {pitch.unblocksExistingWork && (
            <span className="research-badge research-badge-good">
              <Sparkles aria-hidden="true" />
              Unblocks work
            </span>
          )}
        </div>
        <div
          className="research-score"
          aria-label={`RICE score ${pitch.score}`}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            RICE
            <HelpTip label="RICE score formula" content={riceFormulaHelp} />
          </span>
          <strong>{pitch.score}</strong>
        </div>
      </div>

      <h3>{pitch.title}</h3>

      <div className="research-line research-flags">
        {isManualOwnerPitch(pitch) ? (
          <span className="research-badge research-badge-neutral">
            <ClipboardList aria-hidden="true" />
            Owner pitch
          </span>
        ) : (
          <span className="research-badge research-badge-warn">
            <ShieldAlert aria-hidden="true" />
            External evidence
          </span>
        )}
        <span className="research-badge research-badge-lock">
          <LockKeyhole aria-hidden="true" />
          Needs Planning Room review
        </span>
        <HelpTip
          label="Why shortlisted pitches go to Planning Rooms"
          content={planningRoomHelp}
        />
      </div>

      {isReconsideration && pitch.linkedDecisionId && (
        <div className="research-banner research-banner-info" role="status">
          <Link2 aria-hidden="true" />
          <div>
            <strong>
              Repeated discovery — linked to a prior declined decision
            </strong>
            <p>
              Corroborated against the previous decision instead of creating a
              duplicate delivery issue.
            </p>
          </div>
        </div>
      )}

      {isOverflow && (
        <div className="research-banner research-banner-warn" role="status">
          <AlertTriangle aria-hidden="true" />
          <div>
            <strong>Backlog overflow — weekly/open pitch cap reached</strong>
            <p>
              Held in overflow without starting delivery until an open slot or
              weekly budget window clears.
            </p>
            {live && onPromote && (
              <div className="research-line">
                <button
                  type="button"
                  className="btn"
                  disabled={promoting}
                  onClick={async () => {
                    setPromoting(true)
                    setPromoteError('')
                    try {
                      await onPromote(pitch.pitchId)
                    } catch (err) {
                      setPromoteError(
                        err instanceof Error
                          ? err.message
                          : 'Unable to promote pitch.',
                      )
                    } finally {
                      setPromoting(false)
                    }
                  }}
                >
                  {promoting ? 'Promoting…' : 'Promote to shortlist'}
                </button>
                {promoteError && <span role="alert">{promoteError}</span>}
              </div>
            )}
          </div>
        </div>
      )}

      <dl className="research-rice-grid">
        <div>
          <dt>
            Reach{' '}
            <HelpTip
              label="About Reach"
              content="How many users, teams, or workflows benefit from this change."
            />
          </dt>
          <dd className="research-mono">{pitch.reach}</dd>
        </div>
        <div>
          <dt>
            Impact{' '}
            <HelpTip
              label="About Impact"
              content="Estimated improvement per affected user or workflow."
            />
          </dt>
          <dd className="research-mono">{pitch.impact}</dd>
        </div>
        <div>
          <dt>
            Confidence{' '}
            <HelpTip
              label="About Confidence"
              content="How certain the team is in the reach and impact estimates."
            />
          </dt>
          <dd className="research-mono">
            {Math.round(pitch.confidence * 100)}%
          </dd>
        </div>
        <div>
          <dt>
            Effort{' '}
            <HelpTip
              label="About Effort"
              content="Relative engineering work required to test or build the change. Must be greater than 0."
            />
          </dt>
          <dd className="research-mono">{pitch.effort}</dd>
        </div>
        <div className="research-rice-wide">
          <dt>Reversible experiment</dt>
          <dd>{pitch.reversibleExperiment}</dd>
        </div>
      </dl>

      {summary.length > 0 && (
        <div className="research-list-box research-summary">
          <h4>Summary</h4>
          {summary.map((text, idx) => (
            <p
              key={idx}
              style={{
                margin: idx === 0 ? 0 : '6px 0 0',
                color: '#d6dbe6',
                fontSize: 12.5,
                lineHeight: 1.5,
                whiteSpace: 'pre-wrap',
              }}
            >
              {text}
            </p>
          ))}
        </div>
      )}

      <div className="research-columns">
        <div className="research-list-box">
          <h4>Assumptions</h4>
          {assumptions.length > 0 ? (
            <ul>
              {assumptions.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          ) : (
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              None listed.
            </p>
          )}
        </div>
        <div className="research-list-box research-counter">
          <h4>Counterevidence</h4>
          <ul>
            {pitch.counterevidence.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </div>
      </div>

      <div className="research-line spread research-pitch-foot">
        <div className="research-line">
          <span className="muted">Corroborating sources:</span>
          <span>{pitch.corroboratingSources.join(' · ')}</span>
        </div>
        <small className="muted">
          <Timestamp value={pitch.createdAt} />
        </small>
      </div>

      <TechDetails label="Technical details">
        <div>
          Signal key: <code>{pitch.normalizedSignalKey}</code>
        </div>
        {pitch.linkedDecisionId && (
          <div>
            Linked decision ID: <code>{pitch.linkedDecisionId}</code>
          </div>
        )}
      </TechDetails>
    </article>
  )
}

function ScorecardCard({
  card,
  projectName,
}: {
  card: ReviewerScorecard
  projectName: string
}) {
  return (
    <article className="research-scorecard">
      <div className="research-line spread">
        <div className="research-line">
          <Award aria-hidden="true" className="research-award-icon" />
          <strong>{card.agentId}</strong>
          <span className="research-chip">{projectName}</span>
        </div>
        <div className="research-line">
          <span className="research-badge research-badge-advisory">
            <ShieldCheck aria-hidden="true" />
            Advisory only
          </span>
          <span className="research-badge research-badge-lock">
            <LockKeyhole aria-hidden="true" />
            No auto-promotion
          </span>
          <HelpTip
            label="About reviewer scorecards"
            content="Evaluation metrics are strictly advisory for owner coaching. They never automatically expand reviewer authority or bypass peer-review gates."
          />
        </div>
      </div>

      <dl className="research-metrics-grid">
        <div>
          <dt>Evaluated</dt>
          <dd className="research-mono">{card.evaluatedExamples}</dd>
        </div>
        <div>
          <dt>Useful findings</dt>
          <dd className="research-mono research-good">{card.usefulFindings}</dd>
        </div>
        <div>
          <dt>Missed defects</dt>
          <dd className="research-mono">{card.missedDefects}</dd>
        </div>
        <div>
          <dt>False positives</dt>
          <dd className="research-mono">{card.falsePositives}</dd>
        </div>
        <div>
          <dt>Cost / finding</dt>
          <dd className="research-mono">
            ${card.costPerFindingUsd.toFixed(2)}
          </dd>
        </div>
      </dl>

      <p className="muted research-advisory-note">
        Scorecards inform owner coaching only. Positive evaluation results never
        promote reviewer authority or bypass peer-review gates automatically.
      </p>
    </article>
  )
}

function ResearchWorkspace({
  openRoom,
  projectId,
  live,
  fixtureName,
}: {
  live: boolean
  projectId?: string
  openRoom?: (id: string) => void
  fixtureName: ResearchFixtureName
}) {
  const [client] = useState(() => createResearchClient())
  const [data, setData] = useState<ResearchSnapshot | null>(() =>
    live ? null : loadResearchFixture(fixtureName),
  )
  const [error, setError] = useState<ResearchApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const [projectFilter, setProjectFilter] = useState(() => {
    if (!live) return ''
    return projectId !== undefined
      ? projectId
      : parseNavState(window.location.search).projectId
  })
  const [overflowNotice, setOverflowNotice] = useState<string | null>(null)
  const [draftOpen, setDraftOpen] = useState(false)
  const previousPitchIds = useRef<Set<string> | null>(null)
  const current = useRef<AbortController | null>(null)
  const prevPropProjectId = useRef<string | undefined>(projectId)

  const strictlyScoped = live && Boolean(projectId)
  const activeProjectId = strictlyScoped ? projectId! : projectFilter

  useEffect(() => {
    if (!live || projectId === undefined) return
    if (prevPropProjectId.current === projectId) return
    prevPropProjectId.current = projectId
    setProjectFilter(projectId)
    setOverflowNotice(null)
    setDraftOpen(false)
    previousPitchIds.current = null
    void load(undefined, projectId)
  }, [live, projectId])

  useEffect(() => {
    if (!live || projectId !== undefined) return
    const handlePop = () => {
      const next = parseNavState(window.location.search).projectId
      setProjectFilter(next)
      setOverflowNotice(null)
      setDraftOpen(false)
      previousPitchIds.current = null
      void load(undefined, next)
    }
    window.addEventListener('popstate', handlePop)
    return () => window.removeEventListener('popstate', handlePop)
  }, [live, projectId])

  async function load(
    operation?: (signal: AbortSignal) => Promise<void>,
    nextProjectId = activeProjectId,
    detectNewOverflow = false,
  ) {
    if (!live) {
      setData(loadResearchFixture(fixtureName))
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
      if (detectNewOverflow && previousPitchIds.current) {
        const addedOverflow = snapshot.pitches.find(
          (p) =>
            !previousPitchIds.current!.has(p.pitchId) &&
            p.status === 'backlog_overflow',
        )
        if (addedOverflow) {
          setOverflowNotice(
            `Pitch "${addedOverflow.title}" landed in backlog overflow because the project open/weekly cap was reached. Raise the project cap or free a slot to promote it to the shortlist.`,
          )
        } else {
          setOverflowNotice(null)
        }
      }
      previousPitchIds.current = new Set(snapshot.pitches.map((p) => p.pitchId))
      setData(snapshot)
      setError(null)
    } catch (err) {
      if (signal.aborted) return
      const apiErr =
        err instanceof ResearchApiError ? err : new ResearchApiError(503)
      setData(null)
      setError(apiErr)
    } finally {
      if (!signal.aborted) {
        current.current = null
        setBusy(false)
      }
    }
  }

  useEffect(() => {
    if (!live) return
    void load()
    return () => {
      current.current?.abort()
      current.current = null
    }
  }, [live])

  const projectNames = new Map(
    (data?.projects ?? []).map((p) => [p.id, p.name]),
  )
  const view = data ? filterResearchSnapshot(data, activeProjectId) : null
  const matchedDraftProjects =
    strictlyScoped && data
      ? data.projects.filter((p) => p.id === activeProjectId)
      : []
  const draftProjects =
    strictlyScoped && matchedDraftProjects.length > 0
      ? matchedDraftProjects
      : (data?.projects ?? [])
  const quietCount = view ? view.feeds.filter((f) => f.quietNoChange).length : 0
  const overflowCount = view
    ? view.pitches.filter((p) => p.status === 'backlog_overflow').length
    : 0
  const reconCount = view
    ? view.pitches.filter((p) => p.status === 'reconsideration').length
    : 0

  return (
    <div className="research-workspace">
      <div className="research-toolbar">
        <div className="research-stats" role="status">
          {busy ? (
            <span>Loading bounded research…</span>
          ) : view && data ? (
            <>
              <span className="research-stat-pill">
                <Radio aria-hidden="true" />
                {view.feeds.length} {view.feeds.length === 1 ? 'feed' : 'feeds'}
              </span>
              {quietCount > 0 && (
                <span className="research-stat-pill research-stat-quiet">
                  <CheckCircle2 aria-hidden="true" />
                  {quietCount} quiet
                </span>
              )}
              <span className="research-stat-pill">
                <ClipboardList aria-hidden="true" />
                {view.pitches.length}{' '}
                {view.pitches.length === 1 ? 'pitch' : 'pitches'}
              </span>
              {overflowCount > 0 && (
                <span className="research-stat-pill research-stat-warn">
                  <AlertTriangle aria-hidden="true" />
                  {overflowCount} overflow
                </span>
              )}
              {reconCount > 0 && (
                <span className="research-stat-pill research-stat-info">
                  <GitBranch aria-hidden="true" />
                  {reconCount} reconsideration
                </span>
              )}
              <span className="muted">
                Snapshot <Timestamp value={data.snapshotAt} />
              </span>
            </>
          ) : null}
        </div>
        <div className="research-line research-controls">
          {!strictlyScoped && data && data.projects.length > 0 && (
            <select
              aria-label="Filter research by project"
              value={projectFilter}
              onChange={(e) => {
                const next = e.target.value
                setProjectFilter(next)
                setOverflowNotice(null)
                previousPitchIds.current = null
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
          <button className="btn" disabled={busy} onClick={() => void load()}>
            <RefreshCw aria-hidden="true" />
            {live ? 'Refresh' : 'Reset preview'}
          </button>
          {live && draftProjects.length > 0 && (
            <button
              type="button"
              className="btn btn-cta"
              onClick={() => setDraftOpen(true)}
            >
              <Plus aria-hidden="true" />
              New Research draft
            </button>
          )}
        </div>
      </div>

      {draftOpen && live && draftProjects.length > 0 && (
        <Dialog title="New Research draft" close={() => setDraftOpen(false)}>
          <NewPitch
            projects={draftProjects}
            selected={activeProjectId}
            refresh={() => void load(undefined, activeProjectId, true)}
            onCreated={() => setDraftOpen(false)}
          />
        </Dialog>
      )}

      {error && error.status !== 401 && (
        <div role="alert" className="research-banner research-banner-danger">
          <AlertOctagon aria-hidden="true" />
          <div>
            <strong>{error.message}</strong>
            {live && (
              <p>Check your server connection and try again.</p>
            )}
          </div>
        </div>
      )}

      {live && error?.status === 401 && (
        <OwnerAuthPrompt
          title="Sign in to view live research"
          description="Enter your local owner secret to inspect feed prechecks, shortlisted pitches, pitch caps, and reviewer scorecards."
          onSignedIn={() => void load()}
        />
      )}

      {view && (
        <>
          {live && overflowNotice && (
            <div
              className="research-banner research-banner-warn"
              role="status"
            >
              <AlertTriangle aria-hidden="true" />
              <div>
                <strong>Pitch saved to backlog overflow</strong>
                <p>{overflowNotice}</p>
              </div>
            </div>
          )}
          <section
            className="research-section"
            aria-label="Hybrid budget usage"
          >
            <div className="research-line spread">
              <h2>
                <Gauge aria-hidden="true" />
                Hybrid budget usage &amp; pitch caps
                <HelpTip
                  label="About open and weekly pitch caps"
                  content="Each project defaults to 20 open and 20 weekly pitches. Once a cap is reached, new pitches wait in backlog overflow instead of starting delivery."
                />
              </h2>
              <span className="muted">
                Default max 20 open &amp; 20 weekly pitches per project
              </span>
            </div>
            {view.budgets.length === 0 ? (
              <p className="research-empty">No budget summaries available.</p>
            ) : (
              <div className="research-budgets-grid">
                {view.budgets.map((budget) => (
                  <BudgetCard
                    key={`${budget.projectId}:${budget.weekKey}`}
                    budget={budget}
                    projectName={
                      projectNames.get(budget.projectId) ?? budget.projectId
                    }
                    live={live}
                    onSaveCaps={async (next) => {
                      await client.updateBudgetCaps(
                        next,
                        AbortSignal.timeout(10_000),
                      )
                      await load(undefined, activeProjectId)
                    }}
                  />
                ))}
              </div>
            )}
          </section>

          <section
            className="research-section"
            aria-label="Feed precheck status"
          >
            <div className="research-line spread">
              <h2>
                <Radio aria-hidden="true" />
                Feed precheck status
                <HelpTip
                  label="About feed prechecks"
                  content="Before running research, Watchhouse checks whether a source changed since the last check. Unchanged sources are marked quiet and submit 0 new runs to save budget."
                />
              </h2>
              <span className="muted">
                Unchanged sources skip new runs to avoid duplicate work
              </span>
            </div>
            {view.feeds.length === 0 ? (
              <p className="research-empty">No feeds configured.</p>
            ) : (
              <div className="research-feeds-grid">
                {view.feeds.map((feed) => (
                  <FeedCard
                    key={feed.feedId}
                    feed={feed}
                    projectName={
                      projectNames.get(feed.projectId) ?? feed.projectId
                    }
                  />
                ))}
              </div>
            )}
          </section>

          <section
            className="research-section"
            aria-label="RICE-scored shortlist and backlog overflow"
          >
            <div className="research-line spread">
              <h2>
                <FlaskConical aria-hidden="true" />
                RICE-scored shortlist &amp; backlog
                <HelpTip
                  label="About Shortlist, RICE scoring, and Planning Rooms"
                  content={
                    <div>
                      <p style={{ margin: '0 0 6px' }}>
                        <strong>Shortlist:</strong> Pitches within your open and
                        weekly project caps appear here sorted by RICE score.
                        Extra pitches wait in backlog overflow.
                      </p>
                      <p style={{ margin: '0 0 6px' }}>{riceFormulaHelp}</p>
                      <p style={{ margin: 0 }}>{planningRoomHelp}</p>
                    </div>
                  }
                />
              </h2>
              <span className="muted">
                Shortlisted pitches enter Planning Rooms before any build starts
              </span>
            </div>
            {view.pitches.length === 0 ? (
              <p className="research-empty">
                No research pitches match the current filter.
              </p>
            ) : (
              <div className="research-pitches-list">
                {view.pitches.map((pitch) => (
                  <div key={pitch.pitchId}>
                    <PitchCard
                      pitch={pitch}
                      live={live}
                      onPromote={async (pitchId) => {
                        await client.promotePitch(
                          pitchId,
                          {},
                          AbortSignal.timeout(10_000),
                        )
                        setOverflowNotice(null)
                        await load(undefined, activeProjectId)
                      }}
                    />
                    {live &&
                      openRoom &&
                      pitch.status !== 'backlog_overflow' && (
                        <PlanPitch pitch={pitch} open={openRoom} />
                      )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section
            className="research-section"
            aria-label="Advisory-only reviewer scorecards"
          >
            <div className="research-line spread">
              <h2>
                <Award aria-hidden="true" />
                Advisory-only reviewer scorecards
                <HelpTip
                  label="About reviewer scorecards"
                  content="Scorecards track evaluation quality (useful findings, missed defects, false positives, and cost per finding) for owner coaching only. They never auto-promote reviewer authority or skip review gates."
                />
              </h2>
              <span className="muted">
                Human review required for any authority change
              </span>
            </div>
            {view.scorecards.length === 0 ? (
              <p className="research-empty">No reviewer scorecards yet.</p>
            ) : (
              <div className="research-scorecards-grid">
                {view.scorecards.map((card) => (
                  <ScorecardCard
                    key={`${card.agentId}:${card.projectId}`}
                    card={card}
                    projectName={
                      projectNames.get(card.projectId) ?? card.projectId
                    }
                  />
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}

export function Research({
  openRoom,
  projectId,
  back,
  live: controlledLive,
  onLiveChange,
}: {
  openRoom?: (id: string) => void
  projectId?: string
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
    useState<ResearchFixtureName>('Active shortlist')
  return (
    <Panel
      back={back}
      title="Bounded research"
      sourceLabel="Research"
      liveLabel="Live research"
      live={live}
      onLive={setLive}
      scenarios={Object.keys(RESEARCH_FIXTURES)}
      scenario={scenario}
      onScenario={(next) => setScenario(next as ResearchFixtureName)}
      subtitle={
        live
          ? 'Quiet-source prechecks, RICE-scored shortlist, pitch caps, and advisory-only reviewer scorecards.'
          : 'Preview all five bounded research scenarios offline. External signals remain untrusted and planning-only.'
      }
    >
      <ResearchWorkspace
        openRoom={openRoom}
        projectId={projectId}
        key={live ? 'live' : scenario}
        live={live}
        fixtureName={scenario}
      />
    </Panel>
  )
}
