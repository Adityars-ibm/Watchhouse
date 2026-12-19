## Context

Manual browser steps cannot guarantee task ownership, enforce budgets or recover a lost external response.

**Dependencies** — 01, 03 and 02 for controls.

## Goals / Non-Goals

Dispatch and supervise bounded tasks across projects with recovery and handoff. Existing simulation behavior stays available for regression checks. This package dispatches and cancels bounded DAM runs in approved sandbox bindings only; it grants no production deployment or GitHub merge authority.

## Decisions

Use durable assignments, transactional inbox and outbox, project sequence, idempotency keys, capacity reservations and expiring fenced leases. Track token usage via `dam metrics`/`telemetry` alongside `dam spend` because internal zero-cost models report `costMicros: 0`. Use per-agent scoped MCP connections (`dam connection`) for structured agent-to-Watchhouse callbacks instead of scraping stdout. Commands require authenticated operator intent, policy evaluation and a receipt. Reconcile provider state before retry. Start with a fake adapter, then a designated sandbox.

## Risks / Trade-offs

A provider can accept work before a local crash. Unknown acceptance parks the assignment until reconciliation. Never infer a safe retry from elapsed time.

## Verification and rollback

Exercise every [scenario](specs/run-control/spec.md) and retain reproducible, sanitized evidence. Record external verification separately from mocked checks. If acceptance fails, keep the capability disabled, preserve the last verified state and reconcile any in-flight effects before retry.
