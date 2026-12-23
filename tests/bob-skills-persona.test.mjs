import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { buildStructuredPrompt } from '../server/runs/dam-run-provider.ts'
import {
  BUILTIN_SKILL_IDS,
  MAX_SKILL_INSTRUCTIONS_LEN,
  normalizeSkillId,
  resolveSkills,
} from '../server/runs/skills-catalog.ts'
import {
  createRunSupervisor,
  fullRunControlCapabilities,
} from '../server/runs/supervisor.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

test('resolveSkills returns all 5 built-in skills with pinned versions and actionable instructions', () => {
  const expectedIds = [
    'recall',
    'pr-protocol',
    'meeting-turns',
    'openspec-authoring',
    'review-evidence',
  ]
  assert.deepEqual([...BUILTIN_SKILL_IDS], expectedIds)

  const resolved = resolveSkills(
    expectedIds.map((id, idx) => ({ id, version: `1.${idx}.0` })),
    { skillsDir: '/nonexistent-watchhouse-skills-dir' },
  )

  assert.equal(resolved.length, 5)
  for (let i = 0; i < expectedIds.length; i += 1) {
    assert.equal(resolved[i].id, expectedIds[i])
    assert.equal(resolved[i].version, `1.${i}.0`)
    assert.ok(resolved[i].title.length > 0)
    assert.ok(resolved[i].instructions.length >= 60)
  }
  assert.match(resolved[0].instructions, /handoffs/i)
  assert.match(resolved[1].instructions, /spec PR/i)
  assert.match(resolved[2].instructions, /blind/i)
  assert.match(resolved[3].instructions, /proposal\.md/i)
  assert.match(resolved[4].instructions, /blocker/i)
})

test('resolveSkills handles custom fallback, deduplication, and rejects path traversal', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wh-skills-test-'))
  const outsideFile = join(root, 'secret.md')
  const customDir = mkdtempSync(join(tmpdir(), 'wh-skills-dir-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(customDir, { recursive: true, force: true })
  })

  writeFileSync(outsideFile, '# Secret\nTOP_SECRET_sk-1234567890abcdef', 'utf8')
  writeFileSync(
    join(customDir, 'custom-md.md'),
    `# Custom Check\nVerify invariants with token sk-supersecret123456.\n${'A'.repeat(MAX_SKILL_INSTRUCTIONS_LEN + 200)}`,
    'utf8',
  )
  symlinkSync(outsideFile, join(customDir, 'linked-escape.md'))

  assert.equal(normalizeSkillId('../secret'), null)
  assert.equal(normalizeSkillId('../../etc/passwd'), null)
  assert.equal(normalizeSkillId('dir/skill'), null)
  assert.equal(normalizeSkillId('dir\\skill'), null)
  assert.equal(normalizeSkillId('.'), null)
  assert.equal(normalizeSkillId('..'), null)
  assert.equal(normalizeSkillId(''), null)
  assert.equal(normalizeSkillId('skill_v1.2-beta'), 'skill_v1.2-beta')

  const resolved = resolveSkills(
    [
      { id: '../secret', version: '1.0.0' },
      { id: '../../etc/passwd', version: '1.0.0' },
      { id: 'foo/bar', version: '1.0.0' },
      { id: 'foo\\bar', version: '1.0.0' },
      { id: 'custom-unknown', version: '2.3.1' },
      { id: 'custom-unknown', version: '9.9.9' },
      { id: 'custom-md', version: '1.4.0' },
      { id: 'linked-escape', version: '0.1.0' },
    ],
    { skillsDir: customDir },
  )

  assert.deepEqual(
    resolved.map((s) => `${s.id}@${s.version}`),
    ['custom-unknown@2.3.1', 'custom-md@1.4.0', 'linked-escape@0.1.0'],
  )

  const unknown = resolved[0]
  assert.equal(unknown.title, 'custom-unknown')
  assert.match(unknown.instructions, /custom-unknown@2\.3\.1/)

  const md = resolved[1]
  assert.equal(md.title, 'Custom Check')
  assert.equal(md.instructions.includes('sk-supersecret123456'), false)
  assert.ok(md.instructions.includes('[redacted]'))
  assert.ok(md.instructions.length <= MAX_SKILL_INSTRUCTIONS_LEN)

  const symlinked = resolved[2]
  assert.equal(symlinked.instructions.includes('TOP_SECRET'), false)
  assert.match(symlinked.instructions, /linked-escape@0\.1\.0/)
})

test('buildStructuredPrompt renders sanitized bounded agentContext and leaves prompt untouched when undefined', () => {
  const baseInput = {
    runId: 'run-ctx-1',
    assignmentId: 'asgn-ctx-1',
    projectId: 'atlas',
    bindingId: 'agent-atlas-ada',
    damAgentId: 'agent-ada',
    taskLabel: 'Audit retry policy',
    room: 'backend',
    pinnedRevision: 3,
    leaseFencingToken: 2,
    idempotencyKey: 'idem-ctx-1',
  }

  const withoutContext = buildStructuredPrompt(baseInput)
  assert.equal(withoutContext.includes('Agent Persona & Flavour'), false)
  assert.equal(withoutContext.includes('Pinned Skills:'), false)

  // Synthetic/dummy JWT header fixture used solely to verify secret redaction (not a real credential).
  const fakeJwtHeader = ['eyJhbGci', 'OiJIUzI1NiJ9'].join('') // ggignore

  const withContext = buildStructuredPrompt({
    ...baseInput,
    agentContext: {
      profileName: 'Ada',
      role: 'backend',
      preset: 'cautious',
      personality: {
        version: '1.2.0',
        voice: 'Concise and skeptical; key sk-1234567890abcdef',
        values: ['Safety first', 'Evidence over assumptions'],
        workingStyle: `Small reversible diffs with Bearer ${fakeJwtHeader}`,
        reviewLens: 'Failure modes and idempotency',
        escalationCues: ['Auth change', 'Schema migration'],
      },
      flavour: {
        name: 'Payments',
        version: '2.0.0',
        instructionsSummary: 'Require rollback plan; token ghp_1234567890abcdef1234',
        additionalEvidence: ['Ledger reconciliation', 'Idempotency test'],
      },
      skills: [
        {
          id: 'recall',
          version: '1.0.0',
          title: 'Recall Before Work',
          instructions: `Cite sources. ${'x'.repeat(900)}`,
        },
        ...Array.from({ length: 15 }, (_, idx) => ({
          id: `custom-${idx}`,
          version: '1.0.0',
          title: `Custom ${idx}`,
          instructions: 'Check invariants and avoid unapproved external writes.',
        })),
      ],
    },
  })

  assert.match(withContext, /Agent Persona & Flavour \(governed by Watchhouse\):/)
  assert.match(withContext, /- profile: Ada \| role: backend \| preset: cautious/)
  assert.match(withContext, /- personality \(1\.2\.0\): voice: Concise and skeptical; key \[redacted\]/)
  assert.match(withContext, /- values: Safety first, Evidence over assumptions/)
  assert.match(withContext, /- workingStyle: Small reversible diffs with \[redacted\]/)
  assert.match(withContext, /- reviewLens: Failure modes and idempotency/)
  assert.match(withContext, /- escalationCues: Auth change; Schema migration/)
  assert.match(withContext, /- flavour: Payments@2\.0\.0 — Require rollback plan; token \[redacted\]/)
  assert.match(withContext, /- additionalEvidence: Ledger reconciliation; Idempotency test/)
  assert.match(withContext, /Pinned Skills:/)
  assert.match(withContext, /- recall@1\.0\.0 — Recall Before Work: Cite sources\./)

  // Raw secrets must never leak into the prompt
  assert.equal(withContext.includes('sk-1234567890abcdef'), false)
  assert.equal(withContext.includes(fakeJwtHeader), false)
  assert.equal(withContext.includes('ghp_1234567890abcdef1234'), false)

  // Overly long skill instructions and large skill lists are bounded
  assert.equal(withContext.includes('x'.repeat(700)), false)
  assert.equal(withContext.includes('custom-14@1.0.0'), false)
})

test('RunSupervisor injects agentContext on submit, persists injectedContext in inputSummary, and handles minimal profiles safely', async () => {
  let now = Date.parse('2026-12-23T09:00:00Z')
  const clock = () => now
  const registryStore = openRegistryStore({ dbPath: ':memory:', clock })
  const registryService = createRegistryService({ store: registryStore, clock })
  const fx = registryFixture(now)
  const projects = fx.projects.map((p) => ({ ...p, autonomyLevel: 1 }))
  const profiles = fx.profiles.map((p) =>
    p.id === 'ada'
      ? {
          ...p,
          personality: {
            ...p.personality,
            voice: 'Direct and evidence-led; never share sk-9999999999abcdef',
          },
          skills: [
            {
              id: 'recall',
              version: '1.1.0',
              name: 'Recall',
              summary: 'Recall before work',
              hasExample: true,
              hasRegressionTest: true,
            },
            {
              id: 'review-evidence',
              version: '2.0.0',
              name: 'Review evidence',
              summary: 'Structured evidence',
              hasExample: true,
              hasRegressionTest: true,
            },
            {
              id: '../bad-skill',
              version: '1.0.0',
              name: 'Bad',
              summary: 'Unsafe id',
              hasExample: false,
              hasRegressionTest: false,
            },
          ],
        }
      : p,
  )
  registryService.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-skills-persona',
    projects,
    profiles,
    bindings: fx.bindings,
  })

  const runStore = createRunControlStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
    clock,
  })
  const submits = []
  const supervisor = createRunSupervisor({
    registryStore,
    runStore,
    capabilities: fullRunControlCapabilities(),
    clock,
    getMemoryContext: () => ({
      projectMemory: ['Reviewed rule A', 'Reviewed rule B'],
      agentPrivateNotes: ['Private binding note 1'],
    }),
    provider: {
      async submit(input) {
        submits.push(input)
        return {
          accepted: true,
          damSessionId: `sess-sp-${submits.length}`,
          usage: { costMicros: 1000, tokensUsed: 50, zeroCostModel: false },
          summary: 'submitted',
        }
      },
      async cancel() {
        return { confirmed: true, terminalState: 'cancelled', summary: 'cancelled' }
      },
      async reconcile(input) {
        return {
          found: true,
          damSessionId: input.damSessionId ?? 'sess-sp-1',
          state: 'completed',
          finalText: 'Completed cleanly',
          summary: 'done',
        }
      },
      async getUsage() {
        return { costMicros: 1000, tokensUsed: 50, zeroCostModel: false }
      },
    },
  })

  try {
    const disp = supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Inspect skill injection',
      room: 'backend',
      idempotencyKey: 'disp-sp-1',
    })
    const claim = await supervisor.claimAndExecuteNext('worker-sp-1')
    assert.equal(claim.claimed, true)
    assert.equal(submits.length, 1)

    const sent = submits[0].agentContext
    assert.ok(sent)
    assert.equal(sent.profileName, 'Ada')
    assert.equal(sent.personality.voice.includes('sk-9999999999abcdef'), false)
    assert.ok(sent.personality.voice.includes('[redacted]'))
    assert.deepEqual(
      sent.skills.map((s) => `${s.id}@${s.version}`),
      ['recall@1.1.0', 'review-evidence@2.0.0'],
    )

    const detailAfterSubmit = supervisor.getRunDetail(disp.runId)
    assert.equal(detailAfterSubmit.handoffs.length, 0)
    assert.deepEqual(detailAfterSubmit.inputSummary.injectedContext, {
      profileName: 'Ada',
      role: sent.role,
      preset: sent.preset,
      personalityVersion: sent.personality.version,
      flavourName: sent.flavour.name,
      flavourVersion: sent.flavour.version,
      skills: [
        { id: 'recall', version: '1.1.0', title: 'Recall Before Work' },
        { id: 'review-evidence', version: '2.0.0', title: 'Review Evidence' },
      ],
      projectMemoryCount: 2,
      privateNoteCount: 1,
    })
    assert.equal(
      JSON.stringify(detailAfterSubmit.inputSummary).includes('sk-9999999999abcdef'),
      false,
    )

    // Subsequent progress + reconcile preserve injectedContext.
    now += 1000
    supervisor.recordWorkerProgress(disp.runId, claim.leaseFencingToken, {
      state: 'running',
      finalText: 'intermediate output',
    })
    await supervisor.reconcileRunInternal(disp.runId)

    const detailAfterDone = supervisor.getRunDetail(disp.runId)
    assert.equal(detailAfterDone.run.state, 'completed')
    assert.equal(detailAfterDone.finalText, 'Completed cleanly')
    assert.deepEqual(
      detailAfterDone.inputSummary.injectedContext,
      detailAfterSubmit.inputSummary.injectedContext,
    )

    // Minimal/partial registry snapshot without personality/flavour must be non-fatal.
    const origGetSnapshot = registryStore.getSnapshot.bind(registryStore)
    registryStore.getSnapshot = (discovered) => {
      const snap = origGetSnapshot(discovered)
      return {
        ...snap,
        profiles: snap.profiles.map((p) =>
          p.id === 'ada' ? { ...p, personality: undefined } : p,
        ),
      }
    }
    const dispMinimal = supervisor.dispatch({
      projectId: 'atlas',
      bindingId: 'agent-atlas-ada',
      taskLabel: 'Minimal profile check',
      room: 'backend',
      idempotencyKey: 'disp-sp-minimal',
    })
    const claimMinimal = await supervisor.claimAndExecuteNext('worker-sp-2')
    assert.equal(claimMinimal.claimed, true)
    assert.equal(submits.length, 2)
    assert.equal(submits[1].agentContext, undefined)
    const minimalDetail = supervisor.getRunDetail(dispMinimal.runId)
    assert.deepEqual(minimalDetail.inputSummary, {})
  } finally {
    registryStore.close()
  }
})
