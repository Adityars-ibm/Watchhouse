import { TeamWork, type TeamWorkAction } from '../onboarding/Workflow.tsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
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
  Plus,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react'
import type {
  DemoFeedbackItem,
  DemoFeedbackKind,
  DesignRoomsSnapshot,
  DesignRoomView,
  EvidenceLink,
  IssueIntentRecord,
  MeetingDecision,
  MeetingRoomKind,
  RevealedPosition,
} from '../../contracts/rooms-v1.ts'
import { Panel } from '../memory/Panel.tsx'
import { registryClient } from '../registry/client.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { TechDetails } from '../ui/MarkdownBlock.tsx'
import {
  humanizeLabel,
  isRawIdentifier,
  truncateWordBoundary,
} from '../ui/format.ts'
import { parseNavState, serializeNavSearch } from '../ui/navigation.ts'
import { OwnerAuthPrompt } from '../ui/OwnerAuth.tsx'
import { Timestamp } from '../ui/Timestamp.tsx'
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

type AgentNameMap = Record<string, string>

function resolveAgentName(id: string, agentNames: AgentNameMap): string {
  return agentNames[id] ?? id
}

function AgentName({
  id,
  agentNames,
}: {
  id: string
  agentNames: AgentNameMap
}) {
  const display = resolveAgentName(id, agentNames)
  return (
    <span title={display !== id ? id : undefined}>{display}</span>
  )
}

function roomDisplayTitle(
  room: DesignRoomView,
  maxLength = 96,
): {
  heading: string
  fullHeading: string
  context: string | null
  showQuestionSeparately: boolean
} {
  const isGenericKickoff = room.title.trim() === 'First planning meeting'
  const question = room.question.trim()
  const rawHeading =
    isGenericKickoff && question ? question : room.title.trim()
  const shortened = truncateWordBoundary(rawHeading, maxLength)
  return {
    heading: shortened.text,
    fullHeading: rawHeading,
    context: isGenericKickoff && question ? 'Planning kickoff' : null,
    showQuestionSeparately:
      Boolean(question) &&
      (!isGenericKickoff || shortened.truncated),
  }
}

function visibleWorkRef(workRef: string): string | null {
  return isRawIdentifier(workRef) ? null : workRef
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
            <span
              className="rooms-ev-kind"
              style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
            >
              {humanizeLabel(item.kind)}
            </span>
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

function PositionCard({
  position: p,
  agentNames,
}: {
  position: RevealedPosition
  agentNames: AgentNameMap
}) {
  const [expandedAction, setExpandedAction] = useState(false)
  const proposedShort = p.proposedAction
    ? truncateWordBoundary(p.proposedAction, 200)
    : null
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
          <strong>
            <AgentName id={p.participantId} agentNames={agentNames} />
          </strong>
          <span className="rooms-role">{humanizeLabel(p.role)}</span>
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
            {humanizeLabel(p.severity)}
          </span>
        </div>
      </div>
      <p>{p.summary}</p>
      <EvidenceList items={p.evidence} />
      {p.proposedAction && proposedShort && (
        <div className="rooms-action-note">
          <b>Proposed action:</b>{' '}
          {expandedAction || !proposedShort.truncated
            ? p.proposedAction
            : proposedShort.text}
          {proposedShort.truncated && (
            <>
              {' '}
              <button
                type="button"
                style={{
                  background: 'transparent',
                  border: 0,
                  padding: 0,
                  color: 'var(--gold)',
                  fontSize: 'inherit',
                  fontWeight: 600,
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
                onClick={() => setExpandedAction((prev) => !prev)}
              >
                {expandedAction ? 'Show less' : 'Show more'}
              </button>
            </>
          )}
        </div>
      )}
      <small>
        Round {p.round} · <Timestamp value={p.submittedAt} />
      </small>
    </article>
  )
}

function DemoFeedbackCard({
  item,
  agentNames,
}: {
  item: DemoFeedbackItem
  agentNames: AgentNameMap
}) {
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
          <strong>
            <AgentName id={item.authorId} agentNames={agentNames} />
          </strong>
          <span className="rooms-role">{humanizeLabel(item.role)}</span>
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
        <Timestamp value={item.createdAt} />
      </small>
    </article>
  )
}

function IssueIntentCard({ intent }: { intent: IssueIntentRecord }) {
  const rawTitle = intent.title.replace(/\s+/g, ' ').trim()
  const rawSummary = intent.summary.replace(/\s+/g, ' ').trim()
  const looksMidWordCut =
    rawSummary.length > rawTitle.length &&
    rawSummary.startsWith(rawTitle) &&
    /[A-Za-z0-9]/.test(rawTitle[rawTitle.length - 1] ?? '') &&
    /[A-Za-z0-9]/.test(rawSummary[rawTitle.length] ?? '')
  const headingSource = looksMidWordCut ? rawSummary : rawTitle || rawSummary
  const headingInfo = truncateWordBoundary(headingSource, 96)
  const showSummary =
    Boolean(rawSummary) &&
    (headingInfo.truncated ||
      rawSummary.toLowerCase() !== headingInfo.text.toLowerCase())

  return (
    <article className="rooms-intent">
      <div className="rooms-line spread">
        <span className="rooms-badge rooms-badge-queued">
          <Layers aria-hidden="true" />
          Queued for delivery · GitHub issue pending
        </span>
        <small className="muted">
          <Timestamp value={intent.createdAt} />
        </small>
      </div>
      <h4 title={rawTitle || rawSummary}>{headingInfo.text}</h4>
      {showSummary && <p>{rawSummary}</p>}
      <TechDetails label="Technical details">
        <dl className="rooms-mini-dl">
          <dt>Intent ID</dt>
          <dd className="rooms-mono">{intent.intentId}</dd>
          <dt>Decision key</dt>
          <dd className="rooms-mono">{intent.decisionId}</dd>
          <dt>Room ID</dt>
          <dd className="rooms-mono">{intent.roomId}</dd>
        </dl>
      </TechDetails>
    </article>
  )
}

function DecisionCard({
  decision: d,
  intents,
  agentNames,
}: {
  decision: MeetingDecision
  intents: IssueIntentRecord[]
  agentNames: AgentNameMap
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
          <HelpTip
            label="Decision record help"
            content="Meeting decisions capture team alignment and dissent only. They never count as a pull request approval vote."
          />
        </h3>
        <span className="rooms-badge rooms-badge-zero-pr">
          <ShieldCheck aria-hidden="true" />
          Meeting decision · No PR vote authority
        </span>
      </div>
      <div className="rooms-line rooms-decision-meta">
        <span className={`rooms-stance rooms-stance-${d.outcome}`}>
          {stanceLabels[d.outcome]}
        </span>
        <span>
          Decided by{' '}
          <b>
            <AgentName id={d.decidedBy} agentNames={agentNames} />
          </b>{' '}
          · <Timestamp value={d.decidedAt} />
        </span>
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
                <span className="rooms-role">
                  <AgentName id={item.owner} agentNames={agentNames} />
                </span>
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
          Meeting decisions never count as a PR approval vote.
        </span>
      </div>
      <TechDetails label="Technical details">
        <dl className="rooms-mini-dl">
          <dt>Decision ID</dt>
          <dd className="rooms-mono">{d.decisionId}</dd>
        </dl>
      </TechDetails>
      {uniqueIntents.length > 0 && (
        <div className="rooms-intents-group">
          <div className="rooms-line spread">
            <h4>
              Queued follow-up issue intents{' '}
              <HelpTip
                label="Issue intents help"
                content="Accepted planning decisions queue a single deduplicated follow-up issue intent for Delivery so repeated deliveries never create duplicates."
              />
            </h4>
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

function RoomDetail({
  room,
  agentNames,
  headerAction,
}: {
  room: DesignRoomView
  agentNames: AgentNameMap
  headerAction?: ReactNode
}) {
  const blind = isBlindRound(room)
  const deadlocked = isDeadlocked(room)
  const pausedForSpec = hasScopeChangePause(room)
  const vetoPresent = hasUnresolvedVeto(room)
  const summary = submissionSummary(room)
  const { round1, round2 } = positionsByRound(room)
  const totalRevealed = visiblePositions(room).length
  const showDemoSection = room.kind === 'demo' || room.demoFeedback.length > 0
  const titleInfo = roomDisplayTitle(room)
  const inboxHref = `${window.location.pathname}${serializeNavSearch(
    { tab: 'inbox', projectId: room.projectId },
    window.location.search,
  )}`

  return (
    <article className="rooms-detail" aria-labelledby={`room-title-${room.id}`}>
      <div className="rooms-detail-head">
        <div className="rooms-line spread">
          <div className="rooms-line">
            <span className={`rooms-kind rooms-kind-${room.kind}`}>
              {roomKindLabels[room.kind]}
            </span>
            {titleInfo.context && (
              <span className="rooms-chip">{titleInfo.context}</span>
            )}
            <span className="rooms-chip">{room.projectName}</span>
            {visibleWorkRef(room.workRef) && (
              <span className="rooms-mono muted">{room.workRef}</span>
            )}
          </div>
          <div className="rooms-line">
            <span className={`rooms-phase rooms-phase-${room.phase}`}>
              {phaseLabels[room.phase]}
            </span>
            {headerAction}
          </div>
        </div>
        <h2 id={`room-title-${room.id}`} title={titleInfo.fullHeading}>
          {titleInfo.heading}
        </h2>
        {titleInfo.showQuestionSeparately && (
          <p className="rooms-question">{room.question}</p>
        )}
        <dl className="rooms-meta-grid">
          <div>
            <dt>Presenter</dt>
            <dd>
              <AgentName id={room.presenterId} agentNames={agentNames} />
            </dd>
          </div>
          <div>
            <dt>Challenger</dt>
            <dd>
              <AgentName id={room.challengerId} agentNames={agentNames} />
            </dd>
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
              <Timestamp value={room.deadlineAt} />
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
            <div className="rooms-line">
              <strong>Blind round active — responses hidden until reveal</strong>
              <HelpTip
                label="Blind Round 1 help"
                content="Positions stay hidden until all required roles submit (or the owner forces reveal after the deadline) so participants form independent judgments without anchoring on peer opinions."
              />
            </div>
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
            <div className="rooms-line">
              <strong>
                Deadlocked after Round 2 — Escalated to owner · Transition blocked
              </strong>
              <HelpTip
                label="Deadlock escalation help"
                content="If a disagreement or veto stays unresolved after two rounds, Watchhouse escalates the decision to Needs You and blocks the workflow transition until the owner resolves it."
              />
            </div>
            <p>
              Unresolved disagreement or veto prevented an eligible decision.
              The affected workflow transition remains blocked until the owner
              resolves the escalated request in Needs You.
            </p>
            {room.escalatedInboxRequestId && (
              <div className="rooms-line" style={{ marginTop: 8 }}>
                <a
                  href={inboxHref}
                  className="btn primary"
                  style={{ minHeight: 32, padding: '5px 12px', fontSize: 12.5 }}
                  onClick={(e) => {
                    e.preventDefault()
                    window.history.pushState(null, '', inboxHref)
                    window.dispatchEvent(new PopStateEvent('popstate'))
                  }}
                >
                  <Inbox aria-hidden="true" />
                  Open in Needs You
                </a>
              </div>
            )}
          </div>
        </div>
      )}

      {pausedForSpec && (
        <div className="rooms-banner rooms-banner-scope" role="alert">
          <PauseCircle aria-hidden="true" />
          <div>
            <div className="rooms-line">
              <strong>
                Implementation paused · Spec update &amp; re-demo required
              </strong>
              <HelpTip
                label="Scope change pause help"
                content="When demo feedback changes scope, dependent implementation pauses and the spec gate reopens so the updated plan is agreed before coding continues. Prior discussion history stays preserved."
              />
            </div>
            <p>
              A demo scope change reopened the spec gate. Dependent
              implementation is paused while all prior positions and demo
              feedback remain preserved.
            </p>
            <div className="rooms-line rooms-flags">
              {room.specAmendmentRequested && (
                <span className="rooms-badge rooms-badge-scope">
                  Spec update requested
                </span>
              )}
              {room.requiresReDemo && (
                <span className="rooms-badge rooms-badge-scope">
                  Re-demo required
                </span>
              )}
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
                <strong>
                  <AgentName id={s.participantId} agentNames={agentNames} />
                </strong>
                <span className="rooms-role">{humanizeLabel(s.role)}</span>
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
                        <Timestamp value={s.submittedAt} />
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
            {blind && (
              <HelpTip
                label="Blind Round 1 transcript help"
                content="Positions remain hidden during Blind Round 1 so agents submit independent feedback before seeing peer views."
              />
            )}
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
                  <PositionCard
                    key={pos.id}
                    position={pos}
                    agentNames={agentNames}
                  />
                ))}
              </div>
            )}
            {round2.length > 0 && (
              <div className="rooms-round-group">
                <h4>Round 2 · Rebuttal ({round2.length})</h4>
                {round2.map((pos) => (
                  <PositionCard
                    key={pos.id}
                    position={pos}
                    agentNames={agentNames}
                  />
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
              <HelpTip
                label="Demo room help"
                content="Demo rooms verify working output before delivery. Routine tasks and defects are tracked here; scope changes automatically reopen the spec approval gate and require a re-demo."
              />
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
                <DemoFeedbackCard
                  key={item.id}
                  item={item}
                  agentNames={agentNames}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {room.decision && (
        <DecisionCard
          decision={room.decision}
          intents={room.issueIntents}
          agentNames={agentNames}
        />
      )}

      <TechDetails label="Technical details">
        <dl className="rooms-mini-dl">
          <dt>Room ID</dt>
          <dd className="rooms-mono">{room.id}</dd>
          <dt>Work ref</dt>
          <dd className="rooms-mono">{room.workRef}</dd>
          {room.escalatedInboxRequestId && (
            <>
              <dt>Escalation request ID</dt>
              <dd className="rooms-mono">{room.escalatedInboxRequestId}</dd>
            </>
          )}
          <dt>Presenter ID</dt>
          <dd className="rooms-mono">{room.presenterId}</dd>
          <dt>Challenger ID</dt>
          <dd className="rooms-mono">{room.challengerId}</dd>
        </dl>
      </TechDetails>
    </article>
  )
}

function DemoFeedbackForm({
  room,
  busy,
  onSubmit,
}: {
  room: DesignRoomView
  busy: boolean
  onSubmit: (payload: {
    authorId: string
    role: string
    kind: DemoFeedbackKind
    summary: string
    evidence: EvidenceLink[]
    idempotencyKey: string
  }) => Promise<boolean>
}) {
  const [authorId, setAuthorId] = useState('local-owner')
  const [role, setRole] = useState('owner')
  const [kind, setKind] = useState<DemoFeedbackKind>('task')
  const [summary, setSummary] = useState('')
  const [evidenceLabel, setEvidenceLabel] = useState('')
  const [evidenceKind, setEvidenceKind] =
    useState<EvidenceLink['kind']>('preview')
  const [evidenceUri, setEvidenceUri] = useState('')
  const [formError, setFormError] = useState('')
  const [savedNotice, setSavedNotice] = useState('')

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const trimmedAuthor = authorId.trim()
    const trimmedRole = role.trim()
    const trimmedSummary = summary.trim()
    const trimmedLabel = evidenceLabel.trim()
    const trimmedUri = evidenceUri.trim()

    if (!trimmedAuthor || /\s/.test(trimmedAuthor)) {
      setFormError('Author ID is required and must not contain spaces.')
      return
    }
    if (!trimmedRole || !trimmedSummary) {
      setFormError('Role and feedback summary are required.')
      return
    }
    if (trimmedUri && !safeEvidenceHref(trimmedUri)) {
      setFormError('Evidence URL must start with https:// and contain no credentials.')
      return
    }
    if (trimmedUri && !trimmedLabel) {
      setFormError('Add a short label for the evidence link.')
      return
    }

    const evidence: EvidenceLink[] = trimmedLabel
      ? [
          {
            label: trimmedLabel,
            kind: evidenceKind,
            uri: trimmedUri || null,
          },
        ]
      : []

    setFormError('')
    setSavedNotice('')
    const ok = await onSubmit({
      authorId: trimmedAuthor,
      role: trimmedRole,
      kind,
      summary: trimmedSummary,
      evidence,
      idempotencyKey: crypto.randomUUID(),
    })
    if (!ok) {
      setFormError('Could not record demo feedback. Check the error banner and try again.')
      return
    }
    setSummary('')
    setEvidenceLabel('')
    setEvidenceUri('')
    setSavedNotice(
      kind === 'scope_change'
        ? 'Scope change recorded. Spec gate reopened and re-demo required.'
        : 'Demo feedback recorded.',
    )
  }

  return (
    <section className="rooms-card" aria-label="Record demo feedback">
      <div className="rooms-stack">
        <h3>
          <AlertTriangle aria-hidden="true" />
          Record demo feedback
          <HelpTip
            label="Demo room feedback help"
            content="Choose task, defect, or follow-up to log normal findings. Choosing scope change pauses implementation, reopens the spec gate, and requires a re-demo."
          />
        </h3>
        <form
          className="rooms-stack"
          style={{ gap: 10 }}
          onSubmit={(e) => void handleSubmit(e)}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: 10,
            }}
          >
            <label style={{ display: 'grid', gap: 4 }}>
              Author ID
              <input
                value={authorId}
                onChange={(e) => setAuthorId(e.target.value)}
                required
                maxLength={64}
                placeholder="local-owner"
              />
            </label>
            <label style={{ display: 'grid', gap: 4 }}>
              Role
              <input
                value={role}
                onChange={(e) => setRole(e.target.value)}
                required
                maxLength={64}
                placeholder="owner"
              />
            </label>
            <label style={{ display: 'grid', gap: 4 }}>
              Feedback kind
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as DemoFeedbackKind)}
              >
                {(Object.keys(demoFeedbackLabels) as DemoFeedbackKind[]).map(
                  (k) => (
                    <option key={k} value={k}>
                      {demoFeedbackLabels[k]}
                    </option>
                  ),
                )}
              </select>
            </label>
          </div>
          {kind === 'scope_change' && (
            <p className="notice" role="status" style={{ margin: 0 }}>
              Scope change feedback reopens the spec gate, pauses dependent
              implementation, and requires a re-demo.
            </p>
          )}
          <label style={{ display: 'grid', gap: 4 }}>
            Summary
            <textarea
              rows={3}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              required
              maxLength={512}
              placeholder="Describe the demo observation, defect, or scope change…"
            />
          </label>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              gap: 10,
            }}
          >
            <label style={{ display: 'grid', gap: 4 }}>
              Evidence label (optional)
              <input
                value={evidenceLabel}
                onChange={(e) => setEvidenceLabel(e.target.value)}
                maxLength={120}
                placeholder="Screenshot or preview check"
              />
            </label>
            <label style={{ display: 'grid', gap: 4 }}>
              Evidence kind
              <select
                value={evidenceKind}
                onChange={(e) =>
                  setEvidenceKind(e.target.value as EvidenceLink['kind'])
                }
              >
                <option value="preview">Preview</option>
                <option value="spec">Spec</option>
                <option value="commit">Commit</option>
                <option value="issue">Issue</option>
                <option value="metric">Metric</option>
                <option value="research">Research</option>
              </select>
            </label>
            <label style={{ display: 'grid', gap: 4 }}>
              Evidence URL (optional HTTPS)
              <input
                value={evidenceUri}
                onChange={(e) => setEvidenceUri(e.target.value)}
                placeholder="https://…"
              />
            </label>
          </div>
          {formError && (
            <p role="alert" className="notice" style={{ margin: 0 }}>
              {formError}
            </p>
          )}
          {savedNotice && (
            <p role="status" className="notice" style={{ margin: 0 }}>
              {savedNotice}
            </p>
          )}
          <div className="rooms-line">
            <button className="btn primary" disabled={busy} type="submit">
              {busy ? 'Recording…' : 'Record feedback'}
            </button>
            {visibleWorkRef(room.workRef) && (
              <small className="muted">Room: {room.workRef}</small>
            )}
          </div>
        </form>
      </div>
    </section>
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
  const [projectFilter, setProjectFilter] = useState(() =>
    live ? parseNavState(window.location.search).projectId : '',
  )
  const [kindFilter, setKindFilter] = useState<MeetingRoomKind | 'all'>('all')
  const [selectedId, setSelectedId] = useState(initialRoom ?? '')
  const [agentNames, setAgentNames] = useState<AgentNameMap>({})
  const [draftModal, setDraftModal] = useState<{
    roomId: string
    action: TeamWorkAction
    source?: string
    nonce: number
  } | null>(null)
  const [nowMs, setNowMs] = useState(Date.now)
  const current = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!live) return
    const handlePop = () => {
      setProjectFilter(parseNavState(window.location.search).projectId)
    }
    window.addEventListener('popstate', handlePop)
    return () => window.removeEventListener('popstate', handlePop)
  }, [live])

  // Non-fatal lookup to resolve bindingId / damAgentId UUIDs to human names.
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
        const names: AgentNameMap = {}
        for (const b of snapshot.bindings) {
          const displayName =
            profileNameById.get(b.profileId) ??
            discoveredLabelById.get(b.damAgentId) ??
            b.profileId
          names[b.bindingId] = displayName
          names[b.damAgentId] = displayName
          if (!names[b.profileId]) names[b.profileId] = displayName
        }
        setAgentNames(names)
      })
      .catch(() => {
        // Non-fatal: falls back to raw IDs if Registry is unreachable.
      })
    return () => controller.abort()
  }, [live, error?.status])

  async function load(
    operation?: (signal: AbortSignal) => Promise<void>,
    nextProjectId = projectFilter,
  ): Promise<boolean> {
    if (!live) {
      setData(loadRoomFixture(fixtureName))
      setError(null)
      return true
    }
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setBusy(true)
    setError(null)
    try {
      await operation?.(signal)
      if (signal.aborted) return false
      const snapshot = await client.load(signal, nextProjectId || undefined)
      if (signal.aborted) return false
      setData(snapshot)
      setError(null)
      return true
    } catch (err) {
      if (signal.aborted) return false
      const apiErr = err instanceof RoomsApiError ? err : new RoomsApiError(503)
      setData(null)
      setError(apiErr)
      return false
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
    if (!live || !activeRoom || !isBlindRound(activeRoom)) return
    const msUntilDeadline = Date.parse(activeRoom.deadlineAt) - Date.now()
    if (msUntilDeadline <= 0) return
    const timer = setTimeout(
      () => setNowMs(Date.now()),
      Math.min(msUntilDeadline + 50, 30_000),
    )
    return () => clearTimeout(timer)
  }, [live, activeRoom, nowMs])
  useEffect(() => {
    if (!live || busy || !activeRoom || !isBlindRound(activeRoom) ||
        !activeRoom.submissionStatuses.some(s=>!s.submitted)) return
    const timer = setTimeout(()=>void load(), 5000)
    return ()=>clearTimeout(timer)
  }, [live,busy,activeRoom,projectFilter])
  const uniqueSnapshotIntents = data
    ? deduplicatedIntents(data.issueIntents)
    : []
  const activeRoomIntentIds = new Set(
    activeRoom?.decision
      ? deduplicatedIntents(activeRoom.issueIntents).map((i) => i.decisionId)
      : [],
  )
  const otherSnapshotIntents = uniqueSnapshotIntents.filter(
    (i) => !activeRoomIntentIds.has(i.decisionId),
  )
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
                Snapshot <Timestamp value={data.snapshotAt} />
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
                Confirm the server is reachable or sign in again, then retry.
              </p>
            )}
          </div>
        </div>
      )}

      {live && error?.status === 401 && (
        <OwnerAuthPrompt
          onSignedIn={() => {
            if (!busy) void load()
          }}
        />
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
                  <strong title={roomDisplayTitle(room, 72).fullHeading}>
                    {roomDisplayTitle(room, 72).heading}
                  </strong>
                  <div className="rooms-line muted rooms-agenda-meta">
                    <span>{room.projectName}</span>
                    {visibleWorkRef(room.workRef) && (
                      <>
                        <span>·</span>
                        <span className="rooms-mono">{room.workRef}</span>
                      </>
                    )}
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
              <RoomDetail
                room={activeRoom}
                agentNames={agentNames}
                headerAction={
                  live &&
                  activeRoom.kind === 'planning' &&
                  activeRoom.decision?.outcome === 'accept' ? (
                    <button
                      type="button"
                      className="btn btn-cta"
                      onClick={() =>
                        setDraftModal({
                          roomId: activeRoom.id,
                          action: 'spec',
                          nonce: Date.now(),
                        })
                      }
                    >
                      <Plus aria-hidden="true" />
                      Draft spec
                    </button>
                  ) : undefined
                }
              />
              {live &&
                activeRoom.kind === 'planning' &&
                activeRoom.decision?.outcome === 'accept' && (
                  <TeamWork
                    key={activeRoom.id}
                    room={activeRoom}
                    agentNames={agentNames}
                    modalRequest={
                      draftModal?.roomId === activeRoom.id ? draftModal : null
                    }
                    onOpenModal={(action, source) =>
                      setDraftModal({
                        roomId: activeRoom.id,
                        action,
                        source,
                        nonce: Date.now(),
                      })
                    }
                    onCloseModal={() => setDraftModal(null)}
                  />
                )}
              {live &&
                !activeRoom.decision &&
                !isDeadlocked(activeRoom) && (
                  <section className="rooms-card">
                    {isBlindRound(activeRoom) ? (() => {
                      const hasMissing = activeRoom.submissionStatuses.some(
                        (s) => !s.submitted,
                      )
                      const pastDeadline =
                        Date.parse(activeRoom.deadlineAt) <= nowMs
                      const canForceReveal = hasMissing && pastDeadline
                      return (
                        <div className="rooms-stack">
                          <div className="rooms-line">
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
                            <HelpTip
                              label="Reveal responses help"
                              content="Unlocks all submitted Blind Round 1 positions together once every required role responds. After the deadline passes, you can force reveal; missing roles are recorded as absent."
                            />
                          </div>
                          {hasMissing && !canForceReveal && (
                            <p className="muted">
                              Waiting for all required roles to submit before
                              reveal. Force reveal unlocks after the deadline.
                            </p>
                          )}
                          {canForceReveal && (
                            <p className="notice" role="status" style={{ margin: 0 }}>
                              Deadline has passed. Forcing reveal unlocks
                              submitted responses and marks missing roles absent
                              (never counted as agreement).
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
                          const isPlanning = activeRoom.kind === 'planning'
                          void load(async (signal) => {
                            await client.recordDecision(
                              activeRoom.id,
                              {
                                outcome,
                                rationale,
                                dissent: activeRoom.revealedPositions
                                  .filter((p) => p.stance !== 'accept')
                                  .map((p) => p.summary),
                                ...(isPlanning
                                  ? {
                                      issueTitle:
                                        activeRoom.title ===
                                        'First planning meeting'
                                          ? activeRoom.question.slice(0, 200)
                                          : activeRoom.title,
                                      issueSummary: activeRoom.question.slice(
                                        0,
                                        500,
                                      ),
                                    }
                                  : {}),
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
                            {activeRoom.kind === 'planning'
                              ? 'Accept plan'
                              : 'Accept decision'}
                          </button>
                          <button
                            className="btn"
                            disabled={busy}
                            value="decline"
                          >
                            Decline
                          </button>
                          <button className="btn" disabled={busy} value="defer">
                            {activeRoom.kind === 'planning'
                              ? 'Defer planning'
                              : 'Defer'}
                          </button>
                          <HelpTip
                            label="Decision outcomes help"
                            content="Accept queues one follow-up issue intent (planning rooms only) and unlocks Draft spec. Request more evidence asks the presenter to revise; Decline closes the pitch; Defer parks it for later. Meeting decisions never approve PRs."
                          />
                        </div>
                      </form>
                    )}
                  </section>
                )}
              {live && activeRoom.kind === 'demo' && (
                <DemoFeedbackForm
                  key={`demo-fb-${activeRoom.id}`}
                  room={activeRoom}
                  busy={busy}
                  onSubmit={(payload) =>
                    load(async (signal) => {
                      await client.submitDemoFeedback(
                        activeRoom.id,
                        payload,
                        signal,
                      )
                    })
                  }
                />
              )}
            </div>
          )}
        </div>
      )}

      {data && otherSnapshotIntents.length > 0 && (
        <section
          className="rooms-section rooms-intents-summary"
          aria-label="Other queued issue intents summary"
        >
          <div className="rooms-line spread">
            <h3>
              <Layers aria-hidden="true" />
              {activeRoomIntentIds.size > 0
                ? 'Other queued follow-up issue intents'
                : 'Follow-up issue intents queued for delivery'}
              <HelpTip
                label="Queued issue intents help"
                content="Accepted planning meetings queue one deduplicated follow-up issue intent per decision so GitHub issues can be created without duplicates."
              />
            </h3>
            <span className="rooms-badge rooms-badge-queued">
              {otherSnapshotIntents.length}{' '}
              {otherSnapshotIntents.length === 1 ? 'intent' : 'intents'} ·
              GitHub issue pending
            </span>
          </div>
          <p className="muted">
            Deduplicated per decision. Repeated acceptance deliveries never
            create duplicate issue intents.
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
          ? 'Review blind round-1 discussions, owner escalations, and demo scope gates.'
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
