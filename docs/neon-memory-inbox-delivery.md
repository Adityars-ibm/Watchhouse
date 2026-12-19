# Packages 05 (`add-team-memory`) & 06 (`add-owner-inbox`) Backend Delivery — Neon

**Scope completed:**
- `add-team-memory` (05): tasks `1.1`, `1.2`, and `1.4`
- `add-owner-inbox` (06): tasks `1.2` and `1.4`

**Left untouched:** UI tasks (`05: 1.3`, `06: 1.1`, `06: 1.3`), joint acceptance (`2.1`), frozen `contracts/*`, `src/*`, `tests/*-ui*.test.mjs`, `vite.config.ts`, `server/mock-*.ts`, `.env`, and packages `07`–`09`.

---

## 1. What Was Built

### SQLite Migration `003_memory_and_inbox` & Store (`server/store/`)
- **`server/store/migrations.ts`**: Appended migration version `3` (`003_memory_and_inbox`) creating:
  - `memory_meta`, `memory_records` (4-layer `CHECK`, `trust_status`, `policy_write_blocked`, `supersedes_id`, `superseded_by_id`, `expires_at`), `memory_search_index`, `memory_idempotency`
  - `drift_conflicts` (linking observed code and approved spec refs)
  - `onboarding_reports` (`read_only = 1` enforced by `CHECK`, with `unverified_inferences_json`)
  - `inbox_requests` (with unique `dedupe_key`)
  - `inbox_decision_receipts` (unique `idempotency_key` + unique `resume_command_id` + partial unique index `idx_inbox_receipts_one_resume_per_request` enforcing at most one resume command per request at the DB layer)
- **`server/store/memory-inbox-store.ts`**: Typed CRUD sharing `RegistryStore.db` and `RegistryStore.transaction`.

### Team Memory Service (`server/memory/`)
- **`server/memory/validation.ts`**: Typed errors (`400`/`403`/`404`/`409`/`422`) and strict request validators for `CreateHandoffRequest` and `PromoteMemoryRequest`.
- **`server/memory/service.ts`**:
  - `recordPrivateNote()`: 30-day default expiry (`DEFAULT_PRIVATE_NOTE_TTL_MS = 30 * 86_400_000`), `trustStatus: 'untrusted_evidence'`, `policyWriteBlocked: true`.
  - `getSnapshot()`: caller-authorized project filtering (omits revoked projects & drift conflicts), automatic expiry sweeping, `source: 'live'`.
  - `recall()`: enforces project auth (`403` when revoked), returns `RecallBundle` (`privateNotesExcluded: true`) excluding `private_note`, expired, `untrusted_evidence`, and superseded decisions; includes handoffs, active decisions, failed approaches, open questions, reviewed `org_lesson` records (`projectId: null`), and unresolved `driftConflicts`.
  - `createHandoff()`: idempotent by `idempotencyKey` (`409` on mismatch), pins handoff to an active authorized binding in `projectId`.
  - `promoteRecord()`: blocks `untrusted_evidence` and `policyWriteBlocked` records (`422`), blocks expired/superseded (`422`), requires `sanitizedForCrossProject: true` for `org_lesson`, preserves supersession chain (`supersedesId`/`supersededById`).
  - `rebuildIndex()`: marks expired records and rebuilds `memory_search_index` strictly from reviewed, non-expired, non-private, non-policy-blocked records.
  - `recordDriftConflict()` / `resolveDriftConflict()` / `saveOnboardingReport()` (`readOnly: true` with `unverifiedInferences`).

### Owner Inbox Service (`server/inbox/`)
- **`server/inbox/validation.ts`**: Typed errors (`400`/`403`/`404`/`409`/`422`), `validateReplyInboxRequest`, and HTTPS-only `validateSecureProviderUrl` (rejecting non-HTTPS schemes, embedded credentials, and secret query params).
- **`server/inbox/service.ts`**:
  - `createRequest()`: deduplicates by `dedupeKey`, validates HTTPS-only `secureProviderUrl`, rejects non-null `preAuthorizedReversibleFallback` on high-risk categories (`422`).
  - `evaluateDeadlines()`: never grants consent by timeout — `credential`, `production`, `spending`, `security`, and `irreversible` (plus `reversible_assumption` without fallback) transition to `expired_parked` (`expired: true`, `escalated: true`). Only `reversible_assumption` with non-null `preAuthorizedReversibleFallback` transitions to `proceeded_reversible` with `fallbackOwner` and `revisitAt`.
  - `verifyRequest()`: runs independent check; failure keeps `verification_failed` and blocks dependent work.
  - `replyToRequest()`: idempotent by `idempotencyKey` (`409` on mismatch), returns existing resolved receipt on duplicate reply to an already-resolved request (exactly-once resume), and keeps request open (`verification_failed`, `resumeDispatched: false`) when independent verification fails.

### Authenticated HTTP Routes & Packaging
- **`server/index.ts`**: Reuses loopback `Host`/`Origin` (`403`), `HttpOnly; SameSite=Strict` session auth (`401`), `Cache-Control: no-store`, and opaque error bodies:
  - `GET /api/v1/memory` (`?projectId=&q=`) → `200` `MemorySnapshot` (`source: 'live'`)
  - `GET /api/v1/memory/recall` (`?projectId=&q=`) → `200` `RecallBundle` (`privateNotesExcluded: true`)
  - `POST /api/v1/memory/handoffs` → `200` `MemoryRecord`
  - `POST /api/v1/memory/:recordId/promote` → `200` `MemoryRecord`
  - `POST /api/v1/memory/rebuild-index` → `200` `{ rebuiltAt, indexedCount, excludedCount }`
  - `GET /api/v1/inbox` → `200` `OwnerInboxSnapshot` (`source: 'live'`)
  - `POST /api/v1/inbox/:requestId/reply` → `200` `InboxDecisionReceipt`
  - `POST /api/v1/inbox/:requestId/verify` → `200` `{ request, verified }`
- Packages `01`–`04` routes remain 100% backward-compatible.
- **`package.json`**: Extended `typecheck:server` to include `server/memory/*.ts` and `server/inbox/*.ts`.

---

## 2. Verification Results

| Command | Result |
| --- | --- |
| `npm run typecheck:server` | Pass (0 errors) |
| `npm run build` | Pass (`tsc --noEmit && vite build`, 855 ms) |
| `npm test` | Pass — **102/102 tests passed** (includes `tests/memory-server.test.mjs`, `tests/inbox-server.test.mjs`, and all `01`–`04` + UI tests) |
| `openspec validate --all --strict --no-interactive` | Pass — **10/10 changes passed** |

> Note: Loopback HTTP integration tests require running outside the restricted sandbox (`EPERM` on `127.0.0.1` connect inside the sandbox).

---

## 3. Next Owners & Gaps
- **Astra (`05: 1.3`, `06: 1.1`, `06: 1.3`)**: Wire memory and inbox UIs against `/api/v1/memory*` and `/api/v1/inbox*`.
- **Joint (`05: 2.1`, `06: 2.1`)**: Map every scenario in `specs/team-memory/spec.md` and `specs/owner-inbox/spec.md` to UI + live backend evidence once UI tasks land.

---

## 4. Task 2.1 Joint Acceptance & Live Pairing Evidence

**Environment & isolation (cleaned up after run):**
- Live backend: `127.0.0.1:8788` (`npm run server:live`, SQLite WAL DB with migrations `001_initial_registry`, `002_run_control`, `003_memory_and_inbox`, ephemeral bootstrap secret via env, omitted here)
- Vite dev proxy: `127.0.0.1:5175` (`DAMTOWN_API_ORIGIN=http://127.0.0.1:8788`)
- Headless Chrome CDP: `127.0.0.1:9225` (`1440×950` viewport, isolated temp profile)
- Live bindings file: `Dammy` (`agent-4ef462ff77ae1639`) only; registry seeded via `POST /api/v1/registry/apply` (`atlas`, revision `1`, active binding `agent-4ef462ff77ae1639`)
- Health check: `GET /api/v1/health` (via `5175` proxy) → `200`, `Cache-Control: no-store`, `pollerRunning: true`, `hasCompletedPoll: true`, `cliVersion: "0.3.5"`, `serverVersion: "0.3.7"`

### Auth & No-Fallback Boundary (Shared `05` / `06`)
| Check | Observed HTTP / UI Result |
| --- | --- |
| Unauthenticated `GET /api/v1/memory` | `401`, `Cache-Control: no-store`, `{ "error": "unauthorized" }` |
| Unauthenticated `GET /api/v1/inbox` | `401`, `Cache-Control: no-store`, `{ "error": "unauthorized" }` |
| Unauthenticated **Memory → Live memory** UI | Alert shown (`Start an owner session...`), `0` `.mem-record` / `.mem-drift` fixture cards rendered |
| Unauthenticated **Needs You → Live inbox** UI | Alert shown (`Start an owner session...`), `0` `.inbox-card` fixture cards rendered |
| `POST /api/v1/auth/session` (Bearer bootstrap secret) | `200`, `Cache-Control: no-store`, `{ "ok": true }`; `watchhouse_session` cookie set with `HttpOnly: true`, `SameSite: Strict`, hidden from `document.cookie` |

### Package `05 add-team-memory` — Scenario-to-Check Matrix
| Spec Scenario (`specs/team-memory/spec.md`) | Live Backend & SQLite Check | Live UI Check (`1440×950`) | Result |
| --- | --- | --- | --- |
| **Replacement** (authorized handoff & prior decisions without private notes) | `POST /api/v1/memory/handoffs` → `200` (`mem-handoff-4d4efbb8-7b54-484b-b537-c0c0de5a6451`, `layer: assignment_handoff`, `trustStatus: reviewed`); identical replay → `200` (same `id`); mutated replay with same `idempotencyKey` → `409`. `POST /api/v1/memory/rebuild-index` → `200` (`indexedCount: 3`, `excludedCount: 3`). `GET /api/v1/memory/recall?projectId=atlas&q=retry` → `200`, `Cache-Control: no-store`, `privateNotesExcluded: true`, `0` `private_note` / `untrusted_evidence` / `superseded` record IDs returned, `handoffs: 1`, `decisions: 1` (active `mem-dec-pair-new` with `supersedesId: mem-dec-pair-old`), `orgLessons: 1`. | **Memory → Live memory** rendered `6` records + read-only **Onboarding report**; switching to **Replacement recall** (`q="retry"`) displayed `3` records, **Private notes excluded** banner, handoff verified progress / failed options / open questions / next check, and zero private marker leaks. `scrollWidth === innerWidth === 1440`. | Pass |
| **Untrusted lesson** (external research cannot rewrite policy or shared memory) | Seeded external research note (`mem-untrusted-pair-1`, `trustStatus: untrusted_evidence`, `policyWriteBlocked: true`). `POST /api/v1/memory/mem-untrusted-pair-1/promote` (`targetLayer: org_lesson`, `sanitizedForCrossProject: true`) → `422` (`policy_violation`), excluded from search index and recall. | Live overview displayed the `Untrusted evidence · Policy writes blocked` badge; absent from **Replacement recall**. | Pass |
| **Behavior mismatch** (observed code vs. approved spec drift flagged without replacing spec) | Seeded unresolved drift conflict (`drift-pair-1`, `observedCodeRef.kind: code` `server/client.ts`, `approvedSpecRef.kind: spec` `openspec/specs/payments/spec.md`). Returned in both `GET /api/v1/memory?projectId=atlas` and `GET /api/v1/memory/recall?projectId=atlas&q=retry` (`driftConflicts: 1`). | Both overview and recall views rendered the unresolved **Code vs. spec drift** card linking both `Observed code` and `Approved spec` citations. | Pass |

### Package `06 add-owner-inbox` — Scenario-to-Check Matrix
| Spec Scenario (`specs/owner-inbox/spec.md`) | Live Backend & SQLite Check | Live UI Check (`1440×950`) | Result |
| --- | --- | --- | --- |
| **Owner replies** (independent check failure keeps request open & blocks resume) | Seeded `req-pair-vfail` (`credential`, `verification_failed`, `passed: false`, HTTPS provider link `https://github.com/settings/apps`). `GET /api/v1/inbox` → `200`, `Cache-Control: no-store`, `source: live`, `verificationFailedCount: 1`, `status: verification_failed`, `passed: false`. Smoke-check `POST /api/v1/inbox/req-pair-vfail/verify` → `200` (`verified: true`, `status: waiting_owner` under `server/index.ts`'s default pass verifier; failing-verifier reply rejection is additionally enforced in `tests/inbox-server.test.mjs`). | **Needs You → Live inbox** displayed `1` Failed checks in digest, `Still open. Blocked work cannot resume.` warning, HTTPS provider link `Open github.com` (`target="_blank"`, `rel="noopener noreferrer"`), and `0` `<input type="password">` inputs. | Pass |
| **Authorization expires** (high-risk production request passes deadline → parked & escalated) | Seeded `req-pair-exp` (`production`, `waiting_owner`, past `deadlineAt`, `preAuthorizedReversibleFallback: null`). Calling `GET /api/v1/inbox` invoked live `evaluateDeadlines()` and transitioned it to `status: expired_parked`, `expired: true`, `escalated: true`, digest `expiredParkedCount: 1`. | Live UI displayed `1` Expired & parked in digest, `Expired · parked` status, and `Escalated. Timeout never grants consent.` warning. | Pass |
| **Duplicate reply** (same verified decision twice → single receipt & single resume command) | `POST /api/v1/inbox/req-pair-dup/reply` → `200` (`verified: true`, `resumeDispatched: true`, `receiptId: rcpt-inbox-b4cf03a3-d4f2-4d22-957d-f5c8bde84bc6`, `resumeCommandId: cmd-resume-75c153b1-67b4-48b3-95ed-1c3277eae98f`). Same-`idempotencyKey` replay → `200` (identical IDs). Distinct-`idempotencyKey` reply on already-resolved request → `200` (identical IDs). SQLite `inbox_decision_receipts` count for `req-pair-dup` = `1`. | Live UI rendered `3` total inbox cards and exactly `1` `.inbox-receipt` card with the single resume command ID. `scrollWidth === innerWidth === 1440`. | Pass |

**UI console & runtime errors:** `0` unexpected console errors and `0` uncaught exceptions during authenticated UI verification (only expected `401` logs from unauthenticated checks and `409`/`422` logs from intentional negative API tests).

**Cleanup confirmed:** Stopped live backend (`8788`), Vite (`5175`), and Chrome CDP (`9225`) daemons; removed `/tmp/watchhouse-0506-bindings.local.json`, `/tmp/watchhouse-0506-pair.sqlite*`, and `/tmp/watchhouse-cdp-pair0506`.
