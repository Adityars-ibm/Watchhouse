import {
  runControlFixture,
  crashAfterSubmitFixture,
  pauseDuringWorkFixture,
  delayedCancelFixture,
  budgetExhaustedFixture,
  observerOnlyReadOnlyFixture,
} from '../../contracts/run-control-fixtures.ts'
import type {
  ActivityEventKind,
  CommandReceipt,
  RunControlSnapshot,
  SupervisedRunView,
} from '../../contracts/run-control-v2.ts'
import { validSubmission, type Submission } from './client.ts'

export const scenarios = {
  'Run control': runControlFixture,
  'Crash after submit': crashAfterSubmitFixture,
  'Pause during work': pauseDuringWorkFixture,
  'Delayed cancel': delayedCancelFixture,
  'Budget exhausted': budgetExhaustedFixture,
  'Observer only': observerOnlyReadOnlyFixture,
}

// Synthetic responses only. This adapter has no provider and never resolves an
// uncertain submission or a cancellation on the basis of elapsed time.
export function simulate(
  data: RunControlSnapshot,
  request: Submission,
  at: string,
) {
  if (data.source !== 'fixture' || !validSubmission(data, request)) return null
  const snapshot = structuredClone(data)
  const project = snapshot.projects.find(
    (p) => p.projectId === request.projectId,
  )!
  const projectId = project.projectId
  const sequence =
    1 +
    Math.max(
      project.sequence,
      ...data.activity
        .filter((e) => e.projectId === projectId)
        .map((e) => e.sequence),
    )
  let kind: ActivityEventKind, summary: string
  let run: SupervisedRunView | undefined
  if (request.kind === 'project') {
    const cmd = request.body.command
    project.dispatchState =
      cmd === 'freeze' ? 'frozen' : cmd === 'pause' ? 'paused' : 'active'
    kind = (
      {
        pause: 'paused',
        resume: 'resumed',
        freeze: 'frozen',
        unfreeze: 'unfrozen',
      } as const
    )[cmd]
    summary = project.projectName + ' dispatch ' + kind + '.'
    for (const row of snapshot.runs.filter((r) => r.projectId === projectId)) {
      if (
        cmd === 'freeze' &&
        (row.state === 'running' || row.state === 'waiting')
      ) {
        row.state = 'reconciling'
        row.requiresReconciliation = true
        row.blocker =
          'Project frozen. Awaiting reconciliation of in-flight work.'
        row.updatedAt = at
        project.reconcilingCount++
      } else if (cmd === 'pause' && row.state === 'queued') {
        row.state = 'paused'
        row.blocker = 'Project dispatches paused by owner'
      } else if (
        (cmd === 'resume' || cmd === 'unfreeze') &&
        row.state === 'paused'
      ) {
        row.state = 'queued'
        row.blocker = null
      }
    }
  } else if (request.kind === 'run') {
    run = snapshot.runs.find((r) => r.runId === request.runId)!
    run.updatedAt = at
    if (request.body.command === 'cancel') {
      kind = 'cancel_requested'
      summary = 'Cancellation requested. Provider confirmation is pending.'
      run.state = kind
      run.cancelRequestedAt = at
      run.blocker = summary
    } else {
      kind = 'reconciling'
      summary =
        'Reconciliation requested. Provider outcome remains unconfirmed.'
      if (!run.requiresReconciliation) project.reconcilingCount++
      if (run.state !== 'cancel_requested') run.state = 'reconciling'
      run.requiresReconciliation = true
      run.blocker = summary
    }
  } else {
    const body = request.body
    const existing = snapshot.runs.find(
      (r) => r.bindingId === body.bindingId && r.projectId === projectId,
    )
    if (!existing) return null
    const profile = snapshot.profiles.find(
      (p) => p.profileId === existing.profileId,
    )
    const queued =
      !!profile &&
      (profile.exhausted || profile.activeRuns >= profile.maxConcurrentRuns)
    kind = queued ? 'capacity_queued' : 'dispatched'
    summary = queued
      ? 'Assignment queued until profile capacity is available.'
      : 'Fixture dispatch accepted.'
    const suffix = projectId + '-' + sequence
    run = {
      ...existing,
      runId: 'preview-' + suffix,
      assignmentId: 'assignment-' + suffix,
      damSessionId: null,
      taskLabel: body.taskLabel,
      room: body.room ?? null,
      isReviewTask: Boolean(body.isReviewTask),
      state: queued ? 'queued' : 'running',
      blocker: queued ? summary : null,
      leaseFencingToken: queued ? null : sequence,
      leaseExpiresAt: queued
        ? null
        : new Date(Date.parse(at) + 90_000).toISOString(),
      startedAt: queued ? null : at,
      updatedAt: at,
      lastToolSummary: null,
      handoffSummary: null,
      requiresReconciliation: false,
      cancelRequestedAt: null,
      terminalConfirmedAt: null,
      usage: { ...project.budget, spendUsd: 0, tokensUsed: 0 },
    }
    snapshot.runs.unshift(run)
    if (queued) project.queuedCount++
    else project.activeCount++
    if (profile) {
      if (queued) profile.queuedAssignments++
      else profile.activeRuns++
      profile.exhausted = profile.activeRuns >= profile.maxConcurrentRuns
    }
  }
  project.sequence = sequence
  snapshot.snapshotAt = at
  const runId = run?.runId ?? null
  snapshot.activity.unshift({
    id: 'preview-' + projectId + '-' + sequence,
    projectId,
    sequence,
    timestamp: at,
    kind,
    actor: 'owner',
    runId,
    bindingId: run?.bindingId ?? null,
    summary,
  })
  const receipt: CommandReceipt = {
    schemaVersion: 2,
    receiptId: 'receipt-' + sequence,
    idempotencyKey: request.body.idempotencyKey,
    accepted: true,
    noOp: false,
    projectId,
    sequence,
    runId,
    state: run?.state ?? project.dispatchState,
    requiresReconciliation:
      run?.requiresReconciliation ?? project.reconcilingCount > 0,
    confirmedAt: at,
    summary,
  }
  return { snapshot, receipt }
}
