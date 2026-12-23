import test from 'node:test'
import assert from 'node:assert/strict'
import {
  fixture,
  recovery,
  emptyFixture,
  edgeCasesFixture,
} from '../contracts/fixtures.ts'
import { isOfficeSnapshot, projectOffice } from '../src/office/projection.ts'

const view = (snapshot, project = '') =>
  projectOffice(snapshot, 100, 100, project)
test('validates the frozen examples and requires the expected source', () => {
  for (const make of [fixture, recovery, emptyFixture, edgeCasesFixture]) {
    const x = make()
    assert.ok(isOfficeSnapshot(x, 'fixture'))
    assert.equal(isOfficeSnapshot(x, 'dam'), false)
    assert.ok(isOfficeSnapshot({ ...x, source: 'dam' }, 'dam'))
  }
  for (const x of [
    null,
    [],
    {},
    { ...fixture(), schemaVersion: 2 },
    { ...fixture(), projects: null },
    { ...fixture(), snapshotAt: '2026-02-30T00:00:00Z' },
    { ...fixture(), snapshotAt: '2026-12-18T08:30:00' },
  ])
    assert.equal(isOfficeSnapshot(x, 'fixture'), false)
})
test('rejects malformed project, binding and run records including unsafe union variants', () => {
  for (const breakRecord of [
    (p) => (p.status = 'unknown'),
    (p) => (p.observedAt = 'yesterday'),
    (p) => (p.agents = null),
    (p, a) => (a.role = 'developer'),
    (p, a) => (a.name = ' '),
    (p, a) => (a.runs = [null]),
    (p, a, r) => (r.state = 'complete'),
    (p, a, r) => (r.task = 1),
    (p, a, r) => (r.startedAt = 'now'),
    (p, a, r) => (r.room = 'desk'),
    (p, a, r) => delete r.lastToolSummary,
    (p, a, r) => (r.blocker = 'hidden'),
    (p, a, r) => (r.state = 'blocked'),
    (p, a, r) => Object.assign(r, { state: 'blocked', blocker: ' ' }),
    (p, a, r) => a.runs.push(r),
    (p, a) => p.agents.push(a),
  ]) {
    const x = fixture(),
      p = x.projects[0],
      a = p.agents[0]
    breakRecord(p, a, a.runs[0])
    assert.equal(isOfficeSnapshot(x, 'fixture'), false, String(breakRecord))
  }
  for (const invalid of [
    { agents: fixture().projects[0].agents },
    { observedAt: fixture().snapshotAt },
  ]) {
    const x = edgeCasesFixture()
    Object.assign(x.projects[0], invalid)
    assert.equal(isOfficeSnapshot(x, 'fixture'), false)
  }
})
test('portfolio links Nova once, filters before grouping, counting and positioning', () => {
  const x = fixture(),
    all = view(x)
  assert.deepEqual(
    [all.profiles.length, all.runCount, all.blockerCount],
    [3, 3, 1],
  )
  const [nova, ada, sage] = all.profiles
  assert.deepEqual(
    nova.assignments.map((a) => a.project.name),
    ['Atlas', 'Beacon'],
  )
  assert.equal(nova.room, 'design')
  assert.equal(ada.primary.run.blocker, 'Waiting for a test environment')
  assert.equal(sage.primary, undefined)
  assert.equal(sage.room, null)
  const atlas = view(x, 'atlas')
  assert.equal(atlas.runCount, 2)
  assert.doesNotMatch(JSON.stringify(atlas), /beacon|Compare search/i)
  const beacon = view(x, 'beacon')
  assert.deepEqual(
    [
      beacon.profiles.length,
      beacon.runCount,
      beacon.blockerCount,
      beacon.profiles[0].room,
    ],
    [1, 1, 0, 'research'],
  )
  assert.deepEqual(view(x, 'removed'), view(emptyFixture()))
})
test('staleness uses server age and nonnegative elapsed time across clock skew', () => {
  const x = fixture()
  const at = (elapsed, offline = false) =>
    projectOffice(x, 200, 200 + elapsed, '', offline)
  assert.equal(at(-1000).projects[0].ageMs, 4000)
  assert.equal(at(26000).projects[0].stale, false)
  assert.equal(at(26001).projects[0].stale, true)
  assert.equal(at(2000).profiles[0].primary.run.elapsedMs, 82000)
  assert.ok(at(0, true).projects.every((p) => p.stale))
  x.projects[0].observedAt = null
  x.projects[1].observedAt = x.snapshotAt
  assert.ok(at(0).projects.every((p) => p.stale))
})
test('recovery replaces the stale Beacon run under its original key', () => {
  const runs = [fixture, recovery].map(
    (make) => view(make(), 'beacon').profiles[0].primary,
  )
  assert.deepEqual(
    runs.map((p) => [p.run.key, p.run.state, p.assignment.project.stale]),
    [
      ['beacon-nova:b1', 'waiting', true],
      ['beacon-nova:b1', 'running', false],
    ],
  )
})
test('forbidden exposes nothing, unknown and concurrent runs remain unlocated', () => {
  const x = edgeCasesFixture()
  assert.equal(view(x, 'cipher').profiles.length, 0)
  const [echo] = view(x).profiles
  assert.deepEqual([echo.role, echo.room, echo.runCount], ['unknown', null, 2])
  assert.equal(echo.assignments[0].runs[1].elapsedMs, null)
  assert.equal(view(emptyFixture()).profiles.length, 0)
})
test('identity uses ok project ID order, then first binding, independent of placement', () => {
  const x = recovery()
  const b = x.projects[1].agents[0]
  Object.assign(b, { name: 'N', role: 'qa' })
  b.runs[0].state = 'blocked'
  b.runs[0].blocker = 'Wait'
  x.projects.reverse()
  const nova = () => view(x).profiles[0]
  assert.deepEqual(
    [nova().name, nova().role, nova().room],
    ['Nova', 'research', 'research'],
  )
  assert.equal(nova().assignments[0].role, 'qa')
  x.projects[0].status = 'unavailable'
  assert.equal(nova().room, 'design')
  x.projects[1].status = 'unavailable'
  assert.equal(nova().name, 'N')
})
test('placement orders state, known room, design, start time and opaque IDs', () => {
  const x = recovery(),
    a = x.projects[0].agents[0].runs[0],
    b = x.projects[1].agents[0].runs[0]
  const winner = () => view(x).profiles[0].primary.run.key
  b.room = null
  a.state = 'waiting'
  assert.equal(winner(), 'beacon-nova:b1')
  a.state = 'running'
  assert.equal(winner(), 'atlas-nova:a1')
  b.room = 'backend'
  assert.equal(winner(), 'atlas-nova:a1')
  a.room = 'research'
  assert.equal(winner(), 'beacon-nova:b1')
  a.startedAt = b.startedAt
  x.projects[0].agents[0].runs.push({ ...a, id: 'a0' })
  assert.equal(winner(), 'atlas-nova:a0')
})
test('preserves full UUID project IDs without truncation in snapshot validation and projection', () => {
  const fullId = 'project-cea73151-272a-4beb-869d-6294089831a9'
  assert.equal(fullId.length, 44)
  const x = fixture()
  x.projects[0].id = fullId
  assert.ok(isOfficeSnapshot(x, 'fixture'))
  const projected = view(x, fullId)
  assert.equal(projected.projects.length, 1)
  assert.equal(projected.projects[0].id, fullId)
})
