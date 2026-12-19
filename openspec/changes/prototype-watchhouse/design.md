## Context

This first change is a workflow prototype. Live DAM and GitHub integration are future changes. The UI needs realistic transitions and explicit limits on what the simulation proves.

## Goals / Non-Goals

Let an operator exercise review, rework, pause and project isolation. Provide a production blueprint. Exclude real code execution, authenticated approvals, and network side effects.

## Decisions

- Use a deterministic TypeScript state machine with a timer and manual steps so operators can reproduce handoffs. Persist local data in a single browser. A project-scoped work item carries meeting notes and review history.
- Use one agent profile across project memberships. Group concurrent work by identity and expose the focused location on an interactive floor.
- Add two PR gates to the OpenSpec conventions. Only a fresh revision with two distinct non-author approvals can advance. Use simulated checks and sample reviewers. The production gate will independently verify evidence.
- Render the floor from code and mirror the controls in a text roster for keyboard access.

## Risks / Trade-offs

Local data is editable, timing depends on an active tab and sample feedback is scripted. Clearly identify the simulation. No approval here authorizes a real merge. Discard local state when retiring the demo.
