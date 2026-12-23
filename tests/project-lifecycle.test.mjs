import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openRegistryStore } from '../server/store/sqlite-store.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createMemoryInboxStore } from '../server/store/memory-inbox-store.ts'
import { createMemoryService } from '../server/memory/service.ts'
import { createRoomsStore } from '../server/store/rooms-store.ts'
import { createRoomsService } from '../server/rooms/service.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import {
  createRunSupervisor,
  fullRunControlCapabilities,
} from '../server/runs/supervisor.ts'
import { createOnboarding, projectAccess } from '../server/onboarding/service.ts'
import {
  archiveProject,
  deleteProject,
  ensureArchivedProjectsTable,
  getArchivedProjectIds,
  listArchivedProjects,
  restoreProject,
} from '../server/onboarding/lifecycle.ts'
import { IntakeError } from '../server/onboarding/github.ts'

function createHarness() {
  let now = Date.parse('2026-12-23T10:00:00.000Z')
  const clock = () => now
  const advanceMs = (ms) => {
    now += ms
  }
  const store = openRegistryStore({ dbPath: ':memory:', clock })
  const registry = createRegistryService({
    store,
    getDiscoveredAgents: () => [],
    clock,
  })
  const isOwnerAuthorizedForProject = projectAccess(store, 'local-owner')
  const inboxStore = createMemoryInboxStore(store)
  const memory = createMemoryService({
    registryStore: store,
    store: inboxStore,
    isOwnerAuthorizedForProject,
    clock,
  })
  const rooms = createRoomsService({
    registryStore: store,
    store: createRoomsStore(store),
    inboxStore,
    isOwnerAuthorizedForProject,
    clock,
  })
  const runStore = createRunControlStore(store)
  const supervisor = createRunSupervisor({
    registryStore: store,
    runStore,
    capabilities: fullRunControlCapabilities(),
    provider: {
      async submit() {
        return { damSessionId: 'sess-1' }
      },
      async reconcile() {
        return { state: 'completed', terminalConfirmed: true, summary: 'done' }
      },
      async cancel() {
        return { cancelled: true }
      },
    },
    clock,
  })
  const onboarding = createOnboarding({
    store,
    registry,
    memory,
    reader: {
      repositories: [],
      scan: async () => {
        throw new Error('unused')
      },
      verify: async () => {},
    },
    planning: { rooms, supervisor, runStore },
    observing: false,
    ownerId: 'local-owner',
    clock,
  })

  function seedProject(id, name, goal = 'Build something useful') {
    const nowIso = new Date(clock()).toISOString()
    store.db
      .prepare(
        `INSERT INTO projects (id, name, revision, autonomy_level, risk_tier, limits_json, credential_refs_json, updated_at)
         VALUES (?, ?, 1, 0, 'medium', ?, '[]', ?)`,
      )
      .run(
        id,
        name,
        JSON.stringify({
          allowedActions: ['observe'],
          requiredEvidence: [],
          maxTokens: 0,
          maxSpendUsd: 0,
          maxConcurrentRuns: 1,
        }),
        nowIso,
      )
    store.db
      .prepare(
        `INSERT INTO project_intake (project_id, owner_id, goal, repository_id, review_json, room_id)
         VALUES (?, 'local-owner', ?, NULL, NULL, NULL)`,
      )
      .run(id, goal)
  }

  function seedRun(projectId, runId, state) {
    const nowIso = new Date(clock()).toISOString()
    const assignmentId = 'assign-' + runId
    store.db
      .prepare(
        `INSERT INTO run_assignments (assignment_id, project_id, profile_id, binding_id, task_label, room, is_review_task, estimated_spend_usd, estimated_tokens, pinned_revision, status, idempotency_key, created_at, updated_at)
         VALUES (?, ?, 'prof-1', 'bind-1', 'Task', NULL, 0, 0, 0, 1, 'active', ?, ?, ?)`,
      )
      .run(assignmentId, projectId, 'idem-' + runId, nowIso, nowIso)
    store.db
      .prepare(
        `INSERT INTO runs (run_id, assignment_id, project_id, profile_id, binding_id, task_label, state, pinned_revision, spend_cap_usd, token_cap, updated_at)
         VALUES (?, ?, ?, 'prof-1', 'bind-1', 'Task', ?, 1, 0, 0, ?)`,
      )
      .run(runId, assignmentId, projectId, state, nowIso)
  }

  return { store, runStore, onboarding, clock, advanceMs, seedProject, seedRun }
}

test('archive, portfolio filtering, list ordering, and restore work end-to-end', async () => {
  const h = createHarness()
  const { db } = h.store

  h.seedProject('proj-alpha', 'Alpha', 'Ship alpha')
  h.seedProject('proj-beta', 'Beta', 'Ship beta')
  // Create control state row so archive pauses dispatch_state
  db.prepare(
    `INSERT INTO project_control_state (project_id, dispatch_state, sequence, spend_usd, tokens_used, zero_cost_model, updated_at)
     VALUES ('proj-alpha', 'active', 0, 0, 0, 0, '2026-12-23T09:00:00.000Z')`,
  ).run()

  // Initial portfolio shows both projects
  const before = await h.onboarding.handle('local-owner', 'portfolio', {})
  assert.deepEqual(
    before.projects.map((p) => p.id).sort(),
    ['proj-alpha', 'proj-beta'],
  )

  // Archive Alpha
  const archAlpha = archiveProject(db, h.runStore, 'proj-alpha', h.clock)
  assert.equal(archAlpha.projectId, 'proj-alpha')
  assert.equal(archAlpha.archivedAt, '2026-12-23T10:00:00.000Z')

  // Control state was paused
  const ctrl = db
    .prepare('SELECT dispatch_state FROM project_control_state WHERE project_id = ?')
    .get('proj-alpha')
  assert.equal(ctrl.dispatch_state, 'paused')

  // Portfolio hides Alpha
  const afterAlpha = await h.onboarding.handle('local-owner', 'portfolio', {})
  assert.deepEqual(
    afterAlpha.projects.map((p) => p.id),
    ['proj-beta'],
  )

  // Archive Beta later to verify newest-first ordering
  h.advanceMs(60_000)
  archiveProject(db, h.runStore, 'proj-beta', h.clock)

  const archived = listArchivedProjects(db)
  assert.equal(archived.length, 2)
  assert.equal(archived[0].id, 'proj-beta')
  assert.equal(archived[0].name, 'Beta')
  assert.equal(archived[0].goal, 'Ship beta')
  assert.equal(archived[1].id, 'proj-alpha')
  assert.equal(archived[1].name, 'Alpha')
  assert.equal(archived[1].goal, 'Ship alpha')
  assert.deepEqual([...getArchivedProjectIds(db)].sort(), ['proj-alpha', 'proj-beta'])

  // Restore Alpha
  const restored = restoreProject(db, 'proj-alpha')
  assert.deepEqual(restored, { projectId: 'proj-alpha', restored: true })

  // Portfolio shows Alpha again (Beta still archived)
  const afterRestore = await h.onboarding.handle('local-owner', 'portfolio', {})
  assert.deepEqual(
    afterRestore.projects.map((p) => p.id),
    ['proj-alpha'],
  )

  // Restoring missing/non-archived project throws 404
  assert.throws(
    () => restoreProject(db, 'proj-alpha'),
    (err) => err instanceof IntakeError && err.status === 404,
  )

  // Archiving missing project throws 404
  assert.throws(
    () => archiveProject(db, h.runStore, 'proj-missing', h.clock),
    (err) => err instanceof IntakeError && err.status === 404,
  )
})

test('archive does not downgrade frozen project_control_state and supports synthetic paused column', () => {
  const h = createHarness()
  const { db } = h.store
  h.seedProject('proj-frozen', 'Frozen')
  db.prepare(
    `INSERT INTO project_control_state (project_id, dispatch_state, sequence, spend_usd, tokens_used, zero_cost_model, updated_at)
     VALUES ('proj-frozen', 'frozen', 0, 0, 0, 0, '2026-12-23T09:00:00.000Z')`,
  ).run()

  archiveProject(db, h.runStore, 'proj-frozen', h.clock)
  const ctrl = db
    .prepare('SELECT dispatch_state FROM project_control_state WHERE project_id = ?')
    .get('proj-frozen')
  assert.equal(ctrl.dispatch_state, 'frozen')

  // Synthetic paused column support
  db.exec('DROP TABLE project_control_state')
  db.exec('CREATE TABLE project_control_state (project_id TEXT PRIMARY KEY, paused INTEGER NOT NULL DEFAULT 0)')
  db.prepare("INSERT INTO project_control_state (project_id, paused) VALUES ('proj-frozen', 0)").run()
  archiveProject(db, h.runStore, 'proj-frozen', h.clock)
  const synth = db
    .prepare('SELECT paused FROM project_control_state WHERE project_id = ?')
    .get('proj-frozen')
  assert.equal(Number(synth.paused), 1)
})

test('active/queued/waiting/blocked/cancel_requested/reconciling runs guard both archive and delete with 409', () => {
  for (const state of ['queued', 'running', 'waiting', 'blocked', 'cancel_requested', 'reconciling']) {
    const h = createHarness()
    h.seedProject('proj-busy', 'Busy Project')
    h.seedRun('proj-busy', 'run-' + state, state)

    assert.throws(
      () => archiveProject(h.store.db, h.runStore, 'proj-busy'),
      (err) =>
        err instanceof IntakeError &&
        err.status === 409 &&
        err.message.includes('active/queued runs'),
    )
    assert.throws(
      () => deleteProject(h.store.db, h.runStore, 'proj-busy', 'Busy Project'),
      (err) =>
        err instanceof IntakeError &&
        err.status === 409 &&
        err.message.includes('active/queued runs'),
    )

    // Project must still exist after refused delete
    const row = h.store.db.prepare('SELECT id FROM projects WHERE id = ?').get('proj-busy')
    assert.equal(row?.id, 'proj-busy')
  }
})

test('delete validates project existence (404) and confirmName (422)', () => {
  const h = createHarness()
  h.seedProject('proj-target', 'My App')

  assert.throws(
    () => deleteProject(h.store.db, h.runStore, 'proj-missing', 'My App'),
    (err) => err instanceof IntakeError && err.status === 404,
  )

  for (const bad of ['', 'my app', 'Other App', null, undefined, 123]) {
    assert.throws(
      () => deleteProject(h.store.db, h.runStore, 'proj-target', bad),
      (err) => err instanceof IntakeError && err.status === 422,
    )
  }

  // Exact match with surrounding whitespace succeeds
  const res = deleteProject(h.store.db, h.runStore, 'proj-target', '  My App  ')
  assert.deepEqual(res, { projectId: 'proj-target', deleted: true, removedPaths: 0 })
  assert.equal(
    h.store.db.prepare('SELECT id FROM projects WHERE id = ?').get('proj-target'),
    undefined,
  )
})

test('delete removes all project-scoped rows across core, child FK, and optional tables while preserving other projects', () => {
  const h = createHarness()
  const { db } = h.store
  const nowIso = '2026-12-23T10:00:00.000Z'

  h.seedProject('proj-del', 'Delete Me', 'Doomed goal')
  h.seedProject('proj-keep', 'Keep Me', 'Surviving goal')

  // Create optional tables matching manager and workspace schemas
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_workspaces (project_id TEXT PRIMARY KEY, status TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS manager_projects (project TEXT PRIMARY KEY, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS manager_commands (project TEXT, key TEXT, digest TEXT NOT NULL, PRIMARY KEY(project, key));
    CREATE TABLE IF NOT EXISTS manager_history (project TEXT, goal TEXT, revision INTEGER, state TEXT NOT NULL, PRIMARY KEY(project, revision));
    CREATE TABLE IF NOT EXISTS manager_results (project TEXT, goal TEXT, run TEXT PRIMARY KEY, output TEXT NOT NULL);
  `)
  ensureArchivedProjectsTable(db)

  for (const pid of ['proj-del', 'proj-keep']) {
    const suf = pid === 'proj-del' ? 'd' : 'k'
    // Bindings & leases
    db.prepare(
      `INSERT INTO bindings (binding_id, project_id, profile_id, dam_agent_id, role, flavour_json, review_mode, status, isolation_json, pinned_revision, updated_at)
       VALUES (?, ?, 'prof-1', 'dam-1', 'backend', '{}', 'independent', 'active', '{}', 1, ?)`,
    ).run('bind-' + suf, pid, nowIso)
    db.prepare(
      `INSERT INTO binding_leases (lease_id, binding_id, project_id, status, opened_at)
       VALUES (?, ?, ?, 'open', ?)`,
    ).run('lease-' + suf, 'bind-' + suf, pid, nowIso)

    // Run control + completed run + children
    db.prepare(
      `INSERT INTO project_control_state (project_id, dispatch_state, sequence, spend_usd, tokens_used, zero_cost_model, updated_at)
       VALUES (?, 'paused', 1, 0, 0, 0, ?)`,
    ).run(pid, nowIso)
    h.seedRun(pid, 'run-' + suf, 'completed')
    db.prepare(
      `INSERT INTO run_budget_reservations (reservation_id, run_id, project_id, settled, created_at)
       VALUES (?, ?, ?, 1, ?)`,
    ).run('res-' + suf, 'run-' + suf, pid, nowIso)
    db.prepare(
      `INSERT INTO run_inbox (inbox_id, idempotency_key, kind, project_id, run_id, payload_hash, receipt_json, created_at)
       VALUES (?, ?, 'dispatch', ?, ?, 'hash', '{}', ?)`,
    ).run('ri-' + suf, 'rik-' + suf, pid, 'run-' + suf, nowIso)
    db.prepare(
      `INSERT INTO run_outbox (outbox_id, run_id, project_id, kind, status, attempts, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, 'submit', 'acknowledged', 1, '{}', ?, ?)`,
    ).run('ro-' + suf, 'run-' + suf, pid, nowIso, nowIso)
    db.prepare(
      `INSERT INTO activity_events (id, project_id, sequence, timestamp, kind, actor, run_id, binding_id, summary)
       VALUES (?, ?, 1, ?, 'note', 'owner', ?, ?, 'ok')`,
    ).run('act-' + suf, pid, nowIso, 'run-' + suf, 'bind-' + suf)
    db.prepare(
      `INSERT INTO mcp_handoffs (idempotency_key, run_id, assignment_id, binding_id, lease_fencing_token, status, payload_hash, summary, created_at)
       VALUES (?, ?, ?, ?, 1, 'ok', 'h', 'sum', ?)`,
    ).run('mcp-' + suf, 'run-' + suf, 'assign-run-' + suf, 'bind-' + suf, nowIso)
    db.prepare(
      `INSERT INTO run_outputs (run_id, final_text, output_truncated, input_summary_json, created_at, updated_at)
       VALUES (?, 'output', 0, '{}', ?, ?)`,
    ).run('run-' + suf, nowIso, nowIso)

    // Memory & onboarding reports
    db.prepare(
      `INSERT INTO memory_records (id, layer, kind, project_id, title, summary, confidence, trust_status, sources_json, verified_progress_json, failed_options_json, open_questions_json, created_at)
       VALUES (?, 'project_decision', 'decision', ?, 'T', 'S', 'high', 'reviewed', '[]', '[]', '[]', '[]', ?)`,
    ).run('mem-' + suf, pid, nowIso)
    db.prepare(
      `INSERT INTO memory_search_index (record_id, project_id, layer, searchable_text, rebuilt_at)
       VALUES (?, ?, 'project_decision', 'text', ?)`,
    ).run('mem-' + suf, pid, nowIso)
    db.prepare(
      `INSERT INTO drift_conflicts (id, project_id, title, summary, observed_code_ref_json, approved_spec_ref_json, status, detected_at)
       VALUES (?, ?, 'Drift', 'S', '{}', '{}', 'unresolved', ?)`,
    ).run('drift-' + suf, pid, nowIso)
    db.prepare(
      `INSERT INTO onboarding_reports (project_id, scanned_at, read_only, architecture_summary_json, dependencies_json, test_entry_points_json, risks_json, unverified_inferences_json)
       VALUES (?, ?, 1, '[]', '[]', '[]', '[]', '[]')`,
    ).run(pid, nowIso)

    // Inbox + receipt
    db.prepare(
      `INSERT INTO inbox_requests (id, project_id, project_name, priority, risk_category, status, title, what_is_blocked, what_was_tried_json, parallel_work_continuing_json, exact_decision, options_json, effort_estimate, deadline_at, verification_json, linked_run_ids_json, created_at, updated_at)
       VALUES (?, ?, 'N', 'normal', 'spec', 'pending', 'T', 'B', '[]', '[]', 'D', '[]', '1m', ?, '{}', '[]', ?, ?)`,
    ).run('req-' + suf, pid, nowIso, nowIso, nowIso)
    db.prepare(
      `INSERT INTO inbox_decision_receipts (receipt_id, request_id, idempotency_key, payload_hash, option_id, actor, verified, resume_dispatched, recorded_at, summary)
       VALUES (?, ?, ?, 'h', 'opt', 'owner', 1, 0, ?, 'sum')`,
    ).run('rec-' + suf, 'req-' + suf, 'idk-' + suf, nowIso)

    // Design rooms + children
    db.prepare(
      `INSERT INTO design_rooms (id, project_id, project_name, work_ref, kind, title, question, presenter_id, presenter_evidence_json, required_roles_json, challenger_id, deadline_at, outcome_rule, phase, round, created_at, updated_at)
       VALUES (?, ?, 'N', 'w', 'planning', 'T', 'Q', 'p', '[]', '[]', 'c', ?, 'rule', 'decided', 1, ?, ?)`,
    ).run('room-' + suf, pid, nowIso, nowIso, nowIso)
    db.prepare(
      `INSERT INTO room_positions (id, room_id, round, participant_id, role, stance, severity, summary, evidence_json, submitted_at)
       VALUES (?, ?, 1, 'p1', 'backend', 'accept', 'info', 'ok', '[]', ?)`,
    ).run('pos-' + suf, 'room-' + suf, nowIso)
    db.prepare(
      `INSERT INTO room_demo_feedback (id, room_id, author_id, role, kind, summary, evidence_json, created_at)
       VALUES (?, ?, 'a1', 'qa', 'task', 'ok', '[]', ?)`,
    ).run('fb-' + suf, 'room-' + suf, nowIso)
    db.prepare(
      `INSERT INTO room_decisions (decision_id, room_id, outcome, rationale, dissent_json, decided_by, decided_at, action_items_json)
       VALUES (?, ?, 'accept', 'r', '[]', 'owner', ?, '[]')`,
    ).run('dec-' + suf, 'room-' + suf, nowIso)
    db.prepare(
      `INSERT INTO room_issue_intents (intent_id, decision_id, project_id, room_id, title, summary, status, created_at)
       VALUES (?, ?, ?, ?, 'T', 'S', 'queued_for_08', ?)`,
    ).run('int-' + suf, 'dec-' + suf, pid, 'room-' + suf, nowIso)

    // Delivery + children
    db.prepare(
      `INSERT INTO delivery_traces (change_id, project_id, project_name, title, decision_id, parent_issue_id, stage, risk_tier, autonomy_level, pr_ids_json, updated_at)
       VALUES (?, ?, 'N', 'T', ?, ?, 'spec_pr', 'low', 1, '[]', ?)`,
    ).run('chg-' + suf, pid, 'dec-' + suf, 'issue-' + suf, nowIso)
    db.prepare(
      `INSERT INTO delivery_prs (pr_id, change_id, project_id, kind, title, head_sha, base_sha, spec_digest, policy_version, peer_review_check, required_approvals, unresolved_blockers_json, merge_queue_status, updated_at)
       VALUES (?, ?, ?, 'spec', 'T', 'aaa', 'bbb', 'dig', 'v1', 'pending', 1, '[]', 'not_queued', ?)`,
    ).run('pr-' + suf, 'chg-' + suf, pid, nowIso)
    db.prepare(
      `INSERT INTO delivery_verdicts (verdict_id, pr_id, reviewer_id, role, is_independent, is_shadow, is_contributor_or_alias, verdict, head_sha, base_sha, spec_digest, policy_version, scope_checked, omissions_json, eligible, recorded_at)
       VALUES (?, ?, 'rev-1', 'qa', 1, 0, 0, 'approve', 'aaa', 'bbb', 'dig', 'v1', 'all', '[]', 1, ?)`,
    ).run('ver-' + suf, 'pr-' + suf, nowIso)
    db.prepare(
      `INSERT INTO delivery_receipts (receipt_id, change_id, kind, candidate_sha, spec_digest, actor, summary, recorded_at)
       VALUES (?, ?, 'merged', 'aaa', 'dig', 'owner', 'ok', ?)`,
    ).run('drec-' + suf, 'chg-' + suf, nowIso)

    // Research
    db.prepare(
      `INSERT INTO research_feeds (feed_id, project_id, name, source_kind, schedule_owner, autonomy_required)
       VALUES (?, ?, 'Feed', 'manual', 'owner', 1)`,
    ).run('feed-' + suf, pid)
    db.prepare(
      `INSERT INTO research_pitches (pitch_id, project_id, project_name, title, normalized_signal_key, reach, impact, confidence, effort, score, assumptions_json, counterevidence_json, reversible_experiment, status, corroborating_sources_json, week_key, created_at)
       VALUES (?, ?, 'N', 'P', ?, 1, 1, 1, 1, 1, '[]', '[]', 'exp', 'shortlisted', '[]', '2026-W52', ?)`,
    ).run('pitch-' + suf, pid, 'sig-' + suf, nowIso)
    db.prepare(
      `INSERT INTO research_budgets (project_id, week_key) VALUES (?, '2026-W52')`,
    ).run(pid)
    db.prepare(
      `INSERT INTO research_scorecards (agent_id, project_id) VALUES ('agent-1', ?)`,
    ).run(pid)

    // Team work, archived, optional workspace & manager tables
    db.prepare(
      `INSERT INTO team_work (run_id, project_id, room_id, stage, agent_id, profile_id)
       VALUES (?, ?, ?, 'spec', 'a1', 'prof-1')`,
    ).run('run-' + suf, pid, 'room-' + suf)
    db.prepare(
      `INSERT INTO archived_projects (project_id, name, goal, archived_at) VALUES (?, 'N', 'G', ?)`,
    ).run(pid, nowIso)
    db.prepare(`INSERT INTO project_workspaces (project_id, status) VALUES (?, 'ready')`).run(pid)
    db.prepare(`INSERT INTO manager_projects (project, state) VALUES (?, '{}')`).run(pid)
    db.prepare(`INSERT INTO manager_commands (project, key, digest) VALUES (?, 'k1', 'd1')`).run(pid)
    db.prepare(
      `INSERT INTO manager_history (project, goal, revision, state) VALUES (?, 'g', ?, '{}')`,
    ).run(pid, pid === 'proj-del' ? 1 : 2)
    db.prepare(
      `INSERT INTO manager_results (project, goal, run, output) VALUES (?, 'g', ?, 'out')`,
    ).run(pid, 'run-' + suf)
  }

  const res = deleteProject(db, h.runStore, 'proj-del', 'Delete Me')
  assert.deepEqual(res, { projectId: 'proj-del', deleted: true, removedPaths: 0 })

  const count = (sql, ...args) => Number(db.prepare(sql).get(...args).c)
  // Deleted project rows are all gone
  assert.equal(count('SELECT COUNT(*) c FROM projects WHERE id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM project_intake WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM bindings WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM binding_leases WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM project_control_state WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM runs WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM run_assignments WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM run_budget_reservations WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM run_inbox WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM run_outbox WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM activity_events WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM mcp_handoffs WHERE run_id = ?', 'run-d'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM run_outputs WHERE run_id = ?', 'run-d'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM memory_records WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM memory_search_index WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM drift_conflicts WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM onboarding_reports WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM inbox_requests WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM inbox_decision_receipts WHERE request_id = ?', 'req-d'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM design_rooms WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM room_positions WHERE room_id = ?', 'room-d'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM room_demo_feedback WHERE room_id = ?', 'room-d'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM room_decisions WHERE room_id = ?', 'room-d'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM room_issue_intents WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM delivery_traces WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM delivery_prs WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM delivery_verdicts WHERE pr_id = ?', 'pr-d'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM delivery_receipts WHERE change_id = ?', 'chg-d'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM research_feeds WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM research_pitches WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM research_budgets WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM research_scorecards WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM team_work WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM archived_projects WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM project_workspaces WHERE project_id = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM manager_projects WHERE project = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM manager_commands WHERE project = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM manager_history WHERE project = ?', 'proj-del'), 0)
  assert.equal(count('SELECT COUNT(*) c FROM manager_results WHERE project = ?', 'proj-del'), 0)

  // Other project is completely untouched
  assert.equal(count('SELECT COUNT(*) c FROM projects WHERE id = ?', 'proj-keep'), 1)
  assert.equal(count('SELECT COUNT(*) c FROM mcp_handoffs WHERE run_id = ?', 'run-k'), 1)
  assert.equal(count('SELECT COUNT(*) c FROM run_outputs WHERE run_id = ?', 'run-k'), 1)
  assert.equal(count('SELECT COUNT(*) c FROM room_positions WHERE room_id = ?', 'room-k'), 1)
  assert.equal(count('SELECT COUNT(*) c FROM delivery_verdicts WHERE pr_id = ?', 'pr-k'), 1)
  assert.equal(count('SELECT COUNT(*) c FROM delivery_receipts WHERE change_id = ?', 'chg-k'), 1)
  assert.equal(count('SELECT COUNT(*) c FROM inbox_decision_receipts WHERE request_id = ?', 'req-k'), 1)
  assert.equal(count('SELECT COUNT(*) c FROM manager_projects WHERE project = ?', 'proj-keep'), 1)
  assert.equal(count('SELECT COUNT(*) c FROM project_workspaces WHERE project_id = ?', 'proj-keep'), 1)
})

test('delete safely cleans up local workspace dirs including read-only .venv files', () => {
  const h = createHarness()
  const base = mkdtempSync(join(tmpdir(), 'wh-lifecycle-'))
  try {
    const workspaceRoot = join(base, 'workspaces')
    const outsideDir = join(base, 'outside')
    mkdirSync(outsideDir, { recursive: true })
    const outsideFile = join(outsideDir, 'keep.txt')
    writeFileSync(outsideFile, 'must survive')

    const pid = 'proj-clean'
    const dirs = [
      join(workspaceRoot, 'repos', pid),
      join(workspaceRoot, 'worktrees', pid),
      join(workspaceRoot, 'envs', pid, '.venv', 'bin'),
      join(workspaceRoot, pid),
    ]
    for (const d of dirs) mkdirSync(d, { recursive: true })
    writeFileSync(join(workspaceRoot, 'repos', pid, 'README.md'), 'hi')
    writeFileSync(join(workspaceRoot, 'worktrees', pid, 'agent.txt'), 'wt')
    writeFileSync(join(workspaceRoot, pid, 'state.json'), '{}')

    // Read-only venv file and directory
    const roFile = join(workspaceRoot, 'envs', pid, '.venv', 'bin', 'python')
    const roDir = join(workspaceRoot, 'envs', pid, '.venv', 'bin')
    writeFileSync(roFile, '#!/bin/sh\n')
    chmodSync(roFile, 0o444)
    chmodSync(roDir, 0o555)

    // Unrelated sibling project dir must survive
    const keepRepo = join(workspaceRoot, 'repos', 'proj-keep')
    mkdirSync(keepRepo, { recursive: true })
    writeFileSync(join(keepRepo, 'keep.md'), 'untouched')

    // Symlink inside worktrees pointing outside must not delete outside target
    const linkTarget = join(workspaceRoot, 'worktrees', pid, 'ext-link')
    symlinkSync(outsideDir, linkTarget)

    h.seedProject(pid, 'Clean App')
    const res = deleteProject(h.store.db, h.runStore, pid, 'Clean App', workspaceRoot)
    assert.deepEqual(res, { projectId: pid, deleted: true, removedPaths: 4 })

    assert.equal(existsSync(join(workspaceRoot, 'repos', pid)), false)
    assert.equal(existsSync(join(workspaceRoot, 'worktrees', pid)), false)
    assert.equal(existsSync(join(workspaceRoot, 'envs', pid)), false)
    assert.equal(existsSync(join(workspaceRoot, pid)), false)
    assert.equal(existsSync(join(keepRepo, 'keep.md')), true)
    assert.equal(existsSync(outsideFile), true)
  } finally {
    // Restore permissions just in case test failed early
    try {
      const binDir = join(base, 'workspaces', 'envs', 'proj-clean', '.venv', 'bin')
      if (existsSync(binDir)) chmodSync(binDir, 0o755)
    } catch {
      // ignore
    }
    rmSync(base, { recursive: true, force: true })
  }
})

test('delete rejects traversal project IDs when workspaceRoot is supplied', () => {
  const base = mkdtempSync(join(tmpdir(), 'wh-traversal-'))
  try {
    const workspaceRoot = join(base, 'workspaces')
    mkdirSync(workspaceRoot, { recursive: true })
    const secretFile = join(base, 'secret.txt')
    writeFileSync(secretFile, 'do not touch')

    for (const badId of ['..', '.', '../secret', 'a/b', 'a\\b', '']) {
      const h = createHarness()
      h.seedProject(badId, 'Evil')
      assert.throws(
        () => deleteProject(h.store.db, h.runStore, badId, 'Evil', workspaceRoot),
        (err) => err instanceof IntakeError && err.status === 422,
      )
      // DB row must remain untouched when validation rejects
      const row = h.store.db.prepare('SELECT id FROM projects WHERE id = ?').get(badId)
      assert.equal(row?.id, badId)
    }
    assert.equal(existsSync(secretFile), true)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
