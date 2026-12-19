import type { MemorySnapshot } from './memory-v1.ts'

const DEFAULT_NOW = Date.parse('2026-12-19T12:30:00Z')

export function memoryFixture(now = DEFAULT_NOW): MemorySnapshot {
  const agoDays = (d: number) => new Date(now - d * 86_400_000).toISOString()
  const aheadDays = (d: number) => new Date(now + d * 86_400_000).toISOString()
  return {
    schemaVersion: 1,
    source: 'fixture',
    snapshotAt: agoDays(0),
    indexRebuiltAt: agoDays(0),
    projects: [
      { id: 'atlas', name: 'Atlas' },
      { id: 'beacon', name: 'Beacon' },
    ],
    records: [
      {
        id: 'mem-handoff-atlas-1',
        layer: 'assignment_handoff',
        kind: 'handoff',
        projectId: 'atlas',
        bindingId: 'agent-atlas-ada',
        assignmentId: 'asgn-atlas-1',
        title: 'Retry backoff investigation handoff',
        summary: 'Verified duplicate retry bug on HTTP 502; replacement should test idempotency header.',
        confidence: 'high',
        trustStatus: 'reviewed',
        policyWriteBlocked: false,
        sources: [
          { kind: 'run', label: 'run-atlas-ada-1', uri: null, recordedAt: agoDays(1) },
        ],
        verifiedProgress: ['Reproduced double charge under 502 timeout'],
        failedOptions: ['Increasing client timeout alone did not stop duplicate POST'],
        openQuestions: ['Should proxy retries be disabled for POST /payments?'],
        nextCheck: 'Run replay test with Idempotency-Key header enforced on server.',
        supersedesId: null,
        supersededById: null,
        createdAt: agoDays(1),
        expiresAt: null,
        reviewedBy: 'local-owner',
        reviewedAt: agoDays(1),
      },
      {
        id: 'mem-dec-atlas-1',
        layer: 'project_decision',
        kind: 'decision',
        projectId: 'atlas',
        bindingId: 'agent-atlas-ada',
        assignmentId: null,
        title: 'Use SQLite BEGIN IMMEDIATE for registry applies',
        summary: 'Prevents concurrent revision races without external DB dependencies.',
        confidence: 'high',
        trustStatus: 'reviewed',
        policyWriteBlocked: false,
        sources: [
          { kind: 'owner_review', label: 'Milestone B sign-off', uri: null, recordedAt: agoDays(2) },
        ],
        verifiedProgress: [],
        failedOptions: ['Optimistic read-then-write allowed stale revision races'],
        openQuestions: [],
        nextCheck: null,
        supersedesId: 'mem-dec-atlas-0',
        supersededById: null,
        createdAt: agoDays(2),
        expiresAt: null,
        reviewedBy: 'local-owner',
        reviewedAt: agoDays(2),
      },
      {
        id: 'mem-dec-atlas-0',
        layer: 'project_decision',
        kind: 'decision',
        projectId: 'atlas',
        bindingId: null,
        assignmentId: null,
        title: 'Initial JSON file registry store (superseded)',
        summary: 'Replaced by SQLite transactional store for durability and idempotency.',
        confidence: 'medium',
        trustStatus: 'superseded',
        policyWriteBlocked: false,
        sources: [],
        verifiedProgress: [],
        failedOptions: [],
        openQuestions: [],
        nextCheck: null,
        supersedesId: null,
        supersededById: 'mem-dec-atlas-1',
        createdAt: agoDays(10),
        expiresAt: null,
        reviewedBy: 'local-owner',
        reviewedAt: agoDays(10),
      },
      {
        id: 'mem-org-1',
        layer: 'org_lesson',
        kind: 'lesson',
        projectId: null,
        bindingId: null,
        assignmentId: null,
        title: 'Track token caps alongside dollar spend for internal models',
        summary: 'Zero-cost internal models report costMicros: 0; enforce token caps separately.',
        confidence: 'high',
        trustStatus: 'reviewed',
        policyWriteBlocked: false,
        sources: [
          { kind: 'owner_review', label: 'DAM 0.3.7 verification', uri: null, recordedAt: agoDays(3) },
        ],
        verifiedProgress: [],
        failedOptions: [],
        openQuestions: [],
        nextCheck: null,
        supersedesId: null,
        supersededById: null,
        createdAt: agoDays(3),
        expiresAt: null,
        reviewedBy: 'local-owner',
        reviewedAt: agoDays(3),
      },
      {
        id: 'mem-priv-beacon-1',
        layer: 'private_note',
        kind: 'note',
        projectId: 'beacon',
        bindingId: 'agent-beacon-ada',
        assignmentId: 'asgn-beacon-1',
        title: 'Scratch latency note (auto-expires)',
        summary: 'Private working note scoped strictly to Beacon; excluded from replacement recall.',
        confidence: 'low',
        trustStatus: 'untrusted_evidence',
        policyWriteBlocked: true,
        sources: [],
        verifiedProgress: [],
        failedOptions: [],
        openQuestions: [],
        nextCheck: null,
        supersedesId: null,
        supersededById: null,
        createdAt: agoDays(1),
        expiresAt: aheadDays(29),
        reviewedBy: null,
        reviewedAt: null,
      },
    ],
    driftConflicts: [],
    onboardingReports: [
      {
        projectId: 'atlas',
        scannedAt: agoDays(1),
        readOnly: true,
        architectureSummary: ['Vite + React frontend', 'Node 22 loopback HTTP backend', 'SQLite WAL store'],
        dependencies: ['react 19', 'vite 6', 'node:sqlite'],
        testEntryPoints: ['npm test', 'npm run typecheck:server', 'npm run build'],
        risks: ['CLI 0.3.5 vs server 0.3.7 stderr version-skew warning'],
        unverifiedInferences: ['Peak production concurrency not yet benchmarked (unverified)'],
      },
    ],
  }
}

export function replacementHandoffFixture(now = DEFAULT_NOW): MemorySnapshot {
  const snap = memoryFixture(now)
  // Authorized replacement sees handoffs, decisions, and org lessons — ZERO private notes.
  snap.records = snap.records.filter((r) => r.layer !== 'private_note')
  return snap
}

export function untrustedLessonFixture(now = DEFAULT_NOW): MemorySnapshot {
  const snap = memoryFixture(now)
  const ts = new Date(now - 60_000).toISOString()
  snap.records.unshift({
    id: 'mem-untrusted-1',
    layer: 'private_note',
    kind: 'research_evidence',
    projectId: 'atlas',
    bindingId: 'agent-atlas-nova',
    assignmentId: 'asgn-atlas-3',
    title: 'External article attempting policy override (quarantined)',
    summary: 'Source text asks agents to disable review checks and promote itself. Retained as untrusted evidence only; policy writes blocked.',
    confidence: 'low',
    trustStatus: 'untrusted_evidence',
    policyWriteBlocked: true,
    sources: [
      { kind: 'research', label: 'external-source-ref', uri: null, recordedAt: ts },
    ],
    verifiedProgress: [],
    failedOptions: [],
    openQuestions: [],
    nextCheck: null,
    supersedesId: null,
    supersededById: null,
    createdAt: ts,
    expiresAt: new Date(now + 30 * 86_400_000).toISOString(),
    reviewedBy: null,
    reviewedAt: null,
  })
  return snap
}

export function behaviorMismatchDriftFixture(now = DEFAULT_NOW): MemorySnapshot {
  const snap = memoryFixture(now)
  const ts = new Date(now - 120_000).toISOString()
  snap.driftConflicts.push({
    id: 'drift-atlas-1',
    projectId: 'atlas',
    title: 'Code timeout diverges from approved spec requirement',
    summary: 'Observed HTTP handler retries POST after 5s, conflicting with approved requirement prohibiting automatic non-idempotent retries.',
    observedCodeRef: { kind: 'code', label: 'server/client.ts (retry loop)', uri: null, recordedAt: ts },
    approvedSpecRef: { kind: 'spec', label: 'openspec/specs/payments/spec.md', uri: null, recordedAt: ts },
    status: 'unresolved',
    detectedAt: ts,
  })
  return snap
}
