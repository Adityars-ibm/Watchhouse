import test from 'node:test'
import assert from 'node:assert/strict'
import {
  memoryFixture,
  replacementHandoffFixture,
  untrustedLessonFixture,
  behaviorMismatchDriftFixture,
} from '../contracts/memory-fixtures.ts'
import {
  isMemorySnapshot,
  isRecallBundle,
  filteredSnapshot,
  buildRecall,
  recallRecords,
  expiresAtMs,
  expiryLabel,
} from '../src/memory/validation.ts'
import { createPrivateNote, loadLive } from '../src/memory/client.ts'
import { httpsUrl } from '../src/memory/shared.ts'

test('Memory v1 validates all four scenarios and rejects malformed nested values', () => {
  for (const create of [
    memoryFixture,
    replacementHandoffFixture,
    untrustedLessonFixture,
    behaviorMismatchDriftFixture,
  ]) {
    const data = create()
    assert.ok(isMemorySnapshot(data, 'fixture'))
    assert.equal(isMemorySnapshot(data, 'live'), false)
    for (const { id } of data.projects)
      assert.ok(isRecallBundle(buildRecall(data, id, ''), id, ''))
  }
  for (const corrupt of [
    (s) => (s.schemaVersion = 2),
    (s) => s.records.push(s.records[0]),
    (s) => (s.records[1].layer = 'system'),
    (s) => (s.records[0].kind = 'system'),
    (s) => (s.records[0].confidence = 'certain'),
    (s) => (s.records[0].trustStatus = 'trusted'),
    (s) => (s.records[0].sources[0].kind = 'web'),
    (s) => (s.records[0].sources[0].recordedAt = '2026-02-30T12:34:56Z'),
    (s) => s.records[0].verifiedProgress.push(false),
    (s) => (s.records[0].projectId = null),
    (s) => (s.records[3].reviewedBy = null),
    (s) => (s.records[4].policyWriteBlocked = false),
    (s) => (s.onboardingReports[0].readOnly = false),
    (s) => (s.onboardingReports[0].unverifiedInferences = {}),
    (s) => (s.driftConflicts[0].approvedSpecRef.kind = 'code'),
    (s) => (s.driftConflicts[0].projectId = 'revoked'),
  ]) {
    const data = behaviorMismatchDriftFixture()
    corrupt(data)
    assert.equal(isMemorySnapshot(data), false, String(corrupt))
  }
})

test('Memory search keeps records, drift and onboarding in the selected project, including only approved organization lessons across projects', () => {
  const s = behaviorMismatchDriftFixture()
  const beacon = filteredSnapshot(s, 'beacon', '')
  assert.deepEqual(
    beacon.records.map((r) => r.layer),
    ['org_lesson', 'private_note'],
  )
  assert.deepEqual(beacon.driftConflicts, [])
  assert.deepEqual(beacon.onboardingReports, [])
  assert.deepEqual(filteredSnapshot(s, 'atlas', 'latency').records, [])
  assert.deepEqual(filteredSnapshot(s, 'atlas', '  Duplicate post  ').records, [
    s.records[0],
  ])
  assert.deepEqual(filteredSnapshot(s, 'atlas', 'Milestone B').records, [
    s.records[1],
  ])
  assert.deepEqual(
    filteredSnapshot(s, 'atlas', '').onboardingReports,
    s.onboardingReports,
  )
  s.projects.shift()
  assert.equal(isMemorySnapshot(s), false)
  assert.throws(() => buildRecall(s, 'atlas', ''), /unavailable/)
})

test('Memory replacement retains verified steps, dead ends, next check and supersession history without duplicate handoff cards', () => {
  const s = replacementHandoffFixture()
  const b = buildRecall(s, 'atlas', '')
  assert.deepEqual(b.handoffs, [s.records[0]])
  assert.deepEqual(b.failedApproaches, s.records.slice(0, 2))
  assert.deepEqual(b.openQuestions, b.handoffs)
  const [current, past] = b.decisions
  assert.equal(current.supersedesId, past.id)
  assert.equal(past.supersededById, current.id)
  assert.equal(past.trustStatus, 'superseded')
  assert.deepEqual(recallRecords(b), s.records)
  assert.ok(b.privateNotesExcluded)
})

test('Memory quarantines untrusted evidence and rejects private, wrong-project, stale and malformed replacement bundles', () => {
  const s = untrustedLessonFixture()
  const evidence = filteredSnapshot(s, 'atlas', 'policy override').records[0]
  assert.equal(evidence.trustStatus, 'untrusted_evidence')
  assert.ok(evidence.policyWriteBlocked)
  const b = buildRecall(s, 'atlas', 'policy override')
  assert.deepEqual(recallRecords(b), [])
  const valid = (v) => isRecallBundle(v, 'atlas', 'policy override')
  assert.equal(valid({ ...b, privateNotesExcluded: false }), false)
  assert.equal(valid({ ...b, query: '' }), false)
  assert.equal(valid({ ...b, projectId: 'beacon' }), false)
  for (const record of [
    evidence,
    { ...evidence, trustStatus: 'reviewed' },
    { ...evidence, layer: 'assignment_handoff' },
    { ...s.records[1], projectId: 'beacon' },
    { ...s.records[1], expiresAt: s.snapshotAt },
    { ...s.records[1], trustStatus: 'expired' },
  ])
    assert.equal(valid({ ...b, handoffs: [record] }), false)
  assert.deepEqual(recallRecords(buildRecall(s, 'beacon', 'latency')), [])
})

test('Memory private notes expire at the deadline with a 30-day default, even with missing expiresAt', () => {
  const s = memoryFixture()
  const note = s.records.at(-1)
  const end = Date.parse(note.expiresAt)
  assert.equal(
    expiryLabel(note, Date.parse(s.snapshotAt)),
    'Expires in 29 days',
  )
  note.expiresAt = null
  assert.equal(expiresAtMs(note), end)
  assert.equal(expiryLabel(note, end - 1), 'Expires in under a minute')
  assert.deepEqual(filteredSnapshot(s, 'beacon', 'latency', end - 1).records, [
    note,
  ])
  assert.deepEqual(filteredSnapshot(s, 'beacon', 'latency', end).records, [])
  note.trustStatus = 'expired'
  assert.deepEqual(filteredSnapshot(s, 'beacon', 'latency').records, [])
})

test('Memory recall preserves both sides of unresolved code versus spec drift and confines source links to HTTPS', () => {
  const s = behaviorMismatchDriftFixture()
  const query = 'payments/spec.md'
  const b = buildRecall(s, 'atlas', query)
  assert.deepEqual(b.driftConflicts, s.driftConflicts)
  assert.equal(b.driftConflicts[0].observedCodeRef.kind, 'code')
  assert.equal(b.driftConflicts[0].approvedSpecRef.kind, 'spec')
  s.driftConflicts[0].status = 'resolved'
  assert.deepEqual(buildRecall(s, 'atlas', query).driftConflicts, [])
  for (const uri of [
    null,
    'javascript:alert(1)',
    'https://name@localhost',
    'http://example.org',
    '//example.org',
  ])
    assert.equal(httpsUrl(uri), false)
  assert.ok(httpsUrl('https://example.org/spec'))
})

test('Memory live reads use scoped GETs and reject fixture payloads, mismatched recall and authorization failures', async () => {
  const scope = { projectId: 'atlas', query: 'POST & ?#', recall: false }
  const signal = new AbortController().signal
  const paths = []
  const read = (response, status = 200) =>
    loadLive(scope, signal, async (path, options) => {
      paths.push(path)
      assert.equal(options.method, 'GET')
      assert.equal(options.cache, 'no-store')
      assert.equal(options.credentials, 'same-origin')
      return Response.json(response, { status })
    })
  const s = memoryFixture()
  await assert.rejects(read(s), /Invalid memory/)
  s.source = 'live'
  assert.deepEqual(await read(s), s)
  assert.equal(paths.at(-1), '/api/v1/memory?projectId=atlas&q=POST+%26+%3F%23')
  scope.recall = true
  const b = buildRecall(s, 'atlas', scope.query)
  assert.deepEqual(await read(b), b)
  assert.equal(
    paths.at(-1),
    '/api/v1/memory/recall?projectId=atlas&q=POST+%26+%3F%23',
  )
  await assert.rejects(read({ ...b, query: 'else' }), /Invalid memory/)
  for (const status of [401, 403, 503])
    await assert.rejects(read({}, status), { status })
  scope.projectId = ''
  await assert.rejects(read(b), /Select a project/)
})

test('Memory filteredSnapshot filters strictly by bindingId and preserves all visible records when omitted', () => {
  const s = untrustedLessonFixture()
  const nowMs = Date.parse(s.snapshotAt)
  const allAtlas = filteredSnapshot(s, 'atlas', '', nowMs)
  assert.equal(allAtlas.records.length, 5)
  assert.deepEqual(
    filteredSnapshot(s, 'atlas', '', nowMs, '').records.map((r) => r.id),
    allAtlas.records.map((r) => r.id),
  )
  assert.deepEqual(
    filteredSnapshot(s, 'atlas', '', nowMs, '   ').records.map((r) => r.id),
    allAtlas.records.map((r) => r.id),
  )
  assert.deepEqual(
    filteredSnapshot(s, 'atlas', '', nowMs, 'agent-atlas-nova').records.map(
      (r) => r.id,
    ),
    ['mem-untrusted-1'],
  )
  assert.deepEqual(
    filteredSnapshot(s, 'atlas', '', nowMs, 'agent-atlas-ada').records.map(
      (r) => r.id,
    ),
    ['mem-handoff-atlas-1', 'mem-dec-atlas-1'],
  )
  assert.deepEqual(
    filteredSnapshot(s, 'atlas', '', nowMs, 'agent-beacon-ada').records,
    [],
  )
  assert.deepEqual(
    filteredSnapshot(s, 'atlas', '', nowMs, 'agent-atlas').records,
    [],
  )
})

test('Memory live loads include bindingId only in Project memory mode and createPrivateNote posts validated JSON', async () => {
  const signal = new AbortController().signal
  const s = memoryFixture()
  s.source = 'live'
  const paths = []
  const fetchGet = async (path, options) => {
    paths.push(path)
    assert.equal(options.method, 'GET')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.credentials, 'same-origin')
    const payload = path.includes('/recall')
      ? buildRecall(s, 'atlas', '')
      : s
    return Response.json(payload, { status: 200 })
  }
  await loadLive(
    { projectId: 'atlas', query: '', recall: false, bindingId: ' agent-atlas-ada ' },
    signal,
    fetchGet,
  )
  assert.equal(
    paths.at(-1),
    '/api/v1/memory?projectId=atlas&q=&bindingId=agent-atlas-ada',
  )
  await loadLive(
    { projectId: 'atlas', query: '', recall: false, bindingId: '   ' },
    signal,
    fetchGet,
  )
  assert.equal(paths.at(-1), '/api/v1/memory?projectId=atlas&q=')
  await loadLive(
    { projectId: 'atlas', query: '', recall: true, bindingId: 'agent-atlas-ada' },
    signal,
    fetchGet,
  )
  assert.equal(paths.at(-1), '/api/v1/memory/recall?projectId=atlas&q=')

  const note = {
    ...s.records.at(-1),
    id: 'mem-priv-atlas-new',
    projectId: 'atlas',
    bindingId: 'agent-atlas-ada',
    title: 'Check retry header',
    summary: 'Follow up with idempotency header trace.',
  }
  const body = {
    projectId: 'atlas',
    bindingId: 'agent-atlas-ada',
    title: note.title,
    summary: note.summary,
  }
  const created = await createPrivateNote(body, signal, async (path, options) => {
    assert.equal(path, '/api/v1/memory/private-notes')
    assert.equal(options.method, 'POST')
    assert.equal(options.credentials, 'same-origin')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.headers['Content-Type'], 'application/json')
    assert.deepEqual(JSON.parse(options.body), body)
    return Response.json(note, { status: 200 })
  })
  assert.deepEqual(created, note)
  await assert.rejects(
    createPrivateNote(body, signal, async () =>
      Response.json({ ...note, bindingId: 'other-agent' }, { status: 200 }),
    ),
    /Invalid memory/,
  )
  await assert.rejects(
    createPrivateNote(body, signal, async () =>
      Response.json({}, { status: 403 }),
    ),
    { status: 403 },
  )
})

test('Memory Browser assigns distinct React keys to ReviewHistory and PrivateNoteForm siblings', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(
    new URL('../src/memory/Memory.tsx', import.meta.url),
    'utf8',
  )
  const reviewKey = source.match(/<ReviewHistory[\s\S]*?key=\{([^}]+)\}/)?.[1]
  const formKey = source.match(/<PrivateNoteForm[\s\S]*?key=\{([^}]+)\}/)?.[1]
  assert.ok(reviewKey, 'ReviewHistory should have an explicit key')
  assert.ok(formKey, 'PrivateNoteForm should have an explicit key')
  assert.notEqual(
    reviewKey.trim(),
    formKey.trim(),
    'ReviewHistory and PrivateNoteForm siblings must not share the same key',
  )
})

test('Memory.tsx contains zero dangerouslySetInnerHTML and routes note summaries through sanitizeNoteHtmlToMarkdown', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(
    new URL('../src/memory/Memory.tsx', import.meta.url),
    'utf8',
  )
  assert.doesNotMatch(source, /dangerouslySetInnerHTML/)
  assert.match(source, /sanitizeNoteHtmlToMarkdown\(parsed\.summary\)/)
  assert.match(source, /sanitizeNoteHtmlToMarkdown\(raw\)/)
  assert.match(source, /prepareMemoryBody\(d\.summary\)/)
  assert.match(source, /prepareMemoryBody\(r\.summary\)/)
})
