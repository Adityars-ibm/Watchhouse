## Context

A blocked workflow needs a specific decision, a safe way to continue other work and proof that a dependency was actually satisfied.

**Dependencies** — 02 for UI. 03 for project and policy rules. 04 for verified resume.

## Goals / Non-Goals

Make human dependencies visible and resumable without granting permission through silence. Existing simulation behavior stays available for regression checks. This package grants no production access or permission to change external systems.

## Decisions

Use one durable request ID across channels, typed risk and priority, linked work, attempted checks, effort, deadline, safe alternative and verification rule. Group requests by project and impact. Use provider secure entry for credentials. Start with an in-app queue.

## Risks / Trade-offs

An expired request is not consent. Only explicitly pre-authorized reversible assumptions may proceed. Record the assumption, owner and revisit date.

## Verification and rollback

Exercise every [scenario](specs/owner-inbox/spec.md) and retain reproducible, sanitized evidence. Record external verification separately from mocked checks. If acceptance fails, keep the capability disabled, preserve the last verified state and reconcile any in-flight effects before retry.
