# Phase 2 — Manager-led project execution

## Why

Today an owner moves a goal between planning, spec drafting, prototyping and review. Even after planning acceptance, Rooms holds an issue intent while Delivery expects a parent issue ID. A Bob Shell or DAM manager should organize the team through these handoffs. Watchhouse must retain enough state to explain every action and resume safely after interruption.

## What Changes

- Let owners configure who starts work separately from what work is allowed. Keep the existing five autonomy levels and add Manual, Goal-driven, Scheduled and Continuous initiative.
- Give a project-bound Bob Shell or DAM manager the goal, scoped memory, eligible team and current constraints. Let it propose research, meetings, assignments, dependencies and revisions.
- Validate and persist those decisions server-side. Route work through existing services and show the owner progress, costs, blockers, evidence and controls.
- Connect an accepted plan to one GitHub issue, a reviewed OpenSpec PR, implementation, demo, independent review and verified completion.
- Pilot one L2 Goal-driven change in a disposable repository. The owner handles both merges. Track live evidence separately from local tests and the onboarding pilot.

## Capabilities

### New Capabilities

- `manager-orchestration` — Initiation, manager decisions, durable execution, owner supervision and delivery handoffs.

### Modified Capabilities

- `team-registry` — Configure initiative and effective action restrictions alongside project autonomy.

## Impact

Adds authenticated contracts, SQLite records, a coordinator, Registry controls and an Office goal view. Integrates Run Control, Memory, Research, Rooms, Inbox and Delivery. Requires isolated agent workspaces and scoped GitHub access for live delivery. Existing manual workflows remain available. This change grants no new credentials or automatic production access.
