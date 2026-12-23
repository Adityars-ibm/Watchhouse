# Human governance

## Purpose

Give project owners and authorized read-only auditors searchable plain-language timelines, explicit control records, zero-dependency exports, revocable project-scoped access grants, blind-submission masking, and clear review-approval rules.

## ADDED Requirements

### Requirement: Searchable plain-language governance timeline and controls
The governance API and UI SHALL present correlated plain-language timelines spanning blocked attempts, human decisions, revisions, independent verification, and outcomes, plus governance control records (`approve`, `freeze`, `unfreeze`, `revoke`, `rollback`, `pause`, `resume`) carrying explicit `scope`, `impact`, and `verificationStatus`.

#### Scenario: Correlated assignment story
- **WHEN** an owner queries the timeline filtered by a `correlationId`
- **THEN** the API returns the ordered ledger events and attached append-only corrections without exposing raw prompts or private notes

#### Scenario: Blind submission masking before reveal
- **WHEN** a viewer reads a timeline containing unrevealed blind submissions
- **THEN** masked entries return `blindMasked: true` without leaking hidden submission content until reveal

### Requirement: Zero-dependency audited exports
The server SHALL provide zero-dependency governance exports in Markdown (`text/markdown`), standalone HTML (`text/html`), and built-in PDF 1.4 (`application/pdf`). Every export request SHALL append an audit record to `ledger_events`.

#### Scenario: PDF export produces valid PDF 1.4 and ledger receipt
- **WHEN** an authorized owner or viewer with `export:read` requests `GET /api/v1/governance/export?projectId=atlas&format=pdf`
- **THEN** the server returns `200` with `Content-Type: application/pdf`, a valid PDF 1.4 body, redacted content only, and records an `export` event in `ledger_events`

### Requirement: Project-scoped revocable viewer grants
Owners SHALL be able to issue and revoke read-only viewer grants stored in `viewer_grants` as SHA-256 token hashes. The plaintext token SHALL be returned only once upon issuance. All governance reads and exports SHALL reject unauthorized, revoked, expired, or cross-project viewer tokens with `403` or `404` and zero cross-project counts or inference.

#### Scenario: Revoked or cross-project viewer token denied
- **WHEN** a viewer presents a revoked grant token or requests a different `projectId`
- **THEN** the server returns `403` (or `404` for scoped items) with no event counts, existence hints, or data from the unauthorized project

#### Scenario: Owner grant lifecycle audited
- **WHEN** an owner issues or revokes a viewer grant
- **THEN** the token hash is stored or invalidated immediately, plaintext tokens are omitted from subsequent `GET /api/v1/governance/grants` responses, and a `viewer_grant` event is recorded in `ledger_events`

### Requirement: Review-approval policy clarity (BUG-016)
The governance policy SHALL keep `fast_path` (`requiredApprovals: 1`) strictly for non-functional low-risk changes and `requiredApprovals: 2` for functional and specification PRs, explicitly permitting any active non-author independent role to satisfy the second approval.

#### Scenario: Non-author independent role satisfies second approval
- **WHEN** a functional or spec PR has one independent QA approval and one independent approval from an active non-author role such as Architect, Security, or Research
- **THEN** the review-approval policy counts both distinct eligible approvals and satisfies `requiredApprovals: 2`

#### Scenario: Fast path restricted to non-functional low-risk changes
- **WHEN** a functional or specification PR requests `fast_path` single-approval eligibility
- **THEN** the policy rejects `requiredApprovals: 1` and enforces `requiredApprovals: 2`
