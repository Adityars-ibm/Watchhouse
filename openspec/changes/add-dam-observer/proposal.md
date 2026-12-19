## Why

The CLI helper can ask a question, but a browser needs a reliable view that never exposes DAM credentials or starts a run.

## What Changes

Serve an authorized, read-only view of existing DAM agents and runs.

- The service SHALL serve the office v1 contract only for authorized project bindings and SHALL perform no agent writes during observation.
- The adapter SHALL distinguish fresh, unavailable and forbidden states, preserve observation time and redact provider data.

## Capabilities

### New Capabilities

- `dam-observer` — Serve an authorized, read-only view of existing DAM agents and runs.

## Impact

Work package 01 · Codex. Planned paths include server/observer/, server/http/, tests/observer*.test.mjs, root scripts and development proxy. See the [work split](../../../docs/roadmap.md) and [product specification](../../../SPEC.md).
