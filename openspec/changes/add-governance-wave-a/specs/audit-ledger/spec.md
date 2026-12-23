# Audit ledger

## Purpose

Provide an append-only, project-scoped, tamper-evident audit ledger across all Watchhouse subsystems with strict redaction, fail-closed high-risk enforcement, append-only corrections, and chain-preserving retention tombstoning.

## ADDED Requirements

### Requirement: Append-only hash-chained ledger events
The system SHALL persist unified `ledger_events` records with project-scoped monotonic `sequence`, SHA-256 `prev_hash` and `event_hash` chaining from `GENESIS`, `idempotency_key` deduplication, typed actor, correlation ID, source, action, event type, plain-language summary, redacted rationale, result, evidence refs, `highRisk`, gap markers, `isTombstoned`, and `pinnedVersions`.

#### Scenario: Idempotent dual-write append
- **WHEN** a subsystem submits the same `projectId` and `idempotencyKey` twice
- **THEN** exactly one row exists in `ledger_events` with the original `sequence` and `eventHash` and no duplicate chain entry is created

#### Scenario: Tamper detection on modified history
- **WHEN** any stored event hash or `prev_hash` link is altered out-of-band and verification runs
- **THEN** `verifyChain` reports `valid: false` with the first `brokenAtSequence` and failure reason

### Requirement: Legacy table compatibility and dual-write
Legacy `audit_events` and `activity_events` tables SHALL remain intact and receive dual-writes alongside `ledger_events` from all 7 subsystems (`registry`, `runs`, `memory`, `inbox`, `rooms`, `delivery`, and `manager`).

#### Scenario: Subsystem writes preserve legacy tables
- **WHEN** any of the 7 subsystems records an auditable action
- **THEN** both the legacy table entry and the unified `ledger_events` entry are persisted with matching correlation metadata

### Requirement: Fail-closed high-risk writes
Any action marked `highRisk: true` SHALL fail closed and MUST NOT produce its external or state-mutating effect if appending the corresponding `ledger_events` record fails.

#### Scenario: Ledger failure blocks high-risk action
- **WHEN** an owner or agent triggers a high-risk operation and the ledger store throws a write error
- **THEN** the operation aborts without applying the effect and returns an explicit failure error

### Requirement: Append-only corrections
The system SHALL record post-hoc clarifications and factual fixes in `ledger_corrections` referencing the original `eventId` without mutating or deleting the original `ledger_events` row.

#### Scenario: Correction preserves original record
- **WHEN** an owner appends a correction to event `evt-atlas-0004`
- **THEN** the original `evt-atlas-0004` sequence, payload, and `eventHash` remain unchanged and the correction is returned alongside it in timeline reads

### Requirement: Strict redaction of sensitive content
The ledger SHALL strip or redact secrets, tokens, raw prompts, private reasoning, and private notes before persisting any event, correction, or payload.

#### Scenario: Secret pattern blocked before persistence
- **WHEN** an append input contains a token-like secret or raw prompt field
- **THEN** the sensitive value is excluded prior to storage, recorded in `redactedFields`, and marked with a `redacted_secret` gap marker when applicable

### Requirement: Retention tombstoning preserves chain integrity
Each project SHALL have a `ledger_retention_policies` record defaulting to `365` days. When retention expiry executes, expired event payloads and rationales SHALL be replaced with tombstones (`isTombstoned: true`, `payload: null`) while preserving `sequence`, `prev_hash`, `event_hash`, and structural metadata.

#### Scenario: Expired event remains hash-verifiable
- **WHEN** a retention sweep tombstones an event older than the project's retention window
- **THEN** its payload is redacted to `null`, `isTombstoned` is set to `true`, and `verifyChain` still returns `valid: true`
