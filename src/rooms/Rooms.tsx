import { TeamWork, type TeamWorkAction } from '../onboarding/Workflow.tsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Eye,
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
  BlindSubmissionStatus,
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
import { onboardingClient, SetupError } from '../onboarding/client.ts'
import { registryClient } from '../registry/client.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { MarkdownBlock, TechDetails } from '../ui/MarkdownBlock.tsx'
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

function avatarInitials(name: string): string {
  const cleaned = name.replace(/[_-]+/g, ' ').trim()
  if (!cleaned) return '??'
  const parts = cleaned.split(/\s+/).filter(Boolean)
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase()
  }
  const first = parts[0][0] ?? ''
  const last = parts[parts.length - 1][0] ?? ''
  return `${first}${last}`.toUpperCase() || cleaned.slice(0, 2).toUpperCase()
}

function sortChronological<T>(items: T[], getTs: (item: T) => string): T[] {
  return items
    .map((item, idx) => ({ item, idx, ts: Date.parse(getTs(item)) }))
    .sort((a, b) => {
      const aValid = Number.isFinite(a.ts)
      const bValid = Number.isFinite(b.ts)
      if (aValid && bValid && a.ts !== b.ts) return a.ts - b.ts
      return a.idx - b.idx
    })
    .map((entry) => entry.item)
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

function ChatPositionBubble({
  position: p,
  agentNames,
}: {
  position: RevealedPosition
  agentNames: AgentNameMap
}) {
  const displayName = resolveAgentName(p.participantId, agentNames)
  return (
    <article
      className={
        'rooms-chat-msg' +
        (p.stance === 'veto' ? ' veto' : '') +
        (p.isChallenger ? ' challenger' : '')
      }
    >
      <div className="rooms-chat-avatar" aria-hidden="true">
        {avatarInitials(displayName)}
      </div>
      <div className="rooms-chat-bubble">
        <header className="rooms-chat-meta">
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
            <small className="muted">
              <Timestamp value={p.submittedAt} />
            </small>
          </div>
        </header>
        <div className="rooms-chat-body">
          <MarkdownBlock content={p.summary} />
        </div>
        {p.proposedAction && (
          <div className="rooms-chat-field">
            <span className="rooms-chat-field-label">Proposed action</span>
            <MarkdownBlock content={p.proposedAction} />
          </div>
        )}
        {p.evidence.length > 0 && (
          <div className="rooms-chat-evidence">
            <EvidenceList items={p.evidence} />
          </div>
        )}
      </div>
    </article>
  )
}

function SealedChatBubble({
  status: s,
  agentNames,
}: {
  status: BlindSubmissionStatus
  agentNames: AgentNameMap
}) {
  const displayName = resolveAgentName(s.participantId, agentNames)
  return (
    <article
      className={
        'rooms-chat-msg sealed' + (s.submitted ? ' is-submitted' : ' is-waiting')
      }
    >
      <div className="rooms-chat-avatar" aria-hidden="true">
        {avatarInitials(displayName)}
      </div>
      <div className="rooms-chat-bubble">
        <header className="rooms-chat-meta">
          <div className="rooms-line">
            <strong>
              <AgentName id={s.participantId} agentNames={agentNames} />
            </strong>
            <span className="rooms-role">{humanizeLabel(s.role)}</span>
            {s.isChallenger && (
              <span className="rooms-badge rooms-badge-challenger">
                <ShieldAlert aria-hidden="true" />
                Challenger
              </span>
            )}
          </div>
          <div className="rooms-line">
            {s.submitted ? (
              <span className="rooms-sub-status is-submitted">
                <CheckCircle2 aria-hidden="true" />
                Sealed
              </span>
            ) : (
              <span className="rooms-sub-status is-waiting">
                <Clock3 aria-hidden="true" />
                Waiting
              </span>
            )}
            {s.submittedAt && (
              <small className="muted">
                <Timestamp value={s.submittedAt} />
              </small>
            )}
          </div>
        </header>
        <div className="rooms-chat-body">
          {s.submitted ? (
            <p>
              <LockKeyhole aria-hidden="true" /> {displayName} replied — sealed
              until Round 1 is revealed
            </p>
          ) : (
            <p className="muted">
              <Clock3 aria-hidden="true" /> Waiting for {displayName} to submit
              an independent position
            </p>
          )}
        </div>
      </div>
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
  const displayName = resolveAgentName(item.authorId, agentNames)
  return (
    <article
      className={
        'rooms-chat-msg' +
        (item.kind === 'scope_change' ? ' scope-change' : '') +
        (item.kind === 'blocker' ? ' blocker' : '')
      }
    >
      <div className="rooms-chat-avatar" aria-hidden="true">
        {avatarInitials(displayName)}
      </div>
      <div className="rooms-chat-bubble">
        <header className="rooms-chat-meta">
          <div className="rooms-line">
            <strong>
              <AgentName id={item.authorId} agentNames={agentNames} />
            </strong>
            <span className="rooms-role">{humanizeLabel(item.role)}</span>
            <span className={`rooms-fb-kind rooms-fb-${item.kind}`}>
              {demoFeedbackLabels[item.kind]}
            </span>
          </div>
          <div className="rooms-line">
            {item.reopensSpecGate && (
              <span className="rooms-badge rooms-badge-danger">
                <GitBranch aria-hidden="true" />
                Reopens spec gate
              </span>
            )}
            <small className="muted">
              <Timestamp value={item.createdAt} />
            </small>
          </div>
        </header>
        <div className="rooms-chat-body">
          <MarkdownBlock content={item.summary} />
        </div>
        {item.evidence.length > 0 && (
          <div className="rooms-chat-evidence">
            <EvidenceList items={item.evidence} />
          </div>
        )}
      </div>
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

function OwnerDecisionMessage({
  decision: d,
  intents,
  agentNames,
}: {
  decision: MeetingDecision
  intents: IssueIntentRecord[]
  agentNames: AgentNameMap
}) {
  const uniqueIntents = deduplicatedIntents(intents)
  const deciderName = resolveAgentName(d.decidedBy, agentNames)
  return (
    <section className="rooms-chat-msg owner" aria-label="Meeting decision">
      <div className="rooms-chat-avatar" aria-hidden="true">
        {avatarInitials(deciderName)}
      </div>
      <div className="rooms-chat-bubble">
        <header className="rooms-chat-meta">
          <div className="rooms-line">
            <strong>
              <Scale aria-hidden="true" />{' '}
              <AgentName id={d.decidedBy} agentNames={agentNames} />
            </strong>
            <span className="rooms-role">Owner decision</span>
            <span className="rooms-badge rooms-badge-zero-pr">
              <ShieldCheck aria-hidden="true" />
              Meeting decision · No PR vote authority
            </span>
            <HelpTip
              label="Decision record help"
              content="Meeting decisions capture team alignment and dissent only. They never count as a pull request approval vote."
            />
          </div>
          <div className="rooms-line">
            <span className={`rooms-stance rooms-stance-${d.outcome}`}>
              {stanceLabels[d.outcome]}
            </span>
            <small className="muted">
              <Timestamp value={d.decidedAt} />
            </small>
          </div>
        </header>
        <div className="rooms-chat-body">
          <MarkdownBlock content={d.rationale} />
        </div>
        {d.dissent.length > 0 && (
          <div className="rooms-chat-field rooms-dissent">
            <span className="rooms-chat-field-label">Recorded dissent</span>
            <ul>
              {d.dissent.map((entry, idx) => (
                <li key={idx}>
                  <MarkdownBlock content={entry} />
                </li>
              ))}
            </ul>
          </div>
        )}
        {d.revisitTrigger && (
          <div className="rooms-chat-field rooms-revisit">
            <span className="rooms-chat-field-label">Revisit trigger</span>
            <MarkdownBlock content={d.revisitTrigger} />
          </div>
        )}
        {d.actionItems.length > 0 && (
          <div className="rooms-chat-field rooms-actions-list">
            <span className="rooms-chat-field-label">Action items</span>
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
          <span>Meeting decisions never count as a PR approval vote.</span>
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
      </div>
    </section>
  )
}

function RoomDetail({
  room,
  agentNames,
  headerAction,
  revealAction,
}: {
  room: DesignRoomView
  agentNames: AgentNameMap
  headerAction?: ReactNode
  revealAction?: ReactNode
}) {
  const blind = isBlindRound(room)
  const deadlocked = isDeadlocked(room)
  const pausedForSpec = hasScopeChangePause(room)
  const vetoPresent = hasUnresolvedVeto(room)
  const summary = submissionSummary(room)
  const grouped = positionsByRound(room)
  const round1 = sortChronological(grouped.round1, (p) => p.submittedAt)
  const round2 = sortChronological(grouped.round2, (p) => p.submittedAt)
  const totalRevealed = visiblePositions(room).length
  const orderedSubmissions = [
    ...sortChronological(
      room.submissionStatuses.filter((s) => s.submitted),
      (s) => s.submittedAt ?? '',
    ),
    ...room.submissionStatuses.filter((s) => !s.submitted),
  ]
  const orderedFeedback = sortChronological(
    room.demoFeedback,
    (item) => item.createdAt,
  )
  const showDemoSection = room.kind === 'demo' || room.demoFeedback.length > 0
  const titleInfo = roomDisplayTitle(room)
  const inboxHref = `${window.location.pathname}${serializeNavSearch(
    { tab: 'inbox', projectId: room.projectId },
    window.location.search,
  )}`
  const officeHref = `${window.location.pathname}${serializeNavSearch(
    { tab: 'office', projectId: room.projectId },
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
          {!blind ? (
            <span className="muted">
              {totalRevealed} {totalRevealed === 1 ? 'message' : 'messages'}
              {vetoPresent && ' · Unresolved veto present'}
            </span>
          ) : (
            <span className="muted">
              {summary.submitted}/{summary.total} sealed
            </span>
          )}
        </div>
        {blind ? (
          <div className="rooms-chat" role="log" aria-label="Blind Round 1 room chat">
            <div className="rooms-chat-divider">
              <span>Round 1 · Independent positions</span>
            </div>
            {orderedSubmissions.map((status) => (
              <SealedChatBubble
                key={status.participantId}
                status={status}
                agentNames={agentNames}
              />
            ))}
            <div className="rooms-sealed">
              <LockKeyhole aria-hidden="true" />
              <div className="rooms-stack">
                <p>
                  No position content is rendered during Blind Round 1.
                  Independent responses unlock together at reveal.
                </p>
                {revealAction}
              </div>
            </div>
          </div>
        ) : totalRevealed === 0 && !room.decision ? (
          <p className="rooms-empty">No revealed positions yet.</p>
        ) : (
          <div className="rooms-chat" role="log" aria-label="Room chat transcript">
            {round1.length > 0 && (
              <>
                <div className="rooms-chat-divider">
                  <span>Round 1 · Independent positions</span>
                </div>
                {round1.map((pos) => (
                  <ChatPositionBubble
                    key={pos.id}
                    position={pos}
                    agentNames={agentNames}
                  />
                ))}
              </>
            )}
            {round2.length > 0 && (
              <>
                <div className="rooms-chat-divider">
                  <span>Round 2 · Discussion &amp; follow-ups</span>
                </div>
                {round2.map((pos) => (
                  <ChatPositionBubble
                    key={pos.id}
                    position={pos}
                    agentNames={agentNames}
                  />
                ))}
              </>
            )}
            {room.decision && (
              <>
                <div className="rooms-chat-divider">
                  <span>Owner decision</span>
                </div>
                <OwnerDecisionMessage
                  decision={room.decision}
                  intents={room.issueIntents}
                  agentNames={agentNames}
                />
                {room.kind === 'planning' &&
                  room.decision.outcome === 'accept' && (
                    <div className="rooms-next-step-banner" role="status">
                      <div className="rooms-next-step-copy">
                        <CheckCircle2 aria-hidden="true" />
                        <div>
                          <strong>Next step</strong>
                          <p>
                            Plan accepted — click + Draft spec at the top to
                            draft an OpenSpec change, or open Office → Manager
                            to run automated cycles.
                          </p>
                        </div>
                      </div>
                      <a
                        href={officeHref}
                        className="btn rooms-next-step-btn"
                        onClick={(e) => {
                          e.preventDefault()
                          window.history.pushState(null, '', officeHref)
                          window.dispatchEvent(new PopStateEvent('popstate'))
                        }}
                      >
                        Open Office → Manager
                      </a>
                    </div>
                  )}
              </>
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
          {orderedFeedback.length === 0 ? (
            <p className="rooms-empty">No demo feedback recorded yet.</p>
          ) : (
            <div className="rooms-chat">
              {orderedFeedback.map((item) => (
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

function NewPlanningRoomCard({
  room,
  disabled,
  onCreated,
}: {
  room: DesignRoomView
  disabled: boolean
  onCreated: (newRoomId: string) => void
}) {
  const [goal, setGoal] = useState(room.question)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (disabled || submitting) return
    const trimmed = goal.trim()
    if (!trimmed) {
      setSubmitError('Enter a goal for the new planning room.')
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setSubmitting(true)
    setSubmitError('')
    try {
      const oc = onboardingClient(controller.signal)
      const portfolio = await oc.portfolio()
      if (controller.signal.aborted) return
      const started = await oc.meeting({
        projectId: room.projectId,
        revision: portfolio.revision,
        goal: trimmed,
        idempotencyKey: crypto.randomUUID(),
        confirmed: true,
      })
      if (controller.signal.aborted) return
      onCreated(started.roomId)
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof DOMException && err.name === 'AbortError') return
      setSubmitError(
        err instanceof SetupError || err instanceof Error
          ? err.message
          : 'Could not start a new planning room.',
      )
    } finally {
      if (!controller.signal.aborted) {
        abortRef.current = null
        setSubmitting(false)
      }
    }
  }

  return (
    <section className="rooms-section" aria-label="Start a new planning room">
      <div className="rooms-line spread">
        <h3>
          <Plus aria-hidden="true" />
          Start a new planning room
        </h3>
      </div>
      <p className="muted">
        This room is closed ({room.decision?.outcome}) and remains in history.
        Start a new planning room to dispatch fresh independent responses.
      </p>
      <form className="rooms-decision-form" onSubmit={handleSubmit}>
        <div className="rooms-field">
          <label htmlFor={`new-room-goal-${room.id}`}>Planning goal</label>
          <input
            id={`new-room-goal-${room.id}`}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            required
            maxLength={500}
            disabled={disabled || submitting}
            placeholder="Describe what the agents should plan next…"
          />
        </div>
        {submitError && (
          <p className="rooms-error" role="alert">
            {submitError}
          </p>
        )}
        <div className="rooms-line rooms-decision-actions">
          <button
            type="submit"
            className="btn primary"
            disabled={disabled || submitting}
          >
            <Plus aria-hidden="true" />
            {submitting ? 'Starting…' : 'Start new planning room'}
          </button>
        </div>
      </form>
    </section>
  )
}

function RoomsWorkspace({
  initialRoom,
  projectId,
  live,
  fixtureName,
}: {
  live: boolean
  initialRoom?: string
  projectId?: string
  fixtureName: RoomFixtureName
}) {
  const [client] = useState(() => createRoomsClient())
  const [data, setData] = useState<DesignRoomsSnapshot | null>(() =>
    live ? null : loadRoomFixture(fixtureName),
  )
  const [error, setError] = useState<RoomsApiError | null>(null)
  const [busy, setBusy] = useState(false)
  const [projectFilter, setProjectFilter] = useState(() => {
    if (!live) return ''
    return projectId !== undefined
      ? projectId
      : parseNavState(window.location.search).projectId
  })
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
  const prevPropProjectId = useRef<string | undefined>(projectId)

  useEffect(() => {
    if (!live || projectId === undefined) return
    if (prevPropProjectId.current === projectId) return
    prevPropProjectId.current = projectId
    setProjectFilter(projectId)
    setSelectedId('')
    void load(undefined, projectId)
  }, [live, projectId])

  useEffect(() => {
    if (!live || projectId !== undefined) return
    const handlePop = () => {
      const next = parseNavState(window.location.search).projectId
      setProjectFilter(next)
      setSelectedId('')
      void load(undefined, next)
    }
    window.addEventListener('popstate', handlePop)
    return () => window.removeEventListener('popstate', handlePop)
  }, [live, projectId])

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
          {activeRoom && (() => {
            const showBlindReveal =
              live &&
              !activeRoom.decision &&
              !isDeadlocked(activeRoom) &&
              isBlindRound(activeRoom)
            const hasMissing = showBlindReveal
              ? activeRoom.submissionStatuses.some((s) => !s.submitted)
              : false
            const pastDeadline = showBlindReveal
              ? Date.parse(activeRoom.deadlineAt) <= nowMs
              : false
            const canForceReveal = hasMissing && pastDeadline
            const revealAction = showBlindReveal ? (
              <div className="rooms-stack">
                <div className="rooms-line">
                  <button
                    type="button"
                    className="btn primary"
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
                    <Eye aria-hidden="true" />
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
                    Waiting for all required roles to submit before reveal.
                    Force reveal unlocks after the deadline.
                  </p>
                )}
                {canForceReveal && (
                  <p className="notice" role="status" style={{ margin: 0 }}>
                    Deadline has passed. Forcing reveal unlocks submitted
                    responses and marks missing roles absent (never counted as
                    agreement).
                  </p>
                )}
              </div>
            ) : undefined
            return (
              <div className="rooms-stack">
                <RoomDetail
                  room={activeRoom}
                  agentNames={agentNames}
                  revealAction={revealAction}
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
                  activeRoom.kind === 'planning' &&
                  activeRoom.decision &&
                  activeRoom.decision.outcome !== 'accept' && (
                    <NewPlanningRoomCard
                      key={`new-room-${activeRoom.id}`}
                      room={activeRoom}
                      disabled={busy}
                      onCreated={(newRoomId) => {
                        setSelectedId(newRoomId)
                        void load(undefined, projectFilter)
                      }}
                    />
                  )}
                {live &&
                  !activeRoom.decision &&
                  !isDeadlocked(activeRoom) &&
                  !isBlindRound(activeRoom) && (
                    <section className="rooms-card">
                      <form
                        className="rooms-decision-form"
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
                        <div className="rooms-decision-field">
                          <div className="rooms-decision-label-row">
                            <label htmlFor={`decision-reason-${activeRoom.id}`}>
                              Decision rationale
                            </label>
                            <HelpTip
                              label="Decision outcomes help"
                              content="Accept queues one follow-up issue intent (planning rooms only) and unlocks Draft spec. Request more evidence asks the presenter to revise; Decline closes the pitch; Defer parks it for later. Meeting decisions never approve PRs."
                            />
                          </div>
                          <input
                            id={`decision-reason-${activeRoom.id}`}
                            name="reason"
                            required
                            maxLength={500}
                            placeholder="Summarize the rationale for your decision…"
                          />
                        </div>
                        <div className="rooms-line rooms-decision-actions">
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
                        </div>
                      </form>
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
            )
          })()}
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
  projectId,
  back,
  live: controlledLive,
  onLiveChange,
}: {
  initialRoom?: string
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
        projectId={projectId}
        key={live ? 'live' : scenario}
        live={live}
        fixtureName={scenario}
      />
    </Panel>
  )
}
