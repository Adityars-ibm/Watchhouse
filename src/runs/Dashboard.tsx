import { useEffect, useState } from 'react'
import {
  Activity,
  Layers3,
  ListChecks,
  Users,
  Eye,
  TriangleAlert,
} from 'lucide-react'
import { Pixel } from '../office/presentation.tsx'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
import type {
  BudgetUsage,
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
} from './validation.ts'
import { allowed, type Intent, type Submission } from './client.ts'
import { Controls, label, type BindingOption } from './Controls.tsx'

const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 6,
})
const tokens = new Intl.NumberFormat('en-US')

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
  format: Intl.NumberFormat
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
            ? 'Not reported by runtime'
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
          0 = no cap{' '}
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
function Badge({ state }: { state: string }) {
  return <span className={'rc-badge ' + state}>{label(state)}</span>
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
      <small>
        Autonomy {p.autonomyLevel} · Sequence {p.sequence}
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
      {dispatchState === 'paused' && (
        <p>Dispatch paused. Active runs continue.</p>
      )}
      {dispatchState === 'frozen' && (
        <p>Dispatch and writes frozen. In-flight work may still be pending.</p>
      )}
      {caps.runControl && p.autonomyLevel === 0 ? (
        <ReadOnly />
      ) : (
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
            label="Freeze vs Cancel vs Reconcile"
            content="Pause stops new dispatches while active runs continue. Freeze stops dispatches and writes across the project (requires confirmation). Cancel stops one run. Reconcile checks an unconfirmed run without re-submitting it."
          />
        </div>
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
}: {
  row: SupervisedRunView
  p: ProjectControlStatus
  onOpenDetail: (runId: string) => void
} & Actions) {
  const profile = data.profiles.find((x) => x.profileId === row.profileId)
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
          <span>Last tool</span> {row.lastToolSummary ?? 'Unavailable'}
        </p>
        <p>
          <span>Handoff</span> {row.handoffSummary ?? 'None reported'}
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
      </div>
    </article>
  )
}

function Capacity({ data }: { data: RunControlSnapshot }) {
  return (
    <section className="rc-panel">
      <h2>
        <Users />
        Profile capacity
      </h2>
      <p className="rc-sub">Across all projects</p>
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
                <Badge state={full ? 'exhausted' : 'eligible'} />
              </div>
              <p>
                <b>
                  {p.activeRuns} / {p.maxConcurrentRuns}
                </b>{' '}
                active · {p.queuedAssignments} queued
              </p>
              <small>{p.reservedReviewPercent}% reserved for review</small>
            </div>
          </article>
        )
      })}
      {!data.profiles.length && <p className="empty">No profiles.</p>}
    </section>
  )
}

function Feed({ data }: { data: RunControlSnapshot }) {
  return (
    <section className="rc-panel">
      <h2>
        <Activity />
        Live activity
      </h2>
      <p className="rc-sub">
        {data.source === 'fixture' ? 'Fixture events' : 'Latest events'} · UTC
      </p>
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
            <p>{e.summary}</p>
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
  activeProjectId = '',
  onOpenRunDetail,
  onOpenControl,
}: {
  data: RunControlSnapshot
  send: (req: Submission) => boolean
  busy: boolean
  bindingOptions?: BindingOption[]
  activeProjectId?: string
  onOpenRunDetail: (runId: string) => void
  onOpenControl?: (intent: Intent) => void
}) {
  const [localIntent, setLocalIntent] = useState<Intent | null>(null)
  const open = onOpenControl ?? setLocalIntent
  const intent = onOpenControl ? null : localIntent
  const close = () => setLocalIntent(null)
  const invalidIntent = Boolean(intent && !allowed(data, intent))
  useEffect(() => {
    if (invalidIntent) close()
  }, [invalidIntent])
  const observer =
    !data.capabilities.runControl ||
    (!!data.projects.length && data.projects.every((p) => !p.autonomyLevel))
  return (
    <>
      {observer && <ReadOnly />}
      <div className="rc-layout">
        <div className="rc-main">
          <h2>
            <Layers3 />
            Projects <small>{data.projects.length}</small>
          </h2>
          <div className="rc-projects">
            {data.projects.map((p) => (
              <Project
                key={p.projectId}
                {...{ p, data, open }}
                highlighted={Boolean(activeProjectId && p.projectId === activeProjectId)}
              />
            ))}
            {!data.projects.length && <p>No visible projects.</p>}
          </div>
          <section className="rc-panel rc-table">
            <h2>
              <ListChecks />
              Supervised runs <small>{data.runs.length}</small>
            </h2>
            {data.runs.map((row) => {
              const project = data.projects.find(
                (p) => p.projectId === row.projectId,
              )
              if (!project) return null
              return (
                <Run
                  key={row.runId}
                  p={project}
                  {...{ row, data, open }}
                  onOpenDetail={onOpenRunDetail}
                />
              )
            })}
            {!data.runs.length && <p className="empty">No runs reported.</p>}
          </section>
        </div>
        <div className="rc-side">
          <Capacity data={data} />
          <Feed data={data} />
        </div>
      </div>
      {intent && !invalidIntent && (
        <Controls
          data={data}
          intent={intent}
          close={close}
          busy={busy}
          bindingOptions={bindingOptions}
          send={(req) => {
            if (send(req)) close()
          }}
        />
      )}
    </>
  )
}
