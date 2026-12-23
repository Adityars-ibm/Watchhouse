# Issue #1 Wave A — Audit Ledger, Human Governance, and Agent Evaluations

## Why

Watchhouse coordinates multi-agent planning, execution, memory, inbox decisions, rooms, and delivery across seven subsystems, but audit records currently live in separate legacy tables without tamper verification, unified plain-language timelines, scoped read-only exports, or evidence-grounded evaluations. Owners need verifiable accountability before delegating higher autonomy, while keeping evaluations advisory and strictly separated from permissions or agent identity.

## What Changes

- Add an append-only, project-scoped, SHA-256 hash-chained `ledger_events` table with monotonic sequences, idempotency deduplication, pinned version snapshots, gap/unknown markers, append-only `ledger_corrections`, and default 365-day retention tombstoning (`ledger_retention_policies`). Preserve legacy `audit_events` and `activity_events` tables and dual-write from all 7 subsystems. Fail closed for high-risk actions if ledger persistence fails.
- Add human governance timelines, control records (approval, freeze, unfreeze, revoke, rollback, pause, resume) with scope, impact, and verification status, zero-dependency server exporters (Markdown, standalone HTML, built-in PDF 1.4), and project-scoped revocable hashed viewer grants (`viewer_grants`). Enforce blind-submission masking until reveal and clarify BUG-016 review-approval policy (`fast_path` 1 approval strictly for non-functional low-risk changes; 2 independent approvals from any active non-author role for functional/spec PRs).
- Add owner-reviewable v1 evaluation rubrics (`evaluation_rubrics`) across all 8 `RegistryRole` values using the 7-dimension 100-pt default weights, starting in `draft` until Approve & Publish. Compute deterministic scores first with optional human calibration, disputes, and append-only `evaluation_corrections`. Withhold scores as `insufficient_evidence` when outcomes are unverified or `<60%` of rubric weight has evidence, re-normalize `not_applicable` metrics explicitly, surface critical governance incidents independently of total score, forbid automatic permission/promotion/personality changes, and restrict reads to owners in Wave A.
- Add one new top-level `Governance` UI tab with 4 internal sub-tabs: `Timeline & Audit`, `Controls & Exports`, `Access & Retention`, and `Evaluations & Rubrics`.

## Capabilities

### New Capabilities

- `audit-ledger` — Append-only hash-chained project ledger, dual-write hooks, fail-closed high-risk writes, redaction, corrections, and retention tombstoning.
- `human-governance` — Searchable plain-language timelines, control receipts, zero-dependency exports, project-scoped revocable viewer grants, blind-submission masking, and BUG-016 approval policy.
- `agent-evaluations` — Draft/publish role rubrics, deterministic scoring with withholding and re-normalization, critical incident independence, disputes, append-only corrections, and owner-only visibility.

## Impact

Adds shared contracts (`contracts/governance-v1.ts`, `contracts/governance-fixtures.ts`, `contracts/GOVERNANCE-README.md`), SQLite migrations, ledger store, dual-write hooks across 7 subsystems, governance and evaluation REST routes, zero-dependency MD/HTML/PDF 1.4 exporters, and the `Governance` UI tab. Packages `13`–`14` are deferred to Wave B. No new runtime dependencies, automatic permission grants, reviewer promotions, or personality/memory rewrites are introduced.
