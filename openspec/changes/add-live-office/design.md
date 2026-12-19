## Context

The floor currently moves characters from scripted tasks. An owner needs to distinguish actual work, stale information and sample activity.

**Dependencies** — None for fixture development. 01 for live acceptance.

## Goals / Non-Goals

Add a responsive read-only observer alongside the offline simulation. Existing simulation behavior stays available for regression checks. This package grants no production access or permission to change external systems.

## Decisions

Use contracts/office-v1.ts and contracts/fixtures.ts. Inject a clock and loader. Keep the live view model separate from the simulation state machine. Reuse pixel art, roster and responsive room layout. Provide a text list for unlocated agents and overflow.

## Risks / Trade-offs

A late response can expose a previous project or account. Cancel polls on mode switch, discard obsolete results and derive every visible count from the current authorized selection.

## Verification and rollback

Exercise every [scenario](specs/live-office/spec.md) and retain reproducible, sanitized evidence. Record external verification separately from mocked checks. If acceptance fails, keep the capability disabled, preserve the last verified state and reconcile any in-flight effects before retry.
