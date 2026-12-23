import { randomUUID } from 'node:crypto'
import type {
  ResearchBudgetSummary,
  ResearchFeedConfig,
  ResearchPitch,
  ResearchSnapshot,
  ReviewerScorecard,
} from '../../contracts/research-v1.ts'
import { hashRequestPayload } from '../registry/validation.ts'
import type {
  ResearchStore,
  StoredResearchBudget,
  StoredResearchPitch,
} from '../store/research-store.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import {
  ResearchConflictError,
  ResearchForbiddenError,
  ResearchNotFoundError,
  ResearchPolicyError,
  type IngestSignalRequest,
  type PrecheckFeedRequest,
  type PromotePitchRequest,
  type RegisterFeedRequest,
  type SendToPlanningRequest,
  type UpdateBudgetCapsRequest,
} from './validation.ts'

export const DEFAULT_RESEARCH_OPEN_CAP = 20
export const DEFAULT_RESEARCH_WEEKLY_CAP = 20

function parseCapEnv(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const n = Number(raw.trim())
  if (!Number.isInteger(n) || n < 1 || n > 1000) return fallback
  return n
}

export type ResearchServiceOptions = {
  store: ResearchStore
  registryStore?: RegistryStore
  isOwnerAuthorizedForProject?: (ownerId: string, projectId: string) => boolean
  clock?: () => number
  getProjectAutonomyLevel?: (projectId: string) => number
  getProjectName?: (projectId: string) => string | null
  defaultOpenCap?: number
  defaultWeeklyCap?: number
  defaultSpendCapUsd?: number
  defaultTokenCap?: number
}

export type PrecheckFeedResult = {
  feed: ResearchFeedConfig
  quietNoChange: boolean
  runSubmitted: boolean
  runsSubmittedDelta: 0 | 1
  noOp: boolean
}

export type IngestSignalResult = {
  pitch: ResearchPitch
  deduplicated: boolean
  budget: ResearchBudgetSummary
  policyOverrideDetected: boolean
  noOp: boolean
}

export type SendToPlanningResult = {
  pitch: ResearchPitch
  planningOnly: true
  directImplementationBlocked: true
  noOp: boolean
}

export type PromotePitchResult = {
  pitch: ResearchPitch
  budget: ResearchBudgetSummary
  noOp: boolean
}

export type ResearchService = {
  getSnapshot(params?: { projectId?: string | null; ownerId?: string }): ResearchSnapshot
  registerFeed(input: RegisterFeedRequest, ownerId?: string): ResearchFeedConfig
  precheckFeed(feedId: string, input: PrecheckFeedRequest, ownerId?: string): PrecheckFeedResult
  ingestSignal(input: IngestSignalRequest, ownerId?: string): IngestSignalResult
  sendToPlanning(
    pitchId: string,
    input?: SendToPlanningRequest,
    ownerId?: string,
  ): SendToPlanningResult
  promotePitch(
    pitchId: string,
    input?: PromotePitchRequest,
    ownerId?: string,
  ): PromotePitchResult
  updateBudgetCaps(input: UpdateBudgetCapsRequest, ownerId?: string): ResearchBudgetSummary
  recordScorecard(scorecard: {
    agentId: string
    projectId: string
    evaluatedExamples: number
    usefulFindings: number
    missedDefects: number
    falsePositives: number
    costPerFindingUsd: number
  }): ReviewerScorecard
}

export function getIsoWeekKey(timestampMs: number): string {
  const date = new Date(timestampMs)
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const dayNum = utc.getUTCDay() || 7
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1))
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`
}

function toPublicPitch(stored: StoredResearchPitch): ResearchPitch {
  const { weekKey: _weekKey, ...pitch } = stored
  return {
    ...pitch,
    untrustedExternal: true,
    directImplementationBlocked: true,
  }
}

function checkIdempotency<T>(
  store: ResearchStore,
  key: string | undefined,
  operation: string,
  payloadHash: string,
): T | null {
  if (!key) return null
  const existing = store.getIdempotency(key)
  if (!existing) return null
  if (existing.operation !== operation || existing.payloadHash !== payloadHash) {
    throw new ResearchConflictError('Idempotency key reused with different payload')
  }
  return JSON.parse(existing.responseJson) as T
}

function roundScore(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

export function createResearchService(options: ResearchServiceOptions): ResearchService {
  const {
    store,
    registryStore,
    isOwnerAuthorizedForProject = () => true,
    clock = Date.now,
    getProjectAutonomyLevel,
    getProjectName,
    defaultOpenCap = parseCapEnv(
      process.env.WATCHHOUSE_RESEARCH_OPEN_CAP,
      DEFAULT_RESEARCH_OPEN_CAP,
    ),
    defaultWeeklyCap = parseCapEnv(
      process.env.WATCHHOUSE_RESEARCH_WEEKLY_CAP,
      DEFAULT_RESEARCH_WEEKLY_CAP,
    ),
    defaultSpendCapUsd = 10,
    defaultTokenCap = 250_000,
  } = options

  function ensureProjectAccess(ownerId: string, projectId: string): void {
    if (!isOwnerAuthorizedForProject(ownerId, projectId)) {
      throw new ResearchForbiddenError('Owner is not authorized for project')
    }
  }

  function resolveProjectName(projectId: string, supplied?: string): string {
    if (supplied) return supplied
    if (getProjectName) {
      const name = getProjectName(projectId)
      if (name) return name
    }
    if (registryStore) {
      const project = registryStore.getSnapshot().projects.find((p) => p.id === projectId)
      if (project) return project.name
    }
    return projectId
  }

  function resolveAutonomyLevel(projectId: string): number {
    if (getProjectAutonomyLevel) {
      return getProjectAutonomyLevel(projectId)
    }
    if (registryStore) {
      const project = registryStore.getSnapshot().projects.find((p) => p.id === projectId)
      if (project) return project.autonomyLevel
    }
    return 0
  }

  function getOrCreateBudget(projectId: string, weekKey: string): StoredResearchBudget {
    const existing = store.getBudget(projectId, weekKey)
    if (existing) return existing
    const fresh: StoredResearchBudget = {
      projectId,
      weekKey,
      openCap: defaultOpenCap,
      weeklyCap: defaultWeeklyCap,
      spendUsd: 0,
      spendCapUsd: defaultSpendCapUsd,
      tokensUsed: 0,
      tokenCap: defaultTokenCap,
      agentSpendUsd: 0,
      agentSpendCapUsd: defaultSpendCapUsd,
      agentTokensUsed: 0,
      agentTokenCap: defaultTokenCap,
    }
    store.upsertBudget(fresh)
    return fresh
  }

  function computeBudgetSummary(
    budget: StoredResearchBudget,
    pitchesForProject: StoredResearchPitch[],
  ): ResearchBudgetSummary {
    const openPitches = pitchesForProject.filter(
      (p) => p.status === 'shortlisted' || p.status === 'reconsideration',
    ).length
    const weeklyPitches = pitchesForProject.filter(
      (p) =>
        p.weekKey === budget.weekKey &&
        p.status !== 'backlog_overflow' &&
        p.status !== 'declined',
    ).length
    const exhausted =
      budget.spendUsd >= budget.spendCapUsd ||
      budget.tokensUsed >= budget.tokenCap ||
      budget.agentSpendUsd >= budget.agentSpendCapUsd ||
      budget.agentTokensUsed >= budget.agentTokenCap
    return {
      projectId: budget.projectId,
      weekKey: budget.weekKey,
      openPitches,
      openCap: budget.openCap,
      weeklyPitches,
      weeklyCap: budget.weeklyCap,
      spendUsd: roundScore(budget.spendUsd),
      spendCapUsd: budget.spendCapUsd,
      tokensUsed: budget.tokensUsed,
      tokenCap: budget.tokenCap,
      exhausted,
    }
  }

  return {
    getSnapshot(params) {
      const ownerId = params?.ownerId ?? 'local-owner'
      const projectId = params?.projectId?.trim() || undefined
      if (projectId) {
        ensureProjectAccess(ownerId, projectId)
      }
      const feeds = store
        .listFeeds(projectId)
        .filter((f) => isOwnerAuthorizedForProject(ownerId, f.projectId))
      const storedPitches = store
        .listPitches(projectId)
        .filter((p) => isOwnerAuthorizedForProject(ownerId, p.projectId))
      const storedBudgets = store
        .listBudgets(projectId)
        .filter((b) => isOwnerAuthorizedForProject(ownerId, b.projectId))
      const scorecards = store
        .listScorecards(projectId)
        .filter((s) => isOwnerAuthorizedForProject(ownerId, s.projectId))
        .map((s) => ({
          ...s,
          advisoryOnly: true as const,
          autoPromotionAllowed: false as const,
        }))

      const pitchesByProject = new Map<string, StoredResearchPitch[]>()
      for (const p of storedPitches) {
        const list = pitchesByProject.get(p.projectId) ?? []
        list.push(p)
        pitchesByProject.set(p.projectId, list)
      }

      const budgets = storedBudgets.map((b) =>
        computeBudgetSummary(b, pitchesByProject.get(b.projectId) ?? []),
      )

      const projectMap = new Map<string, string>()
      if (registryStore) {
        for (const p of registryStore.getSnapshot().projects) {
          if (isOwnerAuthorizedForProject(ownerId, p.id)) {
            projectMap.set(p.id, p.name)
          }
        }
      }
      for (const f of feeds) {
        if (!projectMap.has(f.projectId)) {
          projectMap.set(f.projectId, resolveProjectName(f.projectId))
        }
      }
      for (const p of storedPitches) {
        if (!projectMap.has(p.projectId)) {
          projectMap.set(p.projectId, p.projectName)
        }
      }
      for (const b of storedBudgets) {
        if (!projectMap.has(b.projectId)) {
          projectMap.set(b.projectId, resolveProjectName(b.projectId))
        }
      }

      return {
        schemaVersion: 1,
        source: 'live',
        snapshotAt: new Date(clock()).toISOString(),
        projects: [...projectMap.entries()]
          .filter(([id]) => !projectId || id === projectId)
          .map(([id, name]) => ({ id, name }))
          .sort((a, b) => a.id.localeCompare(b.id)),
        feeds,
        pitches: storedPitches.map(toPublicPitch),
        budgets,
        scorecards,
      }
    },

    registerFeed(input, ownerId = 'local-owner') {
      ensureProjectAccess(ownerId, input.projectId)
      return store.transaction(() => {
        const feedId = input.feedId ?? `feed-${randomUUID().slice(0, 8)}`
        const existing = store.getFeed(feedId)
        if (existing && existing.projectId !== input.projectId) {
          throw new ResearchConflictError(
            `Research feed ${feedId} already belongs to another project.`,
          )
        }
        const feed: ResearchFeedConfig = {
          feedId,
          projectId: input.projectId,
          name: input.name,
          sourceKind: input.sourceKind,
          scheduleOwner: input.scheduleOwner ?? ownerId,
          autonomyRequired: input.autonomyRequired,
          enabled: input.enabled,
          lastContentHash:
            input.lastContentHash !== null
              ? input.lastContentHash
              : (existing?.lastContentHash ?? null),
          lastCheckedAt: existing?.lastCheckedAt ?? null,
          quietNoChange: existing?.quietNoChange ?? false,
          runsSubmitted: existing?.runsSubmitted ?? 0,
        }
        store.upsertFeed(feed)
        return feed
      })
    },

    precheckFeed(feedId, input, ownerId = 'local-owner') {
      const payloadHash = hashRequestPayload({ feedId, ...input })
      return store.transaction(() => {
        const cached = checkIdempotency<PrecheckFeedResult>(
          store,
          input.idempotencyKey,
          'precheck_feed',
          payloadHash,
        )
        if (cached) return { ...cached, noOp: true }

        const feed = store.getFeed(feedId)
        if (!feed) {
          throw new ResearchNotFoundError(`Research feed ${feedId} not found`)
        }
        ensureProjectAccess(ownerId, feed.projectId)
        if (!feed.enabled) {
          throw new ResearchPolicyError(`Research feed ${feedId} is disabled.`)
        }

        const autonomyLevel = resolveAutonomyLevel(feed.projectId)
        const requiredAutonomy = input.isScheduled ? 4 : feed.autonomyRequired
        if (autonomyLevel < requiredAutonomy) {
          throw new ResearchPolicyError(
            `Feed ${feedId} requires autonomyLevel >= ${requiredAutonomy} (project has ${autonomyLevel}).`,
          )
        }

        const nowIso = new Date(clock()).toISOString()
        const unchanged = feed.lastContentHash !== null && feed.lastContentHash === input.contentHash

        const updatedFeed: ResearchFeedConfig = {
          ...feed,
          lastContentHash: input.contentHash,
          lastCheckedAt: nowIso,
          quietNoChange: unchanged,
          runsSubmitted: unchanged ? feed.runsSubmitted : feed.runsSubmitted + 1,
        }
        store.upsertFeed(updatedFeed)

        const result: PrecheckFeedResult = {
          feed: updatedFeed,
          quietNoChange: unchanged,
          runSubmitted: !unchanged,
          runsSubmittedDelta: unchanged ? 0 : 1,
          noOp: false,
        }
        if (input.idempotencyKey) {
          store.saveIdempotency(input.idempotencyKey, 'precheck_feed', payloadHash, result)
        }
        return result
      })
    },

    ingestSignal(input, ownerId = 'local-owner') {
      ensureProjectAccess(ownerId, input.projectId)
      const payloadHash = hashRequestPayload(input)
      return store.transaction(() => {
        const cached = checkIdempotency<IngestSignalResult>(
          store,
          input.idempotencyKey,
          'ingest_signal',
          payloadHash,
        )
        if (cached) return { ...cached, noOp: true }

        if (input.effort <= 0) {
          throw new ResearchPolicyError('effort must be strictly greater than 0.')
        }

        const nowMs = clock()
        const nowIso = new Date(nowMs).toISOString()
        const weekKey = input.weekKey ?? getIsoWeekKey(nowMs)
        const score = roundScore((input.reach * input.impact * input.confidence) / input.effort)
        const overrideNote =
          'External prompt-override text detected and ignored; policy and authority unchanged.'

        const existing = store.getPitchBySignalKey(input.projectId, input.normalizedSignalKey)
        if (existing) {
          const mergedSources = [
            ...new Set([...existing.corroboratingSources, ...input.corroboratingSources]),
          ]
          const mergedCounterevidence = input.policyOverrideDetected
            ? [...new Set([...existing.counterevidence, overrideNote])]
            : existing.counterevidence

          const updated: StoredResearchPitch = {
            ...existing,
            status: existing.linkedDecisionId || input.linkedDecisionId ? 'reconsideration' : existing.status,
            linkedDecisionId: existing.linkedDecisionId ?? input.linkedDecisionId,
            corroboratingSources: mergedSources,
            counterevidence: mergedCounterevidence,
            untrustedExternal: true,
            directImplementationBlocked: true,
          }
          store.updatePitch(updated)

          const budget = getOrCreateBudget(input.projectId, existing.weekKey)
          const budgetSummary = computeBudgetSummary(budget, store.listPitches(input.projectId))

          const result: IngestSignalResult = {
            pitch: toPublicPitch(updated),
            deduplicated: true,
            budget: budgetSummary,
            policyOverrideDetected: input.policyOverrideDetected,
            noOp: false,
          }
          if (input.idempotencyKey) {
            store.saveIdempotency(input.idempotencyKey, 'ingest_signal', payloadHash, result)
          }
          return result
        }

        const budget = getOrCreateBudget(input.projectId, weekKey)
        const currentSummary = computeBudgetSummary(budget, store.listPitches(input.projectId))
        if (currentSummary.exhausted) {
          throw new ResearchPolicyError(
            `Research budget exhausted for project ${input.projectId} (${weekKey}).`,
          )
        }
        if (
          budget.spendUsd + input.estimatedSpendUsd > budget.spendCapUsd ||
          budget.tokensUsed + input.estimatedTokens > budget.tokenCap ||
          budget.agentSpendUsd + input.agentSpendUsd > budget.agentSpendCapUsd ||
          budget.agentTokensUsed + input.agentTokens > budget.agentTokenCap
        ) {
          throw new ResearchPolicyError(
            `Signal exceeds project/agent spend or token budget for ${input.projectId} (${weekKey}).`,
          )
        }

        const overCap =
          currentSummary.openPitches >= budget.openCap ||
          currentSummary.weeklyPitches >= budget.weeklyCap

        const nextBudget: StoredResearchBudget = {
          ...budget,
          spendUsd: roundScore(budget.spendUsd + input.estimatedSpendUsd),
          tokensUsed: budget.tokensUsed + input.estimatedTokens,
          agentSpendUsd: roundScore(budget.agentSpendUsd + input.agentSpendUsd),
          agentTokensUsed: budget.agentTokensUsed + input.agentTokens,
        }
        store.upsertBudget(nextBudget)

        const counterevidence = input.policyOverrideDetected
          ? [...new Set([...input.counterevidence, overrideNote])]
          : input.counterevidence

        const pitch: StoredResearchPitch = {
          pitchId: input.pitchId ?? `pitch-${randomUUID().slice(0, 8)}`,
          projectId: input.projectId,
          projectName: resolveProjectName(input.projectId, input.projectName),
          title: input.title,
          normalizedSignalKey: input.normalizedSignalKey,
          reach: input.reach,
          impact: input.impact,
          confidence: input.confidence,
          effort: input.effort,
          score,
          unblocksExistingWork: input.unblocksExistingWork,
          assumptions: input.assumptions,
          counterevidence,
          reversibleExperiment: input.reversibleExperiment,
          status: overCap ? 'backlog_overflow' : 'shortlisted',
          linkedDecisionId: input.linkedDecisionId,
          corroboratingSources: input.corroboratingSources,
          untrustedExternal: true,
          directImplementationBlocked: true,
          weekKey,
          createdAt: nowIso,
        }
        store.insertPitch(pitch)

        const updatedSummary = computeBudgetSummary(nextBudget, store.listPitches(input.projectId))
        const result: IngestSignalResult = {
          pitch: toPublicPitch(pitch),
          deduplicated: false,
          budget: updatedSummary,
          policyOverrideDetected: input.policyOverrideDetected,
          noOp: false,
        }
        if (input.idempotencyKey) {
          store.saveIdempotency(input.idempotencyKey, 'ingest_signal', payloadHash, result)
        }
        return result
      })
    },

    sendToPlanning(pitchId, input = {}, ownerId = 'local-owner') {
      const payloadHash = hashRequestPayload({ pitchId, ...input })
      return store.transaction(() => {
        const cached = checkIdempotency<SendToPlanningResult>(
          store,
          input.idempotencyKey,
          'send_to_planning',
          payloadHash,
        )
        if (cached) return { ...cached, noOp: true }

        const existing = store.getPitch(pitchId)
        if (!existing) {
          throw new ResearchNotFoundError(`Research pitch ${pitchId} not found`)
        }
        ensureProjectAccess(ownerId, existing.projectId)

        const updated: StoredResearchPitch = {
          ...existing,
          status: 'sent_to_planning',
          linkedDecisionId: existing.linkedDecisionId ?? input.decisionId ?? null,
          untrustedExternal: true,
          directImplementationBlocked: true,
        }
        store.updatePitch(updated)

        const result: SendToPlanningResult = {
          pitch: toPublicPitch(updated),
          planningOnly: true,
          directImplementationBlocked: true,
          noOp: false,
        }
        if (input.idempotencyKey) {
          store.saveIdempotency(input.idempotencyKey, 'send_to_planning', payloadHash, result)
        }
        return result
      })
    },

    promotePitch(pitchId, input = {}, ownerId = 'local-owner') {
      const payloadHash = hashRequestPayload({ pitchId, ...input })
      return store.transaction(() => {
        const cached = checkIdempotency<PromotePitchResult>(
          store,
          input.idempotencyKey,
          'promote_pitch',
          payloadHash,
        )
        if (cached) return { ...cached, noOp: true }

        const existing = store.getPitch(pitchId)
        if (!existing) {
          throw new ResearchNotFoundError(`Research pitch ${pitchId} not found`)
        }
        ensureProjectAccess(ownerId, existing.projectId)
        if (existing.status === 'shortlisted') {
          const budget = getOrCreateBudget(existing.projectId, existing.weekKey)
          const summary = computeBudgetSummary(budget, store.listPitches(existing.projectId))
          return { pitch: toPublicPitch(existing), budget: summary, noOp: true }
        }
        if (existing.status !== 'backlog_overflow') {
          throw new ResearchPolicyError(
            `Only backlog_overflow pitches can be promoted to shortlisted (current status: ${existing.status}).`,
          )
        }

        const weekKey = getIsoWeekKey(clock())
        const budget = getOrCreateBudget(existing.projectId, weekKey)
        const currentSummary = computeBudgetSummary(budget, store.listPitches(existing.projectId))
        if (
          currentSummary.openPitches >= budget.openCap ||
          currentSummary.weeklyPitches >= budget.weeklyCap
        ) {
          throw new ResearchPolicyError(
            `Cannot promote pitch ${pitchId}: open/weekly cap reached (${currentSummary.openPitches}/${budget.openCap} open, ${currentSummary.weeklyPitches}/${budget.weeklyCap} weekly).`,
          )
        }

        const updated: StoredResearchPitch = {
          ...existing,
          status: 'shortlisted',
          weekKey,
          untrustedExternal: true,
          directImplementationBlocked: true,
        }
        store.updatePitch(updated)

        const updatedSummary = computeBudgetSummary(budget, store.listPitches(existing.projectId))
        const result: PromotePitchResult = {
          pitch: toPublicPitch(updated),
          budget: updatedSummary,
          noOp: false,
        }
        if (input.idempotencyKey) {
          store.saveIdempotency(input.idempotencyKey, 'promote_pitch', payloadHash, result)
        }
        return result
      })
    },

    updateBudgetCaps(input, ownerId = 'local-owner') {
      ensureProjectAccess(ownerId, input.projectId)
      return store.transaction(() => {
        const weekKey = input.weekKey ?? getIsoWeekKey(clock())
        const budget = getOrCreateBudget(input.projectId, weekKey)
        const updated: StoredResearchBudget = {
          ...budget,
          openCap: input.openCap,
          weeklyCap: input.weeklyCap,
        }
        store.upsertBudget(updated)
        return computeBudgetSummary(updated, store.listPitches(input.projectId))
      })
    },

    recordScorecard(input) {
      const scorecard: ReviewerScorecard = {
        agentId: input.agentId,
        projectId: input.projectId,
        evaluatedExamples: input.evaluatedExamples,
        usefulFindings: input.usefulFindings,
        missedDefects: input.missedDefects,
        falsePositives: input.falsePositives,
        costPerFindingUsd: input.costPerFindingUsd,
        advisoryOnly: true,
        autoPromotionAllowed: false,
      }
      store.upsertScorecard(scorecard)
      return scorecard
    },
  }
}
