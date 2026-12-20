# Guided onboarding design

## Context

[Office](../../../src/office/Observer.tsx) derives its picker from observed projects and currently displays “No projects to display” for an empty snapshot. [Server startup](../../../server/index.ts) requires a DAM server and a bindings file before serving the owner session. [Registry apply](../../../server/registry/service.ts) operates on a full revision and retires omitted bindings. [Memory v1](../../../contracts/memory-v1.ts) can display a read-only report but lacks per-finding evidence and review history. These details determine where onboarding needs new behavior.

## Goals / Non-Goals

**Goals**

- Give a first-time owner a useful project home before they have DAM credentials, a team or a budget.
- Keep project creation, changing team authority and starting work independently reviewable and retryable.
- Use the existing single-owner deployment and preserve authorization boundaries across all sources.

**Non-Goals**

- Multi-tenant account management, local directory uploads, new GitHub repositories, autonomous code execution during scanning and automatic OpenSpec adoption.
- A second Registry, scheduler or meeting protocol.

## Decisions

### 1. Use a short setup flow followed by optional work

| Screen | Owner action | Result |
| --- | --- | --- |
| Welcome or Portfolio | Import from GitHub or Start from an idea | Start an authenticated draft |
| Source | Select a repository and optional goal, or enter a name and brief | Review the requested read scope or skip scanning for an idea |
| Review | Edit the name and goal, inspect evidence and resolve assumptions | Confirm **Add project** in Observe, or cancel |
| Project home | Read the brief or report, connect a missing repository or choose **Meet your team** | Reopen the project independently of observation |
| Team and permissions | Select profiles and review changes, or skip | Apply approved Registry changes and show the actual capabilities |
| First meeting | Review the question, participants and limits, then choose **Start planning** | Open the resulting planning room or explain the missing prerequisite |

A mandatory team wizard would make a useful report depend on DAM availability. Instead, save the project at the review step. The Office offers the unfinished next action on subsequent visits. Keep the draft in the current setup session, with a Back action that preserves edits. Discard on cancel, logout or source-mode switch. Ignore late responses using a request generation scoped to session, mode and source. Require a valid owner session for all onboarding actions.

### 2. Separate project membership from observed activity

Add a session-protected portfolio read returning authorized project summaries, setup capabilities and readiness. Combine this with Office v1 by stable project ID after filtering each source for the current owner. Include existing file-bound projects. Validate identities on collisions and never join by display name. A missing observation yields an unstaffed or awaiting-observation view. A failed observation remains visibly unavailable. A failed portfolio read cannot establish an empty portfolio.

Allow setup-only startup when DAM configuration is absent. Disable unavailable observation and execution capabilities, keep owner authentication and origin validation, and report malformed or explicitly missing configured files as errors. Do not silently discard broken bindings. Keep fixtures independent of live startup.

After approved membership changes, refresh the effective observer and run-provider mappings from validated active bindings alongside legacy file mappings. Use the DAM agent ID for provider calls and retain the Registry binding ID for policy. Reject conflicting mappings, respect retirement and invalidate stale poll results. Registering an agent cannot extend the execution allowlist. Avoid editing local configuration files or synthesizing an Office snapshot.

### 3. Scan through a dedicated read-only GitHub adapter

Use a server-configured, repository-scoped GitHub connection with an explicit owner grant. The picker lists only the intersection of those grants. A missing connection offers provider setup guidance and idea intake. Keep delivery credentials and writes outside this path. Accept an opaque repository selection from the picker, never an arbitrary URL, local path or browser-supplied token.

Pin the selected default branch to a commit. Inspect bounded tree metadata, manifests, relevant documentation, test definitions and OpenSpec files. Read issue metadata only if authorized and record its observation time separately. Limit bytes, file counts, pagination and wall time. Skip secrets, binaries, symlinks and submodules. Parse as inert text with deterministic extractors. No checkout hooks, installs, test execution, LLM calls or DAM runs. This trades depth for an assessment usable in Observe. Distinguish a missing file, insufficient permission and truncated coverage.

Return a sanitized draft report with finding IDs, source references, scan time, coverage, risks and a proposed baseline. Keep short-lived drafts owner-scoped on the server without raw files. Bind decisions to a report version and exact revision. Changing source invalidates the prior review. Expired drafts require a fresh preview. Render text safely and never treat repository instructions as policy.

### 4. Confirm through one transactional service command

Add versioned onboarding contracts for portfolio, source discovery, scan, discard, preview, confirm and meeting start. Reuse the authenticated loopback API and no-store responses. Check session, target ownership and current provider grants on the server. Distinguish access denial, stale preview, unsupported capability and retryable provider failure using safe response codes.

- Preview the effective project change against an expected Registry revision. Derive Observe, zero spend and token caps and observe-only actions on the server. An idea has no credential references. Missing provider access must remain visible without preventing a project-only save.
- Scope confirmation receipts by owner, operation and idempotency key. Check authorized replay before requiring an expired draft. Return the original result for identical input and reject changed payloads. Resolve repository identity by provider and stable repository ID within the owner's portfolio, including rename and concurrent import cases.
- Recheck access and revision before saving. Use the shared SQLite transaction to merge the intended change into the full current Registry state, preserving other projects, profiles and bindings. Return only the authorized diff. Persist project ownership, source reference, brief, review records, Memory report and receipt together. Keep network reads outside the transaction. Roll back local failures. Attaching a source to an existing idea updates that same project and grants no additional execution rights.
- Keep original findings, owner corrections, timestamps and source links in companion records. Project the compatible summary through Memory v1 and expose review details through the scoped onboarding read. Surface open inferences separately. Record conflicts with approved requirements as drift. Only a later governed change can adopt a baseline.

Use explicit project authorization in the affected services, including Memory and Rooms. Do not rely on permissive default callbacks or expose a complete Registry snapshot through the new routes.

### 5. Reuse team policy and meeting execution

Recommend manager, researcher, architect, developer and QA responsibilities from the owner's brief and evidence. Match only eligible existing profiles. Preview proposed desks in the setup surface, clearly marked as a preview. Send role and personality changes through project-specific Registry overlays. The dry run checks isolation, access and effective limits. New reviewers remain in shadow. A partial team can be saved without claiming readiness.

Explain all five levels using [the product policy](../../../SPEC.md#4-project-boundaries-and-levels-of-autonomy). Keep Observe until a separate approved change. Before Start planning, recheck at least Suggest, explicit action grants, participant eligibility, freeze state, live provider availability, enforceable token and dollar caps and available capacity. Missing prerequisites link to the relevant setup step.

Use the existing planning room with a stable work reference for the goal. Persist the room and pending participant requests before dispatch through Run Control. Deduplicate by meeting command and participant, reconcile uncertain submissions and surface partial failures in the same room. Preserve blind first positions, challenge and escalation. A goal edit or a request for more evidence does not accept a proposal. Only the Rooms acceptance path can produce an issue intent. GitHub publication remains subject to separate delivery policy.

## Risks / Trade-offs

- **Sparse repositories** → Show coverage and open questions. Permit a brief even when no useful facts are available.
- **New project invisible after restart** → Read durable portfolio membership independently of poller state and test both cold start and later binding refresh.
- **Concurrent changes to other teams** → Reject stale previews and compare unrelated memberships and pinned revisions before and after confirmation.
- **Connection revoked mid-flow** → Clear forbidden content, invalidate pending reads and require fresh authorization before retry.

## Migration Plan

1. Add SQLite tables for project intake metadata, evidence reviews and receipts alongside existing projects and reports. Keep existing IDs and read legacy entries without fabricated scan history.
2. Ship the portfolio read and setup-only startup before enabling the new entry points. Enable repository discovery only with an explicit read connection. Keep live execution opt-in.
3. Verify a fresh database and an existing populated database. Roll back by disabling onboarding commands and entry points, retaining project data and receipts. Keep approved Registry state intact and reconcile any in-flight work before disabling its provider.
