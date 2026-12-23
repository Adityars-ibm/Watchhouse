import { randomUUID } from 'node:crypto'
import type { OwnerInboxRequest } from '../../contracts/inbox-v1.ts'
import type {
  BudgetUsage,
  CommandReceipt,
  ControlRunState,
  DispatchRunRequest,
  ProfileCapacityView,
  ProjectControlCommandRequest,
  ProjectControlStatus,
  RunCommandRequest,
  RunControlSnapshot,
  RunDetail,
  RunDetailHandoff,
  ServerCapabilities,
  SupervisedRunView,
} from '../../contracts/run-control-v2.ts'
import { DamAdapterError } from '../dam/cli-adapter.ts'
import { logError, logInfo, logWarn } from '../logger.ts'
import { hashRequestPayload } from '../registry/validation.ts'
import type { MemoryInboxStore } from '../store/memory-inbox-store.ts'
import type { RunControlStore, RunRecord } from '../store/run-control-store.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import {
  buildIdempotencyKey,
  buildPinnedVersions,
  type LedgerService,
} from '../governance/ledger-service.ts'
import type { ProfileConfig, ProjectBindingConfig } from '../../contracts/registry-v1.ts'
import type {
  PlanningContext,
  ProviderAgentContext,
  ProviderMemoryContext,
  RunProviderAdapter,
} from './provider.ts'
import { resolveSkills } from './skills-catalog.ts'
import {
  RunControlConflictError,
  RunControlForbiddenError,
  RunControlNotFoundError,
  RunControlPolicyError,
  redactSecrets,
  sanitizeSummary,
} from './validation.ts'

const ACTIVE_SLOT_STATES: ReadonlySet<ControlRunState> = new Set<ControlRunState>([
  'running',
  'waiting',
  'blocked',
  'cancel_requested',
  'reconciling',
])

const TERMINAL_STATES: ReadonlySet<ControlRunState> = new Set<ControlRunState>([
  'cancelled',
  'completed',
  'failed',
])

export type ClaimResult =
  | { claimed: false }
  | {
      claimed: true
      run: RunRecord
      leaseFencingToken: number
      simulatedCrash?: boolean
    }

export type RunSupervisorOptions = {
  registryStore: RegistryStore
  runStore: RunControlStore
  provider: RunProviderAdapter
  inboxStore?: Pick<MemoryInboxStore, 'upsertInboxRequest' | 'listInboxRequests'>
  capabilities?: ServerCapabilities | (() => ServerCapabilities)
  clock?: () => number
  leaseTtlMs?: number
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean
  enforceBudgetLimits?: boolean
  runtime?: () => 'bob' | 'dam'
  allowManagerClaim?: (project:string, run:string, context:PlanningContext)=>boolean
  onTeamResult?: (run: RunRecord, context: PlanningContext, text: string) => void
  getMemoryContext?: (params: { projectId: string; bindingId: string }) => ProviderMemoryContext
  onPrivateNote?: (params: {
    projectId: string
    bindingId: string
    assignmentId: string
    runId: string
    taskLabel: string
    finalText: string
  }) => void
  ledger?: LedgerService
}

export type RunSupervisor = {
  getSnapshot(ownerId?: string): RunControlSnapshot
  getRunDetail(runId: string, ownerId?: string): RunDetail
  dispatch(
    request: DispatchRunRequest,
    ownerId?: string,
    planning?: PlanningContext,
  ): CommandReceipt
  claimAndExecuteNext(
    workerId: string,
    options?: { simulateCrashAfterSubmit?: boolean },
  ): Promise<ClaimResult>
  recoverOrphanedWork(workerId?: string): RunRecord[]
  recordWorkerProgress(
    runId: string,
    leaseFencingToken: number,
    update: {
      state?: 'running' | 'waiting' | 'blocked' | 'completed' | 'failed'
      lastToolSummary?: string | null
      blocker?: string | null
      costMicros?: number
      tokensUsed?: number
      zeroCostModel?: boolean
      finalText?: string | null
    },
  ): RunRecord
  executeProjectCommand(
    projectId: string,
    request: ProjectControlCommandRequest,
    ownerId?: string,
  ): CommandReceipt
  executeRunCommand(
    runId: string,
    request: RunCommandRequest,
    ownerId?: string,
  ): Promise<CommandReceipt>
  reconcileRunInternal(runId: string): Promise<RunRecord | null>
}

export function observerOnlyCapabilities(): ServerCapabilities {
  return {
    appsCli: false,
    agentKept: false,
    runControl: false,
    canDispatch: false,
    canPause: false,
    canCancel: false,
    canFreeze: false,
    mcpCallbacks: false,
  }
}

export function fullRunControlCapabilities(): ServerCapabilities {
  return {
    appsCli: false,
    agentKept: false,
    runControl: true,
    canDispatch: true,
    canPause: true,
    canCancel: true,
    canFreeze: true,
    mcpCallbacks: true,
  }
}

function makeBudgetUsage(params: {
  spendUsd: number
  spendCapUsd: number
  tokensUsed: number
  tokenCap: number
  zeroCostModel: boolean
  enforceBudgetLimits: boolean
}): BudgetUsage {
  if (!params.enforceBudgetLimits) {
    return {
      spendUsd: params.spendUsd,
      spendCapUsd: 0,
      tokensUsed: params.tokensUsed,
      tokenCap: 0,
      zeroCostModel: params.zeroCostModel,
      budgetExhausted: false,
    }
  }
  const spendExhausted =
    !params.zeroCostModel && params.spendCapUsd > 0 && params.spendUsd >= params.spendCapUsd
  const tokenExhausted = params.tokenCap > 0 && params.tokensUsed >= params.tokenCap
  return {
    spendUsd: params.spendUsd,
    spendCapUsd: params.spendCapUsd,
    tokensUsed: params.tokensUsed,
    tokenCap: params.tokenCap,
    zeroCostModel: params.zeroCostModel,
    budgetExhausted: spendExhausted || tokenExhausted,
  }
}

function safeParseJsonObject(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  } catch {
    return null
  }
}

function toSupervisedRunView(run: RunRecord, enforceBudgetLimits: boolean): SupervisedRunView {
  return {
    runId: run.runId,
    assignmentId: run.assignmentId,
    projectId: run.projectId,
    profileId: run.profileId,
    bindingId: run.bindingId,
    damSessionId: run.damSessionId,
    taskLabel: run.taskLabel,
    room: run.room,
    isReviewTask: run.isReviewTask,
    state: run.state,
    blocker: run.blocker,
    leaseFencingToken: run.leaseFencingToken,
    leaseExpiresAt: run.leaseExpiresAt,
    pinnedRevision: run.pinnedRevision,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    lastToolSummary: run.lastToolSummary,
    usage: makeBudgetUsage({
      spendUsd: run.spendUsd,
      spendCapUsd: run.spendCapUsd,
      tokensUsed: run.tokensUsed,
      tokenCap: run.tokenCap,
      zeroCostModel: run.zeroCostModel,
      enforceBudgetLimits,
    }),
    requiresReconciliation: run.requiresReconciliation,
    cancelRequestedAt: run.cancelRequestedAt,
    terminalConfirmedAt: run.terminalConfirmedAt,
    handoffSummary: run.handoffSummary,
  }
}

function computeReservedReviewSlots(maxConcurrentRuns: number, reservedReviewPercent: number): number {
  if (maxConcurrentRuns <= 1 || reservedReviewPercent <= 0) {
    return 0
  }
  const raw = Math.floor((maxConcurrentRuns * reservedReviewPercent) / 100)
  return Math.min(maxConcurrentRuns - 1, raw)
}

function buildProviderAgentContext(
  profile: ProfileConfig | undefined,
  binding: ProjectBindingConfig | undefined,
): ProviderAgentContext | undefined {
  if (!profile || !binding) return undefined
  try {
    const personality = profile.personality
    const flavour = binding.flavour
    if (!profile.name || !personality || !flavour) return undefined

    const skillRefs = Array.isArray(profile.skills)
      ? profile.skills
          .filter(
            (s) => Boolean(s && typeof s.id === 'string' && typeof s.version === 'string'),
          )
          .map((s) => ({ id: s.id, version: s.version }))
      : []

    return {
      profileName: sanitizeSummary(profile.name, 80),
      role: sanitizeSummary(binding.role || profile.defaultRole || 'agent', 64),
      preset: sanitizeSummary(profile.preset || 'balanced', 64),
      personality: {
        version: sanitizeSummary(personality.version || '1.0.0', 64),
        voice: sanitizeSummary(personality.voice || '', 240),
        values: (Array.isArray(personality.values) ? personality.values : [])
          .slice(0, 12)
          .map((v) => sanitizeSummary(String(v), 120))
          .filter(Boolean),
        workingStyle: sanitizeSummary(personality.workingStyle || '', 240),
        reviewLens: sanitizeSummary(personality.reviewLens || '', 240),
        escalationCues: (Array.isArray(personality.escalationCues)
          ? personality.escalationCues
          : []
        )
          .slice(0, 12)
          .map((c) => sanitizeSummary(String(c), 160))
          .filter(Boolean),
      },
      flavour: {
        name: sanitizeSummary(flavour.label || flavour.id || 'default', 80),
        version: sanitizeSummary(flavour.version || '1.0.0', 64),
        instructionsSummary: sanitizeSummary(flavour.instructionsSummary || '', 320),
        additionalEvidence: (Array.isArray(flavour.additionalEvidence)
          ? flavour.additionalEvidence
          : []
        )
          .slice(0, 12)
          .map((e) => sanitizeSummary(String(e), 160))
          .filter(Boolean),
      },
      skills: resolveSkills(skillRefs),
    }
  } catch {
    return undefined
  }
}

export type InjectedContextSummary = {
  profileName: string
  role: string
  preset: string
  personalityVersion: string
  flavourName: string
  flavourVersion: string
  skills: Array<{ id: string; version: string; title: string }>
  projectMemoryCount: number
  privateNoteCount: number
}

function buildInjectedContextSummary(
  agentContext: ProviderAgentContext,
  memoryContext: ProviderMemoryContext | undefined,
): InjectedContextSummary {
  return {
    profileName: sanitizeSummary(agentContext.profileName, 80),
    role: sanitizeSummary(agentContext.role, 64),
    preset: sanitizeSummary(agentContext.preset, 64),
    personalityVersion: sanitizeSummary(agentContext.personality.version, 64),
    flavourName: sanitizeSummary(agentContext.flavour.name, 80),
    flavourVersion: sanitizeSummary(agentContext.flavour.version, 64),
    skills: agentContext.skills.slice(0, 20).map((s) => ({
      id: sanitizeSummary(s.id, 64),
      version: sanitizeSummary(s.version, 64),
      title: sanitizeSummary(s.title, 120),
    })),
    projectMemoryCount: memoryContext?.projectMemory.length ?? 0,
    privateNoteCount: memoryContext?.agentPrivateNotes.length ?? 0,
  }
}

export function createRunSupervisor(options: RunSupervisorOptions): RunSupervisor {
  const {
    registryStore,
    runStore,
    provider,
    inboxStore,
    capabilities = observerOnlyCapabilities(),
    clock = Date.now,
    leaseTtlMs = 60_000,
    isOwnerAuthorizedForProject = () => true,
    enforceBudgetLimits = true,
    ledger,
  } = options
  const getCapabilities = (): ServerCapabilities =>
    typeof capabilities === 'function' ? capabilities() : capabilities

  function checkInboxIdempotency(
    idempotencyKey: string,
    kind: string,
    payloadHash: string,
  ): CommandReceipt | null {
    const existing = runStore.getInboxRecord(idempotencyKey)
    if (!existing) return null
    if (existing.kind !== kind || existing.payloadHash !== payloadHash) {
      throw new RunControlConflictError(
        'Idempotency key already used with a different request payload',
      )
    }
    const saved = JSON.parse(existing.receiptJson) as CommandReceipt
    return {
      ...saved,
      noOp: true,
    }
  }

  function isTeamWorkStage(
    stage: PlanningContext['stage'],
  ): stage is 'spec' | 'prototype' | 'review' {
    return stage === 'spec' || stage === 'prototype' || stage === 'review'
  }

  function getTeamWorkRowForRetry(
    runId: string,
    projectId: string,
    roomId: string,
    stage: 'spec' | 'prototype' | 'review',
  ): { run_id: string; source_run: string | null; output: string | null } | undefined {
    const db = (
      registryStore as {
        db?: { prepare?: (sql: string) => { get: (...args: unknown[]) => unknown } }
      }
    ).db
    if (!db || typeof db.prepare !== 'function') return undefined
    try {
      return db
        .prepare(
          'SELECT run_id, source_run, output FROM team_work WHERE run_id=? AND project_id=? AND room_id=? AND stage=? AND output IS NULL',
        )
        .get(runId, projectId, roomId, stage) as
        | { run_id: string; source_run: string | null; output: string | null }
        | undefined
    } catch {
      return undefined
    }
  }

  function isIndependentReviewer(
    sourceRunId: string | null,
    projectId: string,
    binding: ProjectBindingConfig,
  ): boolean {
    if (!sourceRunId) return false
    const db = (
      registryStore as {
        db?: { prepare?: (sql: string) => { get: (...args: unknown[]) => unknown } }
      }
    ).db
    if (!db || typeof db.prepare !== 'function') return false
    try {
      const source = db
        .prepare('SELECT agent_id, profile_id FROM team_work WHERE run_id=? AND project_id=?')
        .get(sourceRunId, projectId) as { agent_id: string; profile_id: string } | undefined
      return Boolean(
        source &&
          source.agent_id !== binding.damAgentId &&
          source.profile_id !== binding.profileId,
      )
    } catch {
      return false
    }
  }

  function resolveRetriedTeamWork(
    project: {
      id: string
      autonomyLevel: number
      limits: { allowedActions: string[] }
    },
    binding: ProjectBindingConfig,
    request: DispatchRunRequest,
  ): { retryOfRunId: string; planning: PlanningContext } | undefined {
    const targetRoom = request.room ?? null
    const targetIsReview = Boolean(request.isReviewTask)
    const normalizedLabel = sanitizeSummary(request.taskLabel, 160)
    const candidates = runStore
      .listRuns({ projectId: project.id, states: ['failed', 'cancelled'] })
      .filter(
        (r) =>
          r.room === targetRoom &&
          r.isReviewTask === targetIsReview &&
          sanitizeSummary(r.taskLabel, 160) === normalizedLabel,
      )
    if (candidates.length === 0) return undefined
    // Prefer same bindingId first to avoid cross-agent ambiguity.
    const ordered = [
      ...candidates.filter((r) => r.bindingId === binding.bindingId),
      ...candidates.filter((r) => r.bindingId !== binding.bindingId),
    ]
    for (const candidate of ordered) {
      const outbox = runStore.getOutboxForRun(candidate.runId, 'submit_run')
      const prevPlanning = outbox?.payload.planning as PlanningContext | undefined
      if (
        !prevPlanning ||
        prevPlanning.managerId ||
        !prevPlanning.roomId ||
        !isTeamWorkStage(prevPlanning.stage)
      ) {
        continue
      }
      const rootRunId =
        typeof outbox?.payload.retryOfRunId === 'string' && outbox.payload.retryOfRunId.trim()
          ? outbox.payload.retryOfRunId.trim()
          : candidate.runId
      const workRow = getTeamWorkRowForRetry(
        rootRunId,
        project.id,
        prevPlanning.roomId,
        prevPlanning.stage,
      )
      if (!workRow) continue
      const requiredAction =
        prevPlanning.stage === 'spec'
          ? 'plan'
          : prevPlanning.stage === 'prototype'
            ? 'implement'
            : 'review'
      if (
        project.autonomyLevel < (prevPlanning.stage === 'spec' ? 1 : 2) ||
        !project.limits.allowedActions.includes(requiredAction) ||
        (binding.flavour.restrictActionsTo &&
          !binding.flavour.restrictActionsTo.includes(requiredAction))
      ) {
        continue
      }
      if (
        prevPlanning.stage === 'review' &&
        !isIndependentReviewer(workRow.source_run, project.id, binding)
      ) {
        continue
      }
      return {
        retryOfRunId: rootRunId,
        planning: {
          ...prevPlanning,
          role: binding.role,
        },
      }
    }
    return undefined
  }

  function buildTeamResultContext(payload: Record<string, unknown>): PlanningContext | null {
    const base = payload.planning as PlanningContext | undefined
    if (!base) return null
    const retryOfRunId =
      typeof payload.retryOfRunId === 'string' && payload.retryOfRunId.trim()
        ? payload.retryOfRunId.trim()
        : undefined
    if (retryOfRunId && !base.managerId) {
      return { ...base, retryOfRunId } as PlanningContext
    }
    return base
  }

  function ensureOwnerAccess(ownerId: string, projectId: string): void {
    if (!isOwnerAuthorizedForProject(ownerId, projectId)) {
      throw new RunControlForbiddenError('Owner is not authorized for project')
    }
  }

  function getSnapshot(ownerId = 'local-owner'): RunControlSnapshot {
    const regSnapshot = registryStore.getSnapshot([])
    const allRuns = runStore.listRuns()

    const authorizedProjects = regSnapshot.projects.filter((p) =>
      isOwnerAuthorizedForProject(ownerId, p.id),
    )
    const authorizedProjectIds = new Set(authorizedProjects.map((p) => p.id))
    const visibleRuns = allRuns.filter((r) => authorizedProjectIds.has(r.projectId))

    const projects: ProjectControlStatus[] = authorizedProjects.map((project) => {
      const state = runStore.getProjectControlState(project.id)
      const projectRuns = visibleRuns.filter((r) => r.projectId === project.id)
      const queuedCount = projectRuns.filter((r) => r.state === 'queued').length
      const activeCount = projectRuns.filter((r) => ACTIVE_SLOT_STATES.has(r.state)).length
      const reconcilingCount = projectRuns.filter(
        (r) => r.state === 'reconciling' || r.requiresReconciliation,
      ).length
      const anyZeroCost = state.zeroCostModel || projectRuns.some((r) => r.zeroCostModel)

      return {
        projectId: project.id,
        projectName: project.name,
        autonomyLevel: project.autonomyLevel,
        dispatchState: state.dispatchState,
        budget: makeBudgetUsage({
          spendUsd: state.spendUsd,
          spendCapUsd: project.limits.maxSpendUsd,
          tokensUsed: state.tokensUsed,
          tokenCap: project.limits.maxTokens,
          zeroCostModel: anyZeroCost,
          enforceBudgetLimits,
        }),
        queuedCount,
        activeCount,
        reconcilingCount,
        sequence: state.sequence,
      }
    })

    const profiles: ProfileCapacityView[] = regSnapshot.profiles.map((profile) => {
      // Capacity counts active runs across ALL projects for this profile.
      const profileRuns = allRuns.filter((r) => r.profileId === profile.id)
      const activeRuns = profileRuns.filter((r) => ACTIVE_SLOT_STATES.has(r.state)).length
      const queuedAssignments = profileRuns.filter((r) => r.state === 'queued').length
      return {
        profileId: profile.id,
        name: profile.name,
        activeRuns,
        maxConcurrentRuns: profile.maxConcurrentRuns,
        reservedReviewPercent: profile.reservedReviewPercent,
        queuedAssignments,
        exhausted: activeRuns >= profile.maxConcurrentRuns,
      }
    })

    const activity = runStore
      .listActivityEvents(50)
      .filter((event) => authorizedProjectIds.has(event.projectId))

    return {
      schemaVersion: 2,
      source: 'live',
      snapshotAt: new Date(clock()).toISOString(),
      capabilities: { ...getCapabilities() },
      projects,
      profiles,
      runs: visibleRuns.map((run) => toSupervisedRunView(run, enforceBudgetLimits)),
      activity,
    }
  }

  function dispatch(
    request: DispatchRunRequest,
    ownerId = 'local-owner',
    planning?: PlanningContext,
  ): CommandReceipt {
    const payloadHash = hashRequestPayload({
      ...(planning ? { planning } : {}),
      projectId: request.projectId,
      bindingId: request.bindingId,
      taskLabel: request.taskLabel,
      room: request.room ?? null,
      isReviewTask: Boolean(request.isReviewTask),
      estimatedSpendUsd: request.estimatedSpendUsd ?? 0,
      estimatedTokens: request.estimatedTokens ?? 0,
    })

    const replay = checkInboxIdempotency(request.idempotencyKey, 'dispatch', payloadHash)
    if (replay) {
      return replay
    }

    if (!getCapabilities().runControl || !getCapabilities().canDispatch) {
      throw new RunControlForbiddenError('Run dispatch capability is disabled')
    }

    ensureOwnerAccess(ownerId, request.projectId)

    return runStore.transaction(() => {
      const regSnapshot = registryStore.getSnapshot([])
      const project = regSnapshot.projects.find((p) => p.id === request.projectId)
      if (!project) {
        throw new RunControlNotFoundError(`Project "${request.projectId}" not found`)
      }
      if (project.autonomyLevel < 1) {
        throw new RunControlPolicyError(
          `Project "${project.id}" is at autonomyLevel 0 (Observe); dispatch rejected`,
        )
      }

      const binding = regSnapshot.bindings.find((b) => b.bindingId === request.bindingId)
      if (!binding || binding.projectId !== project.id) {
        throw new RunControlNotFoundError(
          `Binding "${request.bindingId}" not found in project "${project.id}"`,
        )
      }
      if (binding.status !== 'active') {
        throw new RunControlPolicyError(
          `Binding "${binding.bindingId}" is not active (status: ${binding.status})`,
        )
      }
      if (
        binding.isolation.credentialBoundary !== 'isolated' ||
        binding.isolation.workspaceType === 'shared_workspace' ||
        !binding.isolation.verified ||
        !binding.isolation.proof
      ) {
        throw new RunControlPolicyError(
          `Binding "${binding.bindingId}" lacks verified isolated credential boundary`,
        )
      }

      const profile = regSnapshot.profiles.find((p) => p.id === binding.profileId)
      if (!profile) {
        throw new RunControlPolicyError(`Profile "${binding.profileId}" not found`)
      }

      const projectState = runStore.getProjectControlState(project.id)
      if (projectState.dispatchState !== 'active') {
        throw new RunControlPolicyError(
          `Project "${project.id}" dispatches are currently ${projectState.dispatchState}`,
        )
      }

      const estSpend = request.estimatedSpendUsd ?? 0
      const estTokens = request.estimatedTokens ?? 0
      const reservations = runStore.getUnsettledReservations(project.id)

      const projectedSpend = projectState.spendUsd + reservations.reservedSpendUsd + estSpend
      const projectedTokens = projectState.tokensUsed + reservations.reservedTokens + estTokens
      const spendLimitExceeded =
        enforceBudgetLimits &&
        project.limits.maxSpendUsd > 0 &&
        !projectState.zeroCostModel &&
        (projectState.spendUsd >= project.limits.maxSpendUsd ||
          projectedSpend > project.limits.maxSpendUsd)
      const tokenLimitExceeded =
        enforceBudgetLimits &&
        project.limits.maxTokens > 0 &&
        (projectState.tokensUsed >= project.limits.maxTokens ||
          projectedTokens > project.limits.maxTokens)

      if (spendLimitExceeded || tokenLimitExceeded) {
        runStore.appendActivityEvent({
          projectId: project.id,
          kind: 'budget_exhausted',
          actor: 'supervisor',
          runId: null,
          bindingId: binding.bindingId,
          summary: tokenLimitExceeded
            ? `Token budget exhausted for ${project.name}; dispatch rejected.`
            : `Spend budget exhausted for ${project.name}; dispatch rejected.`,
        })
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: project.id,
            idempotencyKey: buildIdempotencyKey('runs', 'dispatch_budget_blocked', request.idempotencyKey),
            actor: { actorId: 'supervisor', actorKind: 'supervisor' },
            correlationId: binding.bindingId,
            source: 'runs',
            action: 'runs.dispatch_blocked',
            eventType: 'cost',
            summary: tokenLimitExceeded
              ? `Token budget exhausted for ${project.name}; dispatch rejected.`
              : `Spend budget exhausted for ${project.name}; dispatch rejected.`,
            result: 'blocked',
            highRisk: false,
            pinnedVersions: buildPinnedVersions({ profile, binding }),
            payload: {
              bindingId: binding.bindingId,
              reason: tokenLimitExceeded ? 'token_budget_exhausted' : 'spend_budget_exhausted',
            },
          })
        }
        throw new RunControlPolicyError(
          tokenLimitExceeded
            ? `Token budget exhausted for project "${project.id}"`
            : `Spend budget exhausted for project "${project.id}"`,
        )
      }

      // Check cross-project profile capacity & reserved review percent.
      const profileRuns = runStore.listRuns({ profileId: profile.id })
      const activeProfileRuns = profileRuns.filter((r) => ACTIVE_SLOT_STATES.has(r.state))
      const activeNonReviewCount = activeProfileRuns.filter((r) => !r.isReviewTask).length
      const reservedReviewSlots = computeReservedReviewSlots(
        profile.maxConcurrentRuns,
        profile.reservedReviewPercent,
      )
      const atTotalCapacity = activeProfileRuns.length >= profile.maxConcurrentRuns
      const blockedByReviewReserve =
        !request.isReviewTask &&
        activeNonReviewCount >= profile.maxConcurrentRuns - reservedReviewSlots

      let blocker: string | null = null
      if (atTotalCapacity) {
        blocker = `Profile at capacity (${activeProfileRuns.length}/${profile.maxConcurrentRuns} active runs)`
      } else if (blockedByReviewReserve) {
        blocker = `Remaining slot reserved for review tasks (${profile.reservedReviewPercent}%)`
      }

      if (planning && blocker) throw new RunControlPolicyError(blocker)
      const retriedTeamWork = planning
        ? undefined
        : resolveRetriedTeamWork(project, binding, request)
      const effectivePlanning = planning ?? retriedTeamWork?.planning
      const bindingSpendCap = Math.min(
        project.limits.maxSpendUsd,
        binding.flavour.maxSpendUsd ?? project.limits.maxSpendUsd,
      )
      const bindingTokenCap = Math.min(
        project.limits.maxTokens,
        binding.flavour.maxTokens ?? project.limits.maxTokens,
      )

      const runId = `run-${randomUUID()}`
      const assignmentId = `asgn-${randomUUID()}`
      const nowIso = new Date(clock()).toISOString()
      const pinnedRevision = planning?.managerId ? regSnapshot.revision : binding.pinnedRevision

      runStore.createAssignmentAndRun({
        assignment: {
          assignmentId,
          projectId: project.id,
          profileId: profile.id,
          bindingId: binding.bindingId,
          taskLabel: request.taskLabel,
          room: request.room ?? null,
          isReviewTask: Boolean(request.isReviewTask),
          estimatedSpendUsd: estSpend,
          estimatedTokens: estTokens,
          pinnedRevision,
          status: 'queued',
          idempotencyKey: request.idempotencyKey,
        },
        run: {
          runId,
          assignmentId,
          projectId: project.id,
          profileId: profile.id,
          bindingId: binding.bindingId,
          damSessionId: null,
          taskLabel: request.taskLabel,
          room: request.room ?? null,
          isReviewTask: Boolean(request.isReviewTask),
          state: 'queued',
          blocker,
          pinnedRevision,
          leaseOwner: null,
          leaseFencingToken: null,
          leaseExpiresAt: null,
          requiresReconciliation: false,
          cancelRequestedAt: null,
          terminalConfirmedAt: null,
          lastToolSummary: null,
          handoffSummary: null,
          spendUsd: 0,
          spendCapUsd: bindingSpendCap,
          tokensUsed: 0,
          tokenCap: bindingTokenCap,
          zeroCostModel: projectState.zeroCostModel,
          startedAt: null,
        },
        reservedSpendUsd: estSpend,
        reservedTokens: estTokens,
        outboxKind: 'submit_run',
        outboxPayload: {
          runtime: options.runtime?.(),
          ...(effectivePlanning?.managerId && estSpend > 0 ? { maxCostUsd: estSpend } : {}),
          ...(effectivePlanning ? { planning: effectivePlanning } : {}),
          ...(retriedTeamWork ? { retryOfRunId: retriedTeamWork.retryOfRunId } : {}),
          runId,
          assignmentId,
          projectId: project.id,
          bindingId: binding.bindingId,
          damAgentId: binding.damAgentId,
          taskLabel: request.taskLabel,
          room: request.room ?? null,
          pinnedRevision,
          idempotencyKey: request.idempotencyKey,
        },
      })

      const event = runStore.appendActivityEvent({
        projectId: project.id,
        kind: blocker ? 'capacity_queued' : 'dispatched',
        actor: 'owner',
        runId,
        bindingId: binding.bindingId,
        summary: blocker
          ? `${profile.name} queued (${blocker}) without blocking other eligible profiles.`
          : sanitizeSummary(`Dispatched "${request.taskLabel}" for ${profile.name}.`),
      })

      if (ledger) {
        ledger.recordLedgerEvent({
          projectId: project.id,
          idempotencyKey: buildIdempotencyKey('runs', 'dispatch', request.idempotencyKey),
          timestamp: nowIso,
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: runId,
          source: 'runs',
          action: 'runs.dispatch',
          eventType: 'assignment',
          summary: event.summary,
          result: 'recorded',
          highRisk: false,
          evidenceRefs: [
            { kind: 'run', id: runId },
            { kind: 'assignment', id: assignmentId },
          ],
          pinnedVersions: buildPinnedVersions({
            profile,
            binding,
            policy: `registry@r${pinnedRevision}`,
          }),
          payload: {
            runId,
            assignmentId,
            bindingId: binding.bindingId,
            profileId: profile.id,
            room: request.room ?? null,
            isReviewTask: Boolean(request.isReviewTask),
            estimatedSpendUsd: estSpend,
            estimatedTokens: estTokens,
            queuedWithBlocker: Boolean(blocker),
          },
        })
      }

      const receipt: CommandReceipt = {
        schemaVersion: 2,
        receiptId: `rcpt-${randomUUID()}`,
        idempotencyKey: request.idempotencyKey,
        accepted: true,
        noOp: false,
        projectId: project.id,
        sequence: event.sequence,
        runId,
        state: 'queued',
        requiresReconciliation: false,
        confirmedAt: nowIso,
        summary: event.summary,
      }

      runStore.saveInboxRecord({
        idempotencyKey: request.idempotencyKey,
        kind: 'dispatch',
        projectId: project.id,
        runId,
        payloadHash,
        receipt,
      })

      return receipt
    })
  }

  async function claimAndExecuteNext(
    workerId: string,
    claimOptions?: { simulateCrashAfterSubmit?: boolean },
  ): Promise<ClaimResult> {
    if (!getCapabilities().runControl || !getCapabilities().canDispatch) {
      return { claimed: false }
    }

    const claimed = runStore.transaction(() => {
      const regSnapshot = registryStore.getSnapshot([])
      const profilesById = new Map(regSnapshot.profiles.map((p) => [p.id, p]))
      const bindingsById = new Map(regSnapshot.bindings.map((b) => [b.bindingId, b]))

      const allRuns = runStore.listRuns()
      const queuedRuns = allRuns
        .filter((r) => r.state === 'queued')
        // Review tasks get priority over non-review tasks; tie-break by FIFO (updatedAt, runId).
        .sort((a, b) => {
          if (a.isReviewTask !== b.isReviewTask) return a.isReviewTask ? -1 : 1
          if (a.updatedAt !== b.updatedAt) return a.updatedAt.localeCompare(b.updatedAt)
          return a.runId.localeCompare(b.runId)
        })

      for (const candidate of queuedRuns) {
        const payload = runStore.getOutboxForRun(candidate.runId, 'submit_run')?.payload
        if (payload?.runtime && payload.runtime !== options.runtime?.()) continue
        const context = payload?.planning as PlanningContext | undefined
        if (context?.managerId && !options.allowManagerClaim?.(candidate.projectId,candidate.runId,context)) continue
        const projectState = runStore.getProjectControlState(candidate.projectId)
        if (projectState.dispatchState !== 'active') continue

        const profile = profilesById.get(candidate.profileId)
        const binding = bindingsById.get(candidate.bindingId)
        if (!profile || !binding || binding.status !== 'active') continue

        const activeProfileRuns = allRuns.filter(
          (r) => r.profileId === profile.id && ACTIVE_SLOT_STATES.has(r.state),
        )
        if (activeProfileRuns.length >= profile.maxConcurrentRuns) continue

        const activeNonReviewCount = activeProfileRuns.filter((r) => !r.isReviewTask).length
        const reservedReviewSlots = computeReservedReviewSlots(
          profile.maxConcurrentRuns,
          profile.reservedReviewPercent,
        )
        if (
          !candidate.isReviewTask &&
          activeNonReviewCount >= profile.maxConcurrentRuns - reservedReviewSlots
        ) {
          continue
        }

        const nowMs = clock()
        const nowIso = new Date(nowMs).toISOString()
        const expiresIso = new Date(nowMs + leaseTtlMs).toISOString()
        const nextToken = (candidate.leaseFencingToken ?? 0) + 1

        const updatedRun = runStore.updateRun(candidate.runId, {
          state: 'running',
          blocker: null,
          leaseOwner: workerId,
          leaseFencingToken: nextToken,
          leaseExpiresAt: expiresIso,
          startedAt: candidate.startedAt ?? nowIso,
        })

        const outbox = runStore.getOutboxForRun(candidate.runId, 'submit_run')
        if (outbox) {
          runStore.upsertOutbox({
            outboxId: outbox.outboxId,
            runId: candidate.runId,
            projectId: candidate.projectId,
            kind: outbox.kind,
            status: 'in_flight',
            leaseFencingToken: nextToken,
            attempts: outbox.attempts + 1,
            payload: outbox.payload,
          })
        }

        return {
          run: updatedRun,
          damAgentId: binding.damAgentId,
          profile,
          binding,
          outboxId: outbox?.outboxId ?? null,
          outboxPayload: outbox?.payload ?? {},
          outboxAttempts: (outbox?.attempts ?? 0) + 1,
          leaseFencingToken: nextToken,
        }
      }

      return null
    })

    if (!claimed) {
      return { claimed: false }
    }

    let submitResult: Awaited<ReturnType<RunProviderAdapter['submit']>>
    let injectedContext: InjectedContextSummary | undefined
    try {
      const rawMemoryContext = options.getMemoryContext?.({
        projectId: claimed.run.projectId,
        bindingId: claimed.run.bindingId,
      })
      const memoryContext =
        rawMemoryContext &&
        (rawMemoryContext.projectMemory.length > 0 ||
          rawMemoryContext.agentPrivateNotes.length > 0)
          ? rawMemoryContext
          : undefined
      const agentContext = buildProviderAgentContext(claimed.profile, claimed.binding)
      if (agentContext) {
        injectedContext = buildInjectedContextSummary(agentContext, memoryContext)
      }
      submitResult = await provider.submit({
        ...(typeof claimed.outboxPayload.maxCostUsd === 'number'
          ? { maxCostUsd: claimed.outboxPayload.maxCostUsd }
          : {}),
        ...(claimed.outboxPayload.planning
          ? { planning: claimed.outboxPayload.planning as PlanningContext }
          : {}),
        ...(memoryContext ? { memoryContext } : {}),
        ...(agentContext ? { agentContext } : {}),
        runId: claimed.run.runId,
        assignmentId: claimed.run.assignmentId,
        projectId: claimed.run.projectId,
        bindingId: claimed.run.bindingId,
        damAgentId: claimed.damAgentId,
        taskLabel: claimed.run.taskLabel,
        room: claimed.run.room,
        pinnedRevision: claimed.run.pinnedRevision,
        leaseFencingToken: claimed.leaseFencingToken,
        idempotencyKey:
          typeof claimed.outboxPayload.idempotencyKey === 'string'
            ? claimed.outboxPayload.idempotencyKey
            : claimed.run.runId,
      })
    } catch (err) {
      const isTimeout = err instanceof DamAdapterError && err.code === 'timeout'
      const rawMessage =
        err instanceof Error ? err.message : 'Provider run submission failed'
      const summary = sanitizeSummary(rawMessage, 160)

      const handled = runStore.transaction(() => {
        const current = runStore.getRun(claimed.run.runId)
        if (!current) {
          throw new RunControlNotFoundError(`Run "${claimed.run.runId}" not found`)
        }
        if (current.leaseFencingToken !== claimed.leaseFencingToken) {
          throw new RunControlConflictError('Stale lease fencing token rejected')
        }
        const projectState = runStore.getProjectControlState(current.projectId)
        if (projectState.dispatchState === 'frozen') {
          throw new RunControlPolicyError('Project is frozen; worker write rejected')
        }

        if (isTimeout) {
          const blocker = sanitizeSummary(
            summary
              ? `Provider submission timed out; outcome unknown, reconciling before retry. (${summary})`
              : 'Provider submission timed out; outcome unknown, reconciling before retry.',
            200,
          )
          const parked = runStore.updateRun(current.runId, {
            state: 'reconciling',
            requiresReconciliation: true,
            blocker,
          })

          if (claimed.outboxId) {
            runStore.upsertOutbox({
              outboxId: claimed.outboxId,
              runId: current.runId,
              projectId: current.projectId,
              kind: 'submit_run',
              status: 'reconciling',
              leaseFencingToken: claimed.leaseFencingToken,
              attempts: claimed.outboxAttempts,
              payload: claimed.outboxPayload,
            })
          }

          runStore.appendActivityEvent({
            projectId: current.projectId,
            kind: 'reconciling',
            actor: 'supervisor',
            runId: current.runId,
            bindingId: current.bindingId,
            summary: blocker,
          })

          if (ledger) {
            ledger.recordLedgerEvent({
              projectId: current.projectId,
              idempotencyKey: buildIdempotencyKey('runs', 'submit_timeout', current.runId, claimed.outboxAttempts),
              actor: { actorId: 'supervisor', actorKind: 'supervisor' },
              correlationId: current.runId,
              source: 'runs',
              action: 'runs.submit_timeout',
              eventType: 'retry',
              summary: blocker,
              result: 'unknown',
              highRisk: false,
              gap: {
                code: 'provider_unavailable',
                field: 'providerResult',
                message: 'Provider submission timed out; outcome remains unknown until reconciled.',
              },
              evidenceRefs: [{ kind: 'run', id: current.runId }],
              payload: {
                runId: current.runId,
                bindingId: current.bindingId,
                state: 'reconciling',
                attempts: claimed.outboxAttempts,
              },
            })
          }

          return parked
        }

        const blocker = summary || 'Provider run submission failed'
        runStore.settleReservation(current.runId)

        if (claimed.outboxId) {
          runStore.upsertOutbox({
            outboxId: claimed.outboxId,
            runId: current.runId,
            projectId: current.projectId,
            kind: 'submit_run',
            status: 'failed',
            leaseFencingToken: claimed.leaseFencingToken,
            attempts: claimed.outboxAttempts,
            payload: claimed.outboxPayload,
          })
        }

        const failedRun = runStore.updateRun(current.runId, {
          state: 'failed',
          blocker,
          requiresReconciliation: false,
          terminalConfirmedAt: new Date(clock()).toISOString(),
        })

        runStore.appendActivityEvent({
          projectId: current.projectId,
          kind: 'failed',
          actor: 'supervisor',
          runId: current.runId,
          bindingId: current.bindingId,
          summary: blocker,
        })

        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: current.projectId,
            idempotencyKey: buildIdempotencyKey('runs', 'submit_failed', current.runId, claimed.outboxAttempts),
            actor: { actorId: 'supervisor', actorKind: 'supervisor' },
            correlationId: current.runId,
            source: 'runs',
            action: 'runs.submit_failed',
            eventType: 'outcome',
            summary: blocker,
            result: 'failed',
            highRisk: false,
            evidenceRefs: [{ kind: 'run', id: current.runId }],
            payload: {
              runId: current.runId,
              bindingId: current.bindingId,
              state: 'failed',
              attempts: claimed.outboxAttempts,
            },
          })
        }

        return failedRun
      })

      if (isTimeout) {
        logWarn(
          'run_submit_timeout',
          {
            runId: handled.runId,
            projectId: handled.projectId,
            bindingId: handled.bindingId,
            blocker: handled.blocker ?? undefined,
          },
          clock,
        )
      } else {
        logError(
          'run_submit_failed',
          {
            runId: handled.runId,
            projectId: handled.projectId,
            bindingId: handled.bindingId,
            blocker: handled.blocker ?? undefined,
          },
          clock,
        )
      }

      return {
        claimed: true,
        run: handled,
        leaseFencingToken: claimed.leaseFencingToken,
      }
    }

    // Simulate worker crash after provider acceptance and before saving receipt.
    if (claimOptions?.simulateCrashAfterSubmit) {
      return {
        claimed: true,
        run: claimed.run,
        leaseFencingToken: claimed.leaseFencingToken,
        simulatedCrash: true,
      }
    }

    const finalized = runStore.transaction(() => {
      const current = runStore.getRun(claimed.run.runId)
      if (!current) {
        throw new RunControlNotFoundError(`Run "${claimed.run.runId}" not found`)
      }
      if (current.leaseFencingToken !== claimed.leaseFencingToken) {
        throw new RunControlConflictError('Stale lease fencing token rejected')
      }

      const projectState = runStore.getProjectControlState(current.projectId)
      if (projectState.dispatchState === 'frozen') {
        throw new RunControlPolicyError('Project is frozen; worker write rejected')
      }

      if (claimed.outboxId) {
        runStore.upsertOutbox({
          outboxId: claimed.outboxId,
          runId: current.runId,
          projectId: current.projectId,
          kind: 'submit_run',
          status: submitResult.accepted ? 'acknowledged' : 'failed',
          leaseFencingToken: claimed.leaseFencingToken,
          attempts: claimed.outboxAttempts,
          payload: claimed.outboxPayload,
        })
      }

      if (!submitResult.accepted) {
        runStore.settleReservation(current.runId)
        return runStore.updateRun(current.runId, {
          state: 'failed',
          blocker: 'Provider rejected run submission.',
          terminalConfirmedAt: new Date(clock()).toISOString(),
        })
      }

      const updated = runStore.updateRun(current.runId, {
        damSessionId: submitResult.damSessionId,
        lastToolSummary: submitResult.summary
          ? sanitizeSummary(submitResult.summary, 160)
          : 'Submitted to provider',
        requiresReconciliation: false,
      })

      if (injectedContext) {
        const existingOutput = runStore.getRunOutput(current.runId)
        const existingSummary = safeParseJsonObject(existingOutput?.inputSummaryJson) ?? {}
        runStore.upsertRunOutput({
          runId: current.runId,
          finalText: existingOutput?.finalText ?? '',
          outputTruncated: existingOutput?.outputTruncated ?? false,
          inputSummaryJson: JSON.stringify({
            ...existingSummary,
            injectedContext,
          }),
        })
      }

      if (submitResult.usage) {
        runStore.recordUsage({
          runId: current.runId,
          projectId: current.projectId,
          spendUsd: submitResult.usage.costMicros / 1_000_000,
          tokensUsed: submitResult.usage.tokensUsed,
          zeroCostModel: submitResult.usage.zeroCostModel,
        })
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: current.projectId,
            idempotencyKey: buildIdempotencyKey('runs', 'submit_usage', current.runId, claimed.outboxAttempts),
            actor: { actorId: 'supervisor', actorKind: 'supervisor' },
            correlationId: current.runId,
            source: 'runs',
            action: 'runs.usage_recorded',
            eventType: 'cost',
            summary: `Recorded provider usage for run ${current.runId}.`,
            result: 'recorded',
            highRisk: false,
            evidenceRefs: [{ kind: 'run', id: current.runId }],
            payload: {
              runId: current.runId,
              spendUsd: submitResult.usage.costMicros / 1_000_000,
              tokensUsed: submitResult.usage.tokensUsed,
              zeroCostModel: submitResult.usage.zeroCostModel,
            },
          })
        }
      }

      return runStore.getRun(updated.runId) ?? updated
    })

    return {
      claimed: true,
      run: finalized,
      leaseFencingToken: claimed.leaseFencingToken,
    }
  }

  function recoverOrphanedWork(): RunRecord[] {
    return runStore.transaction(() => {
      const nowMs = clock()
      const recovered: RunRecord[] = []
      const activeRuns = runStore.listRuns({ states: ['running'] })
      let existingInboxIds: Set<string> | null = null
      let projectNamesById: Map<string, string> | null = null

      for (const run of activeRuns) {
        const outbox = runStore.getOutboxForRun(run.runId, 'submit_run')
        const leaseExpired =
          run.leaseExpiresAt !== null && Date.parse(run.leaseExpiresAt) <= nowMs
        const unacknowledged = outbox?.status === 'in_flight'

        if (!leaseExpired && !unacknowledged) continue
        if (!leaseExpired) continue

        // Never submit a duplicate: park in reconciling until provider state is checked.
        const parked = runStore.updateRun(run.runId, {
          state: 'reconciling',
          requiresReconciliation: true,
          blocker:
            'Provider submission outcome unknown after worker restart; reconciling before retry.',
        })

        if (outbox) {
          runStore.upsertOutbox({
            outboxId: outbox.outboxId,
            runId: run.runId,
            projectId: run.projectId,
            kind: outbox.kind,
            status: 'reconciling',
            leaseFencingToken: run.leaseFencingToken,
            attempts: outbox.attempts,
            payload: outbox.payload,
          })
        }

        runStore.appendActivityEvent({
          projectId: run.projectId,
          kind: 'reconciling',
          actor: 'supervisor',
          runId: run.runId,
          bindingId: run.bindingId,
          summary:
            'Worker restarted after submit; parked for reconciliation without duplicate dispatch.',
        })

        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: run.projectId,
            idempotencyKey: buildIdempotencyKey('runs', 'recover_orphaned', run.runId, run.leaseFencingToken ?? 0),
            actor: { actorId: 'supervisor', actorKind: 'supervisor' },
            correlationId: run.runId,
            source: 'runs',
            action: 'runs.recover_orphaned',
            eventType: 'retry',
            summary: 'Worker restarted after submit; outcome unknown and parked for reconciliation without duplicate dispatch.',
            result: 'unknown',
            highRisk: false,
            gap: {
              code: 'unknown',
              field: 'providerResult',
              message: 'Provider outcome unknown after worker restart; awaiting reconciliation.',
            },
            evidenceRefs: [{ kind: 'run', id: run.runId }],
            payload: {
              runId: run.runId,
              bindingId: run.bindingId,
              state: 'reconciling',
            },
          })
        }

        if (inboxStore) {
          if (!existingInboxIds) {
            existingInboxIds = new Set(inboxStore.listInboxRequests().map((r) => r.id))
          }
          if (!projectNamesById) {
            projectNamesById = new Map(
              registryStore.getSnapshot([]).projects.map((p) => [p.id, p.name]),
            )
          }
          const requestId = `req-reconcile-${run.runId}`
          const dedupeKey = `run-reconcile:${run.runId}`
          if (!existingInboxIds.has(requestId)) {
            const nowIso = new Date(nowMs).toISOString()
            const projectName = projectNamesById.get(run.projectId) ?? run.projectId
            const safeTask = sanitizeSummary(run.taskLabel, 96)
            const request: OwnerInboxRequest = {
              id: requestId,
              projectId: run.projectId,
              projectName,
              priority: 'high',
              riskCategory: 'irreversible',
              status: 'waiting_owner',
              isOwnerActionRequired: true,
              title: `Run lease expired — reconciliation needed: ${safeTask}`,
              whatIsBlocked: `Run ${run.runId} (${run.bindingId}) lost its worker lease before confirmation and is parked in reconciling so no duplicate submit occurs.`,
              whatWasTried: [
                'Automatic recovery parked the run in reconciling instead of re-dispatching.',
                run.damSessionId
                  ? `Recorded DAM session ID: ${run.damSessionId}.`
                  : 'No DAM session ID was recorded before the lease expired.',
              ],
              parallelWorkContinuing: [
                'Unrelated runs and projects continue normally.',
              ],
              exactDecision: `Reconcile "${sanitizeSummary(run.taskLabel, 120)}" against the provider before retrying or cancelling.`,
              options: [
                {
                  id: 'reconcile',
                  label: 'Reconcile with provider',
                  consequence:
                    'Query provider state for this run and update status without submitting a duplicate.',
                  requiresOwnerAuth: true,
                },
                {
                  id: 'cancel',
                  label: 'Cancel run',
                  consequence:
                    'Request cancellation and free the concurrency slot once confirmed.',
                  requiresOwnerAuth: true,
                },
              ],
              effortEstimate: '2 min',
              deadlineAt: new Date(nowMs + 24 * 3_600_000).toISOString(),
              expired: false,
              preAuthorizedReversibleFallback: null,
              fallbackOwner: null,
              revisitAt: null,
              secureProviderUrl: null,
              verification: {
                kind: 'provider_status',
                description:
                  'Provider reconciliation must confirm current run state before retry.',
                lastCheckedAt: null,
                passed: null,
                failureReason: null,
              },
              linkedRunIds: [run.runId],
              escalated: false,
              createdAt: nowIso,
              updatedAt: nowIso,
            }
            inboxStore.upsertInboxRequest(request, dedupeKey)
            existingInboxIds.add(requestId)
          }
        }

        recovered.push(parked)
      }

      return recovered
    })
  }

  function recordWorkerProgress(
    runId: string,
    leaseFencingToken: number,
    update: {
      state?: 'running' | 'waiting' | 'blocked' | 'completed' | 'failed'
      lastToolSummary?: string | null
      blocker?: string | null
      costMicros?: number
      tokensUsed?: number
      zeroCostModel?: boolean
      finalText?: string | null
    },
  ): RunRecord {
    return runStore.transaction(() => {
      const run = runStore.getRun(runId)
      if (!run) {
        throw new RunControlNotFoundError(`Run "${runId}" not found`)
      }
      if (
        run.leaseFencingToken === null ||
        run.leaseFencingToken !== leaseFencingToken
      ) {
        throw new RunControlConflictError('Stale lease fencing token rejected')
      }
      if (run.leaseExpiresAt !== null && Date.parse(run.leaseExpiresAt) <= clock()) {
        throw new RunControlConflictError('Expired lease cannot commit worker writes')
      }
      const projectState = runStore.getProjectControlState(run.projectId)
      if (projectState.dispatchState === 'frozen') {
        throw new RunControlPolicyError('Project is frozen; worker writes rejected')
      }

      const nextState = update.state ?? run.state
      const isTerminal = TERMINAL_STATES.has(nextState)
      const nowIso = new Date(clock()).toISOString()

      runStore.updateRun(runId, {
        state: nextState,
        lastToolSummary:
          update.lastToolSummary !== undefined
            ? update.lastToolSummary
              ? sanitizeSummary(update.lastToolSummary, 160)
              : null
            : run.lastToolSummary,
        blocker:
          update.blocker !== undefined
            ? update.blocker
              ? sanitizeSummary(update.blocker, 200)
              : null
            : run.blocker,
        terminalConfirmedAt: isTerminal ? nowIso : run.terminalConfirmedAt,
        requiresReconciliation: isTerminal ? false : run.requiresReconciliation,
      })

      if (update.costMicros !== undefined || update.tokensUsed !== undefined) {
        runStore.recordUsage({
          runId,
          projectId: run.projectId,
          spendUsd:
            update.costMicros !== undefined ? update.costMicros / 1_000_000 : run.spendUsd,
          tokensUsed: update.tokensUsed ?? run.tokensUsed,
          zeroCostModel: update.zeroCostModel ?? run.zeroCostModel,
        })
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: run.projectId,
            idempotencyKey: buildIdempotencyKey(
              'runs',
              'usage_updated',
              runId,
              leaseFencingToken,
              update.costMicros ?? '',
              update.tokensUsed ?? '',
            ),
            timestamp: nowIso,
            actor: { actorId: 'supervisor', actorKind: 'supervisor' },
            correlationId: runId,
            source: 'runs',
            action: 'runs.usage_updated',
            eventType: 'cost',
            summary: `Updated usage metrics for run ${runId}.`,
            result: 'recorded',
            highRisk: false,
            evidenceRefs: [{ kind: 'run', id: runId }],
            payload: {
              runId,
              spendUsd:
                update.costMicros !== undefined ? update.costMicros / 1_000_000 : run.spendUsd,
              tokensUsed: update.tokensUsed ?? run.tokensUsed,
              zeroCostModel: update.zeroCostModel ?? run.zeroCostModel,
            },
          })
        }
      }

      if (update.finalText) {
        persistRunFinalText(runId, update.finalText)
      }

      if (isTerminal) {
        runStore.settleReservation(runId)
        runStore.appendActivityEvent({
          projectId: run.projectId,
          kind: nextState === 'completed' ? 'completed' : 'failed',
          actor: 'supervisor',
          runId,
          bindingId: run.bindingId,
          summary: `Run ${nextState}.`,
        })
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: run.projectId,
            idempotencyKey: buildIdempotencyKey('runs', 'terminal', runId, nextState),
            timestamp: nowIso,
            actor: { actorId: 'supervisor', actorKind: 'supervisor' },
            correlationId: runId,
            source: 'runs',
            action: `runs.${nextState}`,
            eventType: 'outcome',
            summary: `Run ${runId} reached terminal state: ${nextState}.`,
            result: nextState === 'completed' ? 'succeeded' : 'failed',
            highRisk: false,
            evidenceRefs: [{ kind: 'run', id: runId }],
            payload: {
              runId,
              bindingId: run.bindingId,
              state: nextState,
              spendUsd:
                update.costMicros !== undefined ? update.costMicros / 1_000_000 : run.spendUsd,
              tokensUsed: update.tokensUsed ?? run.tokensUsed,
            },
          })
        }
      }

      return runStore.getRun(runId)!
    })
  }

  function executeProjectCommand(
    projectId: string,
    request: ProjectControlCommandRequest,
    ownerId = 'local-owner',
  ): CommandReceipt {
    const payloadHash = hashRequestPayload({
      projectId,
      command: request.command,
      reason: request.reason,
      confirmed: Boolean(request.confirmed),
    })

    const replay = checkInboxIdempotency(
      request.idempotencyKey,
      `project_command:${request.command}`,
      payloadHash,
    )
    if (replay) {
      return replay
    }

    if (!getCapabilities().runControl) {
      throw new RunControlForbiddenError('Run control capability is disabled')
    }
    if (
      (request.command === 'pause' || request.command === 'resume') &&
      !getCapabilities().canPause
    ) {
      throw new RunControlForbiddenError('Pause/resume capability is disabled')
    }
    if (
      (request.command === 'freeze' || request.command === 'unfreeze') &&
      !getCapabilities().canFreeze
    ) {
      throw new RunControlForbiddenError('Freeze/unfreeze capability is disabled')
    }

    ensureOwnerAccess(ownerId, projectId)

    return runStore.transaction(() => {
      const regSnapshot = registryStore.getSnapshot([])
      const project = regSnapshot.projects.find((p) => p.id === projectId)
      if (!project) {
        throw new RunControlNotFoundError(`Project "${projectId}" not found`)
      }
      if (project.autonomyLevel < 1) {
        throw new RunControlPolicyError(
          `Project "${project.id}" is at autonomyLevel 0 (Observe); control command rejected`,
        )
      }
      if (request.command === 'freeze' && request.confirmed !== true) {
        throw new RunControlPolicyError('Freeze command requires confirmed: true')
      }

      const nowIso = new Date(clock()).toISOString()
      const projectRuns = runStore.listRuns({ projectId })
      let nextDispatchState: 'active' | 'paused' | 'frozen'
      let eventKind: 'paused' | 'resumed' | 'frozen' | 'unfrozen'
      let summary: string

      if (request.command === 'pause') {
        nextDispatchState = 'paused'
        eventKind = 'paused'
        summary = `Owner paused new ${project.name} dispatches; existing active runs continue visibly.`
      } else if (request.command === 'resume') {
        nextDispatchState = 'active'
        eventKind = 'resumed'
        summary = `Owner resumed ${project.name} dispatches.`
      } else if (request.command === 'freeze') {
        nextDispatchState = 'frozen'
        eventKind = 'frozen'
        summary = `Owner froze ${project.name}; new dispatches and writes halted pending reconciliation.`
      } else {
        nextDispatchState = 'active'
        eventKind = 'unfrozen'
        summary = `Owner unfroze ${project.name}; eligible queued runs restored.`
      }

      if (ledger) {
        const isHighRiskCmd = request.command === 'freeze' || request.command === 'unfreeze'
        ledger.recordLedgerEvent({
          projectId,
          idempotencyKey: buildIdempotencyKey('runs', `project_${request.command}`, request.idempotencyKey),
          timestamp: nowIso,
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: projectId,
          source: 'runs',
          action: `runs.project_${request.command}`,
          eventType: 'human_intervention',
          summary,
          statedRationale: request.reason,
          result: 'succeeded',
          highRisk: isHighRiskCmd,
          payload: {
            command: request.command,
            dispatchState: nextDispatchState,
            confirmed: Boolean(request.confirmed),
          },
        })
      }

      if (request.command === 'pause') {
        // Pause stops new dispatches while keeping existing running runs active & visible.
        for (const run of projectRuns) {
          if (run.state === 'queued') {
            runStore.updateRun(run.runId, {
              state: 'paused',
              blocker: 'Project dispatches paused by owner',
            })
          }
        }
      } else if (request.command === 'resume') {
        for (const run of projectRuns) {
          if (run.state === 'paused') {
            runStore.updateRun(run.runId, {
              state: 'queued',
              blocker: null,
            })
          }
        }
      } else if (request.command === 'freeze') {
        for (const run of projectRuns) {
          if (run.state === 'queued') {
            runStore.updateRun(run.runId, {
              state: 'paused',
              blocker: 'Project frozen by owner',
            })
          } else if (run.state === 'running') {
            runStore.updateRun(run.runId, {
              state: 'reconciling',
              requiresReconciliation: true,
              blocker: 'Project frozen; reconciling in-flight run before resuming writes.',
            })
          }
        }
      } else {
        for (const run of projectRuns) {
          if (run.state === 'paused') {
            runStore.updateRun(run.runId, {
              state: 'queued',
              blocker: null,
            })
          }
        }
      }

      runStore.setProjectDispatchState(projectId, nextDispatchState)
      const event = runStore.appendActivityEvent({
        projectId,
        kind: eventKind,
        actor: 'owner',
        runId: null,
        bindingId: null,
        summary,
      })

      const receipt: CommandReceipt = {
        schemaVersion: 2,
        receiptId: `rcpt-${randomUUID()}`,
        idempotencyKey: request.idempotencyKey,
        accepted: true,
        noOp: false,
        projectId,
        sequence: event.sequence,
        runId: null,
        state: nextDispatchState,
        requiresReconciliation: projectRuns.some((r) => r.state === 'running') &&
          request.command === 'freeze',
        confirmedAt: nowIso,
        summary,
      }

      runStore.saveInboxRecord({
        idempotencyKey: request.idempotencyKey,
        kind: `project_command:${request.command}`,
        projectId,
        runId: null,
        payloadHash,
        receipt,
      })

      return receipt
    })
  }

  async function executeRunCommand(
    runId: string,
    request: RunCommandRequest,
    ownerId = 'local-owner',
  ): Promise<CommandReceipt> {
    const payloadHash = hashRequestPayload({
      runId,
      command: request.command,
      reason: request.reason,
      confirmed: Boolean(request.confirmed),
    })

    const replay = checkInboxIdempotency(
      request.idempotencyKey,
      `run_command:${request.command}`,
      payloadHash,
    )
    if (replay) {
      return replay
    }

    if (!getCapabilities().runControl) {
      throw new RunControlForbiddenError('Run control capability is disabled')
    }
    if (request.command === 'cancel' && !getCapabilities().canCancel) {
      throw new RunControlForbiddenError('Cancel capability is disabled')
    }

    const existing = runStore.getRun(runId)
    if (!existing) {
      throw new RunControlNotFoundError(`Run "${runId}" not found`)
    }
    ensureOwnerAccess(ownerId, existing.projectId)

    const regSnapshot = registryStore.getSnapshot([])
    const project = regSnapshot.projects.find((p) => p.id === existing.projectId)
    if (!project || project.autonomyLevel < 1) {
      throw new RunControlPolicyError(
        `Project "${existing.projectId}" is at autonomyLevel 0 (Observe); command rejected`,
      )
    }

    if (request.command === 'cancel') {
      if (existing.state === 'queued' && request.confirmed === true &&
          (runStore.getOutboxForRun(runId, 'submit_run')?.payload.planning as PlanningContext | undefined)?.managerId) {
        return runStore.transaction(() => {
          const now = new Date(clock()).toISOString()
          if (ledger) {
            ledger.recordLedgerEvent({
              projectId: existing.projectId,
              idempotencyKey: buildIdempotencyKey('runs', 'cancel_queued', request.idempotencyKey),
              timestamp: now,
              actor: { actorId: ownerId, actorKind: 'owner' },
              correlationId: runId,
              source: 'runs',
              action: 'runs.cancel',
              eventType: 'human_intervention',
              summary: 'Cancelled queued run before submission.',
              statedRationale: request.reason,
              result: 'succeeded',
              highRisk: true,
              evidenceRefs: [{ kind: 'run', id: runId }],
              payload: { runId, state: 'cancelled', beforeSubmission: true },
            })
          }
          runStore.updateRun(runId, { state: 'cancelled', terminalConfirmedAt: now, cancelRequestedAt: now })
          runStore.settleReservation(runId)
          const outbox = runStore.getOutboxForRun(runId, 'submit_run')!
          runStore.upsertOutbox({ ...outbox, status: 'failed' })
          const event = runStore.appendActivityEvent({
            projectId: existing.projectId,
            kind: 'cancelled',
            actor: 'owner',
            runId,
            bindingId: existing.bindingId,
            summary: 'Cancelled before submission.',
          })
          const receipt: CommandReceipt = {
            schemaVersion: 2,
            receiptId: 'rcpt-' + randomUUID(),
            idempotencyKey: request.idempotencyKey,
            accepted: true,
            noOp: false,
            projectId: existing.projectId,
            runId,
            state: 'cancelled',
            sequence: event.sequence,
            requiresReconciliation: false,
            confirmedAt: now,
            summary: event.summary,
          }
          runStore.saveInboxRecord({
            idempotencyKey: request.idempotencyKey,
            kind: 'run_command:cancel',
            projectId: existing.projectId,
            runId,
            payloadHash,
            receipt,
          })
          return receipt
        })
      }
      if (request.confirmed !== true) {
        throw new RunControlPolicyError('Cancel command requires confirmed: true')
      }

      const nowIso = new Date(clock()).toISOString()
      runStore.transaction(() => {
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: existing.projectId,
            idempotencyKey: buildIdempotencyKey('runs', 'cancel_requested', request.idempotencyKey),
            timestamp: nowIso,
            actor: { actorId: ownerId, actorKind: 'owner' },
            correlationId: runId,
            source: 'runs',
            action: 'runs.cancel_requested',
            eventType: 'human_intervention',
            summary: 'Cancellation requested; provider confirmation still pending.',
            statedRationale: request.reason,
            result: 'recorded',
            highRisk: true,
            evidenceRefs: [{ kind: 'run', id: runId }],
            payload: { runId, state: 'cancel_requested' },
          })
        }
        runStore.updateRun(runId, {
          state: 'cancel_requested',
          cancelRequestedAt: existing.cancelRequestedAt ?? nowIso,
          terminalConfirmedAt: null,
          blocker: 'Cancellation requested; awaiting provider confirmation of terminal state.',
        })
        runStore.appendActivityEvent({
          projectId: existing.projectId,
          kind: 'cancel_requested',
          actor: 'owner',
          runId,
          bindingId: existing.bindingId,
          summary: 'Cancellation requested; provider confirmation still pending.',
        })
      })

      let cancelResult: Awaited<ReturnType<RunProviderAdapter['cancel']>> | null = null
      try {
        cancelResult = await provider.cancel({
          runId,
          projectId: existing.projectId,
          bindingId: existing.bindingId,
          damSessionId: existing.damSessionId,
          leaseFencingToken: existing.leaseFencingToken,
          reason: request.reason,
        })
      } catch {
        cancelResult = { confirmed: false, timedOut: true }
      }

      return runStore.transaction(() => {
        const current = runStore.getRun(runId)!
        const confirmedAt = cancelResult?.confirmedAt ?? new Date(clock()).toISOString()

        if (cancelResult?.confirmed && cancelResult.terminalState) {
          const updated = runStore.updateRun(runId, {
            state: cancelResult.terminalState,
            blocker: null,
            requiresReconciliation: false,
            terminalConfirmedAt: confirmedAt,
          })
          runStore.settleReservation(runId)
          const event = runStore.appendActivityEvent({
            projectId: current.projectId,
            kind: cancelResult.terminalState,
            actor: 'supervisor',
            runId,
            bindingId: current.bindingId,
            summary: sanitizeSummary(
              cancelResult.summary ?? `Provider confirmed terminal state: ${cancelResult.terminalState}.`,
            ),
          })
          if (ledger) {
            ledger.recordLedgerEvent({
              projectId: current.projectId,
              idempotencyKey: buildIdempotencyKey('runs', 'cancel_confirmed', request.idempotencyKey),
              timestamp: confirmedAt,
              actor: { actorId: 'supervisor', actorKind: 'supervisor' },
              correlationId: runId,
              source: 'runs',
              action: 'runs.cancel_confirmed',
              eventType: 'outcome',
              summary: event.summary,
              result: 'succeeded',
              highRisk: false,
              evidenceRefs: [{ kind: 'run', id: runId }],
              payload: { runId, state: updated.state },
            })
          }
          const receipt: CommandReceipt = {
            schemaVersion: 2,
            receiptId: `rcpt-${randomUUID()}`,
            idempotencyKey: request.idempotencyKey,
            accepted: true,
            noOp: false,
            projectId: current.projectId,
            sequence: event.sequence,
            runId,
            state: updated.state,
            requiresReconciliation: false,
            confirmedAt,
            summary: event.summary,
          }
          runStore.saveInboxRecord({
            idempotencyKey: request.idempotencyKey,
            kind: `run_command:${request.command}`,
            projectId: current.projectId,
            runId,
            payloadHash,
            receipt,
          })
          return receipt
        }

        // Timed out or unconfirmed: keep cancel_requested with terminalConfirmedAt: null.
        const updated = runStore.updateRun(runId, {
          state: 'cancel_requested',
          terminalConfirmedAt: null,
          blocker: 'Cancel request timed out; awaiting provider confirmation of terminal state.',
        })
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: current.projectId,
            idempotencyKey: buildIdempotencyKey('runs', 'cancel_unconfirmed', request.idempotencyKey),
            actor: { actorId: 'supervisor', actorKind: 'supervisor' },
            correlationId: runId,
            source: 'runs',
            action: 'runs.cancel_unconfirmed',
            eventType: 'outcome',
            summary: 'Cancel request timed out; provider outcome remains unknown pending confirmation.',
            result: 'unknown',
            highRisk: false,
            gap: {
              code: 'provider_unavailable',
              field: 'cancelConfirmation',
              message: 'Cancel confirmation timed out; terminal state remains unknown.',
            },
            evidenceRefs: [{ kind: 'run', id: runId }],
            payload: { runId, state: updated.state },
          })
        }
        const projectState = runStore.getProjectControlState(current.projectId)
        const receipt: CommandReceipt = {
          schemaVersion: 2,
          receiptId: `rcpt-${randomUUID()}`,
          idempotencyKey: request.idempotencyKey,
          accepted: true,
          noOp: false,
          projectId: current.projectId,
          sequence: projectState.sequence,
          runId,
          state: updated.state,
          requiresReconciliation: updated.requiresReconciliation,
          confirmedAt: new Date(clock()).toISOString(),
          summary: 'Cancel request timed out; awaiting provider confirmation of terminal state.',
        }
        runStore.saveInboxRecord({
          idempotencyKey: request.idempotencyKey,
          kind: `run_command:${request.command}`,
          projectId: current.projectId,
          runId,
          payloadHash,
          receipt,
        })
        return receipt
      })
    }

    // Reconcile command
    const reconcileResult = await provider.reconcile({
      runId,
      assignmentId: existing.assignmentId,
      projectId: existing.projectId,
      bindingId: existing.bindingId,
      damSessionId: existing.damSessionId,
    })

    return runStore.transaction(() => {
      const current = runStore.getRun(runId)!
      const nowIso = new Date(clock()).toISOString()

      if (reconcileResult.usage) {
        runStore.recordUsage({
          runId,
          projectId: current.projectId,
          spendUsd: reconcileResult.usage.costMicros / 1_000_000,
          tokensUsed: reconcileResult.usage.tokensUsed,
          zeroCostModel: reconcileResult.usage.zeroCostModel,
        })
      }

      const refreshed = runStore.getRun(runId)!
      const projectState = runStore.getProjectControlState(current.projectId)
      const isTerminal = TERMINAL_STATES.has(reconcileResult.state)
      const budgetExhausted =
        enforceBudgetLimits &&
        ((project.limits.maxSpendUsd > 0 &&
          !refreshed.zeroCostModel &&
          projectState.spendUsd >= project.limits.maxSpendUsd) ||
          (project.limits.maxTokens > 0 &&
            projectState.tokensUsed >= project.limits.maxTokens))

      let nextState: ControlRunState = reconcileResult.found
        ? reconcileResult.state
        : 'unknown'
      let blocker: string | null = null
      let requiresReconciliation = !reconcileResult.found

      if (budgetExhausted && !isTerminal) {
        nextState = 'blocked'
        blocker = refreshed.zeroCostModel
          ? `Token budget exhausted (${projectState.tokensUsed} / ${project.limits.maxTokens} tokens on zero-cost model)`
          : `Budget exhausted ($${projectState.spendUsd.toFixed(2)} / $${project.limits.maxSpendUsd.toFixed(2)})`
        requiresReconciliation = false
      } else if (!reconcileResult.found) {
        blocker = 'Provider could not locate run during reconciliation.'
      } else if (nextState === 'blocked' || nextState === 'failed') {
        blocker = sanitizeSummary(
          reconcileResult.summary ?? `Provider reported run ${nextState}.`,
          240,
        )
      }

      const handoffSummary =
        nextState === 'completed' &&
        reconcileResult.finalText?.trim() &&
        !refreshed.handoffSummary
          ? sanitizeSummary(reconcileResult.finalText.trim(), 280)
          : refreshed.handoffSummary

      const updated = runStore.updateRun(runId, {
        damSessionId: reconcileResult.damSessionId ?? refreshed.damSessionId,
        state: nextState,
        blocker,
        requiresReconciliation,
        leaseExpiresAt:
          nextState === 'running'
            ? new Date(clock() + leaseTtlMs).toISOString()
            : refreshed.leaseExpiresAt,
        terminalConfirmedAt: isTerminal ? nowIso : refreshed.terminalConfirmedAt,
        lastToolSummary: reconcileResult.summary
          ? sanitizeSummary(reconcileResult.summary, 160)
          : refreshed.lastToolSummary,
        handoffSummary,
      })

      if (reconcileResult.finalText?.trim()) {
        persistRunFinalText(runId, reconcileResult.finalText.trim())
      }

      const outbox = runStore.getOutboxForRun(runId, 'submit_run')
      const teamContext = outbox ? buildTeamResultContext(outbox.payload) : null
      if (teamContext && nextState === 'completed' &&
          !TERMINAL_STATES.has(current.state) && current.damSessionId &&
          current.damSessionId === reconcileResult.damSessionId) {
        options.onTeamResult?.(current, teamContext, reconcileResult.finalText ?? '')
      }
      if (
        nextState === 'completed' &&
        !TERMINAL_STATES.has(current.state) &&
        reconcileResult.finalText?.trim()
      ) {
        options.onPrivateNote?.({
          projectId: current.projectId,
          bindingId: current.bindingId,
          assignmentId: current.assignmentId,
          runId: current.runId,
          taskLabel: current.taskLabel,
          finalText: reconcileResult.finalText,
        })
      }
      if (outbox && reconcileResult.found) {
        runStore.upsertOutbox({
          outboxId: outbox.outboxId,
          runId,
          projectId: current.projectId,
          kind: outbox.kind,
          status: 'acknowledged',
          leaseFencingToken: current.leaseFencingToken,
          attempts: outbox.attempts,
          payload: outbox.payload,
        })
      }

      if (isTerminal) {
        runStore.settleReservation(runId)
      }

      if (budgetExhausted) {
        runStore.appendActivityEvent({
          projectId: current.projectId,
          kind: 'budget_exhausted',
          actor: 'supervisor',
          runId,
          bindingId: current.bindingId,
          summary: blocker ?? 'Budget exhausted.',
        })
      }

      const event = runStore.appendActivityEvent({
        projectId: current.projectId,
        kind: 'reconciled',
        actor: 'owner',
        runId,
        bindingId: current.bindingId,
        summary: sanitizeSummary(
          reconcileResult.summary ??
            (reconcileResult.found
              ? `Reconciled run state from provider: ${nextState}.`
              : 'Reconciliation did not locate provider run; marked unknown.'),
        ),
      })

      if (ledger) {
        ledger.recordLedgerEvent({
          projectId: current.projectId,
          idempotencyKey: buildIdempotencyKey('runs', 'reconciled', request.idempotencyKey),
          timestamp: nowIso,
          actor: { actorId: ownerId, actorKind: 'owner' },
          correlationId: runId,
          source: 'runs',
          action: 'runs.reconciled',
          eventType: 'outcome',
          summary: event.summary,
          result: !reconcileResult.found
            ? 'unknown'
            : nextState === 'completed'
              ? 'succeeded'
              : nextState === 'failed'
                ? 'failed'
                : nextState === 'blocked'
                  ? 'blocked'
                  : 'recorded',
          highRisk: false,
          gap: !reconcileResult.found
            ? {
                code: 'unknown',
                field: 'providerResult',
                message: 'Provider could not locate run during reconciliation; outcome remains unknown.',
              }
            : null,
          evidenceRefs: [{ kind: 'run', id: runId }],
          payload: {
            runId,
            found: reconcileResult.found,
            state: nextState,
            requiresReconciliation,
            spendUsd: refreshed.spendUsd,
            tokensUsed: refreshed.tokensUsed,
          },
        })
      }

      const receipt: CommandReceipt = {
        schemaVersion: 2,
        receiptId: `rcpt-${randomUUID()}`,
        idempotencyKey: request.idempotencyKey,
        accepted: true,
        noOp: false,
        projectId: current.projectId,
        sequence: event.sequence,
        runId,
        state: updated.state,
        requiresReconciliation: updated.requiresReconciliation,
        confirmedAt: nowIso,
        summary: event.summary,
      }

      runStore.saveInboxRecord({
        idempotencyKey: request.idempotencyKey,
        kind: `run_command:${request.command}`,
        projectId: current.projectId,
        runId,
        payloadHash,
        receipt,
      })

      return receipt
    })
  }

  function persistRunFinalText(runId: string, rawText: string): void {
    const MAX_FINAL_TEXT = 100 * 1024
    const redacted = redactSecrets(rawText)
    const truncated = redacted.length > MAX_FINAL_TEXT
    runStore.upsertRunOutput({
      runId,
      finalText: truncated ? redacted.slice(0, MAX_FINAL_TEXT) : redacted,
      outputTruncated: truncated,
    })
  }

  function getRunDetail(runId: string, ownerId = 'local-owner'): RunDetail {
    const run = runStore.getRun(runId)
    if (!run) {
      throw new RunControlNotFoundError(`Run "${runId}" not found`)
    }
    ensureOwnerAccess(ownerId, run.projectId)

    const output = runStore.getRunOutput(runId)
    const activityEvents = runStore.listActivityEvents(200, runId)
    const mcpHandoffs = runStore.listRunHandoffs(runId)

    const handoffs: RunDetailHandoff[] = mcpHandoffs.map((h) => ({
      idempotencyKey: h.idempotencyKey,
      status: h.status,
      summary: h.summary,
      createdAt: h.createdAt,
      details: safeParseJsonObject(h.detailsJson),
    }))

    return {
      run: toSupervisedRunView(run, enforceBudgetLimits),
      finalText: output ? redactSecrets(output.finalText) : null,
      outputTruncated: output?.outputTruncated ?? false,
      inputSummary: safeParseJsonObject(output?.inputSummaryJson) ?? {},
      activityEvents,
      handoffs,
    }
  }

  async function reconcileRunInternal(runId: string): Promise<RunRecord | null> {
    const existing = runStore.getRun(runId)
    if (!existing) return null

    const regSnapshot = registryStore.getSnapshot()
    const project = regSnapshot.projects.find((p) => p.id === existing.projectId)
    if (!project) return null

    const reconcileResult = await provider.reconcile({
      runId,
      assignmentId: existing.assignmentId,
      projectId: existing.projectId,
      bindingId: existing.bindingId,
      damSessionId: existing.damSessionId,
    })

    return runStore.transaction(() => {
      const current = runStore.getRun(runId)
      if (!current) return null
      const nowIso = new Date(clock()).toISOString()

      const initialSpendUsd = current.spendUsd
      const initialTokensUsed = current.tokensUsed

      if (reconcileResult.usage) {
        runStore.recordUsage({
          runId,
          projectId: current.projectId,
          spendUsd: reconcileResult.usage.costMicros / 1_000_000,
          tokensUsed: reconcileResult.usage.tokensUsed,
          zeroCostModel: reconcileResult.usage.zeroCostModel,
        })
      }

      const refreshed = runStore.getRun(runId)!
      const projectState = runStore.getProjectControlState(current.projectId)
      const isTerminal = TERMINAL_STATES.has(reconcileResult.state)
      const budgetExhausted =
        enforceBudgetLimits &&
        ((project.limits.maxSpendUsd > 0 &&
          !refreshed.zeroCostModel &&
          projectState.spendUsd >= project.limits.maxSpendUsd) ||
          (project.limits.maxTokens > 0 &&
            projectState.tokensUsed >= project.limits.maxTokens))

      let nextState: ControlRunState = reconcileResult.found
        ? reconcileResult.state
        : 'unknown'
      let blocker: string | null = null
      let requiresReconciliation = !reconcileResult.found

      if (budgetExhausted && !isTerminal) {
        nextState = 'blocked'
        blocker = refreshed.zeroCostModel
          ? `Token budget exhausted (${projectState.tokensUsed} / ${project.limits.maxTokens} tokens on zero-cost model)`
          : `Budget exhausted ($${projectState.spendUsd.toFixed(2)} / $${project.limits.maxSpendUsd.toFixed(2)})`
        requiresReconciliation = false
      } else if (!reconcileResult.found) {
        blocker = 'Provider could not locate run during reconciliation.'
      } else if (nextState === 'blocked' || nextState === 'failed') {
        blocker = sanitizeSummary(
          reconcileResult.summary ?? `Provider reported run ${nextState}.`,
          240,
        )
      }

      const handoffSummary =
        nextState === 'completed' &&
        reconcileResult.finalText?.trim() &&
        !refreshed.handoffSummary
          ? sanitizeSummary(reconcileResult.finalText.trim(), 280)
          : refreshed.handoffSummary

      const updated = runStore.updateRun(runId, {
        damSessionId: reconcileResult.damSessionId ?? refreshed.damSessionId,
        state: nextState,
        blocker,
        requiresReconciliation,
        leaseExpiresAt:
          nextState === 'running'
            ? new Date(clock() + leaseTtlMs).toISOString()
            : refreshed.leaseExpiresAt,
        terminalConfirmedAt: isTerminal ? nowIso : refreshed.terminalConfirmedAt,
        lastToolSummary: reconcileResult.summary
          ? sanitizeSummary(reconcileResult.summary, 160)
          : refreshed.lastToolSummary,
        handoffSummary,
      })

      if (reconcileResult.finalText?.trim()) {
        persistRunFinalText(runId, reconcileResult.finalText.trim())
      }

      const outbox = runStore.getOutboxForRun(runId, 'submit_run')
      const teamContext = outbox ? buildTeamResultContext(outbox.payload) : null
      if (
        teamContext &&
        nextState === 'completed' &&
        !TERMINAL_STATES.has(current.state) &&
        current.damSessionId &&
        current.damSessionId === reconcileResult.damSessionId
      ) {
        options.onTeamResult?.(
          current,
          teamContext,
          reconcileResult.finalText ?? '',
        )
      }
      if (
        nextState === 'completed' &&
        !TERMINAL_STATES.has(current.state) &&
        reconcileResult.finalText?.trim()
      ) {
        options.onPrivateNote?.({
          projectId: current.projectId,
          bindingId: current.bindingId,
          assignmentId: current.assignmentId,
          runId: current.runId,
          taskLabel: current.taskLabel,
          finalText: reconcileResult.finalText,
        })
      }
      if (outbox && reconcileResult.found) {
        runStore.upsertOutbox({
          outboxId: outbox.outboxId,
          runId,
          projectId: current.projectId,
          kind: outbox.kind,
          status: 'acknowledged',
          leaseFencingToken: current.leaseFencingToken,
          attempts: outbox.attempts,
          payload: outbox.payload,
        })
      }

      if (isTerminal) {
        runStore.settleReservation(runId)
      }

      if (budgetExhausted && current.state !== 'blocked') {
        runStore.appendActivityEvent({
          projectId: current.projectId,
          kind: 'budget_exhausted',
          actor: 'supervisor',
          runId,
          bindingId: current.bindingId,
          summary: blocker ?? 'Budget exhausted.',
        })
      }

      const stateChanged = current.state !== updated.state
      const usageChanged =
        refreshed.spendUsd !== initialSpendUsd ||
        refreshed.tokensUsed !== initialTokensUsed

      if (stateChanged || usageChanged) {
        const recSummary = sanitizeSummary(
          reconcileResult.summary ??
            (reconcileResult.found
              ? `Reconciled run state from provider: ${nextState}.`
              : 'Reconciliation did not locate provider run; marked unknown.'),
        )
        runStore.appendActivityEvent({
          projectId: current.projectId,
          kind: 'reconciled',
          actor: 'supervisor',
          runId,
          bindingId: current.bindingId,
          summary: recSummary,
        })
        if (ledger) {
          ledger.recordLedgerEvent({
            projectId: current.projectId,
            idempotencyKey: buildIdempotencyKey('runs', 'reconcile_internal', runId, nowIso, nextState, refreshed.tokensUsed),
            timestamp: nowIso,
            actor: { actorId: 'supervisor', actorKind: 'supervisor' },
            correlationId: runId,
            source: 'runs',
            action: 'runs.reconciled',
            eventType: stateChanged ? 'outcome' : 'cost',
            summary: recSummary,
            result: !reconcileResult.found
              ? 'unknown'
              : nextState === 'completed'
                ? 'succeeded'
                : nextState === 'failed'
                  ? 'failed'
                  : nextState === 'blocked'
                    ? 'blocked'
                    : 'recorded',
            highRisk: false,
            gap: !reconcileResult.found
              ? {
                  code: 'unknown',
                  field: 'providerResult',
                  message: 'Provider could not locate run during internal reconciliation; outcome remains unknown.',
                }
              : null,
            evidenceRefs: [{ kind: 'run', id: runId }],
            payload: {
              runId,
              found: reconcileResult.found,
              state: nextState,
              stateChanged,
              usageChanged,
              spendUsd: refreshed.spendUsd,
              tokensUsed: refreshed.tokensUsed,
            },
          })
        }
      }

      if (stateChanged) {
        if (nextState === 'failed') {
          logError(
            'run_reconciled',
            {
              runId,
              projectId: current.projectId,
              bindingId: current.bindingId,
              state: nextState,
              blocker: updated.blocker ?? undefined,
            },
            clock,
          )
        } else if (nextState === 'blocked') {
          logWarn(
            'run_reconciled',
            {
              runId,
              projectId: current.projectId,
              bindingId: current.bindingId,
              state: nextState,
              blocker: updated.blocker ?? undefined,
            },
            clock,
          )
        } else if (nextState === 'completed') {
          logInfo(
            'run_reconciled',
            {
              runId,
              projectId: current.projectId,
              bindingId: current.bindingId,
              state: nextState,
            },
            clock,
          )
        }
      }

      return updated
    })
  }
  return {
    getSnapshot,
    getRunDetail,
    dispatch,
    claimAndExecuteNext,
    recoverOrphanedWork,
    recordWorkerProgress,
    executeProjectCommand,
    executeRunCommand,
    reconcileRunInternal,
  }
}
