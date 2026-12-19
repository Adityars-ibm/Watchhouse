## Why

Manual browser steps cannot guarantee task ownership, enforce budgets or recover a lost external response.

## What Changes

Dispatch and supervise bounded tasks across projects with recovery and handoff.

- The scheduler SHALL fence stale workers, honor project and profile limits and reconcile uncertain outcomes before retry.
- The service SHALL distinguish paused dispatch, a pending cancellation and a confirmed terminal result.

## Capabilities

### New Capabilities

- `run-control` — Dispatch and supervise bounded tasks across projects with recovery and handoff.

## Impact

Work package 04 · Codex + Neon. Planned paths include server/runs/, server/store/, src/runs/, tests/runs*.test.mjs. See the [work split](../../../docs/roadmap.md) and [product specification](../../../SPEC.md).
