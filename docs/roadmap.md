# Watchhouse engineering handoff

[Product spec](../SPEC.md) · [Astra UI + safe backend spec](SPEC_ASTRA_UI.md) · [Neon backend spec](SPEC_NEON_BACKEND.md) · [Neon brief](../NEON_HANDOFF.md) · [Shared interface](../contracts/README.md) · [Original prototype](../openspec/changes/prototype-watchhouse/tasks.md)

**Status** — All nine OpenSpec packages (`01`–`09`, Milestones A–F) plus project onboarding (`add-project-onboarding`) are implemented and archived under `openspec/changes/archive/`. The remaining active OpenSpec proposal is `add-manager-orchestration`. Use each archived `tasks.md` as the historical record.

## Work split

| ID | OpenSpec change | Proposed owner | Depends on |
| --- | --- | --- | --- |
| 01 | [dam-observer](../openspec/changes/archive/2026-12-19-add-dam-observer/proposal.md) · [scenarios](../openspec/changes/archive/2026-12-19-add-dam-observer/specs/dam-observer/spec.md) · [tasks](../openspec/changes/archive/2026-12-19-add-dam-observer/tasks.md) | Codex | None |
| 02 | [live-office](../openspec/changes/archive/2026-12-19-add-live-office/proposal.md) · [scenarios](../openspec/changes/archive/2026-12-19-add-live-office/specs/live-office/spec.md) · [tasks](../openspec/changes/archive/2026-12-19-add-live-office/tasks.md) | Neon | None for fixture development. 01 for live acceptance |
| 03 | [team-registry](../openspec/changes/archive/2026-12-19-add-team-registry/proposal.md) · [scenarios](../openspec/changes/archive/2026-12-19-add-team-registry/specs/team-registry/spec.md) · [tasks](../openspec/changes/archive/2026-12-19-add-team-registry/tasks.md) | Codex + Neon | 01 for discovery. 02 for UI integration |
| 04 | [run-control](../openspec/changes/archive/2026-12-19-add-run-control/proposal.md) · [scenarios](../openspec/changes/archive/2026-12-19-add-run-control/specs/run-control/spec.md) · [tasks](../openspec/changes/archive/2026-12-19-add-run-control/tasks.md) | Codex + Neon | 01, 03 and 02 for controls |
| 05 | [team-memory](../openspec/changes/archive/2026-12-19-add-team-memory/proposal.md) · [scenarios](../openspec/changes/archive/2026-12-19-add-team-memory/specs/team-memory/spec.md) · [tasks](../openspec/changes/archive/2026-12-19-add-team-memory/tasks.md) | Codex + Neon | 03. 04 for run handoffs |
| 06 | [owner-inbox](../openspec/changes/archive/2026-12-19-add-owner-inbox/proposal.md) · [scenarios](../openspec/changes/archive/2026-12-19-add-owner-inbox/specs/owner-inbox/spec.md) · [tasks](../openspec/changes/archive/2026-12-19-add-owner-inbox/tasks.md) | Neon + Codex | 02 for UI. 03 for project/policy rules. 04 for verified resume |
| 07 | [design-rooms](../openspec/changes/archive/2026-12-19-add-design-rooms/proposal.md) · [scenarios](../openspec/changes/archive/2026-12-19-add-design-rooms/specs/design-rooms/spec.md) · [tasks](../openspec/changes/archive/2026-12-19-add-design-rooms/tasks.md) | Neon + Codex | 04, 05, 06 |
| 08 | [governed-delivery](../openspec/changes/archive/2026-12-19-add-governed-delivery/proposal.md) · [scenarios](../openspec/changes/archive/2026-12-19-add-governed-delivery/specs/governed-delivery/spec.md) · [tasks](../openspec/changes/archive/2026-12-19-add-governed-delivery/tasks.md) | Codex + Neon | 03, 04, 05, 06, 07 |
| 09 | [bounded-research](../openspec/changes/archive/2026-12-19-add-bounded-research/proposal.md) · [scenarios](../openspec/changes/archive/2026-12-19-add-bounded-research/specs/bounded-research/spec.md) · [tasks](../openspec/changes/archive/2026-12-19-add-bounded-research/tasks.md) | Codex + Neon | 04, 05, 07. 08 for delivery receipts and outcome scorecards |

## Sequence and acceptance

| Milestone | Parallel work and exit test |
| --- | --- |
| A · Observe | Codex 01 and Neon 02 start independently against v1. First prove the fixture and endpoint separately. Then see one designated DAM agent appear in the office with accurate source, timestamps, isolation and failure states. No command authority |
| B · Configure | 03 imports an existing agent into two scoped bindings. Show effective personality per project, reject escalation, and demonstrate a second apply has no effects |
| C · Operate | 04 supervises a bounded sandbox run. A simulated crash after submission and delayed cancellation produce no duplicate. Then 05 and 06 proceed in parallel. A replacement can resume and an expired human decision cannot grant authority |
| D · Collaborate | 07 runs a pitch with blinded submissions and produces one decision, a unique issue intent and an escalation on deadlock. Keep GitHub writes stubbed until 08 |
| E · Deliver | 08 proves both PR stages and protected queue in a disposable repository. Compare shadow verdicts to human review before granting automation. The developer demo must exercise a failure, amendment and re-review |
| F · Sustain | 09 may begin after 07. Use 08 receipts for outcome metrics. Replay a week of scheduled inputs across two projects. No leakage, duplicate pitches, unapproved writes or budget overshoot |

### Codex next session

1. Take [01](../openspec/changes/add-dam-observer/tasks.md). Read [office v1](../contracts/README.md) and the existing [one-shot helper](../scripts/ask-dam.mjs). Keep that helper independent. No new DAM questions are needed for fixture development.
2. Start with an injected adapter and a synthetic authorized binding. Run a background parallel poller with per-project snapshot caching (not per-request CLI exec, since measured `approval list` ~1.45s + `agent list` ~1.81s + per-agent `session list` ~3.96s breaches `<15s p95` when sequential). Parse `stdout` strictly and ignore CLI version-skew warnings on `stderr`. Omit raw `session.title` prompts and skip `session show` transcript fetches by default. Add fake-CLI tests for missing fields, duplicate observations, timeouts and authorization loss. Build the v1 route before exposing any real inventory. Exclude raw CLI output, private sessions, secrets and identifying data from committed fixtures.
3. Own authentication, server startup, root dependency changes and same-origin proxy. Report the local start command and a redacted response shape to Neon. Treat capability gaps (`dam app`, `dam agent kept`) as unsupported. Do not infer project membership or a safe display name from provider access alone. Park `03`–`09` implementation until `01`+`02` prove out end-to-end.
4. For live acceptance, use the owner's local environment and agreed read scope. Compare the adapter with an authorized observation. Pair with Neon’s UI, test outage and recovery and capture independent evidence. Leave the final integration item open if the two sides are not both ready.

### Ownership rules

> **Updated team split:** See [SPEC_ASTRA_UI.md](SPEC_ASTRA_UI.md) and [SPEC_NEON_BACKEND.md](SPEC_NEON_BACKEND.md) for the authoritative per-owner file boundaries.

- **Astra** owns client code under `src/office/`, integration edits in `src/main.tsx`, scoped styles in `src/style.css`, frontend tests (`tests/office*.test.mjs`), plus safe credential-free backend support (`vite.config.ts`, `server/mock-office.ts`, `server/config/bindings-schema.ts`, `tests/bindings-schema.test.mjs`). No DAM CLI calls, `.env`, tokens, or auth/session logic.
- **Neon** owns the major backend (`server/index.ts`, `server/auth.ts`, `server/dam/*`, `server/store/*`, `server/mcp/*`), `scripts/ask-dam.mjs`, root dependency manifests/scripts, backend & live DAM tests (`tests/dam-*.test.mjs`, `tests/server-*.test.mjs`), and live acceptance (`02` task `1.6`). Imports `server/config/bindings-schema.ts` without modifying Astra's UI files during integration.
- **Shared** — Freeze `contracts/` at v1 for the first pair. Propose changes with a failing example before editing both consumers. For later commands agree on request, response, error, authorization, idempotency and fixture examples before the UI depends on them.
- Each owner checks only their tasks. Coordinate shared acceptance with the integrator. If exchanging copies, return only owned changes plus evidence. Reconcile task rows by ID instead of replacing the receiving workspace.
- The original workspace has no Git metadata. Do not assume a branch, remote or issue tracker exists. If a repository is attached, use one change per review and keep specification approval separate from implementation approval. Local validation is not reviewer approval.

## Verification

Use Node 22.15+ and npm. In a clean checkout install with `npm ci`. The initial development environment has OpenSpec 1.14.1. Keep its schema and do not archive an unreviewed change.

```sh
npm test
npm run build
npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts
openspec validate --all --strict --no-interactive
```

The existing test script discovers top-level `tests/*.test.mjs`. Name tests by capability. Run negative tests as well as the happy path. Record commands, counts, screenshots or sanitized receipts, untested paths and the next task ID. Report an unavailable CLI or endpoint honestly. Never replace integration evidence with a fixture pass.

### Delivery note template

```text
Package / completed task IDs / next owner
Files changed and new dependencies
Behavior demonstrated, including failure case
Test commands and results
Fixture evidence / sandbox evidence / live evidence
Unresolved risks, dependencies and next exact action
```
