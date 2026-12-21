import type { DamCliAdapter } from './dam/cli-adapter.ts'
import type { BobRunProvider } from './runs/bob-run-provider.ts'
import type { RunProviderAdapter } from './runs/provider.ts'
import { createRunControlStore } from './store/run-control-store.ts'
import type { RegistryStore } from './store/sqlite-store.ts'

export type RuntimeProvider = 'bob' | 'dam'

export type RuntimeState = {
  provider: RuntimeProvider
  bobAvailable: boolean
  damConfigured: boolean
}

export type RuntimeControllerOptions = {
  store: RegistryStore
  initialProvider: RuntimeProvider
  bobAvailable: boolean
  damConfigured: boolean
  bobCliAdapter: DamCliAdapter
  damCliAdapter: DamCliAdapter
  bobRunProvider: BobRunProvider
  damRunProvider: RunProviderAdapter
  clock?: () => number
}

export type RuntimeController = {
  getState(): RuntimeState
  setProvider(provider: RuntimeProvider): RuntimeState
  cliAdapter: DamCliAdapter
  runProvider: RunProviderAdapter
}

function readPersistedProvider(
  store: RegistryStore,
  fallback: RuntimeProvider,
  bobAvailable: boolean,
): RuntimeProvider {
  const row = store.db.prepare('SELECT provider FROM runtime_settings WHERE id = 1').get() as
    { provider?: string } | undefined

  if (row?.provider === 'dam') {
    return 'dam'
  }
  if (row?.provider === 'bob' && bobAvailable) {
    return 'bob'
  }
  return fallback
}

/**
 * Coordinates runtime switching between local Bob Shell and remote DAM,
 * persisting the active selection in SQLite `runtime_settings`.
 */
export function createRuntimeController(options: RuntimeControllerOptions): RuntimeController {
  const {
    store,
    initialProvider,
    bobAvailable,
    damConfigured,
    bobCliAdapter,
    damCliAdapter,
    bobRunProvider,
    damRunProvider,
  } = options
  const clock = options.clock ?? Date.now

  let activeProvider: RuntimeProvider = readPersistedProvider(store, initialProvider, bobAvailable)

  function getState(): RuntimeState {
    return {
      provider: activeProvider,
      bobAvailable,
      damConfigured,
    }
  }

  function setProvider(provider: RuntimeProvider): RuntimeState {
    if (provider !== 'bob' && provider !== 'dam') {
      throw new Error(`Unsupported runtime provider: ${String(provider)}`)
    }
    if (provider === 'bob' && !bobAvailable) {
      throw new Error('Bob Shell is not available on this host')
    }
    const nowIso = new Date(clock()).toISOString()
    store.db
      .prepare(
        `INSERT INTO runtime_settings (id, provider, updated_at)
         VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           provider = excluded.provider,
           updated_at = excluded.updated_at`,
      )
      .run(provider, nowIso)
    activeProvider = provider
    return getState()
  }

  function activeCliAdapter(): DamCliAdapter {
    return activeProvider === 'bob' ? bobCliAdapter : damCliAdapter
  }

  // Ownership survives provider changes and restarts, even before a session ID arrives.
  const runs = createRunControlStore(store)
  function selectRunProviderForSession(input: {
    runId: string
    damSessionId: string | null
  }): RunProviderAdapter {
    const pinned = runs.getOutboxForRun(input.runId, 'submit_run')?.payload.runtime
    if (pinned === 'bob') return bobRunProvider
    if (pinned === 'dam') return damRunProvider
    const session = input.damSessionId
    if (session !== null) {
      return bobRunProvider.hasSession(session) || session.startsWith('bob-')
        ? bobRunProvider
        : damRunProvider
    }
    return activeProvider === 'bob' ? bobRunProvider : damRunProvider
  }

  const cliAdapter: DamCliAdapter = {
    listAgents(opts) {
      return activeCliAdapter().listAgents(opts)
    },
    listPendingApprovals(opts) {
      return activeCliAdapter().listPendingApprovals(opts)
    },
    listSessions(agentId, opts) {
      return activeCliAdapter().listSessions(agentId, opts)
    },
    getCliVersion(opts) {
      return activeCliAdapter().getCliVersion(opts)
    },
    getDetectedVersions() {
      return activeCliAdapter().getDetectedVersions()
    },
  }

  const runProvider: RunProviderAdapter = {
    submit(input) {
      return (activeProvider === 'bob' ? bobRunProvider : damRunProvider).submit(input)
    },
    cancel(input) {
      return selectRunProviderForSession(input).cancel(input)
    },
    reconcile(input) {
      return selectRunProviderForSession(input).reconcile(input)
    },
    getUsage(input) {
      return selectRunProviderForSession(input).getUsage(input)
    },
  }

  return {
    getState,
    setProvider,
    cliAdapter,
    runProvider,
  }
}
