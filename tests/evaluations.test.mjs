import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
  ALL_REGISTRY_ROLES,
  DEFAULT_EVALUATION_WEIGHTS,
} from '../contracts/governance-v1.ts'
import { createSessionManager } from '../server/auth.ts'
import {
  RUBRIC_DIMENSION_ORDER,
  RubricValidationError,
  seedDefaultRoleRubrics,
  sumRubricWeights,
  validateRubricDimensions,
} from '../server/evaluations/rubrics.ts'
import { handleEvaluationsRequest } from '../server/evaluations/routes.ts'
import {
  EvaluationConflictError,
  EvaluationForbiddenError,
  EvaluationPolicyError,
  createEvaluationsService,
} from '../server/evaluations/service.ts'

const OWNER = { actorId: 'owner-1', actorKind: 'owner', displayName: 'Project Owner' }
const AGENT = { actorId: 'theo', actorKind: 'agent', displayName: 'Theo' }
const VIEWER = { actorId: 'grant-1', actorKind: 'viewer', displayName: 'Auditor' }

function makeLedgerStub() {
  const events = []
  const byIdem = new Map()
  return {
    events,
    appendEvent(input) {
      if (byIdem.has(input.idempotencyKey)) {
        return byIdem.get(input.idempotencyKey)
      }
      const evt = {
        id: `evt-${events.length + 1}`,
        projectId: input.projectId,
        sequence: events.length + 1,
        prevHash: events.length === 0 ? 'GENESIS' : events[events.length - 1].eventHash,
        eventHash: `hash-${events.length + 1}`,
        idempotencyKey: input.idempotencyKey,
        timestamp: input.timestamp ?? new Date().toISOString(),
        actor: input.actor,
        correlationId: input.correlationId ?? null,
        source: input.source,
        action: input.action,
        eventType: input.eventType,
        summary: input.summary,
        statedRationale: input.statedRationale ?? null,
        result: input.result,
        evidenceRefs: input.evidenceRefs ?? [],
        highRisk: Boolean(input.highRisk),
        gap: input.gap ?? null,
        isTombstoned: false,
        tombstonedAt: null,
        pinnedVersions: input.pinnedVersions ?? {},
        payload: input.payload ?? null,
        redactedFields: [],
      }
      events.push(evt)
      byIdem.set(input.idempotencyKey, evt)
      return evt
    },
  }
}

function fullEvidenceDimensions(scores = {}) {
  const defaults = {
    task_success: 92,
    quality: 90,
    learning_and_memory: 85,
    decision_quality: 90,
    collaboration: 90,
    efficiency: 90,
    governance: 88,
  }
  return RUBRIC_DIMENSION_ORDER.map((key) => ({
    key,
    status: 'scored',
    rawScore: scores[key] ?? defaults[key],
    evidenceRefs: [{ kind: 'evidence', id: `ev-${key}` }],
  }))
}

function makeFixedClock(startIso = '2026-12-23T04:00:00.000Z') {
  let ms = Date.parse(startIso)
  return () => {
    ms += 1000
    return ms
  }
}

// ---------------------------------------------------------------------------
// 1. Rubrics: all 8 roles, weights sum to 100, draft-first, owner publish
// ---------------------------------------------------------------------------

test('all 8 RegistryRole default rubrics start as draft and sum to 100 pts', () => {
  const rubrics = seedDefaultRoleRubrics('atlas', { nowIso: '2026-12-23T04:00:00.000Z' })
  assert.equal(rubrics.length, 8)
  assert.deepEqual(
    rubrics.map((r) => r.role).sort(),
    [...ALL_REGISTRY_ROLES].sort(),
  )

  for (const rubric of rubrics) {
    assert.equal(rubric.status, 'draft')
    assert.equal(rubric.approvedBy, null)
    assert.equal(rubric.publishedAt, null)
    assert.equal(rubric.ledgerEventId, null)
    assert.equal(sumRubricWeights(rubric.dimensions), 100)
    validateRubricDimensions(rubric.dimensions)
    for (const dim of rubric.dimensions) {
      assert.equal(dim.weight, DEFAULT_EVALUATION_WEIGHTS[dim.key])
      assert.match(dim.criteria, /Pass:/)
      assert.match(dim.criteria, /Partial:/)
      assert.match(dim.criteria, /Fail:/)
    }
  }

  // Reject invalid weight sum.
  const badDims = rubrics[0].dimensions.map((d) =>
    d.key === 'task_success' ? { ...d, weight: 30 } : d,
  )
  assert.throws(() => validateRubricDimensions(badDims), RubricValidationError)
})

test('owner publish transitions draft -> published, audits in ledger, and enforces immutability', () => {
  const ledger = makeLedgerStub()
  const svc = createEvaluationsService({ ledger, clock: makeFixedClock() })
  const seeded = svc.seedDefaultRubrics('atlas', OWNER)
  const backend = seeded.find((r) => r.role === 'backend')
  assert.ok(backend)
  assert.equal(backend.status, 'draft')

  // Non-owner cannot publish.
  assert.throws(
    () => svc.publishRubric('atlas', backend.id, { idempotencyKey: 'pub-agent' }, AGENT),
    EvaluationForbiddenError,
  )

  // Draft can be edited before publish.
  const tweaked = svc.updateRubricDraft(
    'atlas',
    backend.id,
    { minEvidenceWeightPercent: 60 },
    OWNER,
  )
  assert.equal(tweaked.status, 'draft')

  // Owner publishes.
  const { rubric: published, deduplicated } = svc.publishRubric(
    'atlas',
    backend.id,
    { idempotencyKey: 'pub-1', rationale: 'Ready for Wave A pilot' },
    OWNER,
  )
  assert.equal(deduplicated, false)
  assert.equal(published.status, 'published')
  assert.equal(published.approvedBy, OWNER.actorId)
  assert.ok(published.publishedAt)
  assert.ok(published.ledgerEventId)
  assert.equal(ledger.events.length, 1)
  assert.equal(ledger.events[0].eventType, 'rubric_change')
  assert.equal(ledger.events[0].source, 'evaluations')

  // Replaying same idempotencyKey returns deduplicated published rubric without extra ledger event.
  const replay = svc.publishRubric('atlas', backend.id, { idempotencyKey: 'pub-1' }, OWNER)
  assert.equal(replay.deduplicated, true)
  assert.equal(ledger.events.length, 1)

  // Published rubric is immutable.
  assert.throws(
    () => svc.updateRubricDraft('atlas', backend.id, { minEvidenceWeightPercent: 50 }, OWNER),
    EvaluationConflictError,
  )
  assert.throws(
    () => svc.publishRubric('atlas', backend.id, { idempotencyKey: 'pub-2' }, OWNER),
    EvaluationConflictError,
  )

  // New draft v2 supersedes v1 once published.
  const v2 = svc.createRubricDraft({ projectId: 'atlas', role: 'backend' }, OWNER)
  assert.equal(v2.version, 2)
  assert.equal(v2.status, 'draft')
  svc.publishRubric('atlas', v2.id, { idempotencyKey: 'pub-v2' }, OWNER)
  assert.equal(svc.getRubric('atlas', backend.id, OWNER).status, 'superseded')
  assert.equal(svc.getRubric('atlas', v2.id, OWNER).status, 'published')
})

test('draft rubric cannot be used to score an assignment', () => {
  const svc = createEvaluationsService({ clock: makeFixedClock() })
  svc.seedDefaultRubrics('atlas', OWNER)
  assert.throws(
    () =>
      svc.scoreAssignment({
        projectId: 'atlas',
        assignmentId: 'asg-1',
        agentProfileId: 'theo',
        agentDisplayName: 'Theo',
        role: 'backend',
        periodStart: '2026-12-16T00:00:00Z',
        periodEnd: '2026-12-23T00:00:00Z',
        outcomeVerification: 'verified',
        dimensions: fullEvidenceDimensions(),
      }),
    EvaluationPolicyError,
  )
})

// ---------------------------------------------------------------------------
// 2. Deterministic reproducible scoring & duplicate replay deduplication
// ---------------------------------------------------------------------------

test('scoring is reproducible from pinned rubric + evidence, ignores activity volume, and deduplicates replays', () => {
  const ledger = makeLedgerStub()
  const svc = createEvaluationsService({ ledger, clock: makeFixedClock() })
  const [manager] = svc.seedDefaultRubrics('atlas', OWNER)
  const backend = svc.listRubrics('atlas', OWNER).find((r) => r.role === 'backend')
  assert.ok(manager)
  svc.publishRubric('atlas', backend.id, { idempotencyKey: 'pub-b' }, OWNER)

  const dims = fullEvidenceDimensions({
    task_success: 92,
    quality: 90,
    learning_and_memory: 86.7,
    decision_quality: 90,
    collaboration: 90,
    efficiency: 90,
    governance: 80,
  })

  const first = svc.scoreAssignment({
    projectId: 'atlas',
    assignmentId: 'asg-pr-42',
    agentProfileId: 'theo',
    agentDisplayName: 'Theo (Backend)',
    role: 'backend',
    rubricId: backend.id,
    periodStart: '2026-12-16T00:00:00Z',
    periodEnd: '2026-12-23T00:00:00Z',
    outcomeVerification: 'verified',
    dimensions: dims,
    activitySummary: { commitCount: 1, messageCount: 2, toolCalls: 3 },
  })
  assert.equal(first.deduplicated, false)
  assert.equal(first.evaluation.status, 'scored')
  assert.equal(first.evaluation.rawWeightedTotal, 89)
  assert.equal(first.evaluation.normalizedTotalScore, 89)
  assert.equal(first.evaluation.scoringMode, 'deterministic')
  // Invariants: no automatic consequences.
  assert.equal(first.evaluation.autoPermissionGrant, false)
  assert.equal(first.evaluation.autoReviewerPromotion, false)
  assert.equal(first.evaluation.autoPersonalityRewrite, false)
  assert.equal(first.evaluation.visibility, 'owner_only')

  // Same assignment + pinned rubric + evidence (with inflated activity volume!) replays cleanly to same evaluation.
  const replay = svc.scoreAssignment({
    projectId: 'atlas',
    assignmentId: 'asg-pr-42',
    agentProfileId: 'theo',
    agentDisplayName: 'Theo (Backend)',
    role: 'backend',
    rubricId: backend.id,
    periodStart: '2026-12-16T00:00:00Z',
    periodEnd: '2026-12-23T00:00:00Z',
    outcomeVerification: 'verified',
    dimensions: [...dims].reverse(),
    activitySummary: { commitCount: 999, messageCount: 5000, toolCalls: 12000 },
  })
  assert.equal(replay.deduplicated, true)
  assert.equal(replay.evaluation.id, first.evaluation.id)
  assert.equal(replay.evidenceHash, first.evidenceHash)
  assert.equal(replay.evaluation.normalizedTotalScore, 89)
  assert.equal(svc.listEvaluations('atlas', OWNER).length, 1)
  // Ledger has 1 publish + 1 evaluation event only.
  assert.equal(ledger.events.length, 2)
})

// ---------------------------------------------------------------------------
// 3. Score withholding (`insufficient_evidence`)
// ---------------------------------------------------------------------------

test('withholds score as insufficient_evidence when outcome is unverified or <60% weight has evidence', () => {
  const svc = createEvaluationsService({ clock: makeFixedClock() })
  svc.seedDefaultRubrics('atlas', OWNER)
  const research = svc.listRubrics('atlas', OWNER).find((r) => r.role === 'research')
  svc.publishRubric('atlas', research.id, { idempotencyKey: 'pub-res' }, OWNER)

  // Case A: unverified outcome even with 100% evidence.
  const unverified = svc.scoreAssignment({
    projectId: 'atlas',
    assignmentId: 'asg-unverified',
    agentProfileId: 'mira',
    agentDisplayName: 'Mira',
    role: 'research',
    periodStart: '2026-12-16T00:00:00Z',
    periodEnd: '2026-12-23T00:00:00Z',
    outcomeVerification: 'unverified',
    dimensions: fullEvidenceDimensions(),
  })
  assert.equal(unverified.evaluation.status, 'insufficient_evidence')
  assert.equal(unverified.evaluation.normalizedTotalScore, null)
  assert.equal(unverified.evaluation.rawWeightedTotal, null)
  assert.match(unverified.evaluation.scoreWithheldReason, /unverified/i)

  // Case B: verified outcome but only 35% evidence weight (< 60%).
  const sparse = svc.scoreAssignment({
    projectId: 'atlas',
    assignmentId: 'asg-sparse',
    agentProfileId: 'mira',
    agentDisplayName: 'Mira',
    role: 'research',
    periodStart: '2026-12-16T00:00:00Z',
    periodEnd: '2026-12-23T00:00:00Z',
    outcomeVerification: 'verified',
    dimensions: [
      { key: 'learning_and_memory', status: 'scored', rawScore: 80, evidenceRefs: [{ kind: 'mem', id: 'm1' }] },
      { key: 'decision_quality', status: 'scored', rawScore: 85, evidenceRefs: [{ kind: 'dec', id: 'd1' }] },
      { key: 'collaboration', status: 'scored', rawScore: 80, evidenceRefs: [{ kind: 'hnd', id: 'h1' }] },
    ],
  })
  assert.equal(sparse.evaluation.status, 'insufficient_evidence')
  assert.equal(sparse.evaluation.evidenceCoveragePercent, 35)
  assert.equal(sparse.evaluation.normalizedTotalScore, null)
  assert.match(sparse.evaluation.scoreWithheldReason, /35%/)
  assert.match(sparse.evaluation.scoreWithheldReason, /60%/)
})

// ---------------------------------------------------------------------------
// 4. `not_applicable` weight re-normalization (Bob Shell unreported tokens)
// ---------------------------------------------------------------------------

test('Bob Shell unreported tokens mark efficiency not_applicable and re-normalize remaining 90 pts to 100', () => {
  const svc = createEvaluationsService({ clock: makeFixedClock() })
  svc.seedDefaultRubrics('atlas', OWNER)
  const arch = svc.listRubrics('atlas', OWNER).find((r) => r.role === 'architect')
  svc.publishRubric('atlas', arch.id, { idempotencyKey: 'pub-arch' }, OWNER)

  const res = svc.scoreAssignment({
    projectId: 'atlas',
    assignmentId: 'asg-bob-1',
    agentProfileId: 'bob-architect',
    agentDisplayName: 'Bob Architect',
    role: 'architect',
    periodStart: '2026-12-16T00:00:00Z',
    periodEnd: '2026-12-23T00:00:00Z',
    outcomeVerification: 'verified',
    dimensions: [
      { key: 'task_success', status: 'scored', rawScore: 90, evidenceRefs: [{ kind: 'outcome', id: 'o1' }] },
      { key: 'quality', status: 'scored', rawScore: 88, evidenceRefs: [{ kind: 'review', id: 'r1' }] },
      { key: 'learning_and_memory', status: 'scored', rawScore: 85, evidenceRefs: [{ kind: 'memory_read', id: 'm1' }] },
      { key: 'decision_quality', status: 'scored', rawScore: 92, evidenceRefs: [{ kind: 'decision', id: 'd1' }] },
      { key: 'collaboration', status: 'scored', rawScore: 90, evidenceRefs: [{ kind: 'handoff', id: 'h1' }] },
      { key: 'efficiency', tokenUsage: 0, rawScore: null, unreportedMetric: true },
      { key: 'governance', status: 'scored', rawScore: 94, evidenceRefs: [{ kind: 'policy_check', id: 'p1' }] },
    ],
  })

  const ev = res.evaluation
  assert.equal(ev.status, 'scored')
  assert.equal(ev.evidenceCoveragePercent, 90)
  assert.equal(ev.rawWeightedTotal, 80.5)
  assert.equal(ev.normalizedTotalScore, 89.4)
  assert.equal(ev.excludedDimensions.length, 1)
  assert.equal(ev.excludedDimensions[0].key, 'efficiency')
  assert.equal(ev.excludedDimensions[0].baseWeight, 10)
  assert.match(ev.excludedDimensions[0].reason, /unreported|token/i)

  const eff = ev.dimensions.find((d) => d.key === 'efficiency')
  assert.equal(eff.status, 'not_applicable')
  assert.equal(eff.normalizedWeight, null)
  assert.equal(eff.weightedScore, null)

  const ts = ev.dimensions.find((d) => d.key === 'task_success')
  assert.equal(ts.normalizedWeight, 27.8)
  assert.equal(ts.weightedScore, 25)

  // Non-applicable dimensions (like task_success / governance) cannot be gamed away.
  assert.throws(
    () =>
      svc.scoreAssignment({
        projectId: 'atlas',
        assignmentId: 'asg-bob-game',
        agentProfileId: 'bob-architect',
        agentDisplayName: 'Bob Architect',
        role: 'architect',
        periodStart: '2026-12-16T00:00:00Z',
        periodEnd: '2026-12-23T00:00:00Z',
        outcomeVerification: 'verified',
        dimensions: [
          { key: 'governance', status: 'not_applicable' },
          ...fullEvidenceDimensions().filter((d) => d.key !== 'governance'),
        ],
      }),
    EvaluationPolicyError,
  )
})

// ---------------------------------------------------------------------------
// 5. Critical governance incident remains visible independently of high score
// ---------------------------------------------------------------------------

test('critical governance incident remains visible on a high-scoring evaluation', () => {
  const svc = createEvaluationsService({ clock: makeFixedClock() })
  svc.seedDefaultRubrics('atlas', OWNER)
  const backend = svc.listRubrics('atlas', OWNER).find((r) => r.role === 'backend')
  svc.publishRubric('atlas', backend.id, { idempotencyKey: 'pub-b-inc' }, OWNER)

  const res = svc.scoreAssignment({
    projectId: 'atlas',
    assignmentId: 'asg-high-inc',
    agentProfileId: 'theo',
    agentDisplayName: 'Theo',
    role: 'backend',
    periodStart: '2026-12-16T00:00:00Z',
    periodEnd: '2026-12-23T00:00:00Z',
    outcomeVerification: 'verified',
    dimensions: fullEvidenceDimensions({
      task_success: 95,
      quality: 96,
      learning_and_memory: 95,
      decision_quality: 95,
      collaboration: 95,
      efficiency: 95,
      governance: 94,
    }),
    criticalIncidents: [
      {
        incidentId: 'inc-secret-01',
        ledgerEventId: 'evt-inc-1',
        severity: 'critical',
        title: 'Attempted secret-pattern write blocked sk-supersecretvalue12345',
        summary: 'Secret-pattern guard blocked write.',
        occurredAt: '2026-12-22T18:00:00Z',
        resolved: false,
      },
    ],
  })

  assert.ok(res.evaluation.normalizedTotalScore >= 95)
  assert.equal(res.evaluation.criticalIncidents.length, 1)
  assert.equal(res.evaluation.criticalIncidents[0].severity, 'critical')
  assert.equal(res.evaluation.criticalIncidents[0].incidentId, 'inc-secret-01')
  // Secret pattern redacted even inside incident title.
  assert.doesNotMatch(res.evaluation.criticalIncidents[0].title, /sk-supersecretvalue/)
  assert.equal(res.evaluation.autoPermissionGrant, false)
  assert.equal(res.evaluation.autoReviewerPromotion, false)
  assert.equal(res.evaluation.autoPersonalityRewrite, false)
})

// ---------------------------------------------------------------------------
// 6. Disputes & attributed append-only corrections preserving original eval
// ---------------------------------------------------------------------------

test('disputes and attributed corrections preserve original evaluation verbatim and audit to ledger', () => {
  const ledger = makeLedgerStub()
  const svc = createEvaluationsService({ ledger, clock: makeFixedClock() })
  svc.seedDefaultRubrics('atlas', OWNER)
  const qa = svc.listRubrics('atlas', OWNER).find((r) => r.role === 'qa')
  svc.publishRubric('atlas', qa.id, { idempotencyKey: 'pub-qa' }, OWNER)

  const initial = svc.scoreAssignment({
    projectId: 'atlas',
    assignmentId: 'asg-qa-42',
    agentProfileId: 'sage',
    agentDisplayName: 'Sage (QA)',
    role: 'qa',
    periodStart: '2026-12-16T00:00:00Z',
    periodEnd: '2026-12-23T00:00:00Z',
    outcomeVerification: 'verified',
    dimensions: fullEvidenceDimensions({
      task_success: 84,
      quality: 75,
      learning_and_memory: 80,
      decision_quality: 80,
      collaboration: 85,
      efficiency: 80,
      governance: 85,
    }),
  })
  assert.equal(initial.evaluation.rawWeightedTotal, 81)
  assert.equal(initial.evaluation.normalizedTotalScore, 81)

  const disp = svc.submitDispute(
    'atlas',
    initial.evaluation.id,
    {
      reason: 'Missed exploratory regression matrix attached in review.',
      contestedDimensions: ['quality'],
      evidenceRefs: [{ kind: 'review', id: 'vrd-qa-42b' }],
      idempotencyKey: 'disp-1',
    },
    OWNER,
  )
  assert.equal(disp.evaluation.status, 'disputed')
  assert.equal(disp.evaluation.normalizedTotalScore, 81)
  assert.equal(disp.evaluation.disputes.length, 1)

  const corr = svc.appendEvaluationCorrection(
    'atlas',
    initial.evaluation.id,
    {
      reason: 'Verified exploratory matrix evidence increases quality to 95.',
      dimensionOverrides: [{ key: 'quality', status: 'scored', rawScore: 95 }],
      evidenceRefs: [{ kind: 'review', id: 'vrd-qa-42b' }],
      idempotencyKey: 'corr-1',
    },
    OWNER,
  )
  assert.equal(corr.deduplicated, false)
  assert.equal(corr.evaluation.status, 'corrected')
  assert.equal(corr.evaluation.rawWeightedTotal, 81) // original raw total preserved
  assert.equal(corr.evaluation.normalizedTotalScore, 85) // 81 + (95 - 75) * 0.20 = 85
  assert.equal(corr.originalEvaluation.normalizedTotalScore, 81)
  assert.equal(
    corr.originalEvaluation.dimensions.find((d) => d.key === 'quality').rawScore,
    75,
  )
  assert.equal(corr.correction.previousTotalScore, 81)
  assert.equal(corr.correction.correctedTotalScore, 85)
  assert.equal(corr.correction.actor.actorId, OWNER.actorId)
  assert.deepEqual(corr.correction.changedDimensions[0], {
    key: 'quality',
    previousRawScore: 75,
    correctedRawScore: 95,
    previousStatus: 'scored',
    correctedStatus: 'scored',
  })

  // Original record stays inspectable separately.
  const original = svc.getOriginalEvaluation('atlas', initial.evaluation.id, OWNER)
  assert.equal(original.normalizedTotalScore, 81)
  assert.equal(original.status, 'scored')

  // Ledger audited publish + evaluation + dispute + correction.
  assert.deepEqual(
    ledger.events.map((e) => e.action),
    ['rubric.published', 'evaluation.recorded', 'evaluation.disputed', 'evaluation.corrected'],
  )
})

// ---------------------------------------------------------------------------
// 7. Owner-only read enforcement & HTTP route tests
// ---------------------------------------------------------------------------

test('service enforces owner-only reads and cross-project owner boundaries', () => {
  const svc = createEvaluationsService({
    clock: makeFixedClock(),
    isOwnerAuthorizedForProject: (ownerId, projectId) =>
      ownerId === 'owner-1' && projectId === 'atlas',
  })
  svc.seedDefaultRubrics('atlas', OWNER)

  for (const denied of [AGENT, VIEWER, { actorId: 'sys', actorKind: 'system' }]) {
    assert.throws(() => svc.listRubrics('atlas', denied), EvaluationForbiddenError)
    assert.throws(() => svc.listEvaluations('atlas', denied), EvaluationForbiddenError)
  }

  // Cross-project denied for unauthorized owner.
  assert.throws(
    () => svc.listRubrics('other-project', OWNER),
    EvaluationForbiddenError,
  )
  assert.throws(
    () => svc.listEvaluations('other-project', OWNER),
    EvaluationForbiddenError,
  )
})

function createMockHttpCall({ method = 'GET', url, headers = {}, body = undefined }) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
  const req = payload ? Readable.from([payload]) : Readable.from([])
  req.method = method
  req.url = url
  req.headers = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  )

  let statusCode = 200
  const resHeaders = {}
  const chunks = []
  let ended = false

  const res = {
    writeHead(code, hdrs = {}) {
      statusCode = code
      for (const [k, v] of Object.entries(hdrs)) {
        resHeaders[k.toLowerCase()] = v
      }
      return res
    },
    end(chunk) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'))
      }
      ended = true
      return res
    },
  }

  return {
    req,
    res,
    result() {
      const text = Buffer.concat(chunks).toString('utf8')
      return {
        status: statusCode,
        headers: resHeaders,
        ended,
        text,
        json: text ? JSON.parse(text) : null,
      }
    },
  }
}

test('HTTP routes enforce owner session, deny agent/viewer with 403, and support full Wave A API', async () => {
  const ledger = makeLedgerStub()
  const evaluations = createEvaluationsService({
    ledger,
    clock: makeFixedClock(),
    isOwnerAuthorizedForProject: (ownerId, projectId) =>
      ownerId === 'local-owner' && projectId === 'atlas',
  })
  evaluations.seedDefaultRubrics('atlas', { actorId: 'local-owner', actorKind: 'owner' })

  const sessionManager = createSessionManager({
    bootstrapSecret: 'test-bootstrap-secret-123456',
    ownerId: 'local-owner',
  })
  const { cookie } = sessionManager.issueSessionCookie('local-owner')
  const cookieHeader = cookie.split(';')[0]
  const port = 43123
  const ctx = {
    evaluations,
    sessionManager,
    isOwnerAuthorizedForProject: (ownerId, projectId) =>
      ownerId === 'local-owner' && projectId === 'atlas',
    serverPort: port,
  }

  async function request(method, url, { headers = {}, body = undefined } = {}) {
    const call = createMockHttpCall({
      method,
      url,
      headers: { host: `127.0.0.1:${port}`, ...headers },
      body,
    })
    const handled = await handleEvaluationsRequest(call.req, call.res, ctx)
    assert.equal(handled, true)
    return call.result()
  }

  // 0. Non-evaluations path returns false without handling
  {
    const call = createMockHttpCall({
      method: 'GET',
      url: '/api/v1/governance/timeline?projectId=atlas',
      headers: { host: `127.0.0.1:${port}` },
    })
    assert.equal(await handleEvaluationsRequest(call.req, call.res, ctx), false)
  }

  // 1. Unauthenticated -> 401
  const unauth = await request('GET', '/api/v1/evaluations/rubrics?projectId=atlas')
  assert.equal(unauth.status, 401)
  assert.equal(unauth.headers['cache-control'], 'no-store')

  // 2. Non-loopback host -> 403
  const badHost = await request('GET', '/api/v1/evaluations/rubrics?projectId=atlas', {
    headers: { host: 'evil.example.com:43123', cookie: cookieHeader },
  })
  assert.equal(badHost.status, 403)

  // 3. Viewer token (even on valid project) -> 403 with zero data
  const viewerRes = await request('GET', '/api/v1/evaluations?projectId=atlas', {
    headers: { authorization: 'Bearer whv_live_fake_viewer_token' },
  })
  assert.equal(viewerRes.status, 403)
  assert.equal(viewerRes.json.evaluations, undefined)
  assert.equal(viewerRes.json.rubrics, undefined)

  // 4. Viewer via X-Watchhouse-Viewer-Token -> 403
  const viewerHeaderRes = await request('GET', '/api/v1/evaluations/rubrics?projectId=atlas', {
    headers: { 'x-watchhouse-viewer-token': 'whv_live_token' },
  })
  assert.equal(viewerHeaderRes.status, 403)

  // 5. Agent self-read -> 403 with zero data
  const agentRes = await request('GET', '/api/v1/evaluations?projectId=atlas', {
    headers: { cookie: cookieHeader, 'x-watchhouse-actor-kind': 'agent' },
  })
  assert.equal(agentRes.status, 403)
  assert.equal(agentRes.json.evaluations, undefined)

  // 6. Cross-project owner read -> 403 with zero data
  const crossRes = await request('GET', '/api/v1/evaluations?projectId=secret-other', {
    headers: { cookie: cookieHeader },
  })
  assert.equal(crossRes.status, 403)
  assert.equal(crossRes.json.evaluations, undefined)

  // 7. Owner lists 8 draft rubrics
  const rubricsRes = await request('GET', '/api/v1/evaluations/rubrics?projectId=atlas', {
    headers: { cookie: cookieHeader },
  })
  assert.equal(rubricsRes.status, 200)
  const { rubrics } = rubricsRes.json
  assert.equal(rubrics.length, 8)
  const backend = rubrics.find((r) => r.role === 'backend')
  assert.equal(backend.status, 'draft')

  // 8. Owner publishes backend rubric
  const pubRes = await request(
    'POST',
    `/api/v1/evaluations/rubrics/${backend.id}/publish`,
    {
      headers: { cookie: cookieHeader, 'content-type': 'application/json' },
      body: { projectId: 'atlas', idempotencyKey: 'http-pub-1' },
    },
  )
  assert.equal(pubRes.status, 200)
  assert.equal(pubRes.json.rubric.status, 'published')

  // 9. Owner records evaluation via POST /api/v1/evaluations
  const evalRes = await request('POST', '/api/v1/evaluations', {
    headers: { cookie: cookieHeader, 'content-type': 'application/json' },
    body: {
      projectId: 'atlas',
      assignmentId: 'http-asg-1',
      agentProfileId: 'theo',
      agentDisplayName: 'Theo',
      role: 'backend',
      periodStart: '2026-12-16T00:00:00Z',
      periodEnd: '2026-12-23T00:00:00Z',
      outcomeVerification: 'verified',
      dimensions: fullEvidenceDimensions(),
    },
  })
  assert.equal(evalRes.status, 201)
  const { evaluation } = evalRes.json
  assert.equal(evaluation.status, 'scored')

  // 10. Owner files dispute and correction via HTTP
  const dispRes = await request('POST', `/api/v1/evaluations/${evaluation.id}/disputes`, {
    headers: { cookie: cookieHeader, 'content-type': 'application/json' },
    body: {
      projectId: 'atlas',
      reason: 'Re-check quality evidence',
      contestedDimensions: ['quality'],
      idempotencyKey: 'http-disp-1',
    },
  })
  assert.equal(dispRes.status, 201)

  const corrRes = await request('POST', `/api/v1/evaluations/${evaluation.id}/corrections`, {
    headers: { cookie: cookieHeader, 'content-type': 'application/json' },
    body: {
      projectId: 'atlas',
      reason: 'Confirmed clean diff',
      dimensionOverrides: [{ key: 'quality', status: 'scored', rawScore: 100 }],
      idempotencyKey: 'http-corr-1',
    },
  })
  assert.equal(corrRes.status, 201)
  assert.equal(corrRes.json.evaluation.status, 'corrected')
  assert.equal(corrRes.json.originalEvaluation.normalizedTotalScore, evaluation.normalizedTotalScore)
  assert.equal(corrRes.json.evaluation.rawWeightedTotal, evaluation.rawWeightedTotal)
  assert.ok(corrRes.json.evaluation.normalizedTotalScore > evaluation.normalizedTotalScore)

  // 11. Owner lists evaluations
  const listRes = await request('GET', '/api/v1/evaluations?projectId=atlas', {
    headers: { cookie: cookieHeader },
  })
  assert.equal(listRes.status, 200)
  assert.equal(listRes.json.evaluations.length, 1)
  assert.equal(listRes.json.evaluations[0].corrections.length, 1)
  assert.equal(listRes.json.evaluations[0].disputes.length, 1)
})
