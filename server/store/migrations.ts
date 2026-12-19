import type { DatabaseSync } from 'node:sqlite'

export type Migration = {
  version: number
  name: string
  sql: string
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: '001_initial_registry',
    sql: `
      CREATE TABLE IF NOT EXISTS registry_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        revision INTEGER NOT NULL,
        autonomy_level INTEGER NOT NULL DEFAULT 0,
        risk_tier TEXT NOT NULL,
        limits_json TEXT NOT NULL,
        credential_refs_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        name TEXT NOT NULL,
        summary TEXT NOT NULL,
        has_example INTEGER NOT NULL,
        has_regression_test INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        revision INTEGER NOT NULL,
        default_role TEXT NOT NULL,
        personality_json TEXT NOT NULL,
        preset TEXT NOT NULL,
        skills_json TEXT NOT NULL,
        max_concurrent_runs INTEGER NOT NULL,
        reserved_review_percent INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bindings (
        binding_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        dam_agent_id TEXT NOT NULL,
        role TEXT NOT NULL,
        flavour_json TEXT NOT NULL,
        review_mode TEXT NOT NULL,
        status TEXT NOT NULL,
        isolation_json TEXT NOT NULL,
        pinned_revision INTEGER NOT NULL,
        retired_at TEXT,
        retirement_reason TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS binding_leases (
        lease_id TEXT PRIMARY KEY,
        binding_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
        opened_at TEXT NOT NULL,
        closed_at TEXT,
        close_reason TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_binding_leases_binding_status
        ON binding_leases (binding_id, status);

      CREATE TABLE IF NOT EXISTS registry_revisions (
        revision INTEGER PRIMARY KEY,
        idempotency_key TEXT,
        snapshot_json TEXT NOT NULL,
        diff_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        key TEXT PRIMARY KEY,
        operation TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_type TEXT NOT NULL,
        revision INTEGER NOT NULL,
        binding_id TEXT,
        project_id TEXT,
        actor_id TEXT,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: '002_run_control',
    sql: `
      CREATE TABLE IF NOT EXISTS project_control_state (
        project_id TEXT PRIMARY KEY,
        dispatch_state TEXT NOT NULL DEFAULT 'active' CHECK (dispatch_state IN ('active', 'paused', 'frozen')),
        sequence INTEGER NOT NULL DEFAULT 0,
        spend_usd REAL NOT NULL DEFAULT 0,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        zero_cost_model INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS run_assignments (
        assignment_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        binding_id TEXT NOT NULL,
        task_label TEXT NOT NULL,
        room TEXT,
        is_review_task INTEGER NOT NULL DEFAULT 0,
        estimated_spend_usd REAL NOT NULL DEFAULT 0,
        estimated_tokens INTEGER NOT NULL DEFAULT 0,
        pinned_revision INTEGER NOT NULL,
        status TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        assignment_id TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        binding_id TEXT NOT NULL,
        dam_session_id TEXT,
        task_label TEXT NOT NULL,
        room TEXT,
        is_review_task INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL,
        blocker TEXT,
        pinned_revision INTEGER NOT NULL,
        lease_owner TEXT,
        lease_fencing_token INTEGER,
        lease_expires_at TEXT,
        requires_reconciliation INTEGER NOT NULL DEFAULT 0,
        cancel_requested_at TEXT,
        terminal_confirmed_at TEXT,
        last_tool_summary TEXT,
        handoff_summary TEXT,
        spend_usd REAL NOT NULL DEFAULT 0,
        spend_cap_usd REAL NOT NULL,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        token_cap INTEGER NOT NULL,
        zero_cost_model INTEGER NOT NULL DEFAULT 0,
        started_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_runs_project_state
        ON runs (project_id, state);

      CREATE INDEX IF NOT EXISTS idx_runs_profile_state
        ON runs (profile_id, state);

      CREATE TABLE IF NOT EXISTS run_budget_reservations (
        reservation_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL,
        reserved_spend_usd REAL NOT NULL DEFAULT 0,
        reserved_tokens INTEGER NOT NULL DEFAULT 0,
        settled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        settled_at TEXT
      );

      CREATE TABLE IF NOT EXISTS run_inbox (
        inbox_id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        project_id TEXT,
        run_id TEXT,
        payload_hash TEXT NOT NULL,
        receipt_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS run_outbox (
        outbox_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'in_flight', 'acknowledged', 'reconciling', 'failed')),
        lease_fencing_token INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_run_outbox_status_created
        ON run_outbox (status, created_at);

      CREATE TABLE IF NOT EXISTS activity_events (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        timestamp TEXT NOT NULL,
        kind TEXT NOT NULL,
        actor TEXT NOT NULL CHECK (actor IN ('owner', 'supervisor', 'agent_mcp')),
        run_id TEXT,
        binding_id TEXT,
        summary TEXT NOT NULL,
        UNIQUE(project_id, sequence)
      );

      CREATE INDEX IF NOT EXISTS idx_activity_events_project_seq
        ON activity_events (project_id, sequence DESC);

      CREATE TABLE IF NOT EXISTS mcp_handoffs (
        idempotency_key TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        assignment_id TEXT NOT NULL,
        binding_id TEXT NOT NULL,
        lease_fencing_token INTEGER NOT NULL,
        status TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 3,
    name: '003_memory_and_inbox',
    sql: `
      CREATE TABLE IF NOT EXISTS memory_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        index_rebuilt_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_records (
        id TEXT PRIMARY KEY,
        layer TEXT NOT NULL CHECK (layer IN ('private_note', 'assignment_handoff', 'project_decision', 'org_lesson')),
        kind TEXT NOT NULL,
        project_id TEXT,
        binding_id TEXT,
        assignment_id TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        confidence TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
        trust_status TEXT NOT NULL CHECK (trust_status IN ('untrusted_evidence', 'reviewed', 'superseded', 'expired')),
        policy_write_blocked INTEGER NOT NULL DEFAULT 0,
        sources_json TEXT NOT NULL,
        verified_progress_json TEXT NOT NULL,
        failed_options_json TEXT NOT NULL,
        open_questions_json TEXT NOT NULL,
        next_check TEXT,
        supersedes_id TEXT,
        superseded_by_id TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        reviewed_by TEXT,
        reviewed_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_memory_records_scope
        ON memory_records (project_id, layer, trust_status);

      CREATE TABLE IF NOT EXISTS memory_search_index (
        record_id TEXT PRIMARY KEY,
        project_id TEXT,
        layer TEXT NOT NULL,
        searchable_text TEXT NOT NULL,
        rebuilt_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_idempotency (
        idempotency_key TEXT PRIMARY KEY,
        operation TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS drift_conflicts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        observed_code_ref_json TEXT NOT NULL,
        approved_spec_ref_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('unresolved', 'resolved')),
        detected_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_drift_conflicts_project_status
        ON drift_conflicts (project_id, status);

      CREATE TABLE IF NOT EXISTS onboarding_reports (
        project_id TEXT PRIMARY KEY,
        scanned_at TEXT NOT NULL,
        read_only INTEGER NOT NULL DEFAULT 1 CHECK (read_only = 1),
        architecture_summary_json TEXT NOT NULL,
        dependencies_json TEXT NOT NULL,
        test_entry_points_json TEXT NOT NULL,
        risks_json TEXT NOT NULL,
        unverified_inferences_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS inbox_requests (
        id TEXT PRIMARY KEY,
        dedupe_key TEXT UNIQUE,
        project_id TEXT NOT NULL,
        project_name TEXT NOT NULL,
        priority TEXT NOT NULL,
        risk_category TEXT NOT NULL,
        status TEXT NOT NULL,
        title TEXT NOT NULL,
        what_is_blocked TEXT NOT NULL,
        what_was_tried_json TEXT NOT NULL,
        parallel_work_continuing_json TEXT NOT NULL,
        exact_decision TEXT NOT NULL,
        options_json TEXT NOT NULL,
        effort_estimate TEXT NOT NULL,
        deadline_at TEXT NOT NULL,
        expired INTEGER NOT NULL DEFAULT 0,
        pre_authorized_reversible_fallback TEXT,
        fallback_owner TEXT,
        revisit_at TEXT,
        secure_provider_url TEXT,
        verification_json TEXT NOT NULL,
        linked_run_ids_json TEXT NOT NULL,
        escalated INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_inbox_requests_project_status
        ON inbox_requests (project_id, status);

      CREATE TABLE IF NOT EXISTS inbox_decision_receipts (
        receipt_id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        payload_hash TEXT NOT NULL,
        option_id TEXT NOT NULL,
        actor TEXT NOT NULL,
        verified INTEGER NOT NULL,
        resume_dispatched INTEGER NOT NULL,
        resume_command_id TEXT UNIQUE,
        recorded_at TEXT NOT NULL,
        summary TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_receipts_one_resume_per_request
        ON inbox_decision_receipts (request_id)
        WHERE resume_dispatched = 1;
    `,
  },
  {
    version: 4,
    name: '004_design_rooms',
    sql: `
      CREATE TABLE IF NOT EXISTS design_rooms (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        project_name TEXT NOT NULL,
        work_ref TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('planning', 'architecture', 'demo', 'retrospective')),
        title TEXT NOT NULL,
        question TEXT NOT NULL,
        presenter_id TEXT NOT NULL,
        presenter_evidence_json TEXT NOT NULL,
        required_roles_json TEXT NOT NULL,
        challenger_id TEXT NOT NULL,
        deadline_at TEXT NOT NULL,
        outcome_rule TEXT NOT NULL,
        phase TEXT NOT NULL CHECK (phase IN ('blind_round_1', 'revealed_round_1', 'rebuttal_round_2', 'decided', 'deadlocked_escalated')),
        round INTEGER NOT NULL CHECK (round IN (1, 2)),
        escalated_inbox_request_id TEXT,
        implementation_paused_for_spec INTEGER NOT NULL DEFAULT 0,
        spec_amendment_requested INTEGER NOT NULL DEFAULT 0,
        requires_re_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_design_rooms_project
        ON design_rooms (project_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS room_positions (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        round INTEGER NOT NULL CHECK (round IN (1, 2)),
        participant_id TEXT NOT NULL,
        role TEXT NOT NULL,
        is_challenger INTEGER NOT NULL DEFAULT 0,
        stance TEXT NOT NULL CHECK (stance IN ('accept', 'revise', 'defer', 'decline', 'veto')),
        severity TEXT NOT NULL CHECK (severity IN ('info', 'concern', 'blocker')),
        summary TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        proposed_action TEXT,
        submitted_at TEXT NOT NULL,
        UNIQUE (room_id, round, participant_id)
      );

      CREATE INDEX IF NOT EXISTS idx_room_positions_room_round
        ON room_positions (room_id, round, submitted_at ASC);

      CREATE TABLE IF NOT EXISTS room_demo_feedback (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        author_id TEXT NOT NULL,
        role TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('blocker', 'task', 'follow_up', 'declined', 'scope_change')),
        summary TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        reopens_spec_gate INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_room_demo_feedback_room
        ON room_demo_feedback (room_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS room_decisions (
        decision_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL UNIQUE,
        outcome TEXT NOT NULL CHECK (outcome IN ('accept', 'revise', 'defer', 'decline')),
        rationale TEXT NOT NULL,
        dissent_json TEXT NOT NULL,
        revisit_trigger TEXT,
        decided_by TEXT NOT NULL,
        decided_at TEXT NOT NULL,
        action_items_json TEXT NOT NULL,
        pr_vote_authority INTEGER NOT NULL DEFAULT 0 CHECK (pr_vote_authority = 0)
      );

      CREATE TABLE IF NOT EXISTS room_issue_intents (
        intent_id TEXT PRIMARY KEY,
        decision_id TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL,
        room_id TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status = 'queued_for_08'),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_room_issue_intents_project
        ON room_issue_intents (project_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS room_idempotency_keys (
        idempotency_key TEXT PRIMARY KEY,
        operation TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
]

export function runMigrations(db: DatabaseSync, clock: () => number = Date.now): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `)

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version: number }>
  const appliedVersions = new Set(appliedRows.map((row) => row.version))

  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  )

  for (const migration of MIGRATIONS) {
    if (appliedVersions.has(migration.version)) {
      continue
    }
    const nowIso = new Date(clock()).toISOString()
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(migration.sql)
      insertMigration.run(migration.version, migration.name, nowIso)
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }

  const metaRow = db.prepare('SELECT id FROM registry_meta WHERE id = 1').get()
  if (!metaRow) {
    db.prepare(
      'INSERT INTO registry_meta (id, revision, updated_at) VALUES (1, 0, ?)',
    ).run(new Date(clock()).toISOString())
  }
}
