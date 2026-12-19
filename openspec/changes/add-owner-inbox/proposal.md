## Why

A blocked workflow needs a specific decision, a safe way to continue other work and proof that a dependency was actually satisfied.

## What Changes

Make human dependencies visible and resumable without granting permission through silence.

- The inbox SHALL show the owner what is blocked, what was tried, parallel work, the exact decision, deadline, fallback and completion check.
- The service SHALL treat high-risk requests as blocked until explicitly authorized and verified.

## Capabilities

### New Capabilities

- `owner-inbox` — Make human dependencies visible and resumable without granting permission through silence.

## Impact

Work package 06 · Neon + Codex. Planned paths include src/inbox/, server/inbox/, tests/inbox*.test.mjs. See the [work split](../../../docs/roadmap.md) and [product specification](../../../SPEC.md).
