import { useEffect, useState, type FormEvent } from 'react'
import {
  Activity,
  Layers3,
  ListChecks,
  RotateCw,
  Search,
  Users,
  Eye,
  TriangleAlert,
} from 'lucide-react'
import { Dialog, Pixel } from '../office/presentation.tsx'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import { formatUsd, summarizeStructuredJson } from '../ui/format.ts'
import { Timestamp } from '../ui/Timestamp.tsx'
import type {
  BudgetUsage,
  ControlRoomId,
  ProjectControlStatus,
  RunControlSnapshot,
  SupervisedRunView,
  ProjectControlCommand,
} from '../../contracts/run-control-v2.ts'
import {
  budgetReached,
  canProjectControl,
  formatRunDuration,
  isTerminalRun,
  canRunControl,
  orderedActivity,
  rooms,
} from './validation.ts'
import {
  allowed,
  validSubmission,
  type Intent,
  type Submission,
} from './client.ts'
import { Controls, label, type BindingOption } from './Controls.tsx'
import { parseInjectedContext } from './RunDetail.tsx'

type RunStateFilter =
  | 'all'
  | 'active'
  | 'queued'
  | 'completed'
  | 'failed'
  | 'blocked'

const RUN_STATE_FILTERS: Array<{ id: RunStateFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'queued', label: 'Queued' },
  { id: 'completed', label: 'Completed' },
  { id: 'failed', label: 'Failed' },
  { id: 'blocked', label: 'Blocked' },
]

function matchesRunStateFilter(
  state: SupervisedRunView['state'],
  filter: RunStateFilter,
): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'active':
      return (
        state === 'running' ||
        state === 'waiting' ||
        state === 'cancel_requested' ||
        state === 'reconciling' ||
        state === 'stalled' ||
        state === 'unknown'
      )
    case 'queued':
      return state === 'queued' || state === 'paused'
    case 'completed':
      return state === 'completed'
    case 'failed':
      return state === 'failed' || state === 'cancelled'
    case 'blocked':
      return state === 'blocked'
  }
}

function canRetryRun(
  project: ProjectControlStatus,
  capabilities: RunControlSnapshot['capabilities'],
  row: SupervisedRunView,
): boolean {
  return (
    (row.state === 'failed' || row.state === 'cancelled') &&
    canProjectControl(project, capabilities, 'dispatch')
  )
}

const money = { format: formatUsd }
const tokens = new Intl.NumberFormat('en-US')

function formatSummaryText(value: string | null | undefined): string | null {
  if (!value) return null
  const parsed = summarizeStructuredJson(value, 220)
  return parsed.isJson ? parsed.summary : value
}

function Meter({
  name,
  used,
  cap,
  format,
  unreported = false,
  secondary,
}: {
  name: string
  used: number
  cap: number
  format: { format: (value: number) => string }
  unreported?: boolean
  secondary?: string
}) {
  const unlimited = cap <= 0
  const ratio = unreported || unlimited ? 0 : Math.min(1, used / cap)
  return (
    <div className={'rc-meter' + (!unreported && !unlimited && ratio >= 1 ? ' limit' : '')}>
      <div>
        <span>{name}</span>
        {unreported ? (
          <b>
            <span>Not reported by runtime</span>
          </b>
        ) : (
          <b>
            {format.format(used)}{' '}
            <span>/ {unlimited ? 'No cap' : format.format(cap)}</span>
          </b>
        )}
      </div>
      <progress
        aria-label={name}
        aria-valuetext={
          unreported
            ? `${name}: Not reported by runtime`
            : unlimited
              ? format.format(used) + ' (no cap)'
              : format.format(used) + ' of ' + format.format(cap)
        }
        value={ratio}
        max={1}
      />
      {secondary && <small className="rc-zero">{secondary}</small>}
    </div>
  )
}
function Budget({
  usage,
  projectSpendCapUsd,
  showHelp = false,
}: {
  usage: BudgetUsage
  projectSpendCapUsd?: number
  showHelp?: boolean
}) {
  const tokensNotReported = usage.tokensUsed === 0 && usage.spendUsd > 0
  const showProjectShare =
    projectSpendCapUsd !== undefined &&
    projectSpendCapUsd > 0 &&
    usage.spendUsd > 0 &&
    projectSpendCapUsd !== usage.spendCapUsd
  const projectSharePct = showProjectShare
    ? Math.min(100, (usage.spendUsd / projectSpendCapUsd) * 100)
    : 0
  const spendSecondary = showProjectShare
    ? `${projectSharePct < 0.1 ? '<0.1' : projectSharePct.toFixed(1)}% of ${money.format(projectSpendCapUsd)} project cap`
    : undefined
  return (
    <div className="rc-budget">
      <Meter
        name="Spend"
        used={usage.spendUsd}
        cap={usage.spendCapUsd}
        format={money}
        secondary={spendSecondary}
      />
      <Meter
        name="Tokens"
        used={usage.tokensUsed}
        cap={usage.tokenCap}
        format={tokens}
        unreported={tokensNotReported}
      />
      {showHelp && (
        <small className="rc-zero">
          {usage.spendCapUsd <= 0 || usage.tokenCap <= 0 ? '0 = no cap ' : null}
          <HelpTip
            label="Budget bars"
            content="Project bars scale against project caps. Per-run spend bars scale against the run's own reservation/cap, with share of project cap shown below when applicable. When spend is non-zero and tokens are 0, token usage is marked Not reported by runtime."
          />
        </small>
      )}
      {usage.zeroCostModel && usage.tokenCap > 0 && (
        <small className="rc-zero">Zero-cost model · token cap enforced</small>
      )}
      {usage.zeroCostModel && usage.tokenCap === 0 && (
        <small className="rc-zero">Zero-cost model · budget cap disabled</small>
      )}
      {budgetReached(usage) && (
        <strong className="rc-limit">
          <TriangleAlert />
          Budget exhausted
        </strong>
      )}
    </div>
  )
}
function Badge({ state, text }: { state: string; text?: string }) {
  return <span className={'rc-badge ' + state}>{text ?? label(state)}</span>
}
function ReadOnly() {
  return (
    <p className="rc-observe">
      <Eye />
      Observer only — read-only
    </p>
  )
}
type Actions = { data: RunControlSnapshot; open: (intent: Intent) => void }
const projectCommands: ProjectControlCommand[] = [
  'pause',
  'resume',
  'freeze',
  'unfreeze',
]
function Project({
  data,
  open,
  p,
  highlighted = false,
}: { p: ProjectControlStatus; highlighted?: boolean } & Actions) {
  const { projectId, dispatchState } = p
  const caps = data.capabilities
  const commands = projectCommands.filter((cmd) =>
    canProjectControl(p, caps, cmd),
  )
  return (
    <article
      className="rc-panel rc-project"
      style={highlighted ? { borderColor: 'var(--gold)' } : undefined}
    >
      <div className="rc-line">
        <h3>{p.projectName}</h3>
        <Badge state={dispatchState} />
      </div>
      <small className="rc-line" style={{ gap: 4 }}>
        <span>
          Autonomy {p.autonomyLevel} · Sequence {p.sequence}
        </span>
        <HelpTip
          label="Project limits and sequence"
          content="Autonomy L0–L4 limits which actions can run on this project (L0 is read-only). Sequence increments monotonically with each confirmed project event."
        />
      </small>
      <div className="rc-counts">
        <span>
          <b>{p.activeCount}</b> active
        </span>
        <span>
          <b>{p.queuedCount}</b> queued
        </span>
        <span>
          <b>{p.reconcilingCount}</b> reconciling
        </span>
      </div>
      <Budget usage={p.budget} showHelp />
      <small className="field-hint">
        {p.autonomyLevel === 0
          ? 'Read-only observer level; dispatch and write controls are disabled.'
          : `Autonomy L${p.autonomyLevel} governs allowed controls. A cap of 0 means no limit.`}
      </small>
      {dispatchState === 'paused' && (
        <p>Dispatch paused. Active runs continue.</p>
      )}
      {dispatchState === 'frozen' && (
        <p>Dispatch and writes frozen. In-flight work may still be pending.</p>
      )}
      {caps.runControl && p.autonomyLevel === 0 ? (
        <ReadOnly />
      ) : (
        <>
          <div className="rc-actions">
            {canProjectControl(p, caps, 'dispatch') && (
              <button
                className="btn primary"
                onClick={() =>
                  open({ kind: 'dispatch', projectId, command: 'dispatch' })
                }
              >
                Dispatch
              </button>
            )}
            {commands.map((command) => (
              <button
                key={command}
                className={'btn ' + command}
                onClick={() => open({ kind: 'project', projectId, command })}
              >
                {label(command)}
              </button>
            ))}
            <HelpTip
              label="Dispatch, Pause, Freeze, Cancel, and Reconcile"
              content="Dispatch queues or starts a bounded task. Pause stops new dispatches while active runs continue. Freeze stops dispatches and writes across the project (requires confirmation). Cancel stops one run. Reconcile checks an unconfirmed run without re-submitting it."
            />
          </div>
          <small className="field-hint">
            Dispatch starts a run immediately or queues it when the assigned agent is at capacity.
          </small>
        </>
      )}
    </article>
  )
}
const statusNotes: Partial<Record<SupervisedRunView['state'], string>> = {
  reconciling:
    'Provider outcome unconfirmed. Checking the original submission.',
  cancel_requested: 'Awaiting provider confirmation. Cancellation is pending.',
  stalled: 'Progress has stalled. The outcome is unconfirmed.',
  unknown: 'The provider outcome is unknown.',
}
function Run({
  row,
  p,
  data,
  open,
  onOpenDetail,
  onRetry,
}: {
  row: SupervisedRunView
  p: ProjectControlStatus
  onOpenDetail: (runId: string) => void
  onRetry?: (row: SupervisedRunView) => void
} & Actions) {
  const profile = data.profiles.find((x) => x.profileId === row.profileId)
  const rowContext = parseInjectedContext(
    (row as unknown as Record<string, unknown>).injectedContext,
  )
  const note =
    statusNotes[row.state] ??
    (row.requiresReconciliation ? 'Reconciliation required.' : null)
  // For active runs fall back to Date.now() so the displayed duration is live;
  // terminal runs without terminalConfirmedAt render empty instead of ticking.
  const terminal = isTerminalRun(row.state)
  const dur = formatRunDuration(
    row.startedAt,
    terminal ? row.terminalConfirmedAt : null,
    terminal,
    '',
  )
  return (
    <article
      className="rc-run"
      id={'rc-run-' + row.runId}
      tabIndex={0}
      role="button"
      aria-label={`Open run detail: ${row.taskLabel}`}
      onClick={() => onOpenDetail(row.runId)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpenDetail(row.runId)
        }
      }}
    >
      <div className="rc-work">
        <div className="rc-task">
          <Badge state={row.state} />
          {row.isReviewTask && (
            <span className="rc-badge rc-review-badge">Review</span>
          )}
          {rowContext && (
            <span
              title={`Agent context: ${rowContext.profileName} (${rowContext.flavourName}@${rowContext.flavourVersion}) · ${rowContext.skills.length} ${rowContext.skills.length === 1 ? 'skill' : 'skills'} · ${rowContext.projectMemoryCount} reviewed project ${rowContext.projectMemoryCount === 1 ? 'note' : 'notes'}, ${rowContext.privateNoteCount} private ${rowContext.privateNoteCount === 1 ? 'note' : 'notes'}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                borderRadius: 6,
                padding: '2px 8px',
                fontWeight: 560,
                fontSize: 11,
                lineHeight: 1.5,
                color: '#aec6f0',
                background: '#aec6f014',
                border: '1px solid #aec6f030',
              }}
            >
              {rowContext.skills.length}{' '}
              {rowContext.skills.length === 1 ? 'skill' : 'skills'} ·{' '}
              {rowContext.projectMemoryCount + rowContext.privateNoteCount} mem
            </span>
          )}
          <h3>{row.taskLabel}</h3>
        </div>
        <p>
          {profile?.name ?? row.profileId} · {p.projectName} ·{' '}
          {row.room ? label(row.room) : 'Unlocated'}
        </p>
        <small>
          {dur ? `${dur}` : 'Duration pending'}
          {row.startedAt && (
            <>
              {' · Started '}
              <Timestamp value={row.startedAt} />
            </>
          )}
        </small>
        {note && !row.blocker && <p className="rc-note">{note}</p>}
        {row.blocker && <p className="rc-blocker">{row.blocker}</p>}
        <p>
          <span>Last tool</span>{' '}
          {formatSummaryText(row.lastToolSummary) ?? 'Unavailable'}
        </p>
        <p>
          <span>Handoff</span>{' '}
          {formatSummaryText(row.handoffSummary) ?? 'None reported'}
        </p>
        <div onClick={(e) => e.stopPropagation()}>
          <TechDetails label="Technical details">
            <small>
              Pinned r{row.pinnedRevision} · Fence {row.leaseFencingToken ?? '—'}{' '}
              <HelpTip
                label="Fencing tokens"
                content="A monotonically increasing lease number assigned to each run attempt so stale or superseded workers cannot overwrite newer state."
              />
            </small>
            <small>Run · {row.runId}</small>
            <small>Binding · {row.bindingId}</small>
            <small>Assignment · {row.assignmentId}</small>
            {row.damSessionId && <small>Session · {row.damSessionId}</small>}
            <small>
              Lease expires ·{' '}
              {row.leaseExpiresAt ? (
                <Timestamp value={row.leaseExpiresAt} />
              ) : (
                'Unavailable'
              )}
            </small>
            <small>
              Updated · <Timestamp value={row.updatedAt} />
            </small>
            {row.cancelRequestedAt && (
              <small>
                Cancel requested · <Timestamp value={row.cancelRequestedAt} />
              </small>
            )}
            {row.terminalConfirmedAt && (
              <small>
                Terminal confirmation ·{' '}
                <Timestamp value={row.terminalConfirmedAt} />
              </small>
            )}
          </TechDetails>
        </div>
      </div>
      <div
        className="rc-run-side"
        onClick={(e) => e.stopPropagation()}
      >
        <Budget usage={row.usage} projectSpendCapUsd={p.budget.spendCapUsd} />
        {(['cancel', 'reconcile'] as const)
          .filter((cmd) => canRunControl(p, data.capabilities, row, cmd))
          .map((command) => (
            <button
              key={command}
              className={'btn ' + command}
              onClick={() =>
                open({
                  kind: 'run',
                  projectId: p.projectId,
                  runId: row.runId,
                  command,
                })
              }
            >
              {label(command)}
            </button>
          ))}
        {onRetry && canRetryRun(p, data.capabilities, row) && (
          <button
            className="btn primary"
            onClick={() => onRetry(row)}
          >
            <RotateCw aria-hidden="true" />
            Retry / Re-dispatch
          </button>
        )}
      </div>
    </article>
  )
}

function RetryDispatchDialog({
  data,
  run,
  busy,
  bindingOptions,
  close,
  send,
}: {
  data: RunControlSnapshot
  run: SupervisedRunView
  busy: boolean
  bindingOptions: BindingOption[]
  close: () => void
  send: (req: Submission) => boolean
}) {
  const project = data.projects.find((p) => p.projectId === run.projectId)
  const [error, setError] = useState('')
  const [taskLabel, setTaskLabel] = useState(run.taskLabel)
  const [bindingId, setBindingId] = useState(run.bindingId)
  const [room, setRoom] = useState<string>(run.room ?? '')
  const [isReviewTask, setIsReviewTask] = useState(run.isReviewTask)
  const [spend, setSpend] = useState('')
  const [tokensInput, setTokensInput] = useState('')

  if (!project) return null

  const optionMap = new Map<string, BindingOption>()
  for (const option of bindingOptions) {
    if (option.projectId === run.projectId) {
      optionMap.set(option.bindingId, option)
    }
  }
  if (!optionMap.has(run.bindingId)) {
    optionMap.set(run.bindingId, {
      bindingId: run.bindingId,
      projectId: run.projectId,
      label: run.bindingId,
    })
  }
  const options = [...optionMap.values()]

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const trimmedLabel = taskLabel.trim()
    const trimmedBinding = bindingId.trim()
    const spendTrimmed = spend.trim()
    const tokensTrimmed = tokensInput.trim()
    const parsedSpend =
      spendTrimmed === '' ? undefined : Number(spendTrimmed)
    const parsedTokens =
      tokensTrimmed === '' ? undefined : Number(tokensTrimmed)
    if (
      parsedSpend !== undefined &&
      (!Number.isFinite(parsedSpend) || parsedSpend < 0)
    ) {
      setError('Estimated USD must be a non-negative number.')
      return
    }
    if (
      parsedTokens !== undefined &&
      (!Number.isSafeInteger(parsedTokens) || parsedTokens < 0)
    ) {
      setError('Estimated tokens must be a non-negative whole number.')
      return
    }
    const request: Submission = {
      kind: 'dispatch',
      projectId: run.projectId,
      body: {
        projectId: run.projectId,
        idempotencyKey: crypto.randomUUID(),
        taskLabel: trimmedLabel,
        bindingId: trimmedBinding,
        room: (room as ControlRoomId) || null,
        isReviewTask,
        ...(parsedSpend !== undefined
          ? { estimatedSpendUsd: parsedSpend }
          : {}),
        ...(parsedTokens !== undefined
          ? { estimatedTokens: parsedTokens }
          : {}),
      },
    }
    if (!validSubmission(data, request)) {
      setError(
        'Check required fields, current permissions, and remaining project budget.',
      )
      return
    }
    setError('')
    if (send(request)) close()
  }

  return (
    <Dialog title="Retry / Re-dispatch run" close={close}>
      <div>
        <b>
          {project.projectName} · {run.taskLabel}
        </b>
        <p>
          Original run <code>{run.runId}</code> ({label(run.state)}) stays in
          history. Confirming dispatches a new attempt with a fresh idempotency
          key.
        </p>
      </div>
      <form className="stack" onSubmit={handleSubmit}>
        <label>
          Agent / Binding
          <select
            value={bindingId}
            required
            onChange={(e) => setBindingId(e.target.value)}
          >
            {options.map((option) => (
              <option key={option.bindingId} value={option.bindingId}>
                {option.label}
              </option>
            ))}
          </select>
          <small className="field-hint">
            If this agent is at capacity, the new attempt is queued automatically.
          </small>
        </label>
        <label>
          Task label
          <input
            value={taskLabel}
            onChange={(e) => setTaskLabel(e.target.value)}
            required
            maxLength={140}
            placeholder="Short label without prompts or secrets"
          />
          <small className="field-hint">
            Short human-readable summary shown in Runs and Live activity (max 140 chars).
          </small>
        </label>
        <div className="rc-pair">
          <label>
            Estimated USD (optional)
            <input
              type="number"
              min={0}
              step="any"
              value={spend}
              onChange={(e) => setSpend(e.target.value)}
              placeholder="0"
            />
            <small className="field-hint">
              Budget reservation in USD. Leave blank for default.
            </small>
          </label>
          <label>
            Estimated tokens (optional)
            <input
              type="number"
              min={0}
              step={1}
              value={tokensInput}
              onChange={(e) => setTokensInput(e.target.value)}
              placeholder="0"
            />
            <small className="field-hint">
              Whole-number token estimate reserved against project caps.
            </small>
          </label>
        </div>
        <label>
          Room
          <select value={room} onChange={(e) => setRoom(e.target.value)}>
            <option value="">Unlocated</option>
            {rooms.map((r) => (
              <option key={r} value={r}>
                {label(r)}
              </option>
            ))}
          </select>
          <small className="field-hint">
            Office room where this agent appears while running the task.
          </small>
        </label>
        <div>
          <label className="rc-check">
            <input
              type="checkbox"
              checked={isReviewTask}
              onChange={(e) => setIsReviewTask(e.target.checked)}
            />{' '}
            <span>Review task</span>
            <HelpTip
              label="Review task reservation"
              content="Marks this attempt as review work so it can use a profile's reserved review capacity."
            />
          </label>
          <small className="field-hint">
            Check for peer-review runs to use reserved review slots.
          </small>
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="row spread">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy}>
            {busy ? 'Dispatching…' : 'Confirm re-dispatch'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function Capacity({
  data,
  scopedProjectName,
}: {
  data: RunControlSnapshot
  scopedProjectName?: string
}) {
  return (
    <section className="rc-panel">
      <h2>
        <Users />
        Profile capacity{' '}
        <HelpTip
          label="Profile capacity"
          content="Concurrency limits apply to each agent profile across all projects. Eligible means new runs can start immediately. At capacity means the profile reached its concurrent run limit or budget exhaustion and new dispatches queue. The review percentage reserves headroom so peer reviews are not starved."
        />
      </h2>
      <p className="rc-sub">
        {scopedProjectName
          ? `Bindings on ${scopedProjectName}`
          : 'Across all projects'}
      </p>
      <small className="field-hint">
        {scopedProjectName
          ? 'Showing profiles bound to this project. Concurrency caps apply globally.'
          : 'Eligible profiles start immediately; At capacity queues new dispatches.'}
      </small>
      {data.profiles.map((p, index) => {
        const full = p.exhausted || p.activeRuns >= p.maxConcurrentRuns
        return (
          <article className="rc-profile" key={p.profileId}>
            <span className="avatar">
              <Pixel look={index + 1} />
            </span>
            <div>
              <div className="rc-line">
                <h3>{p.name}</h3>
                <Badge
                  state={full ? 'exhausted' : 'eligible'}
                  text={full ? 'At capacity' : 'Eligible'}
                />
              </div>
              <p>
                <b>
                  {p.activeRuns} / {p.maxConcurrentRuns}
                </b>{' '}
                active{scopedProjectName ? ' globally' : ''} · {p.queuedAssignments} queued
              </p>
              <small>{p.reservedReviewPercent}% reserved for review</small>
            </div>
          </article>
        )
      })}
      {!data.profiles.length && (
        <p className="empty">
          {scopedProjectName
            ? 'No profiles bound to this project.'
            : 'No profiles.'}
        </p>
      )}
    </section>
  )
}

function Feed({ data }: { data: RunControlSnapshot }) {
  return (
    <section className="rc-panel">
      <h2>
        <Activity />
        Live activity{' '}
        <HelpTip
          label="Live activity feed"
          content="Shows recent run and project events ordered by each project's sequence number (newest first), with UTC timestamps. Click a linked run ID to highlight and scroll to that run card."
        />
      </h2>
      <p className="rc-sub">
        {data.source === 'fixture' ? 'Fixture events' : 'Latest events'} · UTC
      </p>
      <small className="field-hint">
        Ordered by project sequence. Click a run ID to jump to it.
      </small>
      {orderedActivity(data.activity).map((e) => {
        const project = data.projects.find((p) => p.projectId === e.projectId)
        const linked = data.runs.find(
          (r) =>
            r.projectId === e.projectId &&
            (e.runId ? r.runId === e.runId : r.bindingId === e.bindingId),
        )
        const target = [e.runId, e.bindingId].filter(Boolean).join(' · ')
        return (
          <article
            className="rc-event"
            key={JSON.stringify([e.projectId, e.id])}
          >
            <div className="rc-line">
              <b>
                {project?.projectName} #{e.sequence}
              </b>
              <Timestamp value={e.timestamp} />
            </div>
            <small>
              {label(e.actor)} · {label(e.kind)}
            </small>
            <p>{formatSummaryText(e.summary)}</p>
            {linked ? (
              <button
                onClick={() => {
                  const element = document.getElementById(
                    'rc-run-' + linked.runId,
                  )
                  element?.focus()
                  element?.scrollIntoView({ block: 'center' })
                }}
              >
                {target}
              </button>
            ) : (
              target && <small>{target}</small>
            )}
          </article>
        )
      })}
      {!data.activity.length && <p className="empty">No recent activity.</p>}
    </section>
  )
}

export function Dashboard({
  data,
  send,
  busy,
  bindingOptions = [],
  projectId,
  projectProfileIds,
  activeProjectId = '',
  onOpenRunDetail,
  onOpenControl,
}: {
  data: RunControlSnapshot
  send: (req: Submission) => boolean
  busy: boolean
  bindingOptions?: BindingOption[]
  projectId?: string
  projectProfileIds?: Record<string, string[]>
  activeProjectId?: string
  onOpenRunDetail: (runId: string) => void
  onOpenControl?: (intent: Intent) => void
}) {
  const [localIntent, setLocalIntent] = useState<Intent | null>(null)
  const [retryRun, setRetryRun] = useState<SupervisedRunView | null>(null)
  const [projectFilter, setProjectFilter] = useState('')
  const [stateFilter, setStateFilter] = useState<RunStateFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const scopedProjectId = (projectId ?? '').trim()
  const open = onOpenControl ?? setLocalIntent
  const intent = onOpenControl ? null : localIntent
  const close = () => setLocalIntent(null)

  useEffect(() => {
    if (scopedProjectId) {
      setProjectFilter('')
    }
  }, [scopedProjectId])

  const scopedProjects = scopedProjectId
    ? data.projects.filter((p) => p.projectId === scopedProjectId)
    : data.projects
  const scopedRuns = scopedProjectId
    ? data.runs.filter((r) => r.projectId === scopedProjectId)
    : data.runs
  const scopedActivity = scopedProjectId
    ? data.activity.filter((e) => e.projectId === scopedProjectId)
    : data.activity
  const boundProfileIds = new Set<string>()
  if (scopedProjectId) {
    const fromRegistry = projectProfileIds?.[scopedProjectId]
    if (fromRegistry) {
      for (const id of fromRegistry) boundProfileIds.add(id)
    }
    for (const r of scopedRuns) {
      boundProfileIds.add(r.profileId)
    }
  }
  const scopedProfiles = scopedProjectId
    ? data.profiles.filter((p) => boundProfileIds.has(p.profileId))
    : data.profiles
  const viewData: RunControlSnapshot = scopedProjectId
    ? {
        ...data,
        projects: scopedProjects,
        runs: scopedRuns,
        profiles: scopedProfiles,
        activity: scopedActivity,
      }
    : data
  const scopedProjectName = scopedProjectId
    ? scopedProjects[0]?.projectName ?? 'Selected project'
    : undefined

  const invalidIntent = Boolean(intent && !allowed(viewData, intent))
  useEffect(() => {
    if (invalidIntent) close()
  }, [invalidIntent])
  const projectById = new Map(viewData.projects.map((p) => [p.projectId, p]))
  const profileById = new Map(data.profiles.map((p) => [p.profileId, p]))
  const effectiveProjectFilter = scopedProjectId ? '' : projectFilter
  const projectScopedRuns = viewData.runs.filter(
    (row) => !effectiveProjectFilter || row.projectId === effectiveProjectFilter,
  )
  const needle = searchQuery.trim().toLowerCase()
  const filteredRuns = projectScopedRuns.filter((row) => {
    if (!matchesRunStateFilter(row.state, stateFilter)) return false
    if (!needle) return true
    const project = projectById.get(row.projectId)
    const profile = profileById.get(row.profileId)
    return [
      row.taskLabel,
      row.runId,
      row.bindingId,
      row.assignmentId,
      row.blocker,
      row.lastToolSummary,
      row.room,
      project?.projectName,
      profile?.name,
    ].some((value) => value?.toLowerCase().includes(needle))
  })
  const hasFilters = Boolean(effectiveProjectFilter || stateFilter !== 'all' || needle)
  const observer =
    !viewData.capabilities.runControl ||
    (!!viewData.projects.length && viewData.projects.every((p) => !p.autonomyLevel))
  return (
    <>
      {observer && <ReadOnly />}
      <div className="rc-layout">
        <div className="rc-main">
          <h2>
            <Layers3 />
            Projects <small>{viewData.projects.length}</small>{' '}
            <HelpTip
              label="Project limits and controls"
              content="Each project tracks its own autonomy level, dispatch state (Active, Paused, Frozen), active/queued/reconciling counts, and hybrid spend/token budget caps. Budget exhausted pauses new dispatches until caps are raised."
            />
          </h2>
          <div className="rc-projects">
            {viewData.projects.map((p) => (
              <Project
                key={p.projectId}
                p={p}
                data={viewData}
                open={open}
                highlighted={Boolean(
                  !scopedProjectId &&
                    activeProjectId &&
                    p.projectId === activeProjectId,
                )}
              />
            ))}
            {!viewData.projects.length && (
              <p>
                {scopedProjectId
                  ? 'No run control status found for this project.'
                  : 'No visible projects.'}
              </p>
            )}
          </div>
          <section className="rc-panel rc-table">
            <div className="rc-line" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <h2>
                <ListChecks />
                Supervised runs{' '}
                <small>
                  {hasFilters
                    ? `${filteredRuns.length} of ${viewData.runs.length}`
                    : viewData.runs.length}
                </small>{' '}
                <HelpTip
                  label="Supervised runs"
                  content="Click any run card to open the detail drawer with Timing & Budget, pinned Agent context, Output, MCP handoffs, and Activity Timeline."
                />
              </h2>
              {hasFilters && (
                <button
                  type="button"
                  className="btn"
                  style={{ minHeight: 30, padding: '4px 10px', fontSize: 12 }}
                  onClick={() => {
                    setProjectFilter('')
                    setStateFilter('all')
                    setSearchQuery('')
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 8,
                marginTop: 10,
                marginBottom: 12,
              }}
            >
              {!scopedProjectId && viewData.projects.length > 0 && (
                <select
                  aria-label="Filter runs by project"
                  value={projectFilter}
                  onChange={(e) => setProjectFilter(e.target.value)}
                  style={{
                    width: 'auto',
                    minWidth: 160,
                    height: 36,
                    padding: '0 12px',
                    borderRadius: 8,
                  }}
                >
                  <option value="">All projects</option>
                  {viewData.projects.map((p) => (
                    <option key={p.projectId} value={p.projectId}>
                      {p.projectName}
                    </option>
                  ))}
                </select>
              )}
              <div
                style={{
                  position: 'relative',
                  flex: '1 1 200px',
                  minWidth: 180,
                }}
              >
                <Search
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: 10,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    width: 14,
                    height: 14,
                    color: 'var(--secondary)',
                    pointerEvents: 'none',
                  }}
                />
                <input
                  type="search"
                  aria-label="Search runs"
                  placeholder="Search task, run, agent…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{
                    height: 36,
                    paddingLeft: 32,
                    paddingRight: 10,
                    borderRadius: 8,
                  }}
                />
              </div>
              <div
                className="rooms-kind-filters"
                role="group"
                aria-label="Filter runs by state"
              >
                {RUN_STATE_FILTERS.map((f) => {
                  const count = projectScopedRuns.filter((r) =>
                    matchesRunStateFilter(r.state, f.id),
                  ).length
                  return (
                    <button
                      key={f.id}
                      type="button"
                      className="rooms-pill"
                      aria-pressed={stateFilter === f.id}
                      onClick={() => setStateFilter(f.id)}
                    >
                      {f.label} ({count})
                    </button>
                  )
                })}
              </div>
            </div>
            {filteredRuns.map((row) => {
              const project = projectById.get(row.projectId)
              if (!project) return null
              return (
                <Run
                  key={row.runId}
                  p={project}
                  row={row}
                  data={viewData}
                  open={open}
                  onOpenDetail={onOpenRunDetail}
                  onRetry={setRetryRun}
                />
              )
            })}
            {!viewData.runs.length && (
              <p className="empty">
                {scopedProjectId
                  ? 'No runs reported for this project.'
                  : 'No runs reported.'}
              </p>
            )}
            {viewData.runs.length > 0 && !filteredRuns.length && (
              <p className="empty">No runs match the current filters.</p>
            )}
          </section>
        </div>
        <div className="rc-side">
          <Capacity data={viewData} scopedProjectName={scopedProjectName} />
          <Feed data={viewData} />
        </div>
      </div>
      {intent && !invalidIntent && (
        <Controls
          data={viewData}
          intent={intent}
          close={close}
          busy={busy}
          bindingOptions={bindingOptions}
          send={(req) => {
            if (send(req)) close()
          }}
        />
      )}
      {retryRun && (
        <RetryDispatchDialog
          data={viewData}
          run={retryRun}
          busy={busy}
          bindingOptions={bindingOptions}
          close={() => setRetryRun(null)}
          send={send}
        />
      )}
    </>
  )
}
