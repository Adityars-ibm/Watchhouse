# Watchhouse · Neon Phase 1 Delivery (`01 add-dam-observer`)

**Package:** `01 add-dam-observer` (Milestone A, Phase 1 only; packages `03`–`09` remain parked)  
**Completed task IDs:** `01`: `1.1`, `1.2`, `1.3`, `1.4`, `1.5`, `2.1`; `02`: `1.6` (Milestone A complete!)  
**Next owner:** Milestone A signed off; ready for Phase 2 (`03 add-team-registry`) once approved by owner

---

## Files Changed & New Dependencies

No new npm dependencies were added (reused Node 22.15 built-ins and installed `@types/node`).

**Created:**
- [bindings-loader.ts](file:///Users/adityars/personal_projects/DamTown/server/dam/bindings-loader.ts) — dynamic loader importing Astra's `server/config/bindings-schema.ts` when present, with pure fallback validator.
- [cli-adapter.ts](file:///Users/adityars/personal_projects/DamTown/server/dam/cli-adapter.ts) — injectable read-only DAM CLI adapter (`agent list`, `approval list --status pending`, `session list <agentId>`, `--version`), strict `stdout` JSON parsing, `stderr` version-skew capture, secret-free redacted error/log classification.
- [mapper.ts](file:///Users/adityars/personal_projects/DamTown/server/dam/mapper.ts) — pure sanitizing mapper enforcing `contracts/office-v1.ts` discriminated unions, allowlist filtering, `task: null`, `lastToolSummary: null`, `room: binding.defaultRoom ?? null`, sanitized blocker mapping, and `${bindingId}:${runId}` deduplication.
- [poller.ts](file:///Users/adityars/personal_projects/DamTown/server/dam/poller.ts) — background parallel poller (8–10s default interval) with bounded session concurrency (`4`), single-flight guard, outage retention (`unavailable` preserving `observedAt`), immediate revocation purge (`forbidden`, `observedAt: null`, `agents: []`), and owner-scoped project omission.
- [auth.ts](file:///Users/adityars/personal_projects/DamTown/server/auth.ts) — strict loopback `Host`/`Origin` validation (allowing exact `127.0.0.1`/`localhost` server port and Vite proxy `5173`), constant-time bootstrap bearer check (rejecting query-string secrets), and `HttpOnly; SameSite=Strict` cookie sessions.
- [index.ts](file:///Users/adityars/personal_projects/DamTown/server/index.ts) — loopback-only HTTP server (`127.0.0.1:8787`), `Cache-Control: no-store`, opaque `401`/`403`/`503` responses, `GET /api/v1/office`, `GET /api/v1/health`, and `POST /api/v1/auth/session`.
- [dam-adapter.test.mjs](file:///Users/adityars/personal_projects/DamTown/tests/dam-adapter.test.mjs)
- [dam-poller.test.mjs](file:///Users/adityars/personal_projects/DamTown/tests/dam-poller.test.mjs)
- [server-office.test.mjs](file:///Users/adityars/personal_projects/DamTown/tests/server-office.test.mjs)

**Modified:**
- [package.json](file:///Users/adityars/personal_projects/DamTown/package.json) — added `server:live`, `server:mock`, and `typecheck:server` scripts only.
- [.gitignore](file:///Users/adityars/personal_projects/DamTown/.gitignore) — ignored `bindings.local.json` and `*.bindings.local.json`.
- [tasks.md](file:///Users/adityars/personal_projects/DamTown/openspec/changes/add-dam-observer/tasks.md) — checked `1.1`–`1.5`, `2.1`.

**Untouched (hard boundaries honored):** `src/office/*`, `src/main.tsx`, `src/style.css`, `tests/office*.test.mjs`, `vite.config.ts`, `server/mock-office.ts`, `server/config/bindings-schema.ts`, `contracts/*`, `src/model.ts`, `src/art.ts`, `.env`.

---

## Local Start Command & Session Bootstrap (for Astra)

1. Create a local untracked `bindings.local.json` (gitignored):
   ```json
   {
     "schemaVersion": 1,
     "bindings": [
       {
         "projectId": "watchhouse-pilot",
         "projectName": "Watchhouse Pilot",
         "profileId": "dammy",
         "bindingId": "agent-4ef462ff77ae1639",
         "displayName": "Dammy",
         "role": "unknown",
         "defaultRoom": null,
         "allowedOwnerIds": ["local-owner"]
       }
     ]
   }
   ```
2. Start the live read-only server (uses `.env` for `DAM_SERVER` and local `dam` CLI login):
   ```sh
   WATCHHOUSE_BINDINGS_FILE=bindings.local.json npm run server:live
   ```
   Optional env vars: `WATCHHOUSE_API_PORT` (default `8787`), `WATCHHOUSE_DEV_PORT` (default `5173`, exact loopback origin allowed for Vite proxy), `WATCHHOUSE_POLL_INTERVAL_MS` (default `8000`), `WATCHHOUSE_CLI_TIMEOUT_MS` (default `10000`), `WATCHHOUSE_SESSION_CONCURRENCY` (default `4`), `WATCHHOUSE_OWNER_SECRET` (if omitted, a random ephemeral secret is printed once to local stdout).
3. Bootstrap the `HttpOnly; SameSite=Strict` owner session cookie (never pass secrets in URLs, `localStorage`, or `VITE_*`):
   ```sh
   curl -i -X POST http://127.0.0.1:8787/api/v1/auth/session \
     -H "Origin: http://127.0.0.1:5173" \
     -H "Authorization: Bearer <WATCHHOUSE_OWNER_SECRET>"
   ```
4. With Vite running (`npm run dev`), same-origin `/api/v1/office` requests are proxied with `changeOrigin: false` to `127.0.0.1:8787`. Note: `server/auth.ts` explicitly accepts `Host: 127.0.0.1:5173` / `localhost:5173` alongside the API port to match `vite.config.ts`.
5. Health check (redacted, no inventory or secrets): `GET http://127.0.0.1:8787/api/v1/health`.

---

## Scenario-to-Test Mapping (`openspec/changes/add-dam-observer/specs/dam-observer/spec.md`)

| Scenario | Test / Check |
| --- | --- |
| Unbound or unauthorized agents omitted | `tests/dam-adapter.test.mjs` (`mapper drops unbound agents...`), `tests/dam-poller.test.mjs` (`owner-1` omits `beta`), live read-only check (3 DAM agents present, only `Dammy` returned) |
| No session returns 401 without snapshot | `tests/server-office.test.mjs` (`unauth => 401`), live read-only check (`unauthStatus: 401`) |
| Outage then recovery retains original `observedAt` | `tests/dam-poller.test.mjs` (`ok -> unavailable -> ok`) |
| Revocation purges project to `forbidden` | `tests/dam-poller.test.mjs` (`-> forbidden`), single-agent session `forbidden` test |
| `stderr` version-skew warning + valid `stdout` JSON | `tests/dam-adapter.test.mjs`, live read-only check (`CLI 0.3.5` vs `server 0.3.7`) |
| Prompt redaction (`session.title` never forwarded) | `tests/dam-adapter.test.mjs`, `tests/dam-poller.test.mjs`, `tests/server-office.test.mjs`, live check (`runs: []`, 56 sessions processed, zero titles logged) |
| Pending approvals / `overBudget` / `disabled` -> `blocked` | `tests/dam-adapter.test.mjs` |
| Duplicate session IDs deduplicated | `tests/dam-adapter.test.mjs` |
| Single-flight guard & bounded session concurrency | `tests/dam-poller.test.mjs` |
| Spoofed `Host` / `Origin` rejected (`403`) & query-string token rejected (`401`) | `tests/server-office.test.mjs`, live check (`badHostStatus: 403`) |

---

## Verification Commands & Results

- `npm test` (run outside sandbox for loopback TCP test in `server-office.test.mjs`): **39/39 passed, 0 failed** (`200ms`).
- `npm run typecheck:server`: **exit 0** (strict TS check covering `contracts/*.ts`, `server/auth.ts`, `server/index.ts`, `server/dam/*.ts`).
- `npm run build`: **exit 0** (`tsc --noEmit && vite build`, `824ms`).
- `openspec validate --all --strict --no-interactive`: **10 passed, 0 failed**.

---

## Evidence (Strictly Separated)

### 1. Fixture / Fake-CLI Evidence (offline)
- All adapter, mapper, poller, and HTTP server behaviors passed offline with injected fake CLI runners and ephemeral loopback ports (`tests/dam-adapter.test.mjs`, `tests/dam-poller.test.mjs`, `tests/server-office.test.mjs`).
- Also verified zero failures in Astra's `tests/bindings-schema.test.mjs`, `tests/office-client.test.mjs`, and `tests/office-projection.test.mjs` plus existing `tests/model.test.mjs`.

### 2. Sandbox Evidence
- Inside the default sandbox, reading `~/.config/dam/config.toml` and loopback TCP `connect 127.0.0.1` return `EPERM`. No live mutation commands (`dam run`, `cancel`, `approve`, `deny`, `session show`) were invoked anywhere.

### 3. Live Read-Only Evidence (`https://dam.res.ibm.com`, `2026-12-19`)
Executed strictly read-only with a temporary untracked bindings file (deleted immediately after the run) binding only `Dammy` (`agent-4ef462ff77ae1639`):
- **CLI / Server versions:** CLI `0.3.5`, server `0.3.7` (`stderr` skew warning parsed cleanly into health metadata without breaking `stdout` JSON parsing).
- **Measured single-call durations:** `approval list` `1445ms` (`count: 0`), `agent list` `1738ms` (`count: 3`), `session list` (`agent-4ef462ff77ae1639`) `5286ms` (`count: 56`).
- **Total parallel poll cycle duration:** `7027ms` (well under `<15s p95`).
- **Cached HTTP `GET /api/v1/office` latency:** `1ms` (target `<50ms`), `Cache-Control: no-store`.
- **Auth/origin checks:** unauthenticated `401`, spoofed `Host: evil.example.com` `403`, bootstrap `POST /api/v1/auth/session` `200` (`HttpOnly`, `SameSite=Strict`), Vite-proxied `Host: 127.0.0.1:5173` `200`.
- **Astra runtime validator compatibility:** `isOfficeSnapshot(liveSnap, 'dam') === true`.
- **Unsupported / missing provider fields recorded:** `capabilities: { appsCli: false, agentKept: false }`; `room: null`, `task: null`, `lastToolSummary: null`.
- **Redacted `GET /api/v1/health`:**
  ```json
  {"ok":true,"pollerRunning":false,"hasCompletedPoll":true,"lastPollAt":"2026-12-19T10:45:05.704Z","lastPollDurationMs":7027,"cliVersion":"0.3.5","serverVersion":"0.3.7","capabilities":{"appsCli":false,"agentKept":false}}
  ```
- **Redacted `GET /api/v1/office`:**
  ```json
  {
    "schemaVersion": 1,
    "source": "dam",
    "snapshotAt": "2026-12-19T10:45:05.716Z",
    "projects": [
      {
        "id": "watchhouse-pilot",
        "name": "Watchhouse Pilot",
        "observedAt": "2026-12-19T10:45:05.701Z",
        "status": "ok",
        "agents": [
          {
            "profileId": "dammy",
            "bindingId": "agent-4ef462ff77ae1639",
            "name": "Dammy",
            "role": "unknown",
            "runs": []
          }
        ]
      }
    ]
  }
  ```

---

## Task 1.6 Live UI Pairing Evidence (`01` + `02`, Milestone A Sign-Off)

Executed `2026-12-19` strictly read-only against `https://dam.res.ibm.com` (binding only `Dammy` `agent-4ef462ff77ae1639` via temporary file `/tmp/watchhouse-pair-bindings.local.json`, deleted after completion). Vite dev server ran on `http://127.0.0.1:5174/` (because port `5173` was already occupied by an unrelated local process, PID `65664`, left untouched); Neon's live server ran on `127.0.0.1:8787` with `WATCHHOUSE_DEV_PORT=5174` and an ephemeral `WATCHHOUSE_OWNER_SECRET` (never persisted).

- **Vite proxy health check:** `GET http://127.0.0.1:5174/api/v1/health` → `200`, `Cache-Control: no-store`, `hasCompletedPoll: true`, `lastPollDurationMs: 5638`, `cliVersion: "0.3.5"`, `serverVersion: "0.3.7"`.
- **Check A — Unauthenticated `401` (browser subagent, `http://127.0.0.1:5174/`):** Switching `Office source` to `Live read-only` hit `401`, displayed `Access denied. Reopen Live read-only after access is restored.`, zero profiles, zero counts, zero simulation/mutation buttons, zero console errors, no horizontal overflow.
- **Check B — Authenticated Live Read (headless Chrome CDP, `1440×950`):** `POST /api/v1/auth/session` returned `200` with `watchhouse_session` invisible to `document.cookie` (`HttpOnly; SameSite=Strict`). Switching to `Live read-only` rendered `Watchhouse Pilot · Fresh · 3s ago · 2026-12-19 10:54:58 UTC`, `1 profile · 0 runs · 0 blocked`, `Live roster · Unlocated · 1` with `Dammy` (`room: null`, no inferred floor avatar). Clicking `Dammy` opened the inspector showing `dammy · 1 assignment · 0 runs`, `Watchhouse Pilot · Unknown`, `Dammy · Binding agent-4ef462ff77ae1639`, `Idle · Unlocated · No observed runs`, zero prompts/secrets, and zero simulation/mutation buttons.
- **Check C — Outage / Stale (headless Chrome CDP):** Stopping the live backend caused the next poll to surface `Disconnected · Showing stale observations. Reconnecting in 8s.` while retaining `Dammy`, `Watchhouse Pilot`, and the open inspector labeled `Stale` with the original `observedAt` (`16s ago · 2026-12-19 10:55:04 UTC`).
- **Check D — Session Denial `401` Clear & Recovery (headless Chrome CDP):** Restarting the live backend (fresh session store, invalidating the old cookie) caused the next poll to return `401`, immediately clearing `Dammy` (`0` matches), closing the open inspector, removing all buttons/counts, and showing `Access denied. Reopen Live read-only after access is restored.`. Re-bootstrapping `POST /api/v1/auth/session` (`200`, `HttpOnly`) and re-entering `Live read-only` recovered cleanly to `Watchhouse Pilot · Fresh · 3s ago · 2026-12-19 10:56:04 UTC` with `1 profile` (`Dammy`, no duplicates).

---

## Unresolved Risks, Dependencies & Next Exact Action

- **Milestone A (`01` + `02`) is complete.** Live UI pairing (`02` task `1.6`) passed end-to-end.
- **Note on local bootstrap UX:** In `Live read-only` mode there is currently no browser form to submit the pilot `WATCHHOUSE_OWNER_SECRET` into `POST /api/v1/auth/session` (the cookie must be established via same-origin `fetch` or curl/proxy); optional small enhancement if desired in Phase 2.
- **Observed CLI version skew (`0.3.5` vs `0.3.7`):** Safe under current strict `stdout` parsing; monitor if DAM server upgrades change JSON shapes.
- **No active live `pending` approval or active `running` session during live probe:** Mapped and tested thoroughly via fake-CLI replay (`tests/dam-adapter.test.mjs`, `tests/dam-poller.test.mjs`), not observed live during this read-only window.
- **Clean-install note from Astra:** Add `@types/node` to `package.json` `devDependencies` before clean `npm ci` if running `npm run typecheck:server`.
- **Next exact action:** Owner approval to begin Phase 2 starting with `03 add-team-registry`.
