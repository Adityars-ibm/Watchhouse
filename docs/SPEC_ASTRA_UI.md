# Watchhouse · Astra Specification (UI + Safe Backend Support)

**Owner:** Astra  
**Scope:** Package `02` ([add-live-office](../openspec/changes/add-live-office/tasks.md), tasks `1.1`–`1.5` and `2.1`) plus three safe, credential-free backend support modules that unblock local integration without touching DAM, auth, or secrets.  
**Pair Spec:** [Neon Backend Spec](SPEC_NEON_BACKEND.md) · **Shared Contract:** [contracts/README.md](../contracts/README.md) · [office-v1.ts](../contracts/office-v1.ts) · [fixtures.ts](../contracts/fixtures.ts)

---

## 1. Mission & Ownership Boundary

Astra builds the complete read-only Live Office UI, the dev proxy, a fixture-backed mock HTTP server, and the pure binding-config schema/validator. You can deliver and test 100% of this spec offline with zero credentials and zero dependency on Neon's live server.

| Owner | Paths Owned | Notes |
| --- | --- | --- |
| **Astra** | `src/office/*`, integration edits in `src/main.tsx`, scoped styles in `src/style.css`, `tests/office*.test.mjs` | React observer UI, pure projection, polling client, UI tests |
| **Astra (safe backend)** | `vite.config.ts`, `server/mock-office.ts`, `server/config/bindings-schema.ts`, `tests/bindings-schema.test.mjs`, `docs/astra-delivery.md` | No CLI calls, no `.env`, no tokens, no auth/session logic |
| **Neon (do not edit)** | `server/index.ts`, `server/auth.ts`, `server/dam/*`, `server/store/*`, `server/mcp/*`, `scripts/ask-dam.mjs`, `tests/dam-*.test.mjs`, `tests/server-*.test.mjs`, `package.json` server scripts/deps | Live DAM observer, background poller, auth, SQLite control plane, MCP server |
| **Frozen shared** | `contracts/office-v1.ts`, `contracts/fixtures.ts`, `contracts/README.md` | Propose changes with a failing example before editing |
| **Keep stable** | `src/model.ts`, `src/art.ts`, `tests/model.test.mjs`, `.env`, other OpenSpec changes | Reuse pixel art and simulator model without rewriting them |

**Hard prohibitions for Astra:**
- Never spawn or import `dam` CLI (`child_process` calls to `dam` are strictly forbidden).
- Never read `.env`, `auth.toml`, or any provider token; never introduce `VITE_*` credentials.
- Never implement real session/auth/CSRF middleware or real database persistence.
- Never fall back to demo/simulation agents when Live mode fails, times out, or returns `401`/`403`.
- Never write real live data into `localStorage` (`watchhouse:v1` belongs exclusively to Simulation).

---

## 2. UI Requirements (`02 add-live-office`)

### 2.1 Pure Observer Projection (`src/office/projection.ts` + `tests/office-projection.test.mjs`)
Keep this module pure (no DOM, no `fetch`, no global `Date.now()`) and import TypeScript files with explicit `.ts` extensions so Node `--experimental-strip-types` can test it directly.

- **Runtime validation:** Validate incoming JSON against the discriminated unions in `contracts/office-v1.ts`:
  - `schemaVersion === 1`, `source === 'fixture' | 'dam'`, valid UTC ISO-8601 `snapshotAt`.
  - Reject any `status: 'forbidden'` project with non-null `observedAt` or non-empty `agents`.
  - Reject any `state: 'blocked'` run with missing/empty `blocker`, and any non-blocked run with non-null `blocker`.
  - Reject mismatched `source` (e.g., `'fixture'` arriving in Live mode) and malformed records.
- **Clock-skew-safe staleness:** Accept `(snapshot, receivedAtMs, localNowMs)` and mark a project stale when `status === 'unavailable'`, `observedAt === null`, or:
  ```ts
  (Date.parse(snapshot.snapshotAt) - Date.parse(observedAt)) + Math.max(0, localNowMs - receivedAtMs) > 30_000
  ```
- **Filter before group:** When a project is selected, filter `projects` down to that project *before* grouping by `profileId`, computing run/blocker counts, deriving floor positions, or populating the inspector. In Portfolio view, show distinct profiles with all visible assignments linked.
- **Deterministic precedence (`contracts/README.md`):**
  - Profile `name` and `role`: take from the first visible project with `status === 'ok'` (tie-break lexicographically by `project.id`), falling back to the first visible binding. Show per-project role in the inspector if bindings differ.
  - Floor avatar room: prefer fresh (`ok`) over stale (`unavailable`), then `blocked` > `running` > `waiting` > `unknown`, then non-null `room` over `null`, then `design` over other rooms, tie-breaking by earliest `startedAt` then `bindingId`/`run.id`.
  - If all runs have `room: null` or `runs` is empty, mark the profile as **unlocated** / **idle** — never infer a physical room from `role`.
- **Keying:** Key runs uniquely by `${bindingId}:${run.id}` so replay/recovery updates existing runs without duplicates.

### 2.2 Source Switcher & State Isolation (`src/main.tsx` integration)
- Explicit 3-mode selector: **Simulation** (offline default), **Fixture preview**, **Live read-only**.
- Fixture preview lets the user pick between `fixture()`, `recovery()`, `emptyFixture()`, and `edgeCasesFixture()` from `contracts/fixtures.ts`.
- Stop the simulation interval timer while in Fixture or Live mode while preserving the user's pause preference and `watchhouse:v1` state in `localStorage`.
- Remove/hide all simulation-only buttons and mutation handlers (`Pause`, `Hold`, `Step`, `New idea`, `Request changes`, `Reopen spec`, `Add/Edit agent`, merge actions) in Fixture and Live modes.
- **Crash-safety fix:** Guard all modal/inspector lookups in `src/main.tsx` against missing IDs (replacing unsafe non-null assertions like `find(modal.id)!`). When a project, profile, or run vanishes on snapshot replacement or `401`/`403`, close or clear the stale modal immediately.

### 2.3 Pixel Office & First-Class Unlocated / Live Roster
- Reuse existing floor and character rendering from `src/art.ts` via a thin presentation adapter.
- **Milestone A reality:** Because DAM has no native `room`, `project`, or `role`, real live DAM agents will arrive with **`room: null`** until Watchhouse room mapping lands. Make the **Unlocated / Live Roster** panel a first-class, always-accessible view rather than a hidden overflow list so Live mode is immediately useful on day one.
- Render distinct, accessible states (text + visual badge, not color alone):
  - **Loading** (initial Live request in flight)
  - **Empty** (`projects: []` — never substitute sample characters)
  - **Forbidden project** (`status: 'forbidden'` — zero agents, zero prior runs, zero timestamps)
  - **Stale** (retains last known position/data clearly labeled stale with age & timestamp)
  - **Disconnected / Error** (network failure or `503` — retains last snapshot marked stale while retrying)
  - **Access denied (`401`/`403`)** (immediately clears all live profiles, counts, inspector, and activity)
  - **Reconnecting** (shows backoff countdown / retry status)
- Profile inspector must display every visible assignment (project, binding, role, state, elapsed time from `startedAt`, room or "Unlocated", task or "No title", safe tool summary or "Unavailable", blocker text if blocked).

### 2.4 Polling Client (`src/office/client.ts` + `tests/office-client.test.mjs`)
- Injectable `fetchImpl`, `now`, and timer hooks for deterministic Node unit testing.
- Poll `GET /api/v1/office` every **10 seconds** while the document is visible; allow at most **1 request in flight**; refresh immediately when tab returns to visible.
- Enforce a bounded request timeout (e.g., 8s) via `AbortController`.
- Abort active requests and increment a generation/epoch counter on mode switch, unmount, or session change so late responses are silently discarded.
- On `401` or `403`: stop displaying all live data immediately and clear in-memory snapshots and selections.
- On network error, timeout, or `503`: transition to disconnected/reconnecting state, mark remaining in-memory observations stale, and retry with bounded exponential backoff up to **60 seconds**.
- Validate every response with the runtime validator from `src/office/projection.ts`; malformed payloads or `source !== 'dam'` trigger an error state without corrupting simulation state or substituting fixtures.

### 2.5 Responsive Layout, Accessibility & Visual Quality
- Verify clean layout at both **390px** (mobile) and **1440px** (desktop).
- Preserve full keyboard navigation across source switcher, project filter, floor/roster selection, and inspector dialog (`Escape` closes).
- Respect `prefers-reduced-motion` (disable walking/bobbing/pulse animations when requested).
- Do not add a UI component library or heavy dependency; keep using React, TypeScript, Vite, and Lucide.

---

## 3. Safe Backend Support Modules (Astra)

These three modules are strictly credential-free and safe to build without DAM access.

### 3.1 Vite Dev Proxy (`vite.config.ts`)
- Forward `/api/v1` to `process.env.WATCHHOUSE_API_ORIGIN || 'http://127.0.0.1:8787'` with `changeOrigin: false` so Neon's server receives the exact `Host` / `Origin` headers for strict loopback verification.
- Never embed secrets or `VITE_*` tokens in `vite.config.ts`.
- Keep existing `vite build` output behavior unchanged.

### 3.2 Fixture Mock HTTP Server (`server/mock-office.ts`)
A lightweight, zero-dependency `node:http` server listening on `127.0.0.1:8787` (configurable via `MOCK_OFFICE_PORT`) that lets Astra exercise real browser `fetch()` + Vite proxy + error handling before Neon's live server is ready.
- Endpoint: `GET /api/v1/office` — always sets `Cache-Control: no-store` and `Content-Type: application/json`.
- Supports `?scenario=` query param (or env `MOCK_OFFICE_SCENARIO` default `'default'`):
  - `default` → `200` with `fixture(Date.now())` (with `source` overridden to `'dam'` only when `?asDam=1` is passed for live-client plumbing tests; default stays `'fixture'` so the client never confuses mock data with verified live data unless explicitly configured in test mode).
  - `recovery` → `200` with `recovery(Date.now())`
  - `empty` → `200` with `emptyFixture(Date.now())`
  - `edge` → `200` with `edgeCasesFixture(Date.now())`
  - `401` → `401` opaque `{ error: 'unauthorized' }`
  - `403` → `403` opaque `{ error: 'forbidden' }`
  - `503` → `503` opaque `{ error: 'unavailable' }`
  - `slow` → delays 10s then returns `default` (exercises client timeout & abort)
  - `malformed` → `200` with invalid schema JSON (exercises client rejection)
- Also exposes `GET /api/v1/health` returning `{ ok: true, mode: 'mock' }`.
- Refuse to bind to any non-loopback host (`0.0.0.0` rejected).
- Run command note: document how to run via `node --experimental-strip-types server/mock-office.ts` in `docs/astra-delivery.md` (coordinate with Neon before editing `package.json`).

### 3.3 Pure Binding-Config Schema & Validator (`server/config/bindings-schema.ts` + `tests/bindings-schema.test.mjs`)
Neon's real DAM backend will import this module directly to load authorized project-to-DAM-agent mappings without trusting raw DAM inventory.
- Pure TypeScript module (no `fs`, no `process.env`, no Node-only imports beyond types).
- Export types and `validateBindingsConfig(input: unknown): ValidationResult<BindingsConfig>`:
  ```ts
  export type AgentRole = 'manager' | 'research' | 'architect' | 'backend' | 'ui' | 'qa' | 'security' | 'unknown'
  export type RoomId = 'management' | 'research' | 'design' | 'backend' | 'ui' | 'review'

  export type BindingEntry = {
    projectId: string        // non-empty opaque slug (no whitespace/control chars)
    projectName: string      // non-empty display name
    profileId: string        // shared cross-project persona ID
    bindingId: string        // DAM agent ID (e.g. 'agent-...'); unique across entire config
    displayName: string      // safe display name (never raw prompt)
    role: AgentRole
    defaultRoom?: RoomId | null // optional static override; omit/null means unlocated in v1
    allowedOwnerIds?: string[]  // optional app-level authorization allowlist
  }

  export type BindingsConfig = {
    schemaVersion: 1
    bindings: BindingEntry[]
  }
  ```
- Validation rules (tested in `tests/bindings-schema.test.mjs`):
  - Reject unsupported `schemaVersion`, non-array `bindings`, unknown `role` or `defaultRoom`.
  - Reject empty or whitespace/control-char IDs (`projectId`, `profileId`, `bindingId`).
  - Reject duplicate `bindingId` across the entire config (one DAM agent belongs to exactly one project binding).
  - Reject conflicting `projectName` for the same `projectId`.
  - Return structured `{ ok: true, value }` or `{ ok: false, errors: string[] }` (never throw on untrusted input).

---

## 4. Acceptance Criteria & Verification

1. **Tests & build pass:**
   - `npm test` (existing 7 simulator tests + new `tests/office*.test.mjs` + `tests/bindings-schema.test.mjs`)
   - `npm run build` (`tsc --noEmit` covering `src` and `contracts` + `vite build`)
   - `npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts server/config/bindings-schema.ts server/mock-office.ts`
   - `openspec validate --all --strict --no-interactive`
2. **Evidence to return (`docs/astra-delivery.md`):**
   - Changed files list, test counts, any contract questions for Neon.
   - Fixture screenshots at `390px` and `1440px` showing:
     - Portfolio view (`Nova` once with 2 assignments, `Ada` blocked, `Sage` idle, `Beacon` stale)
     - Filtered `Atlas` view (no `Beacon` leak)
     - `edgeCasesFixture` view (`cipher` forbidden with zero agents, `delta-echo` unlocated with 2 runs)
   - Leave task `1.6` (live endpoint pairing against real DAM) unchecked for Neon.

### Copy-Ready Prompt for Astra
> Work in Watchhouse. Read `docs/SPEC_ASTRA_UI.md`, `contracts/README.md`, `contracts/office-v1.ts`, `contracts/fixtures.ts`, and `openspec/changes/add-live-office/`. Implement the full Astra scope: (1) `src/office/projection.ts` + `tests/office-projection.test.mjs`, (2) `src/office/client.ts` + `tests/office-client.test.mjs`, (3) Observer UI integration in `src/main.tsx` + `src/style.css` with first-class Unlocated/Live Roster and crash-safe modal guards, (4) `vite.config.ts`, `server/mock-office.ts`, and `server/config/bindings-schema.ts` + `tests/bindings-schema.test.mjs`. Stay strictly within Astra's file ownership boundary — do not invoke `dam` CLI, read `.env`, touch credentials/auth, or modify `src/model.ts`, `src/art.ts`, `contracts/*`, or `scripts/*`. Run all verification checks from section 4, capture 390px and 1440px fixture screenshots, update your rows in `openspec/changes/add-live-office/tasks.md` (tasks 1.1–1.5 and 2.1; leave 1.6 for Neon), and write `docs/astra-delivery.md`.
