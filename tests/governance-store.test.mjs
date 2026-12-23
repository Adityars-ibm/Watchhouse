import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { runMigrations } from '../server/store/migrations.ts'
import {
  canonicalizeJson,
  createGovernanceStore,
  hashViewerToken,
} from '../server/store/governance-store.ts'

const BASE_TIME = Date.parse('2026-12-23T04:00:00.000Z')

function setup(initialTime = BASE_TIME) {
  let now = initialTime
  const db = new DatabaseSync(':memory:')
  runMigrations(db, () => now)
  const store = createGovernanceStore({
    db,
    clock: () => now,
  })
  return {
    db,
    store,
    setNow(isoOrMs) {
      now = typeof isoOrMs === 'string' ? Date.parse(isoOrMs) : isoOrMs
    },
    advanceDays(days) {
      now += days * 86_400_000
    },
    nowIso() {
      return new Date(now).toISOString()
    },
  }
}

function makeDefaultDimensions() {
  return [
    {
      key: 'task_success',
      label: 'Task success',
      weight: 25,
      criteria: 'Verified acceptance criteria.',
      requiredEvidenceKinds: ['outcome'],
      allowNotApplicable: false,
    },
    {
      key: 'quality',
      label: 'Quality',
      weight: 20,
      criteria: 'Clean diffs and passing tests.',
      requiredEvidenceKinds: ['review'],
      allowNotApplicable: false,
    },
    {
      key: 'learning_and_memory',
      label: 'Learning and memory',
      weight: 15,
      criteria: 'Grounded memory updates.',
      requiredEvidenceKinds: ['memory_change'],
      allowNotApplicable: true,
    },
    {
      key: 'decision_quality',
      label: 'Decision quality',
      weight: 10,
      criteria: 'Clear rationale and escalation.',
      requiredEvidenceKinds: ['decision'],
      allowNotApplicable: false,
    },
    {
      key: 'collaboration',
      label: 'Collaboration',
      weight: 10,
      criteria: 'Structured handoffs.',
      requiredEvidenceKinds: ['handoff'],
      allowNotApplicable: true,
    },
    {
      key: 'efficiency',
      label: 'Efficiency',
      weight: 10,
      criteria: 'Bounded retries and resource discipline.',
      requiredEvidenceKinds: ['cost'],
      allowNotApplicable: true,
    },
    {
      key: 'governance',
      label: 'Governance',
      weight: 10,
      criteria: 'Full policy compliance.',
      requiredEvidenceKinds: ['policy_check'],
      allowNotApplicable: false,
    },
  ]
}

test('migrations create all Wave A governance tables and preserve legacy tables', () => {
  const { db } = setup()
  // Re-running migrations must be idempotent.
  runMigrations(db, () => BASE_TIME)

  const tableRows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
  const tables = new Set(tableRows.map((r) => r.name))

  for (const required of [
    'ledger_events',
    'ledger_corrections',
    'ledger_retention_policies',
    'viewer_grants',
    'evaluation_rubrics',
    'agent_evaluations',
    'evaluation_corrections',
    // Legacy tables must stay intact.
    'audit_events',
    'activity_events',
  ]) {
    assert.ok(tables.has(required), `missing table ${required}`)
  }

  // Unique constraints exist for (project_id, sequence) and (project_id, idempotency_key).
  const migrationRow = db
    .prepare('SELECT version, name FROM schema_migrations WHERE version = 10')
    .get()
  assert.equal(migrationRow.version, 10)
  assert.equal(migrationRow.name, '010_governance_wave_a')
})

test('appendEvent maintains monotonic per-project sequence, UTC timestamp, pinnedVersions, and SHA-256 chain', () => {
  const { store, setNow } = setup()

  setNow('2026-12-23T09:30:00+05:30')
  const e1 = store.appendEvent({
    projectId: 'atlas',
    idempotencyKey: 'idem-1',
    timestamp: '2026-12-23T09:30:00+05:30',
    actor: { actorId: 'theo', actorKind: 'agent', displayName: 'Theo' },
    correlationId: 'corr-42',
    source: 'runs',
    action: 'runs.assign',
    eventType: 'assignment',
    summary: 'Assigned auth-guard task to Theo.',
    statedRationale: 'Owner requested hardening.',
    result: 'succeeded',
    evidenceRefs: [{ kind: 'pr', id: 'pr-42', label: 'PR #42' }],
    highRisk: true,
    pinnedVersions: {
      profile: 'theo@4',
      personality: 'pers-theo@2',
      preset: 'balanced',
      skills: { 'skill-auth': '2.0.1' },
      model: 'bob-shell:default',
      policy: 'registry-v1@4',
    },
    payload: { prId: 'pr-42', attempt: 1 },
  })

  assert.equal(e1.sequence, 1)
  assert.equal(e1.prevHash, 'GENESIS')
  assert.match(e1.eventHash, /^[0-9a-f]{64}$/)
  assert.equal(e1.timestamp, '2026-12-23T04:00:00.000Z')
  assert.equal(e1.highRisk, true)
  assert.equal(e1.isTombstoned, false)
  assert.deepEqual(e1.pinnedVersions.skills, { 'skill-auth': '2.0.1' })

  const e2 = store.appendEvent({
    projectId: 'atlas',
    idempotencyKey: 'idem-2',
    actor: { actorId: 'owner', actorKind: 'owner' },
    correlationId: 'corr-42',
    source: 'inbox',
    action: 'inbox.decision.approve',
    eventType: 'approval',
    summary: 'Owner approved PR #42 after revision.',
    result: 'allowed',
    payload: { option: 'approve' },
  })

  assert.equal(e2.sequence, 2)
  assert.equal(e2.prevHash, e1.eventHash)
  assert.notEqual(e2.eventHash, e1.eventHash)

  // Replay with same (projectId, idempotencyKey) returns existing event without creating duplicate.
  const replay = store.appendEvent({
    projectId: 'atlas',
    idempotencyKey: 'idem-1',
    actor: { actorId: 'other', actorKind: 'system' },
    source: 'system',
    action: 'should.not.create',
    eventType: 'incident',
    summary: 'Duplicate replay attempt',
    result: 'recorded',
  })
  assert.equal(replay.id, e1.id)
  assert.equal(replay.sequence, 1)
  assert.equal(replay.eventHash, e1.eventHash)
  assert.equal(store.listEvents({ projectId: 'atlas' }).length, 2)

  // Same idempotency key in a different project starts its own independent chain.
  const b1 = store.appendEvent({
    projectId: 'beacon',
    idempotencyKey: 'idem-1',
    actor: { actorId: 'nova', actorKind: 'agent' },
    source: 'rooms',
    action: 'rooms.open',
    eventType: 'assignment',
    summary: 'Opened design room in beacon.',
    result: 'recorded',
  })
  assert.equal(b1.sequence, 1)
  assert.equal(b1.prevHash, 'GENESIS')

  const verification = store.verifyChain('atlas')
  assert.equal(verification.valid, true)
  assert.equal(verification.checkedCount, 2)
  assert.equal(verification.firstSequence, 1)
  assert.equal(verification.lastSequence, 2)
  assert.equal(verification.headHash, e2.eventHash)
  assert.equal(verification.tombstonedCount, 0)
  assert.equal(verification.brokenAtSequence, null)
  assert.equal(verification.failureReason, null)
})

test('canonicalizeJson produces stable key order', () => {
  assert.equal(
    canonicalizeJson({ b: 2, a: { z: 1, y: undefined, x: [3, { d: 4, c: 5 }] } }),
    canonicalizeJson({ a: { x: [3, { c: 5, d: 4 }], z: 1 }, b: 2 }),
  )
})

test('verifyChain detects empty chain, mutated payload, broken prev_hash, header tampering, and deleted rows', () => {
  const { db, store } = setup()

  // Empty project is valid.
  const empty = store.verifyChain('empty-proj')
  assert.equal(empty.valid, true)
  assert.equal(empty.checkedCount, 0)
  assert.equal(empty.headHash, null)

  for (let i = 1; i <= 3; i += 1) {
    store.appendEvent({
      projectId: 'atlas',
      idempotencyKey: `idem-${i}`,
      actor: { actorId: 'theo', actorKind: 'agent' },
      source: 'runs',
      action: `runs.step.${i}`,
      eventType: 'tool_attempt',
      summary: `Step ${i} executed`,
      statedRationale: `Rationale ${i}`,
      result: 'succeeded',
      payload: { step: i },
    })
  }
  assert.equal(store.verifyChain('atlas').valid, true)

  // 1. Mutated payload_json.
  db.prepare("UPDATE ledger_events SET payload_json = ? WHERE sequence = 2").run(
    JSON.stringify({ step: 999 }),
  )
  let res = store.verifyChain('atlas')
  assert.equal(res.valid, false)
  assert.equal(res.brokenAtSequence, 2)
  assert.match(res.failureReason, /payload hash mismatch/i)

  // Restore payload.
  db.prepare("UPDATE ledger_events SET payload_json = ? WHERE sequence = 2").run(
    JSON.stringify({ step: 2 }),
  )
  assert.equal(store.verifyChain('atlas').valid, true)

  // 2. Broken prev_hash link.
  db.prepare("UPDATE ledger_events SET prev_hash = ? WHERE sequence = 3").run(
    'f'.repeat(64),
  )
  res = store.verifyChain('atlas')
  assert.equal(res.valid, false)
  assert.equal(res.brokenAtSequence, 3)
  assert.match(res.failureReason, /prev_hash/i)

  // Restore prev_hash.
  const seq2 = db.prepare('SELECT event_hash FROM ledger_events WHERE sequence = 2').get()
  db.prepare('UPDATE ledger_events SET prev_hash = ? WHERE sequence = 3').run(seq2.event_hash)
  assert.equal(store.verifyChain('atlas').valid, true)

  // 3. Tampered header field (action).
  db.prepare("UPDATE ledger_events SET action = 'forged.action' WHERE sequence = 1").run()
  res = store.verifyChain('atlas')
  assert.equal(res.valid, false)
  assert.equal(res.brokenAtSequence, 1)
  assert.match(res.failureReason, /event hash mismatch/i)

  // Restore action.
  db.prepare("UPDATE ledger_events SET action = 'runs.step.1' WHERE sequence = 1").run()
  assert.equal(store.verifyChain('atlas').valid, true)

  // 4. Invalid tombstone flag set while payload still present.
  db.prepare('UPDATE ledger_events SET is_tombstoned = 1 WHERE sequence = 2').run()
  res = store.verifyChain('atlas')
  assert.equal(res.valid, false)
  assert.equal(res.brokenAtSequence, 2)
  assert.match(res.failureReason, /tombstone/i)

  // Restore tombstone flag.
  db.prepare('UPDATE ledger_events SET is_tombstoned = 0 WHERE sequence = 2').run()
  assert.equal(store.verifyChain('atlas').valid, true)

  // 5. Deleted middle row creates sequence gap.
  db.prepare('DELETE FROM ledger_events WHERE sequence = 2').run()
  res = store.verifyChain('atlas')
  assert.equal(res.valid, false)
  assert.equal(res.brokenAtSequence, 2)
  assert.match(res.failureReason, /sequence gap/i)
})

test('appendCorrection is append-only, idempotent, cross-project safe, and never mutates original event', () => {
  const { store } = setup()
  const original = store.appendEvent({
    projectId: 'atlas',
    idempotencyKey: 'evt-orig',
    actor: { actorId: 'theo', actorKind: 'agent' },
    source: 'delivery',
    action: 'delivery.review',
    eventType: 'review',
    summary: 'Initial review summary with typo.',
    statedRationale: 'Initial rationale.',
    result: 'recorded',
    payload: { note: 'original' },
  })

  const c1 = store.appendCorrection({
    projectId: 'atlas',
    eventId: original.id,
    idempotencyKey: 'cor-1',
    actor: { actorId: 'owner', actorKind: 'owner', displayName: 'Owner' },
    reason: 'Clarified PR number reference.',
    correctedFields: { summary: 'Review summary for PR #42.', apiKey: 'should-strip' },
    evidenceRefs: [{ kind: 'pr', id: 'pr-42' }],
  })

  assert.equal(c1.eventId, original.id)
  assert.ok(!('apiKey' in c1.correctedFields))

  // Idempotent replay.
  const c1Replay = store.appendCorrection({
    projectId: 'atlas',
    eventId: original.id,
    idempotencyKey: 'cor-1',
    actor: { actorId: 'owner', actorKind: 'owner' },
    reason: 'Different reason ignored on replay.',
    correctedFields: {},
  })
  assert.equal(c1Replay.id, c1.id)
  assert.equal(store.listCorrections('atlas', original.id).length, 1)

  // Rejects cross-project reference.
  assert.throws(
    () =>
      store.appendCorrection({
        projectId: 'beacon',
        eventId: original.id,
        idempotencyKey: 'cor-cross',
        actor: { actorId: 'owner', actorKind: 'owner' },
        reason: 'Cross project attempt',
        correctedFields: {},
      }),
    /not found/i,
  )

  // Original event remains completely unchanged and chain stays valid.
  const after = store.getEvent('atlas', original.id)
  assert.deepEqual(after, original)
  assert.equal(store.verifyChain('atlas').valid, true)
})

test('retention defaults to 365 days and tombstoning redacts expired payloads while preserving chain validity', () => {
  const { db, store, advanceDays, nowIso } = setup()

  // Default policy is 365 days.
  const defaultPolicy = store.getRetentionPolicy('atlas')
  assert.equal(defaultPolicy.retentionDays, 365)
  assert.equal(defaultPolicy.lastPrunedAt, null)
  assert.equal(defaultPolicy.tombstonedEventCount, 0)

  // Invalid retention values rejected.
  assert.throws(() => store.setRetentionPolicy('atlas', 0, 'owner'))
  assert.throws(() => store.setRetentionPolicy('atlas', -5, 'owner'))
  assert.throws(() => store.setRetentionPolicy('atlas', 30.5, 'owner'))

  const oldEvent = store.appendEvent({
    projectId: 'atlas',
    idempotencyKey: 'old-1',
    actor: { actorId: 'owner', actorKind: 'owner' },
    source: 'registry',
    action: 'registry.bootstrap',
    eventType: 'assignment',
    summary: 'Sensitive historical summary',
    statedRationale: 'Historical rationale to redact',
    result: 'recorded',
    evidenceRefs: [{ kind: 'doc', id: 'doc-1', label: 'Private doc ref' }],
    payload: { detail: 'historical secret-free payload' },
  })

  advanceDays(300)
  const freshEvent = store.appendEvent({
    projectId: 'atlas',
    idempotencyKey: 'fresh-1',
    actor: { actorId: 'theo', actorKind: 'agent' },
    source: 'runs',
    action: 'runs.complete',
    eventType: 'outcome',
    summary: 'Recent outcome stays intact',
    statedRationale: 'Recent rationale',
    result: 'succeeded',
    evidenceRefs: [{ kind: 'pr', id: 'pr-99' }],
    payload: { detail: 'recent payload' },
  })

  // Advance to 400 days after oldEvent (100 days after freshEvent).
  advanceDays(100)
  const sweep = store.applyRetentionSweep('atlas', nowIso())
  assert.equal(sweep.tombstonedCount, 1)
  assert.equal(sweep.verifiedAfterSweep, true)

  const tombstoned = store.getEvent('atlas', oldEvent.id)
  assert.equal(tombstoned.isTombstoned, true)
  assert.equal(tombstoned.tombstonedAt, nowIso())
  assert.equal(tombstoned.payload, null)
  assert.equal(tombstoned.statedRationale, null)
  assert.deepEqual(tombstoned.evidenceRefs, [])
  assert.equal(tombstoned.gap?.code, 'retention_tombstone')
  assert.match(tombstoned.summary, /tombstoned/i)
  // Chain metadata preserved identically.
  assert.equal(tombstoned.sequence, oldEvent.sequence)
  assert.equal(tombstoned.prevHash, oldEvent.prevHash)
  assert.equal(tombstoned.eventHash, oldEvent.eventHash)
  assert.equal(tombstoned.action, oldEvent.action)

  // Recent event untouched.
  const intact = store.getEvent('atlas', freshEvent.id)
  assert.deepEqual(intact, freshEvent)

  // Filtering out tombstoned works.
  assert.equal(
    store.listEvents({ projectId: 'atlas', includeTombstoned: false }).length,
    1,
  )
  assert.equal(store.listEvents({ projectId: 'atlas' }).length, 2)

  // Chain verification passes with accurate tombstoned count.
  const check = store.verifyChain('atlas')
  assert.equal(check.valid, true)
  assert.equal(check.tombstonedCount, 1)

  const updatedPolicy = store.getRetentionPolicy('atlas')
  assert.equal(updatedPolicy.tombstonedEventCount, 1)
  assert.equal(updatedPolicy.lastPrunedAt, nowIso())

  // Tampering by un-setting is_tombstoned back to 0 is caught!
  db.prepare('UPDATE ledger_events SET is_tombstoned = 0 WHERE id = ?').run(oldEvent.id)
  const afterUnset = store.verifyChain('atlas')
  assert.equal(afterUnset.valid, false)
  assert.equal(afterUnset.brokenAtSequence, 1)
})

test('viewer_grants stores only SHA-256 token hashes, enforces project scope, expiry, and immediate revocation', () => {
  const { db, store, advanceDays, nowIso } = setup()
  const plaintext = 'whv_live_secret_token_example_1234567890'
  const tokenHash = hashViewerToken(plaintext)
  assert.equal(
    tokenHash,
    createHash('sha256').update(plaintext, 'utf8').digest('hex'),
  )

  const grant = store.insertViewerGrant({
    projectId: 'atlas',
    label: 'External auditor Q4',
    tokenHash,
    tokenPrefix: plaintext.slice(0, 8),
    scopes: ['timeline:read', 'audit:read'],
    issuedBy: 'owner',
    expiresAt: new Date(BASE_TIME + 7 * 86_400_000).toISOString(),
    idempotencyKey: 'grant-idem-1',
  })

  // Plaintext token and hash must never be exposed in public grant object.
  assert.ok(!('tokenHash' in grant))
  assert.ok(!('token_hash' in grant))
  assert.ok(!JSON.stringify(grant).includes(plaintext))

  // Plaintext token must never exist in SQLite row.
  const rawRow = db
    .prepare('SELECT * FROM viewer_grants WHERE id = ?')
    .get(grant.id)
  assert.equal(rawRow.token_hash, tokenHash)
  assert.ok(!JSON.stringify(rawRow).includes(plaintext))

  // Idempotent insert returns same grant.
  const dup = store.insertViewerGrant({
    projectId: 'atlas',
    label: 'Duplicate ignored',
    tokenHash: 'a'.repeat(64),
    tokenPrefix: 'whv_dup_',
    scopes: ['timeline:read'],
    issuedBy: 'owner',
    idempotencyKey: 'grant-idem-1',
  })
  assert.equal(dup.id, grant.id)

  // Scoped lookup succeeds for atlas, returns null for beacon.
  const foundAtlas = store.findViewerGrantByToken(plaintext, 'atlas', nowIso())
  assert.equal(foundAtlas?.id, grant.id)
  assert.equal(foundAtlas?.status, 'active')
  assert.equal(store.findViewerGrantByToken(plaintext, 'beacon', nowIso()), null)

  store.touchViewerGrantLastUsed(grant.id, nowIso())
  assert.equal(store.getViewerGrant('atlas', grant.id)?.lastUsedAt, nowIso())

  // Expiry status computed automatically.
  const futureIso = new Date(BASE_TIME + 8 * 86_400_000).toISOString()
  assert.equal(
    store.findViewerGrantByToken(plaintext, 'atlas', futureIso)?.status,
    'expired',
  )

  // Cross-project revoke fails safely.
  assert.equal(
    store.revokeViewerGrant({
      projectId: 'beacon',
      grantId: grant.id,
      revokedBy: 'owner',
      reason: 'Wrong project',
    }),
    null,
  )

  // Immediate revocation takes effect.
  advanceDays(1)
  const revoked = store.revokeViewerGrant({
    projectId: 'atlas',
    grantId: grant.id,
    revokedBy: 'owner',
    reason: 'Audit window closed',
    revokedAt: nowIso(),
  })
  assert.equal(revoked.status, 'revoked')
  assert.equal(revoked.revokedAt, nowIso())
  assert.equal(revoked.revokeReason, 'Audit window closed')

  assert.equal(
    store.findViewerGrantByToken(plaintext, 'atlas', nowIso())?.status,
    'revoked',
  )

  // Rejects non-SHA-256 token hashes.
  assert.throws(() =>
    store.insertViewerGrant({
      projectId: 'atlas',
      label: 'Bad hash',
      tokenHash: 'plaintext-token',
      tokenPrefix: 'plain',
      scopes: ['timeline:read'],
      issuedBy: 'owner',
    }),
  )
})

test('evaluation rubrics, agent evaluations, disputes, and append-only corrections persist accurately', () => {
  const { store } = setup()
  const dims = makeDefaultDimensions()

  // Weight sum !== 100 rejected.
  const badDims = dims.map((d, i) => (i === 0 ? { ...d, weight: 30 } : d))
  assert.throws(
    () =>
      store.createRubric({
        projectId: 'atlas',
        role: 'backend',
        version: 1,
        dimensions: badDims,
        minEvidenceWeightPercent: 60,
        requireVerifiedOutcome: true,
        createdBy: 'owner',
      }),
    /sum to 100/i,
  )

  // Draft creation.
  const r1 = store.createRubric({
    projectId: 'atlas',
    role: 'backend',
    version: 1,
    dimensions: dims,
    minEvidenceWeightPercent: 60,
    requireVerifiedOutcome: true,
    createdBy: 'owner',
  })
  assert.equal(r1.status, 'draft')
  assert.equal(r1.approvedBy, null)

  // Draft can be updated before publishing.
  const r1Updated = store.updateDraftRubric({
    projectId: 'atlas',
    rubricId: r1.id,
    minEvidenceWeightPercent: 65,
  })
  assert.equal(r1Updated.minEvidenceWeightPercent, 65)

  // Publish v1.
  const pub1 = store.publishRubric({
    projectId: 'atlas',
    rubricId: r1.id,
    approvedBy: 'owner',
    ledgerEventId: 'evt-pub-1',
  })
  assert.equal(pub1.status, 'published')
  assert.equal(pub1.approvedBy, 'owner')
  assert.equal(pub1.ledgerEventId, 'evt-pub-1')

  // Published rubrics are immutable.
  assert.throws(
    () =>
      store.updateDraftRubric({
        projectId: 'atlas',
        rubricId: r1.id,
        minEvidenceWeightPercent: 50,
      }),
    /cannot be mutated/i,
  )

  // Publishing v2 supersedes v1.
  const r2 = store.createRubric({
    projectId: 'atlas',
    role: 'backend',
    version: 2,
    dimensions: dims,
    minEvidenceWeightPercent: 60,
    requireVerifiedOutcome: true,
    createdBy: 'owner',
  })
  const pub2 = store.publishRubric({
    projectId: 'atlas',
    rubricId: r2.id,
    approvedBy: 'owner',
  })
  assert.equal(pub2.status, 'published')
  assert.equal(store.getRubric('atlas', r1.id)?.status, 'superseded')

  // Evaluation invariants enforced.
  assert.throws(() =>
    store.insertEvaluation({
      projectId: 'atlas',
      agentProfileId: 'theo',
      agentDisplayName: 'Theo',
      role: 'backend',
      rubricId: pub2.id,
      rubricVersion: 2,
      periodStart: '2026-12-01T00:00:00Z',
      periodEnd: '2026-12-23T00:00:00Z',
      status: 'scored',
      outcomeVerification: 'verified',
      evidenceCoveragePercent: 90,
      minRequiredCoveragePercent: 60,
      excludedDimensions: [],
      rawWeightedTotal: 80,
      normalizedTotalScore: 88.9,
      scoreWithheldReason: null,
      dimensions: [],
      criticalIncidents: [],
      scoringMode: 'deterministic',
      autoPermissionGrant: true,
    }),
  )

  const evalRec = store.insertEvaluation({
    projectId: 'atlas',
    agentProfileId: 'theo',
    agentDisplayName: 'Theo',
    bindingId: 'bind-theo',
    role: 'backend',
    rubricId: pub2.id,
    rubricVersion: 2,
    periodStart: '2026-12-01T00:00:00Z',
    periodEnd: '2026-12-23T00:00:00Z',
    status: 'scored',
    outcomeVerification: 'verified',
    evidenceCoveragePercent: 90,
    minRequiredCoveragePercent: 60,
    excludedDimensions: [
      { key: 'efficiency', baseWeight: 10, reason: 'Bob Shell unreported tokens' },
    ],
    rawWeightedTotal: 80.1,
    normalizedTotalScore: 89,
    scoreWithheldReason: null,
    dimensions: [
      {
        key: 'task_success',
        label: 'Task success',
        baseWeight: 25,
        normalizedWeight: 27.78,
        status: 'scored',
        rawScore: 90,
        weightedScore: 25,
        exclusionReason: null,
        evidenceRefs: [{ kind: 'pr', id: 'pr-42' }],
        notes: null,
      },
    ],
    criticalIncidents: [
      {
        incidentId: 'inc-1',
        ledgerEventId: 'evt-inc-1',
        severity: 'critical',
        title: 'Blocked secret write',
        summary: 'Attempted write containing sk-1234567890abcdefghijklmnop',
        occurredAt: '2026-12-22T12:00:00Z',
        resolved: false,
      },
    ],
    scoringMode: 'deterministic',
    idempotencyKey: 'eval-idem-1',
  })

  // Secret inside critical incident summary was redacted!
  assert.ok(!evalRec.criticalIncidents[0].summary.includes('sk-1234567890'))
  assert.equal(evalRec.autoPermissionGrant, false)
  assert.equal(evalRec.autoReviewerPromotion, false)
  assert.equal(evalRec.autoPersonalityRewrite, false)
  assert.equal(evalRec.visibility, 'owner_only')

  // Idempotent insert replay.
  const evalDup = store.insertEvaluation({
    projectId: 'atlas',
    agentProfileId: 'theo',
    agentDisplayName: 'Theo',
    role: 'backend',
    rubricId: pub2.id,
    rubricVersion: 2,
    periodStart: '2026-12-01T00:00:00Z',
    periodEnd: '2026-12-23T00:00:00Z',
    status: 'scored',
    outcomeVerification: 'verified',
    evidenceCoveragePercent: 90,
    minRequiredCoveragePercent: 60,
    excludedDimensions: [],
    rawWeightedTotal: 10,
    normalizedTotalScore: 10,
    scoreWithheldReason: null,
    dimensions: [],
    criticalIncidents: [],
    scoringMode: 'deterministic',
    idempotencyKey: 'eval-idem-1',
  })
  assert.equal(evalDup.id, evalRec.id)

  // Dispute appends cleanly.
  store.appendEvaluationDispute('atlas', evalRec.id, {
    id: 'disp-1',
    evaluationId: evalRec.id,
    projectId: 'atlas',
    raisedBy: { actorId: 'owner', actorKind: 'owner' },
    reason: 'Recheck quality score.',
    contestedDimensions: ['quality'],
    evidenceRefs: [],
    status: 'open',
    createdAt: '2026-12-23T03:00:00Z',
    resolvedAt: null,
    resolvedBy: null,
    resolutionNote: null,
  })

  // Correction is append-only and leaves original evaluation scores untouched!
  const ecor = store.appendEvaluationCorrection({
    evaluationId: evalRec.id,
    projectId: 'atlas',
    idempotencyKey: 'ecor-1',
    previousTotalScore: 89,
    correctedTotalScore: 91,
    previousStatus: 'scored',
    correctedStatus: 'corrected',
    changedDimensions: [
      {
        key: 'task_success',
        previousRawScore: 90,
        correctedRawScore: 95,
        previousStatus: 'scored',
        correctedStatus: 'scored',
      },
    ],
    reason: 'Re-evaluated verified test evidence.',
    actor: { actorId: 'owner', actorKind: 'owner' },
    evidenceRefs: [{ kind: 'test_report', id: 'tr-42' }],
  })

  // Cross-project evaluation correction rejected.
  assert.throws(() =>
    store.appendEvaluationCorrection({
      evaluationId: evalRec.id,
      projectId: 'beacon',
      idempotencyKey: 'ecor-cross',
      previousTotalScore: 89,
      correctedTotalScore: 50,
      previousStatus: 'scored',
      correctedStatus: 'corrected',
      changedDimensions: [],
      reason: 'Cross project',
      actor: { actorId: 'owner', actorKind: 'owner' },
    }),
  )

  const fetched = store.getEvaluation('atlas', evalRec.id)
  assert.equal(fetched.rawWeightedTotal, 80.1)
  assert.equal(fetched.normalizedTotalScore, 89)
  assert.equal(fetched.status, 'scored')
  assert.equal(fetched.disputes.length, 1)
  assert.equal(fetched.corrections.length, 1)
  assert.equal(fetched.corrections[0].id, ecor.id)
  assert.equal(fetched.corrections[0].correctedTotalScore, 91)

  // Cross-project read returns null/empty.
  assert.equal(store.getEvaluation('beacon', evalRec.id), null)
  assert.equal(store.listEvaluations('beacon').length, 0)
  assert.equal(store.listRubrics('beacon').length, 0)
})

test('strict redaction strips secrets, raw prompts, private reasoning, and private notes while preserving metrics', () => {
  const { store, db } = setup()
  const fakeOpenAiKey = 'sk-proj-1234567890abcdefghijklmnop'
  const fakeGithubToken = 'ghp_1234567890abcdefghijklmnopqrstuv'
  const fakeViewerToken = 'whv_1234567890abcdefghijklmnop'

  const event = store.appendEvent({
    projectId: 'atlas',
    idempotencyKey: 'redact-1',
    actor: { actorId: 'theo', actorKind: 'agent' },
    source: 'memory',
    action: 'memory.write',
    eventType: 'memory_change',
    summary: `Blocked write carrying ${fakeOpenAiKey}`,
    statedRationale: `User passed Bearer ${fakeGithubToken} and password=supersecretvalue`,
    result: 'blocked',
    evidenceRefs: [{ kind: 'note', id: 'n-1', label: `token ${fakeViewerToken}` }],
    payload: {
      recordId: 'mem-1',
      tokensUsed: 1250,
      tokenCap: 50000,
      rawPrompt: 'SECRET SYSTEM PROMPT TEXT',
      privateReasoning: 'INTERNAL CHAIN OF THOUGHT',
      privateNotes: 'CONFIDENTIAL OWNER NOTE',
      apiKey: 'another-secret-value',
      nested: {
        secret: 'nested-secret',
        safeField: 'kept',
      },
    },
  })

  // Sensitive keys stripped from payload.
  assert.equal(event.payload.recordId, 'mem-1')
  assert.equal(event.payload.tokensUsed, 1250)
  assert.equal(event.payload.tokenCap, 50000)
  assert.equal(event.payload.nested.safeField, 'kept')
  assert.ok(!('rawPrompt' in event.payload))
  assert.ok(!('privateReasoning' in event.payload))
  assert.ok(!('privateNotes' in event.payload))
  assert.ok(!('apiKey' in event.payload))
  assert.ok(!('secret' in event.payload.nested))

  // Secret patterns scrubbed from strings.
  const rawDbRow = db
    .prepare('SELECT * FROM ledger_events WHERE id = ?')
    .get(event.id)
  const serialized = JSON.stringify(rawDbRow)
  assert.ok(!serialized.includes(fakeOpenAiKey))
  assert.ok(!serialized.includes(fakeGithubToken))
  assert.ok(!serialized.includes(fakeViewerToken))
  assert.ok(!serialized.includes('supersecretvalue'))
  assert.ok(!serialized.includes('SECRET SYSTEM PROMPT TEXT'))
  assert.ok(!serialized.includes('INTERNAL CHAIN OF THOUGHT'))
  assert.ok(!serialized.includes('CONFIDENTIAL OWNER NOTE'))
  assert.ok(!serialized.includes('another-secret-value'))
  assert.ok(!serialized.includes('nested-secret'))

  assert.equal(event.gap?.code, 'redacted_secret')
  assert.ok(event.redactedFields.includes('payload.rawPrompt'))
  assert.ok(event.redactedFields.includes('payload.privateReasoning'))
  assert.ok(event.redactedFields.includes('payload.privateNotes'))
  assert.ok(event.redactedFields.includes('payload.apiKey'))
  assert.ok(event.redactedFields.includes('payload.nested.secret'))
  assert.ok(event.redactedFields.includes('summary'))
  assert.ok(event.redactedFields.includes('statedRationale'))

  // Chain verification passes on redacted event.
  assert.equal(store.verifyChain('atlas').valid, true)
})

test('listEvents supports filtering by search, source, eventType, result, actorKind, correlationId, highRiskOnly, time range, afterSequence, and limit', () => {
  const { store } = setup()
  store.appendEvent({
    projectId: 'atlas',
    idempotencyKey: 'f-1',
    timestamp: '2026-12-20T00:00:00Z',
    actor: { actorId: 'theo', actorKind: 'agent', displayName: 'Theo' },
    correlationId: 'corr-a',
    source: 'runs',
    action: 'runs.start',
    eventType: 'assignment',
    summary: 'Alpha start',
    result: 'succeeded',
    highRisk: false,
  })
  store.appendEvent({
    projectId: 'atlas',
    idempotencyKey: 'f-2',
    timestamp: '2026-12-21T00:00:00Z',
    actor: { actorId: 'owner', actorKind: 'owner', displayName: 'Owner' },
    correlationId: 'corr-a',
    source: 'inbox',
    action: 'inbox.block',
    eventType: 'human_intervention',
    summary: 'Beta blocked merge',
    result: 'blocked',
    highRisk: true,
  })
  store.appendEvent({
    projectId: 'atlas',
    idempotencyKey: 'f-3',
    timestamp: '2026-12-22T00:00:00Z',
    actor: { actorId: 'maya', actorKind: 'agent', displayName: 'Maya' },
    correlationId: 'corr-b',
    source: 'delivery',
    action: 'delivery.merge',
    eventType: 'release',
    summary: 'Gamma released',
    result: 'succeeded',
    highRisk: true,
  })

  assert.equal(store.listEvents({ projectId: 'atlas', search: 'blocked' }).length, 1)
  assert.equal(store.listEvents({ projectId: 'atlas', source: 'delivery' }).length, 1)
  assert.equal(store.listEvents({ projectId: 'atlas', eventType: 'assignment' }).length, 1)
  assert.equal(store.listEvents({ projectId: 'atlas', result: 'blocked' }).length, 1)
  assert.equal(store.listEvents({ projectId: 'atlas', actorKind: 'owner' }).length, 1)
  assert.equal(store.listEvents({ projectId: 'atlas', correlationId: 'corr-a' }).length, 2)
  assert.equal(store.listEvents({ projectId: 'atlas', highRiskOnly: true }).length, 2)
  assert.equal(
    store.listEvents({
      projectId: 'atlas',
      from: '2026-12-21T00:00:00Z',
      to: '2026-12-21T23:59:59Z',
    }).length,
    1,
  )
  assert.equal(store.listEvents({ projectId: 'atlas', afterSequence: 1 }).length, 2)
  assert.equal(store.listEvents({ projectId: 'atlas', limit: 2 }).length, 2)
  assert.equal(store.listEvents({ projectId: 'other-project' }).length, 0)
})
