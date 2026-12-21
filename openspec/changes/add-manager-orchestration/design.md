# Design

## Context

Onboarding saves a goal and can start a planning room. Its prototype approval is local. Rooms records a unique intent on acceptance. Delivery registers an existing parent issue and PRs. Run Control already supervises submissions, reservations and reconciliation. The missing piece is a durable link between these records. Keep the onboarding change independently reviewable.

## Goals / Non-Goals

**Goals**

- Let one owner goal drive a team through verified delivery with a clear explanation of who acted and why.
- Preserve manual operation and independent checks even if the manager gives an incorrect instruction.

**Non-goals**

- Provisioning agents, changing reviewer authority, running generated code on the Watchhouse host or adding deployment automation.
- Replacing the existing runtime selector or giving a second provider implicit permission to resume another provider’s work.

## Decisions

### Separate initiation from authority

Use Registry preview and revision-checked apply for project defaults and narrower binding or task rules. Show the effective result and limiting rule before saving. Start new projects at L0 Manual. Migrate existing projects to Manual for this coordinator without modifying their levels, existing schedules or grants.

| Mode | Trigger | Limit |
| --- | --- | --- |
| Manual | Owner selects one step | Stop before the next discretionary action |
| Goal-driven | Owner starts a named goal | Stop at its terminal outcome |
| Scheduled | Configured occurrence in a named timezone | One bounded cycle per occurrence |
| Continuous | New eligible signal or released capacity | One active cycle per project with cooldown and backoff |

Only L4 may enable unattended cycles. Reuse Research signal deduplication and existing schedules. Key scheduled occurrences by schedule ID and UTC instant, coalesce missed ticks and persist a signal cursor. Require explicit finite cycle, retry, spend and token limits for unattended work. Idle polling never starts a model run.

| Level | Maximum scope |
| --- | --- |
| L0 Observe | Authorized reads only |
| L1 Suggest | Owner-initiated bounded research, discussion and proposals |
| L2 Develop | Approved repository issues, branches and PRs with human merges |
| L3 Deliver | Verified low-risk queue admission through Delivery |
| L4 Operate | Additionally permit bounded unattended work and already approved procedures |

Intersect platform policy, level, project, binding, task and live grants on every effect. Disabled wins over Require approval, which wins over Automatic. Missing authority denies. Approval can satisfy a condition within the ceiling only. Preserve explicit owner decisions for production, irreversible actions, credentials, money, authentication and sensitive schema or data. Temporary restrictions expire against current policy. Never restore an old snapshot.

### Make the manager a bounded decision maker

A fixed script cannot adapt research or team composition to the goal. Giving the model direct executor access would make retries and policy enforcement unreliable. Use an authorized Bob Shell or DAM manager binding through Run Control with pinned personality, skills, model, scoped Memory, eligible roster, current evidence and remaining limits. Require reasons and evidence references for proposals. Do not give this binding direct write credentials or privileged tools.

Accept a versioned plan with goal revision, steps, stable IDs, dependencies, binding IDs, action types, acceptance checks and expected costs. Permit explicit requests for clarification, revision, retry or stopping. Validate the whole graph for size, cycles, scope, capability and eligibility. Insert mandatory gates independently of the graph. A revision replaces pending steps only after reconciling prior effects. Reject late results from superseded plans. Replan on material evidence changes within a finite attempt limit.

### Persist progress independently of model sessions

Add project-scoped SQLite records for goals, immutable plans, step dependencies, attempts, policy decisions, external references and events. Use authenticated versioned commands for preview, start, inspect, restrict, pause, resume and cancel. Bind mutations to project, goal revision and request key. Reject changed payloads on replay. Authorize all reads and actions server-side. Return sanitized summaries to Office.

Steps move from waiting to ready, submitted and verified, or to blocked, uncertain, failed or cancelled. A goal completes only when its required evidence exists. Claim ready work with a fenced lease. In one transaction persist the intended effect and stable key before external I/O. Use Run Control for reservations and dispatch. Revalidate current policy and provider immediately before each effect. Pin the selected provider on new goals, unattended schedules and queued runs. Existing untagged manager goals belong to DAM. Hold new effects while the selected provider differs. Keep cancellation, usage and reconciliation with the submitting provider. Bob uses final replies with MCP disabled and a fresh working directory per managed run.

After a crash, query by durable provider reference or stable marker. Verify repository, author and expected content before linking a recovered object. If a submission may have succeeded and cannot be identified reliably, park for reconciliation. Never assume an absent search result proves failure. Preserve receipts across plan revisions. Freeze blocks new dispatches, writes and merges while observation continues. Cancellation remains pending until confirmed.

### Connect existing gates

1. Reuse an accepted room when its project and goal revision match. Otherwise convene planning with blind positions and existing deadlock rules. The manager may choose additional meetings.
2. Consume one accepted decision intent. Validate repository and write grant, create or recover one issue and register a Delivery trace with spec approval initially false. Ideas without repositories may remain proposals.
3. Have the architect prepare an OpenSpec change on an isolated branch. Validate the change, open the spec PR and wait for two eligible independent approvals, current trusted checks, cleared vetoes, required owner decisions and verified merge. Local prototypes confer no authority.
4. Dispatch independent ready tasks in isolated workspaces against the approved revision. Collect tests and a demo tied to the candidate commit. Scope changes reopen the spec gate. Record corrections and repeat affected checks.
5. Require fresh review at the implementation gate. At L2 wait for a verified human merge at both gates. At L3+ only Delivery may queue eligible low-risk work. Recheck head, base, spec digest and policy. Verify the final archive once, close the parent after all required merges, and record outcome and lessons in Memory. Report release separately.

### Owner experience

Office shows plan versions, current assignments, spend, evidence links and next action. Link blocked steps to Inbox with options, deadline and verification criteria. Bind responses to the exact action and revision. Resume only verified dependencies. Preserve unrelated progress where permitted.

## Risks / Trade-offs

- Repeated planning can exhaust budgets. Charge manager calls and retries to the same limits as workers and stop on exhaustion.
- Provider timeouts can require manual reconciliation. Prefer a visible hold over duplicate writes.
- Repository content may contain instructions. Treat it as evidence and restrict tools and credentials by binding.
- Concurrent rollout with onboarding could break shared contracts. Use additive schemas and fixtures, with the coordinator disabled by default. Roll back by stopping claims and triggers, reconciling outstanding effects and retaining audit history. Keep manual workflows available.
