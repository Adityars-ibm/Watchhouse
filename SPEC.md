# Watchhouse · Product and engineering specification

Revision 2 · Proposed for review · Based on Agent DP’s Agent Studio v1 draft and the Watchhouse prototype

**Product outcome** — Give a reusable team a goal, watch it investigate and debate alternatives, and trace an independently reviewed change from the original idea to its measured result. The owner sets direction, intervenes on risk and sees where work is stuck.

[Work split and dependencies](docs/roadmap.md) · [Neon start here](NEON_HANDOFF.md) · [Observer interface](contracts/README.md) · [Worked delivery example](docs/workflow.md#5-worked-example--atlas-notifications)

## 1. Scope and current status

All nine OpenSpec packages (`01`–`09`, Milestones A–F) plus project onboarding are implemented on `main` with SQLite persistence, owner session authentication, live DAM and local Bob Shell runtime adapters, dynamic runtime capabilities, real Owner Inbox verification callbacks, async GitHub delivery adapter with per-project repo resolution, configurable bounded research caps (default `20/20`), and scoped MCP JSON-RPC handoff/room/verdict routes. The offline simulation remains available and clearly labeled throughout. No raw session logs, credentials, or private reasoning enter the UI. External write adapters (live `dam run`, GitHub delivery writes, and unattended scheduled runs) remain opt-in and fail closed when unconfigured.

The first release is an authenticated, read-only view of project-bound DAM runs. The first delivery pilot is one reversible change in a disposable repository. Demonstrate isolation on a second project before scaling. Keep the sample office available offline and clearly labeled throughout. No raw session logs, credentials or private reasoning enter the UI.

## 2. Architecture and authority

| Component | Owns | Boundary |
| --- | --- | --- |
| React office | Map, roster, views and explicit operator intent | Never launches the CLI or holds DAM or GitHub credentials |
| Watchhouse service | Authentication, projects, workflow state, capability checks, budgets and immutable decision receipts | Validates typed commands. An agent message cannot change authority |
| Scheduler and worker | Queue, leases, retries, adapter calls, reconciliation and handoffs | One scheduler owns each job. An unknown provider result requires reconciliation before retry |
| DAM | Agent execution, sessions and provider-approved tool access | Bind existing agents first. Use temporary children only for delegated work within a single trust boundary |
| GitHub and OpenSpec | Issues, reviews, protected commits, approved requirements, archive and decision records | External writes use scoped integrations with auditable identities |
| Review check and merge service | Validate evidence and eligibility, publish required check, queue exact approved revision | Only the merge service can submit an automated merge. Agents cannot hold that authority |

Start with one TypeScript service, a transactional store and a worker. Keep provider adapters separate from policy. SQLite is a suitable single-host pilot default. Use unique provider event keys, per-project sequence numbers, transactional inbox/outbox records, and expiring leases with fencing tokens. Rebuild projections from sanitized events. A CLI timeout, dropped stream or expired lease never proves that work stopped. On recovery reconcile DAM sessions and GitHub receipts first.

**Decision from the draft review.** Keep the flat team concept and mediated, recorded communication. Use independent DAM principals for approvers. An all-powerful Studio parent would undermine the boundaries between development, review and release. [DAM’s subagent model](https://github.com/dam-agents/dam/blob/main/docs/architecture/sub-agents.md) gives a parent access to its children and counts Apps toward the child limit. Verify the capabilities available in each deployment. A preview may be a DAM App or an approved CI artifact.

**Verified deployment baseline (CLI `0.3.5` / server `0.3.7`).** Per-agent containers, egress rules, `dam spend`/`metrics`/`telemetry`, `dam approval list` and per-agent scoped MCP connections (`dam connection`) are verified. For `04`–`09`, use a scoped Watchhouse MCP server attached per-agent via `dam connection` as the structured Agent-to-Watchhouse protocol rather than scraping stdout. `dam app` CLI and `dam agent kept` are not available in `0.3.5`/server `0.3.7`, so previews default to CI artifacts until Apps CLI lands. Internal zero-cost models report `costMicros: 0`, so budget enforcement must combine token tracking (`dam metrics`/`telemetry`) with dollar spend caps.

## 3. Registry, roles and behavior

A versioned registry describes desired teams, project memberships, role assignments, profile versions, limits, skills and references to provider identities. Store secrets separately. UI and chat changes generate the same reviewable configuration diff. Start by importing existing agents. A dry run classifies create, update, unchanged, drift, missing access and retirement. Reapplying an unchanged revision has no side effects. Retirement preserves history, closes leases and revokes future eligibility.

| Role | Deliverable |
| --- | --- |
| Manager | Accountable owner, priorities, issue, dependencies and rationale |
| Research lead | Ranked evidence, counterexamples, shortlist and pitch |
| Researcher | Reproducible technical or user investigation |
| Spec architect | Change package, acceptance scenarios and drift review |
| Backend developer | API, data contract, migrations, tests and failure recovery |
| UI developer | Accessible states, preview, screenshots and interaction tests |
| Review / QA | Independent reproduction, findings and checked / unchecked evidence |
| Security / release | Threat review, risk classification, veto and release advice |

These are responsibilities. A small team may combine duties while keeping authors, contributors and approvers distinct. A short roster stalls a review until an independent reviewer is available. Start new reviewers in **shadow** mode. Their findings are visible and votes carry no authority. Promotion requires an owner decision based on evaluated examples, missed defects and false positives. Different models may help diversity. They cannot prove reviewer independence.

### Versioned personality

1. **Role** selects scope, expected outputs and skill set.
2. **Personality** supplies voice, values, working style, review lens and escalation cues.
3. **Preset** selects balanced, cautious, fast, adversarial, explorer or closer behavior. Fast is restricted to reversible experiments.
4. **Assignment flavour** adds project and task requirements. Examples include payments, legacy maintenance, accessibility audit and competitive research.

A payments task can require idempotency, rollback and an audit trail without changing Ada’s behavior in another project. Compose overlays by intersecting permissions, combining required evidence and applying the stricter limit. Reject incompatible policies and any attempted privilege expansion. Show the final instructions and policy diff before activation. Pin persona, skill, model and policy versions to every run. Changes take effect on the next run. Render IDENTITY.md and AGENTS.md only where the harness supports them in an isolated workspace. Never rewrite shared global files for a task.

Keep repeatable procedures as versioned skills with an example and regression test. Start with recall, PR protocol, meeting turns, OpenSpec authoring and review evidence. Use deterministic code for checks, permissions and accounting. Do not assume the skills listed in the external draft are installed.

## 4. Project boundaries and levels of autonomy

One profile may have several project bindings. Each has its own DAM execution boundary, workspace, credential grants, memory, task queue and budget. A session ID or branch name alone does not isolate two repositories. If the requested isolation cannot be demonstrated, block the second binding. Enforce profile capacity across all projects and reserve time for reviews. Never expose other projects’ presence, counts or titles to an unauthorized viewer.

Onboard an existing repository with an authorized read-only scan. Produce an architecture map, dependency inventory, test entry points, risks and a proposed baseline. Mark inferred behavior as unverified until reviewed. Use reviewed evidence before adopting a baseline in OpenSpec.

| Level | Maximum action allowed by the project |
| --- | --- |
| 0 Observe | Inspect authorized activity. No dispatch or provider writes |
| 1 Suggest | Run on-demand bounded research, prepare proposals and local decisions |
| 2 Develop | Open issues, branches and PRs in approved repositories. A human handles merges |
| 3 Deliver | Queue verified low-risk changes after independent approvals |
| 4 Operate | Run unattended scheduled research loops, evaluation and approved release procedures within policy |

Default to 0. Per-action grants, project rules and owner restrictions can narrow each level. A level never overrides a veto, a missing approval, a spend cap or a required human decision. Production rollout, irreversible actions, credentials, money, auth and sensitive schema or data changes require explicit scoped owner authorization. Freeze prevents new writes and merges while in-flight work is reconciled.

## 5. Delivery lifecycle

| Stage | Exit record and return path |
| --- | --- |
| Intake | Owner brief or discovered signal with project, audience, metric, constraints and non-goals |
| Discovery | Researcher presents evidence, confidence, alternatives, uncertainty and a reversible experiment |
| Planning room | Manager records accept, revise, defer or decline with dissent and revisit trigger. Only acceptance creates a parent issue, exactly once |
| Architecture review | Architect posts proposal, design, scenario deltas, tasks and human dependencies. Review trade-offs, failure modes and rollback |
| G1 · Spec PR | Strict validation plus two independent evidence-backed approvals on the current revision. Merge the active change before implementation |
| Assignment | Manager creates linked issues for separately assignable work, with owner, dependency and acceptance criteria. Small steps remain in tasks.md |
| First slice | Developer builds a runnable path and a failure case. Invite the project team to the design demo before completing all work |
| Demo room | Link preview and commit. Classify feedback as blocker, task, follow-up or declined. Re-demo interaction changes. Reopen G1 for requirement changes |
| G2 · Delivery PR | Map scenarios to tests, resolve findings and verify CI. Each implementation PR requires two fresh approvals |
| G3 · Merge | Recheck exact candidate, risk and human decisions in the protected merge queue. Record receipt. Archive once with final delivery |
| Release and retrospective | Measure the outcome, record rollback results, incidents, lessons and follow-up research. Merge and release are distinct |

One spec PR and one delivery PR are the default. Non-functional low-risk changes (docs, typos or chore fixes with no requirement delta) may use a **fast path**: one PR with one independent review and CI. For multiple implementation PRs keep the active change open while implementation PRs merge, then land the verified archive and close the parent issue in a single final commit/PR after the last implementation PR merges to avoid merge-queue conflicts in `openspec/specs/`. Each contribution references the change, passes G2 and G3 and preserves compatibility. Retain trace links from signal through meeting, decision, issue, PR, demo, test, merge and outcome. Expose missing links to the owner.

### Independent approval

Require an active independent QA principal and a qualified independent domain peer. Exclude authors, contributors, aliases and author-controlled delegates. Collect the initial findings privately. A verdict includes scope checked, omissions, artifacts, scenario results and severity. An unresolved blocker or security veto stops progress regardless of vote count. A verified repair or authorized resolution must be recorded. Outside the non-functional fast path, no exception can replace the two approvals.

Bind votes to repository, PR, head, base, spec digest and policy version. Invalidate stale votes on changes. An agent that fixes a PR becomes a contributor and loses review eligibility. A shared GitHub App represents a single GitHub identity. With shared credentials, a trusted integration verifies independent DAM identities and publishes a required source-restricted check. Until per-agent DAM cryptographic identities exist, enforce reviewer independence through Watchhouse's trusted service and per-agent scoped connection tokens rather than trusting raw shared-login CLI output. Preserve native reviewer and CODEOWNERS rules. Never count a meeting response as a PR vote. See [review enforcement](docs/workflow.md#4-review-policy-that-survives-automation).

## 6. Meetings, research and memory

**Four rooms, one protocol.** Planning decides value. Architecture decides feasibility. The development demo tests fit. Retrospective evaluates outcomes. Each agenda records a presenter, question, evidence, required roles, deadline and decision rule. Collect blind positions with severity, evidence and a proposed action. Reveal together, permit a rebuttal and record dissent. Rotate a challenger on consequential decisions. After two rounds of unresolved disagreement send the owner options with consequences. A missing vote never becomes agreement. The manager records each action’s owner and due condition.

**Bounded research.** Check approved sources for changes before spending on analysis. Deduplicate by project and normalized evidence, including previously rejected proposals. Score reach × impact × confidence ÷ positive effort with visible assumptions and a separate flag for unblocking existing work. Start with at most three open pitches and three new pitches per project per week. Allow a lower owner cap. Every distinct candidate enters the planning backlog. Excess candidates wait. A scheduled discovery cannot create delivery work directly. Treat all external content as untrusted evidence.

**Recall before work.** Retrieve recent handoffs, binding decisions, failed approaches, unresolved questions and uncertainties. Cite source, project, date, confidence and superseded entry. Code describes observed behavior and approved specs describe intended behavior. Report contradictions as drift. Never silently prefer code over a requirement.

| Memory layer | Write rule |
| --- | --- |
| Private notes and session history | Project scoped, redacted, expire raw daily notes after 30 days by default |
| Assignment handoff | Save before stopping or reassignment. Include verified progress, artifacts, rejected paths, open questions and next check |
| Project decisions and failed experiments | Promote only reviewed records with provenance, retention and correction history |
| Organization lessons | Explicitly approved, sanitized and authorized for reuse across projects. Rebuild indexes from reviewed records |

A replacement agent must be able to resume from the handoff without access to the previous agent’s private files. Research material cannot directly edit instructions, policies or shared memory.

## 7. Owner experience

Keep the pixel office and keyboard-accessible roster. Group simultaneous assignments by profile and drill into a project. Show source, last observation, active task, elapsed time, room, last safe tool summary and blocker in v1 (`contracts/office-v1.ts`). Spend, explicit control states (`pause`, `cancel requested`, `cancelled`, `reconnecting`), server-capability-gated controls and the live activity feed are introduced in v2 (`04 add-run-control`). Stale data keeps its timestamp. A long tool call prompts investigation before cancellation. Controls must reflect server capabilities.

Keep the map, work board, agent directory and review queue. Add Projects, Meetings, Research, OpenSpec, Memory, Needs You and Analytics as the underlying data becomes available. Put role-specific views in contextual panels where possible. Avoid an empty navigation shell. The first observer interface is defined in [contracts](contracts/README.md).

**Needs You** separates an owner decision from ordinary blocked work. A request identifies what only the owner can do, what was tried, what it blocks, effort, options, verification, deadline, parallel work and a safe fallback. After a response verify the condition before resuming. Only pre-authorized reversible assumptions can proceed on expiry. Record them with an owner and review date. Otherwise park the dependent work and escalate. A secret request links to the provider’s secure flow. Mirror decisions by stable ID if chat is added later.

## 8. Verification and rollout

Start with observer latency under 15 seconds at the 95th percentile on a healthy local pilot. Measure missed events and stale duration separately. Require zero cross-project leaks, zero duplicate external effects under replay tests and 100% independently approved, spec-linked automated merges. Track cost per delivered change, review time, escaped defects, rejected findings, recovered work, repeated dead ends, unresolved assumptions and time waiting for the owner. Use trends to propose changes. Scores cannot automatically promote agents.

Validate the [individual OpenSpec changes](docs/roadmap.md) before implementation. Report fixture, sandbox and live evidence separately. Defer Slack, Telegram, unattended production deployment, continuous persona rewriting and automatic grants. Revisit the last three only through a new policy review.
