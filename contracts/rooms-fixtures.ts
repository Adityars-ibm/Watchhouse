import type { DesignRoomsSnapshot } from './rooms-v1.ts'

const DEFAULT_NOW = Date.parse('2026-12-19T13:00:00Z')

export function roomsFixture(now = DEFAULT_NOW): DesignRoomsSnapshot {
  const ago = (m: number) => new Date(now - m * 60_000).toISOString()
  const ahead = (h: number) => new Date(now + h * 3_600_000).toISOString()
  const issueIntent = {
    intentId: 'intent-atlas-plan-1',
    decisionId: 'dec-atlas-plan-1',
    projectId: 'atlas',
    roomId: 'room-plan-atlas-1',
    title: 'Add idempotency keys to retryable payment POSTs',
    summary: 'Accepted in planning room with recorded dissent and rollback trigger.',
    status: 'queued_for_08' as const,
    createdAt: ago(15),
  }
  return {
    schemaVersion: 1,
    source: 'fixture',
    snapshotAt: ago(0),
    projects: [
      { id: 'atlas', name: 'Atlas' },
      { id: 'beacon', name: 'Beacon' },
    ],
    rooms: [
      {
        id: 'room-plan-atlas-1',
        projectId: 'atlas',
        projectName: 'Atlas',
        workRef: 'idea-payments-retry',
        kind: 'planning',
        title: 'Planning: Idempotent payment retries',
        question: 'Should we accept server-side idempotency keys for Atlas payment POST endpoints?',
        presenterId: 'nova',
        presenterEvidence: [
          { label: 'Retry duplicate incident brief', kind: 'research', uri: null },
        ],
        requiredRoles: ['manager', 'backend', 'qa'],
        challengerId: 'sage',
        deadlineAt: ahead(2),
        outcomeRule: 'Consensus or manager decision after blind round 1; unresolved veto escalates.',
        phase: 'decided',
        round: 1,
        submissionStatuses: [
          { participantId: 'morgan', role: 'manager', submitted: true, submittedAt: ago(25), isChallenger: false },
          { participantId: 'ada', role: 'backend', submitted: true, submittedAt: ago(24), isChallenger: false },
          { participantId: 'sage', role: 'qa', submitted: true, submittedAt: ago(22), isChallenger: true },
        ],
        revealedPositions: [
          {
            id: 'pos-1',
            round: 1,
            participantId: 'morgan',
            role: 'manager',
            isChallenger: false,
            stance: 'accept',
            severity: 'info',
            summary: 'Eliminates duplicate charge risk with bounded scope.',
            evidence: [{ label: 'Incident count brief', kind: 'metric', uri: null }],
            proposedAction: 'Create parent issue intent once accepted.',
            submittedAt: ago(25),
          },
          {
            id: 'pos-2',
            round: 1,
            participantId: 'ada',
            role: 'backend',
            isChallenger: false,
            stance: 'accept',
            severity: 'concern',
            summary: 'Acceptable using existing SQLite unique constraint.',
            evidence: [{ label: 'server/store/migrations.ts', kind: 'commit', uri: null }],
            proposedAction: 'Pin 24h key retention in spec.',
            submittedAt: ago(24),
          },
          {
            id: 'pos-3',
            round: 1,
            participantId: 'sage',
            role: 'qa',
            isChallenger: true,
            stance: 'revise',
            severity: 'concern',
            summary: 'Challenger note: ensure payload mismatch returns 409, not silent replay.',
            evidence: [{ label: 'Negative test matrix', kind: 'spec', uri: null }],
            proposedAction: 'Require 409 mismatch scenario in G1.',
            submittedAt: ago(22),
          },
        ],
        demoFeedback: [],
        decision: {
          decisionId: 'dec-atlas-plan-1',
          outcome: 'accept',
          rationale: 'Accepted with mandatory 409 payload-mismatch scenario in OpenSpec.',
          dissent: ['Sage requested explicit 409 mismatch test coverage before merge.'],
          revisitTrigger: 'Revisit if key table exceeds 100k rows/day.',
          decidedBy: 'morgan',
          decidedAt: ago(15),
          actionItems: [
            { owner: 'ada', summary: 'Draft OpenSpec change delta with 409 test', dueCondition: 'Before G1' },
          ],
          prVoteAuthority: false,
        },
        issueIntents: [issueIntent],
        escalatedInboxRequestId: null,
        implementationPausedForSpec: false,
        specAmendmentRequested: false,
        requiresReDemo: false,
        createdAt: ago(40),
        updatedAt: ago(15),
      },
      {
        id: 'room-arch-beacon-1',
        projectId: 'beacon',
        projectName: 'Beacon',
        workRef: 'spec-search-cache',
        kind: 'architecture',
        title: 'Architecture: Search cache invalidation',
        question: 'Can we invalidate project-scoped caches using monotonic sequence numbers?',
        presenterId: 'ada',
        presenterEvidence: [
          { label: 'openspec/changes/search-cache/design.md', kind: 'spec', uri: null },
        ],
        requiredRoles: ['architect', 'backend', 'security'],
        challengerId: 'security-lead',
        deadlineAt: ahead(4),
        outcomeRule: 'Two-round max; escalate to owner on unresolved disagreement.',
        phase: 'revealed_round_1',
        round: 1,
        submissionStatuses: [
          { participantId: 'ada', role: 'backend', submitted: true, submittedAt: ago(12), isChallenger: false },
          { participantId: 'arch-1', role: 'architect', submitted: true, submittedAt: ago(10), isChallenger: false },
          { participantId: 'security-lead', role: 'security', submitted: true, submittedAt: ago(8), isChallenger: true },
        ],
        revealedPositions: [
          {
            id: 'pos-b1',
            round: 1,
            participantId: 'ada',
            role: 'backend',
            isChallenger: false,
            stance: 'accept',
            severity: 'info',
            summary: 'Sequence-based invalidation avoids TTL race windows.',
            evidence: [],
            proposedAction: null,
            submittedAt: ago(12),
          },
          {
            id: 'pos-b2',
            round: 1,
            participantId: 'security-lead',
            role: 'security',
            isChallenger: true,
            stance: 'revise',
            severity: 'concern',
            summary: 'Ensure cache keys include caller scope and purge immediately on revocation.',
            evidence: [],
            proposedAction: 'Add revocation purge test.',
            submittedAt: ago(8),
          },
        ],
        demoFeedback: [],
        decision: null,
        issueIntents: [],
        escalatedInboxRequestId: null,
        implementationPausedForSpec: false,
        specAmendmentRequested: false,
        requiresReDemo: false,
        createdAt: ago(30),
        updatedAt: ago(8),
      },
      {
        id: 'room-retro-atlas-1',
        projectId: 'atlas',
        projectName: 'Atlas',
        workRef: 'release-v0.3',
        kind: 'retrospective',
        title: 'Retrospective: Milestone C rollout',
        question: 'Did bounded recovery and verified resume eliminate duplicate actions?',
        presenterId: 'morgan',
        presenterEvidence: [
          { label: 'Milestone C verification metrics', kind: 'metric', uri: null },
        ],
        requiredRoles: ['manager', 'qa'],
        challengerId: 'sage',
        deadlineAt: ahead(24),
        outcomeRule: 'Capture lessons and candidate follow-up research.',
        phase: 'revealed_round_1',
        round: 1,
        submissionStatuses: [
          { participantId: 'morgan', role: 'manager', submitted: true, submittedAt: ago(6), isChallenger: false },
          { participantId: 'sage', role: 'qa', submitted: true, submittedAt: ago(5), isChallenger: true },
        ],
        revealedPositions: [
          {
            id: 'pos-r1',
            round: 1,
            participantId: 'sage',
            role: 'qa',
            isChallenger: true,
            stance: 'accept',
            severity: 'info',
            summary: 'Zero duplicates observed; recommend testing real sandbox cancel latency next.',
            evidence: [],
            proposedAction: 'Add sandbox cancel probe to research backlog.',
            submittedAt: ago(5),
          },
        ],
        demoFeedback: [],
        decision: null,
        issueIntents: [],
        escalatedInboxRequestId: null,
        implementationPausedForSpec: false,
        specAmendmentRequested: false,
        requiresReDemo: false,
        createdAt: ago(20),
        updatedAt: ago(5),
      },
    ],
    issueIntents: [issueIntent],
  }
}

export function blindRoundOneFixture(now = DEFAULT_NOW): DesignRoomsSnapshot {
  const snap = roomsFixture(now)
  const ago = (m: number) => new Date(now - m * 60_000).toISOString()
  snap.rooms = [
    {
      ...snap.rooms[0],
      id: 'room-blind-1',
      title: 'Planning: Webhook retry policy (Blind Round 1)',
      phase: 'blind_round_1',
      round: 1,
      submissionStatuses: [
        { participantId: 'morgan', role: 'manager', submitted: true, submittedAt: ago(4), isChallenger: false },
        { participantId: 'ada', role: 'backend', submitted: false, submittedAt: null, isChallenger: false },
        { participantId: 'sage', role: 'qa', submitted: false, submittedAt: null, isChallenger: true },
      ],
      // Strictly empty until all required peers respond or deadline triggers reveal.
      revealedPositions: [],
      decision: null,
      issueIntents: [],
    },
  ]
  snap.issueIntents = []
  return snap
}

export function deadlockEscalationFixture(now = DEFAULT_NOW): DesignRoomsSnapshot {
  const snap = roomsFixture(now)
  const ago = (m: number) => new Date(now - m * 60_000).toISOString()
  snap.rooms = [
    {
      ...snap.rooms[1],
      id: 'room-deadlock-1',
      title: 'Architecture: Cross-tenant key sharing (Deadlocked)',
      phase: 'deadlocked_escalated',
      round: 2,
      revealedPositions: [
        {
          id: 'pos-d1',
          round: 1,
          participantId: 'ada',
          role: 'backend',
          isChallenger: false,
          stance: 'accept',
          severity: 'concern',
          summary: 'Proposes shared token pool to reduce setup latency.',
          evidence: [],
          proposedAction: null,
          submittedAt: ago(30),
        },
        {
          id: 'pos-d2',
          round: 2,
          participantId: 'security-lead',
          role: 'security',
          isChallenger: true,
          stance: 'veto',
          severity: 'blocker',
          summary: 'Unresolved security veto: breaks per-project credential isolation.',
          evidence: [{ label: 'Isolation requirement', kind: 'spec', uri: null }],
          proposedAction: 'Escalate to owner with isolated alternative.',
          submittedAt: ago(5),
        },
      ],
      decision: null,
      escalatedInboxRequestId: 'req-deadlock-owner-1',
      updatedAt: ago(5),
    },
  ]
  snap.issueIntents = []
  return snap
}

export function duplicateAcceptanceFixture(now = DEFAULT_NOW): DesignRoomsSnapshot {
  const snap = roomsFixture(now)
  snap.rooms = [snap.rooms[0]]
  // Still strictly ONE issue intent keyed by dec-atlas-plan-1 even after repeated acceptance delivery.
  snap.issueIntents = snap.rooms[0].issueIntents
  return snap
}

export function demoScopeChangeFixture(now = DEFAULT_NOW): DesignRoomsSnapshot {
  const snap = roomsFixture(now)
  const ago = (m: number) => new Date(now - m * 60_000).toISOString()
  const ahead = (h: number) => new Date(now + h * 3_600_000).toISOString()
  snap.rooms = [
    {
      id: 'room-demo-atlas-1',
      projectId: 'atlas',
      projectName: 'Atlas',
      workRef: 'pr-205-export',
      kind: 'demo',
      title: 'Demo: Export history CSV preview',
      question: 'Does the first slice match acceptance criteria before completing implementation?',
      presenterId: 'milo',
      presenterEvidence: [
        { label: 'CI artifact preview', kind: 'preview', uri: null },
        { label: 'Commit abc1234', kind: 'commit', uri: null },
      ],
      requiredRoles: ['manager', 'ui', 'qa'],
      challengerId: 'sage',
      deadlineAt: ahead(6),
      outcomeRule: 'Any scope change pauses implementation and reopens the spec gate + re-demo.',
      phase: 'revealed_round_1',
      round: 1,
      submissionStatuses: [
        { participantId: 'morgan', role: 'manager', submitted: true, submittedAt: ago(14), isChallenger: false },
        { participantId: 'milo', role: 'ui', submitted: true, submittedAt: ago(12), isChallenger: false },
        { participantId: 'sage', role: 'qa', submitted: true, submittedAt: ago(10), isChallenger: true },
      ],
      revealedPositions: [
        {
          id: 'pos-demo-1',
          round: 1,
          participantId: 'sage',
          role: 'qa',
          isChallenger: true,
          stance: 'revise',
          severity: 'blocker',
          summary: 'Missing timezone normalization requirement discovered during demo.',
          evidence: [{ label: 'Demo screenshot evidence', kind: 'preview', uri: null }],
          proposedAction: 'Reopen G1 spec amendment and re-demo.',
          submittedAt: ago(10),
        },
      ],
      demoFeedback: [
        {
          id: 'fb-1',
          authorId: 'sage',
          role: 'qa',
          kind: 'scope_change',
          summary: 'Export timestamps must convert to UTC ISO 8601 (new acceptance criterion).',
          evidence: [{ label: 'CSV preview diff', kind: 'preview', uri: null }],
          reopensSpecGate: true,
          createdAt: ago(9),
        },
        {
          id: 'fb-2',
          authorId: 'morgan',
          role: 'manager',
          kind: 'follow_up',
          summary: 'Add column-reorder preference to future research backlog.',
          evidence: [],
          reopensSpecGate: false,
          createdAt: ago(8),
        },
      ],
      decision: null,
      issueIntents: [],
      escalatedInboxRequestId: null,
      implementationPausedForSpec: true,
      specAmendmentRequested: true,
      requiresReDemo: true,
      createdAt: ago(25),
      updatedAt: ago(8),
    },
  ]
  snap.issueIntents = []
  return snap
}
