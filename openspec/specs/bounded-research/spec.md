# bounded-research Specification

## Purpose
Runs bounded, untrusted-signal research intake with quiet-source prechecks, RICE scoring, pitch caps, and planning-only promotion.

## Requirements

### Requirement: Bounded discovery
The research loop SHALL deduplicate signals and enforce per-project pitch, spend and capacity limits before dispatch. On-demand bounded research runs at Autonomy Level 1; unattended scheduled research loops require Autonomy Level 4.

#### Scenario: Quiet source
- **WHEN** a scheduled input precheck finds no changes
- **THEN** no new research model run is submitted

#### Scenario: Over cap
- **WHEN** a fourth qualifying proposal arrives after three weekly pitches under the default policy
- **THEN** the candidate remains in the backlog until capacity opens and no implementation task starts

### Requirement: Evidence and outcomes
Every new research proposal SHALL link its evidence, uncertainty and proposed experiment to a planning decision before delivery.

#### Scenario: Repeated discovery
- **WHEN** a new source corroborates a previously declined idea
- **THEN** it is linked to the existing decision and may trigger reconsideration without a duplicate delivery issue

#### Scenario: Reviewer score improves
- **WHEN** an agent accumulates positive findings
- **THEN** its authority remains unchanged pending explicit promotion
