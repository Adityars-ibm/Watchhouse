import { TeamWork } from '../onboarding/Workflow.tsx'
import { useEffect, useRef, useState } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Clock3,
  ExternalLink,
  EyeOff,
  FileText,
  GitBranch,
  History,
  Inbox,
  Layers,
  LockKeyhole,
  MessageSquareText,
  PauseCircle,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react'
import type {
  DemoFeedbackItem,
  DesignRoomsSnapshot,
  DesignRoomView,
  EvidenceLink,
  IssueIntentRecord,
  MeetingDecision,
  MeetingRoomKind,
  RevealedPosition,
} from '../../contracts/rooms-v1.ts'
import { Panel } from '../memory/Panel.tsx'
import { createRoomsClient, RoomsApiError } from './client.ts'
import {
  loadRoomFixture,
  ROOM_FIXTURES,
  type RoomFixtureName,
} from './preview.ts'
import {
  deduplicatedIntents,
  demoFeedbackLabels,
  filterRooms,
  hasScopeChangePause,
  hasUnresolvedVeto,
  isBlindRound,
  isDeadlocked,
  phaseLabels,
  positionsByRound,
  ROOM_KINDS,
  roomKindLabels,
  safeEvidenceHref,
  stanceLabels,
  submissionSummary,
  visiblePositions,
} from './validation.ts'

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

function EvidenceList({ items }: { items: EvidenceLink[] }) {
  if (!items.length) return null
  return (
    <ul className="rooms-evidence" aria-label="Evidence links">
      {items.map((item, idx) => {
        const href = safeEvidenceHref(item.uri)
        return (
          <li key={`${item.kind}-${item.label}-${idx}`}>
            <FileText aria-hidden="true" />
            <span className="rooms-ev-kind">{item.kind}</span>
            {href ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {item.label}
                <ExternalLink aria-label="opens in new tab" />
              </a>
            ) : (
              <span>{item.label}</span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function PositionCard({ position: p }: { position: RevealedPosition }) {
  return (
    <article
      className={
        'rooms-position' +
        (p.stance === 'veto' ? ' veto' : '') +
        (p.isChallenger ? ' challenger' : '')
      }
    >
      <div className="rooms-line spread">
        <div className="rooms-line">
          <strong>{p.participantId}</strong>
          <span className="rooms-role">{p.role}</span>
          {p.isChallenger && (
            <span className="rooms-badge rooms-badge-challenger">
              <ShieldAlert aria-hidden="true" />
              Challenger
            </span>
          )}
        </div>
        <div className="rooms-line">
          <span className={`rooms-stance rooms-stance-${p.stance}`}>
            {stanceLabels[p.stance]}
          </span>
          <span className={`rooms-severity rooms-severity-${p.severity}`}>
            {p.severity}
          </span>
        </div>
      </div>
      <p>{p.summary}</p>
      <EvidenceList items={p.evidence} />
      {p.proposedAction && (
        <div className="rooms-action-note">
          <b>Proposed action:</b> {p.proposedAction}
        </div>
      )}
      <small>
        Round {p.round} · <Timestamp at={p.submittedAt} />
      </small>
    </article>
  )
}

function DemoFeedbackCard({ item }: { item: DemoFeedbackItem }) {
  return (
    <article
      className={
        'rooms-feedback' +
        (item.kind === 'scope_change' ? ' scope-change' : '') +
        (item.kind === 'blocker' ? ' blocker' : '')
      }
    >
      <div className="rooms-line spread">
        <div className="rooms-line">
          <span className={`rooms-fb-kind rooms-fb-${item.kind}`}>
            {demoFeedbackLabels[item.kind]}
          </span>
          <strong>{item.authorId}</strong>
          <span className="rooms-role">{item.role}</span>
        </div>
        {item.reopensSpecGate && (
          <span className="rooms-badge rooms-badge-danger">
            <GitBranch aria-hidden="true" />
            Reopens spec gate
          </span>
        )}
      </div>
      <p>{item.summary}</p>
      <EvidenceList items={item.evidence} />
      <small>
        <Timestamp at={item.createdAt} />
      </small>
    </article>
  )
}

function IssueIntentCard({ intent }: { intent: IssueIntentRecord }) {
  return (
    <article className="rooms-intent">
      <div className="rooms-line spread">
        <span className="rooms-badge rooms-badge-queued">
          <Layers aria-hidden="true" />
          queued_for_08 · GitHub issue not yet created
        </span>
        <small className="rooms-mono">{intent.intentId}</small>
      </div>
      <h4>{intent.title}</h4>
      <p>{intent.summary}</p>
      <dl className="rooms-mini-dl">
        <dt>Decision key</dt>
        <dd className="rooms-mono">{intent.decisionId}</dd>
        <dt>Room</dt>
        <dd className="rooms-mono">{intent.roomId}</dd>
        <dt>Created</dt>
        <dd>
          <Timestamp at={intent.createdAt} />
        </dd>
      </dl>
    </article>
  )
}

function DecisionCard({
  decision: d,
  intents,
}: {
  decision: MeetingDecision
  intents: IssueIntentRecord[]
}) {
  const uniqueIntents = deduplicatedIntents(intents)
  return (
    <section
      className="rooms-section rooms-decision"
      aria-label="Meeting decision"
    >
      <div className="rooms-line spread">
        <h3>
          <Scale aria-hidden="true" />
          Decision record
        </h3>
        <span className="rooms-badge rooms-badge-zero-pr">
          <ShieldCheck aria-hidden="true" />
          Meeting decision · Zero PR vote authority
        </span>
      </div>
      <div className="rooms-line rooms-decision-meta">
        <span className={`rooms-stance rooms-stance-${d.outcome}`}>
          {stanceLabels[d.outcome]}
        </span>
        <span>
          Decided by <b>{d.decidedBy}</b> · <Timestamp at={d.decidedAt} />
        </span>
        <span className="rooms-mono muted">{d.decisionId}</span>
      </div>
      <p className="rooms-rationale">{d.rationale}</p>
      {d.dissent.length > 0 && (
        <div className="rooms-dissent">
          <h4>Recorded dissent</h4>
          <ul>
            {d.dissent.map((entry, idx) => (
              <li key={idx}>{entry}</li>
            ))}
          </ul>
        </div>
      )}
      {d.revisitTrigger && (
        <div className="rooms-revisit">
          <b>Revisit trigger:</b> {d.revisitTrigger}
        </div>
      )}
      {d.actionItems.length > 0 && (
        <div className="rooms-actions-list">
          <h4>Action items</h4>
          <ul>
            {d.actionItems.map((item, idx) => (
              <li key={idx}>
                <span className="rooms-role">{item.owner}</span>
                <span>{item.summary}</span>
                <small>{item.dueCondition}</small>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="rooms-pr-note">
        <LockKeyhole aria-hidden="true" />
        <span>
          <code>prVoteAuthority: false</code> — meeting decisions can never
          count as a PR approval vote.
        </span>
      </div>
      {uniqueIntents.length > 0 && (
        <div className="rooms-intents-group">
          <div className="rooms-line spread">
            <h4>Queued parent issue intents</h4>
            <span className="rooms-badge rooms-badge-good">
              {uniqueIntents.length}{' '}
              {uniqueIntents.length === 1
                ? 'unique intent (deduplicated)'
                : 'unique intents'}
            </span>
          </div>
          {uniqueIntents.map((intent) => (
            <IssueIntentCard key={intent.intentId} intent={intent} />
          ))}
        </div>
      )}
    </section>
  )
}

function RoomDetail({ room }: { room: DesignRoomView }) {
  const blind = isBlindRound(room)
  const deadlocked = isDeadlocked(room)
  const pausedForSpec = hasScopeChangePause(room)
  const vetoPresent = hasUnresolvedVeto(room)
  const summary = submissionSummary(room)
  const { round1, round2 } = positionsByRound(room)
  const totalRevealed = visiblePositions(room).length
  const showDemoSection = room.kind === 'demo' || room.demoFeedback.length > 0

  return (
    <article className="rooms-detail" aria-labelledby={`room-title-${room.id}`}>
      <div className="rooms-detail-head">
        <div className="rooms-line spread">
          <div className="rooms-line">
            <span className={`rooms-kind rooms-kind-${room.kind}`}>
              {roomKindLabels[room.kind]}
            </span>
            <span className="rooms-chip">{room.projectName}</span>
            <span className="rooms-mono muted">{room.workRef}</span>
          </div>
          <span className={`rooms-phase rooms-phase-${room.phase}`}>
            {phaseLabels[room.phase]}
          </span>
        </div>
        <h2 id={`room-title-${room.id}`}>{room.title}</h2>
        <p className="rooms-question">{room.question}</p>
        <dl className="rooms-meta-grid">
          <div>
            <dt>Presenter</dt>
            <dd>{room.presenterId}</dd>
          </div>
          <div>
            <dt>Challenger</dt>
            <dd>{room.challengerId}</dd>
          </div>
          <div>
            <dt>Required roles</dt>
            <dd>{room.requiredRoles.join(', ')}</dd>
          </div>
          <div>
            <dt>Round</dt>
            <dd>Round {room.round} of 2</dd>
          </div>
          <div>
            <dt>Deadline</dt>
            <dd>
              <Timestamp at={room.deadlineAt} />
            </dd>
          </div>
          <div className="rooms-meta-wide">
            <dt>Outcome rule</dt>
            <dd>{room.outcomeRule}</dd>
          </div>
        </dl>
        {room.presenterEvidence.length > 0 && (
          <div className="rooms-presenter-ev">
            <h3>Presenter evidence</h3>
            <EvidenceList items={room.presenterEvidence} />
          </div>
        )}
      </div>

      {blind && (
        <div className="rooms-banner rooms-banner-blind" role="status">
          <EyeOff aria-hidden="true" />
          <div>
            <strong>Blind round active — responses hidden until reveal</strong>
            <p>
              Only submission status is visible until all required roles respond
              or the owner forces reveal after the deadline (missing roles are
              marked absent and never count as agreement).
            </p>
          </div>
        </div>
      )}

      {deadlocked && (
        <div className="rooms-banner rooms-banner-deadlock" role="alert">
          <AlertOctagon aria-hidden="true" />
          <div>
            <strong>
              Deadlocked after Round 2 — Escalated to owner · Transition blocked
            </strong>
            <p>
              Unresolved disagreement or veto prevented an eligible decision.
              The affected workflow transition remains blocked until the owner
              resolves the escalated inbox request.
            </p>
            {room.escalatedInboxRequestId && (
              <div className="rooms-escalation-ref">
                <Inbox aria-hidden="true" />
                <span>
                  Needs You escalation:{' '}
                  <code className="rooms-mono">
                    {room.escalatedInboxRequestId}
                  </code>
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {pausedForSpec && (
        <div className="rooms-banner rooms-banner-scope" role="alert">
          <PauseCircle aria-hidden="true" />
          <div>
            <strong>
              Implementation paused · Spec amendment &amp; re-demo required
            </strong>
            <p>
              A demo scope change reopened the spec gate. Dependent
              implementation is paused while all prior positions and demo
              feedback remain preserved.
            </p>
            <div className="rooms-line rooms-flags">
              <span className="rooms-badge rooms-badge-scope">
                specAmendmentRequested: {String(room.specAmendmentRequested)}
              </span>
              <span className="rooms-badge rooms-badge-scope">
                requiresReDemo: {String(room.requiresReDemo)}
              </span>
              <span className="rooms-badge rooms-badge-good">
                <History aria-hidden="true" />
                History preserved
              </span>
            </div>
          </div>
        </div>
      )}

      <section
        className="rooms-section"
        aria-label="Independent submission status"
      >
        <div className="rooms-line spread">
          <h3>
            <UserCheck aria-hidden="true" />
            Independent response status
          </h3>
          <span className="muted">
            {summary.submitted}/{summary.total} submitted · {summary.waiting}{' '}
            waiting
          </span>
        </div>
        <ul className="rooms-submissions">
          {room.submissionStatuses.map((s) => (
            <li
              key={s.participantId}
              className={s.submitted ? 'submitted' : 'waiting'}
            >
              <div className="rooms-line">
                <strong>{s.participantId}</strong>
                <span className="rooms-role">{s.role}</span>
                {s.isChallenger && (
                  <span className="rooms-badge rooms-badge-challenger">
                    Challenger
                  </span>
                )}
              </div>
              <div className="rooms-line">
                {s.submitted ? (
                  <span className="rooms-sub-status is-submitted">
                    <CheckCircle2 aria-hidden="true" />
                    Submitted
                    {s.submittedAt && (
                      <small>
                        <Timestamp at={s.submittedAt} />
                      </small>
                    )}
                  </span>
                ) : (
                  <span className="rooms-sub-status is-waiting">
                    <Clock3 aria-hidden="true" />
                    Waiting
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="rooms-section" aria-label="Revealed transcript">
        <div className="rooms-line spread">
          <h3>
            <MessageSquareText aria-hidden="true" />
            {blind ? 'Transcript sealed' : 'Revealed transcript'}
          </h3>
          {!blind && (
            <span className="muted">
              {totalRevealed} {totalRevealed === 1 ? 'position' : 'positions'}
              {vetoPresent && ' · Unresolved veto present'}
            </span>
          )}
        </div>
        {blind ? (
          <div className="rooms-sealed">
            <LockKeyhole aria-hidden="true" />
            <p>
              No position content is rendered during Blind Round 1. Independent
              responses unlock together at reveal.
            </p>
          </div>
        ) : totalRevealed === 0 ? (
          <p className="rooms-empty">No revealed positions yet.</p>
        ) : (
          <div className="rooms-rounds">
            {round1.length > 0 && (
              <div className="rooms-round-group">
                <h4>Round 1 · Independent positions ({round1.length})</h4>
                {round1.map((pos) => (
                  <PositionCard key={pos.id} position={pos} />
                ))}
              </div>
            )}
            {round2.length > 0 && (
              <div className="rooms-round-group">
                <h4>Round 2 · Rebuttal ({round2.length})</h4>
                {round2.map((pos) => (
                  <PositionCard key={pos.id} position={pos} />
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {showDemoSection && (
        <section className="rooms-section" aria-label="Demo feedback">
          <div className="rooms-line spread">
            <h3>
              <AlertTriangle aria-hidden="true" />
              Demo feedback &amp; defects
            </h3>
            <span className="muted">
              {room.demoFeedback.length}{' '}
              {room.demoFeedback.length === 1 ? 'item' : 'items'}
            </span>
          </div>
          {room.demoFeedback.length === 0 ? (
            <p className="rooms-empty">No demo feedback recorded yet.</p>
          ) : (
            <div className="rooms-feedback-list">
              {room.demoFeedback.map((item) => (
                <DemoFeedbackCard key={item.id} item={item} />
              ))}
            </div>
          )}
        </section>
      )}

      {room.decision && (
        <DecisionCard decision={room.decision} intents={room.issueIntents} />
      )}
    </article>
  )
}

function RoomsWorkspace({
  initialRoom,
  live,
  fixtureName,
}: {
  live: boolean
  initialRoom?: string
  fixtureName: RoomFixtureName
}) {
  const [client] = useState(() => createRoomsClient())
  const [data, setData] = useState<DesignRoomsSnapshot | null>(() =>
    live ? null : loadRoomFixture(fixtureName),
  )
  const [error, setError] = useState<RoomsApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const [projectFilter, setProjectFilter] = useState('')
  const [kindFilter, setKindFilter] = useState<MeetingRoomKind | 'all'>('all')
  const [selectedId, setSelectedId] = useState(initialRoom ?? '')
  const current = useRef<AbortController | null>(null)

  async function load(
    operation?: (signal: AbortSignal) => Promise<void>,
    nextProjectId = projectFilter,
  ) {
    if (!live) {
      setData(loadRoomFixture(fixtureName))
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
      const apiErr = err instanceof RoomsApiError ? err : new RoomsApiError(503)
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

  const filtered = data ? filterRooms(data, projectFilter, kindFilter) : []
  const activeRoom =
    filtered.find((r) => r.id === selectedId) ?? filtered[0] ?? null
  useEffect(() => {
    if (!live || busy || !activeRoom || !isBlindRound(activeRoom) ||
        !activeRoom.submissionStatuses.some(s=>!s.submitted)) return
    const timer = setTimeout(()=>void load(), 5000)
    return ()=>clearTimeout(timer)
  }, [live,busy,activeRoom,projectFilter])
  const uniqueSnapshotIntents = data
    ? deduplicatedIntents(data.issueIntents)
    : []
  const blindCount = data ? data.rooms.filter(isBlindRound).length : 0
  const deadlockCount = data ? data.rooms.filter(isDeadlocked).length : 0

  return (
    <div className="rooms-workspace">
      <div className="rooms-toolbar">
        <div className="rooms-stats" role="status">
          {busy ? (
            <span>Loading rooms…</span>
          ) : data ? (
            <>
              <span className="rooms-stat-pill">
                <Sparkles aria-hidden="true" />
                {data.rooms.length} {data.rooms.length === 1 ? 'room' : 'rooms'}
              </span>
              {blindCount > 0 && (
                <span className="rooms-stat-pill rooms-stat-blind">
                  <EyeOff aria-hidden="true" />
                  {blindCount} blind
                </span>
              )}
              {deadlockCount > 0 && (
                <span className="rooms-stat-pill rooms-stat-deadlock">
                  <AlertOctagon aria-hidden="true" />
                  {deadlockCount} deadlocked
                </span>
              )}
              <span className="rooms-stat-pill">
                <Layers aria-hidden="true" />
                {uniqueSnapshotIntents.length} issue{' '}
                {uniqueSnapshotIntents.length === 1 ? 'intent' : 'intents'}{' '}
                queued
              </span>
              <span className="muted">
                Snapshot <Timestamp at={data.snapshotAt} />
              </span>
            </>
          ) : null}
        </div>
        <div className="rooms-line rooms-controls">
          {data && data.projects.length > 0 && (
            <select
              aria-label="Filter rooms by project"
              value={projectFilter}
              onChange={(e) => {
                const next = e.target.value
                setProjectFilter(next)
                setSelectedId('')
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
        </div>
      </div>

      {data && (
        <div
          className="rooms-kind-filters"
          role="group"
          aria-label="Filter by meeting room kind"
        >
          <button
            className="rooms-pill"
            aria-pressed={kindFilter === 'all'}
            onClick={() => {
              setKindFilter('all')
              setSelectedId('')
            }}
          >
            All (
            {
              data.rooms.filter(
                (r) => !projectFilter || r.projectId === projectFilter,
              ).length
            }
            )
          </button>
          {ROOM_KINDS.map((kind) => {
            const count = filterRooms(data, projectFilter, kind).length
            return (
              <button
                key={kind}
                className="rooms-pill"
                aria-pressed={kindFilter === kind}
                onClick={() => {
                  setKindFilter(kind)
                  setSelectedId('')
                }}
              >
                {roomKindLabels[kind]} ({count})
              </button>
            )
          })}
        </div>
      )}

      {error && (
        <div role="alert" className="rooms-banner rooms-banner-deadlock">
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
          className="rooms-login"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            if (busy) return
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
          <div className="rooms-line">
            <label htmlFor="rooms-owner-secret">
              Owner secret
              <input
                id="rooms-owner-secret"
                type="password"
                autoComplete="off"
                required
                disabled={busy}
                placeholder="Paste owner secret"
              />
            </label>
            <button className="btn primary" disabled={busy}>
              Start owner session
            </button>
          </div>
        </form>
      )}

      {data && filtered.length === 0 && (
        <p className="rooms-empty rooms-card">
          No meeting rooms match the current filter.
        </p>
      )}

      {data && filtered.length > 0 && (
        <div className="rooms-layout">
          <aside className="rooms-agenda" aria-label="Meeting room agenda">
            {filtered.map((room) => {
              const selected = activeRoom?.id === room.id
              const sub = submissionSummary(room)
              return (
                <button
                  key={room.id}
                  className={'rooms-agenda-item' + (selected ? ' active' : '')}
                  aria-current={selected ? 'true' : undefined}
                  onClick={() => setSelectedId(room.id)}
                >
                  <div className="rooms-line spread">
                    <span className={`rooms-kind rooms-kind-${room.kind}`}>
                      {roomKindLabels[room.kind]}
                    </span>
                    <span className={`rooms-phase rooms-phase-${room.phase}`}>
                      {phaseLabels[room.phase]}
                    </span>
                  </div>
                  <strong>{room.title}</strong>
                  <div className="rooms-line muted rooms-agenda-meta">
                    <span>{room.projectName}</span>
                    <span>·</span>
                    <span className="rooms-mono">{room.workRef}</span>
                  </div>
                  <div className="rooms-line spread rooms-agenda-foot">
                    <small>
                      {sub.submitted}/{sub.total} responded
                    </small>
                    {room.implementationPausedForSpec ? (
                      <small className="rooms-flag-scope">
                        Paused for spec
                      </small>
                    ) : room.escalatedInboxRequestId ? (
                      <small className="rooms-flag-danger">Escalated</small>
                    ) : room.issueIntents.length > 0 ? (
                      <small className="rooms-flag-good">
                        {room.issueIntents.length} intent queued
                      </small>
                    ) : (
                      <small>Round {room.round}</small>
                    )}
                  </div>
                </button>
              )
            })}
          </aside>
          {activeRoom && (
            <div className="rooms-stack">
              <RoomDetail room={activeRoom} />
              {live &&
                activeRoom.kind === 'planning' &&
                activeRoom.decision?.outcome === 'accept' && (
                  <TeamWork key={activeRoom.id} room={activeRoom} />
                )}
              {live &&
                activeRoom.kind === 'planning' &&
                !activeRoom.decision &&
                !isDeadlocked(activeRoom) && (
                  <section className="rooms-card">
                    {isBlindRound(activeRoom) ? (() => {
                      const hasMissing = activeRoom.submissionStatuses.some(
                        (s) => !s.submitted,
                      )
                      const pastDeadline =
                        Date.parse(activeRoom.deadlineAt) <= Date.now()
                      const canForceReveal = hasMissing && pastDeadline
                      return (
                        <div className="rooms-stack">
                          <button
                            className="btn"
                            disabled={busy || (hasMissing && !canForceReveal)}
                            onClick={() =>
                              void load(async (signal) => {
                                await client.reveal(
                                  activeRoom.id,
                                  signal,
                                  canForceReveal,
                                )
                              })
                            }
                          >
                            {canForceReveal
                              ? 'Force reveal (past deadline)'
                              : 'Reveal responses'}
                          </button>
                          {hasMissing && !canForceReveal && (
                            <p className="muted">
                              Waiting for all required roles to submit before
                              reveal. Force reveal unlocks after the deadline.
                            </p>
                          )}
                        </div>
                      )
                    })() : (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault()
                          const form = new FormData(e.currentTarget)
                          const choice = (
                            e.nativeEvent as SubmitEvent
                          ).submitter?.getAttribute('value')
                          if (
                            choice !== 'accept' &&
                            choice !== 'revise' &&
                            choice !== 'defer' &&
                            choice !== 'decline'
                          )
                            return
                          const outcome = choice
                          const rationale = String(
                            form.get('reason') ?? '',
                          ).trim()
                          if (!rationale) return
                          void load(async (signal) => {
                            await client.recordDecision(
                              activeRoom.id,
                              {
                                outcome,
                                rationale,
                                dissent: activeRoom.revealedPositions
                                  .filter((p) => p.stance !== 'accept')
                                  .map((p) => p.summary),
                                issueTitle:
                                  activeRoom.title === 'First planning meeting'
                                    ? activeRoom.question.slice(0, 200)
                                    : activeRoom.title,
                                issueSummary: activeRoom.question.slice(0, 500),
                                actionItems:
                                  outcome === 'revise'
                                    ? [
                                        {
                                          owner: activeRoom.presenterId,
                                          summary: rationale,
                                          dueCondition:
                                            'Before reconsideration',
                                        },
                                      ]
                                    : [],
                                idempotencyKey: crypto.randomUUID(),
                              },
                              signal,
                            )
                          })
                        }}
                      >
                        <label>
                          Decision rationale
                          <input name="reason" required maxLength={500} />
                        </label>
                        <div className="rooms-line">
                          <button
                            className="btn"
                            disabled={busy}
                            value="revise"
                          >
                            Request more evidence
                          </button>
                          <button
                            className="btn primary"
                            disabled={busy || hasUnresolvedVeto(activeRoom)}
                            value="accept"
                          >
                            Accept plan
                          </button>
                          <button
                            className="btn"
                            disabled={busy}
                            value="decline"
                          >
                            Decline
                          </button>
                          <button className="btn" disabled={busy} value="defer">
                            Defer planning
                          </button>
                        </div>
                      </form>
                    )}
                  </section>
                )}
            </div>
          )}
        </div>
      )}

      {data && uniqueSnapshotIntents.length > 0 && (
        <section
          className="rooms-section rooms-intents-summary"
          aria-label="Snapshot issue intents summary"
        >
          <div className="rooms-line spread">
            <h3>
              <Layers aria-hidden="true" />
              Issue intents queued for Package 08
            </h3>
            <span className="rooms-badge rooms-badge-queued">
              {uniqueSnapshotIntents.length}{' '}
              {uniqueSnapshotIntents.length === 1 ? 'intent' : 'intents'} ·
              GitHub writes deferred
            </span>
          </div>
          <p className="muted">
            Deduplicated by <code>decisionId</code>. Repeated acceptance
            deliveries never create duplicate issue intents.
          </p>
        </section>
      )}
    </div>
  )
}

export function Rooms({
  initialRoom,
  back,
  live: controlledLive,
  onLiveChange,
}: {
  initialRoom?: string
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
  const [scenario, setScenario] = useState<RoomFixtureName>('All rooms')
  return (
    <Panel
      back={back}
      title="Design rooms"
      sourceLabel="Rooms"
      liveLabel="Live rooms"
      live={live}
      onLive={setLive}
      scenarios={Object.keys(ROOM_FIXTURES)}
      scenario={scenario}
      onScenario={(next) => setScenario(next as RoomFixtureName)}
      subtitle={
        live
          ? 'Blind round-1 positions, owner escalations, and demo scope gates synced from /api/v1/rooms.'
          : 'Preview all four meeting room protocols offline. No live requests or GitHub writes leave this page.'
      }
    >
      <RoomsWorkspace
        initialRoom={initialRoom}
        key={live ? 'live' : scenario}
        live={live}
        fixtureName={scenario}
      />
    </Panel>
  )
}
