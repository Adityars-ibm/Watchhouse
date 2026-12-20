# Live Office onboarding

## ADDED Requirements

### Requirement: Project setup entry points
The Office SHALL offer project setup from an authenticated empty portfolio and from the portfolio picker for returning owners. Setup SHALL be separate from the read-only observation surface and remain operable by keyboard on mobile and desktop.

#### Scenario: First visit
- **WHEN** an owner has no projects and no configured DAM agents
- **THEN** the welcome screen offers Import from GitHub and Start from an idea
- **AND** unavailable integrations explain their prerequisites without blocking idea intake

#### Scenario: Add another project
- **WHEN** an owner chooses Add project from a populated portfolio and cancels setup
- **THEN** Office restores the previous selection and focus without changing any project

#### Scenario: Unauthenticated access
- **WHEN** someone tries to add a project without an owner session
- **THEN** Office offers sign-in and the service rejects the request without reading repositories or saving changes

#### Scenario: Failed portfolio request
- **WHEN** the portfolio cannot be loaded or the session has expired
- **THEN** Office shows a retry or sign-in state and never treats an error as a verified empty portfolio

### Requirement: Project visibility before observation
The Office SHALL allow an owner to select an authorized saved project independently of agent activity. It SHALL distinguish setup status from live DAM evidence and retain existing authorized observer projects without duplication.

#### Scenario: Project without a binding
- **WHEN** an owner completes setup without agents
- **THEN** Office selects that project and shows its goal, current autonomy, a link to its brief or report and the option to assign a team, with no invented people or activity

#### Scenario: Observation becomes available
- **WHEN** a matching authorized observation arrives for a saved project
- **THEN** the picker contains a single entry for that project and the roster shows only observed assignments scoped to that selection with their actual freshness

#### Scenario: Access lost during setup
- **WHEN** the owner session is revoked or Office receives a 401 or 403 for the active project
- **THEN** live portfolio details, drafts and reports disappear immediately and late responses cannot restore them
