import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { defaults, permission } from '../contracts/manager-v1.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createMemoryService } from '../server/memory/service.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { createRunSupervisor, fullRunControlCapabilities } from '../server/runs/supervisor.ts'
import { createManager, defaultPolicyForProject } from '../server/manager/service.ts'
import { clean, parsePlan, shortenTitle, validate, occurrence } from '../server/manager/plan.ts'
import {
  githubWorkspace,
  documents,
  formatCommitMessage,
  formatIssueBody,
  formatPrBody,
  formatPrTitle,
} from '../server/manager/github.ts'
import { verified } from '../server/manager/delivery.ts'
const plan = {
  rationale: 'Investigate first',
  steps: [
    {
      id: 'sources',
      action: 'research',
      binding: 'binding-1',
      instruction: 'Find sources',
      check: 'Provide references',
      depends: [],
    },
  ],
}
function fixture(t, level = 1, adapter) {
  const store = openRegistryStore({ dbPath: ':memory:' })
  t.after(() => store.close())
  const fx = registryFixture()
  const id = fx.projects[0].id
  const project = {
    ...fx.projects[0],
    autonomyLevel: level,
    riskTier: 'low',
    limits: {
      ...fx.projects[0].limits,
      maxSpendUsd: 5,
      maxTokens: 30000,
      maxConcurrentRuns: 3,
      allowedActions: ['plan', 'implement', 'review', 'publish', 'queue'],
    },
  }
  const team = [fx.bindings[0], fx.bindings[2]].map((b, i) => ({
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
  if (level === 2) {
    for (const role of ['architect', 'backend']) {
      const b = structuredClone(team[0])
      b.bindingId = b.damAgentId = 'binding-' + role
      b.isolation.boundaryId = 'boundary-' + role
      b.profileId = role
      b.role = role
      team.push(b)
      fx.profiles.push({ ...fx.profiles[0], id: role, name: role, defaultRole: role })
    }
  }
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
    idempotencyKey: 'init',
  })
  store.db
    .prepare('INSERT INTO project_intake(project_id,owner_id,goal) VALUES(?,?,?)')
    .run(id, 'local-owner', 'Research mail')
  const inbox = createMemoryInboxStore(store)
  const memory = createMemoryService({ registryStore: store, store: inbox })
  const submitted = []
  let service
  const supervisor = createRunSupervisor({
    registryStore: store,
    runStore: createRunControlStore(store),
    capabilities: fullRunControlCapabilities(),
    allowManagerClaim: (...args) => service.claim(...args),
    onTeamResult: (r, c, text) => service.result(id, c.managerId, r.runId, text),
    runtime: () => options.runtime?.() ?? 'dam',
    provider: adapter?.(store, team) ?? {
      async submit(input) {
        submitted.push(input)
        return {
          accepted: true,
          damSessionId: 's' + submitted.length,
          usage: { tokensUsed: 1, costMicros: 1, zeroCostModel: false },
          summary: 'ok',
        }
      },
      async reconcile({ damSessionId }) {
        return {
          found: true,
          state: 'completed',
          damSessionId,
          finalText:
            options.answer?.(submitted[Number(damSessionId.slice(1)) - 1].planning) ??
            (damSessionId === 's1' ? JSON.stringify(plan) : 'Evidence report'),
        }
      },
    },
  })
  const options = {
    store,
    registry,
    ownerId: 'local-owner',
    memory,
    planning: { enabled: true, enforced: true, supervisor, participant: (b) => b },
    clock: () => Date.UTC(2026, 4, 1, 11),
  }
  const restart = () => (service = createManager(options))
  restart()
  const status = () => service.command('local-owner', { action: 'status', projectId: id })
  function cmd(action, extra = {}) {
    const v = status()
    return service.command('local-owner', {
      action,
      projectId: id,
      key: randomUUID(),
      provider: v.provider,
      registry: v.registry,
      revision: v.revision,
      goal: v.goal?.id,
      ...extra,
    })
  }
  async function run() {
    const result = await supervisor.claimAndExecuteNext('test')
    assert.equal(result.claimed, true, JSON.stringify(status().goal))
    await supervisor.executeRunCommand(result.run.runId, {
      command: 'reconcile',
      reason: 'verified',
      idempotencyKey: randomUUID(),
    })
  }
  return {
    store,
    project,
    team,
    cmd,
    status,
    restart,
    tick: () => service.tick(),
    run,
    submitted,
    supervisor,
    options,
  }
}
test('goal survives coordinator restart and replays no work', async (t) => {
  const h = fixture(t)
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  const first = h.cmd('start', { title: 'Compare mail sources' })
  h.tick()
  h.restart()
  h.tick()
  await h.run()
  h.tick()
  await h.run()
  h.tick()
  h.tick()
  assert.equal(h.status().goal.status, 'completed', h.status().goal.reason)
  assert.equal(h.status().goal.id, first.goal.id)
  assert.deepEqual(
    h.submitted.map((r) => r.planning.stage),
    ['manage', 'research'],
  )
})
test('manual approval, stale commands, pause before claim, scope denial', async (t) => {
  const h = fixture(t)
  h.cmd('start', { title: 'Plan' })
  h.tick()
  assert.equal(h.status().goal.pending, 'manager')
  assert.throws(() => h.cmd('approve', { step: 'unknown' }))
  assert.throws(() => h.cmd('approve', { step: 'manager', revision: 0 }))
  h.cmd('approve', { step: 'manager' })
  h.tick()
  h.cmd('pause')
  assert.equal((await h.supervisor.claimAndExecuteNext('test')).claimed, false)
  h.cmd('resume')
  await h.run()
  h.tick()
  assert.equal(h.status().goal.pending, 'sources')
  assert.throws(() => h.cmd('status', { projectId: 'another' }))
  assert.throws(() => h.restart().command('someone', { action: 'status', projectId: h.project.id }))
})
test('policy ceilings and expiry, unattended schedule and dependency validation', (t) => {
  const { team, project } = fixture(t, 2)
  const p = {
    ...defaults,
    mode: 'Goal-driven',
    rules: [
      { binding: 'binding-0', action: 'manage', rule: 'approval' },
      { task: 'manager', rule: 'disabled', action: 'manage', until: 20 },
    ],
  }
  assert.equal(permission(project, p, 'manage', 10, team[0], 'manager').rule, 'disabled')
  assert.equal(permission(project, p, 'manage', 25, team[0], 'manager').rule, 'approval')
  assert.equal(permission(project, p, 'queue', 0).rule, 'disabled')
  assert.throws(() => validate({ ...p, mode: 'Continuous' }, project, team))
  assert.throws(() =>
    parsePlan(
      JSON.stringify({ ...plan, steps: [{ ...plan.steps[0], depends: ['sources'] }] }),
      team,
    ),
  )
  assert.throws(() =>
    parsePlan(JSON.stringify({ ...plan, steps: [{ ...plan.steps[0], binding: 'other' }] }), team),
  )
  assert.equal(
    occurrence({ ...p, timezone: 'Asia/Kolkata' }, Date.UTC(2026, 10, 2, 4)),
    '2026-11-02',
  )
})
test('GitHub timeout reconciles issue without a second write', async (t) => {
  const { store } = fixture(t)
  let count = 0,
    issue
  const target = {
    repositoryId: '8',
    repo: 'test/project',
    title: 'Test',
    summary: 'Review',
    decision: 'd',
  }
  const remote = githubWorkspace(store.db, target.repo, 'fixture', async (url, req) => {
    if (req.method === 'POST') {
      count++
      issue = { ...JSON.parse(req.body), number: 8, user: { id: 3 } }
      throw Error('timeout')
    }
    return Response.json(
      url.endsWith('/user')
        ? { id: 3 }
        : url.includes('issues?')
          ? url.endsWith('&page=1')
            ? Array(100).fill({ ...issue, title: 'Different' })
            : [issue]
          : { id: 8, full_name: target.repo, default_branch: 'main' },
    )
  })
  await assert.rejects(
    remote.issue(target, () => {}),
    /timeout/,
  )
  assert.equal(await remote.issue(target, () => {}), 8)
  assert.equal(count, 1)
  await assert.rejects(remote.issue({ ...target, repo: 'other/project' }, () => {}))
  for (const path of ['../src/code', '.github/workflows/test.yml', 'src/../config', 'src/.env'])
    assert.throws(() =>
      documents(JSON.stringify({ files: [{ path, content: 'x' }] }), 'implementation', 'c'),
    )
})
test('delivery requires independent current evidence and an accepted demo for the exact implementation', () => {
  const trace = {
    changeId: 'c',
    projectId: 'p',
    decisionId: 'd',
    prIds: ['s', 'i'],
    specApproved: true,
    approvedSpecDigest: 'v',
    implementationPrsTotal: 1,
    stage: 'archived',
    archivedOnce: true,
    archiveCommitSha: 'a',
    parentIssueOpen: false,
  }
  const room = {
    projectId: 'p',
    decision: { decisionId: 'd', outcome: 'accept' },
    issueIntents: [{ decisionId: 'd' }],
  }
  const candidate = {
    changeId: 'c',
    projectId: 'p',
    headSha: 'h',
    baseSha: 'b',
    specDigest: 'v',
    policyVersion: '1',
    mergedCommitSha: 'm',
    mergeQueueStatus: 'merged',
    peerReviewCheck: 'passed',
    ciPassed: true,
    ownerDecisionSatisfied: true,
    eligibleApprovalCount: 2,
    unresolvedBlockers: [],
    verdicts: ['a', 'b'].map((reviewerId) => ({
      reviewerId,
      eligible: true,
      isIndependent: true,
      headSha: 'h',
      baseSha: 'b',
      specDigest: 'v',
      policyVersion: '1',
      verdict: 'approve',
    })),
  }
  const snapshot = {
    traces: [trace],
    candidates: [
      { ...candidate, prId: 's', kind: 'spec' },
      { ...candidate, prId: 'i', kind: 'implementation' },
    ],
    receipts: [{ changeId: 'c', kind: 'archived' }],
  }
  const demo = {
    ...room,
    kind: 'demo',
    workRef: 'c',
    presenterEvidence: [{ kind: 'commit', label: 'h' }],
  }
  const verify = () => verified(snapshot, 'p', room, [demo])
  assert.equal(verify().done, true)
  demo.requiresReDemo = true
  assert.equal(verify().done, false)
  demo.specAmendmentRequested = true
  assert.equal(verify().spec, false)
  demo.specAmendmentRequested = false
  candidate.verdicts[0].baseSha = 'old'
  assert.equal(verify().spec, false)
})
import { createOwnerInboxService } from '../server/inbox/service.ts'
test('Inbox receipt releases one step and a replay cannot authorize the next', async (t) => {
  const h = fixture(t)
  const inbox = createOwnerInboxService({
    registryStore: h.store,
    store: createMemoryInboxStore(h.store),
    clock: h.options.clock,
  })
  h.options.inbox = inbox
  h.restart()
  h.cmd('start', { title: 'Research' })
  h.tick()
  h.tick()
  const requests = inbox.getSnapshot().requests
  assert.equal(requests.length, 1)
  const key = randomUUID()
  for (let i = 0; i < 2; i++)
    await inbox.replyToRequest(requests[0].id, {
      optionId: 'approve',
      note: 'Review',
      idempotencyKey: key,
    })
  h.tick()
  h.tick()
  await h.run()
  h.tick()
  assert.equal(h.status().goal.pending, 'sources')
  assert.equal(inbox.getSnapshot().requests.length, 2)
  assert.equal(h.submitted.length, 1)
})
test('scheduled occurrence and continuous pitch stay bounded across a restart', async (t) => {
  for (const mode of ['Scheduled', 'Continuous']) {
    const h = fixture(t, 4)
    h.options.research = {
      getSnapshot: () => ({
        pitches: [
          { pitchId: 'x', title: 'Research', status: 'shortlisted', projectId: h.project.id },
        ],
      }),
    }
    h.cmd('apply', { policy: { ...defaults, mode, maxCycles: 2 } })
    h.restart()
    h.tick()
    h.restart()
    await h.run()
    h.tick()
    await h.run()
    h.tick()
    const goal = h.status().goal
    assert.equal(goal.status, 'completed')
    h.options.clock = () => Date.UTC(2026, 4, 1, 13)
    h.restart()
    h.tick()
    assert.equal(h.status().goal.id, goal.id)
  }
})
test('cancel before claim settles locally and never contacts DAM', async (t) => {
  const h = fixture(t)
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Cancel me' })
  h.tick()
  h.cmd('cancel')
  h.tick()
  assert.equal(h.status().goal.status, 'cancelled')
  assert.equal((await h.supervisor.claimAndExecuteNext('test')).claimed, false)
  assert.equal(h.submitted.length, 0)
})
test('publication is pinned to a repository, review branch and staged files', async (t) => {
  const { store } = fixture(t)
  const t1 = {
    repositoryId: '8',
    repo: 'test/project',
    title: 'Goal',
    decision: 'decision',
    change: 'goal-test',
  }
  const writes = []
  const remote = githubWorkspace(store.db, t1.repo, 'fixture', async (url, req) => {
    if (url.endsWith('/user')) return Response.json({ id: 7, login: 'owner' })
    if (url.endsWith('/project'))
      return Response.json({ id: 8, full_name: t1.repo, default_branch: 'main' })
    if (url.endsWith('/commits/main'))
      return Response.json({ sha: 'a', commit: { tree: { sha: 'b' } } })
    if (req.method === 'POST') {
      writes.push(JSON.parse(req.body))
      if (writes.length === 1 || writes.length === 3) throw Error('timeout')
      return Response.json({ number: 6, sha: 'f' })
    }
    throw Error('unexpected request')
  })
  const raw = JSON.stringify({ files: [{ path: 'src/x.ts', content: 'export const x=1' }] })
  await assert.rejects(remote.publish(t1, 'implementation', raw, 2, () => {}, 'old'))
  await assert.rejects(
    remote.publish(
      t1,
      'implementation',
      raw,
      2,
      () => {
        throw Error('frozen')
      },
      'a',
    ),
  )
  assert.equal(writes.length, 0)
  for (let i = 0; i < 2; i++)
    await assert.rejects(
      remote.publish(t1, 'implementation', raw, 2, () => {}, 'a'),
      /timeout/,
    )
  for (let i = 0; i < 2; i++) await remote.publish(t1, 'implementation', raw, 2, () => {}, 'a')
  assert.equal(writes.length, 6)
  assert.deepEqual(writes[0], writes[1])
  assert.deepEqual(writes[2], writes[3])
  assert.ok(writes[2].author.date)
  assert.deepEqual(writes[2].author, writes[2].committer)
  assert.equal(writes[4].ref, 'refs/heads/watchhouse/goal-test/implementation')
  assert.equal(writes[5].draft, true)
  await remote.publish({ ...t1, revision: 2 }, 'implementation', raw, 2, () => {}, 'a')
  assert.equal(writes[8].ref, 'refs/heads/watchhouse/goal-test/implementation-r2')
})
import { createDeliveryStore } from '../server/store/delivery-store.ts'
import { createDeliveryService } from '../server/delivery/service.ts'
test('L2 republishes after amendment before claim', (t) => amendmentWalkthrough(t, false))
test('L2 republishes after amendment after merge', (t) => amendmentWalkthrough(t, true))
async function amendmentWalkthrough(t, afterMerge) {
  const h = fixture(t, 2)
  const id = h.project.id
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    allowDisposableAdapter: true,
  })
  const intent = { projectId: id, title: 'Mail', decisionId: 'decision', summary: 'Agreed' }
  const accepted = {
    id: 'r',
    projectId: id,
    kind: 'planning',
    question: 'Research mail',
    decision: { decisionId: 'decision', outcome: 'accept', rationale: 'Agreed' },
    issueIntents: [intent],
  }
  h.store.db
    .prepare('UPDATE project_intake SET room_id=?,review_json=? WHERE project_id=?')
    .run('r', JSON.stringify({ report: { repository: { name: 'test/project', id: '8' } } }), id)
  const rooms = [accepted]
  h.options.planning.rooms = { getSnapshot: () => ({ rooms }) }
  const github = {
    issue: async () => 1,
    publish: async (target, stage) => ({
      number: (stage === 'spec' ? 2 : 3) + (target.revision ? 2 : 0),
      head: (target.revision
        ? stage === 'spec'
          ? 'f'
          : 'c'
        : stage === 'spec'
          ? 'a'
          : 'b'
      ).repeat(40),
      base: 'c'.repeat(40),
    }),
    merged: async () => 'd'.repeat(40),
    archive: async () => 'e'.repeat(40),
  }
  Object.assign(h.options, { deliveryStore: ds, delivery, github })
  h.options.answer = ({ stage }) =>
    stage === 'manage'
      ? JSON.stringify({
          rationale: 'Deliver mail',
          steps: ['spec', 'implement'].map((action, i) => ({
            id: action,
            action,
            binding: i ? 'binding-backend' : 'binding-architect',
            instruction: 'Deliver',
            check: 'Test',
            depends: i ? ['spec'] : [],
          })),
        })
      : JSON.stringify({ files: [{ path: 'src/mail.ts', content: 'mail' }] })
  let m = h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Research mail' })
  const publish = (stage) =>
    m.publish(
      'local-owner',
      {
        stage,
        projectId: id,
        goal: h.status().goal.id,
        registry: h.status().registry,
        revision: h.status().revision,
      },
      () => true,
    )
  h.tick()
  await h.run()
  h.tick()
  const change = 'goal-' + h.status().goal.id
  await publish('issue')
  await h.run()
  h.tick()
  await publish('spec')
  h.tick()
  assert.equal(h.submitted.length, 2)
  async function humanMerge(prId) {
    const pr = ds.getPr(prId)
    await assert.rejects(publish('verify'), /Review and CI/)
    await delivery.registerPr({ ...pr, ciPassed: true, ownerDecisionSatisfied: true })
    for (const reviewerId of ['qa', 'security'])
      await delivery.submitVerdict(prId, {
        ...pr,
        reviewerId,
        role: reviewerId,
        isIndependent: true,
        isShadow: false,
        isContributorOrAlias: false,
        authorDelegate: false,
        verdict: 'approve',
        scopeChecked: 'Acceptance',
        omissions: [],
      })
    await assert.rejects(
      () => delivery.queueMerge(prId, { actor: 'merge_service', mergeNow: true }),
      /human merge/,
    )
    await publish('verify')
  }
  await humanMerge('pr-2')
  m = h.restart()
  h.tick()
  const demo = {
    id: 'scope',
    demoFeedback: [{ id: 'feedback', summary: 'Add mail search', reopensSpecGate: true }],
    projectId: id,
    kind: 'demo',
    workRef: change,
    createdAt: '2026-05-01',
    specAmendmentRequested: true,
  }
  if (afterMerge) {
    await h.run()
    h.tick()
    await publish('implementation')
    await humanMerge('pr-3')
  }
  rooms.push(demo)
  assert.equal((await h.supervisor.claimAndExecuteNext('test')).claimed, false)
  await assert.rejects(publish('implementation'), /reopened/)
  assert.equal(h.status().amendmentRequested, true)
  h.cmd('amend')
  assert.equal(h.status().amendmentRequested, false)
  assert.equal(ds.getTrace(change).specApproved, false)
  m = h.restart()
  h.tick()
  await h.run()
  assert.ok(h.submitted.at(-1).planning.evidence.includes('Add mail search'))
  h.tick()
  await publish('spec')
  await assert.rejects(publish('spec'), /already registered/)
  await humanMerge('pr-4')
  assert.throws(() => h.cmd('amend'), /No new/)
  h.tick()
  await h.run()
  h.tick()
  await publish('implementation')
  await humanMerge('pr-5')
  assert.deepEqual(ds.getTrace(change).prIds, [
    'pr-2',
    ...(afterMerge ? ['pr-3'] : []),
    'pr-4',
    'pr-5',
  ])
  await assert.rejects(publish('archive'), /demo/)
  rooms.push({
    ...demo,
    id: 'fresh',
    createdAt: '2026-05-02',
    specAmendmentRequested: false,
    demoFeedback: [],
    decision: { outcome: 'accept' },
    presenterEvidence: [{ kind: 'commit', label: 'c'.repeat(40) }],
  })
  await publish('archive')
  h.tick()
  assert.equal(h.status().goal.status, 'completed', h.status().goal.reason)
  assert.equal(ds.listReceipts({ changeId: change }).filter((r) => r.kind === 'archived').length, 1)
}
test('registry revisions, runtime mismatch, budget and emergency freeze block dispatch', async (t) => {
  const h = fixture(t)
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Plan' })
  h.options.runtime = () => 'bob'
  h.restart()
  h.tick()
  assert.match(h.status().goal.reason, /DAM/)
  h.options.runtime = () => 'dam'
  h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven', tokens: 40000 } })
  h.tick()
  assert.equal(h.status().goal.steps[0].run, undefined)
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.tick()
  h.cmd('freeze')
  assert.equal(h.status().frozen, true)
  assert.equal((await h.supervisor.claimAndExecuteNext('test')).claimed, false)
  h.cmd('unfreeze')
  const { revision, bindings, profiles, projects } = h.options.registry.getSnapshot()
  projects[0].name = 'Changed project'
  h.options.registry.apply({
    expectedRevision: revision,
    bindings,
    profiles,
    projects,
    idempotencyKey: 'change',
  })
  assert.equal((await h.supervisor.claimAndExecuteNext('test')).claimed, false)
  assert.equal(h.submitted.length, 0)
})
test('malformed policy, scoped preview, unchanged revision and replay conflicts', (t) => {
  const h = fixture(t)
  const v = h.status()
  const preview = h.cmd('preview', {
    policy: {
      ...defaults,
      mode: 'Goal-driven',
      rules: [{ action: 'manage', binding: 'binding-0', rule: 'disabled' }],
    },
    binding: 'binding-0',
  })
  assert.equal(preview.effective[0].rule, 'disabled')
  assert.equal(h.status().policy.mode, 'Manual')
  assert.throws(() => h.cmd('apply', { policy: { ...defaults, mode: 'unknown' } }))
  assert.throws(() => h.cmd('apply', { policy: { ...defaults, extra: 'x' } }))
  const input = { key: randomUUID(), revision: v.revision, title: 'Goal', goal: undefined }
  const goal = h.cmd('start', input).goal
  assert.equal(h.cmd('start', input).goal.id, goal.id)
  assert.throws(() => h.cmd('start', { ...input, title: 'Other' }))
})
test('invalid manager results are isolated and retries are bounded', async (t) => {
  const h = fixture(t)
  h.options.answer = () => '{bad}'
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Retry' })
  for (let i = 0; i < 3; i++) {
    h.tick()
    await h.run()
    h.tick()
    assert.equal(h.status().goal.status, 'paused')
    assert.equal(h.status().goal.steps.length, 1)
    if (i < 2) h.cmd('retry', { step: 'manager' })
  }
  assert.throws(() => h.cmd('retry', { step: 'manager' }))
  assert.equal(h.submitted.length, 3)
})
import { checkSpec, formatSpecDiagnostic } from '../server/manager/spec.ts'
test('strict OpenSpec validation runs on isolated Markdown before publication', async () => {
  const change = 'goal-fixture'
  const path = 'openspec/changes/' + change + '/specs/mail/spec.md'
  await assert.rejects(
    checkSpec(change, [{ path, content: 'empty' }]),
    (err) => {
      assert.ok(err.message.startsWith('Strict validation failed: '), err.message)
      assert.match(err.message, /\[ERROR\]/)
      assert.ok(!err.message.includes('Next steps:'), err.message)
      assert.ok(!err.message.includes('watchhouse-spec-'), err.message)
      assert.ok(err.message.length <= 340, err.message)
      return true
    },
  )
  await assert.rejects(
    checkSpec(change, [
      {
        path,
        content:
          '# Mail\n\n## Purpose\nEnsure owners receive only a single copy.\n\n## ADDED Requirements\n\n### Requirement: Mail\n' +
          'Mail SHALL arrive once. '.repeat(25) +
          '\n\n#### Scenario: Normal\n- **WHEN** sent\n- **THEN** mail arrives once\n',
      },
    ]),
    (err) => {
      assert.ok(err.message.startsWith('Strict validation failed: '), err.message)
      assert.match(err.message, /\[WARNING\].*>500 characters/)
      assert.ok(!err.message.includes('Next steps:'), err.message)
      assert.ok(!err.message.includes('watchhouse-spec-'), err.message)
      return true
    },
  )
  await checkSpec(change, [
    {
      path,
      content:
        '# Mail\n\n## Purpose\nEnsure owners receive only a single copy of each notification they request.\n\n## ADDED Requirements\n\n### Requirement: Mail\nMail SHALL arrive once.\n\n#### Scenario: Normal\n- **WHEN** sent\n- **THEN** mail arrives once\n',
    },
  ])
})

test('formatSpecDiagnostic strips ANSI codes, temp cwd, and Next steps noise and caps length', () => {
  const cwd = '/var/folders/ab/watchhouse-spec-xyz'
  const detail = formatSpecDiagnostic(
    {
      stderr: [
        "Change 'goal-1' has issues",
        `\u001b[31m✗ [ERROR]\u001b[0m /private${cwd}/openspec/changes/goal-1/specs/a/spec.md: Missing scenario`,
        `\u001b[33m⚠ [WARNING]\u001b[0m ${cwd}/specs/b/spec.md: Very long requirement`,
        'Next steps:',
        '  - Ignore this help noise',
      ].join('\n'),
    },
    cwd,
  )
  assert.ok(detail.includes('[ERROR] openspec/changes/goal-1/specs/a/spec.md: Missing scenario'))
  assert.ok(detail.includes('[WARNING] specs/b/spec.md: Very long requirement'))
  assert.ok(!detail.includes('\u001b['))
  assert.ok(!detail.includes('watchhouse-spec-xyz'))
  assert.ok(!detail.includes('Next steps'))
  assert.ok(!detail.includes('Ignore this help noise'))

  const capped = formatSpecDiagnostic({ stderr: '[ERROR] ' + 'x'.repeat(500) }, cwd)
  assert.ok(capped.length <= 300)
  assert.ok(capped.endsWith('…'))

  assert.equal(formatSpecDiagnostic({ stderr: '', stdout: '' }, cwd), '')
})
test('all 20 autonomy and initiative combinations respect existing grants', (t) => {
  const h = fixture(t)
  for (const mode of ['Manual', 'Goal-driven', 'Scheduled', 'Continuous']) {
    for (let level = 0; level <= 4; level++) {
      const policy = { ...defaults, mode }
      const project = { ...h.project, autonomyLevel: level }
      if (level < 4 && ['Scheduled', 'Continuous'].includes(mode))
        assert.throws(() => validate(policy, project, h.team))
      else validate(policy, project, h.team)
      for (const [action, min] of Object.entries({
        manage: 1,
        research: 1,
        spec: 1,
        implement: 2,
        review: 2,
        publish: 2,
        queue: 3,
      })) {
        assert.equal(
          permission(project, policy, action, 0).rule,
          level < min ? 'disabled' : mode === 'Manual' ? 'approval' : 'automatic',
        )
        assert.equal(
          permission(
            { ...project, limits: { ...project.limits, allowedActions: [] } },
            policy,
            action,
            0,
          ).rule,
          'disabled',
        )
      }
    }
  }
  const v = h.status()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  assert.throws(() => h.cmd('apply', { revision: v.revision, policy: defaults }), /Stale/)
  assert.equal(h.status().policy.mode, 'Goal-driven')
})

import { createRuntimeController } from '../server/runtime-provider.ts'
import { createBobRunProvider } from '../server/runs/bob-run-provider.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('Bob manager and worker use scoped workspaces and reconcile on Bob after a DAM switch', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'manager-bob-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let controller
  const calls = []
  const h = fixture(t, 1, (store, team) => {
    const bob = createBobRunProvider({
      allowedAgentIds: team.map((b) => b.damAgentId),
      workspaceRoot: root,
      starter: (_, args, { cwd }) => {
        const request = JSON.parse(args.at(-1).split('\n').at(-1))
        calls.push({ request, cwd, args })
        return {
          kill() {
            return true
          },
          onStderr() {},
          onStdout(cb) {
            cb(
              JSON.stringify({
                type: 'result',
                status: 'success',
                last_message: request.stage === 'manage' ? JSON.stringify(plan) : 'Scoped report',
                stats: { session_costs: 0.01 },
              }) + '\n',
            )
          },
          onExit(cb) {
            cb(0, null)
          },
        }
      },
    })
    controller = createRuntimeController({
      store,
      initialProvider: 'bob',
      bobAvailable: true,
      damConfigured: true,
      bobRunProvider: bob,
      damRunProvider: {},
    })
    return controller.runProvider
  })
  h.options.runtime = () => controller.getState().provider
  h.options.planning.enabled = () => controller.getState().provider === 'bob'
  h.options.planning.enforced = () => true
  h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Compare mail sources' })
  h.tick()
  assert.equal(h.status().goal.provider, 'bob')
  controller.setProvider('dam')
  assert.equal((await h.supervisor.claimAndExecuteNext('test')).claimed, false)
  assert.equal(calls.length, 0)
  controller.setProvider('bob')
  const { run } = await h.supervisor.claimAndExecuteNext('test')
  controller.setProvider('dam')
  await h.supervisor.executeRunCommand(run.runId, {
    command: 'reconcile',
    reason: 'test',
    idempotencyKey: randomUUID(),
  })
  h.restart()
  h.tick()
  assert.match(h.status().goal.reason, /Bob Shell/)
  controller.setProvider('bob')
  h.tick()
  await h.run()
  h.tick()
  assert.equal(h.status().goal.status, 'completed', h.status().goal.reason)
  assert.deepEqual(
    calls.map((c) => c.request.stage),
    ['manage', 'research'],
  )
  assert.ok(
    calls.every(
      (c) => c.args.includes('--disable-mcp') && c.cwd.startsWith(join(root, h.project.id) + '/'),
    ),
  )
  assert.notEqual(calls[0].cwd, calls[1].cwd)
  assert.ok(
    calls.every(({ args }) => args[args.indexOf('--max-cost') + 1] === String(defaults.spend)),
  )
  assert.equal(h.status().goal.steps[1].output, 'Scoped report')
})

test('dynamic flags, stale provider commands and unattended runtime changes fail closed', (t) => {
  const h = fixture(t, 4)
  let selected = 'bob'
  h.options.runtime = () => selected
  h.options.planning.enabled = () => false
  h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  assert.throws(() => h.cmd('start', { title: 'Blocked' }), /Bob Shell/)
  h.options.planning.enabled = () => true
  h.options.planning.enforced = () => false
  assert.throws(() => h.cmd('start', { title: 'Blocked' }), /budgets/)
  h.options.planning.enforced = () => true
  assert.throws(() => h.cmd('start', { title: 'Stale', provider: 'dam' }), /Runtime changed/)
  h.cmd('apply', { policy: { ...defaults, mode: 'Scheduled' } })
  selected = 'dam'
  h.restart()
  h.tick()
  assert.equal(h.status().goal, undefined)
  selected = 'bob'
  h.tick()
  assert.equal(h.status().goal.provider, 'bob')
})

test('L4 requires owner approval for sensitive goals and newly discovered sensitive steps', async (t) => {
  for (const title of [
    'authentication',
    'Rotate credentials',
    'Deploy to production',
    'Move money',
    'Sensitive schema',
    'sensitive data',
  ]) {
    const h = fixture(t, 4)
    h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
    h.cmd('start', { title })
    h.tick()
    assert.equal(h.status().goal.pending, 'manager', title)
    assert.equal((await h.supervisor.claimAndExecuteNext('test')).claimed, false)
  }
  for (const extra of [{ instruction: 'Check payments' }, { sensitive: true }]) {
    const h = fixture(t, 4)
    h.options.answer = () => JSON.stringify({ ...plan, steps: [{ ...plan.steps[0], ...extra }] })
    h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
    h.cmd('start', { title: 'Research mail' })
    h.tick()
    await h.run()
    h.tick()
    assert.equal(h.status().goal.pending, 'sources')
    h.cmd('approve', { step: 'sources' })
    h.tick()
    await h.run()
    assert.equal(h.submitted.length, 2)
  }
})
test('oversized outputs pause with a specific reason and support retry', async (t) => {
  const h = fixture(t)
  h.options.answer = () => 'x'.repeat(64001)
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Research mail' })
  h.tick()
  await h.run()
  h.restart()
  h.tick()
  assert.match(h.status().goal.reason, /64,000/)
  assert.equal(h.store.db.prepare('SELECT output FROM manager_results').get().output, '')
  h.cmd('retry', { step: 'manager' })
  h.options.answer = () => JSON.stringify(plan)
  h.tick()
  await h.run()
  h.tick()
  assert.equal(h.status().goal.status, 'active')
})

test('sensitive goals are blocked by canQueue() at L3/L4 and use riskCategory security in Inbox', (t) => {
  for (const level of [3, 4]) {
    const h = fixture(t, level)
    const inboxStore = createMemoryInboxStore({
      db: h.store.db,
      transaction: h.store.transaction,
      clock: h.options.clock,
    })
    const inbox = createOwnerInboxService({
      registryStore: h.store,
      store: inboxStore,
      clock: h.options.clock,
    })
    h.options.inbox = inbox
    h.options.github = {}
    const mgr = createManager(h.options)
    const v0 = mgr.command('local-owner', { action: 'status', projectId: h.project.id })
    mgr.command('local-owner', {
      action: 'apply',
      projectId: h.project.id,
      key: randomUUID(),
      provider: v0.provider,
      registry: v0.registry,
      revision: v0.revision,
      policy: { ...defaults, mode: 'Goal-driven' },
    })
    const v1 = mgr.command('local-owner', { action: 'status', projectId: h.project.id })
    mgr.command('local-owner', {
      action: 'start',
      projectId: h.project.id,
      key: randomUUID(),
      provider: v1.provider,
      registry: v1.registry,
      revision: v1.revision,
      title: 'Rotate production credentials',
    })
    mgr.tick()
    const goal = mgr.command('local-owner', { action: 'status', projectId: h.project.id }).goal
    assert.equal(goal.pending, 'manager')
    const req = inbox.getSnapshot('local-owner').requests.find((r) => r.id === goal.request)
    assert.ok(req, 'expected Inbox request for sensitive step')
    assert.equal(req.riskCategory, 'security')
    assert.equal(mgr.canQueue(h.project.id, 'goal-' + goal.id, 'pr-1'), false)
  }
})

test('githubWorkspace validates replay sha and bounds issue recovery pagination', async (t) => {
  const { store } = fixture(t)
  // 1. Replay of /git/trees without string sha fails closed
  const target = {
    repositoryId: '8',
    repo: 'test/project',
    title: 'Test',
    summary: 'Review',
    decision: 'd-sha',
    change: 'c-sha',
  }
  let treeCalls = 0
  const badShaRemote = githubWorkspace(store.db, target.repo, 'fixture', async (url, req) => {
    if (req.method === 'POST' && url.endsWith('/git/trees')) {
      treeCalls++
      if (treeCalls === 1) throw new Error('timeout')
      return Response.json({})
    }
    if (url.endsWith('/repos/test/project')) {
      return Response.json({ id: 8, full_name: target.repo, default_branch: 'main' })
    }
    if (url.includes('/commits/main')) {
      return Response.json({ sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } })
    }
    return Response.json({ id: 3, login: 'bot' })
  })
  const implRaw = JSON.stringify({
    files: [{ path: 'src/sha-check.js', content: 'export const ok = true\n' }],
  })
  await assert.rejects(
    () => badShaRemote.publish(target, 'implementation', implRaw, 1, () => {}),
    /timeout/,
  )
  await assert.rejects(
    () => badShaRemote.publish(target, 'implementation', implRaw, 1, () => {}),
    /Uncertain GitHub operation/,
  )

  // 2. Issue recovery stops after 10 full pages without looping forever
  let pagesFetched = 0
  const issueTarget = {
    repositoryId: '8',
    repo: 'test/project',
    title: 'Never found',
    summary: 'Review',
    decision: 'd-pages',
  }
  const pagedRemote = githubWorkspace(store.db, issueTarget.repo, 'fixture', async (url, req) => {
    if (req.method === 'POST') throw new Error('timeout')
    if (url.endsWith('/user')) return Response.json({ id: 3, login: 'bot' })
    if (url.includes('/issues?')) {
      pagesFetched++
      return Response.json(
        Array.from({ length: 100 }, (_, i) => ({
          number: pagesFetched * 100 + i,
          user: { id: 3 },
          title: 'Other',
          body: 'Other',
        })),
      )
    }
    return Response.json({ id: 8, full_name: issueTarget.repo, default_branch: 'main' })
  })
  await assert.rejects(() => pagedRemote.issue(issueTarget, () => {}), /timeout/)
  await assert.rejects(
    () => pagedRemote.issue(issueTarget, () => {}),
    /Uncertain GitHub operation/,
  )
  assert.equal(pagesFetched, 10)
})

test('shortenTitle truncates cleanly on word boundaries and clean includes field labels', () => {
  assert.equal(shortenTitle('Short goal title', 120), 'Short goal title')
  const longGoal =
    'Build a comprehensive automated backup restoration verification dashboard that periodically checks snapshot integrity across all staging and production environments and reports actionable alerts'
  const shortened = shortenTitle(longGoal, 120)
  assert.ok(shortened.length <= 120)
  assert.ok(shortened.endsWith('…'))
  const withoutEllipsis = shortened.slice(0, -1)
  assert.ok(longGoal.startsWith(withoutEllipsis))
  assert.equal(longGoal[withoutEllipsis.length], ' ')
  assert.equal(shortenTitle('a'.repeat(150), 120).length, 120)
  assert.ok(shortenTitle('a'.repeat(150), 120).endsWith('…'))
  assert.throws(() => clean('x'.repeat(501), 500, 'Goal title'), /Goal title exceeds 500/)
  assert.throws(() => clean('', 500, 'Issue title'), /Issue title must be non-empty/)
})

test('GitHub formatting produces readable issues, PRs, and commit messages with intact markers', async (t) => {
  const longGoal =
    'Build RestoreProof automated backup verification pilot covering snapshot validation, restore dry runs, timing metrics, and operator sign-off notifications across disposable repositories before rollout'
  const shortTitle = shortenTitle(longGoal, 120)
  const target = {
    repositoryId: '8',
    repo: 'test/project',
    change: 'goal-abc123',
    decision: 'dec-room-planning-1',
    title: shortTitle,
    summary: 'Accepted plan for automated verification.',
    goal: longGoal,
  }
  const issueBody = formatIssueBody(target)
  assert.ok(issueBody.includes('## Summary\n\nAccepted plan for automated verification.'))
  assert.ok(issueBody.includes('## Goal\n\n' + longGoal))
  assert.ok(issueBody.includes('## Scope\n\nTracked under OpenSpec change `goal-abc123`.'))
  assert.equal(issueBody.split('\n').at(-1), '<!-- watchhouse:dec-room-planning-1 -->')

  assert.equal(formatCommitMessage('spec', 7), 'Add OpenSpec proposal for #7')
  assert.equal(formatCommitMessage('implementation', 7), 'Implement #7')

  const specTitle = formatPrTitle('spec', longGoal)
  const implTitle = formatPrTitle('implementation', longGoal)
  assert.ok(specTitle.startsWith('Spec: ') && specTitle.length <= 120)
  assert.ok(implTitle.startsWith('Implementation: ') && implTitle.length <= 120)

  const manyFiles = Array.from({ length: 23 }, (_, i) => ({ path: `src/file-${i}.ts` }))
  const prBody = formatPrBody(target, 'implementation', 7, manyFiles)
  assert.ok(prBody.startsWith('Refs #7\n'))
  assert.ok(prBody.includes('### Changed files (23 files)'))
  assert.ok(prBody.includes('- `src/file-19.ts`'))
  assert.ok(!prBody.includes('- `src/file-20.ts`'))
  assert.ok(prBody.includes('…and 3 more files'))
  assert.equal((prBody.match(/^- \[ \] /gm) ?? []).length, 3)
  assert.ok(
    prBody.includes(
      '<details>\n<summary>Watchhouse metadata</summary>\n\n- Decision: `dec-room-planning-1`',
    ),
  )

  // End-to-end check: long >180-char goal publishes via createManager without HTTP 422
  const h = fixture(t, 2)
  const id = h.project.id
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    allowDisposableAdapter: true,
  })
  const accepted = {
    id: 'r-long',
    projectId: id,
    kind: 'planning',
    question: longGoal,
    decision: { decisionId: 'dec-long', outcome: 'accept', rationale: 'Accepted long goal' },
    issueIntents: [
      {
        projectId: id,
        title: longGoal,
        decisionId: 'dec-long',
        summary: 'Accepted long goal summary',
      },
    ],
  }
  h.store.db
    .prepare('UPDATE project_intake SET goal=?,room_id=?,review_json=? WHERE project_id=?')
    .run(
      longGoal,
      'r-long',
      JSON.stringify({ report: { repository: { name: 'test/project', id: '8' } } }),
      id,
    )
  h.options.planning.rooms = { getSnapshot: () => ({ rooms: [accepted] }) }
  const sent = []
  const remote = githubWorkspace(h.store.db, 'test/project', 'fixture', async (url, req) => {
    if (req.method === 'POST') {
      const payload = JSON.parse(req.body)
      sent.push({ url, payload })
      return Response.json({ number: 11, sha: 'f'.repeat(40) })
    }
    if (url.endsWith('/user')) return Response.json({ id: 7, login: 'owner' })
    if (url.endsWith('/commits/main'))
      return Response.json({ sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } })
    return Response.json({ id: 8, full_name: 'test/project', default_branch: 'main' })
  })
  h.options.answer = ({ stage }) =>
    stage === 'manage'
      ? JSON.stringify({
          rationale: 'Deliver long goal',
          steps: ['spec', 'implement'].map((action, i) => ({
            id: action,
            action,
            binding: i ? 'binding-backend' : 'binding-architect',
            instruction: 'Deliver',
            check: 'Test',
            depends: i ? ['spec'] : [],
          })),
        })
      : JSON.stringify({ files: [{ path: 'src/ok.ts', content: 'export const ok = true\n' }] })
  Object.assign(h.options, { deliveryStore: ds, delivery, github: remote })
  const m = h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: longGoal })
  h.tick()
  await h.run()
  h.tick()
  await m.publish(
    'local-owner',
    {
      stage: 'issue',
      projectId: id,
      goal: h.status().goal.id,
      registry: h.status().registry,
      revision: h.status().revision,
    },
    () => true,
  )
  assert.equal(sent.length, 1)
  assert.equal(sent[0].payload.title, shortTitle)
  assert.ok(sent[0].payload.title.length <= 120)
  assert.ok(sent[0].payload.body.includes('## Goal\n\n' + longGoal))
  assert.ok(sent[0].payload.body.endsWith('<!-- watchhouse:dec-long -->'))

  // Verify wire commit message, PR title, and PR body via githubWorkspace.publish
  const wireWrites = []
  const prRemote = githubWorkspace(h.store.db, 'test/project', 'fixture', async (url, req) => {
    if (url.endsWith('/user')) return Response.json({ id: 7, login: 'owner' })
    if (url.endsWith('/commits/main'))
      return Response.json({ sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } })
    if (req.method === 'POST') {
      const payload = JSON.parse(req.body)
      wireWrites.push({ url, payload })
      return Response.json({ number: 12, sha: 'e'.repeat(40) })
    }
    return Response.json({ id: 8, full_name: 'test/project', default_branch: 'main' })
  })
  await prRemote.publish(
    target,
    'implementation',
    JSON.stringify({ files: [{ path: 'src/verify.ts', content: 'export const v = 1\n' }] }),
    11,
    () => {},
  )
  const commitWrite = wireWrites.find((w) => w.url.endsWith('/git/commits'))
  const prWrite = wireWrites.find((w) => w.url.endsWith('/pulls'))
  assert.equal(commitWrite.payload.message, 'Implement #11')
  assert.ok(prWrite.payload.title.startsWith('Implementation: '))
  assert.ok(prWrite.payload.title.length <= 120)
  assert.ok(prWrite.payload.body.startsWith('Refs #11\n'))
  assert.ok(prWrite.payload.body.includes('### Changed files (1 file)\n\n- `src/verify.ts`'))
  assert.ok(prWrite.payload.body.includes('<summary>Watchhouse metadata</summary>'))
  assert.ok(prWrite.payload.body.includes('- Decision: `dec-room-planning-1`'))
})

test('formatIssueBody omits duplicate Goal already in summary and preserves distinct Goal', () => {
  const base = {
    repositoryId: '8',
    repo: 'test/project',
    change: 'goal-dedupe',
    decision: 'dec-dedupe-1',
    title: 'Short issue title',
    summary:
      'Build RestoreProof automated backup verification pilot covering snapshot validation and restore dry runs.',
  }
  // Substring/prefix of summary with different whitespace -> omit ## Goal
  const duplicate = formatIssueBody({
    ...base,
    goal: 'Build RestoreProof automated\n  backup verification pilot',
  })
  assert.ok(!duplicate.includes('## Goal'))
  assert.equal(duplicate.split('\n').at(-1), '<!-- watchhouse:dec-dedupe-1 -->')

  // Matches title (normalized whitespace) -> omit ## Goal
  const sameAsTitle = formatIssueBody({
    ...base,
    goal: '  Short   issue\ttitle  ',
  })
  assert.ok(!sameAsTitle.includes('## Goal'))
  assert.equal(sameAsTitle.split('\n').at(-1), '<!-- watchhouse:dec-dedupe-1 -->')

  // Adds distinct text not in summary -> emit ## Goal
  const distinct = formatIssueBody({
    ...base,
    goal: 'Build RestoreProof pilot with weekly operator sign-off emails across staging repos.',
  })
  assert.ok(
    distinct.includes(
      '## Goal\n\nBuild RestoreProof pilot with weekly operator sign-off emails across staging repos.',
    ),
  )
  assert.equal(distinct.split('\n').at(-1), '<!-- watchhouse:dec-dedupe-1 -->')
})

test('autonomy-based default Manager policies apply only when no saved row exists', (t) => {
  assert.equal(defaultPolicyForProject({ autonomyLevel: 0, limits: { maxSpendUsd: 0, maxTokens: 0 } }).mode, 'Manual')
  assert.equal(defaultPolicyForProject({ autonomyLevel: 1, limits: { maxSpendUsd: 5, maxTokens: 30000 } }).mode, 'Manual')
  assert.equal(defaultPolicyForProject({ autonomyLevel: 2, limits: { maxSpendUsd: 0, maxTokens: 0 } }).mode, 'Goal-driven')
  assert.equal(defaultPolicyForProject({ autonomyLevel: 3, limits: { maxSpendUsd: 5, maxTokens: 30000 } }).mode, 'Goal-driven')
  assert.deepEqual(
    defaultPolicyForProject({ autonomyLevel: 4, limits: { maxSpendUsd: 5, maxTokens: 30000 } }),
    { ...defaults, mode: 'Continuous', maxCycles: 3, cooldownMinutes: 15 },
  )
  assert.equal(defaultPolicyForProject({ autonomyLevel: 4, limits: { maxSpendUsd: 0, maxTokens: 30000 } }).mode, 'Goal-driven')
  assert.equal(defaultPolicyForProject({ autonomyLevel: 4, limits: { maxSpendUsd: 5, maxTokens: 0 } }).mode, 'Goal-driven')

  // Verify through createManager status() with no manager_projects row
  for (const [level, expectedMode] of [
    [0, 'Manual'],
    [1, 'Manual'],
    [2, 'Goal-driven'],
    [3, 'Goal-driven'],
    [4, 'Continuous'],
  ]) {
    const h = fixture(t, level)
    const view = h.status()
    assert.equal(view.policy.mode, expectedMode, `L${level} default mode`)
    if (level === 4) {
      assert.equal(view.policy.maxCycles, 3)
      assert.equal(view.policy.cooldownMinutes, 15)
      assert.equal(view.scheduleProvider, 'dam')
    }
    // Saving an explicit policy overrides the autonomy default
    h.cmd('apply', { policy: { ...defaults, mode: 'Manual' } })
    assert.equal(h.status().policy.mode, 'Manual')
  }
})
