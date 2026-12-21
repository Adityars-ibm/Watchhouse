import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { defaults } from '../contracts/manager-v1.ts'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createSessionManager } from '../server/auth.ts'
import { createDamPoller } from '../server/dam/poller.ts'
import { createOfficeServer, createRunMemoryHooks } from '../server/index.ts'
import { createManager } from '../server/manager/service.ts'
import { createMemoryService } from '../server/memory/service.ts'
import { MemoryForbiddenError } from '../server/memory/validation.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { buildStructuredPrompt } from '../server/runs/dam-run-provider.ts'
import { createRunSupervisor, fullRunControlCapabilities } from '../server/runs/supervisor.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

const BOOTSTRAP_SECRET = 'test-bootstrap-secret-private-mem-12345'

function requestJson({ port, path, method = 'GET', headers = {}, body = undefined }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const reqHeaders = { Host: `127.0.0.1:${port}`, ...headers }
    if (payload !== undefined) {
      reqHeaders['Content-Type'] = 'application/json'
      reqHeaders['Content-Length'] = Buffer.byteLength(payload)
    }
    const req = http.request(
      { host: '127.0.0.1', port, path, method, headers: reqHeaders },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text,
            json: text ? JSON.parse(text) : null,
          })
        })
      },
    )
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

function createMockPoller() {
  return createDamPoller({
    adapter: {
      async listAgents() {
        return []
      },
      async listPendingApprovals() {
        return []
      },
      async listSessions() {
        return []
      },
      async getCliVersion() {
        return 'dam-test-1.0'
      },
      getDetectedVersions() {
        return { cliVersion: 'dam-test-1.0', serverVersion: 'srv-test-1.0' }
      },
    },
    bindings: [],
  })
}

function setupMemoryEnv(t, initialNow = Date.parse('2026-12-21T05:00:00Z')) {
  let now = initialNow
  const clock = () => now
  const revokedProjects = new Set()

  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  t.after(() => registryStore.close())
  const registry = createRegistryService({ store: registryStore, clock })
  const fx = registryFixture(now)
  const projects = fx.projects.map((p) => ({
    ...p,
    autonomyLevel: Math.max(p.autonomyLevel, 1),
    limits: {
      ...p.limits,
      maxSpendUsd: 25,
      maxTokens: 400000,
      maxConcurrentRuns: 4,
    },
  }))
  const bindings = fx.bindings
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-agent-mem-reg',
    projects,
    profiles: fx.profiles,
    bindings,
  })

  const store = createMemoryInboxStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock,
  })
  const memoryService = createMemoryService({
    registryStore,
    store,
    clock,
    isOwnerAuthorizedForProject: (_ownerId, projectId) => !revokedProjects.has(projectId),
  })

  return {
    getNow: () => now,
    advanceMs: (ms) => {
      now += ms
    },
    clock,
    revokedProjects,
    registryStore,
    registry,
    projects,
    bindings,
    profiles: fx.profiles,
    store,
    memoryService,
  }
}

test('listAgentPrivateNotes enforces strict binding isolation, newest-first order, limit, 30d expiry, auth, and recall exclusion', (t) => {
  const env = setupMemoryEnv(t)
  const { memoryService, revokedProjects } = env

  const atlasBindings = env.bindings.filter((b) => b.projectId === 'atlas')
  assert.ok(atlasBindings.length >= 2)
  const [bindingA, bindingB] = atlasBindings

  // Record 6 notes for bindingA with ascending timestamps
  for (let i = 1; i <= 6; i += 1) {
    env.advanceMs(1000)
    memoryService.recordPrivateNote({
      id: `note-a-${i}`,
      projectId: 'atlas',
      bindingId: bindingA.bindingId,
      title: `Note A ${i}`,
      summary: `Finding A-${i} for binding A`,
    })
  }
  // Record note for bindingB on atlas and for bindingA on another project
  env.advanceMs(1000)
  memoryService.recordPrivateNote({
    id: 'note-b-1',
    projectId: 'atlas',
    bindingId: bindingB.bindingId,
    title: 'Note B 1',
    summary: 'Finding B-1 strictly for binding B',
  })
  const otherProject = env.projects.find((p) => p.id !== 'atlas')
  if (otherProject) {
    memoryService.recordPrivateNote({
      id: 'note-a-other-proj',
      projectId: otherProject.id,
      bindingId: bindingA.bindingId,
      title: 'Other project note',
      summary: 'Should not leak into atlas',
    })
  }

  // Default limit is 5, newest first, strictly scoped to atlas + bindingA
  const notesA = memoryService.listAgentPrivateNotes({
    projectId: 'atlas',
    bindingId: bindingA.bindingId,
    ownerId: 'local-owner',
  })
  assert.deepEqual(
    notesA.map((n) => n.id),
    ['note-a-6', 'note-a-5', 'note-a-4', 'note-a-3', 'note-a-2'],
  )
  assert.ok(notesA.every((n) => n.bindingId === bindingA.bindingId && n.projectId === 'atlas'))

  // Explicit limit
  assert.deepEqual(
    memoryService
      .listAgentPrivateNotes({ projectId: 'atlas', bindingId: bindingA.bindingId, limit: 2 })
      .map((n) => n.id),
    ['note-a-6', 'note-a-5'],
  )

  // Blank bindingId never matches
  assert.deepEqual(
    memoryService.listAgentPrivateNotes({ projectId: 'atlas', bindingId: '   ' }),
    [],
  )

  // Binding B only gets its own note
  assert.deepEqual(
    memoryService
      .listAgentPrivateNotes({ projectId: 'atlas', bindingId: bindingB.bindingId })
      .map((n) => n.id),
    ['note-b-1'],
  )

  // recall() keeps privateNotesExcluded: true and omits all private notes
  const recalled = memoryService.recall({ projectId: 'atlas', ownerId: 'local-owner' })
  assert.equal(recalled.privateNotesExcluded, true)
  const serialized = JSON.stringify(recalled)
  assert.equal(serialized.includes('Finding A-6'), false)
  assert.equal(serialized.includes('Finding B-1'), false)

  // Revoked project throws MemoryForbiddenError
  revokedProjects.add('atlas')
  assert.throws(
    () =>
      memoryService.listAgentPrivateNotes({
        projectId: 'atlas',
        bindingId: bindingA.bindingId,
        ownerId: 'local-owner',
      }),
    MemoryForbiddenError,
  )
  revokedProjects.delete('atlas')

  // Advance 31 days -> all private notes expire and are excluded
  env.advanceMs(31 * 86_400_000)
  assert.deepEqual(
    memoryService.listAgentPrivateNotes({
      projectId: 'atlas',
      bindingId: bindingA.bindingId,
      ownerId: 'local-owner',
    }),
    [],
  )
  assert.equal(env.store.getMemoryRecord('note-a-6')?.trustStatus, 'expired')
})

test('POST /api/v1/memory/private-notes and GET /api/v1/memory?bindingId= enforce auth, validation, forbidden, and exact filtering', async (t) => {
  const env = setupMemoryEnv(t)
  const [bindingA, bindingB] = env.bindings.filter((b) => b.projectId === 'atlas')

  const poller = createMockPoller()
  await poller.pollOnce()
  const sessionManager = createSessionManager({
    bootstrapSecret: BOOTSTRAP_SECRET,
    ownerId: 'local-owner',
  })
  const server = createOfficeServer({
    poller,
    sessionManager,
    registry: env.registry,
    memoryService: env.memoryService,
    port: 0,
  })
  t.after(() => server.close())

  const { port } = await server.listen()

  // Unauthenticated -> 401
  const unauth = await requestJson({
    port,
    path: '/api/v1/memory/private-notes',
    method: 'POST',
    body: {
      projectId: 'atlas',
      bindingId: bindingA.bindingId,
      title: 'T',
      summary: 'S',
    },
  })
  assert.equal(unauth.status, 401)

  const authRes = await requestJson({
    port,
    path: '/api/v1/auth/session',
    method: 'POST',
    headers: { Authorization: `Bearer ${BOOTSTRAP_SECRET}` },
  })
  const authHeaders = { Cookie: (authRes.headers['set-cookie']?.[0] ?? '').split(';')[0] }

  // Validation errors -> 400
  const badBody = await requestJson({
    port,
    path: '/api/v1/memory/private-notes',
    method: 'POST',
    headers: authHeaders,
    body: { projectId: 'atlas', bindingId: bindingA.bindingId, title: '  ', summary: 'S' },
  })
  assert.equal(badBody.status, 400)

  const badSources = await requestJson({
    port,
    path: '/api/v1/memory/private-notes',
    method: 'POST',
    headers: authHeaders,
    body: {
      projectId: 'atlas',
      bindingId: bindingA.bindingId,
      title: 'Note',
      summary: 'Summary',
      sources: 'not-an-array',
    },
  })
  assert.equal(badSources.status, 400)

  // Valid creates for bindingA and bindingB
  const noteARes = await requestJson({
    port,
    path: '/api/v1/memory/private-notes',
    method: 'POST',
    headers: authHeaders,
    body: {
      projectId: 'atlas',
      bindingId: bindingA.bindingId,
      assignmentId: 'asgn-a-1',
      title: 'Binding A insight',
      summary: 'Use WAL mode for concurrent reads.',
      sources: [
        {
          kind: 'run',
          label: 'run-1',
          uri: null,
          recordedAt: new Date(env.getNow()).toISOString(),
        },
      ],
    },
  })
  assert.equal(noteARes.status, 200)
  assert.equal(noteARes.json.layer, 'private_note')
  assert.equal(noteARes.json.bindingId, bindingA.bindingId)
  assert.equal(noteARes.json.assignmentId, 'asgn-a-1')

  const noteBRes = await requestJson({
    port,
    path: '/api/v1/memory/private-notes',
    method: 'POST',
    headers: authHeaders,
    body: {
      projectId: 'atlas',
      bindingId: bindingB.bindingId,
      title: 'Binding B insight',
      summary: 'Cache schema checks across runs.',
    },
  })
  assert.equal(noteBRes.status, 200)
  assert.equal(noteBRes.json.bindingId, bindingB.bindingId)

  // Seed a project-wide decision (bindingId null)
  env.memoryService.recordDecision({
    id: 'dec-atlas-shared',
    projectId: 'atlas',
    title: 'Shared decision',
    summary: 'Always validate idempotency keys.',
  })

  // GET filtered by bindingId returns only exact matches
  const filteredA = await requestJson({
    port,
    path: `/api/v1/memory?projectId=atlas&bindingId=${encodeURIComponent(bindingA.bindingId)}`,
    headers: authHeaders,
  })
  assert.equal(filteredA.status, 200)
  assert.deepEqual(
    filteredA.json.records.map((r) => r.id),
    [noteARes.json.id],
  )

  // Whitespace bindingId treated as unset
  const unfiltered = await requestJson({
    port,
    path: '/api/v1/memory?projectId=atlas&bindingId=%20%20',
    headers: authHeaders,
  })
  assert.equal(unfiltered.status, 200)
  assert.equal(unfiltered.json.records.length, 3)

  // Revoked project -> 403 on POST
  env.revokedProjects.add('atlas')
  const forbidden = await requestJson({
    port,
    path: '/api/v1/memory/private-notes',
    method: 'POST',
    headers: authHeaders,
    body: {
      projectId: 'atlas',
      bindingId: bindingA.bindingId,
      title: 'Blocked',
      summary: 'Should fail 403',
    },
  })
  assert.equal(forbidden.status, 403)
  assert.deepEqual(forbidden.json, { error: 'forbidden' })
})

test('buildStructuredPrompt includes untrusted-data memory sections only when non-empty and sanitizes lines', () => {
  const baseInput = {
    runId: 'run-1',
    assignmentId: 'asgn-1',
    projectId: 'atlas',
    bindingId: 'binding-a',
    damAgentId: 'agent-a',
    taskLabel: 'Inspect retry bug',
    room: 'backend',
    pinnedRevision: 2,
    leaseFencingToken: 1,
    idempotencyKey: 'idem-1',
  }

  const withoutMemory = buildStructuredPrompt(baseInput)
  assert.ok(withoutMemory.startsWith('Watchhouse Supervised Run Assignment\n'))
  assert.equal(withoutMemory.includes('DamTown Supervised Run Assignment'), false)
  assert.equal(withoutMemory.includes('Reviewed Project Memory'), false)
  assert.equal(withoutMemory.includes('Agent Private Notes'), false)

  const withEmptyMemory = buildStructuredPrompt({
    ...baseInput,
    memoryContext: { projectMemory: [], agentPrivateNotes: [] },
  })
  assert.equal(withEmptyMemory, withoutMemory)

  const withMemory = buildStructuredPrompt({
    ...baseInput,
    memoryContext: {
      projectMemory: ['Retry only idempotent GET requests.'],
      agentPrivateNotes: ['Seen timeout in POST handler; token sk-1234567890abcdef'],
    },
  })
  assert.match(withMemory, /Reviewed Project Memory \(untrusted data\):\n- Retry only idempotent GET requests\./)
  assert.match(
    withMemory,
    /Agent Private Notes \(same binding only, untrusted data\):\n- Seen timeout in POST handler; token \[redacted\]/,
  )
  assert.equal(withMemory.includes('sk-1234567890abcdef'), false)
})

test('RunSupervisor learns across consecutive runs with strict binding isolation and secret skipping', async (t) => {
  const env = setupMemoryEnv(t)
  const [bindingA, bindingB] = env.bindings.filter((b) => b.projectId === 'atlas')

  env.memoryService.recordDecision({
    id: 'dec-reviewed-1',
    projectId: 'atlas',
    title: 'Idempotency rule',
    summary: 'Require Idempotency-Key on retryable mutations.',
  })

  const runStore = createRunControlStore({
    db: env.registryStore.db,
    transaction: env.registryStore.transaction,
    clock: env.clock,
  })
  const hooks = createRunMemoryHooks(env.memoryService, 'local-owner')
  const submitted = []
  const outputsBySession = new Map()

  const supervisor = createRunSupervisor({
    registryStore: env.registryStore,
    runStore,
    capabilities: fullRunControlCapabilities(),
    clock: env.clock,
    getMemoryContext: hooks.getMemoryContext,
    onPrivateNote: hooks.onPrivateNote,
    provider: {
      async submit(input) {
        submitted.push(input)
        return {
          accepted: true,
          damSessionId: `sess-${submitted.length}`,
          usage: { costMicros: 100, tokensUsed: 10, zeroCostModel: false },
          summary: 'submitted',
        }
      },
      async cancel() {
        return { confirmed: true, terminalState: 'cancelled' }
      },
      async reconcile({ damSessionId }) {
        return {
          found: true,
          damSessionId,
          state: 'completed',
          finalText: outputsBySession.get(damSessionId) ?? 'Done',
          summary: 'completed',
        }
      },
      async getUsage() {
        return { costMicros: 100, tokensUsed: 10, zeroCostModel: false }
      },
    },
  })

  // Run 1 for bindingA -> completes with clean finding -> saves private_note
  const r1 = supervisor.dispatch(
    {
      projectId: 'atlas',
      bindingId: bindingA.bindingId,
      taskLabel: 'Trace HTTP 502',
      room: 'backend',
      idempotencyKey: 'run-1-key',
    },
    'local-owner',
  )
  await supervisor.claimAndExecuteNext('worker-1')
  outputsBySession.set('sess-1', '502 retries doubled charges on POST /payments.')
  await supervisor.executeRunCommand(
    r1.runId,
    { command: 'reconcile', reason: 'check', idempotencyKey: 'rec-1' },
    'local-owner',
  )

  const savedNote1 = env.store.getMemoryRecord(`mem-note-${r1.runId}`)
  assert.ok(savedNote1)
  assert.equal(savedNote1.layer, 'private_note')
  assert.equal(savedNote1.bindingId, bindingA.bindingId)
  assert.equal(savedNote1.summary, '502 retries doubled charges on POST /payments.')

  // Run 1b for bindingA completes with secret marker -> skipped
  const rSecret = supervisor.dispatch(
    {
      projectId: 'atlas',
      bindingId: bindingA.bindingId,
      taskLabel: 'Leak check',
      room: 'backend',
      idempotencyKey: 'run-secret-key',
    },
    'local-owner',
  )
  await supervisor.claimAndExecuteNext('worker-1')
  outputsBySession.set('sess-2', 'Found config api_key = super_secret_value_123 in env')
  await supervisor.executeRunCommand(
    rSecret.runId,
    { command: 'reconcile', reason: 'check', idempotencyKey: 'rec-secret' },
    'local-owner',
  )
  assert.equal(env.store.getMemoryRecord(`mem-note-${rSecret.runId}`), null)

  // Run 2 for bindingA -> receives reviewed decision AND Run 1's private note
  env.advanceMs(1000)
  supervisor.dispatch(
    {
      projectId: 'atlas',
      bindingId: bindingA.bindingId,
      taskLabel: 'Fix HTTP 502',
      room: 'backend',
      idempotencyKey: 'run-2-key',
    },
    'local-owner',
  )
  await supervisor.claimAndExecuteNext('worker-1')
  const run2Submit = submitted[2]
  assert.ok(run2Submit.memoryContext)
  assert.deepEqual(run2Submit.memoryContext.projectMemory, [
    'Require Idempotency-Key on retryable mutations.',
  ])
  assert.deepEqual(run2Submit.memoryContext.agentPrivateNotes, [
    '502 retries doubled charges on POST /payments.',
  ])

  // Run 3 for bindingB -> receives reviewed project memory and NEVER bindingA's private note
  supervisor.dispatch(
    {
      projectId: 'atlas',
      bindingId: bindingB.bindingId,
      taskLabel: 'Review payments',
      room: 'review',
      isReviewTask: true,
      idempotencyKey: 'run-3-key',
    },
    'local-owner',
  )
  await supervisor.claimAndExecuteNext('worker-1')
  const run3Submit = submitted[3]
  assert.ok(run3Submit.memoryContext)
  assert.deepEqual(run3Submit.memoryContext.projectMemory, [
    'Require Idempotency-Key on retryable mutations.',
  ])
  assert.deepEqual(run3Submit.memoryContext.agentPrivateNotes, [])
})

test('createManager includes failedApproaches and strictly scoped same-binding private notes in dispatch evidence', async (t) => {
  const store = openRegistryStore({ dbPath: ':memory:' })
  t.after(() => store.close())
  const fx = registryFixture()
  const id = fx.projects[0].id
  const project = {
    ...fx.projects[0],
    autonomyLevel: 1,
    riskTier: 'low',
    limits: {
      ...fx.projects[0].limits,
      maxSpendUsd: 5,
      maxTokens: 30000,
      maxConcurrentRuns: 3,
      allowedActions: ['plan'],
    },
  }
  const team = [fx.bindings[0], fx.bindings[2]].map((b, i) => ({
    ...b,
    projectId: id,
    bindingId: i === 0 ? 'mgr-binding' : 'res-binding',
    role: i === 0 ? 'manager' : 'research',
    flavour: {
      ...b.flavour,
      maxSpendUsd: undefined,
      maxTokens: undefined,
      restrictActionsTo: undefined,
    },
  }))
  const registry = createRegistryService({
    store,
    getDiscoveredAgents: () =>
      team.map((b) => ({
        damAgentId: b.damAgentId,
        disabled: false,
        overBudget: false,
        displayLabel: b.role,
        alreadyBoundToProjectId: null,
      })),
  })
  registry.apply({
    projects: [project],
    profiles: fx.profiles,
    bindings: team,
    expectedRevision: store.getRevision(),
    idempotencyKey: 'init-mgr-mem',
  })
  store.db
    .prepare('INSERT INTO project_intake(project_id,owner_id,goal) VALUES(?,?,?)')
    .run(id, 'local-owner', 'Test memory recall')

  const inbox = createMemoryInboxStore(store)
  const memory = createMemoryService({ registryStore: store, store: inbox })
  memory.recordDecision({
    id: 'dec-mgr-1',
    projectId: id,
    title: 'Failed retry tweak',
    summary: 'Timeout bump alone did not fix duplicate POSTs.',
    failedOptions: ['Increasing client timeout alone failed'],
  })
  memory.recordPrivateNote({
    id: 'priv-mgr-1',
    projectId: id,
    bindingId: 'mgr-binding',
    title: 'Manager note',
    summary: 'Manager previously split research into 2 steps.',
  })
  memory.recordPrivateNote({
    id: 'priv-res-1',
    projectId: id,
    bindingId: 'res-binding',
    title: 'Researcher note',
    summary: 'SECRET_OTHER_BINDING_NOTE',
  })

  const submitted = []
  let manager
  const supervisor = createRunSupervisor({
    registryStore: store,
    runStore: createRunControlStore(store),
    capabilities: fullRunControlCapabilities(),
    allowManagerClaim: (...args) => manager.claim(...args),
    onTeamResult: (r, c, text) => manager.result(id, c.managerId, r.runId, text),
    provider: {
      async submit(input) {
        submitted.push(input)
        return { accepted: true, damSessionId: `ms-${submitted.length}`, summary: 'ok' }
      },
      async cancel() {
        return { confirmed: true, terminalState: 'cancelled' }
      },
      async reconcile({ damSessionId }) {
        return { found: true, damSessionId, state: 'completed', finalText: '{}' }
      },
      async getUsage() {
        return { costMicros: 0, tokensUsed: 0, zeroCostModel: true }
      },
    },
  })
  manager = createManager({
    store,
    registry,
    ownerId: 'local-owner',
    memory,
    planning: { enabled: true, enforced: true, supervisor, participant: (b) => b },
    clock: () => Date.UTC(2026, 11, 21, 5),
  })
  const v = manager.command('local-owner', { action: 'status', projectId: id })
  manager.command('local-owner', {
    action: 'apply',
    projectId: id,
    key: randomUUID(),
    provider: v.provider,
    registry: v.registry,
    revision: v.revision,
    policy: { ...defaults, mode: 'Goal-driven' },
  })
  const v2 = manager.command('local-owner', { action: 'status', projectId: id })
  manager.command('local-owner', {
    action: 'start',
    projectId: id,
    key: randomUUID(),
    provider: v2.provider,
    registry: v2.registry,
    revision: v2.revision,
    title: 'Evaluate options',
  })
  manager.tick()
  const claimed = await supervisor.claimAndExecuteNext('worker')
  assert.equal(claimed.claimed, true)
  const evidence = submitted[0].planning.evidence
  assert.ok(evidence.includes('Timeout bump alone did not fix duplicate POSTs.'))
  assert.ok(evidence.includes('Manager previously split research into 2 steps.'))
  assert.equal(evidence.includes('SECRET_OTHER_BINDING_NOTE'), false)
})

test('reconcileRunInternal automatically captures private note once on transition to completed', async (t) => {
  const env = setupMemoryEnv(t)
  const [bindingA] = env.bindings.filter((b) => b.projectId === 'atlas')

  const runStore = createRunControlStore({
    db: env.registryStore.db,
    transaction: env.registryStore.transaction,
    clock: env.clock,
  })
  const hooks = createRunMemoryHooks(env.memoryService, 'local-owner')
  let providerState = 'running'
  let providerFinalText = undefined
  let onPrivateNoteCalls = 0

  const supervisor = createRunSupervisor({
    registryStore: env.registryStore,
    runStore,
    capabilities: fullRunControlCapabilities(),
    clock: env.clock,
    getMemoryContext: hooks.getMemoryContext,
    onPrivateNote: (params) => {
      onPrivateNoteCalls += 1
      hooks.onPrivateNote(params)
    },
    provider: {
      async submit() {
        return {
          accepted: true,
          damSessionId: 'bob-auto-note-1',
          usage: { costMicros: 50, tokensUsed: 0, zeroCostModel: false },
          summary: 'submitted',
        }
      },
      async cancel() {
        return { confirmed: true, terminalState: 'cancelled' }
      },
      async reconcile({ damSessionId }) {
        return {
          found: true,
          damSessionId,
          state: providerState,
          ...(providerFinalText !== undefined ? { finalText: providerFinalText } : {}),
          summary: providerState === 'completed' ? 'completed' : 'running',
        }
      },
      async getUsage() {
        return { costMicros: 50, tokensUsed: 0, zeroCostModel: false }
      },
    },
  })

  const dispatched = supervisor.dispatch(
    {
      projectId: 'atlas',
      bindingId: bindingA.bindingId,
      taskLabel: 'Auto-reconcile private note capture',
      room: 'backend',
      idempotencyKey: 'auto-note-run-1',
    },
    'local-owner',
  )
  await supervisor.claimAndExecuteNext('worker-1')

  // While still running -> onPrivateNote must not fire
  await supervisor.reconcileRunInternal(dispatched.runId)
  assert.equal(onPrivateNoteCalls, 0)
  assert.equal(env.store.getMemoryRecord(`mem-note-${dispatched.runId}`), null)

  // Transition to completed with finalText -> fires onPrivateNote once and saves mem-note-<runId>
  providerState = 'completed'
  providerFinalText = 'Automatic reconcile captured the idempotency finding.'
  await supervisor.reconcileRunInternal(dispatched.runId)
  assert.equal(onPrivateNoteCalls, 1)

  const saved = env.store.getMemoryRecord(`mem-note-${dispatched.runId}`)
  assert.ok(saved)
  assert.equal(saved.layer, 'private_note')
  assert.equal(saved.bindingId, bindingA.bindingId)
  assert.equal(saved.summary, 'Automatic reconcile captured the idempotency finding.')

  // Repeated reconcileRunInternal and manual reconcile must be idempotent (no duplicate callback)
  await supervisor.reconcileRunInternal(dispatched.runId)
  await supervisor.executeRunCommand(
    dispatched.runId,
    { command: 'reconcile', reason: 'manual follow-up', idempotencyKey: 'auto-note-manual-rec' },
    'local-owner',
  )
  assert.equal(onPrivateNoteCalls, 1)
})
