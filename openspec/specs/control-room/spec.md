# control-room Specification

## Purpose
Provides the interactive Watchhouse control room prototype for visualizing agents, rooms, projects, work items, and review stages locally.

## Requirements

### Requirement: Inspect and control project activity
The office SHALL display simulated agent locations, tasks and activity, support project filtering, and let the operator pause dispatch.

#### Scenario: Filter a shared team
- **WHEN** an operator selects a project
- **THEN** its roster contains assigned agents and its work and events exclude other projects

#### Scenario: Pause dispatch
- **WHEN** the operator pauses the simulation
- **THEN** timer ticks cannot advance work until resumed

### Requirement: Configure DAM profiles
The operator SHALL be able to save a named agent with a DAM reference, team, personality and one or more project memberships.

#### Scenario: Reuse an agent
- **WHEN** an agent is assigned to two projects
- **THEN** it appears in both project views under the same identity

### Requirement: Run an idea through both discussions
A simulated change SHALL move from research and presentation to a manager-created issue, spec review, prototype, team demo, delivery review and completion.

#### Scenario: Present a pitch
- **WHEN** research is presented for planning
- **THEN** other agents give feedback before the manager opens an issue

#### Scenario: Discuss the first slice
- **WHEN** an approved plan reaches prototype demonstration
- **THEN** the developer presents the work and peer feedback is recorded before delivery review

### Requirement: Enforce simulated review gates
Both PR stages SHALL require two distinct non-author agent approvals on the current revision before simulated merge.

#### Scenario: Revise a reviewed change
- **WHEN** changes are requested after a vote
- **THEN** merge is blocked and the revised PR requires two fresh votes

#### Scenario: Insufficient peers
- **WHEN** fewer than two eligible peers can approve
- **THEN** the change stays in review
