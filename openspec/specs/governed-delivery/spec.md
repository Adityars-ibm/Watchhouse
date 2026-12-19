# governed-delivery Specification

## Purpose
Enforces OpenSpec-first GitHub delivery with independent revision-pinned peer approvals, security vetoes, merge gating, and single archive receipts.

## Requirements

### Requirement: Spec-first trace
The service SHALL link every delivery PR to an approved change and preserve one parent issue and one final archive per accepted change.

#### Scenario: Spec not approved
- **WHEN** a task is ready but its spec PR has not merged
- **THEN** no implementation run starts

#### Scenario: Several deliveries
- **WHEN** one of multiple required implementation PRs merges
- **THEN** the parent remains open until final verified delivery incorporates the archive

### Requirement: Independent current evidence
Each spec and implementation PR SHALL require two distinct eligible current approvals, green trusted checks, no unresolved blocker or veto and all relevant owner decisions.

#### Scenario: Ineligible votes
- **WHEN** a contributor, alias, shadow reviewer or author-controlled delegate submits an approval
- **THEN** the vote cannot satisfy either independent slot

#### Scenario: Revision changes
- **WHEN** the reviewed head, base, spec digest or policy changes before merge
- **THEN** the candidate blocks until fresh evidence and approvals are recorded

#### Scenario: Eligible candidate
- **WHEN** a low-risk level 3 change passes both approvals and required checks on the exact merge candidate
- **THEN** only the merge service may queue it and the resulting receipt links back to the decision
