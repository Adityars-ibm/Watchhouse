# run-control Specification

## Purpose
Dispatches and supervises bounded DAM agent runs with idempotency, crash-safe reconciliation, lease fencing, concurrency caps, and optional hybrid budgets.

## Requirements

### Requirement: Single effective dispatch
The scheduler SHALL fence stale workers, honor project and profile limits and reconcile uncertain outcomes before retry.

#### Scenario: Crash after submit
- **WHEN** a worker restarts after provider acceptance and before saving the receipt
- **THEN** it recovers the existing run or parks for reconciliation without a second submission

#### Scenario: Capacity exhausted
- **WHEN** a profile at its two-run limit receives a third assignment
- **THEN** the assignment waits and other eligible profiles can proceed

### Requirement: Truthful operator commands
The service SHALL distinguish paused dispatch, a pending cancellation and a confirmed terminal result.

#### Scenario: Pause during work
- **WHEN** an owner pauses new dispatches during an active run
- **THEN** no new tasks start and existing work remains visible until its own status changes

#### Scenario: Delayed acknowledgement
- **WHEN** a cancel request times out
- **THEN** the run stays pending or unknown until the provider confirms its final state
