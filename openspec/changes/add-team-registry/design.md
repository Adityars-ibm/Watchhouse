## Context

The prototype stores personality as a single string and project membership as names. Safe cross-project operation needs reviewed configuration and verifiable grants.

**Dependencies** — 01 for discovery. 02 for UI integration.

## Goals / Non-Goals

Register reusable DAM profiles, versioned behavior and isolated project bindings. Existing simulation behavior stays available for regression checks. This package grants no production access or permission to change external systems.

## Decisions

Keep desired state in versioned team and project configuration with stable IDs and references to approved grants. Compute an idempotent diff against observed state. Use the eight responsibilities and four configuration layers in SPEC.md. Later runs reference a frozen revision. Import existing agents first.

## Risks / Trade-offs

A profile may be edited while two runs use it. Pin versions on dispatch and never mutate a shared workspace to apply an assignment flavour.

## Verification and rollback

Exercise every [scenario](specs/team-registry/spec.md) and retain reproducible, sanitized evidence. Record external verification separately from mocked checks. If acceptance fails, keep the capability disabled, preserve the last verified state and reconcile any in-flight effects before retry.
