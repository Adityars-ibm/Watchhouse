## Context

Discovery should inform the backlog without duplicating investigations, bypassing planning or starving delivery.

**Dependencies** — 04, 05, 07. 08 for delivery metrics.

## Goals / Non-Goals

Continuously surface new ideas within time, attention and spend limits. Existing simulation behavior stays available for regression checks. This package grants no production access or permission to change external systems.

## Decisions

Assign one schedule owner and a cheap input precheck per feed. Normalize sources, deduplicate, cluster and rank ideas using reach, impact, confidence and positive effort. Attach counterevidence and a reversible experiment. Measure useful outcomes and cost. Keep scoring advisory.

## Risks / Trade-offs

Novelty scoring can favor volume. Cap open pitches and weekly intake, preserve dissent and review data on false positives before changing a persona.

## Verification and rollback

Exercise every [scenario](specs/bounded-research/spec.md) and retain reproducible, sanitized evidence. Record external verification separately from mocked checks. If acceptance fails, keep the capability disabled, preserve the last verified state and reconcile any in-flight effects before retry.
