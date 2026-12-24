import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PR_REVIEW_EVIDENCE_BUDGET_CHARS,
  budgetPrReviewEvidence,
  requestAgentPrReviews,
} from '../server/delivery/pr-review.ts'
import { buildStructuredPrompt } from '../server/runs/dam-run-provider.ts'

function buildLines(prefix, count, padWidth = 80) {
  const lines = []
  for (let i = 1; i <= count; i += 1) {
    const base = `${prefix} line ${i}: requirement and invariant detail`
    lines.push(base.padEnd(padWidth, '.'))
  }
  return lines.join('\n')
}

function makeFixtureStores() {
  const dispatched = []
  const nowIso = '2026-12-24T12:00:00.000Z'
  const pr = {
    prId: 'pr-4',
    changeId: 'change-context-graph',
    projectId: 'proj-ctx',
    kind: 'spec',
    title: 'Context graph OpenSpec',
    headSha: 'head-abc',
    baseSha: 'base-def',
    specDigest: 'digest-123',
    policyVersion: 'v1',
    requiredApprovals: 1,
    eligibleApprovalCount: 0,
    mergeQueueStatus: 'blocked',
    updatedAt: nowIso,
  }
  const deliveryStore = {
    getPr: (id) => (id === pr.prId ? pr : null),
    getTrace: (id) => (id === pr.changeId ? { changeId: pr.changeId } : null),
    listVerdictsByPr: () => [],
  }
  const registryStore = {
    getSnapshot: () => ({
      profiles: [{ id: 'prof-sec', name: 'Bob Security' }],
      bindings: [
        {
          bindingId: 'bind-sec',
          projectId: 'proj-ctx',
          profileId: 'prof-sec',
          role: 'security',
          status: 'active',
          reviewMode: 'required',
        },
        {
          bindingId: 'bind-arch',
          projectId: 'proj-ctx',
          profileId: 'prof-arch',
          role: 'architect',
          status: 'active',
          reviewMode: 'required',
        },
      ],
    }),
  }
  const supervisor = {
    dispatch(req, ownerId, planning) {
      dispatched.push({ req, ownerId, planning })
      return {
        accepted: true,
        runId: `run-${dispatched.length}`,
        summary: 'dispatched',
      }
    },
  }
  return { pr, deliveryStore, registryStore, supervisor, dispatched }
}

test('multi-file Spec PR review prompt (~27KB) includes all 4 OpenSpec files without truncation', () => {
  const proposal = [
    '# Proposal: Context Graph',
    buildLines('PROPOSAL', 25, 80),
    'PROPOSAL_END_MARKER',
  ].join('\n')
  const design = [
    '# Design: Context Graph',
    buildLines('DESIGN', 177, 45),
    'DESIGN_END_MARKER',
  ].join('\n')
  const spec = [
    '# Spec: Context Graph',
    buildLines('SPEC_SCENARIO', 269, 50),
    'SPEC_END_MARKER',
  ].join('\n')
  const tasks = [
    '# Tasks: Context Graph',
    buildLines('TASK', 43, 55),
    'TASKS_END_MARKER',
  ].join('\n')

  const rawFilesJson = JSON.stringify({
    files: [
      { path: 'openspec/changes/context-graph/proposal.md', content: proposal },
      { path: 'openspec/changes/context-graph/design.md', content: design },
      { path: 'openspec/changes/context-graph/specs/context-graph/spec.md', content: spec },
      { path: 'openspec/changes/context-graph/tasks.md', content: tasks },
    ],
  })

  // Confirm realistic ~25-30KB payload size (far above the old 4KB slice cap).
  assert.ok(rawFilesJson.length >= 24_000, `expected >=24KB payload, got ${rawFilesJson.length}`)
  assert.ok(rawFilesJson.length <= 31_000, `expected <=31KB payload, got ${rawFilesJson.length}`)

  const { deliveryStore, registryStore, supervisor, dispatched } = makeFixtureStores()
  const res = requestAgentPrReviews({
    prId: 'pr-4',
    deliveryStore,
    registryStore,
    supervisor,
    ownerId: 'local-owner',
    authorBindingId: 'bind-arch',
    extraEvidence: [
      'PR Title: Context graph OpenSpec',
      'Summary: Adds context graph architecture, requirements, and tasks.',
      rawFilesJson,
    ],
  })

  assert.equal(res.dispatched.length, 1)
  assert.equal(dispatched.length, 1)
  const planning = dispatched[0].planning
  assert.equal(planning.stage, 'pr_review')

  const prompt = buildStructuredPrompt({
    runId: 'run-1',
    assignmentId: 'assign-1',
    projectId: 'proj-ctx',
    bindingId: 'bind-sec',
    damAgentId: 'bob-security',
    taskLabel: 'Review spec PR pr-4',
    room: 'review',
    pinnedRevision: 1,
    leaseFencingToken: 1,
    idempotencyKey: 'idem-1',
    planning,
  })

  // Every single file path and end marker must be visible in the final structured prompt.
  for (const expected of [
    'openspec/changes/context-graph/proposal.md',
    'PROPOSAL_END_MARKER',
    'openspec/changes/context-graph/design.md',
    'DESIGN_END_MARKER',
    'openspec/changes/context-graph/specs/context-graph/spec.md',
    'SPEC_END_MARKER',
    'openspec/changes/context-graph/tasks.md',
    'TASKS_END_MARKER',
  ]) {
    assert.ok(prompt.includes(expected), `expected prompt to include ${expected}`)
  }
  assert.ok(!prompt.includes('... [truncated'), 'expected no truncation for ~27KB spec PR')
})

test('oversized multi-file PR (>32KB) uses balanced water-filling so small files stay complete and all files appear', () => {
  const proposal = `PROPOSAL_START\n${buildLines('P', 20, 70)}\nPROPOSAL_END`
  const design = `DESIGN_START\n${buildLines('D', 220, 80)}\nDESIGN_END`
  const spec = `SPEC_START\n${buildLines('S', 340, 90)}\nSPEC_END`
  const tasks = `TASKS_START\n${buildLines('T', 40, 70)}\nTASKS_END`

  const rawJson = JSON.stringify({
    files: [
      { path: 'openspec/changes/big/proposal.md', content: proposal },
      { path: 'openspec/changes/big/design.md', content: design },
      { path: 'openspec/changes/big/specs/core/spec.md', content: spec },
      { path: 'openspec/changes/big/tasks.md', content: tasks },
    ],
  })
  assert.ok(rawJson.length > PR_REVIEW_EVIDENCE_BUDGET_CHARS + 10_000)

  const budgeted = budgetPrReviewEvidence([
    'PR Title: Large OpenSpec',
    'Summary: Oversized multi-file spec fixture.',
    rawJson,
  ])

  const totalChars = budgeted.reduce((sum, entry) => sum + entry.length, 0)
  assert.ok(
    totalChars <= PR_REVIEW_EVIDENCE_BUDGET_CHARS,
    `expected total <= ${PR_REVIEW_EVIDENCE_BUDGET_CHARS}, got ${totalChars}`,
  )

  const joined = budgeted.join('\n')
  // Small files must be preserved verbatim.
  assert.ok(joined.includes('PROPOSAL_END'))
  assert.ok(joined.includes('TASKS_END'))
  // Larger files must BOTH appear with start content and explicit truncation markers.
  assert.ok(joined.includes('openspec/changes/big/design.md'))
  assert.ok(joined.includes('DESIGN_START'))
  assert.ok(joined.includes('openspec/changes/big/specs/core/spec.md'))
  assert.ok(joined.includes('SPEC_START'))
  assert.ok(joined.includes('... [truncated '))
})

test('fenced json file proposals expand for implementation PRs and plain strings pass through', () => {
  const fenced = [
    '```json',
    JSON.stringify({
      files: [
        { path: 'src/graph.ts', content: 'export const graph = () => ({})\n' },
        { path: 'tests/graph.test.mjs', content: 'import assert from "node:assert"\n' },
      ],
    }),
    '```',
  ].join('\n')

  const result = budgetPrReviewEvidence([
    'PR Title: Add graph',
    fenced,
    'Additional note: truncated {"files":[{"path":"partial',
  ])

  assert.equal(result.length, 4)
  assert.equal(result[0], 'PR Title: Add graph')
  assert.ok(result[1].startsWith('File: src/graph.ts ('))
  assert.ok(result[2].startsWith('File: tests/graph.test.mjs ('))
  assert.equal(result[3], 'Additional note: truncated {"files":[{"path":"partial')
})

test('non-pr_review buildStructuredPrompt output keeps existing instructions unchanged', () => {
  const prompt = buildStructuredPrompt({
    runId: 'run-2',
    assignmentId: 'assign-2',
    projectId: 'proj-ctx',
    bindingId: 'bind-sec',
    damAgentId: 'bob-security',
    taskLabel: 'Research task',
    room: 'research',
    pinnedRevision: 1,
    leaseFencingToken: 1,
    idempotencyKey: 'idem-2',
    planning: {
      roomId: 'room-1',
      role: 'security',
      goal: 'Assess risks',
      evidence: ['short finding'],
      stage: 'research',
    },
  })

  assert.ok(
    prompt.includes('Return a short research report with evidence, risks and uncertainties.'),
  )
  assert.ok(prompt.includes('"evidence":["short finding"]'))
})
