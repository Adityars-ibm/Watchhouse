# design-rooms Specification

## Purpose
Coordinates structured planning, architecture, demo, and retrospective rooms with blind round-1 submissions, escalations, and planning intents.

## Requirements

### Requirement: Independent discussion
The system SHALL collect blind first responses, record attributed evidence and escalate unresolved disagreements after two rounds.

#### Scenario: Blind first round
- **WHEN** a participant has submitted a position before other required peers respond
- **THEN** neither that response nor its content is exposed to peers through meeting or activity surfaces

#### Scenario: Deadlock
- **WHEN** the second round ends without an eligible decision
- **THEN** the owner receives options and dissent while the affected transition remains blocked

### Requirement: Decision effects
Only a recorded planning acceptance SHALL create a parent issue intent. A demo scope change SHALL reopen the spec gate.

#### Scenario: Duplicate acceptance
- **WHEN** an accepted decision is delivered twice
- **THEN** one parent issue intent exists keyed by that decision

#### Scenario: New requirement
- **WHEN** a developer presents a prototype and the team requests changed acceptance criteria
- **THEN** dependent implementation pauses for a spec amendment and another demo
