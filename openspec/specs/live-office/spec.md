# live-office Specification

## Purpose
Renders the live Watchhouse office floor, roster, and freshness states from validated read-only Office v1 snapshots and fixture previews.

## Requirements

### Requirement: Source separation
The office SHALL distinguish simulation, fixture and live data, with no simulated controls or fallback activity in the read-only views.

#### Scenario: Source switch
- **WHEN** a user switches to Live while a simulated item is in progress
- **THEN** only the observer is shown and a failed request displays a disconnected state without sample agents

#### Scenario: Return to simulation
- **WHEN** the user returns to Simulation after a pending observer request
- **THEN** the simulation remains intact and the late observer result cannot overwrite it

### Requirement: Portfolio and recovery
The observer SHALL filter before grouping, preserve concurrent assignments and convey stale data visibly and through text.

#### Scenario: Two projects
- **WHEN** the shared fixture is opened in the portfolio and then filtered to Atlas
- **THEN** Nova has two assignments in the portfolio and only her Atlas presentation in the filtered view

#### Scenario: Recovery
- **WHEN** the recovery fixture replaces the unavailable Beacon observation
- **THEN** Nova retains one Beacon assignment with a fresh status and no duplicate run

#### Scenario: Access lost
- **WHEN** the application replies with 401 or 403
- **THEN** all live profiles, counts and open details disappear immediately
