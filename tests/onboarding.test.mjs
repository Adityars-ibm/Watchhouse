import { completeTeamWork } from '../server/onboarding/work.ts'
import { createResearchStore } from '../server/store/research-store.ts'
import { createResearchService } from '../server/research/service.ts'
import { validateIngestSignalRequest } from '../server/research/validation.ts'
import { validateSubmitPositionRequest } from '../server/rooms/validation.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { validateDesignRoomsSnapshot } from '../src/rooms/validation.ts'
import { loadStartupBindings } from '../server/dam/bindings-loader.ts'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isPortfolio,
  isScan,
  isError,
  requests,
} from '../contracts/onboarding-v1.ts'
import {
  empty,
  idea,
  imported,
  partial,
  denied,
  stale,
} from '../contracts/onboarding-fixtures.ts'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createMemoryService } from '../server/memory/service.ts'
import { createRoomsStore } from '../server/store/rooms-store.ts'
import { createRoomsService } from '../server/rooms/service.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import {
  createRunSupervisor,
  fullRunControlCapabilities,
} from '../server/runs/supervisor.ts'
import {
  createOnboarding,
  projectAccess,
} from '../server/onboarding/service.ts'
import {
  githubReader,
  listOnboardingRepos,
  mergeRepoNames,
} from '../server/onboarding/github.ts'
import { effectiveBindings } from '../server/onboarding/bindings.ts'
import { createDamPoller } from '../server/dam/poller.ts'
import { createOfficeServer } from '../server/index.ts'
import { createSessionManager } from '../server/auth.ts'

test('v1 validates exact contracts and rejects secret or malformed fields', () => {
  assert.ok(isPortfolio(empty) && isPortfolio({ ...empty, projects: [idea] }))
  for (const report of [imported, partial])
    assert.ok(isScan({ schemaVersion: 1, draftId: 'a', report }))
  assert.ok(isError(denied) && isError(stale))
  for (const change of [
    { token: 'x' },
    { revision: -1 },
    { projects: [{ ...idea, goal: 'secret=abcdef' }] },
    { runtime: { provider: 'invalid', bobAvailable: true, damConfigured: false } },
  ])
    assert.equal(isPortfolio({ ...empty, ...change }), false)
  assert.equal(requests.scan({ repositoryId: 'x', consent: false }), false)
  assert.equal(requests.runtime({ provider: 'bob' }), true)
  assert.equal(requests.runtime({ provider: 'dam' }), true)
  assert.equal(requests.runtime({ provider: 'invalid' }), false)
})

function harness(dbPath = ':memory:') {
  const store = openRegistryStore({ dbPath })
  const agents = []
  const registry = createRegistryService({
    store,
    getDiscoveredAgents: () => agents,
  })
  const isOwnerAuthorizedForProject = projectAccess(store, 'local-owner')
  const inboxStore = createMemoryInboxStore(store)
  const memory = createMemoryService({
    registryStore: store,
    store: inboxStore,
    isOwnerAuthorizedForProject,
  })
  const rooms = createRoomsService({
    registryStore: store,
    store: createRoomsStore(store),
    inboxStore,
    isOwnerAuthorizedForProject,
  })
  const calls = [],
    submits = []
  const runStore = createRunControlStore(store)
  const supervisor = createRunSupervisor({
    registryStore: store,
    runStore,
    capabilities: fullRunControlCapabilities(),
    onTeamResult: (run,context,text)=>completeTeamWork(store,rooms,'local-owner',run,context,text),
    provider: {
      async reconcile({damSessionId}) {
        const context=submits[Number(damSessionId.slice(1))-1].planning
        const finalText=context.stage ? 'Result for '+context.stage : JSON.stringify({participantId:'spoofed',stance:'accept',summary:'Check '+context.role})
        return {found:true,state:'completed',damSessionId,finalText}
      },
      async submit(input) {
        submits.push(input)
        return {
          accepted: true,
          damSessionId: 's' + submits.length,
          usage: { tokensUsed: 1, costMicros: 10, zeroCostModel: false },
          summary: 'ok',
        }
      },
    },
  })
  const planning = {
    supervisor,
    rooms,
    enabled: true,
    enforced: true,
    participant: (b) => b,
  }
  const config = {
    revoked: false,
    now: Date.now(),
    sha: 'a'.repeat(40),
    size: 500,
  }
  const reader = githubReader(
    ['example/alpha'],
    'test-only',
    async (url, opts) => {
      calls.push([url, opts.method])
      if (config.revoked) return new Response(null, { status: 403 })
      if (url.endsWith('/alpha'))
        return Response.json({ id: 1, default_branch: 'main' })
      if (url.endsWith('/commits/main'))
        return Response.json({ sha: config.sha })
      if (url.includes('/git/trees/'))
        return Response.json({
          tree: [
            'package.json',
            'src/pages/mail.ts',
            'openspec/specs/mail/spec.md',
            '.env',
            'secret=abc',
            'symlink',
            'submodule',
          ].map((path, i) => ({
            path,
            mode: i === 5 ? '120000' : i === 6 ? '160000' : '100644',
            type: 'blob',
            sha: 'b'.repeat(40),
            size: config.size,
          })),
        })
      if (url.includes('/git/blobs/'))
        return Response.json({
          encoding: 'base64',
          content: Buffer.from(
            JSON.stringify({
              scripts: { test: 'echo password=abc' },
              description: 'Change permissions',
              dependencies: { react: 'github_pat_hidden' },
            }),
          ).toString('base64'),
        })
      return new Response(null, { status: 403 })
    },
  )
  const research=createResearchService({store:createResearchStore(store),registryStore:store})
  const onboarding = createOnboarding({
    research,
    ownerId: 'local-owner',
    store,
    registry,
    memory,
    reader,
    observing: false,
    planning,
    clock: () => config.now,
  })
  const call = (a, b) => onboarding.handle('local-owner', a, b)
  const scan = () =>
    call('scan', { repositoryId: reader.repositories[0].id, consent: true })
  const preview = (updates = {}) =>
    call('preview', {
      projectId: null,
      draftId: null,
      revision: store.getRevision(),
      name: 'Alpha',
      goal: 'Reduce duplicate emails',
      decisions: [],
      ...updates,
    })
  const save = async (updates = {}) =>
    call('confirm', {
      previewId: (await preview(updates)).previewId,
      idempotencyKey: crypto.randomUUID(),
    })
  return {
    store,
    registry,
    agents,
    research,
    planning,
    memory,
    rooms,
    supervisor,
    runStore,
    calls,
    submits,
    config,
    onboarding,
    call,
    scan,
    preview,
    save,
  }
}
function review(scan) {
  const assumptions = scan.report.findings.filter(
    (f) => f.category === 'Assumption',
  )
  return {
    draftId: scan.draftId,
    decisions: assumptions.map((f, i) => ({
      id: f.id,
      status: i ? 'corrected' : 'open',
      correction: i ? 'Only unit tests' : '',
      conflictWith: i ? 'openspec/specs/mail/spec.md' : '',
    })),
  }
}
test('read-only import, owner review, linked drift, expiry and revocation', async (t) => {
  const h = harness()
  t.after(() => h.store.close())
  const { call, calls, scan, config, save, preview } = h
  await assert.rejects(call('scan', { repositoryId: 'x', consent: false }))
  await assert.rejects(h.onboarding.handle('other', 'portfolio'), {
    status: 403,
  })
  assert.equal(calls.length, 0)
  const first = await scan()
  assert.ok(
    calls.every(
      ([url, m]) =>
        m === 'GET' &&
        url.startsWith('https://api.github.com/repos/example/alpha'),
    ),
  )
  assert.ok(calls.some(([url]) => url.includes('/trees/' + 'a'.repeat(40))))
  assert.doesNotMatch(
    JSON.stringify(first),
    /password|github_pat|secret=|permissions|symlink|submodule/,
  )
  assert.ok(first.report.gaps.some((g) => g.includes('issues')))
  await call('discard', { draftId: first.draftId })
  await assert.rejects(preview(review(first)), { status: 409 })
  const expired = await scan()
  config.now += 16 * 60 * 1000
  await assert.rejects(preview(review(expired)), { status: 409 })
  const second = review(await scan())
  config.revoked = true
  await assert.rejects(save(second), { status: 403 })
  config.revoked = false
  const input = review(await scan())
  const before = h.memory.saveOnboardingReport
  h.memory.saveOnboardingReport = () => {
    throw Error('failed write')
  }
  await assert.rejects(save(input), /failed write/)
  assert.equal(h.store.getRevision(), 0)
  assert.equal(h.registry.getSnapshot().projects.length, 0)
  h.memory.saveOnboardingReport = before
  const { projectId } = await save(input)
  const project = (await call('portfolio')).projects[0]
  assert.equal(project.level, 0)
  assert.equal(project.review.reviewedBy, 'local-owner')
  assert.equal(project.review.decisions[1].correction, 'Only unit tests')
  const snapshot = h.memory.getSnapshot({ projectId })
  assert.equal(snapshot.onboardingReports[0].unverifiedInferences.length, 1)
  assert.equal(snapshot.records.length, 0)
  assert.equal(snapshot.driftConflicts.length, 1)
  assert.equal(h.memory.getSnapshot({ ownerId: 'other' }).projects.length, 0)
  assert.equal((await preview(review(await scan()))).existingId, projectId)
  assert.equal(h.submits.length, 0)
})
test('atomic idea creation, replay across restarts and later attachment preserve existing portfolio', async () => {
  const db = join(mkdtempSync(join(tmpdir(), 'watchhouse-')), 'test.sqlite')
  let h = harness(db)
  const { projects, profiles, bindings } = registryFixture()
  h.registry.apply({
    projects,
    profiles,
    bindings,
    expectedRevision: 0,
    idempotencyKey: 'seed',
  })
  const before = h.registry.getSnapshot().bindings
  const input = {
    previewId: (await h.preview()).previewId,
    idempotencyKey: 'new',
  }
  const old = await h.preview()
  const result = await h.call('confirm', input)
  assert.equal(h.calls.length, 0)
  await assert.rejects(
    h.call('confirm', { previewId: old.previewId, idempotencyKey: 'other' }),
    { status: 409 },
  )
  h.store.close()
  h = harness(db)
  assert.deepEqual(await h.call('confirm', input), result)
  await assert.rejects(h.call('confirm', { ...input, previewId: 'changed' }), {
    status: 409,
  })
  await h.save({
    ...review(await h.scan()),
    projectId: result.projectId,
    goal: 'ignored',
  })
  assert.equal(
    (await h.call('portfolio')).projects[0].goal,
    'Reduce duplicate emails',
  )
  assert.deepEqual(h.registry.getSnapshot().bindings, before)
  h.store.close()
  h = harness(db)
  assert.equal((await h.call('portfolio')).projects.length, 1)
  h.store.close()
})

function assign(h, id) {
  const fx = registryFixture()
  const snap = h.registry.getSnapshot()
  const bindings = [fx.bindings[0], fx.bindings[2]].map((b, i) => ({
    ...b,
    projectId: id,
    bindingId: 'binding-' + i,
    role: i ? 'research' : 'manager',
    flavour: {
      ...b.flavour,
      maxSpendUsd: undefined,
      maxTokens: undefined,
      restrictActionsTo: undefined,
    },
  }))
  for (const b of bindings)
    h.agents.push({
      damAgentId: b.damAgentId,
      displayLabel: b.role,
      disabled: false,
      overBudget: false,
      alreadyBoundToProjectId: null,
    })
  const projects = snap.projects.map((p) =>
    p.id === id
      ? {
          ...p,
          autonomyLevel: 1,
          limits: {
            ...p.limits,
            maxConcurrentRuns: 2,
            maxSpendUsd: 4,
            maxTokens: 20000,
            allowedActions: ['observe', 'plan'],
          },
        }
      : p,
  )
  h.registry.apply({
    projects,
    profiles: fx.profiles,
    bindings,
    expectedRevision: snap.revision,
    idempotencyKey: 'team',
  })
  return bindings
}
test('planning requires a separate grant and atomically queues one blind room across retries', async (t) => {
  const h = harness()
  t.after(() => h.store.close())
  const { projectId } = await h.save()
  const body = {
    projectId,
    goal: 'Which emails are duplicated?',
    revision: 1,
    confirmed: true,
    idempotencyKey: 'first',
  }
  await assert.rejects(h.call('meeting', body), { status: 422 })
  assign(h, projectId)
  body.revision = h.store.getRevision()
  await assert.rejects(h.call('meeting', { ...body, goal: '' }), {
    status: 422,
  })
  for (const field of ['enabled', 'enforced', 'participant']) {
    const original = h.planning[field]
    h.planning[field] = field === 'participant' ? () => undefined : false
    await assert.rejects(h.call('meeting', body), { status: 422 })
    h.planning[field] = original
  }
  for (const command of ['freeze', 'unfreeze']) {
    h.supervisor.executeProjectCommand(projectId, {
      command,
      reason: 'test',
      confirmed: true,
      idempotencyKey: command,
    })
    if (command === 'freeze')
      await assert.rejects(h.call('meeting', body), { status: 422 })
  }
  h.store.db
    .prepare(
      'UPDATE project_control_state SET tokens_used=20000 WHERE project_id=?',
    )
    .run(projectId)
  await assert.rejects(h.call('meeting', body), { status: 422 })
  h.store.db
    .prepare(
      'UPDATE project_control_state SET tokens_used=0 WHERE project_id=?',
    )
    .run(projectId)
  const realSnapshot = h.supervisor.getSnapshot
  h.supervisor.getSnapshot = () => {
    const snap = realSnapshot()
    snap.projects[0].activeCount = 2
    return snap
  }
  await assert.rejects(h.call('meeting', body), { status: 422 })
  h.supervisor.getSnapshot = realSnapshot
  const dispatch = h.supervisor.dispatch
  let attempts = 0
  h.supervisor.dispatch = (...args) => {
    if (++attempts === 2) throw Error('failed enqueue')
    return dispatch(...args)
  }
  await assert.rejects(h.call('meeting', body))
  assert.equal(h.rooms.getSnapshot().rooms.length, 0)
  assert.equal(h.supervisor.getSnapshot().runs.length, 0)
  const result = await h.call('meeting', body)
  await h.supervisor.claimAndExecuteNext('worker', {
    simulateCrashAfterSubmit: true,
  })
  assert.deepEqual(await h.call('meeting', body), result)
  await h.supervisor.claimAndExecuteNext('worker')
  assert.equal(h.submits.length, 2)
  assert.equal(new Set(h.submits.map((s) => s.bindingId)).size, 2)
  assert.ok(h.submits.every((s) => s.planning.roomId === result.roomId))
  assert.equal(h.rooms.getSnapshot().rooms.length, 1)
  assert.equal(h.rooms.getSnapshot().rooms[0].phase, 'blind_round_1')
  assert.equal(h.rooms.getSnapshot().issueIntents.length, 0)
  assert.ok(validateDesignRoomsSnapshot(h.rooms.getSnapshot(), 'live'))
  for (const run of h.submits) {
    h.rooms.submitPosition(result.roomId, {
      round: 1,
      role: run.planning.role,
      participantId: run.bindingId,
      stance: 'revise',
      severity: 'concern',
      summary: 'Check the retry path',
      evidence: [],
      idempotencyKey: 'vote-' + run.bindingId,
    })
    assert.equal(h.rooms.getSnapshot().rooms[0].revealedPositions.length, 0)
  }
  h.rooms.revealRound(result.roomId)
  assert.equal(h.rooms.getSnapshot().rooms[0].revealedPositions.length, 2)
  h.rooms.recordDecision(result.roomId, {
    outcome: 'revise',
    rationale: 'Confirm the cause',
    actionItems: [],
    dissent: [],
    idempotencyKey: 'revise',
  })
  assert.equal(h.rooms.getSnapshot().issueIntents.length, 0)
  assert.ok(validateDesignRoomsSnapshot(h.rooms.getSnapshot(), 'live'))
})
test('HTTP owner boundary, both intake paths, later observation and retired binding cache', async (t) => {
  const h = harness()
  const sessionManager = createSessionManager({
    bootstrapSecret: 'onboarding-local-test-only',
  })
  let hold
  const adapter = {
    listAgents: async () =>
      h.agents.map((a) => ({ id: a.damAgentId, name: a.displayLabel })),
    listPendingApprovals: async () => [],
    listSessions: async (id) => {
      assert.match(id, /^agent-/)
      if (hold) await hold
      return []
    },
  }
  const poller = createDamPoller({ adapter, bindings: [] })
  const office = createOfficeServer({
    poller,
    sessionManager,
    onboarding: h.onboarding,
    registry: h.registry,
    port: 0,
  })
  const { port } = await office.listen()
  t.after(async () => {
    await office.close()
    h.store.close()
  })
  let cookie = ''
  async function request(path, body, status = 200) {
    const res = await fetch('http://127.0.0.1:' + port + '/api/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    assert.equal(res.status, status, path)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    return res.json()
  }
  const api = (name, ...args) => request('onboarding/' + name, ...args)
  await api('portfolio', null, 401)
  await api('scan', { consent: true, repositoryId: 'test' }, 401)
  await api('confirm', {}, 401)
  assert.equal(h.calls.length, 0)
  cookie = sessionManager.issueSessionCookie().cookie.split(';')[0]
  let data = await api('portfolio')
  assert.equal(data.projects.length, 0)
  for (const kind of ['idea', 'import']) {
    const scan =
      kind === 'import'
        ? await api('scan', {
            repositoryId: data.repositories[0].id,
            consent: true,
          })
        : null
    const preview = await api('preview', {
      name: kind,
      goal: 'Goal',
      revision: data.revision,
      projectId: null,
      draftId: null,
      decisions: [],
      ...(scan ? review(scan) : {}),
    })
    await api('confirm', { previewId: preview.previewId, idempotencyKey: kind })
    data = await api('portfolio')
  }
  assert.equal(data.projects.length, 2)
  const id = data.projects[0].id
  assign(h, id)
  const snapshot = h.registry.getSnapshot()
  const entries = effectiveBindings([], snapshot, 'local-owner')
  assert.throws(() =>
    effectiveBindings(
      [{ ...entries[0], bindingId: entries[0].damAgentId, projectId: 'other' }],
      snapshot,
      'local-owner',
    ),
  )
  poller.replaceBindings(entries)
  await poller.pollOnce()
  const observed = await request('office')
  assert.equal(observed.projects[0].id, id)
  assert.equal(observed.projects[0].agents.length, 2)
  assert.ok(
    observed.projects[0].agents.some((a) => a.bindingId === 'binding-1'),
  )
  assert.equal(poller.getSnapshotForOwner('other').projects.length, 0)
  const start = {
    confirmed: true,
    goal: 'Check mail',
    projectId: id,
    revision: snapshot.revision,
    idempotencyKey: 'meeting',
  }
  assert.deepEqual(await api('meeting', start), await api('meeting', start))
  let release
  hold = new Promise((r) => (release = r))
  const pending = poller.pollOnce()
  await new Promise((r) => setImmediate(r))
  snapshot.bindings[0].status = 'retired'
  poller.replaceBindings(effectiveBindings([], snapshot, 'local-owner'))
  release()
  await pending
  assert.equal(
    poller.getSnapshotForOwner('local-owner').projects[0].agents.length,
    0,
  )
  await poller.pollOnce()
  assert.equal(
    poller.getSnapshotForOwner('local-owner').projects[0].agents.length,
    1,
  )
  sessionManager.revokeAll()
  await api('portfolio', null, 401)
})

test('setup-only startup needs no default file or DAM calls, configured files must validate', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'wh-config-')), 'bindings.json')
  assert.deepEqual(
    (await loadStartupBindings(undefined, file)).value.bindings,
    [],
  )
  assert.equal((await loadStartupBindings(file)).ok, false)
  writeFileSync(file, 'invalid')
  assert.equal((await loadStartupBindings(file)).ok, false)
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, bindings: [] }))
  assert.equal((await loadStartupBindings(file)).ok, true)
  const poller = createDamPoller({ bindings: [], disabled: true, adapter: {} })
  poller.start()
  await poller.pollOnce()
  assert.ok(poller.isReady())
  assert.deepEqual(poller.getSnapshotForOwner('local-owner').projects, [])
  poller.stop()
})
test('size limits, changed revision, parallel import and access loss cannot duplicate projects', async (t) => {
  const h = harness()
  t.after(() => h.store.close())
  h.config.size = 1000000
  const limited = await h.scan()
  assert.ok(limited.report.gaps.some((g) => g.includes('manifest')))
  assert.ok(!h.calls.some(([url]) => url.includes('/blobs/')))
  h.config.sha = 'c'.repeat(40)
  await assert.rejects(h.save(review(limited)), { status: 409 })
  const scan = await h.scan()
  const input = review(scan)
  await assert.rejects(h.onboarding.handle('another', 'preview', input), {
    status: 403,
  })
  const other = review(await h.scan())
  const [a, b] = await Promise.all([h.save(input), h.save(other)])
  assert.equal(a.projectId, b.projectId)
  assert.equal((await h.call('portfolio')).projects.length, 1)
})

test('session revocation during GitHub verification leaves the portfolio untouched', async (t) => {
  const h = harness()
  t.after(() => h.store.close())
  const input = review(await h.scan())
  const { previewId } = await h.preview(input)
  let checks = 0
  await assert.rejects(
    h.onboarding.handle(
      'local-owner',
      'confirm',
      { previewId, idempotencyKey: 'revoked' },
      () => ++checks === 1,
    ),
    { status: 401 },
  )
  assert.equal(h.store.getRevision(), 0)
  assert.equal((await h.call('portfolio')).projects.length, 0)
})

test('team workflow links a pitch to blind DAM results, owner decisions, scoped prototype and independent review',async t=>{
  const h=harness()
  t.after(()=>h.store.close())
  const {projectId}=await h.save()
  const [manager,researcher]=assign(h,projectId)
  const {projects,profiles,bindings,revision:expectedRevision}=h.registry.getSnapshot()
  projects[0].autonomyLevel=2
  Object.assign(projects[0].limits,{maxTokens:0,maxSpendUsd:0,allowedActions:['observe','plan','implement','review']})
  h.registry.apply({projects,profiles,bindings,expectedRevision,idempotencyKey:'develop'})
  h.planning.useReply=()=>true
  const signal=validateIngestSignalRequest({projectId,title:'Check greetings',source:'README.md',reach:1,impact:1,effort:1,confidence:1})
  const {pitch}=h.research.ingestSignal(signal)
  assert.equal(h.research.ingestSignal(signal).pitch.status,'shortlisted')
  const team=(action,extra={})=>h.call('team',{action,projectId,revision:h.store.getRevision(),...extra})
  const plan=()=>team('plan',{pitchId:pitch.pitchId})
  const {roomId}=await plan()
  assert.equal((await plan()).roomId,roomId)
  assert.equal(h.research.getSnapshot().pitches[0].status,'sent_to_planning')
  const finish=async()=>{
    const {run}=await h.supervisor.claimAndExecuteNext('test-worker')
    await h.supervisor.executeRunCommand(run.runId,{command:'reconcile',reason:'test',idempotencyKey:crypto.randomUUID()})
  }
  await finish();await finish()
  const room=()=>h.rooms.getSnapshot().rooms[0]
  assert.equal(room().revealedPositions.length,0)
  assert.ok(room().submissionStatuses.every(s=>s.submitted))
  const work=(action,source,b=manager)=>team(action,{source,roomId,binding:b.bindingId,key:crypto.randomUUID(),spend:0,tokens:0})
  await assert.rejects(work('spec'),/Accept a planning decision/)
  h.rooms.revealRound(roomId)
  assert.ok(room().revealedPositions.every(p=>p.participantId!=='spoofed'))
  h.rooms.recordDecision(roomId,{outcome:'accept',rationale:'Useful',dissent:[],actionItems:[],idempotencyKey:'accept-plan'})
  assert.ok(validateDesignRoomsSnapshot(h.rooms.getSnapshot(),'live'))
  const spec=await work('spec')
  await finish()
  await assert.rejects(work('prototype',spec.runId),/Approve/)
  await work('approve',spec.runId)
  const prototype=await work('prototype',spec.runId)
  await finish()
  await assert.rejects(work('review',prototype.runId),/different reviewer/)
  await work('review',prototype.runId,researcher)
  await finish()
  assert.deepEqual((await work('status')).jobs.map(j=>j.output.trim()),['Result for spec','Result for prototype','Result for review'])
  assert.equal(h.submits.length,5)
})

test('teamAction enforces runtime enabled and enforced predicates whether supplied as booleans or functions', async (t) => {
  const h = harness()
  t.after(() => h.store.close())
  const { projectId } = await h.save()
  const [manager] = assign(h, projectId)
  const { projects, profiles, bindings, revision: expectedRevision } = h.registry.getSnapshot()
  projects[0].autonomyLevel = 2
  Object.assign(projects[0].limits, { maxTokens: 0, maxSpendUsd: 0, allowedActions: ['observe', 'plan', 'implement', 'review'] })
  h.registry.apply({ projects, profiles, bindings, expectedRevision, idempotencyKey: 'guard-test' })
  h.planning.useReply = () => true
  const signal = validateIngestSignalRequest({ projectId, title: 'Check greetings', source: 'README.md', reach: 1, impact: 1, effort: 1, confidence: 1 })
  const { pitch } = h.research.ingestSignal(signal)
  const team = (action, extra = {}) => h.call('team', { action, projectId, revision: h.store.getRevision(), ...extra })
  const { roomId } = await team('plan', { pitchId: pitch.pitchId })
  const finish = async () => {
    const { run } = await h.supervisor.claimAndExecuteNext('test-worker')
    await h.supervisor.executeRunCommand(run.runId, { command: 'reconcile', reason: 'test', idempotencyKey: crypto.randomUUID() })
  }
  await finish(); await finish()
  h.rooms.revealRound(roomId)
  h.rooms.recordDecision(roomId, { outcome: 'accept', rationale: 'Useful', dissent: [], actionItems: [], idempotencyKey: 'accept-guard' })

  const work = (action, source, b = manager) => team(action, { source, roomId, binding: b.bindingId, key: crypto.randomUUID(), spend: 0, tokens: 0 })

  // Function returning false for enabled
  h.planning.enabled = () => false
  h.planning.enforced = () => true
  await assert.rejects(work('spec'), /Check sandbox access and live provider settings/)

  // Function returning false for enforced
  h.planning.enabled = () => true
  h.planning.enforced = () => false
  await assert.rejects(work('spec'), /Check sandbox access and live provider settings/)

  // Boolean false for enabled
  h.planning.enabled = false
  h.planning.enforced = true
  await assert.rejects(work('spec'), /Check sandbox access and live provider settings/)

  // Boolean false for enforced
  h.planning.enabled = true
  h.planning.enforced = false
  await assert.rejects(work('spec'), /Check sandbox access and live provider settings/)

  // Both functions returning true -> succeeds
  h.planning.enabled = () => true
  h.planning.enforced = () => true
  const spec = await work('spec')
  assert.ok(spec.runId)
})

test('room participant IDs reject display labels before they can break live snapshots',()=>{
  assert.throws(()=>validateSubmitPositionRequest({round:1,stance:'accept',severity:'info',participantId:'Agent DP',role:'manager',summary:'OK',evidence:[],idempotencyKey:'id'}),/stable identifier/)
})

test('completeTeamWork records safe stage artifacts to memoryStore once and skips secrets', (t) => {
  const store = openRegistryStore({ dbPath: ':memory:' })
  t.after(() => store.close())
  const inboxStore = createMemoryInboxStore(store)
  const rooms = createRoomsService({
    registryStore: store,
    store: createRoomsStore(store),
    inboxStore,
  })

  store.db
    .prepare(
      'INSERT INTO team_work(run_id,project_id,room_id,stage,agent_id,profile_id,source_run) VALUES(?,?,?,?,?,?,?)',
    )
    .run('run-safe-1', 'proj-1', 'room-1', 'spec', 'agent-a', 'prof-a', null)
  store.db
    .prepare(
      'INSERT INTO team_work(run_id,project_id,room_id,stage,agent_id,profile_id,source_run) VALUES(?,?,?,?,?,?,?)',
    )
    .run('run-secret-1', 'proj-1', 'room-1', 'prototype', 'agent-b', 'prof-b', 'run-safe-1')

  const baseRun = {
    assignmentId: 'asgn-1',
    projectId: 'proj-1',
    profileId: 'prof-a',
    bindingId: 'bind-a',
    damSessionId: 's1',
    taskLabel: 'spec',
    room: 'design',
    isReviewTask: false,
    state: 'completed',
    blocker: null,
    pinnedRevision: 1,
    leaseOwner: null,
    leaseFencingToken: null,
    leaseExpiresAt: null,
    requiresReconciliation: false,
    cancelRequestedAt: null,
    terminalConfirmedAt: null,
    lastToolSummary: null,
    handoffSummary: null,
    spendUsd: 0,
    spendCapUsd: 0,
    tokensUsed: 0,
    tokenCap: 0,
    zeroCostModel: true,
    startedAt: null,
    updatedAt: new Date().toISOString(),
  }

  completeTeamWork(
    store,
    rooms,
    'local-owner',
    { ...baseRun, runId: 'run-safe-1' },
    { roomId: 'room-1', stage: 'spec', role: 'lead', goal: 'Design cache', evidence: [] },
    'Proposed TTL cache architecture with bounded memory.',
    inboxStore,
  )

  const records = inboxStore.listMemoryRecords()
  assert.equal(records.length, 1)
  assert.equal(records[0].layer, 'assignment_handoff')
  assert.equal(records[0].kind, 'handoff')
  assert.equal(records[0].projectId, 'proj-1')
  assert.equal(records[0].assignmentId, 'asgn-1')
  assert.equal(records[0].trustStatus, 'reviewed')
  assert.ok(records[0].summary.includes('spec'))
  assert.ok(records[0].summary.includes('run-safe-1'))
  assert.ok(records[0].summary.includes('agent-a'))
  assert.ok(records[0].summary.includes('bytes'))

  // Re-calling does not overwrite or add a duplicate record
  completeTeamWork(
    store,
    rooms,
    'local-owner',
    { ...baseRun, runId: 'run-safe-1' },
    { roomId: 'room-1', stage: 'spec', role: 'lead', goal: 'Design cache', evidence: [] },
    'Different text that should be ignored',
    inboxStore,
  )
  assert.equal(inboxStore.listMemoryRecords().length, 1)
  assert.ok(inboxStore.listMemoryRecords()[0].summary.includes('TTL cache'))

  // Output containing a secret pattern must not create a memory record
  completeTeamWork(
    store,
    rooms,
    'local-owner',
    { ...baseRun, runId: 'run-secret-1', bindingId: 'bind-b' },
    { roomId: 'room-1', stage: 'prototype', role: 'backend', goal: 'Impl cache', evidence: [] },
    'api_key=supersecretvalue',
    inboxStore,
  )
  assert.equal(inboxStore.listMemoryRecords().length, 1)

  // Normal parser/tokenizer code containing `token = ...` must be accepted and stored
  store.db
    .prepare(
      'INSERT INTO team_work (run_id, project_id, room_id, stage, agent_id, profile_id) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run('run-parser-1', 'proj-1', 'room-1', 'prototype', 'agent-b', 'prof-b')
  const parserDiff = 'diff --git a/calc.mjs b/calc.mjs\n+const token = next()\n+return token\n'
  completeTeamWork(
    store,
    rooms,
    'local-owner',
    { ...baseRun, runId: 'run-parser-1', bindingId: 'bind-b' },
    { roomId: 'room-1', stage: 'prototype', role: 'backend', goal: 'Impl calc', evidence: [] },
    parserDiff,
    inboxStore,
  )
  const storedWork = store.db
    .prepare('SELECT output FROM team_work WHERE run_id = ?')
    .get('run-parser-1')
  assert.ok(storedWork?.output?.includes('const token = next()'))
  assert.equal(inboxStore.listMemoryRecords().length, 2)
})

test('runtime selection validates input, switches via setRuntime, and updates portfolio and observing()', async (t) => {
  const h = harness()
  let runtime = { provider: 'dam', bobAvailable: true, damConfigured: false }
  const onboarding = createOnboarding({
    research: h.research,
    ownerId: 'local-owner',
    store: h.store,
    registry: h.registry,
    memory: h.memory,
    reader: githubReader(['example/alpha'], 'test-only', async () => new Response(null, { status: 404 })),
    observing: () => runtime.provider === 'bob' || runtime.damConfigured,
    getRuntime: () => runtime,
    setRuntime: async (provider) => {
      if (provider === 'bob' && !runtime.bobAvailable) throw new Error('Bob unavailable')
      runtime = { ...runtime, provider }
      return runtime
    },
    planning: h.planning,
  })
  const sessionManager = createSessionManager({
    bootstrapSecret: 'runtime-local-test-only',
  })
  const poller = createDamPoller({ bindings: [], disabled: true, adapter: {} })
  const office = createOfficeServer({
    poller,
    sessionManager,
    onboarding,
    registry: h.registry,
    port: 0,
  })
  const { port } = await office.listen()
  t.after(async () => {
    await office.close()
    h.store.close()
  })
  let cookie = ''
  async function request(path, body, status = 200) {
    const res = await fetch('http://127.0.0.1:' + port + '/api/v1/onboarding/' + path, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    assert.equal(res.status, status, path)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    return res.json()
  }

  await request('runtime', { provider: 'bob' }, 401)
  cookie = sessionManager.issueSessionCookie().cookie.split(';')[0]

  const before = await request('portfolio')
  assert.equal(before.observing, false)
  assert.deepEqual(before.runtime, { provider: 'dam', bobAvailable: true, damConfigured: false })

  await request('runtime', { provider: 'unknown' }, 422)
  await request('runtime', { provider: 'bob', extra: true }, 422)

  const switched = await request('runtime', { provider: 'bob' })
  assert.deepEqual(switched, {
    schemaVersion: 1,
    runtime: { provider: 'bob', bobAvailable: true, damConfigured: false },
  })

  const after = await request('portfolio')
  assert.equal(after.observing, true)
  assert.deepEqual(after.runtime, { provider: 'bob', bobAvailable: true, damConfigured: false })

  runtime = { ...runtime, bobAvailable: false }
  await request('runtime', { provider: 'bob' }, 422)
})

test('githubReader formats issue sample counts clearly without raw ISO timestamps', async () => {
  const cases = [
    { items: [], expected: 'No open issues sampled' },
    { items: [{ pull_request: {} }], expected: 'No open issues (sampled from 1 item)' },
    { items: [{ number: 1 }, { number: 2 }], expected: '2 open issues sampled' },
    {
      items: [{ number: 1 }, { number: 2, pull_request: {} }],
      expected: '1 open issue (sampled from 2 items)',
    },
  ]
  for (const { items, expected } of cases) {
    const reader = githubReader(['example/alpha'], 'test-only', async (url) => {
      if (url.endsWith('/alpha')) return Response.json({ id: 1, default_branch: 'main' })
      if (url.endsWith('/commits/main')) return Response.json({ sha: 'a'.repeat(40) })
      if (url.includes('/git/trees/')) return Response.json({ tree: [] })
      if (url.includes('/issues?')) return Response.json(items)
      return new Response(null, { status: 404 })
    })
    const report = await reader.scan(reader.repositories[0].id)
    const issueFinding = report.findings.find((f) => f.category === 'Issues')
    assert.equal(issueFinding?.text, expected)
    assert.doesNotMatch(issueFinding?.text ?? '', /\d{4}-\d{2}-\d{2}T/)
  }
})

test('dynamic GitHub repo add/create validates input, persists across restarts, updates portfolio and scan without token leaks', async (t) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'watchhouse-repos-')), 'test.sqlite')
  const envRepos = ['Example/Alpha']
  const secretReadToken = 'ghp_READSECRETTOKEN123456'
  const secretWriteToken = 'ghp_WRITESECRETTOKEN123456'
  const transportCalls = []

  const mockedTransport = async (url, init = {}) => {
    transportCalls.push({ url: String(url), method: init.method ?? 'GET', init })
    const u = String(url)
    if (init.method === 'POST' && u === 'https://api.github.com/user/repos') {
      const body = JSON.parse(String(init.body ?? '{}'))
      if (body.name === 'exists-repo') {
        return Response.json(
          { message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] },
          { status: 422 },
        )
      }
      if (body.name === 'denied-repo') {
        return Response.json({ message: 'Forbidden ' + secretWriteToken }, { status: 403 })
      }
      return Response.json(
        {
          id: 42,
          full_name: 'Acme/' + body.name,
          html_url: 'https://github.com/Acme/' + body.name,
        },
        { status: 201 },
      )
    }
    if (u.toLowerCase() === 'https://api.github.com/repos/acme/added') {
      return Response.json({ id: 9, full_name: 'Acme/Added', default_branch: 'main' })
    }
    if (u === 'https://api.github.com/repos/Acme/Missing') {
      return Response.json({ message: 'Not Found' }, { status: 404 })
    }
    if (u === 'https://api.github.com/repos/Acme/Forbidden') {
      return Response.json({ message: 'Bad credentials ' + secretReadToken }, { status: 403 })
    }
    if (u === 'https://api.github.com/repos/example/alpha') {
      return Response.json({ id: 1, full_name: 'Example/Alpha', default_branch: 'main' })
    }
    if (u.endsWith('/commits/main')) {
      return Response.json({ sha: 'a'.repeat(40) })
    }
    if (u.includes('/git/trees/')) {
      return Response.json({ tree: [] })
    }
    if (u.includes('/issues?')) {
      return Response.json([])
    }
    return new Response(null, { status: 404 })
  }

  function boot(overrides = {}) {
    const h = harness(dbPath)
    const getRepos = () => mergeRepoNames(envRepos, listOnboardingRepos(h.store.db))
    const reader = githubReader(getRepos, secretReadToken, mockedTransport)
    const onboarding = createOnboarding({
      store: h.store,
      registry: h.registry,
      memory: h.memory,
      reader,
      research: h.research,
      planning: h.planning,
      observing: false,
      ownerId: 'local-owner',
      envRepos,
      readToken: overrides.readToken ?? secretReadToken,
      writeToken: overrides.writeToken ?? secretWriteToken,
      repoTransport: mockedTransport,
    })
    const sessionManager = createSessionManager({ bootstrapSecret: 'repos-test-secret-only' })
    const poller = createDamPoller({ bindings: [], disabled: true, adapter: {} })
    const office = createOfficeServer({
      poller,
      sessionManager,
      onboarding,
      registry: h.registry,
      port: 0,
    })
    return { h, office, sessionManager }
  }

  let { h, office, sessionManager } = boot()
  let { port } = await office.listen()
  t.after(async () => {
    await office.close()
    h.store.close()
  })

  async function req(cookie, path, body, expectedStatus = 200) {
    const res = await fetch('http://127.0.0.1:' + port + '/api/v1/onboarding/' + path, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    assert.equal(res.status, expectedStatus, `${path} -> ${res.status}`)
    const text = await res.text()
    assert.ok(!text.includes(secretReadToken), 'Response must never leak read token')
    assert.ok(!text.includes(secretWriteToken), 'Response must never leak write token')
    return JSON.parse(text)
  }

  // Unauthenticated request rejected
  await req('', 'github/repos', { action: 'add', repo: 'Acme/Added' }, 401)
  assert.equal(transportCalls.length, 0)

  const cookie = sessionManager.issueSessionCookie().cookie.split(';')[0]

  // Env-only behavior intact before any DB rows exist
  const initialPortfolio = await req(cookie, 'portfolio')
  assert.deepEqual(
    initialPortfolio.repositories.map((r) => r.name),
    ['Example/Alpha'],
  )

  // Validation errors on add
  for (const bad of [
    { action: 'add', repo: '' },
    { action: 'add', repo: 'no-slash' },
    { action: 'add', repo: '../escape' },
    { action: 'add', repo: 'owner/..' },
    { action: 'add', repo: 'owner/.' },
    { action: 'add', repo: 'owner/a..b' },
    { action: 'add', repo: 'owner/repo/extra' },
    { action: 'add', repo: 'owner/bad space' },
    { action: 'add', repo: 'Acme/Added', extra: true },
    { action: 'unknown' },
  ]) {
    await req(cookie, 'github/repos', bad, 422)
  }
  assert.equal(transportCalls.length, 0)

  // Upstream errors on add do not leak tokens or persist
  await req(cookie, 'github/repos', { action: 'add', repo: 'Acme/Missing' }, 404)
  await req(cookie, 'github/repos', { action: 'add', repo: 'Acme/Forbidden' }, 403)
  assert.deepEqual(listOnboardingRepos(h.store.db), [])

  // Add existing repo persists and updates portfolio immediately without restart
  const added = await req(cookie, 'github/repos', { action: 'add', repo: 'Acme/Added' })
  assert.deepEqual(added, {
    repo: 'Acme/Added',
    repos: ['Example/Alpha', 'Acme/Added'],
  })
  const afterAdd = await req(cookie, 'portfolio')
  assert.deepEqual(
    afterAdd.repositories.map((r) => r.name),
    ['Example/Alpha', 'Acme/Added'],
  )
  // Immediately scannable without restart
  const addedEntry = afterAdd.repositories.find((r) => r.name === 'Acme/Added')
  const scanned = await req(cookie, 'scan', { repositoryId: addedEntry.id, consent: true })
  assert.equal(scanned.report.repository.name, 'Acme/Added')

  // Case-insensitive deduplication
  const dup = await req(cookie, 'github/repos', { action: 'add', repo: 'acme/added' })
  assert.equal(dup.repos.length, 2)
  assert.equal(listOnboardingRepos(h.store.db).length, 1)

  // Validation errors on create
  for (const bad of [
    { action: 'create', name: '' },
    { action: 'create', name: '.' },
    { action: 'create', name: '..' },
    { action: 'create', name: 'bad..name' },
    { action: 'create', name: 'bad/name' },
    { action: 'create', name: 'a'.repeat(101) },
    { action: 'create', name: 'ok-name', private: 'yes' },
    { action: 'create', name: 'ok-name', extra: 1 },
  ]) {
    await req(cookie, 'github/repos', bad, 422)
  }

  // Upstream errors on create
  const existsErr = await req(cookie, 'github/repos', { action: 'create', name: 'exists-repo' }, 422)
  assert.match(existsErr.error, /already exists/i)
  await req(cookie, 'github/repos', { action: 'create', name: 'denied-repo' }, 403)

  // Create defaults private: true and auto_init: true, uses writeToken
  const created = await req(cookie, 'github/repos', {
    action: 'create',
    name: 'fresh-pilot',
    description: 'Pilot repo',
  })
  assert.deepEqual(created, {
    repo: 'Acme/fresh-pilot',
    url: 'https://github.com/Acme/fresh-pilot',
    repos: ['Example/Alpha', 'Acme/Added', 'Acme/fresh-pilot'],
  })
  const createCall = transportCalls.find(
    (c) => c.method === 'POST' && JSON.parse(String(c.init.body)).name === 'fresh-pilot',
  )
  assert.ok(createCall)
  assert.equal(createCall.init.headers.Authorization, 'Bearer ' + secretWriteToken)
  assert.deepEqual(JSON.parse(String(createCall.init.body)), {
    name: 'fresh-pilot',
    description: 'Pilot repo',
    private: true,
    auto_init: true,
  })

  // Create with private: false sends private: false
  await req(cookie, 'github/repos', { action: 'create', name: 'public-pilot', private: false })
  const publicCall = transportCalls.find(
    (c) => c.method === 'POST' && JSON.parse(String(c.init.body)).name === 'public-pilot',
  )
  assert.equal(JSON.parse(String(publicCall.init.body)).private, false)

  // Persists across server restart
  await office.close()
  h.store.close()
  ;({ h, office, sessionManager } = boot())
  ;({ port } = await office.listen())
  const cookie2 = sessionManager.issueSessionCookie().cookie.split(';')[0]
  const reloaded = await req(cookie2, 'portfolio')
  assert.deepEqual(
    reloaded.repositories.map((r) => r.name),
    ['Example/Alpha', 'Acme/Added', 'Acme/fresh-pilot', 'Acme/public-pilot'],
  )

  // Missing token fails closed with 422
  await office.close()
  h.store.close()
  ;({ h, office, sessionManager } = boot({ readToken: '', writeToken: '' }))
  ;({ port } = await office.listen())
  const cookie3 = sessionManager.issueSessionCookie().cookie.split(';')[0]
  await req(cookie3, 'github/repos', { action: 'add', repo: 'Acme/Added' }, 422)
  await req(cookie3, 'github/repos', { action: 'create', name: 'no-token' }, 422)
})

test('declined planning room stays in history and allows starting a follow-up planning room', async (t) => {
  const h = harness()
  t.after(() => h.store.close())
  const { projectId } = await h.save()
  assign(h, projectId)
  const { projects, profiles, bindings, revision: expectedRevision } = h.registry.getSnapshot()
  Object.assign(projects[0].limits, {
    maxTokens: 0,
    maxSpendUsd: 0,
    allowedActions: ['observe', 'plan'],
  })
  h.registry.apply({
    projects,
    profiles,
    bindings,
    expectedRevision,
    idempotencyKey: 'allow-plan',
  })
  h.planning.useReply = () => true

  const startMeeting = (goal) =>
    h.call('meeting', {
      projectId,
      revision: h.store.getRevision(),
      goal,
      idempotencyKey: crypto.randomUUID(),
      confirmed: true,
    })

  const { roomId: firstRoomId } = await startMeeting('Initial planning goal')
  assert.equal((await h.call('portfolio')).projects[0].meeting.roomId, firstRoomId)

  // Complete both blind round-1 runs, reveal, and decline
  const finish = async () => {
    const { run } = await h.supervisor.claimAndExecuteNext('test-worker')
    await h.supervisor.executeRunCommand(run.runId, {
      command: 'reconcile',
      reason: 'test',
      idempotencyKey: crypto.randomUUID(),
    })
  }
  await finish()
  await finish()
  h.rooms.revealRound(firstRoomId)
  h.rooms.recordDecision(firstRoomId, {
    outcome: 'decline',
    rationale: 'Missing repository checkout',
    dissent: [],
    actionItems: [],
    idempotencyKey: 'decline-first-room',
  })

  // Portfolio clears active meeting roomId after decline
  assert.equal((await h.call('portfolio')).projects[0].meeting.roomId, null)

  // Starting a new meeting creates a distinct follow-up planning room while preserving the declined room
  const { roomId: secondRoomId } = await startMeeting('Retry after cloning repository')
  assert.notEqual(secondRoomId, firstRoomId)

  const allRooms = h.rooms.getSnapshot().rooms
  assert.equal(allRooms.length, 2)
  const declinedRoom = allRooms.find((r) => r.id === firstRoomId)
  const followUpRoom = allRooms.find((r) => r.id === secondRoomId)
  assert.equal(declinedRoom?.decision?.outcome, 'decline')
  assert.equal(followUpRoom?.title, 'Follow-up planning meeting')
  assert.equal(followUpRoom?.question, 'Retry after cloning repository')
})
