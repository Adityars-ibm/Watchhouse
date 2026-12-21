# Manager orchestration

## Purpose

Coordinate a project-bound Bob Shell or DAM team from owner intent to verified outcomes while preserving deterministic policy and recoverable progress.

## ADDED Requirements

### Requirement: Bounded initiation
The coordinator SHALL respect the applied initiative, current autonomy, grants, capacity and budget for every start and continuation, including manager calls. It SHALL require finite limits for unattended cycles and stop at the authorized scope.

#### Scenario: Manual step
- **WHEN** an owner runs one permitted Manual step
- **THEN** its outcome is recorded and the next discretionary step waits for the owner

#### Scenario: Owner goal
- **WHEN** the owner starts an L2 Goal-driven goal twice with the same request key and payload
- **THEN** one goal progresses through eligible steps and no successor goal starts automatically

#### Scenario: Observation and suggestion ceilings
- **WHEN** a manager dispatch is requested at L0 or a repository write is proposed at L1
- **THEN** the prohibited action is denied with the limiting rule and no external effect

#### Scenario: Scheduled replay
- **WHEN** an eligible L4 scheduled occurrence is delivered twice across a restart
- **THEN** at most one bounded cycle runs for that occurrence

#### Scenario: Continuous limits
- **WHEN** two eligible signals arrive during an active L4 Continuous cycle
- **THEN** no second cycle overlaps and pending work waits for cooldown, available capacity and budget

#### Scenario: Exhausted budget
- **WHEN** another manager or worker call would exceed a limit
- **THEN** the affected work shows the exhausted limit without submitting the call

### Requirement: Manager-led planning
An authorized Bob Shell or DAM manager SHALL receive only project-scoped context and propose an attributed, versioned plan with rationale, dependencies, assignments and acceptance checks. The coordinator SHALL independently validate proposal actions, revisions, evidence and mandatory gates before execution.

#### Scenario: Adaptive delegation
- **WHEN** the manager proposes research, a design meeting and two independent eligible tasks
- **THEN** the owner can inspect the reasoning and dependencies and ready tasks can proceed concurrently within limits

#### Scenario: Invalid proposal
- **WHEN** a plan contains a cycle, an unauthorized binding, an unknown action or a stale revision
- **THEN** no step from that proposal executes and the reason is recorded without disclosing another project

#### Scenario: Missing manager
- **WHEN** the assigned binding is unavailable or the selected runtime differs from the goal’s provider
- **THEN** the workflow reports the blocker without substituting a different provider

#### Scenario: Runtime switch during active work
- **WHEN** the owner switches between Bob Shell and DAM while a goal has active or queued work
- **THEN** previously submitted runs remain with the original provider for reconciliation, usage and cancellation, and pending work cannot dispatch through the other provider

#### Scenario: Unattended runtime mismatch
- **WHEN** a scheduled or continuous policy is restored under a different runtime
- **THEN** the coordinator waits for the original runtime or an explicit policy change before starting a new cycle

### Requirement: Recoverable execution and owner control
The system SHALL persist decisions, attempts and evidence across restarts, fence stale workers, reconcile uncertain outcomes and enforce current policy before effects. Authorized owners SHALL see progress, costs and blockers and may restrict, pause, resume, freeze or cancel work.

#### Scenario: Submission interrupted
- **WHEN** a worker loses its lease after submission but before recording the response
- **THEN** a replacement links the verified original effect or visibly parks the step without a duplicate submission

#### Scenario: Approval required
- **WHEN** a ready action requires owner approval
- **THEN** Inbox describes the specific action and consequences and only a current verified decision resumes that step while independent permitted work may continue

#### Scenario: Emergency freeze
- **WHEN** an owner freezes a project with queued writes and active runs
- **THEN** no new dispatch, write or merge starts and active results remain observable until reconciled

#### Scenario: Cancellation uncertainty
- **WHEN** cancellation is requested but the provider has not confirmed termination
- **THEN** the owner sees pending cancellation and no dependent step starts

### Requirement: Governed goal delivery
The coordinator SHALL preserve Rooms acceptance, OpenSpec-first delivery, independent review, approved workspace isolation, demo evidence and verified closure. A manager decision SHALL never replace a mandatory gate or explicit scoped authorization for sensitive work.

#### Scenario: Accepted decision replay
- **WHEN** an authorized accepted planning decision is processed again after issue creation
- **THEN** the same parent issue and delivery trace are recovered and linked to that decision

#### Scenario: Prototype approval only
- **WHEN** the owner approved a prototype but the OpenSpec PR has not merged
- **THEN** implementation dispatch stays blocked and the missing spec gate is visible

#### Scenario: Changed requirements
- **WHEN** demo feedback changes accepted scope
- **THEN** affected implementation waits for an approved merged amendment and a fresh demo is required

#### Scenario: Human merges at L2
- **WHEN** an L2 spec or implementation PR passes all required reviews and checks
- **THEN** the team waits for a verified human merge and cannot enqueue or merge the PR itself

#### Scenario: Low-risk queue
- **WHEN** an authorized L3 or L4 low-risk candidate has two current independent approvals, trusted green checks, required owner decisions and no veto
- **THEN** only Delivery may enqueue that exact candidate and any revision drift invalidates eligibility

#### Scenario: Sensitive work
- **WHEN** an L4 plan proposes an authentication change without scoped owner authorization
- **THEN** that action waits for an explicit verified owner decision despite automatic settings

#### Scenario: Verified completion
- **WHEN** all required implementation merges and the single final archive are verified
- **THEN** the parent is closed once and the owner receives an outcome linked to evidence and Memory without implying release
