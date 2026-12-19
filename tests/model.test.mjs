import test from 'node:test'
import assert from 'node:assert/strict'
import {
  sample,
  tick,
  advance,
  vote,
  requestChanges,
  addIdea,
  blocked,
  inProject,
} from '../src/model.ts'

test('both discussions create named records before the respective delivery gates', () => {
  const s = sample()
  const w = addIdea(
    s,
    'Atlas',
    'CSV import',
    'Show validation errors',
    'nova',
    'ada',
  )
  advance(s, w)
  assert.equal(w.log[0].by, 'nova')
  advance(s, w)
  assert.equal(w.stage, 2)
  assert.equal(w.log[0].by, 'morgan')
  assert.equal(w.log.filter((e) => e.text.includes('gave feedback')).length, 3)
  advance(s, w)
  assert.equal(w.stage, 3)
  advance(s, w)
  advance(s, w)
  assert.equal(w.stage, 3)
  assert.equal(new Set(w.votes).size, 2)
  advance(s, w)
  assert.deepEqual(w.votes, [])
  advance(s, w)
  assert.equal(w.stage, 5)
  assert.equal(w.log[0].by, 'ada')
  advance(s, w)
  assert.ok(
    w.log.some((e) => e.stage === 6 && e.text.includes('gave feedback')),
  )
  advance(s, w)
  assert.equal(w.stage, 7)
  assert.deepEqual(w.votes, [])
  advance(s, w)
  advance(s, w)
  assert.equal(w.stage, 7)
  advance(s, w)
  assert.equal(w.stage, 8)
})

for (const stage of [3, 7])
  test(
    'stage ' + stage + ' rejects self, duplicate, foreign and stale approvals',
    () => {
      const s = sample()
      const w = s.work.find((x) => x.stage === stage)
      assert.equal(w.votes.length, 1)
      assert.equal(vote(s, w, w.votes[0]), false)
      assert.equal(vote(s, w, w.developer), false)
      const other = s.agents.find((a) => !inProject(a, w.project))
      assert.equal(vote(s, w, other.id), false)
      requestChanges(w, 'Missing edge case')
      assert.deepEqual(w.votes, [])
      assert.equal(vote(s, w, 'sage'), false)
      advance(s, w)
      assert.equal(w.revision, 2)
      assert.deepEqual(w.votes, [])
      advance(s, w)
      assert.equal(w.stage, stage)
      advance(s, w)
      assert.equal(w.stage, stage)
      advance(s, w)
      assert.equal(w.stage, stage + 1)
    },
  )

test('no quorum means no merge', () => {
  const s = sample(),
    w = s.work.find((x) => x.stage === 3)
  s.agents = s.agents.filter(
    (a) => a.id === w.developer || w.votes.includes(a.id),
  )
  assert.match(blocked(s, w), /peer/)
  advance(s, w)
  assert.equal(w.stage, 3)
})

test('paused timer, held work and paused agents do not advance', () => {
  const s = sample(),
    w = s.work.find((x) => x.stage === 0)
  s.paused = true
  const snapshot = structuredClone(s)
  tick(s)
  assert.deepEqual(s, snapshot)
  w.held = true
  advance(s, w)
  assert.equal(w.stage, 0)
  w.held = false
  s.agents.find((a) => a.id === w.researcher).paused = true
  advance(s, w)
  assert.equal(w.stage, 0)
})

test('one shared profile can have independent assignments in two projects', () => {
  const s = sample()
  const a = addIdea(s, 'Atlas', 'One', '', 'nova', 'kai')
  const b = addIdea(s, 'Orbit', 'Two', '', 'nova', 'kai')
  advance(s, a)
  assert.equal(b.stage, 0)
  assert.equal(b.log.length, 1)
  for (let i = 0; i < 700; i++) tick(s)
  assert.ok(s.work.every((w) => w.stage === 8))
  assert.ok(s.work.length > 11)
  assert.equal(
    new Set(s.work.map((w) => w.project + '-' + w.title)).size,
    s.work.length,
  )
})

test('a second vote must come from an independent UI or backend peer', () => {
  const s = sample()
  const w = s.work.find((x) => x.stage === 7)
  assert.equal(vote(s, w, 'nova'), false)
  assert.equal(vote(s, w, 'morgan'), false)
  assert.equal(vote(s, w, 'luna'), true)
})
