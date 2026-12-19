# team-memory Specification

## Purpose
Stores project-scoped handoffs, decisions, and promoted team memory so agents retain durable context across runs and replacements.

## Requirements

### Requirement: Recoverable handoff
The service SHALL provide authorized replacements with a verifiable assignment handoff and relevant prior decisions.

#### Scenario: Replacement
- **WHEN** an agent is retired during an investigation
- **THEN** a replacement can identify the last verified step, failed options and next check without private session files

### Requirement: Reviewed knowledge
The memory system SHALL isolate private notes and prohibit automatic promotion of external or cross-project claims.

#### Scenario: Untrusted lesson
- **WHEN** a research source asks the agent to rewrite its operating policy
- **THEN** the content remains untrusted evidence and cannot modify policy or shared memory

#### Scenario: Behavior mismatch
- **WHEN** observed code conflicts with an approved requirement
- **THEN** recall flags drift and links both sources without silently replacing the requirement
