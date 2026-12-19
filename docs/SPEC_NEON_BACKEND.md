# Watchhouse · Neon Specification (Major Backend, DAM Integration & Control Plane)

**Owner:** Neon  
**Scope:** Package `01` ([add-dam-observer](../openspec/changes/add-dam-observer/tasks.md)) immediately, live acceptance integration (`02` task `1.6`), and Phase 2 control plane (`03`–`09`, parked until Milestone A passes live).  
**Pair Spec:** [Astra UI + Safe Backend Spec](SPEC_ASTRA_UI.md) · **Shared Contract:** [contracts/README.md](../contracts/README.md) · [office-v1.ts](../contracts/office-v1.ts)

---

## 1. Mission & Ownership Boundary

Neon owns the security-sensitive and integration-heavy backend: talking to the real `dam` CLI / deployed service (`https://dam.res.ibm.com`), background parallel polling, auth/session isolation, live verification, and (in Phase 2) the SQLite control plane, hybrid budget engine, scoped MCP server, and GitHub delivery service.

| Owner | Paths Owned | Notes |
| --- | --- | --- |
| **Neon** | `server/index.ts`, `server/auth.ts`, `server/dam/*`, `server/store/*`, `server/mcp/*`, `scripts/ask-dam.mjs`, `tests/dam-*.test.mjs`, `tests/server-*.test.mjs`, `package.json` server scripts/dependencies | Live observer, auth, SQLite, MCP, live acceptance |
| **Astra (import only)** | `server/config/bindings-schema.ts`, `vite.config.ts`, `server/mock-office.ts`, `src/office/*`, `src/main.tsx`, `src/style.css` | Neon imports `validateBindingsConfig()` directly; do not edit Astra's UI files during integration |
| **Frozen shared** | `contracts/office-v1.ts`, `contracts/fixtures.ts`, `contracts/README.md` | Coordinate any v1 change before editing |

**Integration contract with Astra:**
- Neon serves `GET /api/v1/office` on `http://127.0.0.1:8787` (matching Astra's `vite.config.ts` dev proxy).
- Neon imports `server/config/bindings-schema.ts` to load and validate project-to-DAM-agent bindings.
- Neon never returns raw prompts, transcripts, credentials, or provider error strings in any API response or log.

---

## 2. Phase 1 (Immediate) — Milestone A: Read-Only DAM Observer (`01 add-dam-observer`)

### 2.1 Verified Baseline Facts (`https://dam.res.ibm.com`)
Verified strictly read-only on `2026-12-19`:
- **CLI / Server version:** local `dam` CLI `0.3.5`, deployed server `0.3.7` (`verdict: "behind-current"`).
- **Stderr quirk:** Because CLI `0.3.5` < server `0.3.7`, `--json` commands emit `warning: CLI 0.3.5 is behind...` on **`stderr`** while **`stdout`** is valid JSON.
- **Measured single-call latencies:**
  - `dam approval list --status pending --json` → **~1.45s**
  - `dam agent list --json` → **~1.81s**
  - `dam session list <agentId> --json` → **~3.96s** (for ~60 sessions)
- **Available read-only fields & gaps:**
  - `agent.id` → `bindingId`, `agent.name` → `name`, `session.sessionId` → `RunView.id`, `session.running` → `'running'`, `session.runStartedAt` → `startedAt`.
  - Pending HITL approvals (`dam approval list`) + `agent.overBudget` + `agent.disabled` → `state: 'blocked'` with sanitized `blocker`.
  - `session.title` is the truncated **first user prompt** — MUST NOT be forwarded verbatim.
  - `lastToolSummary` is **not** in `session list`; fetching it requires `session show` (full transcript + outputs).
  - DAM has **no** native `project`, `profileId`, `role` (`access.role` is `"owner"`), `room`, or `'waiting'` run state.
  - `dam agent kept` errors on server `0.3.7` (`No procedure found on path "invocations.kept"`); `dam app` CLI is absent in `0.3.5`.

### 2.2 DAM CLI Adapter (`server/dam/cli-adapter.ts`)
- **Injectable runner:** Accept `(args, { timeoutMs, signal }) => Promise<{ stdout, stderr, exitCode }>` so all unit/replay tests run without invoking `dam` or network.
- **Strict `stdout`-only JSON parsing:** Parse `stdout` exclusively; capture `stderr` separately for redacted diagnostic logging (e.g., recording CLI version warnings without failing JSON parsing).
- **No mutations:** Only invoke allowlisted read-only subcommands:
  - `agent list --server <url> --json`
  - `approval list --status pending --server <url> --json`
  - `session list <agentId> --server <url> --json`
  - Never invoke `run`, `cancel`, `update`, `delete`, `approve`, `deny`, or `session show` in v1.
- **Sanitizing mapper (`server/dam/mapper.ts`):**
  - Filter inventory strictly through the validated `BindingsConfig` allowlist (`server/config/bindings-schema.ts`). Unbound DAM agents are dropped from `/api/v1/office` (exposed only in explicit private discovery CLI/tooling if needed).
  - Map `RunView.task` to `null` (or a Watchhouse-owned task label if present in Phase 2) — never forward raw `session.title`.
  - Map `RunView.lastToolSummary` to `null` in v1.
  - Map `RunView.room` to `binding.defaultRoom ?? null` (always `null` for raw DAM runs in Milestone A unless explicitly configured in bindings).
  - Enforce discriminated union invariants from `contracts/office-v1.ts`:
    - `state: 'blocked'` always includes a non-empty sanitized `blocker` (e.g., `"Pending egress approval"`, `"Pending external authz approval"`, `"Agent over budget"`, `"Agent disabled"` — never raw `payload.path` secrets or provider error dumps).
    - Non-blocked runs always have `blocker: null`.
    - `status: 'forbidden'` always has `observedAt: null` and `agents: []`.
  - Deduplicate runs by `${bindingId}:${runId}` and reject malformed CLI payloads rather than passing partial junk downstream.

### 2.3 Background Parallel Poller & Cache (`server/dam/poller.ts`)
Sequential per-request CLI calls across 3+ agents take >15s and violate the `<15s p95` target.
- Run a **background polling loop** (default interval: `8s`–`10s`, configurable via `WATCHHOUSE_POLL_INTERVAL_MS`) with a **single-flight guard** (never overlap two full polls).
- Each poll cycle:
  1. Run `agent list` and `approval list` in parallel (`Promise.allSettled`).
  2. Fan out `session list <agentId>` in parallel across **bound, authorized agents only** (with a bounded concurrency cap, e.g., 4, and per-command timeout, e.g., 10s).
  3. Update per-project cached entries atomically with UTC ISO `observedAt` on success.
- **Outage vs. revocation semantics:**
  - **Transient outage / timeout / malformed response:** keep the last confirmed `agents` and original `observedAt`, set `status: 'unavailable'`. Never advance `observedAt` on failure.
  - **Provider access revoked for a known project:** immediately purge prior `agents` and set `status: 'forbidden'`, `observedAt: null`, `agents: []`.
  - **Application access revoked for caller:** omit the project entirely from that caller's response (never return `forbidden` for an unauthorized project).
- HTTP handlers read purely from the in-memory cache (`<50ms` response time).

### 2.4 HTTP Server, Auth & Security (`server/index.ts`, `server/auth.ts`)
- Bind strictly to **`127.0.0.1:8787`** (configurable port via `WATCHHOUSE_API_PORT`; reject non-loopback hosts in the local pilot).
- Validate `Host` and `Origin` headers on every request (allow exact loopback origins only; no wildcard CORS).
- Always set `Cache-Control: no-store` and `Content-Type: application/json; charset=utf-8`.
- **Owner session authentication (local pilot):**
  - Require an authenticated `HttpOnly`, `SameSite=Strict` session cookie (or pilot bootstrap bearer exchanged at server start into a session cookie — never exposed in URL query strings, `localStorage`, or `VITE_*`).
  - Document the exact local login/bootstrap flow and start command in `docs/neon-delivery.md` so Astra can test against the live endpoint cleanly.
- **Endpoints:**
  - `GET /api/v1/office` → `200` `OfficeSnapshot` (`source: 'dam'`), or opaque `401` / `403` / `503`.
  - `GET /api/v1/health` → `200` redacted health metadata (`pollerRunning`, `lastPollAt`, `lastPollDurationMs`, `cliVersion`, `serverVersion`, `capabilities: { appsCli: false, agentKept: false }`). Never return tokens, emails, or agent inventory.
- **Zero secret leaks:** Log only sanitized error classes, durations, exit codes, and counts. Never log `DAM_TOKEN`, `stdout` transcripts, or raw `session.title`.

### 2.5 Package & Test Setup
- Own `server` run/test scripts in `package.json` (e.g., `npm run server:live`, `npm run server:mock`).
- Fake-CLI tests in `tests/dam-adapter.test.mjs`, `tests/dam-poller.test.mjs`, and `tests/server-office.test.mjs`:
  - `stderr` version warning + clean `stdout` JSON parses cleanly.
  - Timeout/hung CLI marks project `unavailable` without advancing `observedAt`.
  - Malformed JSON is rejected without crashing poller or dropping last valid snapshot.
  - Revoked provider access purges agents (`status: 'forbidden'`, `observedAt: null`, `agents: []`).
  - Unbound agents are omitted from `/api/v1/office`.
  - Raw `session.title` prompt never appears in JSON response or logs.
  - Pending `approval list` item maps to `state: 'blocked'` with sanitized `blocker`.
  - Duplicate session IDs deduplicate cleanly.
  - `Host`/`Origin` spoofing returns `403`; missing/invalid session returns `401`.
  - Single-flight guard prevents overlapping polls under slow CLI responses.
- **Live Acceptance (`01` task `1.5` & `02` task `1.6`):**
  - Run read-only against `https://dam.res.ibm.com` with `Dammy` (`agent-4ef462ff77ae1639`) configured in a local untracked bindings file.
  - Record real poll duration, HTTP response latency, CLI/server versions, and a redacted snapshot sample separately from mocked tests.
  - Pair with Astra's UI in Live mode and verify: empty/unlocated `room: null` rendering, outage/stale labeling, recovery without duplicates, and immediate clear on `401`/`403`.

---

## 3. Phase 2 (Parked Until Milestone A Passes Live)

Do **not** start Phase 2 implementation until Phase 1 (`01` + `02` task `1.6`) is verified live end-to-end.

1. **`03 add-team-registry` & SQLite Store (`server/store/`):**
   - Single-host SQLite store with migrations, versioned registry & 4-layer persona overlays (Role → Personality → Preset → Assignment Flavour), dry-run drift classification, retirement closing leases, and isolated project bindings.
2. **`04 add-run-control` (Supervisor + Hybrid Budgets):**
   - Transactional inbox/outbox, monotonic per-project sequence numbers, idempotency keys, expiring fenced leases.
   - Bounded `dam run` / `dam run cancel` with crash reconciliation before retry.
   - **Hybrid budget enforcement:** combine `dam spend` dollar limits with `dam metrics`/`telemetry` token caps because internal CurveBender RITS models report `costMicros: 0`.
   - Upgrade contract to **v2** to expose `spend`, control states (`paused`, `cancel_requested`, `cancelled`, `reconnecting`), server capabilities, and the live activity feed.
3. **Structured Agent-to-Watchhouse Protocol (`server/mcp/`):**
   - Expose a scoped Watchhouse MCP server attached per-agent via **`dam connection`** (using DAM's verified per-agent read/write/approval tool scoping and per-agent scoped tokens).
   - Agents submit structured handoffs, blind meeting votes, scored pitches, and PR verdicts through MCP tool calls rather than stdout scraping.
4. **`05 add-team-memory`, `06 add-owner-inbox`, `07 add-design-rooms`:**
   - Four-layer memory with 30-day private note expiry, durable owner inbox with verified resume (never consent by timeout), and blinded room protocol enforcing visibility via MCP token scope (not just hiding in REST responses).
5. **`08 add-governed-delivery` & `09 add-bounded-research`:**
   - Scoped GitHub check (`dam/peer-review`) and merge-queue service enforcing `G1`/`G2`/`G3` + the **non-functional low-risk fast path** + post-merge archive commit.
   - Until per-agent DAM cryptographic identities exist, attest reviewer independence via Watchhouse's trusted service and per-agent scoped MCP connection tokens.
   - Enforce Autonomy Level 1 (on-demand) vs. Level 4 (unattended scheduled) for bounded research.

---

## 4. Phase 1 Verification Checklist

- [ ] `npm test` — all simulator, Astra, and Neon unit/replay tests pass.
- [ ] `npm run build` — `tsc --noEmit` (covering `src` and `contracts`) + `vite build` pass.
- [ ] `npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts server/config/bindings-schema.ts server/mock-office.ts` — exit 0.
- [ ] `openspec validate --all --strict --no-interactive` — all 10 changes pass.
- [ ] Live read-only check against `https://dam.res.ibm.com` recorded in `docs/neon-delivery.md` (with separate fixture / sandbox / live evidence sections and zero leaked secrets or prompts).
