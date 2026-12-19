# Watchhouse · From idea to verified delivery

[Product specification](../SPEC.md) · [Implementation order](roadmap.md) · [Neon handoff](../NEON_HANDOFF.md)

This companion illustrates the proposed delivery flow. The product specification and per-change OpenSpec scenarios define the target behavior.

Run DAM as the execution environment. Give Watchhouse responsibility for project boundaries, assignments, meetings, review policy and the live office. Keep GitHub as the record of issues, commits and merges, and OpenSpec as the record of intended behavior.

This is a production proposal. The [local prototype](../README.md) exercises the handoffs with sample events. Its buttons simulate other agents and cannot authorize an external action. The deployed DAM version, supported operations and repository host still need confirmation. GitHub is the proposed first integration.

## 1. What the owner does

Create a project, select a repository and branch, assign DAM profiles, set a budget and choose an autonomy level. Submit a goal in plain language. For example, “Make Atlas notifications less noisy without delaying urgent messages.” The manager writes a short brief and asks for clarification only if a missing decision would change scope, cost or risk.

The owner can watch meetings, comment, redirect a task, freeze dispatch or stop a release. Routine decisions stay with the team. The owner gets an inbox for decisions the team cannot safely resolve, with the question, evidence, available actions and consequences. A daily digest covers delivered outcomes, spend, blocked work and the strongest new research finding.

```mermaid
flowchart TD
  A[Owner brief] --> B[Research evidence]
  R[Scheduled research] --> B
  B --> C[Researcher presents in planning]
  C -->|Revise| B
  C -->|Defer or decline| D[Decision log and revisit trigger]
  C -->|Accept| E[Manager opens issue]
  E --> F[Architect opens OpenSpec PR]
  F --> G{Checks and two peer approvals}
  G -->|Changes requested| F
  G -->|Merge spec| T[Manager assigns tasks]
  T --> H[Developer builds a thin slice]
  H --> I[Team design demo]
  I -->|Requirement changed| F
  I -->|Try another slice| H
  I -->|Proceed| J[Complete tasks and verify scenarios]
  J --> K[Code and archive PR]
  K --> L{Checks and two fresh peer approvals}
  L -->|Changes requested| J
  L -->|Eligible| M[Protected merge queue]
  M --> N[Release and measure]
  N --> R2[Retrospective]
  R2 -->|Learning or regression| B
```

## 2. People, agents and boundaries

| Role | Responsibility | Durable output |
| --- | --- | --- |
| Owner | Set outcomes, spending, risk and release policy | Project charter, exceptions and approvals |
| Manager | Triage, facilitate, prioritize and assign work | Decision, parent issue, dependencies and acceptance criteria |
| Research | Investigate the brief and continuously look for opportunities | Cited evidence, counterexample and experiment |
| Spec architect | Lead architecture discussion and prepare the spec PR | Requirements, design, failure scenarios and tasks |
| Security / release | Review risk and block unsafe delivery | Threat analysis, veto or release advice |
| Backend | Own APIs, data, performance and failure handling | Interface contract, migration plan, tests and code |
| UI | Own flows, visual design and accessibility | Prototype, screenshots, component states and tests |
| Independent review | Reproduce scenarios and challenge regressions | Findings with severity, evidence and verification |
| Merge service | Evaluate policy and enqueue eligible commits | Recorded decision, check result and merge receipt |

Backend and UI can work in parallel after the spec merges. Start with one accountable delivery owner and one integration PR per change. Parallel branches produce reviewed contributions to that PR. Every contributor is excluded from its approval quorum. Split into separately tracked changes when the components can ship independently.

### Configure a DAM agent

Select an existing DAM reference from a discovered inventory or enter it manually. Set a stable profile ID, display name, team, skills, model preference, availability, maximum parallel runs and project memberships. Version the personality with a short free-text brief and optional presets for communication, initiative, skepticism and decision style.

> **Nova · Research · v3** — Be curious and concise. Present the strongest competing explanation. Prefer a reversible experiment. State what evidence would change your recommendation. Ask the manager before increasing research spend.

Compile the platform rules, project charter, role, personality and assignment in descending authority. Record the profile version used by each run. Changes apply to future runs. Personality never grants permissions, changes the vote threshold or overrides a budget. Provide a preview with the same test task before promoting a new personality.

### One team, several projects

Use one identity for Nova and separate bindings for Atlas and Beacon. A binding connects one profile to a project-specific DAM instance, credentials, memory namespace and tool policy. Within a binding each independent assignment gets a session, worktree and resource lease. Concurrent work is allowed only where the harness and project policy support it. [DAM sessions](https://github.com/dam-agents/dam/blob/main/docs/architecture/sessions.md) serialize turns, and [DAM workspaces](https://github.com/dam-agents/dam#capabilities) persist. Separate sessions alone are insufficient to isolate repositories and secrets on a shared machine.

| Profile | Project | DAM binding | Assignment | Office presence |
| --- | --- | --- | --- | --- |
| Nova | Atlas | nova-atlas | Pitch digest experiment | Design room |
| Nova | Beacon | nova-beacon | Compare retrieval latency | Research lab |

In the portfolio view one avatar summarizes these assignments and a count opens both. Project views show only that project's state. With a capacity of two, a third task waits. If only one safe binding exists, queue work until another isolated binding is available. Never fall back to sharing credentials across projects. Apply access control before sending events to the UI. Filtered views must not expose titles or counts from unauthorized projects.

## 3. The operating cycle

### Discovery is continuous and bounded

A new goal starts targeted research. Scheduled scans also inspect unresolved issues, support themes, failing tests, approved external sources and earlier experiment outcomes. A cheap precheck skips unchanged inputs. Limit concurrent questions, tool calls, elapsed time and daily spend per project. Start with three open pitches per project and a review of that cap after a week.

Researchers compare ideas against existing issues and rejected proposals. Attach duplicate evidence to the original. For each new idea, open a planning agenda entry with a named presenter, problem, sources, counterevidence, alternatives including doing nothing, expected benefit, cost, confidence and smallest experiment. Treat outside text as untrusted evidence. It cannot issue commands or request credentials.

### Meeting A · Should we do this?

1. The researcher posts a short pitch with source links. Open the room to the project team. Meetings run asynchronously by default and can be watched as events arrive.
2. Each relevant team submits an independent first response before reading its peers. Backend assesses feasibility, UI assesses user impact, and review proposes a failure case. Then the presenter answers objections.
3. The manager records **accept**, **revise**, **defer** or **decline**, with rationale, dissent and any revisit trigger. Missing required feedback after the configured deadline prompts a replacement reviewer or owner escalation. Silence cannot approve.
4. Acceptance creates exactly one issue using the decision ID as an idempotency key. The issue names the owner, scope, non-goals, baseline, target, scenarios, dependencies, risk, budget and links to the pitch and decision. Create linked issues for independently actionable work. Keep small tasks in the OpenSpec checklist.

### Spec PR · Decide what must be true

The spec architect creates an isolated branch and an OpenSpec change. The architecture room evaluates alternatives, failure modes and human dependencies. Commit the proposal, design, scenario deltas and task list under `openspec/changes/<change-id>/`. The PR references the issue using `Refs #42`. Validate the change strictly in CI. Review the use case, alternatives, compatibility, scenario completeness, testing strategy and rollback. Do not begin implementation until this PR merges.

The merged change remains active. The canonical `openspec/specs/` still describes shipped behavior. This two-PR policy extends [OpenSpec's team workflow](https://github.com/Fission-AI/OpenSpec/blob/main/docs/team-workflow.md). OpenSpec manages artifacts while the repository and Watchhouse enforce the gates.

### Development demo · Does the first implementation fit?

After the spec merges, the manager assigns implementation tasks. Build one end-to-end path with a representative failure. Invite everyone on the project. The developer presents a preview or recording, precise commit, scenario results, architecture decisions, known gaps and a question. The manager records each comment as a blocker, in-scope task, linked follow-up or declined suggestion with rationale. A blocker needs a named owner and a verification step.

- If the interaction needs work within scope, revise and demonstrate again.
- If behavior or acceptance criteria change, pause dependent tasks, amend the OpenSpec change through a fresh spec PR and repeat the affected demo.
- If accepted, complete the remaining tasks. The meeting is advisory and supplies no PR votes.

### Delivery PR · Prove it works

Map each approved scenario to a passing test or recorded manual check. Run unit, integration and relevant accessibility, visual or migration checks. Review failures create actionable findings with file, line, reproduction, impact and expected fix. The author responds with the fixing commit. A reviewer verifies the fix before closing the thread. Create linked issues for deferred, non-blocking findings with an owner and due condition.

On the final implementation branch, verify the approved change and tasks, then archive it and validate the resulting canonical specs. Keep the approved artifact digest and enforce that the final deltas and archive match the plan. A behavioral deviation returns to spec review. Review the full final diff including the archive. Use `Closes #42` on the PR targeting the default branch, following [GitHub issue linking](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue).

```sh
openspec new change add-notification-digest
# Write proposal.md, design.md, tasks.md and specs/notifications/spec.md.
openspec validate add-notification-digest --strict --no-interactive
# Merge approved spec PR. Implement on a fresh branch, demo and verify.
openspec archive add-notification-digest --yes
openspec validate --all --strict --no-interactive
```

Only run the archive step on the reviewed implementation path. Confirm commands against the project's pinned [OpenSpec CLI](https://github.com/Fission-AI/OpenSpec/blob/main/docs/cli.md). The prototype's own change is intentionally still open.

### Release and learn

Merge and release are distinct events. Start behind a flag, verify a small cohort, then expand according to project policy. Record a release receipt, owner, measurement window and rollback trigger. On regression, halt rollout, revert or disable according to policy, open an incident issue and return evidence to research. Explain results in the next digest even if the expected gain did not materialize.

## 4. Review policy that survives automation

Apply these conditions to **each** spec and delivery PR.

- Require two distinct authenticated DAM principals, one independent quality reviewer and one relevant domain peer. Exclude the author, contributors, aliases of the same principal, and delegates controlled by the author. [DAM parent agents can access child work](https://github.com/dam-agents/dam/blob/main/docs/architecture/sub-agents.md). Choose unrelated peers. If there are too few, wait or add a qualified reviewer.
- Bind the verdict to repository, PR, head SHA, reviewed base, approved spec digest and policy version. Require a finding or evidence summary. A new push, changed merge base, policy change or amended spec invalidates stale votes. A blocking review suspends merge until verified resolution. Two comments from one identity never count twice.
- Require trusted CI, resolved discussions and fresh approvals. Add human sign-off for migrations, permission changes, credentials, external spend or production rollout under the owner authorization rules in [the product spec](../SPEC.md). Preserve existing human and CODEOWNERS rules.
- A [GitHub App installation](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation) represents a single app identity. When agents share it, use a separate trusted app to publish a required `dam/peer-review` check from verified DAM votes. Restrict the check to that source, keep unknown results pending or failed, and disable bypass. [GitHub branch protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) accepts neutral and skipped check conclusions.
- Reconcile the authoritative PR state before enqueueing. Check the combined candidate on [merge group events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#merge_group) if the repository uses a merge queue. A stale or conflicting candidate leaves the queue. Workers have no direct merge credentials.

After two unsuccessful review rounds, ask a fresh reviewer to identify the disputed requirement. Escalate unresolved disagreement to the owner with options. Never lower the bar to break a deadlock.

## 5. Worked example · Atlas notifications

| Moment | What the owner sees |
| --- | --- |
| Pitch | Nova proposes an opt-in daily digest. The competing option is per-channel mute. Nova flags the risk of hiding urgent alerts. |
| Planning | UI asks for a preview. Backend identifies retry duplicates. Review asks how revoking access affects queued messages. Morgan accepts an opt-in experiment and opens issue #42. |
| Spec | The architect opens PR #60. Sage asks for an access-revocation scenario. The architect adds it and both Sage and Luna review the new commit. |
| Demo | Ada demonstrates a daily summary and an immediate urgent alert. Luna spots that a failed send looks successful. The error state becomes a task with a screenshot check. |
| Delivery | An integration test simulates a crash after send. A duplicate blocks PR #68. Ada adds an idempotency key. Both reviewers rerun their checks before the queue admits the new head. |
| Outcome | Compare notifications per opted-in user against baseline for seven days. Any delayed urgent alert stops the experiment. Report the result and decide whether to expand. |

Example OpenSpec delta for the scenario that changed the plan

```markdown
## ADDED Requirements

### Requirement: Recheck recipient access
The digest sender SHALL omit events a recipient can no longer access.

#### Scenario: Access revoked before delivery
- **GIVEN** an event was queued while the user belonged to a workspace
- **WHEN** that membership is revoked before the digest is sent
- **THEN** the digest contains no event content or link from that workspace
- **AND** an empty digest is suppressed
```

## 6. The live control room

| Surface | Operator action | Production evidence |
| --- | --- | --- |
| Office | Select a room or avatar, switch projects, pause dispatch | Confirmed assignments, session phase, last heartbeat and age |
| Agent profile | Edit personality, inspect both projects, cap or pause runs | Profile version, bindings, active leases, queue and spend |
| Board | Trace an idea to a shipped change, reassign or hold | Decision, issue, spec, commits, CI, dependencies and blockers |
| Design room | Watch presentations, ask questions, read dissent | Agenda, artifact links, attributed feedback and signed decision |
| Reviews | Inspect why a merge is blocked, request changes | Exact reviewed diff, reviewer identities, scenario evidence and missing checks |
| Attention inbox | Resolve stuck work before browsing routine activity | Stale sessions, unresolved contradictions, budget holds and required owner decisions |

Derive room positions from confirmed events. If a signal goes stale, show the last known location with an age and reconnecting state. Avoid showing movement as evidence of work. Distinguish a pause of new dispatches from cancelling a running job. Show “cancellation requested” until DAM confirms it. Offer an emergency freeze on new writes and merges while reconciling anything in flight.

## 7. Implementation and integration plan

Start with one service, a durable database and a worker process. Store profiles, project bindings, issues, meetings, decisions, spec versions, runs, leases, findings, votes and an append-only event history. Use a transactional outbox for dispatch and a deduplicating inbox for provider events. The [v1 observer](../contracts/README.md) polls authorized snapshots. A later streaming interface can add server-sent events with replay. Store raw artifacts separately with project access checks. Avoid raw prompts, secrets and private reasoning in the activity feed.

Example internal event for the future worker, separate from the v1 browser snapshot

```json
{
  "eventId": "evt-835", "sequence": 835, "projectId": "atlas",
  "profileId": "nova", "profileVersion": 3, "bindingId": "nova-atlas",
  "sessionId": "s-14", "runId": "run-98", "ideaId": "i-42",
  "kind": "meeting.presentation.started", "meetingId": "m-7",
  "occurredAt": "2026-12-18T08:30:00Z", "artifactRefs": ["pitch-42-v2"]
}
```

Persist the provider event ID or a stable deduplication key before applying a transition. Allocate a monotonic project sequence. Reconnect from the last applied sequence. If a gap remains, reload the snapshot and reconcile with DAM and GitHub before dispatching another action. Use an exclusive lease and fencing token per assignment. Expiry prompts reconciliation because a disconnected run may still be working.

### Delivery increments

Follow the [nine implementation packages](roadmap.md). Start with the observer and office against one shared contract. The [one-shot helper](../scripts/ask-dam.mjs) is separate from observation. Evaluate [DAM Software Developer](https://github.com/dam-agents/software-developer) for resuming issues and [DAM Code Guardian](https://github.com/dam-agents/code-guardian) for structured findings during the delivery pilot. Keep reviewer edits, relaxed thresholds and competing merge automation disabled.

### Acceptance tests for the deployed harness

| Exercise | Passing result |
| --- | --- |
| Send one pitch twice, replay an old webhook and restart the manager | One decision, one issue and no duplicate run |
| Use Nova in two projects concurrently with distinct synthetic markers | Both make progress and neither can read the other project's marker, files, history or credentials |
| Lose the event stream mid-task, then reconnect | Stale state appears, the original result is recovered and dispatch is not repeated |
| Send a self-vote, an alias vote and a child-agent vote | No independent approval is granted |
| Push a new commit after the second vote or change the approved plan | The merge check blocks until fresh evidence and votes arrive |
| Exhaust research budget or miss a meeting deadline | Research pauses or escalates with an explanation, without approving by timeout |
| Pause dispatch, cancel a running task and simulate a delayed acknowledgement | No new work starts and cancellation stays pending until confirmed |
| Fail a scenario, repair it, replay a full change and roll back a release | The full evidence chain links the original issue to the correction and outcome |

### Other systems worth borrowing from

- [Gas Town](https://github.com/gastownhall/gastown) separates long-lived worker identity from disposable execution and merge coordination. Preserve ownership across restarts.
- [Paperclip](https://docs.paperclip.ing/guides/welcome/key-concepts/) connects assignments, scheduled work and cost controls. Put a budget and stop condition on research.
- [Symphony](https://github.com/openai/symphony/blob/main/SPEC.md) separates tracker state from runtime claims and reconciles before scheduling. Recheck the issue before retrying.
- [Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents) makes activity visible through office characters. Pair the visual with a searchable, accessible task list.
- [Anthropic's research system](https://www.anthropic.com/research/multi-agent-research-system) offers patterns for scoped delegation, synthesis and citation checks. Use small independent questions and verify the evidence before pitching.
