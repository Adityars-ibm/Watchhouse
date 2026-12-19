# dam-observer Specification

## Purpose
Observes authorized DAM agent bindings read-only via CLI polling, serving redacted Office v1 snapshots over authenticated loopback HTTP.

## Requirements

### Requirement: Authorized projection
The service SHALL serve the office v1 contract only for authorized project bindings and SHALL perform no agent writes during observation.

#### Scenario: Unbound or unauthorized agents
- **WHEN** DAM inventory contains members of a second unauthorized project
- **THEN** the response omits those agents, their titles, counts and project identifiers

#### Scenario: No session
- **WHEN** a request lacks an owner session
- **THEN** the service returns 401 or 403 without any snapshot

### Requirement: Faithful observations
The adapter SHALL distinguish fresh, unavailable and forbidden states, preserve observation time and redact provider data.

#### Scenario: Outage then recovery
- **WHEN** a previously successful provider read times out and later recovers
- **THEN** the cached observation is marked unavailable with its original timestamp until replaced by a fresh success

#### Scenario: Revocation
- **WHEN** access to a mapped provider binding is denied
- **THEN** the known project is forbidden with no cached agent details or raw provider error
