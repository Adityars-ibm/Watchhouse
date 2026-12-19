## Context

A replacement agent must resume without access to the original private environment and without repeating a known failed experiment.

**Dependencies** — 03. 04 for run handoffs.

## Goals / Non-Goals

Preserve reviewed decisions, failed approaches and transferable assignment context. Existing simulation behavior stays available for regression checks. This package grants no production access or permission to change external systems.

## Decisions

Separate private notes, durable task handoffs, reviewed project records and explicitly shared organization lessons. Store source, confidence, timestamp, supersession and access scope. Provide a read-only repository baseline with unverified inferences. Treat imported text as evidence only.

## Risks / Trade-offs

Contradictions and poisoned source text can persist. Report spec drift, require reviewed promotion and rebuild derived indexes from approved records.

## Verification and rollback

Exercise every [scenario](specs/team-memory/spec.md) and retain reproducible, sanitized evidence. Record external verification separately from mocked checks. If acceptance fails, keep the capability disabled, preserve the last verified state and reconcile any in-flight effects before retry.
