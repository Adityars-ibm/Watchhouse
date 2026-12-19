## Why

Scripted votes demonstrate behavior but cannot authorize code changes. Repository enforcement must bind evidence to the exact candidate.

## What Changes

Enforce OpenSpec-first development and independently verified GitHub delivery.

- The service SHALL link every delivery PR to an approved change and preserve one parent issue and one final archive per accepted change.
- Each spec and implementation PR SHALL require two distinct eligible current approvals, green trusted checks, no unresolved blocker or veto and all relevant owner decisions.

## Capabilities

### New Capabilities

- `governed-delivery` — Enforce OpenSpec-first development and independently verified GitHub delivery.

## Impact

Work package 08 · Codex + Neon. Planned paths include server/delivery/, src/delivery/, tests/delivery*.test.mjs. See the [work split](../../../docs/roadmap.md) and [product specification](../../../SPEC.md).
