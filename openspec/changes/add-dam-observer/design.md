## Context

The CLI helper can ask a question, but a browser needs a reliable view that never exposes DAM credentials or starts a run.

**Dependencies** — None.

## Goals / Non-Goals

Serve an authorized, read-only view of existing DAM agents and runs. Existing simulation behavior stays available for regression checks. This package grants no production access or permission to change external systems.

## Decisions

Use a server-side adapter with an injected CLI runner, explicit binding allowlist and sanitizing mapper. Run a background parallel poller with per-project cached snapshots instead of executing CLI subprocesses per HTTP request: measured single-call latencies on server `0.3.7` (`approval list` ~1.45s, `agent list` ~1.81s, `session list` ~3.96s) breach the 15s p95 target when run sequentially. Parse `stdout` strictly and ignore CLI version-skew warnings written to `stderr`. Use `dam approval list --status pending --json` for DAM-level HITL blockers. Start with fixture replay. Inventory is not project membership. Accept unbound records only in private discovery tooling. Do not forward `session.title` verbatim (it contains the truncated first user prompt) and collect no `session show` transcript by default.

## Risks / Trade-offs

Unknown CLI versions can change output or emit warnings to `stderr` (observed with CLI `0.3.5` against server `0.3.7`). Never merge `stderr` into JSON parsing, reject unknown shapes, record capability gaps (`dam app`, `dam agent kept`) and keep the provider offline until the adapter recognizes them.

## Verification and rollback

Exercise every [scenario](specs/dam-observer/spec.md) and retain reproducible, sanitized evidence. Record external verification separately from mocked checks. If acceptance fails, keep the capability disabled, preserve the last verified state and reconcile any in-flight effects before retry.
