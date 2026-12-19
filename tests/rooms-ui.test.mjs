import assert from 'node:assert/strict'
import test from 'node:test'
import {
  blindRoundOneFixture,
  deadlockEscalationFixture,
  demoScopeChangeFixture,
  duplicateAcceptanceFixture,
  roomsFixture,
} from '../contracts/rooms-fixtures.ts'
import { createRoomsClient, RoomsApiError } from '../src/rooms/client.ts'
import { loadRoomFixture, ROOM_FIXTURES } from '../src/rooms/preview.ts'
import {
  deduplicatedIntents,
  filterRooms,
  hasScopeChangePause,
  hasUnresolvedVeto,
  isBlindRound,
  isDeadlocked,
  positionsByRound,
  safeEvidenceHref,
  submissionSummary,
  validateDesignRoomsSnapshot,
  visiblePositions,
} from '../src/rooms/validation.ts'

function clone(value) {
  return structuredClone(value)
}

test('all 5 fixtures validate as schemaVersion 1 fixture snapshots', () => {
  const names = Object.keys(ROOM_FIXTURES)
  assert.equal(names.length, 5)
  for (const name of names) {
    const snap = loadRoomFixture(name)
    assert.equal(snap.schemaVersion, 1)
    assert.equal(snap.source, 'fixture')
    assert.equal(validateDesignRoomsSnapshot(snap, 'fixture'), true)
    assert.equal(validateDesignRoomsSnapshot(snap, 'live'), false)
  }
})

test('rejects wrong schemaVersion and extra/missing keys', () => {
  const badVersion = clone(roomsFixture())
  badVersion.schemaVersion = 2
  assert.equal(validateDesignRoomsSnapshot(badVersion, 'fixture'), false)

  const extraKey = clone(roomsFixture())
  extraKey.unexpected = true
  assert.equal(validateDesignRoomsSnapshot(extraKey, 'fixture'), false)

  const missingProjects = clone(roomsFixture())
  delete missingProjects.projects
  assert.equal(validateDesignRoomsSnapshot(missingProjects, 'fixture'), false)
})

test('enforces Blind Round 1 protection in validator and visiblePositions helper', () => {
  const clean = blindRoundOneFixture()
  assert.equal(validateDesignRoomsSnapshot(clean, 'fixture'), true)
  assert.equal(isBlindRound(clean.rooms[0]), true)
  assert.deepEqual(visiblePositions(clean.rooms[0]), [])
  assert.deepEqual(submissionSummary(clean.rooms[0]), {
    submitted: 1,
    waiting: 2,
    total: 3,
  })

  const leaked = clone(clean)
  leaked.rooms[0].revealedPositions = clone(roomsFixture().rooms[0].revealedPositions)
  assert.equal(validateDesignRoomsSnapshot(leaked, 'fixture'), false)
  // Defense-in-depth: helper still returns [] during blind_round_1
  assert.deepEqual(visiblePositions(leaked.rooms[0]), [])

  const prematureDecision = clone(clean)
  prematureDecision.rooms[0].decision = clone(roomsFixture().rooms[0].decision)
  assert.equal(validateDesignRoomsSnapshot(prematureDecision, 'fixture'), false)
})

test('rejects prVoteAuthority !== false on MeetingDecision', () => {
  const valid = roomsFixture()
  assert.equal(valid.rooms[0].decision?.prVoteAuthority, false)

  const badTrue = clone(valid)
  badTrue.rooms[0].decision.prVoteAuthority = true
  assert.equal(validateDesignRoomsSnapshot(badTrue, 'fixture'), false)

  const badNull = clone(valid)
  badNull.rooms[0].decision.prVoteAuthority = null
  assert.equal(validateDesignRoomsSnapshot(badNull, 'fixture'), false)
})

test('enforces https:-only URIs on EvidenceLink.uri', () => {
  assert.equal(
    safeEvidenceHref('https://example.com/evidence/1'),
    'https://example.com/evidence/1',
  )
  assert.equal(safeEvidenceHref(null), null)
  assert.equal(safeEvidenceHref('http://example.com/insecure'), null)
  assert.equal(safeEvidenceHref('javascript:alert(1)'), null)
  assert.equal(safeEvidenceHref('data:text/html,<script>alert(1)</script>'), null)
  assert.equal(safeEvidenceHref('https://user:pass@example.com/secret'), null)

  const validWithHttps = clone(roomsFixture())
  validWithHttps.rooms[0].presenterEvidence[0].uri = 'https://example.com/spec'
  assert.equal(validateDesignRoomsSnapshot(validWithHttps, 'fixture'), true)

  for (const badUri of [
    'http://example.com/plain',
    'javascript:alert(1)',
    'data:text/plain,hi',
    'https://user:pass@example.com/auth',
    'ftp://example.com/file',
  ]) {
    const bad = clone(roomsFixture())
    bad.rooms[0].presenterEvidence[0].uri = badUri
    assert.equal(
      validateDesignRoomsSnapshot(bad, 'fixture'),
      false,
      `expected ${badUri} to be rejected`,
    )
    const badPos = clone(roomsFixture())
    badPos.rooms[0].revealedPositions[0].evidence[0].uri = badUri
    assert.equal(
      validateDesignRoomsSnapshot(badPos, 'fixture'),
      false,
      `expected position uri ${badUri} to be rejected`,
    )
  }
})

test('validates deadlock escalation, veto detection, and blocked decision', () => {
  const deadlocked = deadlockEscalationFixture()
  const room = deadlocked.rooms[0]
  assert.equal(validateDesignRoomsSnapshot(deadlocked, 'fixture'), true)
  assert.equal(isDeadlocked(room), true)
  assert.equal(hasUnresolvedVeto(room), true)
  assert.equal(room.escalatedInboxRequestId, 'req-deadlock-owner-1')
  assert.equal(room.decision, null)
  const grouped = positionsByRound(room)
  assert.equal(grouped.round1.length, 1)
  assert.equal(grouped.round2.length, 1)

  const invalidDeadlockWithDecision = clone(deadlocked)
  invalidDeadlockWithDecision.rooms[0].decision = clone(
    roomsFixture().rooms[0].decision,
  )
  assert.equal(
    validateDesignRoomsSnapshot(invalidDeadlockWithDecision, 'fixture'),
    false,
  )
})

test('proves deduplicated single issue intent on duplicateAcceptanceFixture', () => {
  const dup = duplicateAcceptanceFixture()
  assert.equal(validateDesignRoomsSnapshot(dup, 'fixture'), true)
  assert.equal(dup.issueIntents.length, 1)
  assert.equal(dup.rooms[0].issueIntents.length, 1)
  assert.equal(dup.issueIntents[0].status, 'queued_for_08')
  assert.equal(dup.issueIntents[0].decisionId, dup.rooms[0].decision.decisionId)

  const doubled = clone(dup)
  doubled.issueIntents.push({
    ...dup.issueIntents[0],
    intentId: 'intent-atlas-plan-2',
  })
  assert.equal(validateDesignRoomsSnapshot(doubled, 'fixture'), false)
  assert.equal(deduplicatedIntents(doubled.issueIntents).length, 1)

  const badStatus = clone(dup)
  badStatus.issueIntents[0].status = 'created'
  badStatus.rooms[0].issueIntents[0].status = 'created'
  assert.equal(validateDesignRoomsSnapshot(badStatus, 'fixture'), false)

  const archWithIntent = clone(roomsFixture())
  const archRoom = archWithIntent.rooms.find((r) => r.kind === 'architecture')
  archRoom.decision = {
    ...clone(roomsFixture().rooms[0].decision),
    decisionId: 'dec-arch-illegal',
  }
  archRoom.issueIntents = [
    {
      intentId: 'intent-illegal',
      decisionId: 'dec-arch-illegal',
      projectId: archRoom.projectId,
      roomId: archRoom.id,
      title: 'Illegal',
      summary: 'Only planning accept may create issue intent.',
      status: 'queued_for_08',
      createdAt: archRoom.updatedAt,
    },
  ]
  assert.equal(validateDesignRoomsSnapshot(archWithIntent, 'fixture'), false)
})

test('preserves history during demo scope-change pause', () => {
  const demo = demoScopeChangeFixture()
  const room = demo.rooms[0]
  assert.equal(validateDesignRoomsSnapshot(demo, 'fixture'), true)
  assert.equal(room.kind, 'demo')
  assert.equal(hasScopeChangePause(room), true)
  assert.equal(room.specAmendmentRequested, true)
  assert.equal(room.requiresReDemo, true)
  assert.ok(room.revealedPositions.length >= 1)
  assert.ok(room.demoFeedback.some((f) => f.kind === 'scope_change' && f.reopensSpecGate))
  assert.ok(room.demoFeedback.some((f) => f.kind === 'follow_up' && !f.reopensSpecGate))
})

test('rejects mismatched submission status timestamps', () => {
  const bad = clone(blindRoundOneFixture())
  bad.rooms[0].submissionStatuses[0].submittedAt = null
  assert.equal(validateDesignRoomsSnapshot(bad, 'fixture'), false)

  const badWaiting = clone(blindRoundOneFixture())
  badWaiting.rooms[0].submissionStatuses[1].submittedAt =
    '2026-12-19T12:55:00.000Z'
  assert.equal(validateDesignRoomsSnapshot(badWaiting, 'fixture'), false)
})

test('filterRooms filters by project and meeting room kind', () => {
  const snap = roomsFixture()
  assert.equal(filterRooms(snap, '', 'all').length, 3)
  assert.equal(filterRooms(snap, 'atlas', 'all').length, 2)
  assert.equal(filterRooms(snap, 'beacon', 'architecture').length, 1)
  assert.equal(filterRooms(snap, 'atlas', 'architecture').length, 0)
  assert.equal(filterRooms(snap, '', 'retrospective').length, 1)
})

test('client fetches live rooms with same-origin no-store policy and zero fallback', async () => {
  const calls = []
  const liveSnap = { ...clone(roomsFixture()), source: 'live' }
  const client = createRoomsClient(async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify(liveSnap), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })

  const controller = new AbortController()
  const snap = await client.load(controller.signal, 'atlas')
  assert.equal(snap.source, 'live')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/v1/rooms?projectId=atlas')
  assert.equal(calls[0].init.credentials, 'same-origin')
  assert.equal(calls[0].init.cache, 'no-store')
  assert.equal(calls[0].init.redirect, 'error')
})

test('client rejects 401, fixture source, and leaked blind round from server', async () => {
  const unauthClient = createRoomsClient(
    async () => new Response('Unauthorized', { status: 401 }),
  )
  await assert.rejects(
    () => unauthClient.load(new AbortController().signal),
    (err) =>
      err instanceof RoomsApiError &&
      err.status === 401 &&
      err.message === 'Owner session required.',
  )

  const fixtureLeakClient = createRoomsClient(
    async () =>
      new Response(JSON.stringify(roomsFixture()), { status: 200 }),
  )
  await assert.rejects(
    () => fixtureLeakClient.load(new AbortController().signal),
    (err) => err instanceof RoomsApiError && err.status === 200,
  )

  const blindLeak = { ...clone(blindRoundOneFixture()), source: 'live' }
  blindLeak.rooms[0].revealedPositions = clone(
    roomsFixture().rooms[0].revealedPositions,
  )
  const leakedClient = createRoomsClient(
    async () => new Response(JSON.stringify(blindLeak), { status: 200 }),
  )
  await assert.rejects(
    () => leakedClient.load(new AbortController().signal),
    (err) => err instanceof RoomsApiError && err.status === 200,
  )
})

test('client session and write endpoints use documented routes', async () => {
  const calls = []
  const client = createRoomsClient(async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers })
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  })
  const signal = new AbortController().signal
  await client.session('top-secret', signal)
  await client.reveal('room/a', signal, true)
  await client.recordDecision(
    'room-1',
    {
      outcome: 'accept',
      rationale: 'ok',
      dissent: [],
      actionItems: [],
      idempotencyKey: 'k1',
    },
    signal,
  )
  await client.submitDemoFeedback(
    'room-1',
    {
      authorId: 'sage',
      role: 'qa',
      kind: 'scope_change',
      summary: 'UTC timestamps',
      evidence: [],
      idempotencyKey: 'k2',
    },
    signal,
  )
  assert.equal(calls[0].url, '/api/v1/auth/session')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].headers.Authorization, 'Bearer top-secret')
  assert.equal(calls[1].url, '/api/v1/rooms/room%2Fa/reveal')
  assert.equal(calls[2].url, '/api/v1/rooms/room-1/decision')
  assert.equal(calls[3].url, '/api/v1/rooms/room-1/demo-feedback')
})
