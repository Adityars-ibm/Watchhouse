# Package 04 (`add-run-control`) Backend Delivery — Neon

**Scope completed:** OpenSpec tasks `1.1`, `1.2`, and `1.4` (backend only).
**Left untouched:** Task `1.3` (Astra UI), Task `2.1` (joint pairing after Astra lands), frozen `contracts/*`, `src/*`, `vite.config.ts`, `server/mock-*.ts`, `.env`, and packages `05`–`09`.

---

## 1. What Was Built

### SQLite Migration `002_run_control` & Run-Control Store (`server/store/`)
- **`server/store/migrations.ts`**: Appended migration version `2` (`002_run_control`) creating:
  - `project_control_state`: `dispatch_state` (`active` | `paused` | `frozen`), monotonic per-project `sequence`, hybrid `spend_usd` / `tokens_used` / `zero_cost_model`.
  - `run_assignments`: durable assignments with `idempotency_key` uniqueness, `pinned_revision`, `is_review_task`, estimated spend/tokens.
  - `runs`: `pinned_revision`, `lease_owner`, monotonic `lease_fencing_token`, expiring `lease_expires_at`, `requires_reconciliation`, `cancel_requested_at`, `terminal_confirmed_at`, hybrid usage/caps, and sanitized `last_tool_summary` / `handoff_summary`.
  - `run_budget_reservations`: atomic unsettled spend/token reservations per run.
  - `run_inbox` & `run_outbox`: transactional idempotency inbox and durable outbox (`pending`, `in_flight`, `acknowledged`, `reconciling`, `failed`).
  - `activity_events`: sanitized activity feed keyed uniquely by `(project_id, sequence)`.
  - `mcp_handoffs`: deduplicated scoped MCP callback receipts.
- **`server/store/sqlite-store.ts`**: Exposed `readonly db: DatabaseSync` on `RegistryStore` so run-control shares the same SQLite connection and `BEGIN IMMEDIATE` transaction helper (supporting both WAL file-backed DBs and `:memory:` tests).
- **`server/store/run-control-store.ts`**: Typed CRUD, `nextProjectSequence`, `getUnsettledReservations`, `createAssignmentAndRun`, `settleReservation`, `recordUsage`, `appendActivityEvent`, inbox/outbox helpers, and MCP handoff persistence.

### Injected Provider Adapter, Validation & Supervisor (`server/runs/`)
- **`server/runs/provider.ts`**: Injectable `RunProviderAdapter` (`submit`, `cancel`, `reconcile`, `getUsage`) plus safe `createDisabledRunProvider()` default for observer-only startup.
- **`server/runs/validation.ts`**: Typed HTTP errors (`400`/`403`/`404`/`409`/`422`), strict request/payload validators, and `sanitizeSummary()` stripping control chars and redacting raw secret/token patterns.
- **`server/runs/supervisor.ts`**:
  - `getSnapshot()`: returns `RunControlSnapshot` (`schemaVersion: 2`, `source: 'live'`) with capabilities, per-project hybrid budget + sequence + counts, cross-project profile capacity views, runs, and recent activity.
  - `dispatch()`: idempotent (`noOp: true` replay, `409` mismatch), gated on capabilities + owner project authorization + `autonomyLevel >= 1` + active isolated binding + active project `dispatchState`, atomic hybrid dollar+token reservation (enforcing `tokenCap` even when `costMicros: 0` / `zeroCostModel: true`), and cross-project profile `maxConcurrentRuns` + `reservedReviewPercent` fair queuing.
  - `claimAndExecuteNext()`: atomic lease claim with monotonic `leaseFencingToken`, expiring `leaseExpiresAt`, review-task priority, and `simulateCrashAfterSubmit` hook for deterministic crash tests.
  - `recoverOrphanedWork()`: parks expired `in_flight` runs in `reconciling` (`requiresReconciliation: true`) without submitting duplicates.
  - `recordWorkerProgress()`: rejects stale or expired `leaseFencingToken` (`409`) and frozen-project writes (`422`).
  - `executeProjectCommand()`: truthful `pause` (stops new dispatches, keeps active runs running), `resume`, `freeze` (requires `confirmed: true`, halts writes, parks active runs in `reconciling`), and `unfreeze`.
  - `executeRunCommand()`: `cancel` (requires `confirmed: true`; timeout/unconfirmed keeps `cancel_requested` with `terminalConfirmedAt: null`) and `reconcile` (recovers provider session/state/usage and settles reservations on terminal confirmation).

### Scoped MCP Callback Service (`server/mcp/`)
- **`server/mcp/handoff-service.ts`**: Validates `McpHandoffPayload` against active registry `bindingId`, matching `assignmentId` / `runId`, non-frozen project, unexpired matching `leaseFencingToken` (`409` on stale), optional scoped route `bindingId` (`403` on mismatch), and `idempotencyKey` (`noOp: true` replay, `409` on mismatch). Stores sanitized summaries only — zero stdout scraping.

### Authenticated HTTP Routes & Packaging
- **`server/index.ts`**: Extended `OfficeServerOptions` with optional `runSupervisor` and `mcpHandoff`. Reuses existing loopback `Host`/`Origin` validation (`403`), `HttpOnly; SameSite=Strict` owner session auth (`401`), `Cache-Control: no-store`, and opaque error bodies:
  - `GET /api/v1/runs` → `200` `RunControlSnapshot` (`schemaVersion: 2`, `source: 'live'`)
  - `POST /api/v1/runs/dispatch` → `200` `CommandReceipt` | `400` | `403` | `404` | `409` | `422`
  - `POST /api/v1/runs/projects/:projectId/command` → `200` `CommandReceipt`
  - `POST /api/v1/runs/:runId/command` → `200` `CommandReceipt`
  - `POST /api/v1/mcp/handoff` and `POST /api/v1/mcp/bindings/:bindingId/handoff` → `200` `CommandReceipt`
- Defaults `main()` to observer-only (`observerOnlyCapabilities()` + `createDisabledRunProvider()`) unless `WATCHHOUSE_ENABLE_RUN_CONTROL=1`.
- Milestones A (`office-v1`: `/api/v1/health`, `/api/v1/office`) and B (`registry-v1`: `/api/v1/registry*`) remain 100% backward-compatible.
- **`package.json`**: Extended `typecheck:server` to include `server/runs/*.ts` and `server/mcp/*.ts`.

---

## 2. Verification Results

| Command | Result |
| --- | --- |
| `npm run typecheck:server` | Pass (0 errors) |
| `npm run build` | Pass (`tsc --noEmit && vite build`, 914 ms) |
| `npm test` | Pass — **87/87 tests passed** (includes `tests/runs-supervisor.test.mjs`, `tests/runs-server.test.mjs`, and all Milestone A, B, and Astra UI tests) |
| `openspec validate --all --strict --no-interactive` | Pass — **10/10 changes passed** |

> Note: Loopback HTTP integration tests (`tests/server-office.test.mjs`, `tests/registry-server.test.mjs`, `tests/runs-server.test.mjs`) require running outside the restricted sandbox (`EPERM` on `127.0.0.1` connect inside the sandbox).

---

## 3. Task 2.1 Joint Acceptance & Live Pairing Evidence

Executed `2026-12-19` pairing Astra's **Runs → Live control** UI (`src/runs/*`) via Vite proxy (`http://127.0.0.1:5174/`) with Neon's live server (`127.0.0.1:8787`, `WATCHHOUSE_DEV_PORT=5174`, `WATCHHOUSE_ENABLE_RUN_CONTROL=1` using safe `createDisabledRunProvider()` so zero real `dam run` commands were executed, temporary SQLite DB `/tmp/watchhouse-04-pair.sqlite`, and temporary bindings file `/tmp/watchhouse-04-bindings.local.json` — all deleted after completion).

### Scenario-to-Check Mapping (`openspec/changes/add-run-control/specs/run-control/spec.md`)

| Scenario | Evidence (Unit + Live Pairing) |
| --- | --- |
| Crash after submit (no duplicate run) | `tests/runs-supervisor.test.mjs`, `tests/runs-ui.test.mjs`: worker restart parks run in `reconciling` (`requiresReconciliation: true`) without submitting a duplicate; reconciles cleanly. |
| Capacity exhausted (queues without blocking peers) | `tests/runs-supervisor.test.mjs`, `tests/runs-ui.test.mjs` + live pairing UI: `Profile capacity` displays cross-project `active / maxConcurrentRuns` and `reservedReviewPercent` (`Ada 1 / 2 · 25%`, `Nova 0 / 1 · 20%`, `Sage 0 / 1 · 50%`). |
| Pause during work | `tests/runs-supervisor.test.mjs`, `tests/runs-ui.test.mjs` + live pairing: `POST /api/v1/runs/projects/atlas/command` (`pause`) returned `200 paused`; subsequent dispatch rejected `422 policy_violation` while existing run remained visible. |
| Delayed acknowledgement (cancel timeout) | `tests/runs-supervisor.test.mjs`, `tests/runs-ui.test.mjs` + live pairing: `cancel` without `confirmed: true` rejected `422`; with `confirmed: true` returned `200 cancel_requested` and UI truthfully displayed `Cancel request timed out; awaiting provider confirmation of terminal state.` with `Reconcile` action. |
| Autonomy `0` / observer-only gating | `tests/runs-supervisor.test.mjs`, `tests/runs-ui.test.mjs` + live pairing: dispatch to `Beacon` (`autonomyLevel: 0`) rejected `422`; UI rendered `Observer only — read-only` with zero mutation buttons on `Beacon`. |
| Unauthenticated `401` & cookie auth | Live pairing: `GET /api/v1/runs` returned `401` (`Cache-Control: no-store`); UI rendered the in-memory `Owner secret / Start owner session` prompt with zero fixture fallback. `POST /api/v1/auth/session` returned `200` (`HttpOnly`, hidden from `document.cookie`). |
| Idempotent dispatch & `freeze` confirmation | Live pairing: repeated `POST /api/v1/runs/dispatch` returned `200 noOp: true` with the same `runId`; `freeze` without `confirmed: true` rejected `422`, with `confirmed: true` returned `200 frozen`, `unfreeze` returned `200 active`. |
| Activity feed sequence ordering | Live pairing UI rendered `Atlas #5` → `#4` → `#3` → `#2` → `#1` in strict descending sequence order. |

- **UI checks:** Zero horizontal overflow at `1440×950`, zero browser console errors.
- **Combined suite:** `npm test` **89/89 passed**, `npm run typecheck:server` exit 0, `npm run build` exit 0, `openspec validate --all --strict --no-interactive` **10/10 passed**.
- **Remaining gap:** Live execution against a real sandbox `dam run` / `dam connection` MCP endpoint is deferred to a dedicated owner-authorized sandbox run; `main()` safely defaults to observer-only (`createDisabledRunProvider()`).
- **Package `04 add-run-control` is complete.** Next exact action: begin second half of Milestone C (`05 add-team-memory` and `06 add-owner-inbox` in parallel).
- Live `dam` CLI execution adapter (replacing `createDisabledRunProvider()`) remains parked until sandbox acceptance and `WATCHHOUSE_ENABLE_RUN_CONTROL=1` rollout.
