## Why

The floor currently moves characters from scripted tasks. An owner needs to distinguish actual work, stale information and sample activity.

## What Changes

Add a responsive read-only observer alongside the offline simulation.

- The office SHALL distinguish simulation, fixture and live data, with no simulated controls or fallback activity in the read-only views.
- The observer SHALL filter before grouping, preserve concurrent assignments and convey stale data visibly and through text.

## Capabilities

### New Capabilities

- `live-office` — Add a responsive read-only observer alongside the offline simulation.

## Impact

Work package 02 · Neon. Planned paths include src/main.tsx, src/style.css, src/office/, tests/office*.test.mjs. See the [work split](../../../docs/roadmap.md) and [product specification](../../../SPEC.md).
