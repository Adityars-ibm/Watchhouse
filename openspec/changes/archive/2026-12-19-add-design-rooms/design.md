## Context

The simulated room auto-generates comments. A real team needs independent positions, recorded dissent and a clear decision before any work changes state.

**Dependencies** — 04, 05, 06.

## Goals / Non-Goals

Run evidence-led planning, architecture, prototype and retrospective meetings. Existing simulation behavior stays available for regression checks. This package grants no production access or permission to change external systems.

## Decisions

Give each room a work reference, presenter, question, required roles, deadline and outcome rule. Store blind submissions server-side before revealing. Require structured feedback and artifact links. Persist a decision and queue a unique issue intent for accepted planning. Change 08 owns the GitHub write.

## Risks / Trade-offs

An agent could infer another vote from a public stream. Protect unrevealed notes in the API, events, search and activity projections. A meeting can never issue a PR approval.

## Verification and rollback

Exercise every [scenario](specs/design-rooms/spec.md) and retain reproducible, sanitized evidence. Record external verification separately from mocked checks. If acceptance fails, keep the capability disabled, preserve the last verified state and reconcile any in-flight effects before retry.
