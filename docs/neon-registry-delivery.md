# Package 03 (`add-team-registry`) Backend Delivery — Neon

**Scope completed:** OpenSpec tasks `1.1`, `1.2`, and `1.4` (backend only).
**Left untouched:** Task `1.3` (Astra UI), Task `2.1` (joint pairing after Astra lands), frozen `contracts/*`, `src/*`, `vite.config.ts`, `server/mock-*.ts`, `server/config/bindings-schema.ts`, `.env`, and packages `04`–`09`.

---

## 1. What Was Built

### Single-Host SQLite Store & Migrations (`server/store/`)
- **`server/store/migrations.ts`**: Schema migration runner tracked in `schema_migrations`. Migration `001_initial_registry` creates `registry_meta`, `projects`, `skills`, `profiles`, `bindings`, `binding_leases`, `registry_revisions`, `idempotency_keys`, and `audit_events`.
- **`server/store/sqlite-store.ts`**: Uses Node 22's built-in `node:sqlite` (`DatabaseSync`) — zero native build dependencies, verified on Node `v22.15.1`, typed via `@types/node` added to `devDependencies`.
  - Configurable via `WATCHHOUSE_DB_PATH` (defaults to `watchhouse.local.sqlite`, gitignored via `*.sqlite*`).
  - Supports `:memory:` for unit and integration tests.
  - Enables `PRAGMA foreign_keys = ON`; enables `WAL` and `busy_timeout = 5000` for file-backed DBs.
  - Atomic `BEGIN IMMEDIATE` transactions; retired bindings are never deleted from `bindings` and preserve `retiredAt` and `retirementReason`.

### 4-Layer Policy, Validation, Drift & Registry Service (`server/registry/`)
- **`server/registry/validation.ts`**: Validates request envelopes for plan, apply, retire, and promote-reviewer operations.
  - Defaults omitted `project.autonomyLevel` to `0` (Observe).
  - Enforces reference-only `CredentialRef`: rejects raw secret-bearing fields (`token`, `secret`, `apiKey`, `password`, `privateKey`, etc.) and raw token patterns (`sk-`, `ghp_`, `gho_`, `github_pat_`, `xoxb-`, `AIza`, `Bearer `, private key headers) and redacts invalid `providerRef` values from diff output.
  - Provides canonical JSON serialization and SHA-256 request hashing for idempotency conflict detection.
- **`server/registry/policy.ts`**:
  - Composes 4-layer overlays (**Role → Personality → Preset → Assignment Flavour**): intersects `allowedActions` with `flavour.restrictActionsTo`, unions `requiredEvidence` with `flavour.additionalEvidence`, and takes strictest (`min`) limits (`maxSpendUsd`, `maxTokens`, `maxConcurrentRuns`).
  - Rejects `privilege_escalation` (action expansion, spend/token cap exceeding project ceiling, or dropping existing `requiredEvidence`), `incompatible_overlay` (empty intersection, duplicates, unknown refs), `fast_preset_non_reversible` (`fast` preset on high-risk or non-reversible tasks), `capacity_exceeded` (active bindings across projects exceeding `profile.maxConcurrentRuns`), and `invalid_credential_ref`.
  - Enforces strict cross-project isolation: every active binding requires `credentialBoundary: 'isolated'`, `workspaceType !== 'shared_workspace'`, `verified: true`, and non-null `proof`, plus distinct `damAgentId`, `boundaryId`, and `proof` across projects; otherwise emits `missing_isolation` (`blocked_isolation`).
- **`server/registry/service.ts`**:
  - `getSnapshot()`: returns `source: 'registry'` snapshot merging sanitized `discoveredAgents` from the read-only DAM poller.
  - `plan()`: pure dry-run with zero writes; classifies `create`, `update`, `unchanged`, `drift`, `missing_access`, `retire`, `blocked_isolation`, and `rejected_escalation`.
  - `apply()`: checks `idempotencyKey` (same payload replays `applied: false, noOp: true`; different payload throws `409`) and `expectedRevision` (`409` on mismatch), rejects `!canApply` with `422` leaving active revision untouched, returns `noOp: true` on unchanged reapply with zero duplicates, pins newly created/updated bindings to the new revision while leaving unchanged active bindings at their prior `pinnedRevision`, and retires omitted/retired bindings with history and lease closure.
  - `retireBinding()`: preserves history (`status: 'retired'`, `retiredAt`, `retirementReason`), closes open leases in `binding_leases`, increments revision, records audit event (`binding_retired`).
  - `promoteReviewer()`: promotes `reviewMode` from `'shadow'` to `'active'` only with explicit owner actor identity and recorded evaluation metrics (`evidenceSummary`, `missedDefects`, `falsePositives`) in `audit_events` (`reviewer_promoted`). Rejects non-shadow or retired bindings with `422`.

### Example Seed Configuration (`config/examples/`)
- **`config/examples/team-registry.example.json`**: Reference-only seed for `atlas` and `beacon` (`autonomyLevel: 0`), skills (`recall-handoff`, `pr-protocol`, `review-evidence`, `openspec-authoring`), profiles (`ada`, `nova`, `sage`), and 4 isolated active bindings aligned with `contracts/registry-fixtures.ts`.

### Poller Discovery & Authenticated HTTP Routes
- **`server/dam/poller.ts`**: Added `getDiscoveredAgents()` returning sanitized `DiscoveredDamAgent[]` (no prompts, session titles, or raw provider errors) and purging cached discovery entries immediately on `unauthorized`/`forbidden` provider errors.
- **`server/index.ts`**: Added optional `registry?: RegistryService` to `OfficeServerOptions` and bounded JSON body parsing (`256 KiB`). All new routes reuse loopback `Host`/`Origin` validation (`403`), `HttpOnly; SameSite=Strict` owner session auth (`401`), `Cache-Control: no-store`, and opaque error bodies:
  - `GET /api/v1/registry` → `200` `RegistrySnapshot` (`source: 'registry'`)
  - `POST /api/v1/registry/plan` → `200` `RegistryPlanDiff` (zero writes)
  - `POST /api/v1/registry/apply` → `200` `RegistryApplyResult` | `400` | `409` | `422` (`{ error: 'policy_violation', diff }`)
  - `POST /api/v1/registry/bindings/:bindingId/retire` → `200` | `400` | `404` | `409`
  - `POST /api/v1/registry/bindings/:bindingId/promote-reviewer` → `200` | `400` | `404` | `409` | `422`
- `GET /api/v1/office` and `GET /api/v1/health` remain backward-compatible with Milestone A.
- `main()` opens `openRegistryStore()` using `WATCHHOUSE_DB_PATH` and closes it cleanly on shutdown.

---

## 2. Config & Packaging Updates
- **`package.json` / `package-lock.json`**: Added `@types/node` to `devDependencies` (enabling clean `npm ci` + `tsc` typechecking of `node:sqlite`).
- **`package.json`**: Extended `typecheck:server` to include `server/store/*.ts` and `server/registry/*.ts`.
- **`.gitignore`**: Added `*.sqlite*`.

---

## 3. Verification Results

| Command | Result |
| --- | --- |
| `npm run typecheck:server` | Pass (0 errors) |
| `npm run build` | Pass (`tsc --noEmit && vite build`, 882 ms) |
| `npm test` | Pass — **61/61 tests passed** (includes `tests/registry-policy.test.mjs`, `tests/registry-server.test.mjs`, and existing Milestone A + UI tests) |
| `openspec validate --all --strict --no-interactive` | Pass — **10/10 changes passed** |

> Note: Loopback HTTP integration tests (`tests/server-office.test.mjs`, `tests/registry-server.test.mjs`) require loopback socket connect permissions outside the restricted sandbox (`EPERM` when sandboxed; green outside).
> Note: Node `v22.15.1` emits `ExperimentalWarning: SQLite is an experimental feature` on stderr when importing `node:sqlite`; exit codes and JSON HTTP bodies are unaffected.

---

## 4. Test Coverage Added
- **`tests/registry-policy.test.mjs`**: Example seed validation, tightened posture (Atlas `payments` vs. Beacon `standard` with preserved `pinnedRevision`), rejected privilege escalation (`merge_pr` + `$25` + dropped `requiredEvidence`), `fast` preset rejection, reference-only `CredentialRef` secret rejection and `autonomyLevel: 0` default, cross-project profile capacity, missing isolation & duplicate `damAgentId`, drift & `missing_access` classification, idempotent/no-op reapply & `409` conflicts, retirement preserving history & closing leases, explicit shadow reviewer promotion with audit record, and file-backed SQLite persistence across reopen.
- **`tests/registry-server.test.mjs`**: Full loopback HTTP tests covering `401`/`403`/`404`/`405`/`409`/`422`, `Cache-Control: no-store`, `HttpOnly; SameSite=Strict` cookie auth, sanitized `discoveredAgents` merge without prompt leakage, provider auth revocation purging discovery, dry-run plan (zero writes), apply + no-op reapply, retire, promote-reviewer, and Milestone A `/api/v1/health` + `/api/v1/office` compatibility.

---

## 5. Task 2.1 Joint Acceptance & Live Pairing Evidence (Milestone B Sign-Off)

Executed `2026-12-19` pairing Astra's **Live registry** UI (`src/registry/*`) via the Vite proxy (`http://127.0.0.1:5174/`) with Neon's live server (`127.0.0.1:8787`, `WATCHHOUSE_DEV_PORT=5174`, temporary SQLite DB `/tmp/watchhouse-03-pair.sqlite`, and temporary bindings file `/tmp/watchhouse-03-bindings.local.json` binding only `Dammy` `agent-4ef462ff77ae1639` — all deleted after completion).

### Scenario-to-Check Mapping (`openspec/changes/add-team-registry/specs/team-registry/spec.md`)

| Scenario | Evidence (Unit + Live Pairing) |
| --- | --- |
| Tightened posture (`Atlas` payments vs. `Beacon` standard) | `tests/registry-policy.test.mjs` + live pairing: tightened `agent-atlas-ada` to flavour `v1.3.0`, `maxSpendUsd: 3`, added `ledger_diff` (`rev 1 -> 2`); `agent-beacon-ada` kept `pinnedRevision: 1`, `maxSpendUsd: 8`, and standard evidence `['unit_tests', 'scenario_map']`. Verified live in Astra's **Effective policy preview**. |
| Attempted escalation rejected | `tests/registry-policy.test.mjs`, `tests/registry-server.test.mjs`, `tests/registry-ui.test.mjs` + live pairing: expanding `restrictActionsTo` with `merge_pr` and raising `maxSpendUsd` to `25` returned `422 policy_violation` (`canApply: false`, `violations: ['privilege_escalation', 'privilege_escalation']`), leaving active revision unchanged. |
| Missing isolation blocked | `tests/registry-policy.test.mjs`, `tests/registry-server.test.mjs`, `tests/registry-ui.test.mjs` + live pairing: adding `agent-beacon-dammy` with `credentialBoundary: 'shared'`, `verified: false`, `proof: null` returned `422` (`canApply: false`, classification `blocked_isolation`, `violations: ['missing_isolation', 'capacity_exceeded']`), leaving active revision unchanged. |
| Repeated apply is a no-op | `tests/registry-policy.test.mjs`, `tests/registry-server.test.mjs`, `tests/registry-ui.test.mjs` + live pairing: `POST /api/v1/registry/plan` returned `hasChanges: false, canApply: true`; `POST /api/v1/registry/apply` returned `200`, `applied: false, noOp: true`, `revision: 1 -> 1`, `bindingCountAfter: 4`. UI rendered `No-op: revision unchanged · Revision 3 → 3`. |
| Unauthenticated `401` & cookie auth | Live pairing: `GET /api/v1/registry` returned `401` (`Cache-Control: no-store`); UI displayed `Access denied. Sign in and reload the registry.` with zero fixture fallback. `POST /api/v1/auth/session` returned `200` with `watchhouse_session` invisible to `document.cookie` (`HttpOnly; SameSite=Strict`). |
| Retirement preserves history | Live pairing: `POST /api/v1/registry/bindings/agent-atlas-nova/retire` returned `200` (`rev 3`, `status: 'retired'`, `retiredAt` set). Live UI rendered `Bindings 3`, `History 1`, and showed `agent-atlas-nova` + reason in the retired history tab. |
| Private live discovery (no prompt/secret leak) | Live pairing: `GET /api/v1/registry` returned `source: 'registry'` with 3 sanitized `discoveredAgents` entries (including `Dammy` `agent-4ef462ff77ae1639`, `alreadyBoundToProjectId: 'watchhouse-pilot'`, zero prompts/tokens). Other unrelated agent IDs/names omitted from this note. |

- **UI checks:** Zero horizontal overflow at `1440×950`, zero browser console errors.
- **Note on combined suite:** `npm test` **64/64 passed** (including Astra's 12 UI tests), `npm run typecheck:server` exit 0, `npm run build` exit 0, `openspec validate --all --strict --no-interactive` **10/10 passed**.
- **Remaining gap (minor, non-blocking):** Optional in-memory `401` owner-secret bootstrap form inside the UI was not needed for pairing since session cookies were bootstrapped via same-origin `POST /api/v1/auth/session`; can be added alongside Phase 2 `04 add-run-control` operator UX.
- **Milestone B (`03 add-team-registry`) is complete.** Next exact action: commit & push Milestone B to `origin/main`, then draft v2 contracts for **`04 add-run-control`**.
