import assert from 'node:assert/strict'
import test from 'node:test'
import { derivePipelineStages } from '../src/onboarding/pipeline-stages.ts'

function makeHome(overrides = {}) {
  return {
    id: 'project-1',
    goal: 'identify gaps',
    autonomy: 'L2',
    review: {
      report: {
        repository: { name: 'owner/repo' },
      },
    },
    meeting: {
      roomId: null,
      blockers: [],
    },
    ...overrides,
  }
}

function makeRoom(overrides = {}) {
  return {
    id: 'room-1',
    projectId: 'project-1',
    projectName: 'calculator',
    workRef: 'intake-project-1',
    kind: 'planning',
    title: 'Planning meeting',
    question: 'What are the gaps?',
    presenterId: 'mgr',
    presenterEvidence: [],
    requiredRoles: ['manager', 'research'],
    challengerId: 'res',
    deadlineAt: '2026-12-24T12:00:00Z',
    outcomeRule: 'Review evidence',
    phase: 'blind_round_1',
    round: 1,
    submissionStatuses: [
      {
        participantId: 'mgr',
        role: 'manager',
        submitted: true,
        submittedAt: '2026-12-23T15:00:00Z',
        isChallenger: false,
      },
      {
        participantId: 'res',
        role: 'research',
        submitted: false,
        submittedAt: null,
        isChallenger: true,
      },
    ],
    revealedPositions: [],
    demoFeedback: [],
    decision: null,
    issueIntents: [],
    escalatedInboxRequestId: null,
    implementationPausedForSpec: false,
    specAmendmentRequested: false,
    requiresReDemo: false,
    createdAt: '2026-12-23T14:00:00Z',
    updatedAt: '2026-12-23T15:00:00Z',
    ...overrides,
  }
}

function makeRoomsSnapshot(rooms = [], issueIntents = []) {
  return {
    schemaVersion: 1,
    source: 'live',
    snapshotAt: '2026-12-23T16:00:00Z',
    projects: [{ id: 'project-1', name: 'calculator' }],
    rooms,
    issueIntents,
  }
}

function stageById(stages, id) {
  const stage = stages.find((s) => s.id === id)
  assert.ok(stage, `Expected stage ${id}`)
  return stage
}

test('blind_round_1 with partial submissions shows active progress', () => {
  const stages = derivePipelineStages({
    home: makeHome(),
    rooms: makeRoomsSnapshot([makeRoom()]),
  })
  const planning = stageById(stages, 'planning_room')
  assert.equal(planning.status, 'active')
  assert.equal(planning.detail, 'Blind R1 (1/2)')
  assert.equal(planning.roomId, 'room-1')
})

test('blind_round_1 with all submissions shows waiting to reveal', () => {
  const room = makeRoom({
    submissionStatuses: [
      {
        participantId: 'mgr',
        role: 'manager',
        submitted: true,
        submittedAt: '2026-12-23T15:00:00Z',
        isChallenger: false,
      },
      {
        participantId: 'res',
        role: 'research',
        submitted: true,
        submittedAt: '2026-12-23T15:01:00Z',
        isChallenger: true,
      },
    ],
  })
  const stages = derivePipelineStages({
    home: makeHome(),
    rooms: makeRoomsSnapshot([room]),
  })
  const planning = stageById(stages, 'planning_room')
  assert.equal(planning.status, 'waiting')
  assert.equal(planning.detail, 'Ready to reveal')
})

test('revealed_round_1 shows waiting for decision', () => {
  const room = makeRoom({ phase: 'revealed_round_1' })
  const stages = derivePipelineStages({
    home: makeHome(),
    rooms: makeRoomsSnapshot([room]),
  })
  const planning = stageById(stages, 'planning_room')
  assert.equal(planning.status, 'waiting')
  assert.equal(planning.detail, 'Ready for decision')
})

test('deadlocked_escalated shows failed and escalated to owner', () => {
  const room = makeRoom({ phase: 'deadlocked_escalated' })
  const stages = derivePipelineStages({
    home: makeHome(),
    rooms: makeRoomsSnapshot([room]),
  })
  const planning = stageById(stages, 'planning_room')
  assert.equal(planning.status, 'failed')
  assert.equal(planning.detail, 'Escalated to owner')
})

test('declined planning room shows waiting to start new and leaves Parent Issue pending', () => {
  const room = makeRoom({
    phase: 'decided',
    decision: {
      decisionId: 'dec-1',
      outcome: 'decline',
      rationale: 'Not enough evidence',
      dissent: [],
      revisitTrigger: null,
      decidedBy: 'local-owner',
      decidedAt: '2026-12-23T15:30:00Z',
      actionItems: [],
      prVoteAuthority: false,
    },
  })
  const stages = derivePipelineStages({
    home: makeHome({ meeting: { roomId: 'room-1', blockers: [] } }),
    rooms: makeRoomsSnapshot([room]),
  })
  const planning = stageById(stages, 'planning_room')
  const issue = stageById(stages, 'parent_issue')
  assert.equal(planning.status, 'waiting')
  assert.equal(planning.detail, 'Declined · start new')
  assert.equal(issue.status, 'pending')
})

test('newer accepted follow-up room supersedes earlier declined room and flags queued intent', () => {
  const declinedRoom = makeRoom({
    id: 'room-old',
    phase: 'decided',
    updatedAt: '2026-12-23T15:30:00Z',
    decision: {
      decisionId: 'dec-old',
      outcome: 'decline',
      rationale: 'Old decline',
      dissent: [],
      revisitTrigger: null,
      decidedBy: 'local-owner',
      decidedAt: '2026-12-23T15:30:00Z',
      actionItems: [],
      prVoteAuthority: false,
    },
  })
  const acceptedRoom = makeRoom({
    id: 'room-new',
    title: 'Follow-up planning meeting',
    phase: 'decided',
    createdAt: '2026-12-23T15:40:00Z',
    updatedAt: '2026-12-23T15:55:00Z',
    decision: {
      decisionId: 'dec-new',
      outcome: 'accept',
      rationale: 'Proceed with prototype',
      dissent: [],
      revisitTrigger: null,
      decidedBy: 'local-owner',
      decidedAt: '2026-12-23T15:55:00Z',
      actionItems: [],
      prVoteAuthority: false,
    },
  })
  const intent = {
    intentId: 'intent-1',
    decisionId: 'dec-new',
    projectId: 'project-1',
    roomId: 'room-new',
    title: 'Follow-up planning meeting',
    summary: 'Queued issue intent',
    status: 'queued_for_08',
    createdAt: '2026-12-23T15:55:00Z',
  }
  const stages = derivePipelineStages({
    home: makeHome({ meeting: { roomId: 'room-old', blockers: [] } }),
    rooms: makeRoomsSnapshot([declinedRoom, acceptedRoom], [intent]),
  })
  const planning = stageById(stages, 'planning_room')
  const issue = stageById(stages, 'parent_issue')
  assert.equal(planning.status, 'done')
  assert.equal(planning.detail, 'Accepted · intent queued')
  assert.equal(planning.roomId, 'room-new')
  assert.equal(issue.status, 'waiting')
  assert.equal(issue.detail, 'Intent queued · Publish')
})

test('preserves existing fallback when no rooms snapshot is supplied', () => {
  const stages = derivePipelineStages({
    home: makeHome({ meeting: { roomId: 'room-1', blockers: [] } }),
    view: {
      goal: {
        id: 'goal-1',
        title: 'identify gaps',
        room: 'room-1',
        status: 'paused',
        steps: [],
      },
      bindings: [],
    },
  })
  const planning = stageById(stages, 'planning_room')
  const issue = stageById(stages, 'parent_issue')
  assert.equal(planning.status, 'waiting')
  assert.equal(planning.detail, 'Paused')
  assert.equal(planning.roomId, 'room-1')
  assert.equal(issue.status, 'pending')
  assert.equal(issue.detail, 'Publish issue')
})
