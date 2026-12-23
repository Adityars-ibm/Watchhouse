import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBobCliAdapter } from '../server/dam/bob-cli-adapter.ts'
import { DEFAULT_BOB_AGENTS, createBobRunProvider } from '../server/runs/bob-run-provider.ts'
import { createRuntimeController } from '../server/runtime-provider.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createRunSupervisor, fullRunControlCapabilities } from '../server/runs/supervisor.ts'
import { createSessionManager } from '../server/auth.ts'
import { createOfficeServer } from '../server/index.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createRoomsStore } from '../server/store/rooms-store.ts'
import { createRoomsService } from '../server/rooms/service.ts'
import { createMemoryService } from '../server/memory/service.ts'
import { createOnboarding } from '../server/onboarding/service.ts'

function writeMockBobShim(dir) {
  const shimPath = join(dir, 'bob')
  const script = `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args.includes('--version')) {
  process.stdout.write('bob 0.1.0-mock\\n')
  process.exit(0)
}
if (args[0] === 'run') {
  const payload = {
    type: 'result',
    timestamp: new Date().toISOString(),
    status: 'success',
    stats: {
      task_id: 'mock-task-1',
      duration_ms: 12,
      session_costs: 0.01,
      max_cost: 0,
      tool_calls: 0,
    },
    last_message: 'Mock Bob completed assignment cleanly.',
  }
  process.stdout.write(JSON.stringify(payload) + '\\n')
  process.exit(0)
}
process.stderr.write('unsupported mock bob args\\n')
process.exit(1)
`
  writeFileSync(shimPath, script, { encoding: 'utf8' })
  chmodSync(shimPath, 0o755)
  return shimPath
}

function waitForExit(proc, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.kill('SIGKILL')
      resolve(null)
    }, timeoutMs)
    proc.once('exit', (code) => {
      clearTimeout(timer)
      resolve(code)
    })
  })
}

async function waitForHealth(baseUrl, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`)
      if (res.ok) return await res.json()
    } catch {
      // Server still starting.
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/v1/health`)
}

test('live server/index.ts boots cleanly with mock Bob shim and serves health + auth', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'watchhouse-live-wire-'))
  const shim = writeMockBobShim(dir)
  const dbPath = join(dir, 'watchhouse.sqlite')
  const port = 18900 + Math.floor(Math.random() * 900)
  const ownerSecret = 'live-wiring-test-secret-012345'
  const baseUrl = `http://127.0.0.1:${port}`

  const child = spawn(
    process.execPath,
    ['--experimental-strip-types', 'server/index.ts'],
    {
      env: {
        ...process.env,
        WATCHHOUSE_API_HOST: '127.0.0.1',
        WATCHHOUSE_API_PORT: String(port),
        WATCHHOUSE_DEV_PORT: '5173',
        WATCHHOUSE_DB_PATH: dbPath,
        WATCHHOUSE_OWNER_SECRET: ownerSecret,
        WATCHHOUSE_PROVIDER: 'bob',
        WATCHHOUSE_BOB_BIN: shim,
        WATCHHOUSE_MANAGER: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )

  try {
    const health = await waitForHealth(baseUrl)
    assert.equal(health.ok, true)

    const unauthOffice = await fetch(`${baseUrl}/api/v1/office`)
    assert.equal(unauthOffice.status, 401)

    const authRes = await fetch(`${baseUrl}/api/v1/auth/session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerSecret}` },
    })
    assert.equal(authRes.status, 200)
    const cookie = authRes.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)

    const officeRes = await fetch(`${baseUrl}/api/v1/office`, {
      headers: { Cookie: cookie },
    })
    assert.equal(officeRes.status, 200)
    assert.equal(officeRes.headers.get('cache-control'), 'no-store')

    const portfolioRes = await fetch(`${baseUrl}/api/v1/onboarding/portfolio`, {
      headers: { Cookie: cookie },
    })
    assert.equal(portfolioRes.status, 200)
    const portfolioJson = await portfolioRes.json()
    assert.equal(portfolioJson.runtime?.provider, 'bob')
  } finally {
    child.kill('SIGTERM')
    await waitForExit(child)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('live server/index.ts boots in UI setup mode when WATCHHOUSE_OWNER_SECRET is unset', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'watchhouse-live-setup-'))
  const shim = writeMockBobShim(dir)
  const dbPath = join(dir, 'watchhouse.sqlite')
  const port = 19900 + Math.floor(Math.random() * 900)
  const baseUrl = `http://127.0.0.1:${port}`
  const env = { ...process.env }
  delete env.WATCHHOUSE_OWNER_SECRET

  const child = spawn(
    process.execPath,
    ['--experimental-strip-types', 'server/index.ts'],
    {
      env: {
        ...env,
        WATCHHOUSE_API_HOST: '127.0.0.1',
        WATCHHOUSE_API_PORT: String(port),
        WATCHHOUSE_DEV_PORT: '5173',
        WATCHHOUSE_DB_PATH: dbPath,
        WATCHHOUSE_PROVIDER: 'bob',
        WATCHHOUSE_BOB_BIN: shim,
        WATCHHOUSE_MANAGER: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )

  let stdout = ''
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString('utf8')
  })

  try {
    await waitForHealth(baseUrl)
    const statusRes = await fetch(`${baseUrl}/api/v1/auth/status`)
    assert.equal(statusRes.status, 200)
    assert.deepEqual(await statusRes.json(), {
      mode: 'local',
      setupRequired: true,
      authenticated: false,
    })
    assert.match(stdout, /"secretSource":"setup_required"/)

    const setupRes = await fetch(`${baseUrl}/api/v1/auth/setup`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ remember: true }),
    })
    assert.equal(setupRes.status, 200)
    const setupJson = await setupRes.json()
    assert.match(setupJson.secret, /^wh-[0-9a-f]{32}$/)
    const cookie = setupRes.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)

    const officeRes = await fetch(`${baseUrl}/api/v1/office`, {
      headers: { Cookie: cookie },
    })
    assert.equal(officeRes.status, 200)
  } finally {
    child.kill('SIGTERM')
    await waitForExit(child)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Bob Shell end-to-end wiring: sign-in -> onboarding -> room -> run dispatch -> completion', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'watchhouse-bob-e2e-'))
  const shim = writeMockBobShim(dir)
  const dbPath = join(dir, 'watchhouse.sqlite')
  const ownerId = 'local-owner'
  const ownerSecret = 'bob-flow-secret-987654'

  const registryStore = openRegistryStore({ dbPath })
  const runStore = createRunControlStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const memoryInboxStore = createMemoryInboxStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const roomsStore = createRoomsStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })

  let onExitReconcile = () => {}
  const bobRunProvider = createBobRunProvider({
    allowedAgentIds: DEFAULT_BOB_AGENTS,
    bobBin: shim,
    workspaceRoot: join(dir, 'workspaces'),
    persistSessions: false,
    onSessionStateChange: (event) => {
      if (event.state !== 'running') {
        onExitReconcile(event.runId)
      }
    },
  })
  const bobCliAdapter = createBobCliAdapter({
    bobBin: shim,
    getAgents: () => bobRunProvider.getObservedAgents(),
    getSessions: (agentId) => bobRunProvider.getObservedSessions(agentId),
  })
  const runtimeController = createRuntimeController({
    store: registryStore,
    damAdapter: bobCliAdapter,
    bobAdapter: bobCliAdapter,
    damRunProvider: bobRunProvider,
    bobRunProvider,
    defaultProvider: 'bob',
    damAvailable: false,
    bobAvailable: true,
    isBobSession: (sessionId) => bobRunProvider.hasSession(sessionId),
  })

  const supervisor = createRunSupervisor({
    registryStore,
    runStore,
    inboxStore: memoryInboxStore,
    provider: runtimeController.runProvider,
    runtime: runtimeController.runtime,
    capabilities: () => fullRunControlCapabilities(),
    enforceBudgetLimits: true,
  })
  onExitReconcile = (runId) => {
    void supervisor.reconcileRunInternal(runId).catch(() => {})
  }

  const registry = createRegistryService({
    store: registryStore,
    discoveredAgentIds: [...DEFAULT_BOB_AGENTS],
  })
  const memory = createMemoryService({
    store: memoryInboxStore,
    registryStore,
  })
  const rooms = createRoomsService({
    store: roomsStore,
    registryStore,
    inboxStore: memoryInboxStore,
    memoryStore: memoryInboxStore,
  })
  const onboarding = createOnboarding({
    ownerId,
    store: registryStore,
    registry,
    memory,
    reader: {
      configured: false,
      list: () => [],
      scan: async () => {
        throw new Error('scan not used')
      },
    },
    planning: {
      enabled: true,
      live: true,
      enforced: true,
      sandboxAgent: (a) => a,
      runtime: runtimeController.runtime,
      rooms,
      registry,
      runs: supervisor,
      store: registryStore,
      runStore,
    },
    observing: () => true,
    getRuntime: () => runtimeController.getState(),
  })
  const sessionManager = createSessionManager({
    bootstrapSecret: ownerSecret,
    ownerId,
  })

  const handle = createOfficeServer({
    host: '127.0.0.1',
    port: 0,
    allowedOrigins: new Set(),
    poller: {
      getSnapshotForOwner: () => ({
        schemaVersion: 1,
        source: 'live',
        snapshotAt: new Date().toISOString(),
        projects: [],
      }),
      isReady: () => true,
      getHealth: () => ({ ok: true, hasCompletedPoll: true, lastError: null }),
      getDiscoveredAgents: () => bobRunProvider.getObservedAgents(),
    },
    sessionManager,
    registry,
    runSupervisor: supervisor,
    rooms,
    onboarding,
  })

  const bound = await handle.listen()
  const baseUrl = `http://127.0.0.1:${bound.port}`

  try {
    // 1. Owner sign-in
    const authRes = await fetch(`${baseUrl}/api/v1/auth/session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerSecret}` },
    })
    assert.equal(authRes.status, 200)
    const cookie = authRes.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)

    // 2. Onboarding: preview -> confirm an idea project
    const snap0 = registry.getSnapshot()
    const previewRes = await fetch(`${baseUrl}/api/v1/onboarding/preview`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        revision: snap0.revision,
        draftId: null,
        projectId: null,
        name: 'Bob Smoke Project',
        goal: 'Validate live wiring from sign-in through Bob run completion.',
        decisions: [],
      }),
    })
    assert.equal(previewRes.status, 200, await previewRes.clone().text())
    const preview = await previewRes.json()
    assert.ok(preview.previewId)

    const confirmRes = await fetch(`${baseUrl}/api/v1/onboarding/confirm`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        previewId: preview.previewId,
        idempotencyKey: 'live-wire-confirm-1',
      }),
    })
    assert.equal(confirmRes.status, 200, await confirmRes.clone().text())
    const confirmed = await confirmRes.json()
    const projectId = confirmed.projectId
    assert.ok(projectId)

    // 3. Configure project autonomy + binding in Registry
    const snap = registry.getSnapshot()
    const nextProject = snap.projects.find((p) => p.id === projectId)
    assert.ok(nextProject)

    const desired = {
      projects: [
        ...snap.projects.filter((p) => p.id !== projectId),
        {
          ...nextProject,
          autonomyLevel: 2,
          limits: {
            ...nextProject.limits,
            maxSpendUsd: 0,
            maxTokens: 0,
            maxConcurrentRuns: 2,
            allowedActions: ['observe', 'read_repo', 'propose_patch'],
          },
        },
      ],
      profiles: [
        ...snap.profiles,
        {
          id: 'bob-mgr',
          name: 'Bob Manager',
          revision: 1,
          defaultRole: 'manager',
          personality: {
            version: '1.0.0',
            voice: 'Concise and clear.',
            values: ['correctness'],
            workingStyle: 'Direct and verifiable.',
            reviewLens: 'Scope and completion.',
            escalationCues: ['blocker'],
          },
          preset: 'balanced',
          skills: [],
          maxConcurrentRuns: 2,
          reservedReviewPercent: 0,
        },
      ],
      bindings: [
        ...snap.bindings,
        {
          bindingId: 'bind-bob-mgr',
          projectId,
          profileId: 'bob-mgr',
          damAgentId: 'bob-manager',
          role: 'manager',
          flavour: {
            id: 'standard',
            version: '1.0.0',
            label: 'Standard',
            additionalEvidence: [],
            instructionsSummary: 'Standard manager workflow.',
          },
          reviewMode: 'active',
          status: 'active',
          isolation: {
            boundaryId: 'env-bob-smoke-01',
            workspaceType: 'container',
            credentialBoundary: 'isolated',
            proof: 'mock-bob-shim:isolated-v1',
            verified: true,
          },
          pinnedRevision: snap.revision,
          retiredAt: null,
          retirementReason: null,
        },
      ],
    }
    const planRes = registry.plan(desired)
    assert.equal(planRes.canApply, true, JSON.stringify(planRes.violations))
    registry.apply({
      ...desired,
      expectedRevision: snap.revision,
      idempotencyKey: 'live-wire-apply-1',
    })

    // 4. Open a meeting room
    const roomRes = await fetch(`${baseUrl}/api/v1/rooms`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        projectId,
        workRef: 'work-smoke-1',
        kind: 'planning',
        title: 'Kickoff planning room',
        question: 'Confirm smoke wiring?',
        presenterId: 'bob-mgr',
        presenterEvidence: [],
        requiredRoles: ['manager'],
        challengerId: 'bob-mgr',
        deadlineAt: new Date(Date.now() + 86_400_000).toISOString(),
        outcomeRule: 'Consensus among required roles.',
        idempotencyKey: 'live-wire-room-1',
      }),
    })
    assert.equal(roomRes.status, 200, await roomRes.clone().text())
    const roomPayload = await roomRes.json()
    assert.ok(roomPayload.room?.id ?? roomPayload.room?.roomId ?? roomPayload.roomId, JSON.stringify(roomPayload))

    // 5. Dispatch a real Bob subprocess run through HTTP API
    const dispatchRes = await fetch(`${baseUrl}/api/v1/runs/dispatch`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        projectId,
        bindingId: 'bind-bob-mgr',
        taskLabel: 'Smoke verify Bob shim run',
        room: 'management',
        idempotencyKey: 'live-wire-run-1',
      }),
    })
    assert.equal(dispatchRes.status, 200, await dispatchRes.clone().text())
    const dispatched = await dispatchRes.json()
    const runObj = dispatched.run ?? dispatched.assignment ?? dispatched
    const runId = runObj?.runId ?? runObj?.id
    assert.ok(runId, JSON.stringify(dispatched))

    // 6. Claim and execute the queued run via the mock Bob subprocess shim, then wait for completion
    const claimed = await supervisor.claimAndExecuteNext('live-supervisor')
    assert.equal(claimed.claimed, true)

    let finalState = claimed.run?.state ?? runObj.state ?? 'queued'
    let lastDetail = null
    const deadline = Date.now() + 5000
    while (finalState !== 'completed' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50))
      await supervisor.reconcileRunInternal(runId)
      const detailRes = await fetch(`${baseUrl}/api/v1/runs/${encodeURIComponent(runId)}`, {
        headers: { Cookie: cookie },
      })
      assert.equal(detailRes.status, 200)
      const detail = await detailRes.json()
      lastDetail = detail
      finalState = detail.run?.state ?? detail.assignment?.state ?? detail.state
    }
    assert.equal(finalState, 'completed', JSON.stringify(lastDetail))
    assert.equal(lastDetail.finalText, 'Mock Bob completed assignment cleanly.')
  } finally {
    await handle.close()
    registryStore.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
