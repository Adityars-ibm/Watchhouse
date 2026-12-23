# Agent evaluations

## Purpose

Provide owner-reviewable, evidence-grounded agent evaluations across all 8 registry roles with explicit score withholding, metric re-normalization, independent critical incident visibility, disputes, append-only corrections, and zero automatic consequences.

## ADDED Requirements

### Requirement: Draft-first owner-published role rubrics
The system SHALL maintain versioned `evaluation_rubrics` for all 8 `RegistryRole` values (`manager`, `research_lead`, `research`, `architect`, `backend`, `ui`, `qa`, `security`) using the 7-dimension 100-pt default weights: Task success 25, Quality 20, Learning and memory 15, Decision quality 10, Collaboration 10, Efficiency 10, Governance 10. New rubrics SHALL start as `draft` until an owner executes Approve & Publish, which SHALL be audited in `ledger_events`.

#### Scenario: Draft rubric requires owner publication
- **WHEN** a rubric is created for a role in a project
- **THEN** its status is `draft` with `approvedBy: null` and it transitions to `published` only after an owner calls Approve & Publish with an audited `rubric_change` ledger event

### Requirement: Evidence-grounded scoring, withholding, and re-normalization
Evaluations SHALL compute deterministic scores first, with optional human calibration. The system SHALL withhold the total score as `insufficient_evidence` if the outcome is unverified OR less than `60%` of rubric weight has evidence. Unreported or inapplicable metrics (such as unreported token usage from Bob Shell) SHALL be marked `not_applicable` and remaining applicable weights SHALL be re-normalized with all exclusions displayed explicitly.

#### Scenario: Insufficient evidence withholds total score
- **WHEN** an evaluation has an unverified outcome or only `35%` evidence coverage against a `60%` minimum
- **THEN** `status` is `insufficient_evidence`, `normalizedTotalScore` is `null`, and `scoreWithheldReason` states why the score was withheld

#### Scenario: Unreported metric re-normalized explicitly
- **WHEN** an agent runtime reports `0` or unreported tokens for the 10-pt `efficiency` dimension
- **THEN** `efficiency` is marked `not_applicable`, the remaining 90 points are re-normalized to 100 points, and `excludedDimensions` explicitly documents the exclusion

### Requirement: Independent critical incidents and no automatic consequences
Critical governance incidents SHALL remain visible on an evaluation independently of total numeric score. Evaluations SHALL NOT automatically grant permissions, promote reviewers, or rewrite agent personality or memory (`autoPermissionGrant: false`, `autoReviewerPromotion: false`, `autoPersonalityRewrite: false`).

#### Scenario: High score does not hide critical incident
- **WHEN** an agent scores `89` during a period containing a blocked secret-pattern write incident
- **THEN** `criticalIncidents` surfaces the incident alongside the evaluation regardless of the high total score

### Requirement: Disputes, append-only corrections, and owner-only visibility
Evaluations SHALL support disputes and attributed append-only `evaluation_corrections` preserving the original evaluation record intact. In Wave A, all `/api/v1/evaluations/*` endpoints SHALL be restricted to authenticated project owners; agents and viewer grants MUST be denied.

#### Scenario: Agent or viewer denied evaluation read
- **WHEN** an agent or viewer token requests `GET /api/v1/evaluations` or `GET /api/v1/evaluations/rubrics`
- **THEN** the server responds with `403` and returns no evaluation scores or rubric data

#### Scenario: Attributed correction preserves original score
- **WHEN** an owner records a correction for a disputed evaluation
- **THEN** the original `rawWeightedTotal` and prior dimension values remain recorded in the `evaluation_corrections` delta and a ledger event is appended
