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
import { createManager, defaultPolicyForProject, isL4Auto } from '../server/manager/service.ts'
import { createRoomsStore } from '../server/store/rooms-store.ts'
import { createRoomsService } from '../server/rooms/service.ts'
import { buildGhEnv } from '../server/delivery/github-adapter.ts'
import {
  completeAgentPrReview,
  parseAgentPrVerdict,
  requestAgentPrReviews,
  selectEligibleFloorReviewers,
} from '../server/delivery/pr-review.ts'
import { clean, parsePlan, shortenTitle, validate, occurrence } from '../server/manager/plan.ts'
import {
  githubWorkspace,
  documents,
  formatCommitMessage,
  formatIssueBody,
  formatPrBody,
  formatPrTitle,
  parseFileProposalJson,
} from '../server/manager/github.ts'
import { verified } from '../server/manager/delivery.ts'
import { validateDeliverySnapshot } from '../src/delivery/validation.ts'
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

test('L4 with autoAdvance: false requires owner approval for sensitive goals and newly discovered sensitive steps', async (t) => {
  for (const title of [
    'authentication',
    'Rotate credentials',
    'Move money',
    'Sensitive schema',
    'sensitive data',
  ]) {
    const h = fixture(t, 4)
    h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven', autoAdvance: false } })
    h.cmd('start', { title })
    h.tick()
    assert.equal(h.status().goal.pending, 'manager', title)
    assert.equal((await h.supervisor.claimAndExecuteNext('test')).claimed, false)
  }
  for (const extra of [{ instruction: 'Check payments' }, { sensitive: true }]) {
    const h = fixture(t, 4)
    h.options.answer = () => JSON.stringify({ ...plan, steps: [{ ...plan.steps[0], ...extra }] })
    h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven', autoAdvance: false } })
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
      policy: {
        ...defaults,
        mode: 'Goal-driven',
        ...(level === 4 ? { autoAdvance: false } : {}),
      },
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
    { ...defaults, mode: 'Continuous', autoAdvance: true, maxCycles: 3, cooldownMinutes: 15 },
  )
  assert.equal(defaultPolicyForProject({ autonomyLevel: 4, limits: { maxSpendUsd: 0, maxTokens: 30000 } }).mode, 'Goal-driven')
  assert.equal(defaultPolicyForProject({ autonomyLevel: 4, limits: { maxSpendUsd: 0, maxTokens: 30000 } }).autoAdvance, true)
  assert.equal(defaultPolicyForProject({ autonomyLevel: 4, limits: { maxSpendUsd: 5, maxTokens: 0 } }).mode, 'Goal-driven')
  assert.equal(defaultPolicyForProject({ autonomyLevel: 4, limits: { maxSpendUsd: 5, maxTokens: 0 } }).autoAdvance, true)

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

test('ManagerView.githubConfigured reflects whether a GitHub adapter is configured', (t) => {
  const h = fixture(t, 2)
  assert.equal(h.status().githubConfigured, false)

  h.options.github = {
    issue: async () => ({ number: 1 }),
    publish: async () => ({ number: 2 }),
    merged: async () => true,
    archive: async () => {},
  }
  h.restart()
  assert.equal(h.status().githubConfigured, true)
})

test('failed run surfaces blocker reason on paused goal and step details', async (t) => {
  const h = fixture(t, 1)
  const blockerText = 'Budget cap reached before reading repository files.'
  h.options.answer = (planning) =>
    planning?.stage === 'manage' ? JSON.stringify(plan) : 'ignored'
  h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Identify gaps' })
  h.tick()
  await h.run() // manager step completes
  h.tick() // queues 'sources' step
  const before = h.status()
  const step = before.goal.steps.find((s) => s.id === 'sources')
  assert.ok(step)

  // Execute the delegated step, then mark its run failed with a blocker reason
  const claimed = await h.supervisor.claimAndExecuteNext('test')
  assert.equal(claimed.claimed, true)
  h.store.db
    .prepare('UPDATE runs SET state=?, blocker=?, terminal_confirmed_at=? WHERE run_id=?')
    .run('failed', blockerText, new Date(Date.UTC(2026, 4, 1, 11)).toISOString(), claimed.run.runId)

  h.tick()
  const after = h.status()
  assert.equal(after.goal.status, 'paused')
  assert.equal(after.goal.reason, `sources failed: ${blockerText}`)
  const failedStep = after.goal.steps.find((s) => s.id === 'sources')
  assert.equal(failedStep.runState, 'failed')
  assert.equal(failedStep.error, blockerText)
})

test('formatIssueBody renders rich research, planning room, action items, dissent, and steps', () => {
  const body = formatIssueBody({
    repositoryId: '8',
    repo: 'test/project',
    change: 'goal-rich',
    decision: 'dec-rich-1',
    title: 'Identify gaps',
    summary: 'Address missing test coverage and docs.',
    rationale: 'Start with read-only inventory before proposing changes.',
    researchFindings: [{ stepId: 'research-gaps', summary: 'CLI error paths lack unit tests.' }],
    roomPositions: [
      {
        role: 'manager',
        stance: 'accept',
        summary: 'Proceed with scoped spec.',
        proposedAction: 'Draft OpenSpec proposal.',
      },
    ],
    actionItems: [
      { owner: 'architect', summary: 'Write spec', dueCondition: 'before PR' },
    ],
    dissent: ['Reviewer asked for broader fixture coverage.'],
    plannedSteps: [
      {
        id: 'spec-gap-fixes',
        action: 'spec',
        instruction: 'Draft OpenSpec change',
        check: 'Valid OpenSpec package',
      },
    ],
  })
  assert.ok(body.includes('## Manager Plan Rationale\n\nStart with read-only inventory'))
  assert.ok(body.includes('## Research Findings\n\n### research-gaps\n\nCLI error paths lack unit tests.'))
  assert.ok(body.includes('## Planning Room Positions\n\n- **manager** (`accept`): Proceed with scoped spec.\n  - Proposed action: Draft OpenSpec proposal.'))
  assert.ok(body.includes('## Action Items\n\n- [ ] **architect**: Write spec (before PR)'))
  assert.ok(body.includes('## Recorded Dissent\n\n- Reviewer asked for broader fixture coverage.'))
  assert.ok(body.includes('## Planned Steps\n\n- `spec-gap-fixes` (spec): Draft OpenSpec change — _Check:_ Valid OpenSpec package'))
  assert.equal(body.split('\n').at(-1), '<!-- watchhouse:dec-rich-1 -->')
})

test('publish replaces generic planning meeting title with goal title and includes findings', async (t) => {
  const h = fixture(t, 2)
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    allowDisposableAdapter: true,
  })
  const sentIssues = []
  h.options.planning.rooms = {
    getSnapshot: () => ({
      schemaVersion: 1,
      source: 'live',
      snapshotAt: new Date(Date.UTC(2026, 4, 1, 11)).toISOString(),
      projects: [{ id: h.project.id, name: 'calc' }],
      issueIntents: [],
      rooms: [
        {
          id: 'room-generic',
          projectId: h.project.id,
          projectName: 'calc',
          workRef: 'work-1',
          kind: 'planning',
          title: 'Follow-up planning meeting',
          question: 'Identify calculator test gaps',
          presenterId: 'mgr',
          presenterEvidence: [],
          requiredRoles: ['manager', 'research'],
          challengerId: 'res',
          deadlineAt: new Date(Date.UTC(2026, 4, 2, 11)).toISOString(),
          outcomeRule: 'Review evidence',
          phase: 'decided',
          round: 1,
          submissionStatuses: [],
          revealedPositions: [
            {
              id: 'pos-1',
              round: 1,
              participantId: 'res',
              role: 'research',
              isChallenger: true,
              stance: 'accept',
              severity: 'info',
              summary: 'Division-by-zero edge case is untested.',
              evidence: [],
              proposedAction: 'Add regression test.',
              submittedAt: new Date(Date.UTC(2026, 4, 1, 10, 50)).toISOString(),
            },
          ],
          demoFeedback: [],
          decision: {
            decisionId: 'dec-generic',
            outcome: 'accept',
            rationale: 'Accepted to close coverage gaps.',
            dissent: [],
            revisitTrigger: null,
            decidedBy: 'local-owner',
            decidedAt: new Date(Date.UTC(2026, 4, 1, 11)).toISOString(),
            actionItems: [],
            prVoteAuthority: false,
          },
          issueIntents: [
            {
              intentId: 'intent-1',
              decisionId: 'dec-generic',
              projectId: h.project.id,
              roomId: 'room-generic',
              title: 'Follow-up planning meeting',
              summary: 'Identify calculator test gaps',
              status: 'queued_for_08',
              createdAt: new Date(Date.UTC(2026, 4, 1, 11)).toISOString(),
            },
          ],
          escalatedInboxRequestId: null,
          implementationPausedForSpec: false,
          specAmendmentRequested: false,
          requiresReDemo: false,
          createdAt: new Date(Date.UTC(2026, 4, 1, 10)).toISOString(),
          updatedAt: new Date(Date.UTC(2026, 4, 1, 11)).toISOString(),
        },
      ],
    }),
  }
  const remote = {
    issue: async (target) => {
      sentIssues.push(target)
      return 7
    },
    publish: async () => ({ number: 8, sha: 'e'.repeat(40) }),
    merged: async () => true,
    archive: async () => {},
  }
  Object.assign(h.options, { deliveryStore: ds, delivery, github: remote })
  h.store.db
    .prepare('UPDATE project_intake SET goal=?, room_id=?, review_json=? WHERE project_id=?')
    .run(
      'Identify calculator test gaps',
      'room-generic',
      JSON.stringify({ report: { repository: { name: 'test/project', id: '8' } } }),
      h.project.id,
    )
  h.options.answer = (planning) =>
    planning?.stage === 'manage'
      ? JSON.stringify({
          rationale: 'Investigate calculator test suite first.',
          steps: [
            {
              id: 'research-gaps',
              action: 'research',
              binding: h.team[1].bindingId,
              instruction: 'Audit test script coverage',
              check: 'List missing test paths',
              depends: [],
            },
            {
              id: 'spec-fixes',
              action: 'spec',
              binding: h.team[2].bindingId,
              instruction: 'Draft OpenSpec for gap fixes',
              check: 'Valid OpenSpec package',
              depends: ['research-gaps'],
            },
          ],
        })
      : 'Found missing division-by-zero tests in calc/cli.test.mjs.'

  const m = h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Identify calculator test gaps' })
  h.tick()
  await h.run() // manager step
  h.tick()
  await h.run() // research-gaps step
  h.tick() // attaches room-generic

  const view = h.status()
  await m.publish(
    'local-owner',
    {
      action: 'publish',
      stage: 'issue',
      projectId: h.project.id,
      goal: view.goal.id,
      provider: view.provider,
      registry: view.registry,
      revision: view.revision,
      key: randomUUID(),
    },
    () => true,
  )
  assert.equal(sentIssues.length, 1)
  assert.equal(sentIssues[0].title, 'Identify calculator test gaps')
  assert.equal(sentIssues[0].researchFindings[0].stepId, 'research-gaps')
  assert.match(sentIssues[0].researchFindings[0].summary, /division-by-zero/)
  assert.equal(sentIssues[0].roomPositions[0].role, 'research')
  assert.match(sentIssues[0].roomPositions[0].summary, /untested/)
})

test('documents throws IntakeError 422 on non-JSON output and accepts fenced JSON', () => {
  assert.throws(
    () => documents('path must be an absolute path (e.g. /tmp/file.ts)', 'spec', 'goal-1'),
    (err) => err.status === 422 && /not valid JSON/i.test(err.message),
  )
  const fenced = [
    '```json',
    JSON.stringify({
      files: [{ path: 'src/calc.ts', content: 'export const x = 1\n' }],
    }),
    '```',
  ].join('\n')
  const parsed = documents(fenced, 'implementation', 'goal-1')
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].path, 'src/calc.ts')
})

test('advance pauses on non-JSON spec output instead of marking complete and allows retry', async (t) => {
  const h = fixture(t, 2)
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    allowDisposableAdapter: true,
  })
  Object.assign(h.options, { deliveryStore: ds, delivery })
  h.options.planning.rooms = {
    getSnapshot: () => ({
      rooms: [
        {
          id: 'room-spec-json',
          projectId: h.project.id,
          kind: 'planning',
          question: 'Fix spec parsing',
          decision: { decisionId: 'dec-1', outcome: 'accept', rationale: 'Accepted' },
          issueIntents: [],
        },
      ],
    }),
  }
  h.store.db
    .prepare('UPDATE project_intake SET goal=?, room_id=? WHERE project_id=?')
    .run('Fix spec parsing', 'room-spec-json', h.project.id)
  let specCalls = 0
  h.options.answer = ({ stage }) => {
    if (stage === 'manage') {
      return JSON.stringify({
        rationale: 'Draft spec first',
        steps: [
          {
            id: 'spec-step',
            action: 'spec',
            binding: 'binding-architect',
            instruction: 'Draft OpenSpec JSON',
            check: 'Valid JSON proposal',
            depends: [],
          },
        ],
      })
    }
    specCalls++
    return specCalls === 1
      ? 'path must be an absolute path (not JSON)'
      : JSON.stringify({ files: [{ path: 'openspec/changes/goal-1/proposal.md', content: '# Prop\n' }] })
  }
  h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Fix spec parsing' })
  h.tick()
  await h.run() // manager step
  h.tick()
  await h.run() // spec-step returns invalid non-JSON
  h.tick()

  const paused = h.status()
  assert.equal(paused.goal.status, 'paused')
  assert.match(paused.goal.reason, /^Invalid spec output: .*not valid JSON/i)
  assert.equal(paused.goal.steps.find((s) => s.id === 'spec-step').output, undefined)

  h.cmd('retry', { step: 'spec-step' })
  h.tick()
  await h.run() // spec-step retry returns valid JSON
  h.tick()
  const after = h.status()
  assert.ok(after.goal.steps.find((s) => s.id === 'spec-step').output)
})

test('owner can satisfy issue, have agent revise and modify existing issue, or close and replace it', async (t) => {
  const h = fixture(t, 2)
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    allowDisposableAdapter: true,
  })
  const calls = []
  let nextIssueNum = 10
  const remote = githubWorkspace(h.store.db, 'test/project', 'fixture', async (url, req) => {
    const method = req.method ?? 'GET'
    const body = req.body ? JSON.parse(req.body) : undefined
    calls.push({ method, url, body })
    if (url.endsWith('/user')) return Response.json({ id: 7, login: 'owner' })
    if (url.endsWith('/repos/test/project')) {
      return Response.json({ id: 8, full_name: 'test/project', default_branch: 'main' })
    }
    if (method === 'POST' && url.endsWith('/issues')) {
      return Response.json({ number: nextIssueNum++ })
    }
    if (method === 'GET' && /\/issues\/(\d+)$/.test(url)) {
      return Response.json({
        number: Number(url.split('/').pop()),
        body: '## Summary\n\nInitial\n\n<!-- watchhouse:dec-rev -->',
      })
    }
    if (method === 'PATCH' && /\/issues\/(\d+)$/.test(url)) {
      return Response.json({ number: Number(url.split('/').pop()), ...body })
    }
    if (method === 'POST' && /\/issues\/(\d+)\/comments$/.test(url)) {
      return Response.json({ id: 99, ...body })
    }
    return Response.json({})
  })
  h.options.planning.rooms = {
    getSnapshot: () => ({
      rooms: [
        {
          id: 'room-rev',
          projectId: h.project.id,
          kind: 'planning',
          question: 'Audit calculator tests',
          revealedPositions: [],
          decision: { decisionId: 'dec-rev', outcome: 'accept', rationale: 'Initial rationale' },
          issueIntents: [
            {
              intentId: 'intent-rev',
              decisionId: 'dec-rev',
              projectId: h.project.id,
              roomId: 'room-rev',
              title: 'Follow-up planning meeting',
              summary: 'Initial summary',
              status: 'queued_for_08',
              createdAt: new Date(Date.UTC(2026, 4, 1, 11)).toISOString(),
            },
          ],
        },
      ],
    }),
  }
  Object.assign(h.options, { deliveryStore: ds, delivery, github: remote })
  h.store.db
    .prepare('UPDATE project_intake SET goal=?, room_id=?, review_json=? WHERE project_id=?')
    .run(
      'Audit calculator tests',
      'room-rev',
      JSON.stringify({ report: { repository: { name: 'test/project', id: '8' } } }),
      h.project.id,
    )
  h.options.answer = ({ stage }) => {
    if (stage === 'manage') {
      return JSON.stringify({
        rationale: 'Start with spec',
        steps: [
          {
            id: 'spec-step',
            action: 'spec',
            binding: 'binding-architect',
            instruction: 'Draft spec',
            check: 'Valid OpenSpec',
            depends: [],
          },
        ],
      })
    }
    if (stage === 'issue_revision') {
      return JSON.stringify({
        title: 'Audit calculator CLI and engine tests',
        summary: 'Close division-by-zero and invalid-input coverage gaps.',
        details: '- Add CLI error-path tests\n- Document test script scope',
      })
    }
    return JSON.stringify({ files: [{ path: 'openspec/changes/goal-1/proposal.md', content: '# Prop\n' }] })
  }

  const m = h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Audit calculator tests' })
  h.tick()
  await h.run() // manager
  h.tick()

  const pub = (stage, extra = {}) => {
    const v = h.status()
    return m.publish(
      'local-owner',
      {
        stage,
        projectId: h.project.id,
        goal: v.goal.id,
        provider: v.provider,
        registry: v.registry,
        revision: v.revision,
        key: randomUUID(),
        ...extra,
      },
      () => true,
    )
  }

  // Publish initial issue #10
  await pub('issue')
  assert.equal(h.status().goal.links.issueNumber, 10)

  // 1. Mark satisfied
  h.cmd('issue_satisfy')
  assert.equal(h.status().goal.issueReview.status, 'satisfied')
  assert.equal(h.status().goal.issueReview.issueNumber, 10)

  // 2. Request agent revision & apply as modify (PATCH #10)
  h.cmd('issue_revise', { mode: 'modify', feedback: 'Include CLI error-path details' })
  assert.equal(h.status().goal.issueRevision.status, 'drafting')
  await h.run() // spec-step (already queued)
  await h.run() // issue_revision run
  h.tick()
  const drafted = h.status()
  assert.equal(drafted.goal.issueRevision.status, 'ready')
  assert.equal(drafted.goal.issueRevision.draft.title, 'Audit calculator CLI and engine tests')

  await pub('issue_modify', { useDraft: true })
  const patchModify = calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/issues/10'))
  assert.ok(patchModify)
  assert.equal(patchModify.body.title, 'Audit calculator CLI and engine tests')
  assert.ok(patchModify.body.body.includes('## Details\n\n- Add CLI error-path tests'))
  assert.ok(patchModify.body.body.includes('<!-- watchhouse:dec-rev -->'))
  assert.equal(h.status().goal.issueReview.status, 'revised')

  // 3. Replace issue #10 -> opens #11, comments on #10, closes #10, updates trace + links
  await pub('issue_replace', { useDraft: false, feedback: 'Start fresh with updated scope' })
  const createNew = calls.find((c) => c.method === 'POST' && c.url.endsWith('/issues') && calls.indexOf(c) > 3)
  const commentOld = calls.find((c) => c.method === 'POST' && c.url.endsWith('/issues/10/comments'))
  const closeOld = calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/issues/10') && c.body?.state === 'closed')
  assert.ok(createNew)
  assert.ok(commentOld)
  assert.match(commentOld.body.body, /Superseded by #11/)
  assert.ok(closeOld)
  assert.equal(closeOld.body.state_reason, 'not_planned')
  const replaced = h.status()
  assert.equal(replaced.goal.links.issueNumber, 11)
  assert.equal(replaced.goal.issueReview.status, 'replaced')
  assert.equal(replaced.goal.issueReview.previousIssueNumber, 10)
})

test('new goal reusing an accepted decision adopts prior pre-PR parent issue trace and proceeds to OpenSpec PR', async (t) => {
  const h = fixture(t, 2)
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    allowDisposableAdapter: true,
  })
  const remote = githubWorkspace(h.store.db, 'test/project', 'fixture', async (url, req) => {
    const method = req.method ?? 'GET'
    if (url.endsWith('/user')) return Response.json({ id: 7, login: 'owner' })
    if (url.endsWith('/repos/test/project')) {
      return Response.json({ id: 8, full_name: 'test/project', default_branch: 'main' })
    }
    if (url.endsWith('/commits/main')) {
      return Response.json({ sha: 'a'.repeat(40), commit: { tree: { sha: 'b'.repeat(40) } } })
    }
    if (method === 'POST' && url.endsWith('/issues')) {
      return Response.json({ number: 15 })
    }
    if (method === 'POST' && url.endsWith('/git/trees')) {
      return Response.json({ sha: 'c'.repeat(40) })
    }
    if (method === 'POST' && url.endsWith('/git/commits')) {
      return Response.json({ sha: 'd'.repeat(40) })
    }
    if (method === 'POST' && url.endsWith('/git/refs')) {
      return Response.json({ ref: 'refs/heads/watchhouse/spec' })
    }
    if (method === 'POST' && url.endsWith('/pulls')) {
      return Response.json({ number: 16 })
    }
    return Response.json({})
  })
  h.options.planning.rooms = {
    getSnapshot: () => ({
      rooms: [
        {
          id: 'room-adopt',
          projectId: h.project.id,
          kind: 'planning',
          question: 'Adopt issue trace',
          revealedPositions: [],
          decision: { decisionId: 'dec-adopt', outcome: 'accept', rationale: 'Accepted' },
          issueIntents: [
            {
              intentId: 'intent-adopt',
              decisionId: 'dec-adopt',
              projectId: h.project.id,
              roomId: 'room-adopt',
              title: 'Adopt issue trace',
              summary: 'Reuse issue #15 on restarted goal',
              status: 'queued_for_08',
              createdAt: new Date(Date.UTC(2026, 4, 1, 11)).toISOString(),
            },
          ],
        },
      ],
    }),
  }
  Object.assign(h.options, { deliveryStore: ds, delivery, github: remote })
  h.store.db
    .prepare('UPDATE project_intake SET goal=?, room_id=?, review_json=? WHERE project_id=?')
    .run(
      'Adopt issue trace',
      'room-adopt',
      JSON.stringify({ report: { repository: { name: 'test/project', id: '8' } } }),
      h.project.id,
    )
  let currentChange = ''
  h.options.answer = ({ stage, managerId }) => {
    currentChange = 'goal-' + managerId
    if (stage === 'manage') {
      return JSON.stringify({
        rationale: 'Draft OpenSpec proposal',
        steps: [
          {
            id: 'spec-step',
            action: 'spec',
            binding: 'binding-architect',
            instruction: 'Draft OpenSpec package',
            check: 'Valid OpenSpec',
            depends: [],
          },
        ],
      })
    }
    return JSON.stringify({
      files: [
        {
          path: `openspec/changes/${currentChange}/proposal.md`,
          content: '# Proposal\n\n## Why\nTest\n\n## What Changes\n- Add test\n\n## Impact\n- Tests\n',
        },
        {
          path: `openspec/changes/${currentChange}/design.md`,
          content: '# Design\n\nMinimal.\n',
        },
        {
          path: `openspec/changes/${currentChange}/tasks.md`,
          content: '## 1. Tasks\n- [ ] 1.1 Verify\n',
        },
        {
          path: `openspec/changes/${currentChange}/specs/calc/spec.md`,
          content: '## ADDED Requirements\n\n### Requirement: Adopt\nThe system SHALL adopt traces.\n\n#### Scenario: Adopted\n- **WHEN** a new goal starts\n- **THEN** it links the existing issue\n',
        },
      ],
    })
  }

  const m = h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  // Goal 1 publishes Issue #15 then gets cancelled before opening any PR
  h.cmd('start', { title: 'Adopt issue trace' })
  h.tick()
  await h.run() // manager step
  h.tick() // attaches room-adopt
  const g1 = h.status()
  await m.publish(
    'local-owner',
    {
      stage: 'issue',
      projectId: h.project.id,
      goal: g1.goal.id,
      provider: g1.provider,
      registry: g1.registry,
      revision: g1.revision,
      key: randomUUID(),
    },
    () => true,
  )
  assert.equal(h.status().goal.links.issueNumber, 15)
  h.cmd('cancel')
  h.tick()
  // Confirm cancellation of queued spec-step run
  const g1Runs = h.status().goal.steps.filter((s) => s.run)
  for (const s of g1Runs) {
    h.store.db.prepare('UPDATE runs SET state=?, terminal_confirmed_at=? WHERE run_id=?').run(
      'cancelled',
      new Date(Date.UTC(2026, 4, 1, 11)).toISOString(),
      s.run,
    )
  }
  h.tick()
  assert.equal(h.status().goal.status, 'cancelled')

  // Goal 2 starts for the same project & title -> automatically adopts Issue #15
  h.cmd('start', { title: 'Adopt issue trace' })
  h.tick()
  await h.run() // manager step for goal 2
  h.tick() // attaches room-adopt and adopts prior trace
  const g2 = h.status()
  assert.equal(g2.goal.links.issueNumber, 15)
  assert.equal(ds.getTrace('goal-' + g2.goal.id)?.parentIssueId, '#15')

  await h.run() // spec-step for goal 2
  h.tick()
  const ready = h.status()
  await m.publish(
    'local-owner',
    {
      stage: 'spec',
      projectId: h.project.id,
      goal: ready.goal.id,
      provider: ready.provider,
      registry: ready.registry,
      revision: ready.revision,
      key: randomUUID(),
    },
    () => true,
  )
  assert.equal(h.status().goal.links.specPrNumber, 16)
})

test('defaults.spend is $1.00 and defaultPolicyForProject clamps to smaller project caps', () => {
  assert.equal(defaults.spend, 1)
  assert.equal(
    defaultPolicyForProject({ autonomyLevel: 2, limits: { maxSpendUsd: 0.5, maxTokens: 0 } }).spend,
    0.5,
  )
  assert.equal(
    defaultPolicyForProject({ autonomyLevel: 2, limits: { maxSpendUsd: 5, maxTokens: 0 } }).spend,
    1,
  )
  assert.equal(
    defaultPolicyForProject({ autonomyLevel: 2, limits: { maxSpendUsd: 0, maxTokens: 0 } }).spend,
    1,
  )
})

test('buildGhEnv prefers Watchhouse GitHub tokens with explicit GH_HOST and preserves ambient tokens when unset', () => {
  const managerOnly = buildGhEnv({
    WATCHHOUSE_MANAGER_GITHUB_TOKEN: 'mgr-token',
    WATCHHOUSE_IMPORT_TOKEN: 'imp-token',
  })
  assert.equal(managerOnly.GH_TOKEN, 'mgr-token')
  assert.equal(managerOnly.GH_HOST, 'github.com')

  const customHost = buildGhEnv({
    WATCHHOUSE_MANAGER_GITHUB_TOKEN: 'mgr-token',
    WATCHHOUSE_GITHUB_HOST: 'github.example.com',
  })
  assert.equal(customHost.GH_TOKEN, 'mgr-token')
  assert.equal(customHost.GH_HOST, 'github.example.com')

  const importOnly = buildGhEnv({ WATCHHOUSE_IMPORT_TOKEN: 'imp-token' })
  assert.equal(importOnly.GH_TOKEN, 'imp-token')
  assert.equal(importOnly.GH_HOST, 'github.com')

  const overrideAmbientGh = buildGhEnv({
    GH_TOKEN: 'stale-gh',
    GH_HOST: 'enterprise.example.com',
    WATCHHOUSE_MANAGER_GITHUB_TOKEN: 'mgr-token',
  })
  assert.equal(overrideAmbientGh.GH_TOKEN, 'mgr-token')
  assert.equal(overrideAmbientGh.GH_HOST, 'github.com')

  const overrideAmbientGithub = buildGhEnv({
    GITHUB_TOKEN: 'stale-github',
    WATCHHOUSE_MANAGER_GITHUB_TOKEN: 'mgr-token',
  })
  assert.equal(overrideAmbientGithub.GH_TOKEN, 'mgr-token')
  assert.equal(overrideAmbientGithub.GH_HOST, 'github.com')

  const ambientOnly = buildGhEnv({
    GH_TOKEN: 'ambient-gh',
    GITHUB_TOKEN: 'ambient-github',
    GH_HOST: 'enterprise.example.com',
  })
  assert.equal(ambientOnly.GH_TOKEN, 'ambient-gh')
  assert.equal(ambientOnly.GITHUB_TOKEN, 'ambient-github')
  assert.equal(ambientOnly.GH_HOST, 'enterprise.example.com')

  const empty = buildGhEnv({})
  assert.equal(empty.GH_TOKEN, undefined)
  assert.equal(empty.GH_HOST, undefined)
})

test('manager.tick deduplicates repeated identical manager_tick_error logs', (t) => {
  const h = fixture(t, 1)
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Trigger stale registry error' })
  // Force a stale registry revision on the active goal
  const row = h.store.db.prepare('SELECT state FROM manager_projects WHERE project=?').get(h.project.id)
  const state = JSON.parse(String(row.state))
  state.goal.registry = 999
  h.store.db
    .prepare('UPDATE manager_projects SET state=? WHERE project=?')
    .run(JSON.stringify(state), h.project.id)

  const errors = []
  const origError = console.error
  console.error = (...args) => errors.push(args.join(' '))
  try {
    h.tick()
    h.tick()
    h.tick()
    const tickErrors = errors.filter((line) => line.includes('"event":"manager_tick_error"'))
    assert.equal(tickErrors.length, 1)
    assert.match(tickErrors[0], /Registry changed/)

    // Restore valid registry revision (clears dedup key), then break again
    const latest1 = JSON.parse(
      String(h.store.db.prepare('SELECT state FROM manager_projects WHERE project=?').get(h.project.id).state),
    )
    latest1.goal.registry = h.status().registry
    h.store.db
      .prepare('UPDATE manager_projects SET state=? WHERE project=?')
      .run(JSON.stringify(latest1), h.project.id)
    h.tick()

    const latest2 = JSON.parse(
      String(h.store.db.prepare('SELECT state FROM manager_projects WHERE project=?').get(h.project.id).state),
    )
    latest2.goal.registry = 998
    h.store.db
      .prepare('UPDATE manager_projects SET state=? WHERE project=?')
      .run(JSON.stringify(latest2), h.project.id)
    h.tick()
    const afterRecovery = errors.filter((line) => line.includes('"event":"manager_tick_error"'))
    assert.equal(afterRecovery.length, 2)
  } finally {
    console.error = origError
  }
})

test('redo_spec and redo_implementation close old PRs, mark rejected, reset steps with feedback, and open fresh PRs', async (t) => {
  const h = fixture(t, 2)
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    allowDisposableAdapter: true,
  })
  const calls = []
  let nextPrNum = 20
  let mainSha = 'a'.repeat(40)
  const prBranches = new Map()
  const remote = githubWorkspace(h.store.db, 'test/project', 'fixture', async (url, req) => {
    const method = req.method ?? 'GET'
    const body = req.body ? JSON.parse(req.body) : undefined
    calls.push({ method, url, body })
    if (url.endsWith('/user')) return Response.json({ id: 7, login: 'owner' })
    if (url.endsWith('/repos/test/project')) {
      return Response.json({ id: 8, full_name: 'test/project', default_branch: 'main' })
    }
    if (url.endsWith('/commits/main')) {
      return Response.json({ sha: mainSha, commit: { tree: { sha: 'b'.repeat(40) } } })
    }
    if (method === 'POST' && url.endsWith('/issues')) {
      return Response.json({ number: 12 })
    }
    if (method === 'POST' && url.endsWith('/git/trees')) {
      return Response.json({ sha: 'c'.repeat(40) })
    }
    if (method === 'POST' && url.endsWith('/git/commits')) {
      return Response.json({ sha: 'd'.repeat(40) })
    }
    if (method === 'POST' && url.endsWith('/git/refs')) {
      return Response.json({ ref: body.ref })
    }
    if (method === 'POST' && url.endsWith('/pulls')) {
      const num = nextPrNum++
      prBranches.set(num, body.head)
      return Response.json({ number: num })
    }
    if (method === 'GET' && /\/pulls\/(\d+)$/.test(url)) {
      const num = Number(url.split('/').pop())
      return Response.json({
        number: num,
        state: 'open',
        merged: true,
        merged_by: { type: 'User' },
        merge_commit_sha: 'f'.repeat(40),
        base: { ref: 'main', sha: 'a'.repeat(40) },
        head: { sha: 'd'.repeat(40), ref: prBranches.get(num), repo: { full_name: 'test/project' } },
      })
    }
    if (method === 'POST' && /\/issues\/(\d+)\/comments$/.test(url)) {
      return Response.json({ id: 101, ...body })
    }
    if (method === 'PATCH' && /\/pulls\/(\d+)$/.test(url)) {
      return Response.json({ number: Number(url.split('/').pop()), ...body })
    }
    return Response.json({})
  })
  const rooms = [
    {
      id: 'room-redo',
      projectId: h.project.id,
      kind: 'planning',
      question: 'Redo PR test',
      revealedPositions: [],
      decision: { decisionId: 'dec-redo', outcome: 'accept', rationale: 'Accepted' },
      issueIntents: [
        {
          intentId: 'intent-redo',
          decisionId: 'dec-redo',
          projectId: h.project.id,
          roomId: 'room-redo',
          title: 'Redo PR test',
          summary: 'Verify PR redo flow',
          status: 'queued_for_08',
          createdAt: new Date(Date.UTC(2026, 4, 1, 11)).toISOString(),
        },
      ],
    },
  ]
  h.options.planning.rooms = { getSnapshot: () => ({ rooms }) }
  Object.assign(h.options, { deliveryStore: ds, delivery, github: remote })
  h.store.db
    .prepare('UPDATE project_intake SET goal=?, room_id=?, review_json=? WHERE project_id=?')
    .run(
      'Redo PR test',
      'room-redo',
      JSON.stringify({ report: { repository: { name: 'test/project', id: '8' } } }),
      h.project.id,
    )
  let currentChange = ''
  h.options.answer = ({ stage, managerId }) => {
    currentChange = 'goal-' + managerId
    if (stage === 'manage') {
      return JSON.stringify({
        rationale: 'Spec then implement',
        steps: [
          {
            id: 'spec-step',
            action: 'spec',
            binding: 'binding-architect',
            instruction: 'Draft OpenSpec',
            check: 'Valid OpenSpec',
            depends: [],
          },
          {
            id: 'impl-step',
            action: 'implement',
            binding: 'binding-backend',
            instruction: 'Implement spec',
            check: 'Tests pass',
            depends: ['spec-step'],
          },
        ],
      })
    }
    if (stage === 'spec') {
      return JSON.stringify({
        files: [
          {
            path: `openspec/changes/${currentChange}/proposal.md`,
            content: '# Proposal\n\n## Why\nTest\n\n## What Changes\n- Redo\n\n## Impact\n- Tests\n',
          },
          { path: `openspec/changes/${currentChange}/design.md`, content: '# Design\n\nMinimal.\n' },
          { path: `openspec/changes/${currentChange}/tasks.md`, content: '## 1. Tasks\n- [ ] 1.1 Done\n' },
          {
            path: `openspec/changes/${currentChange}/specs/calc/spec.md`,
            content: '## ADDED Requirements\n\n### Requirement: Redo\nThe system SHALL allow redoing PRs.\n\n#### Scenario: Redone\n- **WHEN** owner clicks redo\n- **THEN** a new PR is opened\n',
          },
        ],
      })
    }
    return JSON.stringify({ files: [{ path: 'src/redo.ts', content: 'export const ok = true\n' }] })
  }

  const m = h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Redo PR test' })
  const pub = (stage, extra = {}) => {
    const v = h.status()
    return m.publish(
      'local-owner',
      {
        stage,
        projectId: h.project.id,
        goal: v.goal.id,
        provider: v.provider,
        registry: v.registry,
        revision: v.revision,
        key: randomUUID(),
        ...extra,
      },
      () => true,
    )
  }

  h.tick()
  await h.run() // manager
  h.tick()
  await pub('issue')
  await h.run() // spec-step v1
  h.tick()
  await pub('spec') // PR #20
  assert.equal(h.status().goal.links.specPrNumber, 20)

  // Add 2 eligible approvals on PR #20 so it has peerReviewCheck === 'passed' before redo
  const pr20 = ds.getPr('pr-20')
  await delivery.registerPr({ ...pr20, ciPassed: true, ownerDecisionSatisfied: true })
  for (const reviewerId of ['qa', 'security']) {
    await delivery.submitVerdict('pr-20', {
      ...pr20,
      reviewerId,
      role: reviewerId,
      isIndependent: true,
      isShadow: false,
      isContributorOrAlias: false,
      authorDelegate: false,
      verdict: 'approve',
      scopeChecked: 'Spec v1',
      omissions: [],
    })
  }
  assert.equal(ds.getPr('pr-20').eligibleApprovalCount, 2)
  assert.equal(ds.getPr('pr-20').peerReviewCheck, 'passed')

  // 1. Redo Spec PR #20 -> closes #20, marks rejected & invalidates approvals, resets spec-step, opens PR #21 on spec-r2
  await pub('redo_spec', { feedback: 'Tighten error handling scope' })
  assert.ok(calls.some((c) => c.method === 'POST' && c.url.endsWith('/issues/20/comments')))
  assert.ok(calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/pulls/20') && c.body?.state === 'closed'))
  const pr20AfterRedo = ds.getPr('pr-20')
  assert.equal(pr20AfterRedo.mergeQueueStatus, 'rejected')
  assert.equal(pr20AfterRedo.eligibleApprovalCount, 0)
  assert.equal(pr20AfterRedo.peerReviewCheck, 'failed')
  assert.ok(pr20AfterRedo.staleReason?.includes('Tighten error handling scope'))
  const pr20Verdicts = ds.listVerdictsByPr('pr-20')
  assert.equal(pr20Verdicts.length, 2)
  for (const v of pr20Verdicts) {
    assert.equal(v.eligible, false)
    assert.ok(v.ineligibilityReason)
  }
  assert.equal(
    validateDeliverySnapshot(delivery.getSnapshot({ projectId: h.project.id }), 'live'),
    true,
  )
  assert.equal(h.status().goal.amendment.revision, 2)
  assert.equal(h.status().goal.links.specPrNumber, undefined)

  h.tick()
  await h.run() // spec-step v2
  h.tick()
  await pub('spec') // PR #21
  assert.equal(h.status().goal.links.specPrNumber, 21)
  assert.ok(prBranches.get(21).endsWith('/spec-r2'))

  // Merge spec PR #21 with CI + 2 approvals
  const pr21 = ds.getPr('pr-21')
  await delivery.registerPr({ ...pr21, ciPassed: true, ownerDecisionSatisfied: true })
  for (const reviewerId of ['qa', 'security']) {
    await delivery.submitVerdict('pr-21', {
      ...pr21,
      reviewerId,
      role: reviewerId,
      isIndependent: true,
      isShadow: false,
      isContributorOrAlias: false,
      authorDelegate: false,
      verdict: 'approve',
      scopeChecked: 'Spec',
      omissions: [],
    })
  }
  await pub('verify')
  assert.equal(ds.getTrace(currentChange).specApproved, true)
  mainSha = 'f'.repeat(40)

  // Dispatch and publish implementation PR #22
  h.tick()
  await h.run() // impl-step v1
  h.tick()
  await pub('implementation') // PR #22
  assert.equal(h.status().goal.links.implPrNumber, 22)

  // 2. Redo Implementation PR #22 -> closes #22, keeps spec approved, opens PR #23 on implementation-r2
  await pub('redo_implementation', { feedback: 'Add missing unit test' })
  assert.ok(calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/pulls/22') && c.body?.state === 'closed'))
  const pr22AfterRedo = ds.getPr('pr-22')
  assert.equal(pr22AfterRedo.mergeQueueStatus, 'rejected')
  assert.equal(pr22AfterRedo.eligibleApprovalCount, 0)
  assert.equal(pr22AfterRedo.peerReviewCheck, 'failed')
  assert.equal(
    validateDeliverySnapshot(delivery.getSnapshot({ projectId: h.project.id }), 'live'),
    true,
  )
  assert.equal(ds.getTrace(currentChange).specApproved, true)
  assert.equal(h.status().goal.implRevision, 1)
  assert.equal(h.status().goal.links.implPrNumber, undefined)

  h.tick()
  await h.run() // impl-step v2
  assert.ok(h.submitted.at(-1).planning.evidence.includes('Add missing unit test'))
  h.tick()
  await pub('implementation') // PR #23
  assert.equal(h.status().goal.links.implPrNumber, 23)
  assert.ok(prBranches.get(23).endsWith('/implementation-r2-i1'))

  // 3. Reject redo_spec once an implementation PR on the trace is merged
  ds.updatePr({
    ...ds.getPr('pr-23'),
    mergeQueueStatus: 'merged',
    mergedCommitSha: 'e'.repeat(40),
    peerReviewCheck: 'passed',
    ciPassed: true,
  })
  await assert.rejects(
    () => pub('redo_spec', { feedback: 'Too late' }),
    /Cannot redo spec after an implementation PR has already merged/,
  )
})

test('delivery getSnapshot normalizes legacy stale PR rows with non-zero approvals', (t) => {
  const h = fixture(t, 2)
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    allowDisposableAdapter: true,
  })
  const nowIso = new Date(Date.UTC(2026, 4, 1, 12)).toISOString()
  ds.insertTrace({
    changeId: 'chg-legacy-stale',
    projectId: h.project.id,
    projectName: 'Test',
    title: 'Legacy stale PR',
    decisionId: 'dec-legacy',
    parentIssueId: '#31',
    parentIssueOpen: true,
    stage: 'spec_pr',
    riskTier: 'medium',
    autonomyLevel: 2,
    specApproved: false,
    approvedSpecDigest: null,
    prIds: ['pr-32'],
    implementationPrsMerged: 0,
    implementationPrsTotal: 1,
    archiveCommitSha: null,
    archivedOnce: false,
    releaseReceiptId: null,
    rollbackReceiptId: null,
    shadowComparisonMode: false,
    specDriftDetected: false,
    updatedAt: nowIso,
  })
  ds.insertPr({
    prId: 'pr-32',
    changeId: 'chg-legacy-stale',
    projectId: h.project.id,
    kind: 'spec',
    title: 'Legacy rejected PR',
    headSha: 'a'.repeat(40),
    baseSha: 'b'.repeat(40),
    specDigest: 'sha256:legacy',
    policyVersion: '14',
    ciPassed: false,
    peerReviewCheck: 'passed',
    requiredApprovals: 2,
    eligibleApprovalCount: 1,
    unresolvedBlockers: [],
    hasSecurityVeto: false,
    ownerDecisionSatisfied: true,
    mergeQueueStatus: 'rejected',
    staleReason: 'Redo requested: old format',
    mergedCommitSha: null,
    updatedAt: nowIso,
  })

  const snap = delivery.getSnapshot({ projectId: h.project.id })
  assert.equal(validateDeliverySnapshot(snap, 'live'), true)
  assert.equal(snap.candidates[0].eligibleApprovalCount, 0)
  assert.equal(snap.candidates[0].peerReviewCheck, 'failed')
  assert.equal(snap.candidates[0].mergeQueueStatus, 'rejected')
})

test('archiveTrace allows archiving goal-* traces directly in Delivery once spec and impl PRs merge', async (t) => {
  const h = fixture(t, 2)
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    allowDisposableAdapter: true,
  })
  const nowIso = new Date(Date.UTC(2026, 4, 1, 12)).toISOString()
  const changeId = 'goal-direct-archive'
  ds.insertTrace({
    changeId,
    projectId: h.project.id,
    projectName: 'Test',
    title: 'Direct goal archive',
    decisionId: 'dec-arch',
    parentIssueId: '#41',
    parentIssueOpen: true,
    stage: 'merge_queue',
    riskTier: 'medium',
    autonomyLevel: 2,
    specApproved: true,
    approvedSpecDigest: 'sha256:arch',
    prIds: ['pr-42'],
    implementationPrsMerged: 1,
    implementationPrsTotal: 1,
    archiveCommitSha: null,
    archivedOnce: false,
    releaseReceiptId: null,
    rollbackReceiptId: null,
    shadowComparisonMode: false,
    specDriftDetected: false,
    updatedAt: nowIso,
  })
  const archived = await delivery.archiveTrace(changeId, {
    actor: 'owner',
    summary: 'Archived from Delivery UI',
  })
  assert.equal(archived.trace.archivedOnce, true)
  assert.equal(archived.trace.stage, 'archived')
  assert.equal(archived.trace.parentIssueOpen, false)
  assert.equal(archived.receipt.kind, 'archived')
  assert.equal(
    validateDeliverySnapshot(delivery.getSnapshot({ projectId: h.project.id }), 'live'),
    true,
  )
})

test('syncIssueStatus reflects closed GitHub issues and warns before impl PRs merge', async (t) => {
  const h = fixture(t, 2)
  const ds = createDeliveryStore(h.store)
  let issueState = 'closed'
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    adapter: {
      publishCheck: (i) => ({ checkName: i.checkName, status: i.status, recordedAt: new Date().toISOString() }),
      queueMerge: () => ({ queued: true, shadowOnly: false, mergedCommitSha: null, recordedAt: new Date().toISOString() }),
      archiveCommit: () => ({ archiveCommitSha: 'arc', recordedAt: new Date().toISOString() }),
      rollbackCommit: () => ({ rollbackCommitSha: 'rb', recordedAt: new Date().toISOString() }),
      fetchIssueStatus: (parentIssueId) => ({
        parentIssueId,
        open: issueState === 'open',
        state: issueState,
        recordedAt: new Date().toISOString(),
      }),
    },
  })
  const nowIso = new Date(Date.UTC(2026, 4, 1, 12)).toISOString()
  ds.insertTrace({
    changeId: 'goal-issue-sync',
    projectId: h.project.id,
    projectName: 'Test',
    title: 'Issue sync test',
    decisionId: 'dec-sync',
    parentIssueId: '#31',
    parentIssueOpen: true,
    stage: 'implementation_pr',
    riskTier: 'medium',
    autonomyLevel: 2,
    specApproved: true,
    approvedSpecDigest: 'sha256:sync',
    prIds: [],
    implementationPrsMerged: 0,
    implementationPrsTotal: 1,
    archiveCommitSha: null,
    archivedOnce: false,
    releaseReceiptId: null,
    rollbackReceiptId: null,
    shadowComparisonMode: false,
    specDriftDetected: false,
    updatedAt: nowIso,
  })

  // Closed on GitHub before impl PR merged -> warns and keeps parentIssueOpen=true for invariants
  const early = await delivery.syncIssueStatus('goal-issue-sync')
  assert.equal(early.changed, false)
  assert.equal(early.trace.parentIssueOpen, true)
  assert.match(early.warning ?? '', /0\/1 implementation PRs are merged/)
  assert.equal(
    validateDeliverySnapshot(delivery.getSnapshot({ projectId: h.project.id }), 'live'),
    true,
  )

  // Once impl PRs merged -> updates parentIssueOpen to false
  ds.updateTrace({ ...ds.getTrace('goal-issue-sync'), implementationPrsMerged: 1, stage: 'merge_queue' })
  const closed = await delivery.syncIssueStatus('goal-issue-sync')
  assert.equal(closed.changed, true)
  assert.equal(closed.trace.parentIssueOpen, false)
  assert.equal(closed.sync.state, 'closed')
  assert.equal(
    validateDeliverySnapshot(delivery.getSnapshot({ projectId: h.project.id }), 'live'),
    true,
  )

  // Reopened on GitHub -> flips back to open
  issueState = 'open'
  const reopened = await delivery.syncIssueStatus('goal-issue-sync')
  assert.equal(reopened.changed, true)
  assert.equal(reopened.trace.parentIssueOpen, true)
})

test('automated floor-agent PR reviews select non-author Registry agents, parse verdicts, and submit them', async (t) => {
  const h = fixture(t, 2)
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    allowDisposableAdapter: true,
  })

  // Verdict parser tests
  assert.deepEqual(
    parseAgentPrVerdict('```json\n{"verdict":"approve","scopeChecked":"Checked spec","omissions":["e2e"]}\n```'),
    { verdict: 'approve', scopeChecked: 'Checked spec', omissions: ['e2e'] },
  )
  assert.equal(parseAgentPrVerdict('not json at all'), null)
  assert.equal(parseAgentPrVerdict('{"verdict":"invalid"}'), null)

  const snapReg = h.options.registry.getSnapshot()
  const nowIso = new Date(Date.UTC(2026, 4, 1, 12)).toISOString()
  ds.insertTrace({
    changeId: 'goal-auto-review',
    projectId: h.project.id,
    projectName: 'Test',
    title: 'Auto review',
    decisionId: 'dec-rev',
    parentIssueId: '#55',
    parentIssueOpen: true,
    stage: 'spec_pr',
    riskTier: 'medium',
    autonomyLevel: 2,
    specApproved: false,
    approvedSpecDigest: null,
    prIds: ['pr-56'],
    implementationPrsMerged: 0,
    implementationPrsTotal: 1,
    archiveCommitSha: null,
    archivedOnce: false,
    releaseReceiptId: null,
    rollbackReceiptId: null,
    shadowComparisonMode: false,
    specDriftDetected: false,
    updatedAt: nowIso,
  })
  const pr = {
    prId: 'pr-56',
    changeId: 'goal-auto-review',
    projectId: h.project.id,
    kind: 'spec',
    title: 'Spec PR for auto review',
    headSha: 'a'.repeat(40),
    baseSha: 'b'.repeat(40),
    specDigest: 'sha256:rev',
    policyVersion: '2',
    ciPassed: true,
    peerReviewCheck: 'pending',
    requiredApprovals: 2,
    eligibleApprovalCount: 0,
    unresolvedBlockers: [],
    hasSecurityVeto: false,
    ownerDecisionSatisfied: true,
    mergeQueueStatus: 'blocked',
    staleReason: null,
    mergedCommitSha: null,
    updatedAt: nowIso,
  }
  ds.insertPr(pr)

  const selected = selectEligibleFloorReviewers({
    pr,
    bindings: snapReg.bindings,
    profiles: snapReg.profiles,
    existingVerdicts: [],
    authorBindingId: 'binding-architect',
  })
  assert.equal(selected.length, 2)
  assert.ok(!selected.some((s) => s.bindingId === 'binding-architect'))

  const reqRes = requestAgentPrReviews({
    prId: 'pr-56',
    deliveryStore: ds,
    registryStore: h.options.registry,
    supervisor: h.options.planning.supervisor,
    ownerId: 'local-owner',
    authorBindingId: 'binding-architect',
  })
  assert.equal(reqRes.dispatched.length, 2)
  assert.equal(reqRes.alreadySatisfied, false)

  for (const d of reqRes.dispatched) {
    const ok = await completeAgentPrReview({
      delivery,
      registryStore: h.options.registry,
      run: { runId: d.runId, bindingId: d.bindingId },
      context: {
        roomId: 'goal-auto-review',
        role: d.reviewRole,
        goal: 'Review',
        evidence: [],
        stage: 'pr_review',
        prReview: {
          prId: 'pr-56',
          changeId: 'goal-auto-review',
          kind: 'spec',
          headSha: pr.headSha,
          baseSha: pr.baseSha,
          specDigest: pr.specDigest,
          policyVersion: pr.policyVersion,
          title: pr.title,
          reviewerId: d.reviewerId,
          reviewRole: d.reviewRole,
        },
      },
      text: '{"verdict":"approve","scopeChecked":"Verified OpenSpec scenarios","omissions":[]}',
      ownerId: 'local-owner',
    })
    assert.equal(ok, true)
  }

  const updated = ds.getPr('pr-56')
  assert.equal(updated.eligibleApprovalCount, 2)
  assert.equal(updated.peerReviewCheck, 'passed')
  const verdicts = ds.listVerdictsByPr('pr-56')
  assert.equal(verdicts.length, 2)
  assert.deepEqual(
    verdicts.map((v) => v.reviewerId).sort(),
    reqRes.dispatched.map((d) => d.reviewerId).sort(),
  )
  assert.equal(
    validateDeliverySnapshot(delivery.getSnapshot({ projectId: h.project.id }), 'live'),
    true,
  )
})

test('goal completes on next tick after direct Delivery archive and publish reports already archived', async (t) => {
  const h = fixture(t, 2)
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({
    store: ds,
    registryStore: h.options.registry,
    allowDisposableAdapter: true,
  })
  const remote = {
    issue: async () => 10,
    publish: async (_t, stage) => ({
      number: stage === 'spec' ? 11 : 12,
      head: (stage === 'spec' ? 'a' : 'b').repeat(40),
      base: 'c'.repeat(40),
    }),
    merged: async () => 'd'.repeat(40),
    archive: async () => 'e'.repeat(40),
  }
  const rooms = [
    {
      id: 'room-arch',
      projectId: h.project.id,
      kind: 'planning',
      question: 'Complete after archive',
      revealedPositions: [],
      decision: { decisionId: 'dec-arch-complete', outcome: 'accept', rationale: 'Accepted' },
      issueIntents: [
        {
          intentId: 'intent-arch-complete',
          decisionId: 'dec-arch-complete',
          projectId: h.project.id,
          roomId: 'room-arch',
          title: 'Complete after archive',
          summary: 'Archive directly in Delivery',
          status: 'queued_for_08',
          createdAt: new Date(Date.UTC(2026, 4, 1, 11)).toISOString(),
        },
      ],
    },
  ]
  h.options.planning.rooms = { getSnapshot: () => ({ rooms }) }
  Object.assign(h.options, { deliveryStore: ds, delivery, github: remote })
  h.store.db
    .prepare('UPDATE project_intake SET goal=?, room_id=?, review_json=? WHERE project_id=?')
    .run(
      'Complete after archive',
      'room-arch',
      JSON.stringify({ report: { repository: { name: 'test/project', id: '8' } } }),
      h.project.id,
    )
  let currentChange = ''
  h.options.answer = ({ stage, managerId }) => {
    currentChange = 'goal-' + managerId
    if (stage === 'manage') {
      return JSON.stringify({
        rationale: 'Spec then implement',
        steps: [
          {
            id: 'spec-step',
            action: 'spec',
            binding: 'binding-architect',
            instruction: 'Draft spec',
            check: 'Valid spec',
            depends: [],
          },
          {
            id: 'impl-step',
            action: 'implement',
            binding: 'binding-backend',
            instruction: 'Implement',
            check: 'Done',
            depends: ['spec-step'],
          },
        ],
      })
    }
    if (stage === 'spec') {
      return JSON.stringify({
        files: [
          {
            path: `openspec/changes/${currentChange}/proposal.md`,
            content: '# Proposal\n',
          },
        ],
      })
    }
    return JSON.stringify({ files: [{ path: 'src/done.ts', content: 'export const done = true\n' }] })
  }

  const m = h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
  h.cmd('start', { title: 'Complete after archive' })
  const pub = (stage) => {
    const v = h.status()
    return m.publish(
      'local-owner',
      {
        stage,
        projectId: h.project.id,
        goal: v.goal.id,
        provider: v.provider,
        registry: v.registry,
        revision: v.revision,
        key: randomUUID(),
      },
      () => true,
    )
  }

  h.tick()
  await h.run() // manage
  h.tick()
  await pub('issue')
  await h.run() // spec-step
  h.tick()
  await pub('spec')

  const nowIso = new Date(Date.UTC(2026, 4, 1, 12)).toISOString()
  const pr11 = ds.getPr('pr-11')
  await delivery.registerPr({ ...pr11, ciPassed: true, ownerDecisionSatisfied: true })
  for (const reviewerId of ['qa', 'security']) {
    await delivery.submitVerdict('pr-11', {
      ...pr11,
      reviewerId,
      role: reviewerId,
      isIndependent: true,
      isShadow: false,
      isContributorOrAlias: false,
      authorDelegate: false,
      verdict: 'approve',
      scopeChecked: 'Spec',
      omissions: [],
    })
  }
  ds.updatePr({ ...ds.getPr('pr-11'), mergeQueueStatus: 'merged', mergedCommitSha: 'd'.repeat(40), updatedAt: nowIso })
  ds.updateTrace({ ...ds.getTrace(currentChange), specApproved: true, approvedSpecDigest: pr11.specDigest, stage: 'implementation_pr', updatedAt: nowIso })

  h.tick()
  await h.run() // impl-step
  h.tick()

  // Simulate Delivery-side direct archive (no Rooms demo recorded)
  const tr = ds.getTrace(currentChange)
  ds.updateTrace({ ...tr, implementationPrsMerged: 1, stage: 'merge_queue', updatedAt: nowIso })
  await delivery.archiveTrace(currentChange, { actor: 'owner', summary: 'Archived directly' })

  // Before tick, publish('archive') should report "already archived" instead of "parent issue first"
  await assert.rejects(() => pub('archive'), /already archived/)

  // Next manager tick marks the goal completed
  h.tick()
  assert.equal(h.status().goal.status, 'completed')
  assert.equal(h.status().goal.reason, 'Delivery verified. Release tracked separately.')
})

function addL4DeliveryTeam(h) {
  const snap = h.options.registry.getSnapshot()
  const base = snap.bindings[0]
  const baseProfile = snap.profiles[0]
  const additions = ['architect', 'backend', 'security']
  const bindings = [...snap.bindings]
  const profiles = [...snap.profiles]
  const discovered = []
  for (const role of additions) {
    const b = structuredClone(base)
    b.bindingId = b.damAgentId = 'binding-' + role
    b.isolation.boundaryId = 'boundary-' + role
    b.profileId = role
    b.role = role
    bindings.push(b)
    profiles.push({ ...baseProfile, id: role, name: role, defaultRole: role })
    discovered.push(b)
  }
  const origDiscovered = snap.discoveredAgents
  // Re-register with extra team members
  const newRegistry = createRegistryService({
    store: h.store,
    getDiscoveredAgents: () => [
      ...origDiscovered,
      ...discovered.map((b) => ({
        damAgentId: b.damAgentId,
        disabled: false,
        overBudget: false,
        displayLabel: b.role,
        alreadyBoundToProjectId: null,
      })),
    ],
  })
  newRegistry.apply({
    projects: snap.projects,
    profiles,
    bindings,
    expectedRevision: h.store.getRevision(),
    idempotencyKey: 'l4-team-' + randomUUID(),
  })
  h.options.registry = newRegistry
  return bindings
}

test('isL4Auto helper and policy.autoAdvance validation', (t) => {
  const { project, team } = fixture(t, 4)
  assert.equal(isL4Auto(project, { ...defaults, mode: 'Continuous' }), true)
  assert.equal(isL4Auto(project, { ...defaults, mode: 'Continuous', autoAdvance: true }), true)
  assert.equal(isL4Auto(project, { ...defaults, mode: 'Goal-driven' }), true)
  assert.equal(isL4Auto(project, { ...defaults, mode: 'Goal-driven', autoAdvance: false }), false)
  assert.equal(isL4Auto(project, { ...defaults, mode: 'Manual', autoAdvance: true }), false)
  assert.equal(isL4Auto(project, { ...defaults, mode: 'Scheduled', autoAdvance: true }), false)
  assert.equal(isL4Auto({ ...project, riskTier: 'high' }, { ...defaults, mode: 'Continuous' }), false)
  assert.equal(isL4Auto({ ...project, autonomyLevel: 3 }, { ...defaults, mode: 'Goal-driven' }), false)
  validate({ ...defaults, mode: 'Continuous', autoAdvance: true }, project, team)
  validate({ ...defaults, mode: 'Goal-driven', autoAdvance: false }, project, team)
  assert.throws(() => validate({ ...defaults, mode: 'Goal-driven', autoAdvance: 'yes' }, project, team))
})

test('sensitive heuristic does not false-positive on production or upstream step output prose', async (t) => {
  // 1. "Deploy to production" alone does not pause even at L4 with autoAdvance: false
  const h1 = fixture(t, 4)
  h1.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven', autoAdvance: false } })
  h1.cmd('start', { title: 'Deploy to production' })
  h1.tick()
  assert.equal(h1.status().goal.pending, undefined)
  assert.ok(h1.status().goal.steps[0].run)

  // 2. Upstream research output mentioning "password", "billing", "oauth" does NOT pause downstream step
  const h2 = fixture(t, 4)
  h2.options.answer = (planning) =>
    planning?.stage === 'manage'
      ? JSON.stringify({
          rationale: 'Read docs then summarize',
          steps: [
            {
              id: 'scan',
              action: 'research',
              binding: 'binding-1',
              instruction: 'Inspect readme',
              check: 'Return summary',
              depends: [],
            },
            {
              id: 'followup',
              action: 'research',
              binding: 'binding-1',
              instruction: 'Format outline',
              check: 'Markdown list',
              depends: ['scan'],
            },
          ],
        })
      : 'Notes mention password resets, oauth flows, and billing terms found in old docs.'
  h2.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven', autoAdvance: false } })
  h2.cmd('start', { title: 'Summarize repository documentation' })
  h2.tick()
  await h2.run() // manager
  h2.tick()
  await h2.run() // scan (outputs prose containing sensitive keywords)
  h2.tick()
  assert.equal(h2.status().goal.pending, undefined)
  assert.ok(h2.status().goal.steps.find((s) => s.id === 'followup')?.run)
})

test('L4 auto-run completes end-to-end without GitHub repo (no meeting pause, auto-accept room, Continuous owner start)', async (t) => {
  const h = fixture(t, 4)
  addL4DeliveryTeam(h)
  const roomsStore = createRoomsStore({ db: h.store.db, transaction: h.store.transaction, clock: h.options.clock })
  const roomsService = createRoomsService({ store: roomsStore, registryStore: h.store, clock: h.options.clock })
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({ store: ds, registryStore: h.options.registry, allowDisposableAdapter: true })
  Object.assign(h.options, { deliveryStore: ds, delivery })
  h.options.planning.rooms = roomsService
  h.options.research = { getSnapshot: () => ({ pitches: [] }) }

  let currentChange = ''
  h.options.answer = (planning) => {
    if (planning?.managerId) currentChange = 'goal-' + planning.managerId
    if (planning?.stage === 'manage') {
      return JSON.stringify({
        rationale: 'Deliver auth improvements',
        steps: [
          {
            id: 'spec-step',
            action: 'spec',
            binding: 'binding-architect',
            instruction: 'Draft OpenSpec proposal for authentication',
            check: 'Valid OpenSpec JSON',
            depends: [],
          },
          {
            id: 'impl-step',
            action: 'implement',
            binding: 'binding-backend',
            instruction: 'Implement spec',
            check: 'Tests pass',
            depends: ['spec-step'],
            sensitive: true,
          },
          {
            id: 'review-step',
            action: 'review',
            binding: 'binding-security',
            instruction: 'Security review',
            check: 'Review complete',
            depends: ['impl-step'],
          },
        ],
      })
    }
    if (planning?.stage === 'spec') {
      return JSON.stringify({
        files: [{ path: `openspec/changes/${currentChange}/proposal.md`, content: '# Proposal\n' }],
      })
    }
    if (planning?.stage === 'implement') {
      return JSON.stringify({ files: [{ path: 'src/auth.ts', content: 'export const ok = true\n' }] })
    }
    return 'Looks clean.'
  }

  h.restart()
  // Default policy for L4 is Continuous + autoAdvance: true
  assert.equal(h.status().policy.mode, 'Continuous')
  assert.equal(h.status().policy.autoAdvance, true)

  // Owner can start directly in Continuous mode even with sensitive title
  h.cmd('start', { title: 'Rotate authentication credentials' })
  h.tick()
  assert.equal(h.status().goal.pending, undefined)
  await h.run() // manager step

  // Next tick automatically starts planning meeting without pending='meeting'
  h.tick()
  const afterPlan = h.status().goal
  assert.equal(afterPlan.pending, undefined)
  assert.ok(afterPlan.room, 'expected planning room to auto-start')
  assert.ok(afterPlan.approved.includes('meeting'))
  assert.equal(afterPlan.meetingRuns.length, 2)

  // Complete both meeting runs and record blind round-1 positions
  for (const runId of afterPlan.meetingRuns) {
    const claimed = await h.supervisor.claimAndExecuteNext('test')
    assert.equal(claimed.claimed, true)
    await h.supervisor.executeRunCommand(claimed.run.runId, {
      command: 'reconcile',
      reason: 'done',
      idempotencyKey: randomUUID(),
    })
    assert.ok(afterPlan.meetingRuns.includes(claimed.run.runId))
    const role = claimed.run.bindingId === 'binding-0' ? 'manager' : 'research'
    roomsService.submitPosition(
      afterPlan.room,
      {
        round: 1,
        participantId: claimed.run.bindingId,
        role,
        stance: 'accept',
        severity: 'info',
        summary: `${role} supports proceeding.`,
        evidence: [],
        idempotencyKey: randomUUID(),
      },
      'local-owner',
    )
  }

  // Next tick auto-reveals, auto-accepts room, and dispatches spec step
  h.tick()
  const roomView = roomsService.getSnapshot({ projectId: h.project.id, ownerId: 'local-owner' }).rooms[0]
  assert.equal(roomView.decision?.outcome, 'accept')
  assert.equal(roomView.issueIntents.length, 1)
  assert.ok(h.status().goal.steps.find((s) => s.id === 'spec-step').run)

  await h.run() // spec-step
  h.tick() // skips missing-GitHub gate and dispatches impl-step even though sensitive: true
  assert.equal(h.status().goal.pending, undefined)
  assert.ok(h.status().goal.steps.find((s) => s.id === 'impl-step').run)

  await h.run() // impl-step
  h.tick() // dispatches review-step
  assert.ok(h.status().goal.steps.find((s) => s.id === 'review-step').run)

  await h.run() // review-step
  h.tick() // completes cleanly without deadlocking on missing GitHub PRs
  const finished = h.status()
  assert.equal(finished.goal.status, 'completed', finished.goal.reason)
  assert.match(finished.goal.reason, /no GitHub repo attached/i)
  assert.equal(finished.recentGoals.length, 1)
  assert.equal(finished.recentGoals[0].id, finished.goal.id)
  assert.equal(finished.recentGoals[0].status, 'completed')
})

test('L4 auto-run with GitHub repo auto-publishes parent issue and spec PR after room auto-accept', async (t) => {
  const h = fixture(t, 4)
  addL4DeliveryTeam(h)
  const roomsStore = createRoomsStore({ db: h.store.db, transaction: h.store.transaction, clock: h.options.clock })
  const roomsService = createRoomsService({ store: roomsStore, registryStore: h.store, clock: h.options.clock })
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({ store: ds, registryStore: h.options.registry, allowDisposableAdapter: true })
  const published = []
  const reviewed = []
  h.store.db
    .prepare('UPDATE project_intake SET review_json=? WHERE project_id=?')
    .run(JSON.stringify({ report: { repository: { name: 'test/project', id: '8' } } }), h.project.id)
  const github = {
    issue: async (target) => {
      published.push({ kind: 'issue', title: target.title })
      return 41
    },
    publish: async (target, stage) => {
      published.push({ kind: stage, title: target.title })
      return { number: 42, head: 'a'.repeat(40), base: 'b'.repeat(40) }
    },
    merged: async () => 'c'.repeat(40),
    archive: async () => 'd'.repeat(40),
  }
  Object.assign(h.options, {
    deliveryStore: ds,
    delivery,
    github,
    onPrPublished: (info) => reviewed.push(info.prId),
  })
  h.options.planning.rooms = roomsService
  h.options.research = { getSnapshot: () => ({ pitches: [] }) }

  let currentChange = ''
  h.options.answer = (planning) => {
    if (planning?.managerId) currentChange = 'goal-' + planning.managerId
    if (planning?.stage === 'manage') {
      return JSON.stringify({
        rationale: 'Ship spec PR automatically',
        steps: [
          {
            id: 'spec-step',
            action: 'spec',
            binding: 'binding-architect',
            instruction: 'Draft OpenSpec',
            check: 'Valid OpenSpec',
            depends: [],
          },
          {
            id: 'impl-step',
            action: 'implement',
            binding: 'binding-backend',
            instruction: 'Implement spec',
            check: 'Tests pass',
            depends: ['spec-step'],
          },
        ],
      })
    }
    return JSON.stringify({
      files: [{ path: `openspec/changes/${currentChange}/proposal.md`, content: '# Proposal\n' }],
    })
  }

  const m = h.restart()
  h.cmd('start', { title: 'Auto publish pipeline test' })
  h.tick()
  await h.run() // manager
  h.tick() // auto-starts planning room
  const g = h.status().goal
  for (const runId of g.meetingRuns) {
    const claimed = await h.supervisor.claimAndExecuteNext('test')
    await h.supervisor.executeRunCommand(claimed.run.runId, {
      command: 'reconcile',
      reason: 'done',
      idempotencyKey: randomUUID(),
    })
    const role = claimed.run.bindingId === 'binding-0' ? 'manager' : 'research'
    roomsService.submitPosition(
      g.room,
      {
        round: 1,
        participantId: claimed.run.bindingId,
        role,
        stance: 'accept',
        severity: 'info',
        summary: 'Approved.',
        evidence: [],
        idempotencyKey: randomUUID(),
      },
      'local-owner',
    )
  }

  h.tick() // auto-accepts room, dispatches spec-step, schedules auto-publish of issue
  await m.flushAutoPublish()
  assert.deepEqual(
    published.map((p) => p.kind),
    ['issue'],
  )
  assert.equal(h.status().goal.links.issueNumber, 41)

  await h.run() // spec-step
  h.tick() // schedules auto-publish of spec PR
  await m.flushAutoPublish()
  assert.deepEqual(
    published.map((p) => p.kind),
    ['issue', 'spec'],
  )
  assert.equal(h.status().goal.links.specPrNumber, 42)
  assert.deepEqual(reviewed, ['pr-42'])
})

test('L4 enforces explicit policy.rules, riskTier high, and unresolved room veto', async (t) => {
  // 1. Explicit policy.rules approval rule still pauses in L4 auto mode
  const h1 = fixture(t, 4)
  h1.cmd('apply', {
    policy: {
      ...defaults,
      mode: 'Continuous',
      autoAdvance: true,
      rules: [{ action: 'manage', rule: 'approval' }],
    },
  })
  h1.cmd('start', { title: 'Simple docs tweak' })
  h1.tick()
  assert.equal(h1.status().goal.pending, 'manager')

  // 2. High-risk project still pauses in L4 Continuous mode
  const h2 = fixture(t, 4)
  const snap = h2.options.registry.getSnapshot()
  h2.options.registry.apply({
    projects: [{ ...snap.projects[0], riskTier: 'high' }],
    profiles: snap.profiles,
    bindings: snap.bindings,
    expectedRevision: snap.revision,
    idempotencyKey: 'set-high-risk',
  })
  h2.cmd('apply', { policy: { ...defaults, mode: 'Continuous', autoAdvance: true } })
  h2.cmd('start', { title: 'Simple docs tweak' })
  h2.tick()
  assert.equal(h2.status().goal.pending, 'manager')

  // 3. Unresolved veto in planning room blocks auto-acceptance
  const h3 = fixture(t, 4)
  addL4DeliveryTeam(h3)
  const roomsStore = createRoomsStore({ db: h3.store.db, transaction: h3.store.transaction, clock: h3.options.clock })
  const roomsService = createRoomsService({ store: roomsStore, registryStore: h3.store, clock: h3.options.clock })
  h3.options.planning.rooms = roomsService
  h3.options.research = { getSnapshot: () => ({ pitches: [] }) }
  h3.options.answer = () =>
    JSON.stringify({
      rationale: 'Draft spec',
      steps: [
        {
          id: 'spec-step',
          action: 'spec',
          binding: 'binding-architect',
          instruction: 'Write spec',
          check: 'Valid',
          depends: [],
        },
      ],
    })
  h3.restart()
  h3.cmd('start', { title: 'Contested change' })
  h3.tick()
  await h3.run() // manager
  h3.tick() // auto-starts planning room
  const g = h3.status().goal
  for (const runId of g.meetingRuns) {
    const claimed = await h3.supervisor.claimAndExecuteNext('test')
    await h3.supervisor.executeRunCommand(claimed.run.runId, {
      command: 'reconcile',
      reason: 'done',
      idempotencyKey: randomUUID(),
    })
    const role = claimed.run.bindingId === 'binding-0' ? 'manager' : 'research'
    roomsService.submitPosition(
      g.room,
      {
        round: 1,
        participantId: claimed.run.bindingId,
        role,
        stance: role === 'research' ? 'veto' : 'accept',
        severity: role === 'research' ? 'blocker' : 'info',
        summary: role === 'research' ? 'Blocking risk found.' : 'Looks fine.',
        evidence: [],
        idempotencyKey: randomUUID(),
      },
      'local-owner',
    )
  }
  h3.tick()
  const roomView = roomsService.getSnapshot({ projectId: h3.project.id, ownerId: 'local-owner' }).rooms[0]
  assert.equal(roomView.decision, null)
  assert.match(h3.status().goal.reason, /owner review/i)
})

test('goal queue supports start-while-active, enqueue, reorder, remove, clear, cap 50, auto-dequeue, and recentGoals cap/dedupe', async (t) => {
  const h = fixture(t, 4)
  h.options.research = {
    getSnapshot: () => ({
      pitches: [{ pitchId: 'pitch-1', title: 'Auto pitch', status: 'shortlisted', projectId: h.project.id }],
    }),
  }
  h.restart()
  h.cmd('apply', { policy: { ...defaults, mode: 'Continuous', autoAdvance: true } })

  // Enqueue when idle immediately starts
  const first = h.cmd('enqueue', { title: 'Goal One', source: 'owner' })
  assert.equal(first.goal.title, 'Goal One')
  assert.equal(first.queue.length, 0)

  // Start while active enqueues instead of throwing
  const second = h.cmd('start', { title: 'Goal Two' })
  assert.equal(second.goal.title, 'Goal One')
  assert.equal(second.queue.length, 1)
  assert.equal(second.queue[0].title, 'Goal Two')

  h.cmd('enqueue', { title: 'Goal Three', source: 'scheduled' })
  h.cmd('enqueue', { title: 'Goal Four', source: 'continuous' })
  let q = h.status().queue
  assert.deepEqual(
    q.map((x) => x.title),
    ['Goal Two', 'Goal Three', 'Goal Four'],
  )

  // Reorder up / down / index
  h.cmd('reorder_queue', { goalId: q[2].id, direction: 'up' })
  assert.deepEqual(
    h.status().queue.map((x) => x.title),
    ['Goal Two', 'Goal Four', 'Goal Three'],
  )
  h.cmd('reorder_queue', { goalId: q[0].id, direction: 'down' })
  assert.deepEqual(
    h.status().queue.map((x) => x.title),
    ['Goal Four', 'Goal Two', 'Goal Three'],
  )
  h.cmd('reorder_queue', { goalId: q[1].id, index: 0 })
  assert.deepEqual(
    h.status().queue.map((x) => x.title),
    ['Goal Three', 'Goal Four', 'Goal Two'],
  )
  assert.throws(() => h.cmd('reorder_queue', { goalId: q[1].id, index: 99 }))

  // Remove queued
  h.cmd('remove_queued', { goalId: q[2].id }) // removes Goal Four
  assert.deepEqual(
    h.status().queue.map((x) => x.title),
    ['Goal Three', 'Goal Two'],
  )
  assert.throws(() => h.cmd('remove_queued', { goalId: 'missing-id' }))

  // Complete Goal One -> next tick auto-dequeues Goal Three ahead of pitch-1
  h.tick()
  await h.run() // manager
  h.tick()
  await h.run() // sources
  h.tick()
  assert.equal(h.status().goal.status, 'completed')
  assert.equal(h.status().recentGoals.length, 1)
  assert.equal(h.status().recentGoals[0].title, 'Goal One')

  // Repeated ticks while terminal shouldn't duplicate recentGoals, and queue dequeues Goal Three
  h.tick()
  assert.equal(h.status().goal.title, 'Goal Three')
  assert.equal(h.status().goal.status, 'active')
  assert.deepEqual(
    h.status().queue.map((x) => x.title),
    ['Goal Two'],
  )
  assert.equal(h.status().recentGoals.length, 1)

  // Clear queue
  h.cmd('clear_queue')
  assert.equal(h.status().queue.length, 0)

  // Queue cap 50
  for (let i = 0; i < 50; i++) {
    h.cmd('enqueue', { title: `Queued item ${i}` })
  }
  assert.equal(h.status().queue.length, 50)
  assert.throws(() => h.cmd('enqueue', { title: 'Overflow item' }), /full/i)

  // Recent goals cap 20 & dedupe
  h.cmd('clear_queue')
  const row = h.store.db.prepare('SELECT state FROM manager_projects WHERE project=?').get(h.project.id)
  const rawState = JSON.parse(String(row.state))
  rawState.goal.status = 'cancelled'
  rawState.goal.reason = 'Cancelled test'
  rawState.recentGoals = Array.from({ length: 20 }, (_, i) => ({
    id: 'old-' + i,
    title: 'Old ' + i,
    status: 'completed',
    reason: 'Done',
    created: 1,
    finished: 2,
  }))
  h.store.db
    .prepare('UPDATE manager_projects SET state=? WHERE project=?')
    .run(JSON.stringify(rawState), h.project.id)
  h.tick()
  h.tick()
  const recents = h.status().recentGoals
  assert.equal(recents.length, 20)
  assert.equal(recents[0].title, 'Goal Three')
  assert.equal(recents.filter((r) => r.id === recents[0].id).length, 1)
})

test('legacy SQLite manager_projects rows without queue, recentGoals, or autoAdvance load cleanly', (t) => {
  const h = fixture(t, 4)
  const legacyState = {
    policy: {
      mode: 'Goal-driven',
      rules: [],
      maxCycles: 1,
      cooldownMinutes: 60,
      dailyAt: '09:00',
      timezone: 'UTC',
      spend: 1,
      tokens: 2000,
    },
    revision: 3,
    cycles: 0,
    used: [],
    next: 0,
    events: ['2026-05-01T00:00:00.000Z · legacy'],
  }
  h.store.db
    .prepare('INSERT INTO manager_projects(project,state) VALUES(?,?) ON CONFLICT(project) DO UPDATE SET state=excluded.state')
    .run(h.project.id, JSON.stringify(legacyState))
  h.restart()
  const view = h.status()
  assert.deepEqual(view.queue, [])
  assert.deepEqual(view.recentGoals, [])
  assert.equal(view.policy.autoAdvance, undefined)
  assert.equal(view.revision, 3)
  h.tick()
  assert.deepEqual(h.status().queue, [])
})

test('L4 auto-run with GitHub repo holds dispatch until workspace is ready and dedupes in-flight ensureReady', async (t) => {
  const h = fixture(t, 4)
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({ store: ds, registryStore: h.options.registry, allowDisposableAdapter: true })
  h.store.db
    .prepare('UPDATE project_intake SET review_json=? WHERE project_id=?')
    .run(JSON.stringify({ report: { repository: { name: 'test/project', id: '8' } } }), h.project.id)
  const github = {
    issue: async () => 1,
    publish: async () => ({ number: 2, head: 'a'.repeat(40), base: 'b'.repeat(40) }),
    merged: async () => 'c'.repeat(40),
    archive: async () => 'd'.repeat(40),
  }
  let ready = false
  let resolveEnsure
  const calls = []
  const workspace = {
    isReady: () => ready,
    ensureReady: (projectId, repoFullName) => {
      calls.push({ projectId, repoFullName })
      return new Promise((resolve) => {
        resolveEnsure = () => {
          ready = true
          resolve()
        }
      })
    },
  }
  Object.assign(h.options, {
    deliveryStore: ds,
    delivery,
    github,
    workspace,
  })
  h.options.research = { getSnapshot: () => ({ pitches: [] }) }
  const m = h.restart()

  h.cmd('start', { title: 'Autonomous workspace bootstrap test' })
  h.tick()
  assert.equal(h.status().goal.status, 'active')
  assert.equal(h.status().goal.reason, 'Cloning & bootstrapping project workspace…')
  assert.equal(h.status().goal.steps[0].run, undefined)
  assert.deepEqual(calls, [{ projectId: h.project.id, repoFullName: 'test/project' }])

  // Repeated tick while in-flight keeps holding dispatch and does not invoke ensureReady again
  h.tick()
  assert.equal(h.status().goal.reason, 'Cloning & bootstrapping project workspace…')
  assert.equal(h.status().goal.steps[0].run, undefined)
  assert.equal(calls.length, 1)

  // Once ensureReady finishes and isReady flips to true, next tick dispatches the step
  resolveEnsure()
  await m.flushAutoWorkspace()
  h.tick()
  assert.ok(h.status().goal.steps[0].run, 'expected manager step to dispatch once workspace is ready')
  await h.run()
  assert.equal(calls.length, 1)
})

test('L4 auto-run surfaces ensureReady error in goal reason and respects 60s cooldown', async (t) => {
  const h = fixture(t, 4)
  let now = Date.UTC(2026, 4, 1, 11)
  h.options.clock = () => now
  const ds = createDeliveryStore(h.store)
  const delivery = createDeliveryService({ store: ds, registryStore: h.options.registry, allowDisposableAdapter: true })
  h.store.db
    .prepare('UPDATE project_intake SET review_json=? WHERE project_id=?')
    .run(JSON.stringify({ report: { repository: { name: 'test/project', id: '8' } } }), h.project.id)
  const github = {
    issue: async () => 1,
    publish: async () => ({ number: 2, head: 'a'.repeat(40), base: 'b'.repeat(40) }),
    merged: async () => 'c'.repeat(40),
    archive: async () => 'd'.repeat(40),
  }
  let ready = false
  let attempts = 0
  const workspace = {
    isReady: () => ready,
    ensureReady: async () => {
      attempts += 1
      if (attempts === 1) throw new Error('git clone failed: network timeout')
      ready = true
    },
  }
  Object.assign(h.options, {
    deliveryStore: ds,
    delivery,
    github,
    workspace,
  })
  h.options.research = { getSnapshot: () => ({ pitches: [] }) }
  const m = h.restart()

  h.cmd('start', { title: 'Failing workspace setup test' })
  h.tick()
  await m.flushAutoWorkspace()
  assert.equal(attempts, 1)
  assert.equal(h.status().goal.steps[0].run, undefined)
  assert.match(h.status().goal.reason, /git clone failed: network timeout/)

  // Within 60s cooldown: error remains visible and ensureReady is not retried
  now += 30_000
  h.tick()
  await m.flushAutoPublish()
  assert.equal(attempts, 1)
  assert.match(h.status().goal.reason, /git clone failed: network timeout/)
  assert.equal(h.status().goal.steps[0].run, undefined)

  // After 60s cooldown: retries ensureReady, succeeds, and dispatches step
  now += 31_000
  h.tick()
  assert.equal(h.status().goal.reason, 'Cloning & bootstrapping project workspace…')
  await m.flushAutoWorkspace()
  assert.equal(attempts, 2)
  assert.equal(ready, true)
  h.tick()
  assert.ok(h.status().goal.steps[0].run)
})

test('workspace auto-setup ignores non-GitHub projects and L0-L3 projects', async (t) => {
  // 1. L4 auto-run without a GitHub repo does not check or trigger workspace setup
  const hNoRepo = fixture(t, 4)
  let noRepoCalls = 0
  hNoRepo.options.workspace = {
    isReady: () => {
      noRepoCalls += 1
      return false
    },
    ensureReady: async () => {
      noRepoCalls += 1
    },
  }
  hNoRepo.options.research = { getSnapshot: () => ({ pitches: [] }) }
  const mNoRepo = hNoRepo.restart()
  hNoRepo.cmd('start', { title: 'Local only goal' })
  hNoRepo.tick()
  await mNoRepo.flushAutoWorkspace()
  assert.equal(noRepoCalls, 0)
  assert.ok(hNoRepo.status().goal.steps[0].run)

  // 2. L0-L3 projects with GitHub repo are unaffected by workspace readiness
  for (const level of [0, 1, 2, 3]) {
    const h = fixture(t, level)
    const ds = createDeliveryStore(h.store)
    const delivery = createDeliveryService({ store: ds, registryStore: h.options.registry, allowDisposableAdapter: true })
    h.store.db
      .prepare('UPDATE project_intake SET review_json=? WHERE project_id=?')
      .run(JSON.stringify({ report: { repository: { name: 'test/project', id: '8' } } }), h.project.id)
    const github = {
      issue: async () => 1,
      publish: async () => ({ number: 2, head: 'a'.repeat(40), base: 'b'.repeat(40) }),
      merged: async () => 'c'.repeat(40),
      archive: async () => 'd'.repeat(40),
    }
    let wsCalls = 0
    Object.assign(h.options, {
      deliveryStore: ds,
      delivery,
      github,
      workspace: {
        isReady: () => {
          wsCalls += 1
          return false
        },
        ensureReady: async () => {
          wsCalls += 1
        },
      },
    })
    const m = h.restart()
    if (level === 0) {
      assert.throws(() => h.cmd('start', { title: 'L0 goal' }), /plan access/i)
      h.tick()
      await m.flushAutoWorkspace()
      assert.equal(wsCalls, 0, 'expected no workspace calls for L0')
      continue
    }
    if (level === 1) {
      h.cmd('apply', { policy: { ...defaults, mode: 'Goal-driven' } })
    }
    h.cmd('start', { title: `L${level} goal` })
    h.tick()
    await m.flushAutoWorkspace()
    assert.equal(wsCalls, 0, `expected no workspace calls for L${level}`)
    assert.ok(h.status().goal.steps[0].run, `expected step dispatch for L${level}`)
  }
})

test('parseFileProposalJson strips Bob length-limit continuation markers cleanly', () => {
  const raw =
    '{"files":[{"path":"src/index.ts","content":"export const a = 1;\\n' +
    '\n\n_[Continuing response due to length limit...]_\n\n' +
    'export const b = 2;\\n"}]}'
  const parsed = parseFileProposalJson(raw)
  assert.equal(parsed.files.length, 1)
  assert.equal(parsed.files[0].path, 'src/index.ts')
  assert.equal(parsed.files[0].content, 'export const a = 1;\nexport const b = 2;\n')
})

test('parseFileProposalJson recovers from literal newlines inside JSON string values', () => {
  const raw =
    '{"files":[{"path":"tests/a.test.ts","content":"const a = 1;\nconst b = 2;\n"}]}'
  const parsed = parseFileProposalJson(raw)
  assert.equal(parsed.files.length, 1)
  assert.equal(parsed.files[0].path, 'tests/a.test.ts')
  assert.equal(parsed.files[0].content, 'const a = 1;\nconst b = 2;\n')
})

