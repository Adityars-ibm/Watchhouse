# Phase 2 manager pilot

Manager is disabled by default. Enabling it adds project controls under the Office brief. No existing policy or independent research schedule is rewritten. Each project starts in Manual and keeps its Registry autonomy ceiling.

## Setup

1. Set `WATCHHOUSE_MANAGER=1` on the server and use a private database with verified project bindings. Select Bob Shell or DAM in the Office picker. For DAM, enable live runs, budget enforcement and the sandbox allowlist as described in the README. For Bob, use a signed-in local Bob CLI. The default Bob roster gains `bob-architect` when Manager is enabled. If you set `WATCHHOUSE_BOB_AGENTS`, supply the complete list with an architect for spec work. Existing projects still need to assign the role. Keep the manager workspace free of repository write credentials.
2. Choose an onboarded project. In Registry give the manager and researcher the plan grant. Add an architect, a builder and independent reviewers for delivery. Require finite positive token and dollar limits for the pilot. Manager calls, worker calls and meeting participants each use a reservation.
3. For GitHub publication, match `WATCHHOUSE_GITHUB_REPO` to the reviewed repository. Configure a separate server-side `WATCHHOUSE_MANAGER_GITHUB_TOKEN` scoped to the disposable repository for issues, contents and pull requests. Existing Delivery uses server-side GitHub CLI access for check publication. Keep the import token read-only. Install the OpenSpec CLI on the server PATH.
4. Set L2 in Registry and grant plan, implement, review and publish as needed. Under **Manager → Configure manager**, select Goal-driven, preview effective restrictions and apply. Enter one goal. Check Inbox for decisions. A manual run requires approval at each step. Scheduled and Continuous require L4 and finite project caps. A daily schedule uses the selected local date once, including across clock changes. Continuous consumes shortlisted Research pitches once. Both stop at the configured cycle count.

## Switching providers

The picker persists the selected runtime across restarts. The Manager panel shows it beside the initiative mode. Changing the picker holds pending steps from the previous runtime. Switch back to continue. Existing runs retain their provider for status, cancellation and cost accounting. Schedules remain on the provider selected when you applied the policy.

Bob receives each managed run in a fresh working directory with MCP and subagents disabled. Each reservation sets the CLI cost limit. Separate directories do not guarantee operating-system isolation. Verify the host permissions before assigning a binding. Bob sessions are held in process memory. If the server restarts during a run, reconcile unknown results before retrying.

## Delivery walkthrough

- The manager returns an ordered task graph. Review the assignments, reasons, acceptance checks and returned artifacts under the goal. Only eligible sandbox bindings can run. The manager cannot vote for its own plan or override a delivery gate.
- Accept the planning decision in Rooms. Use **Publish issue** to register the parent. Inspect the architect's files before **Open spec PR**. The server validates a temporary Markdown-only OpenSpec change and publishes a draft on a separate branch. The local prototype approval has no delivery authority.
- Review the draft in GitHub. Use existing Delivery registration and reviewer workflows to record current CI, owner evidence and two independent approvals. L2 requires a human to merge. Use **Verify human merge** to check the remote revision. The coordinator never runs generated code locally.
- Review the proposed complete files before **Open implementation PR**. This pilot supports one combined implementation draft under src, tests and docs. Duplicate file paths, paths outside those roots and changed bases are rejected. Require CI in the target repository. Record a demo in Rooms with the displayed delivery reference as workRef and commit evidence labeled with the exact PR head SHA. Scope changes hold implementation for a spec amendment and fresh demo. Repeat the independent checks and human merge verification.
- Archive the change on the default branch through the repository's reviewed process and close the parent. **Verify archive** checks the parent marker, merged implementation ancestry and archived change path. Completion writes a Memory handoff. Release remains separate.

## Recovery and rollback

When a demo records a scope change, reconcile any active work and queued merges, then choose **Amend spec after demo**. This cancels superseded queued runs and keeps the original issue and review history. Close superseded drafts on GitHub. Review the new spec against the feedback, open the new spec PR and verify its human merge. Repeat implementation, review and merge verification on the new revision. Revision 2 uses branches ending in `spec-r2` and `implementation-r2`. Create a new demo room with the same work reference and the new implementation head before archive.

A manager can mark a step with `"sensitive": true`. The coordinator also checks goal and task text, dependency results and amendment feedback for sensitive terms. Sensitive steps require owner approval even at L4 and cannot auto-queue. Text matching can miss indirect wording. Use explicit approval rules for projects with sensitive scope.

Results over 64,000 characters pause the goal with a size error. Reduce the payload before retrying. Managed Bob workspaces are removed when the process exits or fails to start.

Freeze the project before stopping workers. Inspect Runs for pending cancellation or uncertain submissions. A stopped coordinator can resume from the same database. Retry only a confirmed terminal failed or malformed step, at most twice. A changed Registry revision requires cancel and restart. Replaying publication reconciles matching issues, refs and drafts. Issue recovery searches every page and requires one matching author, title and body. Tree and commit retries replay the identical request, with the commit identity and date pinned before publication. Uncertain issues, refs or PRs without a unique match stay parked. Do not clear the effect ledger to force a retry.

Disable the coordinator by unsetting `WATCHHOUSE_MANAGER` and restarting the server. Preserve the database for reconciliation. Managed queue entries remain fenced while disabled. Existing manual flows remain available.

## Evidence and boundaries

The fixture walkthrough uses SQLite, Run Control, Inbox, Memory and Delivery with injected provider results. It simulates accepted Rooms decisions and GitHub responses. Separate tests cover lost issue responses, replay, freeze, current review evidence, bounded retries and strict CLI validation. The isolated policy preview was checked at 390 and 1440 pixels. This does not verify live DAM identity, billing, repository protections or GitHub permissions.

Publication is owner-triggered even at higher levels. CI evidence, demo decisions, amendments and archive commits are supplied through the existing workflows. The coordinator does not provision workspaces, execute tests on generated files or deploy. The [Phase 1 evidence](onboarding/README.md) covers GitHub intake and a Bob planning meeting. It does not establish live DAM operation or the Phase 2 delivery pilot.
