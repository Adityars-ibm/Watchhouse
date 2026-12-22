# Watchhouse 30-Feature UI-Only E2E Report

> Final scorecard, GitHub PR & OpenSpec/Room comment evidence, spend/timing rollup, and governance invariant verification for the 30-feature 100% UI-only TaskForge E2E run.

## Executive Summary

- **Status:** **Plan 1 (`main` @ `8d146f1`) Wave P1-C Live 8-View Verification — ALL 8 VIEWS PASS!** Persistent `<AppHeader>` & URL routing (`?project=...&tab=...`), 58 `<HelpTip>` `?` popovers (3/3 live tested), live **`Sync CI`** on `pr-2` (`POST /api/v1/delivery/prs/pr-2/sync-ci` → `HTTP 200` → **`CI passed`**), `0` console errors, `0` post-sign-in failed HTTP requests, `278/278` tests passing. 6 minor non-blocking polish items remain (`BUG-026`–`BUG-031`).
- **Hotfix Stack Merged on `main` (`0cbad00`):**
  - `eff0ced` (Stage 1): GitHub PR review & OpenSpec/Room comment mirroring (`issues/{n}/comments`, shared-token safe)
  - `0c0344c` (Stage A server): `parsePlan`/permission error detail, `retry` status/reason clearing, `projectWorkspaces['*']` fallback, Registry revision pinning
  - `57eaf83` (Stage A UI): Starter team `publish` grant, Manager `publish` guidance & agent display names, Registry revision display, initial `<select>` chevron CSS
  - `f134c61` (Stage A2): `clean()` explicit error splits & `1500`/`1000`/`1500` bounds, independent reviewer prompt rule, `::picker-icon` single-caret `<select>` fix
  - `dede7b1` (Stage A3): `issueRef` (`/^#\d+$/`) for `parentIssueId` in `src/delivery/validation.ts`, `Manager.tsx` publication confirmation banners
  - `2637f74` (Stage A4): Live-mode `Record review verdict` form & inline `CandidateCard` feedback banners, inline `.delivery-check` checkboxes
  - `0cbad00` (Stage A5): Decoupled `peerReviewCheck === 'passed'` from `ciPassed === true` in `src/delivery/validation.ts:326` (kept enforced on `queued`/`merged` at line 335; `npm test` `262/262`, build pass)
  - `8d146f1` (Plan 1 Wave P1-A + P1-B): Persistent `<AppHeader>` & URL routing, shared `<OwnerAuth>`, `<Timestamp>`, `<MarkdownBlock>`, `<TechDetails>`, 58 `<HelpTip>` popovers, `Sync CI` route & button, human agent names across all views, jargon scrubbed (`npm test` `278/278`, build & `typecheck:server` pass)
- **Verified Plan 1 Wave P1-C 8-View Live Verification (`main` @ `8d146f1`, `1280×800`, 0 console errors, 0 post-sign-in failed HTTP requests):**
  - **Shell & HelpTips:** Persistent `<AppHeader>` + `?project=...&tab=...` URL routing with `aria-current="page"`, single-row at `1280×800`, zero duplicate `← Office` headers, zero `"HttpOnly"` jargon; 58 `<HelpTip>` `?` popovers (3/3 live tested in Office, Delivery, Research — clean inside `1280×800`, close on `Escape`).
  - **Office:** **PASS** — `Develop · L2`, clickable `Issue #1` & `Spec PR #2`, Markdown output.
  - **Registry:** **PASS** — `Revision 3`, `Retired bindings`, field-level diff summary.
  - **Runs:** **PASS** — `Not reported by runtime` for 0-token Bob runs, UTC timestamps, `<TechDetails>`.
  - **Memory:** **PASS** — human agent names, single canonical `Onboarding report & review history`.
  - **Needs You:** **PASS** — 4 `?` help tips.
  - **Rooms:** **PASS** — goal question promoted, human names, nowrap `RESEARCH` badge, jargon scrubbed.
  - **Delivery:** **PASS** — `Sync CI` (`POST /api/v1/delivery/prs/pr-2/sync-ci` → `HTTP 200` → **`CI pending → CI passed`**, `2/2 checks completed successfully`), green `dam/peer-review · Passed`, `2/2 distinct`, clickable `#1`/`pr-2`, copyable `vrd-5410a02e`/`vrd-df5602d7`/`vrd-fa7f588a`, Registry reviewer dropdown, `<TechDetails>`, jargon scrubbed.
  - **Research:** **PASS** — clean copy, 3 `?` help tips.
- **Overall Result:**
  - **r1 (`eff0ced`, `watchhouse.ui-e2e-30.sqlite`):** `3 / 30` attempted (`PASS: 0` | `PARTIAL: 1` (F01) | `FAIL/BLOCKED: 1` (F03) | `BLOCKED: 3` (F02, F04, F05) | `PENDING: 25` (F06–F30)); Onboarding **PASS**; 12 runs, `$0.933202`, `237s`.
  - **r2 (`6326530`, `watchhouse.ui-e2e-30-r2.sqlite`):** Project `project-6ec1523f-7e1c-4bfb-9733-26f31c04a1c7`; F01 blocked after 1 run (`run-19e66c41-d657-444b-ba44-38260ee2291f`, 15s, `$0.04568`, 0 tokens) with `Invalid manager plan: Invalid or sensitive text.` (root cause: 500-char `clean()` cap).
  - **r2b / A3 / A4 (`f134c61` → `dede7b1` → `2637f74`, reusing `watchhouse.ui-e2e-30-r2.sqlite`):** F01 (`GET /health`, goal `goal-70e802e3-e7e8-4829-a0e7-4f621fdb2537`) **PARTIAL (Issue `#1`, Draft Spec PR `#2`, `Bob Reviewer` promoted to Rev 3, 3 verdicts submitted via UI → `peerReviewCheck: "passed"`)** — 6 completed runs, `$0.69714 / $25.00`, `0 / 500,000` tokens. Blocked from viewing updated `pr-2` by `BUG-022`.
- **Stage A / A2 / A3 / A4 Hotfix Verification (`6326530` + `f134c61` + `dede7b1` + `2637f74`):**
  - **PASS:** `publish` granted in starter team & copy updated (`allowedActions: observe, plan, implement, review, publish`; Manager preview shows `publish · automatic · Within grants`)
  - **PASS:** Registry Projects card shows `Registry rev 2`; `Bob Reviewer` (`binding-c636cfdf-9b07-41a1-8d5f-8a06eda8773b`) promoted `Shadow review` → `Active review` (Rev 3) via `Promote reviewer` modal
  - **PASS:** Manager shows human-readable agent names (`Bob Manager (manager)`, etc.)
  - **PASS:** Top nav bar single-row at `1280×800`
  - **PASS:** `Invalid manager plan: <detail>` diagnostic message & `parsePlan` bounds (`1500`/`1000`/`1500`) + independent reviewer rule (`f134c61`)
  - **PASS:** `<select>` double-caret CSS fix (`f134c61`) & inline Delivery checkboxes (`2637f74`)
  - **PASS:** Real `/tmp/watchhouse-ui-e2e-30` repo checkout read (`bob-researcher` & `bob-manager` cited `src/index.ts`, `package.json`, `tsconfig.json`, `docs/CONVENTIONS.md`; `bob-architect` drafted grounded OpenSpec proposal)
  - **PASS:** `Publish issue` (`#1`) & `Open spec PR` (`pr-2`) executed 100% via UI
  - **PASS:** `Delivery` loads `parentIssueId: "#1"` & Spec PR `pr-2` (`dede7b1`); `Queue merge` gate rejects HTTP 422
  - **PASS:** `Record review verdict` form & inline PR feedback banner (`2637f74` — shadow + 2 active approvals submitted via UI, flipping `peerReviewCheck: "passed"`)
- **GitHub Visibility:** **VERIFIED LIVE via read-only `gh` (#57, #58)** on [Issue #1](https://github.com/Adityars-ibm/watchhouse-ui-e2e-30/issues/1) (`OPEN`) and [Draft Spec PR #2](https://github.com/Adityars-ibm/watchhouse-ui-e2e-30/pull/2) (`OPEN`, CI `verify` `SUCCESS`, GitGuardian `SUCCESS`): **3 mirrored agent review comments** (`7955478783`, `7955492385`, `7955500006`) and **`dam/peer-review: success`** (`"dam/peer-review passed (2/2 eligible approvals)."` at `14:51:51Z`).
- **Verified 5-Tab Live Smoke Walk (`main` @ `0cbad00`, `1280×800`, 0 console/network/validation errors):**
  - **Delivery (`Live delivery`):** **PASS** — `goal-70e802e3-e7e8-4829-a0e7-4f621fdb2537` (`#1`) & Spec PR `pr-2` render cleanly with green **`dam/peer-review · Passed`**, **`Approvals: 2/2 distinct`**, `Unresolved blockers` cleared, and all 3 verdicts visible.
  - **Memory (`Live memory`):** **PASS** — 7 records loaded, 1 `"Source evidence and review history"` banner (no duplicate), agent filter works cleanly.
  - **Research (`Live research`):** **PASS** — 0 alerts, no validation error (`0 feeds`, `0 pitches`).
  - **Needs You (`Live inbox`):** **PASS** — 0 alerts, receipt `rcpt-inbox-8f9b0461-cc84-45d7-aad2-88ce89a285c9` (`Resolved`, `Verification · Passed`, resume `cmd-resume-a14551e8-c587-46d0-8cd2-1f5b0de6d19b`).
  - **Office (`Live office`):** **PASS** — Single-row header at `1280×800`, `5 profiles · 0 active runs · 0 blocked`, all 5 Bob agents listed.
- **Bug Summary:** `31` logged (`BUG-001`–`BUG-031`; **0 active `P0` runtime blockers**; 6 minor non-blocking polish items `BUG-026`–`BUG-031` remain after Plan 1 Wave P1-C).
- **Companion Deliverables:**
  - Bug Log: [ui-e2e-30-bugs.md](file:///Users/adityars/personal_projects/Watchhouse/docs/ui-e2e-30-bugs.md)
  - UX Improvement Backlog: [ui-e2e-30-ux-improvements.md](file:///Users/adityars/personal_projects/Watchhouse/docs/ui-e2e-30-ux-improvements.md)
- **Milestone Screenshots:** r1 [final_step_162.png](file:///Users/adityars/.gemini/antigravity/brain/30b718a5-cd9e-46d7-8e88-9f8d73692184/browser_evidence/68324f95-b3ce-4641-b27b-666dfdd63c01/final_step_162.png) · r2 [final_step_203.png](file:///Users/adityars/.gemini/antigravity/brain/30b718a5-cd9e-46d7-8e88-9f8d73692184/browser_evidence/68324f95-b3ce-4641-b27b-666dfdd63c01/final_step_203.png) · r2b [final_step_260.png](file:///Users/adityars/.gemini/antigravity/brain/30b718a5-cd9e-46d7-8e88-9f8d73692184/browser_evidence/68324f95-b3ce-4641-b27b-666dfdd63c01/final_step_260.png) · A3 [final_step_289.png](file:///Users/adityars/.gemini/antigravity/brain/30b718a5-cd9e-46d7-8e88-9f8d73692184/browser_evidence/68324f95-b3ce-4641-b27b-666dfdd63c01/final_step_289.png) · A4 [final_step_314.png](file:///Users/adityars/.gemini/antigravity/brain/30b718a5-cd9e-46d7-8e88-9f8d73692184/browser_evidence/68324f95-b3ce-46d7-8e88-9f8d73692184/final_step_314.png) · A5 [final_step_334.png](file:///Users/adityars/.gemini/antigravity/brain/30b718a5-cd9e-46d7-8e88-9f8d73692184/browser_evidence/68324f95-b3ce-4641-b27b-666dfdd63c01/final_step_334.png) · Plan 1 P1-C [final_step_356.png](file:///Users/adityars/.gemini/antigravity/brain/30b718a5-cd9e-46d7-8e88-9f8d73692184/browser_evidence/68324f95-b3ce-4641-b27b-666dfdd63c01/final_step_356.png)

### Environment

| Field | Value |
| --- | --- |
| Watchhouse Branch / Commit | `main` at `8d146f1` (`eff0ced` → `0c0344c` → `57eaf83` → `f134c61` → `dede7b1` → `2637f74` → `0cbad00` → `8d146f1`) |
| Disposable GitHub Repo | `Adityars-ibm/watchhouse-ui-e2e-30` (`isPrivate: true`, default branch `main`, initial commit `17013c61`) |
| GitHub Repo URL | https://github.com/Adityars-ibm/watchhouse-ui-e2e-30 |
| Local Clone Path | `/tmp/watchhouse-ui-e2e-30` |
| Watchhouse UI URL | http://127.0.0.1:5173/ |
| Watchhouse API URL | http://127.0.0.1:8787 |
| SQLite DB Path | r1: `watchhouse.ui-e2e-30.sqlite` · r2/r2b: `/Users/adityars/personal_projects/Watchhouse/watchhouse.ui-e2e-30-r2.sqlite` |
| API / Web Logs | r1: `/tmp/watchhouse-ui-e2e-30-{api,web}.log` · r2: `/tmp/watchhouse-ui-e2e-30-r2-{api,web}.log` · r2b: `/tmp/watchhouse-ui-e2e-30-r2b-{api,web}.log` |
| Runtime Versions | Bob Shell `2.1.0` (`commit: 8afc0007b`), OpenSpec `1.14.1`, Node `v22.15.1` |
| Browser Driver | Gemini Helium browser subagent (`68324f95-b3ce-4641-b27b-666dfdd63c01`; verified origins: `http://127.0.0.1:5173`, `https://github.com`) |
| GitHub Account | `Adityars-ibm` (keyring; token passed in-memory only, never logged) |
| Auth | `WATCHHOUSE_OWNER_SECRET` provided via environment (`secretSource: "env"`; value omitted) |
| Env Flags | `WATCHHOUSE_MANAGER=1`, `WATCHHOUSE_PROVIDER=bob`, `WATCHHOUSE_ENFORCE_BUDGETS=1`, `WATCHHOUSE_ENABLE_RUN_CONTROL=1`, `WATCHHOUSE_BOB_TIMEOUT_MS=300000`, r2: `WATCHHOUSE_BOB_PROJECT_WORKSPACES='{"*":"/tmp/watchhouse-ui-e2e-30"}'` |
| Server Health Check | `200 OK` (`pollerRunning: true`, `hasCompletedPoll: true`, `cliVersion: "2.1.0"`, `serverVersion: "bob-local"`) |

### Wave 1 Onboarding & Setup Snapshot (PASS via 100% UI)

- **Project:** `watchhouse-ui-e2e-30` (`project-b394454d-73d3-45ef-99b1-398424afff44`), repo `Adityars-ibm/watchhouse-ui-e2e-30` @ `17013c61`
- **Runtime:** `Bob Shell (Local)` (`2.1.0`)
- **Starter Team (5 active + shadow review):**
  - `Bob Manager` (`bob-manager`): `binding-3c0318f7-d287-460e-9b3e-bf6b8f307c3f`
  - `Bob Researcher` (`bob-researcher`): `binding-45f017c1-3a1f-431d-86d9-261051a55a9b`
  - `Bob Architect` (`bob-architect`): `binding-145bf79b-9596-4d17-9445-2ce403488029`
  - `Bob Builder` (`bob-builder`): `binding-6b334757-76e8-4295-a927-29218d9d2680`
  - `Bob Reviewer` (`bob-reviewer`): `binding-af8fcfc7-b671-4136-a3d1-2606726bf9d1`
- **Registry:** Rev 1→2 via starter team Dry run (`L2 Develop`, `Medium` risk, `$25`, `500k` tokens, `2` concurrent, `observe, plan, implement, review`). Rev 2→3 via `Registry → Projects → Edit project` (added `publish`).
- **Manager Policy:** Goal-driven, Rev 1, registry 2, `$2`/run, `50000` tokens/run, `5` cycles, `5 min` cooldown.

## Wave Summary

| Wave | Scope | Features | Status | Passed | Partial | Failed | Blocked | Pending | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Wave 1 | Cold-Start Onboarding & Core Lifecycle | F01–F05 | **PAUSED / BLOCKED** | 0 | 1 | 1 (F03 FAIL/BLOCKED) | 3 | 0 | Onboarding PASS; 5 P0 blockers (`BUG-001`–`BUG-005`) halted F02–F05; 12 runs, `$0.933202`, 237s |
| Wave 2 | Governance Gates, Reviewer Promotion & Amendments | F06–F10 | PENDING | 0 | 0 | 0 | 0 | 5 | — |
| Wave 3 | Collaboration, Deadlocks & Memory Recall | F11–F15 | PENDING | 0 | 0 | 0 | 0 | 5 | — |
| Wave 4 | Bounded Research → Planning Pipeline | F16–F20 | PENDING | 0 | 0 | 0 | 0 | 5 | — |
| Wave 5 | Operational Controls, Freeze, Cancel & Rollback | F21–F25 | PENDING | 0 | 0 | 0 | 0 | 5 | — |
| Wave 6 | Multi-Project Isolation, Org Lessons & Analytics | F26–F30 | PENDING | 0 | 0 | 0 | 0 | 5 | — |

## Wave 1–6 Pass/Fail Matrix (F01–F30)

### Wave 1 — Cold-Start Onboarding & Core Lifecycle

| ID | Feature | Status | UI Path | Artifacts (Room / Trace / Merge / Archive) | GitHub PR & Comment Visibility | Timing / Spend | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F01 | Health & version endpoint (`GET /health`) | **PARTIAL (A5 Delivery PASS; awaiting L2/L3 merge decision)** | r1: manual `First meeting → Team work → Delivery`. r2: `Manager → Start goal`. r2b–A5: `Manager → Start goal → Needs You → Planning Room (2/2 Accept) → Publish issue → Open spec PR → Delivery → Shadow verdict → Registry Promote → 2 active approvals → 5-tab smoke walk`. | r2b–A5: Goal `goal-70e802e3-e7e8-4829-a0e7-4f621fdb2537`, Receipt `rcpt-inbox-8f9b0461-cc84-45d7-aad2-88ce89a285c9`, Room `room-planning-af30fa09` (2/2 Accept), Decision `dec-room-planning-af30fa09-ffd47ba7`, Issue intent `intent-room-planning-af30fa09-3ea9e508`, Verdicts: `vrd-5410a02e` (shadow, ineligible), `vrd-df5602d7` (`bob-reviewer`, active `1/2`), `vrd-fa7f588a` (`bob-researcher`, active `2/2`, `peerReviewCheck: "passed"`, `unresolvedBlockers: []`). | **VERIFIED LIVE via `gh` (#57):** [Issue #1](https://github.com/Adityars-ibm/watchhouse-ui-e2e-30/issues/1) (`OPEN`), [PR #2](https://github.com/Adityars-ibm/watchhouse-ui-e2e-30/pull/2) (`OPEN`, draft, head `07662e897f24b0f97f6545e8a92daf7dccc68312`): **3 mirrored comments** (`7955478783`, `7955492385`, `7955500006`), `dam/peer-review` **`success`**, CI `verify` **`SUCCESS`**, GitGuardian **`SUCCESS`**. | r1: 5 runs, **99s**, **`$0.486424`**. r2: 1 run, **15s**, **`$0.04568`**. r2b: 6 runs, **`$0.69714`**, `0 / 500,000` tokens. | `BUG-022` FIXED in A5 (`0cbad00`); green `dam/peer-review · Passed`, `Approvals: 2/2 distinct`, all 3 verdicts visible. Remaining minor: stale `CI failed` & `Owner decision: Pending` keep `pr-2` `Blocked`. |
| F02 | Create task (`POST /api/tasks`) with validation | **BLOCKED** | `Office → Manager → Start goal → Needs You → Approve → Send reply → View planning room → Reveal responses → Accept plan → Manager → Publish issue / Open spec PR → Registry edit (add publish) → Retry Publish issue → Cancel goal` | Goal `goal-5a8a1407-c188-43d8-8167-a8c0df635010`, Approval receipt `rcpt-inbox-18943fad-60b8-4749-a762-5e3b91a6bb39`, Resume cmd `cmd-resume-a812f8f9-7880-4a81-ae0c-e8d08ed282a7`, Room `5a8a1407-c188-43d8-8167-a8c0df635010` | None — no GitHub PR/issue created | 5 completed runs, **108s**, **`$0.346752`**, `0` tokens (`run-b449639b-...` 23s `$0.035124`, `run-7cbcb509-...` 25s `$0.091774`, `run-269ed1d0-...` 9s `$0.088772`, `run-538273f8-...` 9s `$0.088654`, `run-d2d56e7a-02a9-4f42-815d-1cc923a22418` 42s `$0.042428`) | `BUG-001` (HTTP 422 `Publication restricted.`), `BUG-002` (HTTP 422 `Stale publication request.` after adding `publish` Rev 2→3), `BUG-004` (`stance: "revise"`) |
| F03 | List tasks (`GET /api/tasks`) with pagination | **FAIL / BLOCKED** | `Office → Manager → Start goal → Retry step` | Goal `goal-10799a49-a416-4003-8322-fa0e158e0355` | None — never reached publish/PR | 2 completed runs, **30s**, **`$0.100026`**, `0` tokens (`run-dec3e9f8-d4a3-45b7-baa3-be050bb7856a` 15s `$0.04992`, `run-e44314e6-33ba-43d3-bac7-4cb6fbaa1bde` 15s `$0.050106`) | `BUG-003` (both runs returned `"Invalid manager plan. Review the team and goal."`), `BUG-002` (remained `Pinned r2` after Rev 3), `BUG-007` (stale `paused`/error badge during retry) |
| F04 | Get single task (`GET /api/tasks/:id`) + 404 envelope | **BLOCKED** | Not started | — | — | — | Halted by Wave 1 `P0` blockers (`BUG-001`–`BUG-005`) |
| F05 | Update task (`PATCH /api/tasks/:id`) with optimistic version check | **BLOCKED** | Not started | — | — | — | Halted by Wave 1 `P0` blockers (`BUG-001`–`BUG-005`) |

### Wave 2 — Governance Gates, Reviewer Promotion & Amendments

| ID | Feature | Status | UI Path | Artifacts (Room / Trace / Merge / Archive) | GitHub PR & Comment Visibility | Timing / Spend | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F06 | Delete/soft-archive task (`DELETE /api/tasks/:id`) | PENDING | — | — | — | — | — |
| F07 | Idempotency-Key middleware with body-mismatch conflict (`409`) | PENDING | — | — | — | — | — |
| F08 | API key auth middleware (triggers Inbox sensitive-step approval) | PENDING | — | — | — | — | — |
| F09 | RBAC (`viewer` / `editor` / `admin`) | PENDING | — | — | — | — | — |
| F10 | Task status state machine (`todo → in_progress → review → done`) + demo scope-change amendment | PENDING | — | — | — | — | — |

### Wave 3 — Collaboration, Deadlocks & Memory Recall

| ID | Feature | Status | UI Path | Artifacts (Room / Trace / Merge / Archive) | GitHub PR & Comment Visibility | Timing / Spend | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F11 | Task labels/tags CRUD + filtering | PENDING | — | — | — | — | — |
| F12 | Task comments thread (`POST/GET /api/tasks/:id/comments`) | PENDING | — | — | — | — | — |
| F13 | Task assignees & reassignment audit trail | PENDING | — | — | — | — | — |
| F14 | Due dates & overdue query filter (injected clock) | PENDING | — | — | — | — | — |
| F15 | Subtasks / parent-child dependency cycle detection | PENDING | — | — | — | — | — |

### Wave 4 — Bounded Research → Planning Pipeline

| ID | Feature | Status | UI Path | Artifacts (Room / Trace / Merge / Archive) | GitHub PR & Comment Visibility | Timing / Spend | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F16 | Full-text task search (`GET /api/tasks/search?q=`) | PENDING | — | — | — | — | — |
| F17 | Batch status update (`POST /api/tasks/batch-status`) | PENDING | — | — | — | — | — |
| F18 | Batch cancel with atomic auth check (`POST /api/tasks/cancel-batch`) | PENDING | — | — | — | — | — |
| F19 | Task priority & SLA escalation rules | PENDING | — | — | — | — | — |
| F20 | Saved views / custom filter presets | PENDING | — | — | — | — | — |

### Wave 5 — Operational Controls, Freeze, Cancel & Rollback

| ID | Feature | Status | UI Path | Artifacts (Room / Trace / Merge / Archive) | GitHub PR & Comment Visibility | Timing / Spend | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F21 | Per-key sliding-window rate limiter (`429` + `Retry-After`) | PENDING | — | — | — | — | — |
| F22 | Outbound webhook subscriptions & HMAC headers | PENDING | — | — | — | — | — |
| F23 | Audit log stream (`GET /api/audit`) with redaction | PENDING | — | — | — | — | — |
| F24 | CSV/JSON task export (`GET /api/tasks/export`) | PENDING | — | — | — | — | — |
| F25 | Bulk JSON import with dry-run validation (`POST /api/tasks/import`) | PENDING | — | — | — | — | — |

### Wave 6 — Multi-Project Isolation, Org Lessons & Analytics

| ID | Feature | Status | UI Path | Artifacts (Room / Trace / Merge / Archive) | GitHub PR & Comment Visibility | Timing / Spend | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F26 | Task summary metrics (`GET /api/tasks/stats`) | PENDING | — | — | — | — | — |
| F27 | Activity feed & cursor pagination (`GET /api/activity`) | PENDING | — | — | — | — | — |
| F28 | Reminder/notification queue (`POST /api/reminders`) | PENDING | — | — | — | — | — |
| F29 | Recurring task templates (`POST /api/templates`) | PENDING | — | — | — | — | — |
| F30 | Diagnostics & dependency readiness probe (`GET /api/diagnostics`) | PENDING | — | — | — | — | — |

## GitHub PR & Comment Evidence

| Wave / Feature | PR Type (Spec / Impl) | PR # & URL | Agent Verdict Comment Visible? | OpenSpec / Room Comment Visible? | `dam/peer-review` Check Status | Merge SHA / Archive Receipt |
| --- | --- | --- | --- | --- | --- | --- |
| Wave 1 (r1) | None created | None (`BUG-001`, `BUG-002`, `BUG-003`, `BUG-005`) | Not reached | Not reached | Not reached | Browser pane hit HTTP `404` on private repo URL (unauthenticated) |
| Wave 1 (r2b/A3) / F01 | Issue | [Issue #1](https://github.com/Adityars-ibm/watchhouse-ui-e2e-30/issues/1) (`OPEN`) | — | Contains marker `<!-- watchhouse:dec-room-planning-af30fa09-ffd47ba7 -->` | — | Created 100% via `Manager → Publish issue` (verified read-only via `gh` #40) |
| Wave 1 (r2b–A4) / F01 | **Spec PR** | [PR #2](https://github.com/Adityars-ibm/watchhouse-ui-e2e-30/pull/2) (`pr-2`, `OPEN`, draft) | **YES — 3 comments in `issues/2/comments` (#57):** `7955478783` (`14:51:15Z`, `bob-reviewer`, shadow, `0/2`, `vrd-5410a02e`), `7955492385` (`14:51:39Z`, `bob-reviewer`, active, `1/2`, `vrd-df5602d7`), `7955500006` (`14:51:52Z`, `bob-researcher`, active, `2/2 passed`, `vrd-fa7f588a`) | Post-PR room events not yet triggered | `dam/peer-review`: `pending` (`14:29:59Z`) → `failure` (`14:51:14Z`) → `failure` (`14:51:38Z`) → **`success` (`14:51:51Z`, `"dam/peer-review passed (2/2 eligible approvals)."`)** · CI `verify`: **`SUCCESS`** ([run 51082764457](https://github.com/Adityars-ibm/watchhouse-ui-e2e-30/actions/runs/51082764457/job/157731976524)) · GitGuardian: **`SUCCESS`** | Open (head `07662e897f24b0f97f6545e8a92daf7dccc68312`, base `17013c6100f2cb41f350f9c47e22f8cdc39116ab`, branch `watchhouse/goal-70e802e3-e7e8-4829-a0e7-4f621fdb2537/spec`, 4 OpenSpec files added) |

## Spend & Timing Rollup

| Wave | Features | Runs Observed | Total Elapsed Time | Reported Spend / Tokens | Budget Caps Triggered | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Wave 1 (r1) | F01–F05 | `12` completed (`0` active, `0` queued, `0` reconciling) | `237s` total compute (F01: 99s, F02: 108s, F03: 30s) | **`$0.933202 / $25.00`** · `0 / 500,000` tokens (`BUG-006`) | None | Snapshot from `Runs` view at `07:04:03 UTC` (`watchhouse.ui-e2e-30.sqlite`) |
| Wave 1 (r2) | F01 (F02–F05 not run) | `1` completed (`run-19e66c41-d657-444b-ba44-38260ee2291f`) | `15s` | **`$0.04568`** · `0` reported tokens (`BUG-006`) | None | `watchhouse.ui-e2e-30-r2.sqlite` (`6326530`), halted on `BUG-003` |
| Wave 1 (r2b) | F01 (Goal `goal-70e802e3-...`) | `6` completed | _Not reported in #39_ | **`$0.69714`** (`$25.00` cap) · `0 / 500,000` tokens (`BUG-006`) | None | `watchhouse.ui-e2e-30-r2.sqlite` (`f134c61`), created Issue `#1` & Spec PR `#2` |
| Wave 2 | F06–F10 | — | — | — | — | — |
| Wave 3 | F11–F15 | — | — | — | — | — |
| Wave 4 | F16–F20 | — | — | — | — | — |
| Wave 5 | F21–F25 | — | — | — | — | — |
| Wave 6 | F26–F30 | — | — | — | — | — |
| **Total (r1 + r2 + r2b–A5)** | **F01–F30** | **19** | **252s+ (r2b elapsed unlogged)** | **`$1.676022` · `0` reported tokens** | **None** | Milestone Checkpoint — Stage A5 (`0cbad00`), awaiting L2/L3 decision |

## Governance Invariants

| Invariant | Target Wave | Status | Evidence / Notes |
| --- | --- | --- | --- |
| 100% pure-UI execution (zero `curl`, zero direct API calls, zero DB edits, zero manual `bob`/`gh` bypasses) | All | **PASS (Wave 1)** | All onboarding, F01, F02, and F03 actions executed purely through `http://127.0.0.1:5173/` by browser subagent `68324f95-b3ce-4641-b27b-666dfdd63c01`. |
| Cold-start onboarding & team isolation verified in UI | Wave 1 | **PARTIAL** | Project, 5-agent team, Registry Rev 1→2→3, and Manager Policy created via UI; **however** Bob workspaces were empty with no `17013c6` checkout (`BUG-004`). |
| `publish` action / publication gate enforcement | Wave 1 | **PASS (enforced) / BLOCKED (UX)** | Server enforced HTTP 422 `Publication restricted.` without `publish` (`BUG-001`) and HTTP 422 `Stale publication request.` after Rev 2→3 (`BUG-002`); starter team & `Configure manager` lacked a grant path. |
| Shadow QA reviewer promotion (`shadow → active`) in Registry | Wave 2 | **PASS (early in Wave 1 A4)** | `Bob Reviewer` (`binding-c636cfdf-9b07-41a1-8d5f-8a06eda8773b`) promoted `Shadow review` → `Active review` (Registry Revision 3) via `Promote reviewer` modal after ineligible shadow vote `vrd-5410a02e`. |
| Stale-approval invalidation after code/spec change | Wave 2 | PENDING | — |
| Demo room `scope_change` → `Amend spec after demo` (`spec-r2` / `implementation-r2`) | Wave 2 | PENDING | — |
| `Inbox` sensitive-step approval gate | Wave 2 | **PARTIAL (Wave 1 preview)** | F02 exercised `Needs You → Approve → Send reply` (`rcpt-inbox-18943fad-60b8-4749-a762-5e3b91a6bb39`); Wave 2 API-key sensitive step still pending. |
| Blind Round-1 debate discipline (no pre-reveal leakage) | Wave 3 | PENDING | Planning rooms in Wave 1 used `Reveal responses` before accepting plan. |
| 2-round deadlock → `Needs You` (`Inbox`) escalation → verified owner reply & resume | Wave 3 | PENDING | — |
| `Memory` isolation by `bindingId` (decisions, handoffs, private notes) | Wave 3 | PENDING | — |
| Bounded `Research → Planning` pipeline (RICE, dup detection, budget caps, shortlist, send to planning) | Wave 4 | PENDING | — |
| `Runs` Pause/Cancel controls honored | Wave 5 | PENDING | — |
| `Manager` Freeze project blocks dispatch → Unfreeze resumes | Wave 5 | PENDING | — |
| Non-destructive `Delivery` Rollback receipt | Wave 5 | PENDING | — |
| Cross-project isolation (canary project, zero leaks in Memory/Office/Delivery) & sanitized `org_lesson` | Wave 6 | PENDING | — |
| GitHub PR comment mirroring (`issues/{n}/comments`, shared-token safe, room prefixes) | All | **PASS (verdict comments verified live on PR #2)** | 3 formatted agent review comments (`7955478783`, `7955492385`, `7955500006`) + `dam/peer-review: success` verified live via read-only `gh` (#57, #58); room-comment mirroring pending post-PR room events. |
| Budget enforcement active (`WATCHHOUSE_ENFORCE_BUDGETS=1`) | All | **PARTIAL (Wave 1)** | Monetary spend tracked (`$0.933202 / $25.00`); token counts stuck at `0 / 500,000` (`BUG-006`). |
