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
  {
    version: 5,
    name: '005_delivery_and_research',
    sql: `
      CREATE TABLE IF NOT EXISTS delivery_traces (
        change_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        project_name TEXT NOT NULL,
        title TEXT NOT NULL,
        decision_id TEXT NOT NULL,
        parent_issue_id TEXT NOT NULL UNIQUE,
        parent_issue_open INTEGER NOT NULL DEFAULT 1 CHECK (parent_issue_open IN (0, 1)),
        stage TEXT NOT NULL CHECK (stage IN ('spec_pr', 'implementation_pr', 'merge_queue', 'archived', 'rolled_back')),
        risk_tier TEXT NOT NULL CHECK (risk_tier IN ('low', 'medium', 'high')),
        autonomy_level INTEGER NOT NULL CHECK (autonomy_level BETWEEN 0 AND 4),
        spec_approved INTEGER NOT NULL DEFAULT 0 CHECK (spec_approved IN (0, 1)),
        approved_spec_digest TEXT,
        pr_ids_json TEXT NOT NULL,
        implementation_prs_merged INTEGER NOT NULL DEFAULT 0 CHECK (implementation_prs_merged >= 0),
        implementation_prs_total INTEGER NOT NULL DEFAULT 0 CHECK (implementation_prs_total >= 0),
        archive_commit_sha TEXT,
        archived_once INTEGER NOT NULL DEFAULT 0 CHECK (archived_once IN (0, 1)),
        release_receipt_id TEXT,
        rollback_receipt_id TEXT,
        shadow_comparison_mode INTEGER NOT NULL DEFAULT 0 CHECK (shadow_comparison_mode IN (0, 1)),
        spec_drift_detected INTEGER NOT NULL DEFAULT 0 CHECK (spec_drift_detected IN (0, 1)),
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_delivery_traces_project
        ON delivery_traces (project_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS delivery_prs (
        pr_id TEXT PRIMARY KEY,
        change_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('spec', 'implementation', 'fast_path')),
        title TEXT NOT NULL,
        head_sha TEXT NOT NULL,
        base_sha TEXT NOT NULL,
        spec_digest TEXT NOT NULL,
        policy_version TEXT NOT NULL,
        ci_passed INTEGER NOT NULL DEFAULT 0 CHECK (ci_passed IN (0, 1)),
        peer_review_check TEXT NOT NULL CHECK (peer_review_check IN ('pending', 'passed', 'failed')),
        required_approvals INTEGER NOT NULL CHECK (required_approvals IN (1, 2)),
        eligible_approval_count INTEGER NOT NULL DEFAULT 0,
        unresolved_blockers_json TEXT NOT NULL,
        has_security_veto INTEGER NOT NULL DEFAULT 0 CHECK (has_security_veto IN (0, 1)),
        owner_decision_satisfied INTEGER NOT NULL DEFAULT 0 CHECK (owner_decision_satisfied IN (0, 1)),
        merge_queue_status TEXT NOT NULL CHECK (merge_queue_status IN ('not_queued', 'blocked', 'queued', 'merged', 'rejected')),
        stale_reason TEXT,
        merged_commit_sha TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_delivery_prs_change
        ON delivery_prs (change_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS delivery_verdicts (
        verdict_id TEXT PRIMARY KEY,
        pr_id TEXT NOT NULL,
        reviewer_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('qa', 'backend', 'ui', 'security', 'architect', 'manager', 'research')),
        is_independent INTEGER NOT NULL CHECK (is_independent IN (0, 1)),
        is_shadow INTEGER NOT NULL CHECK (is_shadow IN (0, 1)),
        is_contributor_or_alias INTEGER NOT NULL CHECK (is_contributor_or_alias IN (0, 1)),
        verdict TEXT NOT NULL CHECK (verdict IN ('approve', 'request_changes', 'veto')),
        head_sha TEXT NOT NULL,
        base_sha TEXT NOT NULL,
        spec_digest TEXT NOT NULL,
        policy_version TEXT NOT NULL,
        scope_checked TEXT NOT NULL,
        omissions_json TEXT NOT NULL,
        eligible INTEGER NOT NULL CHECK (eligible IN (0, 1)),
        ineligibility_reason TEXT,
        recorded_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_delivery_verdicts_pr
        ON delivery_verdicts (pr_id, recorded_at ASC);

      CREATE TABLE IF NOT EXISTS delivery_receipts (
        receipt_id TEXT PRIMARY KEY,
        change_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('shadow_verdict', 'queued_merge', 'merged', 'archived', 'rolled_back')),
        candidate_sha TEXT NOT NULL,
        spec_digest TEXT NOT NULL,
        actor TEXT NOT NULL CHECK (actor IN ('merge_service', 'owner')),
        summary TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_delivery_receipts_change
        ON delivery_receipts (change_id, recorded_at DESC);

      CREATE TABLE IF NOT EXISTS delivery_idempotency (
        idempotency_key TEXT PRIMARY KEY,
        operation TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS research_feeds (
        feed_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        source_kind TEXT NOT NULL CHECK (source_kind IN ('rss', 'repo_releases', 'metrics', 'manual')),
        schedule_owner TEXT NOT NULL,
        autonomy_required INTEGER NOT NULL CHECK (autonomy_required IN (1, 4)),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        last_content_hash TEXT,
        last_checked_at TEXT,
        quiet_no_change INTEGER NOT NULL DEFAULT 0 CHECK (quiet_no_change IN (0, 1)),
        runs_submitted INTEGER NOT NULL DEFAULT 0 CHECK (runs_submitted >= 0)
      );

      CREATE INDEX IF NOT EXISTS idx_research_feeds_project
        ON research_feeds (project_id);

      CREATE TABLE IF NOT EXISTS research_pitches (
        pitch_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        project_name TEXT NOT NULL,
        title TEXT NOT NULL,
        normalized_signal_key TEXT NOT NULL,
        reach REAL NOT NULL,
        impact REAL NOT NULL,
        confidence REAL NOT NULL,
        effort REAL NOT NULL CHECK (effort > 0),
        score REAL NOT NULL,
        unblocks_existing_work INTEGER NOT NULL DEFAULT 0 CHECK (unblocks_existing_work IN (0, 1)),
        assumptions_json TEXT NOT NULL,
        counterevidence_json TEXT NOT NULL,
        reversible_experiment TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('shortlisted', 'backlog_overflow', 'sent_to_planning', 'declined', 'reconsideration')),
        linked_decision_id TEXT,
        corroborating_sources_json TEXT NOT NULL,
        untrusted_external INTEGER NOT NULL DEFAULT 1 CHECK (untrusted_external = 1),
        direct_implementation_blocked INTEGER NOT NULL DEFAULT 1 CHECK (direct_implementation_blocked = 1),
        week_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (project_id, normalized_signal_key)
      );

      CREATE INDEX IF NOT EXISTS idx_research_pitches_project_status
        ON research_pitches (project_id, status, week_key);

      CREATE TABLE IF NOT EXISTS research_budgets (
        project_id TEXT NOT NULL,
        week_key TEXT NOT NULL,
        open_cap INTEGER NOT NULL DEFAULT 3 CHECK (open_cap >= 0),
        weekly_cap INTEGER NOT NULL DEFAULT 3 CHECK (weekly_cap >= 0),
        spend_usd REAL NOT NULL DEFAULT 0 CHECK (spend_usd >= 0),
        spend_cap_usd REAL NOT NULL DEFAULT 10 CHECK (spend_cap_usd >= 0),
        tokens_used INTEGER NOT NULL DEFAULT 0 CHECK (tokens_used >= 0),
        token_cap INTEGER NOT NULL DEFAULT 250000 CHECK (token_cap >= 0),
        agent_spend_usd REAL NOT NULL DEFAULT 0 CHECK (agent_spend_usd >= 0),
        agent_spend_cap_usd REAL NOT NULL DEFAULT 10 CHECK (agent_spend_cap_usd >= 0),
        agent_tokens_used INTEGER NOT NULL DEFAULT 0 CHECK (agent_tokens_used >= 0),
        agent_token_cap INTEGER NOT NULL DEFAULT 250000 CHECK (agent_token_cap >= 0),
        PRIMARY KEY (project_id, week_key)
      );

      CREATE TABLE IF NOT EXISTS research_scorecards (
        agent_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        evaluated_examples INTEGER NOT NULL DEFAULT 0 CHECK (evaluated_examples >= 0),
        useful_findings INTEGER NOT NULL DEFAULT 0 CHECK (useful_findings >= 0),
        missed_defects INTEGER NOT NULL DEFAULT 0 CHECK (missed_defects >= 0),
        false_positives INTEGER NOT NULL DEFAULT 0 CHECK (false_positives >= 0),
        cost_per_finding_usd REAL NOT NULL DEFAULT 0 CHECK (cost_per_finding_usd >= 0),
        advisory_only INTEGER NOT NULL DEFAULT 1 CHECK (advisory_only = 1 AND auto_promotion_allowed = 0),
        auto_promotion_allowed INTEGER NOT NULL DEFAULT 0 CHECK (auto_promotion_allowed = 0),
        PRIMARY KEY (agent_id, project_id)
      );

      CREATE INDEX IF NOT EXISTS idx_research_scorecards_project
        ON research_scorecards (project_id);

      CREATE TABLE IF NOT EXISTS research_idempotency (
        idempotency_key TEXT PRIMARY KEY,
        operation TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 6,
    name: 'project_onboarding',
    sql: `
      CREATE TABLE project_intake (
        project_id TEXT PRIMARY KEY REFERENCES projects(id),
        owner_id TEXT NOT NULL, goal TEXT NOT NULL, repository_id TEXT,
        review_json TEXT, room_id TEXT,
        UNIQUE(owner_id, repository_id)
      );
      CREATE TABLE onboarding_receipts (
        owner_id TEXT NOT NULL, operation TEXT NOT NULL, request_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL, result_id TEXT NOT NULL,
        PRIMARY KEY(owner_id, operation, request_key)
      );
    `,
  },
  {
    version: 7,
    name: 'team_work',
    sql: `CREATE TABLE team_work (
      run_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, room_id TEXT NOT NULL,
      stage TEXT NOT NULL, agent_id TEXT NOT NULL, profile_id TEXT NOT NULL,
      source_run TEXT, output TEXT, approved INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX team_room ON team_work(project_id,room_id);`,
  },
  {
    version: 8,
    name: '008_runtime_provider',
    sql: `
      CREATE TABLE IF NOT EXISTS runtime_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        provider TEXT NOT NULL CHECK (provider IN ('bob', 'dam')),
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 9,
    name: '009_run_details',
    sql: `
      CREATE TABLE IF NOT EXISTS run_outputs (
        run_id TEXT PRIMARY KEY,
        final_text TEXT NOT NULL,
        output_truncated INTEGER NOT NULL DEFAULT 0,
        input_summary_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      ALTER TABLE mcp_handoffs ADD COLUMN details_json TEXT;
    `,
  },
  {
    version: 10,
    name: '010_governance_wave_a',
    sql: `
      CREATE TABLE IF NOT EXISTS ledger_events (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        sequence INTEGER NOT NULL CHECK (sequence >= 1),
        prev_hash TEXT NOT NULL,
        event_hash TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_kind TEXT NOT NULL CHECK (actor_kind IN ('owner', 'agent', 'supervisor', 'system', 'viewer')),
        actor_display_name TEXT,
        correlation_id TEXT,
        source TEXT NOT NULL,
        action TEXT NOT NULL,
        event_type TEXT NOT NULL,
        summary TEXT NOT NULL,
        stated_rationale TEXT,
        result TEXT NOT NULL CHECK (result IN ('allowed', 'denied', 'succeeded', 'failed', 'unknown', 'blocked', 'recorded')),
        evidence_refs_json TEXT NOT NULL,
        high_risk INTEGER NOT NULL DEFAULT 0 CHECK (high_risk IN (0, 1)),
        gap_json TEXT,
        is_tombstoned INTEGER NOT NULL DEFAULT 0 CHECK (is_tombstoned IN (0, 1)),
        tombstoned_at TEXT,
        pinned_versions_json TEXT NOT NULL,
        payload_json TEXT,
        redacted_fields_json TEXT NOT NULL,
        UNIQUE (project_id, sequence),
        UNIQUE (project_id, idempotency_key)
      );

      CREATE INDEX IF NOT EXISTS idx_ledger_events_project_seq
        ON ledger_events (project_id, sequence ASC);

      CREATE INDEX IF NOT EXISTS idx_ledger_events_project_time
        ON ledger_events (project_id, timestamp DESC);

      CREATE INDEX IF NOT EXISTS idx_ledger_events_project_corr
        ON ledger_events (project_id, correlation_id);

      CREATE INDEX IF NOT EXISTS idx_ledger_events_project_filter
        ON ledger_events (project_id, source, event_type, result);

      CREATE TABLE IF NOT EXISTS ledger_corrections (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        event_id TEXT NOT NULL REFERENCES ledger_events(id),
        idempotency_key TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_kind TEXT NOT NULL CHECK (actor_kind IN ('owner', 'agent', 'supervisor', 'system', 'viewer')),
        actor_display_name TEXT,
        reason TEXT NOT NULL,
        corrected_fields_json TEXT NOT NULL,
        evidence_refs_json TEXT NOT NULL,
        UNIQUE (project_id, idempotency_key)
      );

      CREATE INDEX IF NOT EXISTS idx_ledger_corrections_project_event
        ON ledger_corrections (project_id, event_id, timestamp ASC);

      CREATE TABLE IF NOT EXISTS ledger_retention_policies (
        project_id TEXT PRIMARY KEY,
        retention_days INTEGER NOT NULL DEFAULT 365 CHECK (retention_days > 0),
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_pruned_at TEXT,
        tombstoned_event_count INTEGER NOT NULL DEFAULT 0 CHECK (tombstoned_event_count >= 0)
      );

      CREATE TABLE IF NOT EXISTS viewer_grants (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        label TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        token_prefix TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'expired')),
        issued_by TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        expires_at TEXT,
        revoked_at TEXT,
        revoked_by TEXT,
        revoke_reason TEXT,
        last_used_at TEXT,
        idempotency_key TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_viewer_grants_project
        ON viewer_grants (project_id, issued_at DESC);

      CREATE INDEX IF NOT EXISTS idx_viewer_grants_token_hash
        ON viewer_grants (token_hash);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_viewer_grants_project_idem
        ON viewer_grants (project_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS evaluation_rubrics (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        role TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version >= 1),
        status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'superseded')),
        dimensions_json TEXT NOT NULL,
        min_evidence_weight_percent INTEGER NOT NULL,
        require_verified_outcome INTEGER NOT NULL CHECK (require_verified_outcome IN (0, 1)),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        approved_by TEXT,
        published_at TEXT,
        ledger_event_id TEXT,
        UNIQUE (project_id, role, version)
      );

      CREATE INDEX IF NOT EXISTS idx_evaluation_rubrics_project_role
        ON evaluation_rubrics (project_id, role, version DESC);

      CREATE TABLE IF NOT EXISTS agent_evaluations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        agent_profile_id TEXT NOT NULL,
        agent_display_name TEXT NOT NULL,
        binding_id TEXT,
        role TEXT NOT NULL,
        rubric_id TEXT NOT NULL,
        rubric_version INTEGER NOT NULL,
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('scored', 'insufficient_evidence', 'disputed', 'corrected')),
        outcome_verification TEXT NOT NULL CHECK (outcome_verification IN ('verified', 'unverified', 'failed')),
        evidence_coverage_percent REAL NOT NULL,
        min_required_coverage_percent REAL NOT NULL,
        excluded_dimensions_json TEXT NOT NULL,
        raw_weighted_total REAL,
        normalized_total_score REAL,
        score_withheld_reason TEXT,
        dimensions_json TEXT NOT NULL,
        critical_incidents_json TEXT NOT NULL,
        scoring_mode TEXT NOT NULL CHECK (scoring_mode IN ('deterministic', 'human_calibrated')),
        calibration_note TEXT,
        disputes_json TEXT NOT NULL DEFAULT '[]',
        pinned_versions_json TEXT NOT NULL,
        auto_permission_grant INTEGER NOT NULL DEFAULT 0 CHECK (auto_permission_grant = 0),
        auto_reviewer_promotion INTEGER NOT NULL DEFAULT 0 CHECK (auto_reviewer_promotion = 0),
        auto_personality_rewrite INTEGER NOT NULL DEFAULT 0 CHECK (auto_personality_rewrite = 0),
        visibility TEXT NOT NULL DEFAULT 'owner_only' CHECK (visibility = 'owner_only'),
        evaluated_at TEXT NOT NULL,
        ledger_event_id TEXT,
        idempotency_key TEXT,
        original_snapshot_json TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_agent_evaluations_project_agent
        ON agent_evaluations (project_id, agent_profile_id, evaluated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_agent_evaluations_project_role
        ON agent_evaluations (project_id, role, evaluated_at DESC);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_evaluations_project_idem
        ON agent_evaluations (project_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS evaluation_corrections (
        id TEXT PRIMARY KEY,
        evaluation_id TEXT NOT NULL REFERENCES agent_evaluations(id),
        project_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        previous_total_score REAL,
        corrected_total_score REAL,
        previous_status TEXT NOT NULL CHECK (previous_status IN ('scored', 'insufficient_evidence', 'disputed', 'corrected')),
        corrected_status TEXT NOT NULL CHECK (corrected_status IN ('scored', 'insufficient_evidence', 'disputed', 'corrected')),
        changed_dimensions_json TEXT NOT NULL,
        reason TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_kind TEXT NOT NULL CHECK (actor_kind IN ('owner', 'agent', 'supervisor', 'system', 'viewer')),
        actor_display_name TEXT,
        evidence_refs_json TEXT NOT NULL,
        ledger_event_id TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (project_id, idempotency_key)
      );

      CREATE INDEX IF NOT EXISTS idx_evaluation_corrections_eval
        ON evaluation_corrections (project_id, evaluation_id, created_at ASC);
    `,
  },
  {
    version: 11,
    name: '011_owner_auth_settings',
    sql: `
      CREATE TABLE IF NOT EXISTS owner_auth_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        secret_salt TEXT NOT NULL,
        secret_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 12,
    name: '012_owner_sessions',
    sql: `
      CREATE TABLE IF NOT EXISTS owner_sessions (
        token_hash TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        remember INTEGER NOT NULL DEFAULT 0,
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
