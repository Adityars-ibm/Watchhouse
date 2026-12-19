# Watchhouse · Astra Specification for Package `04` (`add-run-control`)

**Owner:** Astra  
**Scope:** Package `04` task `1.3` ([add-run-control/tasks.md](../openspec/changes/add-run-control/tasks.md)) + optional Milestone A/B UI polish (in-memory `401` owner-secret bootstrap prompt)  
**Shared Contract:** [RUN-CONTROL-README.md](../contracts/RUN-CONTROL-README.md) · [run-control-v2.ts](../contracts/run-control-v2.ts) · [run-control-fixtures.ts](../contracts/run-control-fixtures.ts)  
**Prerequisite Status:** Milestones A (`01`+`02`) and B (`03`) are complete and pushed (`2d0722b`).

---

## 1. Mission & Ownership Boundary

Astra builds the offline-testable **Run Control, Hybrid Budget & Activity Feed UI** against the frozen `contracts/run-control-v2.ts` contract and synthetic fixtures, in parallel with Neon building the supervisor, fenced leases, hybrid budget engine, and scoped MCP server (`server/runs/`, `server/mcp/`, `server/store/`).

| Owner | Paths Owned | Notes |
| --- | --- | --- |
| **Astra** | `src/runs/*`, `tests/runs-ui*.test.mjs`, `server/mock-runs.ts`, `docs/astra-runs-delivery.md`, minimal nav/entry wiring in `src/main.tsx` + scoped styles in `src/style.css` | Run control UI, pure validators, confirmation dialogs, mock |
| **Neon (do not edit)** | `server/runs/*`, `server/mcp/*`, `server/store/*`, `server/registry/*`, `server/index.ts`, `server/auth.ts`, `server/dam/*`, `tests/runs-server*.test.mjs`, `tests/runs-supervisor*.test.mjs` | Supervisor, leases, reconciliation, MCP, real routes |
| **Frozen shared** | `contracts/office-v1.ts`, `contracts/registry-v1.ts`, `contracts/run-control-v2.ts`, `*fixtures.ts`, `*README.md` | Coordinate before changing |
| **Keep stable** | `src/model.ts`, `src/art.ts`, `src/office/*`, `src/registry/*`, `tests/model.test.mjs`, `tests/office*.test.mjs`, `tests/registry-ui.test.mjs`, `.env` | Do not regress Milestones A or B |

**Hard prohibitions for Astra:**
- Never spawn `dam` CLI or read `.env` / credentials.
- Never allow operator control buttons when `capabilities.runControl === false` or `project.autonomyLevel === 0`.
- Never execute `freeze` or `cancel` without an explicit confirmation modal (`confirmed: true`).
- Never mark a `cancel_requested` or `reconciling` run as cancelled/failed locally — show truthful pending/unknown status until the server confirms.

---

## 2. UI Requirements (`04` task `1.3`)

1. **Mode Isolation:**
   - Add a **Runs** view alongside Office and Registry with explicit **Fixture preview** (offline default across all 6 fixtures) and **Live control** mode (calling `/api/v1/runs*` via injected transport).
   - Never fall back silently to fixtures if live requests fail or return `401`/`403`.
2. **Permission- & Capability-Aware Controls:**
   - Project cards showing `autonomyLevel`, `dispatchState` (`active` / `paused` / `frozen`), sequence number, queued/active/reconciling counts, and **Pause / Resume / Freeze / Unfreeze** controls gated by `capabilities` and `autonomyLevel >= 1`.
   - Run rows showing `state` badge (text + visual: `queued`, `running`, `waiting`, `blocked`, `paused`, `cancel_requested`, `cancelled`, `reconciling`, `stalled`, `unknown`, `completed`, `failed`), `pinnedRevision`, `leaseFencingToken`, `lastToolSummary`, `handoffSummary`, and **Cancel / Reconcile** controls.
   - Explicit confirmation dialog required before submitting `freeze` or `cancel` (warning that delayed provider confirmation keeps state pending/unknown).
   - In `observerOnlyReadOnlyFixture` (or `capabilities.runControl === false` / `autonomyLevel === 0`), hide/disable all mutation controls and show a clear **Observer only — read-only** banner.
3. **Hybrid Dollar + Token Budget Bars:**
   - Render both **spend (`$spendUsd / $spendCapUsd`)** and **tokens (`tokensUsed / tokenCap`)** per project and per run.
   - When `zeroCostModel === true`, display an explicit **"Zero-cost model · token cap enforced"** label so operators never mistake `$0` spend for unlimited budget.
   - Highlight `budgetExhausted === true` distinctly.
4. **Profile Capacity & Fair Queue:**
   - Show each profile's cross-project `activeRuns / maxConcurrentRuns`, `reservedReviewPercent`, and `queuedAssignments` (marking `exhausted` clearly while showing eligible profiles remain runnable).
5. **Live Activity Feed:**
   - Ordered by project `sequence` / `timestamp`, showing `actor` (`owner`, `supervisor`, `agent_mcp`), `kind`, sanitized `summary`, and linked `runId`/`bindingId`.
6. **Optional Polish:**
   - Minimal in-memory `401` owner-secret prompt in Live mode posting to `POST /api/v1/auth/session` (never persisted to `localStorage`, URL, or logs).

---

## 3. Pure Helpers & Tests (`tests/runs-ui.test.mjs`)

Keep validation & control-gating helpers pure in `src/runs/validation.ts` (explicit `.ts` imports, no DOM/fetch/`Date.now()`):
- Validate `RunControlSnapshot` and `CommandReceipt` against `contracts/run-control-v2.ts` (`schemaVersion === 2`, matching `source`, non-negative budget numbers, valid states).
- Test `canProjectControl(project, capabilities, command)` and `requiresConfirmation(command)` (`freeze` and `cancel` return `true`).
- Test all 6 shared fixtures in `contracts/run-control-fixtures.ts`.
- Verify keyboard accessibility, `prefers-reduced-motion`, and clean `390px` + `1440px` layouts (screenshots in `docs/astra-runs-screenshots/`).

---

## 4. Verification & Delivery (`docs/astra-runs-delivery.md`)

1. `npm test` — all existing 64 tests + new `tests/runs-ui*.test.mjs` pass.
2. `npm run build` — `tsc --noEmit && vite build` pass.
3. `openspec validate --all --strict --no-interactive` — all 10 changes pass.
4. Check off only task `1.3` in `openspec/changes/add-run-control/tasks.md` (leave `1.1`, `1.2`, `1.4` for Neon and `2.1` for joint pairing).

### Copy-Ready Prompt for Astra

> Work in Watchhouse (`/Users/adityars/personal_projects/DamTown`, clean `main` at `2d0722b`; Milestones A and B are complete). Read `docs/SPEC_ASTRA_RUN_CONTROL.md`, `contracts/RUN-CONTROL-README.md`, `contracts/run-control-v2.ts`, `contracts/run-control-fixtures.ts`, and `openspec/changes/add-run-control/`. Implement Astra's Package `04` scope (task `1.3`): (1) pure runtime validators & capability/confirmation helpers in `src/runs/validation.ts` + `tests/runs-ui.test.mjs` covering all 6 shared fixtures, (2) Runs UI (`src/runs/*`, minimal nav wiring in `src/main.tsx`, scoped styles in `src/style.css`) with Fixture preview and Live control modes, permission/capability-aware controls, confirmation dialogs for `freeze`/`cancel`, truthful `reconciling`/`cancel_requested`/`stalled`/`unknown` states, hybrid dollar+token budget bars (`zeroCostModel` badge), cross-project profile capacity cards, and live activity feed, plus strictly read-only rendering when `runControl === false` or `autonomyLevel === 0`, (3) optional loopback mock `server/mock-runs.ts`, and (4) optional minimal in-memory `401` owner-secret prompt posting to `POST /api/v1/auth/session` (never persisted). Stay strictly within Astra's file ownership boundary — do not touch `server/runs/*`, `server/mcp/*`, `server/store/*`, `server/registry/*`, `server/index.ts`, `server/auth.ts`, `server/dam/*`, `contracts/*`, `src/model.ts`, `src/art.ts`, or `.env`. Run all verification commands from `docs/SPEC_ASTRA_RUN_CONTROL.md` §4, capture `390px` and `1440px` fixture screenshots (`docs/astra-runs-screenshots/`), check off only task `1.3` in `openspec/changes/add-run-control/tasks.md`, and write `docs/astra-runs-delivery.md`.
