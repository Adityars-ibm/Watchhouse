# Project onboarding

## Purpose

Help owners bring an existing repository or a new idea into Watchhouse, review what is known and choose when their team can begin work.

## ADDED Requirements

### Requirement: Owner-controlled intake
Watchhouse SHALL let authenticated owners review a draft before adding a project from an authorized GitHub repository or a named idea. The owner SHALL be able to edit the project name and goal, go back or discard setup before confirmation.

#### Scenario: Start with an idea
- **WHEN** the owner supplies a name and a non-empty brief and confirms the preview
- **THEN** the project retains the brief with no repository, fabricated scan findings or provider calls

#### Scenario: Connect a repository later
- **WHEN** the owner uses Connect repository on an idea project and confirms a reviewed import
- **THEN** the same project gains the repository and report while retaining its brief, team, history and existing limits

#### Scenario: Cancel or lose access
- **WHEN** the owner cancels a draft or another owner attempts to read or confirm it
- **THEN** no project, membership or shared memory is created and the other owner receives no draft details

### Requirement: Bounded repository assessment
The service SHALL list only owner-authorized repositories and scan a selected revision only after explicit read consent. It SHALL keep provider credentials server-side, treat source content as untrusted data and perform no repository code execution, agent dispatch or provider writes during assessment.

#### Scenario: Inspect an existing project
- **WHEN** an owner authorizes a scan
- **THEN** the preview identifies the repository, revision and scan time and summarizes architecture, features, dependencies, test entry points, OpenSpec coverage, open issues and risks with sources or explicit coverage gaps
- **AND** discovered test commands are labelled as unexecuted

#### Scenario: Untrusted content or incomplete access
- **WHEN** a file contains instructions to change permissions or optional issue access is missing
- **THEN** permissions remain unchanged, sensitive content is excluded and any unreadable section is marked unavailable rather than reported as empty

#### Scenario: Repository inaccessible
- **WHEN** a required repository read fails or access is revoked before confirmation
- **THEN** the import stays uncommitted and the owner can retry, select another source or return to idea intake without exposing credentials, cached forbidden findings or raw provider errors

### Requirement: Reviewable project knowledge
The owner SHALL be able to distinguish observed evidence from inferred behavior and confirm, correct or leave each inference unresolved. Memory SHALL retain the source revision, review decisions and open questions separately from approved requirements. Onboarding SHALL never adopt an OpenSpec baseline automatically.

#### Scenario: Review mixed findings
- **WHEN** the owner corrects one inference and leaves another open before adding the project
- **THEN** Memory shows the attributed correction and its original evidence, retains the second item as unverified and excludes it from reviewed knowledge
- **AND** a conflict with an approved specification links both sources as drift

#### Scenario: Change the scan
- **WHEN** the owner selects another repository or a rescan produces a different revision
- **THEN** previous confirmations cannot be applied to the new report and the owner must review its preview before saving

### Requirement: Reliable project creation
The service SHALL create a project at level 0 Observe with zero dispatch budget, its brief and any reviewed report as a single confirmed outcome. Creation SHALL allow an empty team, preserve unrelated Registry entries and prevent duplicate imports within the owner's portfolio.

#### Scenario: Save without agents
- **WHEN** an owner confirms an import and reloads Watchhouse
- **THEN** one selectable project and its report are available with no team required, no running work and no provider writes

#### Scenario: Duplicate or interrupted save
- **WHEN** an owner retries an identical confirmation after losing the response
- **THEN** the service returns the original project and report without duplicating either
- **AND** a separate attempt to import the same repository offers to open the authorized existing project

#### Scenario: Concurrent edit or failed persistence
- **WHEN** the preview is stale, a confirmation key is reused with different input or storing the report fails
- **THEN** no partial changes become visible and the owner can refresh or retry without overwriting existing projects or retiring their bindings

### Requirement: Optional team and autonomy setup
Watchhouse SHALL recommend roles from the brief or reviewed findings, preview project assignments and explain Observe, Suggest, Develop, Deliver and Operate. Changing membership or autonomy SHALL require an explicit review of effective permissions, budget and limits under existing Registry policy.

#### Scenario: Reuse an eligible profile
- **WHEN** an owner chooses existing DAM profiles and adjusts a project-specific role or personality
- **THEN** the preview distinguishes proposed desks from live activity and shows the effective changes before approval
- **AND** applying the approved assignments preserves other projects and gives new reviewers shadow status

#### Scenario: Missing isolation or access
- **WHEN** an agent lacks an isolated workspace or the required grant
- **THEN** the assignment cannot activate, the owner sees the missing prerequisite and the project remains usable without that agent

### Requirement: Explicit first planning meeting
Watchhouse SHALL offer a separately confirmed planning meeting about the owner's goal once the project permits on-demand proposals. It SHALL enforce team eligibility, provider availability, action grants, capacity and budget through existing controls. Only a recorded planning acceptance can create a parent issue intent.

#### Scenario: Discuss the first goal
- **WHEN** an authorized owner starts the meeting with a goal, approved participants and available limits
- **THEN** a single planning room receives the goal, reviewed evidence and labelled open questions, and the owner can review the team's proposals, request further investigation, revise the goal or defer
- **AND** replaying the command returns the same meeting without duplicate dispatch

#### Scenario: Missing prerequisite
- **WHEN** the project is in Observe, the goal or a required participant is missing, execution is disabled or the budget cannot be enforced
- **THEN** the owner sees the unmet prerequisite and can return to Office without a run, issue or automatic permission change
