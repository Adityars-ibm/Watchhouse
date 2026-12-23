import type { RegistrySnapshot } from '../../contracts/registry-v1.ts'
import type { Review } from '../../contracts/onboarding-v1.ts'
import type { ResearchService } from '../research/service.ts'
import type { RoomsService } from '../rooms/service.ts'
import type { MemoryInboxStore } from '../store/memory-inbox-store.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import type { RunRecord } from '../store/run-control-store.ts'
import type { PlanningContext } from '../runs/provider.ts'
import { sanitizeSummary } from '../runs/validation.ts'
import { validateSubmitPositionRequest } from '../rooms/validation.ts'
import { IntakeError } from './github.ts'
import { runtimeFlag, startPlanning, type Planning } from './meeting.ts'

function reject(message: string): never {
  throw new IntakeError(422, message)
}

type Work = {
  run_id: string
  stage: 'spec' | 'prototype' | 'review'
  agent_id: string
  profile_id: string
  source_run: string | null
  approved: number
  output: string | null
}

// Only a reconciled session can supply its own result. Never use identity or room
// fields from the model. Blind replies live exclusively in the room store.
export function completeTeamWork(
  store: RegistryStore,
  rooms: RoomsService,
  owner: string,
  run: RunRecord,
  context: PlanningContext,
  text: string,
  memoryStore?: Pick<MemoryInboxStore, 'upsertMemoryRecord'>,
) {
  const { projectId, runId } = run
  const clean = text
    .trim()
    .replace(/^```(?:json|diff|patch|markdown)?\s*\n/i, '')
    .replace(/\n```$/, '')
  const safe =
    clean &&
    !sanitizeSummary(clean, 150000).includes('[redacted]') &&
    !/\b(?:password|secret|api[_-]?key|(?:access|auth|refresh|bearer|session|private|api)[_-]?token)\s*[:=]\s*\S|https?:\/\/[^/\s]+@/i.test(
      clean,
    )
  if (context.stage) {
    const retryOfRunId =
      typeof (context as PlanningContext & { retryOfRunId?: unknown }).retryOfRunId === 'string'
        ? (context as PlanningContext & { retryOfRunId: string }).retryOfRunId.trim()
        : ''
    const nextOutput = safe ? clean + '\n' : null
    let updated: { changes: number | bigint }
    if (retryOfRunId && retryOfRunId !== runId) {
      let nextAgentId: string | null = null
      let nextProfileId: string | null = null
      try {
        const binding = store
          .getSnapshot([])
          .bindings.find(
            (b) => b.projectId === projectId && b.bindingId === run.bindingId,
          )
        if (binding) {
          nextAgentId = binding.damAgentId
          nextProfileId = binding.profileId
        }
      } catch {
        /* keep existing agent_id/profile_id when snapshot is unavailable */
      }
      if (context.stage === 'review' && nextAgentId && nextProfileId) {
        const existing = store.db
          .prepare(
            'SELECT source_run FROM team_work WHERE run_id=? AND project_id=? AND room_id=? AND stage=? AND output IS NULL',
          )
          .get(retryOfRunId, projectId, context.roomId, context.stage) as
          | { source_run: string | null }
          | undefined
        if (existing?.source_run) {
          const source = store.db
            .prepare('SELECT agent_id, profile_id FROM team_work WHERE run_id=? AND project_id=?')
            .get(existing.source_run, projectId) as
            | { agent_id: string; profile_id: string }
            | undefined
          if (source && (source.agent_id === nextAgentId || source.profile_id === nextProfileId)) {
            return
          }
        }
      }
      updated = store.db
        .prepare(
          `UPDATE team_work
           SET run_id=?,
               output=?,
               agent_id=COALESCE(?, agent_id),
               profile_id=COALESCE(?, profile_id)
           WHERE run_id=? AND project_id=? AND room_id=? AND stage=? AND output IS NULL
             AND NOT EXISTS (SELECT 1 FROM team_work WHERE run_id=?)`,
        )
        .run(
          runId,
          nextOutput,
          nextAgentId,
          nextProfileId,
          retryOfRunId,
          projectId,
          context.roomId,
          context.stage,
          runId,
        )
    } else {
      updated = store.db
        .prepare(
          'UPDATE team_work SET output=? WHERE run_id=? AND project_id=? AND room_id=? AND output IS NULL',
        )
        .run(nextOutput, runId, projectId, context.roomId)
    }
    if (safe && memoryStore && Number(updated.changes) > 0) {
      const nowIso = new Date().toISOString()
      const byteSize = Buffer.byteLength(clean + '\n', 'utf8')
      const excerpt = sanitizeSummary(clean, 240)
      const workRow = store.db
        .prepare('SELECT agent_id FROM team_work WHERE run_id=? AND project_id=? AND room_id=?')
        .get(runId, projectId, context.roomId) as { agent_id?: string } | undefined
      const agentId = workRow?.agent_id ?? run.bindingId
      memoryStore.upsertMemoryRecord({
        id: `mem-work-${runId}`,
        layer: 'assignment_handoff',
        kind: 'handoff',
        projectId,
        bindingId: run.bindingId,
        assignmentId: run.assignmentId,
        title: sanitizeSummary(`Completed ${context.stage} artifact (${runId})`, 160),
        summary: sanitizeSummary(
          `Stage ${context.stage} completed for room ${context.roomId} by ${agentId} (run ${runId}, ${byteSize} bytes). Excerpt: ${excerpt}`,
          400,
        ),
        confidence: 'medium',
        trustStatus: 'reviewed',
        policyWriteBlocked: false,
        sources: [
          {
            kind: 'run',
            label: `${context.stage} run ${runId} (${agentId})`,
            uri: null,
            recordedAt: nowIso,
          },
        ],
        verifiedProgress: [
          sanitizeSummary(`${context.stage} artifact saved (${byteSize} bytes)`, 200),
        ],
        failedOptions: [],
        openQuestions: [],
        nextCheck: null,
        supersedesId: null,
        supersededById: null,
        createdAt: nowIso,
        expiresAt: null,
        reviewedBy: owner,
        reviewedAt: nowIso,
      })
    }
    return
  }
  if (!context.replyAs) return
  const room = rooms
    .getSnapshot({ ownerId: owner, projectId })
    .rooms.find((r) => r.id === context.roomId)
  if (
    !room ||
    room.phase !== 'blind_round_1' ||
    room.submissionStatuses.some((s) => s.submitted && s.role === context.role)
  )
    return
  let reply
  try {
    reply = JSON.parse(safe ? clean : '')
  } catch {
    /* request clarification */
  }
  const valid =
    ['accept', 'revise', 'defer', 'decline', 'veto'].includes(reply?.stance) &&
    typeof reply?.summary === 'string' &&
    reply.summary.trim()
  const stance = valid ? reply.stance : 'revise'
  rooms.submitPosition(
    room.id,
    validateSubmitPositionRequest({
      participantId: context.replyAs,
      role: context.role,
      round: 1,
      stance,
      severity:
        stance === 'veto'
          ? 'blocker'
          : stance === 'accept'
            ? 'info'
            : 'concern',
      summary: valid
        ? reply.summary
        : 'No valid structured answer. Request more evidence before accepting.',
      proposedAction:
        valid && typeof reply.proposedAction === 'string' && reply.proposedAction.trim()
          ? reply.proposedAction
          : null,
      evidence: [],
      idempotencyKey: 'reply-' + runId,
    }),
    owner,
  )
}

export function teamAction(
  store: RegistryStore,
  config: Planning,
  research: ResearchService | undefined,
  snapshot: RegistrySnapshot,
  owner: string,
  projectId: string,
  review: Review | null,
  input: Record<string, unknown>,
) {
  const project = snapshot.projects.find((p) => p.id === projectId)
  if (!project) reject('Project unavailable.')
  const rooms = config.rooms.getSnapshot({ projectId, ownerId: owner }).rooms
  if (input.action === 'plan') {
    const pitch = research
      ?.getSnapshot({ projectId })
      .pitches.find(
        (p) => p.pitchId === input.pitchId && p.projectId === projectId,
      )
    if (!pitch || !research || !/^[\w.:-]{1,128}$/.test(pitch.pitchId))
      reject('Select a valid pitch.')
    const previous = rooms.find(
      (r) =>
        r.kind === 'planning' &&
        r.workRef === pitch.pitchId &&
        (!r.decision || r.decision.outcome === 'accept'),
    )
    if (previous) return { roomId: previous.id }
    if (pitch.status==='backlog_overflow') reject('Choose a shortlisted pitch.')
    if (input.revision === undefined) return {needsPreview:true}
    if (input.revision !== snapshot.revision)
      reject('Team changed. Refresh before planning.')
    const roomId = startPlanning(
      config,
      owner,
      project,
      snapshot,
      pitch.title,
      review,
      'pitch-' + crypto.randomUUID(),
      pitch,
    )
    research.sendToPlanning(pitch.pitchId)
    return { roomId }
  }
  const room = rooms.find(
    (r) => r.id === input.roomId && r.projectId === projectId,
  )
  if (!room || room.kind !== 'planning' || room.decision?.outcome !== 'accept')
    reject('Accept a planning decision first.')
  const jobs = store.db
    .prepare(
      'SELECT * FROM team_work WHERE project_id=? AND room_id=? ORDER BY rowid',
    )
    .all(projectId, room.id) as unknown as Work[]
  const runs = config.supervisor.getSnapshot(owner)
  const state = (job: Work) =>
    runs.runs.find((r) => r.runId === job.run_id)?.state ?? 'unknown'
  const team = snapshot.bindings.filter(
    (b) =>
      b.projectId === projectId &&
      b.status === 'active' &&
      config.participant(b.bindingId, projectId, b.damAgentId) &&
      snapshot.discoveredAgents.some(
        (a) => a.damAgentId === b.damAgentId && !a.disabled && !a.overBudget,
      ),
  )
  if (input.action === 'status')
    return {
      spendCap: project.limits.maxSpendUsd, tokenCap: project.limits.maxTokens,
      revision: snapshot.revision,
      team: team.map((b) => ({
        id: b.bindingId,
        role: b.role,
        name:
          snapshot.profiles.find((p) => p.id === b.profileId)?.name ?? b.role,
      })),
      jobs: jobs.map((j) => ({ ...j, state: state(j) })),
    }
  const source = jobs.find((j) => j.run_id === input.source)
  if (input.action === 'approve') {
    if (
      !source?.output ||
      source.stage !== 'spec' ||
      state(source) !== 'completed'
    )
      reject('Review a completed spec first.')
    store.db
      .prepare('UPDATE team_work SET approved=1 WHERE run_id=?')
      .run(source.run_id)
    return { ok: true }
  }
  const stage = input.action
  if (stage !== 'spec' && stage !== 'prototype' && stage !== 'review')
    reject('Unknown team action.')
  const action =
    stage === 'spec' ? 'plan' : stage === 'prototype' ? 'implement' : 'review'
  if (snapshot.revision !== input.revision)
    reject('Team changed. Refresh before dispatch.')
  const binding = team.find((b) => b.bindingId === input.binding)
  if (!binding || !runtimeFlag(config.enabled) || !runtimeFlag(config.enforced))
    reject('Check sandbox access and live provider settings.')
  const { limits } = project
  if (
    project.autonomyLevel < (stage === 'spec' ? 1 : 2) ||
    !limits.allowedActions.includes(action) ||
    (binding.flavour.restrictActionsTo &&
      !binding.flavour.restrictActionsTo.includes(action))
  )
    reject('Check autonomy and the ' + action + ' permission in Registry.')
  if (
    stage === 'prototype' &&
    (!source?.approved || source.stage !== 'spec' || !source.output)
  )
    reject('Approve the prototype spec first.')
  if (
    stage === 'review' &&
    (source?.stage !== 'prototype' ||
      !source.output ||
      source.agent_id === binding.damAgentId ||
      source.profile_id === binding.profileId)
  )
    reject('Select a completed prototype and a different reviewer.')
  const token = input.key
  if (typeof token !== 'string' || !/^[\da-f-]{36}$/.test(token))
    reject('Missing request key.')
  const control = runs.projects.find((p) => p.projectId === projectId)
  if (
    !control ||
    control.activeCount + control.queuedCount >= limits.maxConcurrentRuns
  )
    reject('No free team slots. Wait for a run to finish.')
  const spend = Math.min(
    Number(input.spend),
    limits.maxSpendUsd,
    binding.flavour.maxSpendUsd ?? Infinity,
  )
  const tokens = Math.min(
    Number(input.tokens),
    limits.maxTokens,
    binding.flavour.maxTokens ?? Infinity,
  )
  if (
    !(spend >= 0 && tokens >= 0 && Number.isSafeInteger(tokens)) ||
    (limits.maxSpendUsd > 0 && !spend) || (limits.maxTokens > 0 && !tokens) ||
    spend !== input.spend ||
    tokens !== input.tokens
  )
    reject('Enter positive reservations within the project and agent limits.')
  const evidence = [
    ...room.presenterEvidence.map((e) => e.label),
    ...room.revealedPositions.map((p) => p.summary),
    room.decision.rationale,
  ]
  if (stage === 'review')
    evidence.push(
      jobs.find((j) => j.run_id === source?.source_run)?.output ?? '',
    )
  if (stage !== 'spec') evidence.push(source!.output!)
  const receipt = config.supervisor.dispatch(
    {
      projectId,
      bindingId: binding.bindingId,
      taskLabel: stage + ' · ' + room.question.slice(0, 120),
      room:
        stage === 'spec'
          ? 'design'
          : stage === 'review'
            ? 'review'
            : binding.role === 'ui'
              ? 'ui'
              : 'backend',
      isReviewTask: stage === 'review',
      estimatedSpendUsd: spend,
      estimatedTokens: tokens,
      idempotencyKey: 'team-' + token,
    },
    owner,
    {
      roomId: room.id,
      stage,
      role: binding.role,
      goal: room.question,
      evidence,
    },
  )
  if (!receipt.runId || !receipt.accepted) reject('Dispatch rejected.')
  store.db
    .prepare(
      'INSERT INTO team_work(run_id,project_id,room_id,stage,agent_id,profile_id,source_run) VALUES(?,?,?,?,?,?,?) ON CONFLICT(run_id) DO NOTHING',
    )
    .run(
      receipt.runId,
      projectId,
      room.id,
      stage,
      binding.damAgentId,
      binding.profileId,
      stage === 'spec' ? null : source!.run_id,
    )
  return { runId: receipt.runId }
}
