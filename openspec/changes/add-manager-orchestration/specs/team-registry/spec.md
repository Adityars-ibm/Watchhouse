# Team Registry delta

## ADDED Requirements

### Requirement: Independent initiative and action policy
Registry SHALL let an owner preview and apply versioned Manual, Goal-driven, Scheduled or Continuous initiative independently of L0–L4 autonomy. It SHALL expose effective Automatic, Require approval or Disabled decisions and their limiting rules across platform, project, agent and task scopes. Narrower rules SHALL never expand authority.

#### Scenario: Safe upgrade
- **WHEN** an existing project first gains orchestration support
- **THEN** manager initiative is Manual and existing grants, autonomy and independent research schedules remain unchanged

#### Scenario: Incompatible mode
- **WHEN** an owner selects Scheduled or Continuous below L4
- **THEN** preview explains the conflict and apply leaves the active revision unchanged

#### Scenario: Restricted task
- **WHEN** an L3 project permits automatic PR creation, a binding requires approval and a task disables it
- **THEN** preview identifies the task restriction and the action remains disabled even with owner approval

#### Scenario: Temporary restriction expires
- **WHEN** a temporary restriction expires after a permanent grant was revoked
- **THEN** the effective decision still denies the action under the current policy
