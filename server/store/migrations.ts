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
