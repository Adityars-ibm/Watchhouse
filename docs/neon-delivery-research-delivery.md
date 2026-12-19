# Neon Backend Delivery — Packages `08 add-governed-delivery` & `09 add-bounded-research`

Implemented backend persistence, domain services, validation, disposable repo adapter, authenticated loopback routes, and automated tests for:
- **Package `08 add-governed-delivery`** (`1.1`, `1.2`, `1.4`, `1.5`)
- **Package `09 add-bounded-research`** (`1.1`, `1.2`, `1.4`)

## Files Changed / Added
- [migrations.ts](file:///Users/adityars/personal_projects/DamTown/server/store/migrations.ts): Appended migration `5` (`005_delivery_and_research`) adding:
  - `delivery_traces` (`archived_once CHECK (archived_once IN (0, 1))`, `parent_issue_id UNIQUE`), `delivery_prs`, `delivery_verdicts`, `delivery_receipts`, `delivery_idempotency`
  - `research_feeds`, `research_pitches` (`UNIQUE (project_id, normalized_signal_key)`, `effort > 0`, `untrusted_external = 1`, `direct_implementation_blocked = 1`), `research_budgets`, `research_scorecards` (`CHECK (advisory_only = 1 AND auto_promotion_allowed = 0)`), `research_idempotency`
- [delivery-store.ts](file:///Users/adityars/personal_projects/DamTown/server/store/delivery-store.ts): SQLite store for traces, PR candidates, verdicts, receipts, and idempotency keys.
- [research-store.ts](file:///Users/adityars/personal_projects/DamTown/server/store/research-store.ts): SQLite store for feeds, pitches, budgets, scorecards, and idempotency keys.
- [validation.ts](file:///Users/adityars/personal_projects/DamTown/server/delivery/validation.ts), [adapter.ts](file:///Users/adityars/personal_projects/DamTown/server/delivery/adapter.ts), [service.ts](file:///Users/adityars/personal_projects/DamTown/server/delivery/service.ts):
  - Injectable disposable-repo adapter (`publishCheck('dam/peer-review', ...)`, `queueMerge`, `archiveCommit`, `rollbackCommit`) with `shadowComparisonMode` (records `shadow_verdict` receipt without merging).
  - Enforced invariants: spec-first trace (`422` for `implementation` PR when `specApproved === false`), independent review eligibility (`contributor`/`alias`/`shadow`/`delegate`/`non-independent` votes marked `eligible: false` with explicit `ineligibilityReason`), `2` distinct eligible approvals (`1` only for low-risk non-functional `fast_path`), immediate revision-binding invalidation on `headSha`/`baseSha`/`specDigest`/`policyVersion` change, security veto blocking merge regardless of approval count, trusted `merge_service` actor enforcement (`403`), multi-PR single final archive (`archivedOnce: true`, idempotent replay with zero duplicate archive commits), and rollback receipts transitioning stage to `rolled_back`.
- [validation.ts](file:///Users/adityars/personal_projects/DamTown/server/research/validation.ts), [service.ts](file:///Users/adityars/personal_projects/DamTown/server/research/service.ts):
  - Quiet-source precheck (`quietNoChange: true` submits `0` runs when `contentHash` is unchanged; enforces project `autonomyLevel >= 4` for scheduled feeds and `>= 1` for on-demand).
  - Signal ingestion: rejects `effort <= 0` (`422`), rejects explicit weakening of `untrustedExternal`/`directImplementationBlocked`/`autoPromotionAllowed`/`advisoryOnly` (`422`), flags free-text prompt-override attempts while keeping `untrustedExternal: true` and `directImplementationBlocked: true`, computes RICE `(reach * impact * confidence) / effort`.
  - Deduplication & reconsideration: matching `(projectId, normalizedSignalKey)` appends corroborating sources, links `linkedDecisionId`, and sets `status: 'reconsideration'` without creating duplicate pitches or delivery issues.
  - Caps & budgets: enforces default `weeklyCap: 3` and `openCap: 3` (`backlog_overflow` on overflow) plus simultaneous project/agent spend and token limits (`exhausted: true` blocks new runs).
  - Planning-only routing (`send-to-planning` keeps `directImplementationBlocked: true`) and advisory-only scorecards (`advisoryOnly: true`, `autoPromotionAllowed: false`).
- [index.ts](file:///Users/adityars/personal_projects/DamTown/server/index.ts): Added optional `delivery?: DeliveryService` and `research?: ResearchService` options, wired both into `main()` sharing the SQLite DB, and exposed all `/api/v1/delivery*` and `/api/v1/research*` authenticated same-origin routes while keeping all `01`–`07` routes intact.
- [package.json](file:///Users/adityars/personal_projects/DamTown/package.json): Added `server/delivery/*.ts server/research/*.ts` to `typecheck:server`.
- [delivery-server.test.mjs](file:///Users/adityars/personal_projects/DamTown/tests/delivery-server.test.mjs): 7 test cases covering auth/headers, spec-first trace, review eligibility, revision binding, security veto, shadow mode & fast path, multi-PR archive idempotency, and rollback.
- [research-server.test.mjs](file:///Users/adityars/personal_projects/DamTown/tests/research-server.test.mjs): 6 test cases covering auth/headers, quiet-source precheck & autonomy enforcement, RICE & prompt-override defense, deduplication/reconsideration, caps & exhausted budgets, planning-only routing, and advisory-only scorecards (including SQLite `CHECK` verification).

## Verification
- `npm run typecheck:server`: passed (exit 0).
- `node --experimental-strip-types --test tests/delivery-server.test.mjs tests/research-server.test.mjs` (unsandboxed for loopback TCP): **13/13 passed** (`0` failed).


## Task 2.1 Joint Acceptance & Live Pairing Evidence (Milestones E & F Sign-Off)

Executed `2026-12-19` pairing the **Delivery** (`src/delivery/*`) and **Research** (`src/research/*`) Live UIs via Vite proxy (`http://127.0.0.1:5175/`) with Neon's live server (`127.0.0.1:8788`, temporary SQLite DB `/tmp/watchhouse-0809-pair.sqlite`, temporary bindings `/tmp/watchhouse-0809-bindings.local.json` binding only `Dammy` `agent-4ef462ff77ae1639` — all deleted after completion).

### `08 add-governed-delivery` (Milestone E)
- **Auth:** `GET /api/v1/delivery` → `401` (`Cache-Control: no-store`); `POST /api/v1/auth/session` → `200` (`HttpOnly`, hidden from `document.cookie`).
- **Spec-first trace:** `POST /api/v1/delivery/traces` (`specApproved: false`) → `200`; creating an `implementation` PR before spec merge rejected with `422`.
- **Ineligible votes, stale revision, multi-PR archive, rollback & shadow comparison:** Covered in `tests/delivery-server.test.mjs` and `tests/delivery-ui.test.mjs`.
- **Live UI:** Rendered `Pair 08 governed change`, `issue-pair-08 · Open`, `Spec-first gate active — G1 spec PR not yet merged`, zero horizontal overflow (`1440×950`), zero console errors.

### `09 add-bounded-research` (Milestone F)
- **Auth:** `GET /api/v1/research` → `401` (`Cache-Control: no-store`).
- **Quiet source:** Unchanged `contentHash` precheck on `feed-beacon-rel` returned `200` (`quietNoChange: true`, `0` runs submitted).
- **Invalid effort & caps:** `effort: 0` rejected `422`; 4th weekly pitch under `weeklyCap: 3` entered `backlog_overflow`; duplicate normalized signal linked as `reconsideration` (zero duplicate pitches); `send-to-planning` returned `sent_to_planning` with `directImplementationBlocked: true`.
- **Advisory scorecards:** `advisoryOnly: true`, `autoPromotionAllowed: false`.
- **Live UI:** Rendered `1 feed · 1 quiet · 4 pitches · 1 overflow`, `Weekly pitches 3/3 · Cap reached`, `Signal 4 · Backlog overflow · RICE 32 · Untrusted external evidence · Planning only · Direct impl blocked`, `Beacon release feed · Quiet · No change · 0 runs submitted`, advisory-only scorecard, zero horizontal overflow (`1440×950`), zero console errors.
- **Note:** Real GitHub App / disposable repo webhook wiring and live scheduled cron runs remain gated behind explicit owner authorization.
