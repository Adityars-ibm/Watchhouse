# owner-inbox Specification

## Purpose
Surfaces owner decisions, failed checks, and parked escalations in a human-in-the-loop inbox before blocked work resumes.

## Requirements

### Requirement: Actionable requests
The inbox SHALL show the owner what is blocked, what was tried, parallel work, the exact decision, deadline, fallback and completion check.

#### Scenario: Owner replies
- **WHEN** an owner marks a dependency complete but the independent check fails
- **THEN** the request remains open with verification failure and unrelated work proceeds

### Requirement: Bounded fallback
The service SHALL treat high-risk requests as blocked until explicitly authorized and verified.

#### Scenario: Authorization expires
- **WHEN** a production release request passes its deadline unresolved
- **THEN** the dependent release remains parked and an escalation is visible

#### Scenario: Duplicate reply
- **WHEN** the same verified decision arrives twice
- **THEN** only one receipt and one resume command are created
