import type { OfficeSnapshot, ProjectView } from '../../contracts/office-v1.ts'
import type { DiscoveredDamAgent } from '../../contracts/registry-v1.ts'
import type { BindingEntry } from './bindings-loader.ts'
import {
  DamAdapterError,
  type DamAdapterErrorCode,
  type DamCliAdapter,
  type RawDamSession,
} from './cli-adapter.ts'
import {
  assertValidOfficeSnapshot,
  makeForbiddenProject,
  mapProjectObservations,
} from './mapper.ts'

export type PollerLogEvent = {
  level: 'info' | 'warn' | 'error'
  event: string
  durationMs?: number
  projectCount?: number
  agentCount?: number
  errorCode?: DamAdapterErrorCode
}

export type PollerLogger = (event: PollerLogEvent) => void

export type DamPollerOptions = {
  disabled?: boolean
  adapter: DamCliAdapter
  bindings: BindingEntry[]
  pollIntervalMs?: number
  commandTimeoutMs?: number
  sessionConcurrency?: number
  clock?: () => number
  logger?: PollerLogger
}

export type PollerHealth = {
  ok: true
  pollerRunning: boolean
  hasCompletedPoll: boolean
  lastPollAt: string | null
  lastPollDurationMs: number | null
  cliVersion: string | null
  serverVersion: string | null
  capabilities: {
    appsCli: false
    agentKept: false
  }
}

export type DamPoller = {
  replaceBindings?(entries: BindingEntry[]): void
  setDisabled?(nextDisabled: boolean): void
  resetForProviderSwitch?(nextDisabled: boolean): void
  start(): void
  stop(): void
  pollOnce(): Promise<void>
  isReady(): boolean
  getSnapshotForOwner(ownerId: string): OfficeSnapshot
  getDiscoveredAgents(): DiscoveredDamAgent[]
  getHealth(): PollerHealth
}

type ProjectGroup = {
  projectId: string
  projectName: string
  bindings: BindingEntry[]
}

function defaultLogger(_event: PollerLogEvent): void {
  // Silent by default.
}

function groupBindingsByProject(bindings: BindingEntry[]): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>()
  for (const entry of bindings) {
    const existing = groups.get(entry.projectId)
    if (existing) {
      existing.bindings.push(entry)
    } else {
      groups.set(entry.projectId, {
        projectId: entry.projectId,
        projectName: entry.projectName,
        bindings: [entry],
      })
    }
  }
  return Array.from(groups.values())
}

function isOwnerAuthorizedForBinding(binding: BindingEntry, ownerId: string): boolean {
  if (!binding.allowedOwnerIds || binding.allowedOwnerIds.length === 0) {
    return true
  }
  return binding.allowedOwnerIds.includes(ownerId)
}

function extractErrorCode(reason: unknown): DamAdapterErrorCode {
  if (reason instanceof DamAdapterError) {
    return reason.code
  }
  return 'cli_error'
}

function isAuthError(code: DamAdapterErrorCode): boolean {
  return code === 'unauthorized' || code === 'forbidden'
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length)
  if (items.length === 0) return results

  const workerCount = Math.max(1, Math.min(limit, items.length))
  let nextIndex = 0

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex
      nextIndex += 1
      try {
        const value = await worker(items[idx])
        results[idx] = { status: 'fulfilled', value }
      } catch (reason) {
        results[idx] = { status: 'rejected', reason }
      }
    }
  }

  const workers: Promise<void>[] = []
  for (let i = 0; i < workerCount; i += 1) {
    workers.push(runWorker())
  }
  await Promise.all(workers)
  return results
}

function toUnavailable(previous: ProjectView | undefined, group: ProjectGroup): ProjectView {
  if (!previous || previous.status === 'forbidden') {
    return {
      id: group.projectId,
      name: group.projectName,
      observedAt: null,
      status: 'unavailable',
      agents: [],
    }
  }
  return {
    id: group.projectId,
    name: group.projectName,
    observedAt: previous.observedAt,
    status: 'unavailable',
    agents: previous.agents,
  }
}

/**
 * Background parallel poller with single-flight guard and atomic per-project
 * snapshot cache. HTTP handlers read purely from memory (<50ms).
 */
export function createDamPoller(options: DamPollerOptions): DamPoller {
  const {
    adapter,
    pollIntervalMs = 8_000,
    commandTimeoutMs = 10_000,
    sessionConcurrency = 4,
    clock = Date.now,
    logger = defaultLogger,
  } = options

  let bindings = options.bindings
  let projectGroups = groupBindingsByProject(bindings)
  const agentId = (b: BindingEntry) => b.damAgentId ?? b.bindingId
  const index = () => new Map(bindings.map((b) => [agentId(b), b.projectId]))
  let bindingToProjectId = index()
  let generation = 0
  const cache = new Map<string, ProjectView>()
  let discoveredAgents: DiscoveredDamAgent[] = []

  let timer: ReturnType<typeof setInterval> | null = null
  let activePoll: Promise<void> | null = null
  let activeAbort: AbortController | null = null
  let pollerRunning = false
  let disabled = !!options.disabled
  let hasCompletedPoll = disabled
  let lastPollAt: string | null = null
  let lastPollDurationMs: number | null = null

  async function executePollCycle(): Promise<void> {
    if (disabled) return
    const current = generation
    const startMs = clock()
    const abort = new AbortController()
    activeAbort = abort

    try {
      const [agentsResult, approvalsResult] = await Promise.allSettled([
        adapter.listAgents({ timeoutMs: commandTimeoutMs, signal: abort.signal }),
        adapter.listPendingApprovals({ timeoutMs: commandTimeoutMs, signal: abort.signal }),
      ])

      if (current !== generation) return
      if (agentsResult.status === 'rejected' || approvalsResult.status === 'rejected') {
        const failedReason =
          agentsResult.status === 'rejected'
            ? agentsResult.reason
            : approvalsResult.status === 'rejected'
              ? approvalsResult.reason
              : undefined
        const errorCode = extractErrorCode(failedReason)

        if (isAuthError(errorCode)) {
          // Revoked provider access: purge every cached project and discovery entry immediately.
          discoveredAgents = []
          for (const group of projectGroups) {
            cache.set(
              group.projectId,
              makeForbiddenProject(group.projectId, group.projectName),
            )
          }
          logger({
            level: 'warn',
            event: 'poller_provider_revoked',
            durationMs: clock() - startMs,
            errorCode,
          })
        } else {
          // Transient outage / timeout / malformed: preserve prior agents + observedAt.
          for (const group of projectGroups) {
            cache.set(group.projectId, toUnavailable(cache.get(group.projectId), group))
          }
          logger({
            level: 'warn',
            event: 'poller_transient_failure',
            durationMs: clock() - startMs,
            errorCode,
          })
        }
        return
      }

      const agents = agentsResult.value
      const approvals = approvalsResult.value
      const presentAgentIds = new Set<string>()
      const nextDiscovered: DiscoveredDamAgent[] = []
      for (const agent of agents) {
        if (agent && typeof agent.id === 'string' && agent.id.length > 0) {
          presentAgentIds.add(agent.id)
          const agentState =
            typeof agent.state === 'string' && agent.state.trim().length > 0
              ? agent.state.trim()
              : undefined
          nextDiscovered.push({
            damAgentId: agent.id,
            displayLabel:
              typeof agent.name === 'string' && agent.name.trim().length > 0
                ? agent.name.trim()
                : agent.id,
            alreadyBoundToProjectId: bindingToProjectId.get(agent.id) ?? null,
            disabled: Boolean(agent.disabled),
            overBudget: Boolean(agent.overBudget),
            ...(agentState !== undefined ? { state: agentState } : {}),
          })
        }
      }
      discoveredAgents = nextDiscovered

      // Only query sessions for bound agents that are actually in the inventory.
      const boundAgentIdsToPoll = Array.from(
        new Set(bindings.map(agentId).filter((id) => presentAgentIds.has(id))),
      )

      const sessionResults = await runWithConcurrency(
        boundAgentIdsToPoll,
        sessionConcurrency,
        (agentId) =>
          adapter.listSessions(agentId, {
            timeoutMs: commandTimeoutMs,
            signal: abort.signal,
          }),
      )

      if (current !== generation) return
      const sessionsByAgentId = new Map<string, RawDamSession[]>()
      const sessionErrorByAgentId = new Map<string, DamAdapterErrorCode>()

      boundAgentIdsToPoll.forEach((agentId, idx) => {
        const res = sessionResults[idx]
        if (res.status === 'fulfilled') {
          sessionsByAgentId.set(agentId, res.value)
        } else {
          sessionErrorByAgentId.set(agentId, extractErrorCode(res.reason))
        }
      })

      const observedAt = new Date(clock()).toISOString()

      for (const group of projectGroups) {
        const groupErrors = group.bindings
          .map((b) => sessionErrorByAgentId.get(agentId(b)))
          .filter((code): code is DamAdapterErrorCode => code !== undefined)

        if (groupErrors.some((code) => isAuthError(code))) {
          cache.set(
            group.projectId,
            makeForbiddenProject(group.projectId, group.projectName),
          )
          continue
        }

        if (groupErrors.length > 0) {
          cache.set(group.projectId, toUnavailable(cache.get(group.projectId), group))
          continue
        }

        try {
          const mapped = mapProjectObservations({
            projectId: group.projectId,
            projectName: group.projectName,
            bindings: group.bindings,
            agents,
            approvals,
            sessionsByAgentId,
            observedAt,
          })
          cache.set(group.projectId, mapped)
        } catch (err) {
          const errorCode = extractErrorCode(err)
          cache.set(group.projectId, toUnavailable(cache.get(group.projectId), group))
          logger({
            level: 'error',
            event: 'poller_map_failed',
            durationMs: clock() - startMs,
            errorCode,
          })
        }
      }

      logger({
        level: 'info',
        event: 'poller_cycle_ok',
        durationMs: clock() - startMs,
        projectCount: projectGroups.length,
        agentCount: boundAgentIdsToPoll.length,
      })
    } finally {
      lastPollDurationMs = Math.max(0, clock() - startMs)
      lastPollAt = new Date(clock()).toISOString()
      hasCompletedPoll = true
      if (activeAbort === abort) {
        activeAbort = null
      }
    }
  }

  function pollOnce(): Promise<void> {
    if (activePoll) {
      return activePoll
    }
    const promise: Promise<void> = executePollCycle().finally(() => {
      if (activePoll === promise) {
        activePoll = null
      }
    })
    activePoll = promise
    return promise
  }

  function resetForProviderSwitch(nextDisabled: boolean): void {
    disabled = nextDisabled
    generation++
    discoveredAgents = []
    cache.clear()
    activeAbort?.abort()
    activeAbort = null
    activePoll = null
    if (disabled) {
      pollerRunning = false
      hasCompletedPoll = true
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    } else {
      hasCompletedPoll = false
      pollerRunning = true
      void adapter.getCliVersion()
      void pollOnce()
      if (!timer) {
        timer = setInterval(() => {
          void pollOnce()
        }, Math.max(100, pollIntervalMs))
        timer.unref?.()
      }
    }
  }

  return {
    replaceBindings(entries) {
      if (JSON.stringify(entries) === JSON.stringify(bindings)) return
      generation++
      bindings = entries
      projectGroups = groupBindingsByProject(bindings)
      bindingToProjectId = index()
      cache.clear()
      discoveredAgents = []
      activeAbort?.abort()
      if (pollerRunning && !disabled) {
        if (activePoll) {
          void activePoll.then(() => {
            if (pollerRunning && !disabled) void pollOnce()
          })
        } else {
          void pollOnce()
        }
      }
    },
    setDisabled(nextDisabled: boolean): void {
      if (disabled === nextDisabled) return
      resetForProviderSwitch(nextDisabled)
    },
    resetForProviderSwitch,
    start(): void {
      if (pollerRunning || disabled) return
      pollerRunning = true
      void adapter.getCliVersion()
      void pollOnce()
      timer = setInterval(() => {
        void pollOnce()
      }, Math.max(100, pollIntervalMs))
      timer.unref?.()
    },

    stop(): void {
      pollerRunning = false
      if (timer) {
        clearInterval(timer)
        timer = null
      }
      if (activeAbort) {
        activeAbort.abort()
        activeAbort = null
      }
    },

    pollOnce,

    isReady(): boolean {
      return hasCompletedPoll
    },

    getSnapshotForOwner(ownerId: string): OfficeSnapshot {
      const projects: ProjectView[] = []
      for (const group of projectGroups) {
        const authorizedBindings = group.bindings.filter((b) =>
          isOwnerAuthorizedForBinding(b, ownerId),
        )
        // Application access revoked/absent: omit project completely (never return forbidden).
        if (authorizedBindings.length === 0) {
          continue
        }

        const cached = cache.get(group.projectId)
        if (!cached) {
          projects.push({
            id: group.projectId,
            name: group.projectName,
            observedAt: null,
            status: 'unavailable',
            agents: [],
          })
          continue
        }

        if (cached.status === 'forbidden') {
          projects.push(makeForbiddenProject(cached.id, cached.name))
          continue
        }

        const authorizedBindingIds = new Set(authorizedBindings.map((b) => b.bindingId))
        projects.push({
          id: cached.id,
          name: cached.name,
          observedAt: cached.observedAt,
          status: cached.status,
          agents: cached.agents.filter((a) => authorizedBindingIds.has(a.bindingId)),
        })
      }

      return assertValidOfficeSnapshot({
        schemaVersion: 1,
        source: 'dam',
        snapshotAt: new Date(clock()).toISOString(),
        projects,
      })
    },

    getDiscoveredAgents(): DiscoveredDamAgent[] {
      return discoveredAgents.map((agent) => ({ ...agent }))
    },

    getHealth(): PollerHealth {
      const versions = adapter.getDetectedVersions()
      return {
        ok: true,
        pollerRunning,
        hasCompletedPoll,
        lastPollAt,
        lastPollDurationMs,
        cliVersion: versions.cliVersion,
        serverVersion: versions.serverVersion,
        capabilities: {
          appsCli: false,
          agentKept: false,
        },
      }
    },
  }
}
