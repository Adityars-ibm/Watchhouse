# Guided project onboarding

## Why

A new owner can reach an empty Office and see “No projects to display” without a way to get started. Watchhouse already has a Registry, a place for onboarding reports in Memory and planning rooms, but owners must connect those pieces themselves before the team can help.

## What Changes

- Offer **Import from GitHub** and **Start from an idea** after owner sign-in. Put **Add project** in the existing portfolio picker for returning owners.
- Let an owner choose an authorized repository, describe a first goal and review a read-only assessment before saving anything to their portfolio. Show evidence, risks, gaps and assumptions they can confirm, correct or leave open.
- Let an owner with only an idea save a named brief and attach a repository later.
- Create the project in **Observe** with its own Memory and an optional team. Recommend roles, preview existing DAM profiles at desks and review project-specific assignments through Registry.
- Explain all five autonomy levels. Offer a separately authorized first planning meeting once the owner has chosen a goal, approved an eligible team and set limits. Creation alone starts no runs and writes nothing to GitHub.

## Capabilities

### New Capabilities

- `project-onboarding` — Owner-guided intake, repository assessment, evidence review, project creation and handoff to team setup and planning.

### Modified Capabilities

- `live-office` — Add entry points for first and returning owners and a selectable home for authorized projects before any DAM observation exists.

## Impact

Touches the React Office shell and new onboarding screens, authenticated service routes, SQLite storage, Registry, Memory, DAM observation and the handoff to Rooms and Run Control. Adds a server-side GitHub reader with a separate read grant. Preserves the Office v1 observation contract and existing bindings. No automatic agent provisioning, repository creation, baseline adoption, issue publication or delivery is part of setup.

See [product scope and autonomy](../../../SPEC.md#4-project-boundaries-and-levels-of-autonomy) and [design](design.md).
