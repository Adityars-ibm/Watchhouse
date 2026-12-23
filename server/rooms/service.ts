import { randomUUID } from 'node:crypto'
import type { OwnerInboxRequest } from '../../contracts/inbox-v1.ts'
import type {
  BlindSubmissionStatus,
  CreateRoomRequest,
  DemoFeedbackItem,
  DesignRoomView,
  DesignRoomsSnapshot,
  IssueIntentRecord,
  MeetingDecision,
  RevealedPosition,
  SubmitDemoFeedbackRequest,
  SubmitPositionRequest,
} from '../../contracts/rooms-v1.ts'
import { hashRequestPayload } from '../registry/validation.ts'
import { sanitizeSummary } from '../runs/validation.ts'
import type { MemoryInboxStore } from '../store/memory-inbox-store.ts'
import type { RoomsStore, StoredDesignRoom } from '../store/rooms-store.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import {
  buildIdempotencyKey,
  type LedgerService,
} from '../governance/ledger-service.ts'
import {
  RoomsConflictError,
  RoomsForbiddenError,
  RoomsNotFoundError,
  RoomsPolicyError,
  type ParsedRecordDecisionRequest,
  type RevealRoundRequest,
} from './validation.ts'

export type RoomMirrorEvent =
  | {
      type: 'reveal'
      room: DesignRoomView
      missingRoles: string[]
      actorId: string
    }
  | {
      type: 'decision'
      room: DesignRoomView
      decision: MeetingDecision
      actorId: string
    }
  | {
      type: 'demo_feedback'
      room: DesignRoomView
      feedback: DemoFeedbackItem
      actorId: string
    }

const ROOM_KIND_LABELS: Record<DesignRoomView['kind'], string> = {
  planning: 'OpenSpec / Planning Room',
  architecture: 'Architecture Room',
  demo: 'Demo Room',
  retrospective: 'Retrospective Room',
}

export function formatRoomMirrorComment(event: RoomMirrorEvent): string {
  const roomLabel = ROOM_KIND_LABELS[event.room.kind] ?? `${event.room.kind} Room`
  if (event.type === 'reveal') {
    const lines = [
      `**[${roomLabel} · ${event.actorId}]**`,
      '',
      `Round 1 blind positions revealed for **${event.room.title}** (\`${event.room.workRef}\`).`,
    ]
    if (event.room.revealedPositions.length > 0) {
      lines.push('')
      for (const pos of event.room.revealedPositions) {
        const challengerTag = pos.isChallenger ? ', challenger' : ''
        lines.push(
          `- **${pos.participantId}** (${pos.role}${challengerTag}) — \`${pos.stance}\` [${pos.severity}]: ${pos.summary}`,
        )
        if (pos.proposedAction) {
          lines.push(`  - Proposed action: ${pos.proposedAction}`)
        }
      }
    }
    if (event.missingRoles.length > 0) {
      lines.push('', `Missing roles at reveal: ${event.missingRoles.join(', ')}`)
    }
    return lines.join('\n')
  }

  if (event.type === 'decision') {
    const { decision } = event
    const lines = [
      `**[${roomLabel} · ${decision.decidedBy}]**`,
      '',
      `Decision recorded for **${event.room.title}** (\`${event.room.workRef}\`).`,
      `- **Decision ID:** \`${decision.decisionId}\``,
      `- **Outcome:** \`${decision.outcome}\``,
      `- **Rationale:** ${decision.rationale}`,
    ]
    if (decision.dissent.length > 0) {
      lines.push(`- **Dissent:** ${decision.dissent.join('; ')}`)
    }
    if (decision.revisitTrigger) {
      lines.push(`- **Revisit trigger:** ${decision.revisitTrigger}`)
    }
    if (decision.actionItems.length > 0) {
      lines.push('', '**Action items**')
      for (const item of decision.actionItems) {
        lines.push(`- **${item.owner}:** ${item.summary} (${item.dueCondition})`)
      }
    }
    lines.push('', '_Note: Room decisions do not count as PR approval votes._')
    return lines.join('\n')
  }

  const { feedback } = event
  const lines = [
    `**[${roomLabel} · ${feedback.authorId}]**`,
    '',
    `Demo feedback recorded for **${event.room.title}** (\`${event.room.workRef}\`).`,
    `- **Author:** ${feedback.authorId} (${feedback.role})`,
    `- **Kind:** \`${feedback.kind}\``,
    `- **Summary:** ${feedback.summary}`,
  ]
  if (feedback.reopensSpecGate) {
    lines.push('- **Spec gate:** Scope change reopens the OpenSpec gate and requires re-demo.')
  }
  if (feedback.evidence.length > 0) {
    lines.push('', '**Evidence**')
    for (const ev of feedback.evidence) {
      lines.push(ev.uri ? `- [${ev.label}](${ev.uri}) (${ev.kind})` : `- ${ev.label} (${ev.kind})`)
    }
  }
  return lines.join('\n')
}

export type RoomsServiceOptions = {
  store: RoomsStore
  registryStore?: RegistryStore
  inboxStore?: MemoryInboxStore
  memoryStore?: Pick<MemoryInboxStore, 'upsertMemoryRecord'>
  clock?: () => number
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean
  getProjectName?: (projectId: string) => string | null
  /** Optional non-fatal callback invoked strictly outside SQLite transactions. */
  onRoomEvent?: (event: RoomMirrorEvent) => void | Promise<void>
  ledger?: LedgerService
}

export type CreateRoomResult = {
  room: DesignRoomView
  noOp: boolean
}

export type SubmitPositionResult = {
  room: DesignRoomView
  submissionStatus: BlindSubmissionStatus
  escalated: boolean
  noOp: boolean
}

export type RevealRoundResult = {
  room: DesignRoomView
  missingRoles: string[]
  noOp: boolean
}

export type RecordDecisionResult = {
  room: DesignRoomView
  decision: MeetingDecision | null
  issueIntent: IssueIntentRecord | null
  escalated: boolean
  noOp: boolean
}

export type SubmitDemoFeedbackResult = {
  room: DesignRoomView
  feedback: DemoFeedbackItem
  noOp: boolean
}

export type RoomsService = {
  getSnapshot(params?: { projectId?: string | null; ownerId?: string }): DesignRoomsSnapshot
  createRoom(input: CreateRoomRequest, ownerId?: string): CreateRoomResult
  submitPosition(
    roomId: string,
    input: SubmitPositionRequest,
    ownerId?: string,
  ): SubmitPositionResult
  revealRound(
    roomId: string,
    input?: RevealRoundRequest,
    ownerId?: string,
  ): RevealRoundResult
  recordDecision(
    roomId: string,
    input: ParsedRecordDecisionRequest,
    ownerId?: string,
  ): RecordDecisionResult
  submitDemoFeedback(
    roomId: string,
    input: SubmitDemoFeedbackRequest,
    ownerId?: string,
  ): SubmitDemoFeedbackResult
}

function getLatestPositionsByParticipant(positions: RevealedPosition[]): RevealedPosition[] {
  const byParticipant = new Map<string, RevealedPosition>()
  for (const pos of positions) {
    const existing = byParticipant.get(pos.participantId)
    if (!existing || pos.round >= existing.round) {
      byParticipant.set(pos.participantId, pos)
    }
  }
  return [...byParticipant.values()]
}

function getUnresolvedVetos(positions: RevealedPosition[]): RevealedPosition[] {
  return getLatestPositionsByParticipant(positions).filter((pos) => pos.stance === 'veto')
}

export function createRoomsService(options: RoomsServiceOptions): RoomsService {
  const {
    store,
    registryStore,
    inboxStore,
    memoryStore,
    clock = Date.now,
    isOwnerAuthorizedForProject = () => true,
    getProjectName,
    onRoomEvent,
    ledger,
  } = options

  function emitRoomEvent(event: RoomMirrorEvent): void {
    if (!onRoomEvent) return
    const warn = (err: unknown) => {
      const error = sanitizeSummary(
        err instanceof Error ? err.message : String(err ?? 'unknown error'),
        400,
      )
      console.warn(
        JSON.stringify({
          ts: new Date(clock()).toISOString(),
          level: 'warn',
          event: 'room_event_mirror_failed',
          roomId: event.room.id,
          type: event.type,
          error,
        }),
      )
    }
    try {
      const maybePromise = onRoomEvent(event)
      if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
        void (maybePromise as Promise<void>).catch(warn)
      }
    } catch (err) {
      warn(err)
    }
  }

  function ensureProjectAccess(ownerId: string, projectId: string): void {
    if (!isOwnerAuthorizedForProject(ownerId, projectId)) {
      throw new RoomsForbiddenError('Owner is not authorized for project')
    }
  }

  function resolveProjectName(projectId: string): string {
    if (getProjectName) {
      const resolved = getProjectName(projectId)
      if (resolved) return resolved
    }
    if (registryStore) {
      const project = registryStore
        .getSnapshot([])
        .projects.find((p) => p.id === projectId)
      if (project) return project.name
    }
    return projectId
  }

  function buildSubmissionStatuses(room: StoredDesignRoom): BlindSubmissionStatus[] {
    // Strictly select only non-content metadata columns so blind round-1 content
    // is never read into the projection path before reveal.
    const meta = store.listPositionMetadata(room.id, 1)
    const byRole = new Map<string, typeof meta[number]>()
    const usedIds = new Set<string>()
    for (const entry of meta) {
      if (!byRole.has(entry.role)) {
        byRole.set(entry.role, entry)
      }
    }

    const statuses: BlindSubmissionStatus[] = []
    for (const role of room.requiredRoles) {
      const match = byRole.get(role)
      if (match) {
        usedIds.add(match.id)
        statuses.push({
          participantId: match.participantId,
          role: match.role,
          submitted: true,
          submittedAt: match.submittedAt,
          isChallenger: match.isChallenger,
        })
      } else {
        statuses.push({
          participantId: `pending:${role}`,
          role,
          submitted: false,
          submittedAt: null,
          isChallenger: false,
        })
      }
    }

    for (const entry of meta) {
      if (!usedIds.has(entry.id)) {
        statuses.push({
          participantId: entry.participantId,
          role: entry.role,
          submitted: true,
          submittedAt: entry.submittedAt,
          isChallenger: entry.isChallenger,
        })
      }
    }

    return statuses
  }

  function buildRoomView(room: StoredDesignRoom): DesignRoomView {
    const submissionStatuses = buildSubmissionStatuses(room)
    // Blind round-1 invariant: never expose unrevealed positions while phase === 'blind_round_1'.
    const revealedPositions =
      room.phase === 'blind_round_1' ? [] : store.listPositions(room.id)
    const demoFeedback = store.listDemoFeedback(room.id)
    const decision = store.getDecisionByRoom(room.id)
    const issueIntents = store.listIssueIntentsByRoom(room.id)

    return {
      id: room.id,
      projectId: room.projectId,
      projectName: room.projectName,
      workRef: room.workRef,
      kind: room.kind,
      title: room.title,
      question: room.question,
      presenterId: room.presenterId,
      presenterEvidence: room.presenterEvidence,
      requiredRoles: room.requiredRoles,
      challengerId: room.challengerId,
      deadlineAt: room.deadlineAt,
      outcomeRule: room.outcomeRule,
      phase: room.phase,
      round: room.round,
      submissionStatuses,
      revealedPositions,
      demoFeedback,
      decision,
      issueIntents,
      escalatedInboxRequestId: room.escalatedInboxRequestId,
      implementationPausedForSpec: room.implementationPausedForSpec,
      specAmendmentRequested: room.specAmendmentRequested,
      requiresReDemo: room.requiresReDemo,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
    }
  }

  function requireRoom(roomId: string, ownerId: string): StoredDesignRoom {
    const room = store.getRoom(roomId)
    if (!room) {
      throw new RoomsNotFoundError(`Design room "${roomId}" not found`)
    }
    ensureProjectAccess(ownerId, room.projectId)
    return room
  }

  function escalateToDeadlock(
    room: StoredDesignRoom,
    dissentNotes: string[],
    unresolvedVetos: RevealedPosition[],
    nowIso: string,
  ): StoredDesignRoom {
    let inboxRequestId = room.escalatedInboxRequestId

    if (inboxStore) {
      const dedupeKey = `room-deadlock:${room.id}`
      const existing = inboxStore.getInboxRequestByDedupeKey(dedupeKey)
      if (existing) {
        inboxRequestId = existing.id
      } else {
        const hasSecurityVeto = unresolvedVetos.some(
          (pos) => pos.role.toLowerCase() === 'security',
        )
        const request: OwnerInboxRequest = {
          id: `req-deadlock-${room.id}`,
          projectId: room.projectId,
          projectName: room.projectName,
          priority: 'high',
          riskCategory: hasSecurityVeto ? 'security' : 'reversible_assumption',
          status: 'waiting_owner',
          isOwnerActionRequired: true,
          title: `Deadlock escalated: ${room.title}`,
          whatIsBlocked: `Transition blocked for ${room.workRef} (${room.kind} room ${room.id}).`,
          whatWasTried: [
            'Blind round 1 collected and revealed.',
            unresolvedVetos.length > 0
              ? `Unresolved veto from ${unresolvedVetos.map((v) => `${v.participantId} (${v.role})`).join(', ')}.`
              : 'Round 2 concluded without an eligible decision.',
            ...dissentNotes.slice(0, 4),
          ],
          parallelWorkContinuing: [
            'Read-only review and unrelated work continue.',
          ],
          exactDecision: `Resolve deadlock for "${room.title}" — ${room.question}`,
          options: [
            {
              id: 'require-revision',
              label: 'Require revision',
              consequence: 'Send proposal back for updated scope or spec amendment.',
              requiresOwnerAuth: true,
            },
            {
              id: 'defer',
              label: 'Defer item',
              consequence: 'Keep transition parked until revisit trigger is met.',
              requiresOwnerAuth: true,
            },
            {
              id: 'decline',
              label: 'Decline proposal',
              consequence: 'Close room with recorded owner rationale.',
              requiresOwnerAuth: true,
            },
          ],
          effortEstimate: '5 min',
          deadlineAt: new Date(Date.parse(nowIso) + 24 * 3_600_000).toISOString(),
          expired: false,
          // Never auto-consent by timeout for deadlocked rooms.
          preAuthorizedReversibleFallback: null,
          fallbackOwner: null,
          revisitAt: null,
          secureProviderUrl: null,
          verification: {
            kind: 'manual_attestation',
            description: 'Explicit owner resolution required to unblock deadlocked room.',
            lastCheckedAt: null,
            passed: null,
            failureReason: null,
          },
          linkedRunIds: [],
          escalated: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        }
        inboxStore.upsertInboxRequest(request, dedupeKey)
        inboxRequestId = request.id
      }
    }

    const updated: StoredDesignRoom = {
      ...room,
      phase: 'deadlocked_escalated',
      escalatedInboxRequestId: inboxRequestId,
      updatedAt: nowIso,
    }
    store.updateRoom(updated)
    return updated
  }

  function checkIdempotency<T>(
    key: string,
    operation: string,
    payloadHash: string,
  ): T | null {
    const existing = store.getIdempotency(key)
    if (!existing) return null
    if (existing.operation !== operation || existing.payloadHash !== payloadHash) {
      throw new RoomsConflictError('Idempotency key already used with a different payload')
    }
    return JSON.parse(existing.responseJson) as T
  }

  function getSnapshot(params?: {
    projectId?: string | null
    ownerId?: string
  }): DesignRoomsSnapshot {
    const ownerId = params?.ownerId ?? 'local-owner'
    const filterProjectId = params?.projectId?.trim() || undefined
    if (filterProjectId) {
      ensureProjectAccess(ownerId, filterProjectId)
    }

    const rooms = store
      .listRooms(filterProjectId)
      .filter((room) => isOwnerAuthorizedForProject(ownerId, room.projectId))

    const roomViews = rooms.map(buildRoomView)
    const projectMap = new Map<string, string>()
    for (const room of roomViews) {
      projectMap.set(room.projectId, room.projectName)
    }
    const visibleRoomIds = new Set(roomViews.map((room) => room.id))
    const issueIntents = store
      .listIssueIntents(filterProjectId)
      .filter(
        (intent) =>
          visibleRoomIds.has(intent.roomId) &&
          isOwnerAuthorizedForProject(ownerId, intent.projectId),
      )

    return {
      schemaVersion: 1,
      source: 'live',
      snapshotAt: new Date(clock()).toISOString(),
      projects: [...projectMap.entries()]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      rooms: roomViews,
      issueIntents,
    }
  }

  function createRoom(input: CreateRoomRequest, ownerId = 'local-owner'): CreateRoomResult {
    ensureProjectAccess(ownerId, input.projectId)
    const payloadHash = hashRequestPayload({
      projectId: input.projectId,
      workRef: input.workRef,
      kind: input.kind,
      title: input.title,
      question: input.question,
      presenterId: input.presenterId,
      presenterEvidence: input.presenterEvidence,
      requiredRoles: input.requiredRoles,
      challengerId: input.challengerId,
      deadlineAt: input.deadlineAt,
      outcomeRule: input.outcomeRule,
    })

    return store.transaction(() => {
      const replay = checkIdempotency<{ roomId: string }>(
        input.idempotencyKey,
        'create_room',
        payloadHash,
      )
      if (replay) {
        const existing = store.getRoom(replay.roomId)
        if (!existing) {
          throw new RoomsNotFoundError(`Design room "${replay.roomId}" not found`)
        }
        return { room: buildRoomView(existing), noOp: true }
      }

      const nowIso = new Date(clock()).toISOString()
      const room: StoredDesignRoom = {
        id: `room-${input.kind}-${randomUUID().slice(0, 8)}`,
        projectId: input.projectId,
        projectName: resolveProjectName(input.projectId),
        workRef: input.workRef,
        kind: input.kind,
        title: input.title,
        question: input.question,
        presenterId: input.presenterId,
        presenterEvidence: input.presenterEvidence,
        requiredRoles: input.requiredRoles,
        challengerId: input.challengerId,
        deadlineAt: input.deadlineAt,
        outcomeRule: input.outcomeRule,
        phase: 'blind_round_1',
        round: 1,
        escalatedInboxRequestId: null,
        implementationPausedForSpec: false,
        specAmendmentRequested: false,
        requiresReDemo: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      }
      store.insertRoom(room)
      store.saveIdempotency(input.idempotencyKey, 'create_room', payloadHash, {
        roomId: room.id,
      })
      if (ledger) {
        ledger.recordLedgerEvent({
          projectId: room.projectId,
          idempotencyKey: buildIdempotencyKey('rooms', 'created', input.idempotencyKey),
          timestamp: nowIso,
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: room.id,
          source: 'rooms',
          action: 'rooms.created',
          eventType: 'handoff',
          summary: `Created ${room.kind} room ${room.id} for ${room.workRef} (blind round 1 active).`,
          result: 'recorded',
          highRisk: false,
          evidenceRefs: [{ kind: 'room', id: room.id }],
          payload: {
            roomId: room.id,
            kind: room.kind,
            workRef: room.workRef,
            requiredRoles: room.requiredRoles,
            phase: room.phase,
          },
        })
      }
      return { room: buildRoomView(room), noOp: false }
    })
  }

  function submitPosition(
    roomId: string,
    input: SubmitPositionRequest,
    ownerId = 'local-owner',
  ): SubmitPositionResult {
    const payloadHash = hashRequestPayload({
      roomId,
      round: input.round,
      participantId: input.participantId,
      role: input.role,
      stance: input.stance,
      severity: input.severity,
      summary: input.summary,
      evidence: input.evidence,
      proposedAction: input.proposedAction ?? null,
    })

    return store.transaction(() => {
      const room = requireRoom(roomId, ownerId)
      const replay = checkIdempotency<{
        roomId: string
        submissionStatus: BlindSubmissionStatus
        escalated: boolean
      }>(input.idempotencyKey, 'submit_position', payloadHash)
      if (replay) {
        return {
          room: buildRoomView(room),
          submissionStatus: replay.submissionStatus,
          escalated: replay.escalated,
          noOp: true,
        }
      }

      if (room.phase === 'decided' || room.phase === 'deadlocked_escalated') {
        throw new RoomsConflictError(`Cannot submit positions when room phase is "${room.phase}"`)
      }
      if (input.round === 1 && room.phase !== 'blind_round_1') {
        throw new RoomsConflictError('Round 1 is already closed')
      }
      if (input.round === 2 && room.phase === 'blind_round_1') {
        throw new RoomsConflictError('Round 2 rebuttal is only allowed after round 1 reveal')
      }

      const existingPos = store.getPositionByParticipant(
        room.id,
        input.round,
        input.participantId,
      )
      if (existingPos) {
        throw new RoomsConflictError(
          `Participant "${input.participantId}" already submitted a round ${input.round} position`,
        )
      }

      const nowIso = new Date(clock()).toISOString()
      const isChallenger = input.participantId === room.challengerId
      const position: RevealedPosition = {
        id: `pos-${randomUUID().slice(0, 8)}`,
        round: input.round,
        participantId: input.participantId,
        role: input.role,
        isChallenger,
        stance: input.stance,
        severity: input.severity,
        summary: input.summary,
        evidence: input.evidence,
        proposedAction: input.proposedAction ?? null,
        submittedAt: nowIso,
      }
      store.insertPosition(room.id, position)

      let updatedRoom: StoredDesignRoom = {
        ...room,
        phase: input.round === 2 ? 'rebuttal_round_2' : room.phase,
        round: input.round === 2 ? 2 : room.round,
        updatedAt: nowIso,
      }
      store.updateRoom(updatedRoom)

      let escalated = false
      if (input.round === 2) {
        const round2Meta = store.listPositionMetadata(room.id, 2)
        const round2Roles = new Set(round2Meta.map((m) => m.role))
        const allRolesSubmittedRound2 = room.requiredRoles.every((role) =>
          round2Roles.has(role),
        )
        if (allRolesSubmittedRound2) {
          const allPositions = store.listPositions(room.id)
          const unresolvedVetos = getUnresolvedVetos(allPositions)
          if (unresolvedVetos.length > 0) {
            updatedRoom = escalateToDeadlock(
              updatedRoom,
              unresolvedVetos.map((v) => `${v.participantId} (${v.role}): ${v.summary}`),
              unresolvedVetos,
              nowIso,
            )
            escalated = true
          }
        }
      }

      const submissionStatus: BlindSubmissionStatus = {
        participantId: position.participantId,
        role: position.role,
        submitted: true,
        submittedAt: position.submittedAt,
        isChallenger: position.isChallenger,
      }

      store.saveIdempotency(input.idempotencyKey, 'submit_position', payloadHash, {
        roomId: room.id,
        submissionStatus,
        escalated,
      })

      if (ledger) {
        const isBlind = input.round === 1 && room.phase === 'blind_round_1'
        // Blind round-1 invariant: never leak stance, severity, summary, evidence, or proposedAction before reveal.
        ledger.recordLedgerEvent({
          projectId: room.projectId,
          idempotencyKey: buildIdempotencyKey('rooms', 'position_submitted', input.idempotencyKey),
          timestamp: nowIso,
          actor: { actorId: position.participantId, actorKind: 'agent' },
          correlationId: room.id,
          source: 'rooms',
          action: isBlind ? 'rooms.blind_submission_recorded' : 'rooms.rebuttal_submitted',
          eventType: 'review',
          summary: isBlind
            ? `Blind round-1 submission recorded by ${position.role} (content masked until reveal).`
            : `Round-${input.round} position submitted by ${position.participantId} (${position.role}).`,
          statedRationale: null,
          result: 'recorded',
          highRisk: false,
          evidenceRefs: [{ kind: 'room', id: room.id }],
          payload: isBlind
            ? {
                roomId: room.id,
                round: 1,
                participantId: position.participantId,
                role: position.role,
                isChallenger: position.isChallenger,
                blindMasked: true,
                submittedAt: position.submittedAt,
              }
            : {
                roomId: room.id,
                round: input.round,
                participantId: position.participantId,
                role: position.role,
                isChallenger: position.isChallenger,
                stance: position.stance,
                severity: position.severity,
                blindMasked: false,
                submittedAt: position.submittedAt,
              },
        })
        if (escalated) {
          ledger.recordLedgerEvent({
            projectId: room.projectId,
            idempotencyKey: buildIdempotencyKey('rooms', 'deadlock_escalated', room.id, input.idempotencyKey),
            timestamp: nowIso,
            actor: { actorId: 'rooms-service', actorKind: 'system' },
            correlationId: room.id,
            source: 'rooms',
            action: 'rooms.deadlock_escalated',
            eventType: 'incident',
            summary: `Design room ${room.id} deadlocked on unresolved veto and escalated to owner inbox.`,
            result: 'blocked',
            highRisk: false,
            evidenceRefs: [{ kind: 'room', id: room.id }],
            payload: {
              roomId: room.id,
              escalatedInboxRequestId: updatedRoom.escalatedInboxRequestId,
            },
          })
        }
      }

      return {
        room: buildRoomView(updatedRoom),
        submissionStatus,
        escalated,
        noOp: false,
      }
    })
  }

  function revealRound(
    roomId: string,
    input: RevealRoundRequest = {},
    ownerId = 'local-owner',
  ): RevealRoundResult {
    const payloadHash = hashRequestPayload({
      roomId,
      forceAfterDeadline: input.forceAfterDeadline ?? false,
    })

    const result = store.transaction(() => {
      const room = requireRoom(roomId, ownerId)

      if (input.idempotencyKey) {
        const replay = checkIdempotency<{
          roomId: string
          missingRoles: string[]
        }>(input.idempotencyKey, 'reveal_round', payloadHash)
        if (replay) {
          return {
            room: buildRoomView(room),
            missingRoles: replay.missingRoles,
            noOp: true,
          }
        }
      }

      const round1Meta = store.listPositionMetadata(room.id, 1)
      const submittedRoles = new Set(round1Meta.map((m) => m.role))
      const missingRoles = room.requiredRoles.filter((role) => !submittedRoles.has(role))

      if (room.phase !== 'blind_round_1') {
        return {
          room: buildRoomView(room),
          missingRoles,
          noOp: true,
        }
      }

      if (missingRoles.length > 0) {
        const pastDeadline = Date.parse(room.deadlineAt) <= clock()
        if (!pastDeadline) {
          throw new RoomsPolicyError(
            `Cannot reveal round 1 while required roles are missing (${missingRoles.join(', ')}) before deadline`,
          )
        }
        if (input.forceAfterDeadline === false) {
          throw new RoomsPolicyError(
            `Cannot reveal round 1 with missing roles (${missingRoles.join(', ')}) unless forceAfterDeadline is enabled`,
          )
        }
      }

      const nowIso = new Date(clock()).toISOString()
      const updatedRoom: StoredDesignRoom = {
        ...room,
        phase: 'revealed_round_1',
        round: 1,
        updatedAt: nowIso,
      }
      store.updateRoom(updatedRoom)

      if (input.idempotencyKey) {
        store.saveIdempotency(input.idempotencyKey, 'reveal_round', payloadHash, {
          roomId: room.id,
          missingRoles,
        })
      }

      return {
        room: buildRoomView(updatedRoom),
        missingRoles,
        noOp: false,
      }
    })
    if (!result.noOp) {
      if (ledger) {
        ledger.recordLedgerEvent({
          projectId: result.room.projectId,
          idempotencyKey: buildIdempotencyKey('rooms', 'round_revealed', input.idempotencyKey ?? `${result.room.id}:r1`),
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: result.room.id,
          source: 'rooms',
          action: 'rooms.round_revealed',
          eventType: 'review',
          summary: `Revealed round 1 for room ${result.room.id} (${result.room.revealedPositions.length} positions, ${result.missingRoles.length} missing roles).`,
          result: 'succeeded',
          highRisk: false,
          evidenceRefs: [{ kind: 'room', id: result.room.id }],
          payload: {
            roomId: result.room.id,
            blindMasked: false,
            revealedCount: result.room.revealedPositions.length,
            missingRoles: result.missingRoles,
            positions: result.room.revealedPositions.map((p) => ({
              participantId: p.participantId,
              role: p.role,
              stance: p.stance,
              severity: p.severity,
            })),
          },
        })
      }
      emitRoomEvent({
        type: 'reveal',
        room: result.room,
        missingRoles: result.missingRoles,
        actorId: ownerId,
      })
    }
    return result
  }

  function recordDecision(
    roomId: string,
    input: ParsedRecordDecisionRequest,
    ownerId = 'local-owner',
  ): RecordDecisionResult {
    const payloadHash = hashRequestPayload({
      roomId,
      outcome: input.outcome,
      rationale: input.rationale,
      dissent: input.dissent,
      revisitTrigger: input.revisitTrigger ?? null,
      actionItems: input.actionItems,
      issueTitle: input.issueTitle ?? null,
      issueSummary: input.issueSummary ?? null,
      escalateDeadlock: input.escalateDeadlock ?? false,
    })

    const result = store.transaction(() => {
      const room = requireRoom(roomId, ownerId)

      const replay = checkIdempotency<{
        roomId: string
        decisionId: string | null
        intentId: string | null
        escalated: boolean
      }>(input.idempotencyKey, 'record_decision', payloadHash)
      if (replay) {
        const decision = store.getDecisionByRoom(room.id)
        const issueIntent = decision
          ? store.getIssueIntentByDecision(decision.decisionId)
          : null
        return {
          room: buildRoomView(room),
          decision,
          issueIntent,
          escalated: replay.escalated,
          noOp: true,
        }
      }

      if (room.phase === 'blind_round_1') {
        throw new RoomsConflictError('Cannot record a decision before round 1 is revealed')
      }

      const nowIso = new Date(clock()).toISOString()

      if (room.phase === 'deadlocked_escalated') {
        if (input.escalateDeadlock) {
          store.saveIdempotency(input.idempotencyKey, 'record_decision', payloadHash, {
            roomId: room.id,
            decisionId: null,
            intentId: null,
            escalated: true,
          })
          return {
            room: buildRoomView(room),
            decision: null,
            issueIntent: null,
            escalated: true,
            noOp: true,
          }
        }
        if (input.outcome === 'accept') {
          throw new RoomsPolicyError(
            'Cannot accept a deadlocked room without resolving the escalation',
          )
        }
        throw new RoomsConflictError('Room is deadlocked and escalated to the owner')
      }

      if (room.phase === 'decided') {
        const existingDecision = store.getDecisionByRoom(room.id)
        if (
          existingDecision &&
          existingDecision.outcome === 'accept' &&
          input.outcome === 'accept' &&
          !input.escalateDeadlock
        ) {
          // Deduplicated repeat acceptance delivery: never create a second decision or issue intent.
          const existingIntent = store.getIssueIntentByDecision(existingDecision.decisionId)
          store.saveIdempotency(input.idempotencyKey, 'record_decision', payloadHash, {
            roomId: room.id,
            decisionId: existingDecision.decisionId,
            intentId: existingIntent?.intentId ?? null,
            escalated: false,
          })
          return {
            room: buildRoomView(room),
            decision: existingDecision,
            issueIntent: existingIntent,
            escalated: false,
            noOp: true,
          }
        }
        throw new RoomsConflictError('A decision has already been recorded for this room')
      }

      const positions = store.listPositions(room.id)
      const unresolvedVetos = getUnresolvedVetos(positions)

      if (input.escalateDeadlock) {
        const escalatedRoom = escalateToDeadlock(
          room,
          input.dissent.length > 0 ? input.dissent : [input.rationale],
          unresolvedVetos,
          nowIso,
        )
        store.saveIdempotency(input.idempotencyKey, 'record_decision', payloadHash, {
          roomId: room.id,
          decisionId: null,
          intentId: null,
          escalated: true,
        })
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: room.projectId,
            idempotencyKey: buildIdempotencyKey('rooms', 'deadlock_escalated', input.idempotencyKey),
            timestamp: nowIso,
            actor: { actorId: ownerId, actorKind: 'owner' },
            correlationId: room.id,
            source: 'rooms',
            action: 'rooms.deadlock_escalated',
            eventType: 'incident',
            summary: `Design room ${room.id} escalated to owner inbox as deadlocked.`,
            statedRationale: input.rationale,
            result: 'blocked',
            highRisk: false,
            evidenceRefs: [{ kind: 'room', id: room.id }],
            payload: {
              roomId: room.id,
              escalatedInboxRequestId: escalatedRoom.escalatedInboxRequestId,
            },
          })
        }
        return {
          room: buildRoomView(escalatedRoom),
          decision: null,
          issueIntent: null,
          escalated: true,
          noOp: false,
        }
      }

      if (input.outcome === 'accept' && unresolvedVetos.length > 0) {
        throw new RoomsPolicyError(
          `Cannot accept while an unresolved veto exists (${unresolvedVetos.map((v) => v.participantId).join(', ')})`,
        )
      }

      const decision: MeetingDecision = {
        decisionId: `dec-${room.id}-${randomUUID().slice(0, 8)}`,
        outcome: input.outcome,
        rationale: input.rationale,
        dissent: input.dissent,
        revisitTrigger: input.revisitTrigger ?? null,
        decidedBy: ownerId,
        decidedAt: nowIso,
        actionItems: input.actionItems,
        prVoteAuthority: false,
      }
      store.insertDecision(room.id, decision)

      if (memoryStore) {
        memoryStore.upsertMemoryRecord({
          id: `mem-dec-${decision.decisionId}`,
          layer: 'project_decision',
          kind: 'decision',
          projectId: room.projectId,
          bindingId: null,
          assignmentId: null,
          title: sanitizeSummary(`[${decision.outcome}] ${room.title}`, 160),
          summary: sanitizeSummary(
            `Decision ${decision.decisionId} (${decision.outcome}): ${decision.rationale}`,
            400,
          ),
          confidence: 'high',
          trustStatus: 'reviewed',
          policyWriteBlocked: false,
          sources: [
            {
              kind: 'owner_review',
              label: `Room ${room.id} (${room.kind}) decision ${decision.decisionId}`,
              uri: null,
              recordedAt: nowIso,
            },
          ],
          verifiedProgress: [],
          failedOptions: [],
          openQuestions: [],
          nextCheck: decision.revisitTrigger,
          supersedesId: null,
          supersededById: null,
          createdAt: nowIso,
          expiresAt: null,
          reviewedBy: ownerId,
          reviewedAt: nowIso,
        })
      }

      let issueIntent: IssueIntentRecord | null = null
      if (room.kind === 'planning' && decision.outcome === 'accept') {
        const existingIntent = store.getIssueIntentByDecision(decision.decisionId)
        if (existingIntent) {
          issueIntent = existingIntent
        } else {
          issueIntent = {
            intentId: `intent-${room.id}-${randomUUID().slice(0, 8)}`,
            decisionId: decision.decisionId,
            projectId: room.projectId,
            roomId: room.id,
            title: input.issueTitle ?? room.title,
            summary: input.issueSummary ?? decision.rationale,
            status: 'queued_for_08',
            createdAt: nowIso,
          }
          store.insertIssueIntent(issueIntent)
        }
      }

      const updatedRoom: StoredDesignRoom = {
        ...room,
        phase: 'decided',
        updatedAt: nowIso,
      }
      store.updateRoom(updatedRoom)

      const isHighRiskAccept = decision.outcome === 'accept' && issueIntent !== null
      if (ledger) {
        ledger.recordLedgerEvent({
          projectId: room.projectId,
          idempotencyKey: buildIdempotencyKey('rooms', 'decision_recorded', input.idempotencyKey),
          timestamp: nowIso,
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: room.id,
          source: 'rooms',
          action: 'rooms.decision_recorded',
          eventType: 'human_intervention',
          summary: `Recorded ${decision.outcome} decision ${decision.decisionId} for room ${room.id}.`,
          statedRationale: decision.rationale,
          result:
            decision.outcome === 'accept'
              ? 'allowed'
              : decision.outcome === 'decline'
                ? 'denied'
                : 'recorded',
          highRisk: isHighRiskAccept,
          evidenceRefs: [
            { kind: 'room', id: room.id },
            { kind: 'decision', id: decision.decisionId },
          ],
          payload: {
            roomId: room.id,
            decisionId: decision.decisionId,
            outcome: decision.outcome,
            dissentCount: decision.dissent.length,
            prVoteAuthority: false,
          },
        })
        if (issueIntent) {
          ledger.recordLedgerEvent({
            projectId: room.projectId,
            idempotencyKey: buildIdempotencyKey('rooms', 'issue_intent_queued', issueIntent.intentId),
            timestamp: nowIso,
            actor: { actorId: ownerId, actorKind: 'owner' },
            correlationId: room.id,
            source: 'rooms',
            action: 'rooms.issue_intent_queued',
            eventType: 'handoff',
            summary: `Queued issue intent ${issueIntent.intentId} from planning decision ${decision.decisionId}.`,
            result: 'recorded',
            highRisk: false,
            evidenceRefs: [
              { kind: 'room', id: room.id },
              { kind: 'issue_intent', id: issueIntent.intentId },
            ],
            payload: {
              roomId: room.id,
              decisionId: decision.decisionId,
              intentId: issueIntent.intentId,
              status: issueIntent.status,
            },
          })
        }
      }

      store.saveIdempotency(input.idempotencyKey, 'record_decision', payloadHash, {
        roomId: room.id,
        decisionId: decision.decisionId,
        intentId: issueIntent?.intentId ?? null,
        escalated: false,
      })

      return {
        room: buildRoomView(updatedRoom),
        decision,
        issueIntent,
        escalated: false,
        noOp: false,
      }
    })
    if (!result.noOp && result.decision) {
      emitRoomEvent({
        type: 'decision',
        room: result.room,
        decision: result.decision,
        actorId: result.decision.decidedBy || ownerId,
      })
    }
    return result
  }

  function submitDemoFeedback(
    roomId: string,
    input: SubmitDemoFeedbackRequest,
    ownerId = 'local-owner',
  ): SubmitDemoFeedbackResult {
    const payloadHash = hashRequestPayload({
      roomId,
      authorId: input.authorId,
      role: input.role,
      kind: input.kind,
      summary: input.summary,
      evidence: input.evidence,
    })

    const result = store.transaction(() => {
      const room = requireRoom(roomId, ownerId)
      const replay = checkIdempotency<{
        roomId: string
        feedback: DemoFeedbackItem
      }>(input.idempotencyKey, 'submit_demo_feedback', payloadHash)
      if (replay) {
        return {
          room: buildRoomView(room),
          feedback: replay.feedback,
          noOp: true,
        }
      }

      if (room.kind !== 'demo') {
        throw new RoomsPolicyError('Demo feedback can only be recorded on demo rooms')
      }

      const nowIso = new Date(clock()).toISOString()
      const reopensSpecGate = input.kind === 'scope_change'
      const feedback: DemoFeedbackItem = {
        id: `fb-${randomUUID().slice(0, 8)}`,
        authorId: input.authorId,
        role: input.role,
        kind: input.kind,
        summary: input.summary,
        evidence: input.evidence,
        reopensSpecGate,
        createdAt: nowIso,
      }
      store.insertDemoFeedback(room.id, feedback)

      // Preserve all prior positions, feedback, and decision history.
      const updatedRoom: StoredDesignRoom = {
        ...room,
        implementationPausedForSpec:
          room.implementationPausedForSpec || reopensSpecGate,
        specAmendmentRequested: room.specAmendmentRequested || reopensSpecGate,
        requiresReDemo: room.requiresReDemo || reopensSpecGate,
        updatedAt: nowIso,
      }
      store.updateRoom(updatedRoom)

      store.saveIdempotency(input.idempotencyKey, 'submit_demo_feedback', payloadHash, {
        roomId: room.id,
        feedback,
      })

      return {
        room: buildRoomView(updatedRoom),
        feedback,
        noOp: false,
      }
    })
    if (!result.noOp) {
      if (ledger) {
        ledger.recordLedgerEvent({
          projectId: result.room.projectId,
          idempotencyKey: buildIdempotencyKey('rooms', 'demo_feedback', input.idempotencyKey),
          actor: { actorId: result.feedback.authorId || ownerId, actorKind: 'agent' },
          correlationId: result.room.id,
          source: 'rooms',
          action: 'rooms.demo_feedback',
          eventType: 'review',
          summary: `Demo feedback recorded (${result.feedback.kind}) for room ${result.room.id}${result.feedback.reopensSpecGate ? '; spec gate reopened' : ''}.`,
          result: result.feedback.reopensSpecGate ? 'blocked' : 'recorded',
          highRisk: false,
          evidenceRefs: [{ kind: 'room', id: result.room.id }],
          payload: {
            roomId: result.room.id,
            feedbackId: result.feedback.id,
            authorId: result.feedback.authorId,
            role: result.feedback.role,
            kind: result.feedback.kind,
            reopensSpecGate: result.feedback.reopensSpecGate,
          },
        })
      }
      emitRoomEvent({
        type: 'demo_feedback',
        room: result.room,
        feedback: result.feedback,
        actorId: result.feedback.authorId || ownerId,
      })
    }
    return result
  }

  return {
    getSnapshot,
    createRoom,
    submitPosition,
    revealRound,
    recordDecision,
    submitDemoFeedback,
  }
}
