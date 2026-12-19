## Context

Scripted votes demonstrate behavior but cannot authorize code changes. Repository enforcement must bind evidence to the exact candidate.

**Dependencies** — 03, 04, 05, 06, 07.

## Goals / Non-Goals

Enforce OpenSpec-first development and independently verified GitHub delivery. Existing simulation behavior stays available for regression checks. This package authorizes scoped GitHub issue, PR, check and merge-queue writes in approved repositories via the trusted merge service; production rollout remains gated on explicit owner authorization.

## Decisions

Separate issue, GitHub review, policy and merge adapters. Protect G1 and G2 with trusted checks. G3 reconciles the merge candidate. Preserve native rules. Record project, decision, issue, spec, artifacts, reviews, commit, release and retrospective. Pilot shadow verdicts before enabling automation.

## Risks / Trade-offs

Shared app identities and mutable branches can invalidate evidence. Require distinct verified DAM principals, new votes on material changes and a source-restricted required check. Keep merge authority outside agents.

## Verification and rollback

Exercise every [scenario](specs/governed-delivery/spec.md) and retain reproducible, sanitized evidence. Record external verification separately from mocked checks. If acceptance fails, keep the capability disabled, preserve the last verified state and reconcile any in-flight effects before retry.
