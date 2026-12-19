# team-registry Specification

## Purpose
Manages governed projects, shared agent profiles, and isolated DAM bindings with dry-run plan/diff validation and reference-only credentials.

## Requirements

### Requirement: Reproducible behavior
The registry SHALL version role, personality, preset, skill set and assignment flavour without weakening platform or project policy.

#### Scenario: Tightened posture
- **WHEN** the same profile receives a payments overlay in Atlas and a standard task in Beacon
- **THEN** only the Atlas run requires payments evidence and both runs retain their pinned versions

#### Scenario: Attempted escalation
- **WHEN** a proposed role or flavour expands a grant or lowers a required threshold
- **THEN** the registry rejects it and leaves the active revision untouched

### Requirement: Safe membership
The registry SHALL require separate approved bindings across isolation boundaries and preserve retired agent history.

#### Scenario: Missing isolation
- **WHEN** a second project requests an execution environment that cannot isolate its credentials
- **THEN** the proposed binding stays blocked and cannot receive dispatches

#### Scenario: Repeated apply
- **WHEN** an approved revision is applied twice
- **THEN** the second application creates no duplicate binding, role or grant
