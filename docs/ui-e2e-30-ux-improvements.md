# Watchhouse 30-Feature UI-Only E2E — UX/UI Improvement Backlog

> Prioritized backlog of UX, workflow ergonomics, visibility, error-clarity, feedback, and layout improvements observed directly during the 30-feature 100% UI-only E2E run.

## Environment Snapshot

| Field | Value |
| --- | --- |
| Watchhouse Branch / Commit | `main` at `8d146f1` (Plan 1 Wave P1-A + P1-B on top of Stage A5 `0cbad00`) |
| Disposable GitHub Repo | `Adityars-ibm/watchhouse-ui-e2e-30` (`https://github.com/Adityars-ibm/watchhouse-ui-e2e-30`) |
| Watchhouse UI URL | http://127.0.0.1:5173/ |
| SQLite DB Path | r1: `watchhouse.ui-e2e-30.sqlite` · r2+: `/Users/adityars/personal_projects/Watchhouse/watchhouse.ui-e2e-30-r2.sqlite` |
| Runtime | Bob Shell `2.1.0`, OpenSpec `1.14.1`, Node `v22.15.1` |
| Run Status | **Plan 1 Complete (`8d146f1`) — Wave P1-C 8-View Verification PASS** (6 minor polish items tracked) |

## Priority Legend

- **P1 (High):** Causes operator confusion, hides critical governance/PR/agent state, adds severe friction to core lifecycle steps, or risks accidental misconfiguration.
- **P2 (Medium):** Noticeable multi-click friction, incomplete progress/latency signaling, or ambiguous form/error messaging with a straightforward fix.
- **P3 (Low):** Polish, density, alignment, or minor copy improvements that elevate overall ergonomics.

## Backlog Summary

| Category | P1 | P2 | P3 | Total |
| --- | --- | --- | --- | --- |
| Navigation & Click Count | 1 | 3 | 2 | 6 |
| Agent Conversation & GitHub PR/OpenSpec Visibility | 3 | 2 | 2 | 7 |
| Forms & Error Clarity | 3 | 3 | 2 | 8 |
| Progress, Latency & Feedback | 2 | 4 | 3 | 9 |
| Layout & Polish | 0 | 2 | 3 | 5 |
| **Total** | **9** | **14** | **12** | **35** |

## Navigation & Click Count

| ID | Priority | Evidence / Wave | Observation | Concrete Recommendation |
| --- | --- | --- | --- | --- |
| UX-001 | `P1` | Wave 1 / F01, F02 (`BUG-001`, `BUG-005`) | Manual `Team work` / `Delivery` flow stops at `Download review` (`queued_for_08`) with no direct publish/PR button, and `Manager` requires leaving the goal flow to edit `Registry` to grant `publish` (which then invalidates the active goal). | Unify `Manager` and `Team work` delivery paths: add direct `Publish issue` / `Open Spec PR` controls (and artifact linking from Rooms to Delivery), plus an inline `"Grant publish"` link/toggle when the `publish` action is missing. |
| UX-002 | `P2` | Wave 1 / F02 (`BUG-012`) | `Manager` references `"Review meeting in Inbox"` even though the tab is labeled `Needs You`, with no clickable deep link or pending count badge. | Rename copy to match `"Needs You"`, show a live pending count badge on the `Needs You` tab, and link directly from the Manager card to the pending item. |
| UX-003 | `P2` | Wave 1 / F01 (`BUG-014`) | `Team work` Review dropdown defaults to `Bob Researcher` instead of `Bob Reviewer`; `Delivery` defaults Project to `"Other project ID..."` and Autonomy to `L3`. | Default the Review dropdown to the reviewer role (`Bob Reviewer`), default `Delivery` Project to the active project, and pre-fill Autonomy from the project's actual Registry level (`L2`). |
| UX-022 | `P2` | Wave 1 / F01 A3 (`BUG-021`) | Switching from `Delivery` back to `Office` resets the selected project to `Portfolio`. | Persist the active project selection in shared app state/URL query across top-level tabs (`Office`, `Delivery`, `Rooms`, `Runs`, `Registry`, `Memory`). |
| UX-004 | `P3` | Wave 1 / F01–F02 (`BUG-014`) | Native `window.confirm()` dialogs are used for Apply, Publish, Open PR, Retry, and Cancel actions. | Replace native `window.confirm()` with styled in-app confirmation modals summarizing the exact action, target project/revision, and consequences. |
| UX-029 | `P3` | Plan 1 / P1-C (`BUG-026`, `BUG-027`) | Persistent header yellow-dot `Sign in` button remains visible while authenticated, and pre-auth load logs `401` on `portfolio` / `ERR_ABORTED` on `office`. | Replace `Sign in` with a quiet signed-in session chip/sign-out menu when authenticated, and gate live `portfolio`/`office` fetches behind auth readiness. |

## Agent Conversation & GitHub PR/OpenSpec Visibility

| ID | Priority | Evidence / Wave | Observation | Concrete Recommendation |
| --- | --- | --- | --- | --- |
| UX-005 | `P1` | Wave 1 / F01–F03 (`BUG-004`, `BUG-005`) | All 5 Bob agents worked in empty workspaces (no `17013c6` checkout) and returned `stance: "revise"` unable to verify repo revision; no GitHub PR or issue was created to surface agent/OpenSpec comments. | Display each agent run's workspace repo path + verified commit SHA in the Room/Run header and warn early if the workspace lacks the expected repo checkout; surface direct GitHub Issue/PR links once created. |
| UX-006 | `P2` | Wave 1 / F01–F02 (`BUG-012`, `BUG-014`, `BUG-017`) | Spec and Manager JSON payloads are rendered raw, and Manager Preview / goal card show raw `binding-...` UUIDs instead of agent names (r2b improved agent names in Manager). | Render specs/plans as formatted Markdown with collapsible structured details, and replace raw binding UUIDs with human-readable agent names + role chips (UUID available on hover/copy). |
| UX-019 | `P1` | Wave 1 / F01 r2b, A3 (`BUG-015`, `BUG-017`) | After `Publish issue` (`#1`) and `Open spec PR` (`pr-2`) succeed, `Manager` shows no clickable GitHub links; `Delivery` validation failure (`BUG-015`) was **FIXED in A3 (`dede7b1`)**. | Render clickable GitHub Issue/PR links directly inside the `Manager` goal card and History immediately after publication (in addition to A3's confirmation banner), and keep field-level validation diagnostics on `Delivery` schema errors. |
| UX-023 | `P1` | Wave 1 / F01 A3, A4 (`BUG-018`) | **FIXED in A4 (`2637f74`):** Added live-mode-only `Record review verdict` form in `Delivery` with inline checkboxes, single-caret selects, and inline success notice (`"Verdict recorded · dam/peer-review updated"`). | Keep form synced with Registry binding names/roles (add optional reviewer dropdown picker from active Registry bindings to avoid manually typing `bob-reviewer`/`bob-researcher`). |
| UX-026 | `P2` | Wave 1 / F01 A4 (`BUG-023`) | Submitting an ineligible shadow verdict (`isShadow: true`, `eligible: false`) flipped `dam/peer-review` from `pending` → `failed` instead of keeping `pending`. | Keep `dam/peer-review` at `pending` (with descriptive note) when only shadow/ineligible votes exist, reserving `failed` for eligible `request_changes`/`veto` or blocking findings. |
| UX-028 | `P3` | Wave 1 / Smoke Walk A5 (`BUG-025`) | Delivery verdict cards omit the `verdictId` string (e.g., `vrd-5410a02e`), and `Memory` dropdown/badges display raw binding UUIDs instead of agent display names. | Display `verdictId` as a subtle copyable chip on each verdict card in `Delivery`, and resolve `bindingId` to agent display names in `Memory` filter dropdowns and record badges (matching Stage A `Manager.tsx`). |
| UX-030 | `P3` | Plan 1 / P1-C (`BUG-029`, `BUG-030`) | Relative Markdown links show literal brackets, and Bob Researcher Markdown renders nested `<h1>` inside cards. | Downshift Markdown headings inside cards (`#` → `<h4>`/`<h5>`) and render non-external relative repo links cleanly (plain code path or GitHub blob URL). |

## Forms & Error Clarity

| ID | Priority | Evidence / Wave | Observation | Concrete Recommendation |
| --- | --- | --- | --- | --- |
| UX-007 | `P1` | Wave 1 / F03 (r1), F01 (r2) (`BUG-003`) | r1 failed with opaque `"Invalid manager plan. Review the team and goal."`. r2 (`6326530`) now surfaces **`Invalid manager plan: Invalid or sensitive text.`** on a valid 5-step JSON plan — likely triggered by angle brackets (`<package.json version>`, `<number>`) or words like `credentials`/`production` in `rationale`. | Surface the exact offending field + matched rule (e.g., `steps[2].instruction` rejected for `<...>` or keyword), relax overly strict false-positive text filters on agent plan prose, and offer a collapsible raw-output inspector. |
| UX-008 | `P1` | Wave 1 / F02 (`BUG-001`, `BUG-002`) | `POST /api/v1/onboarding/manager` returned HTTP 422 `Publication restricted.` and `Stale publication request.` without explaining which action/revision was required or letting users grant `publish` in `Configure manager`. | Add actionable recovery hints on 422 errors (e.g., show current `allowedActions`, required `publish` grant, pinned revision vs latest revision, and one-click recovery CTA). |
| UX-009 | `P2` | Wave 1 / F02 (`BUG-013`) | `Needs You` approval button is labeled `"Send reply"` instead of `"Approve"`, obscuring that clicking it records an approval receipt. | Rename the primary approval CTA to `"Approve"` (or `"Approve & send reply"` when a note is included) and keep free-form reply clearly secondary. |
| UX-010 | `P2` | Wave 1 / Setup (`BUG-014`) | `First planning meeting` silently auto-reserves half of the project cap (`$12.5` / `250k` tokens each) without clearly previewing the reservation cost against the remaining budget. | Show the proposed per-run reservation and remaining project cap before launching, and use smaller sensible defaults for planning meetings. |
| UX-020 | `P2` | Wave 1 / F01 r2b (`BUG-014`, `BUG-016`) | `Needs You` `spending` approval cards omit the dollar/token estimate being approved, and `Starter Team` gives no warning that default 5-agent setup has 1 QA reviewer while `pr-2` requires `requiredApprovals: 2`. | Display estimated max `$` / token reservation directly on `spending` approval cards, and surface reviewer-count vs `requiredApprovals` alignment during `Meet your team` / `Delivery` setup. |
| UX-027 | `P1` | Wave 1 / F01 A4, A5 (`BUG-022`) | **FIXED in A5 (`0cbad00`):** Removed `|| !candidate.ciPassed` from `peerReviewCheck === 'passed'` in `src/delivery/validation.ts:326` (kept on `queued`/`merged` at line 335). | Add shared contract tests covering every server-emitted Delivery state transition, and surface the exact failing field path/reason in dev/operator diagnostics instead of hiding the entire Delivery view. |
| UX-011 | `P3` | Wave 1 / Setup, F01–F02, A5 (`BUG-012`, `BUG-014`, `BUG-025`) | Internal implementation copy leaks into UI (`/api/v1/rooms`, `/api/v1/delivery`, `/api/v1/research` in Research subtitle, `Package 08`), and optional local `credentialRefs` display a red `"Missing access"` badge. | Scrub internal endpoint/package strings in favor of plain operator language, and render optional local `credentialRefs` with a neutral `"Optional / Local runtime"` badge instead of red `"Missing access"`. |
| UX-031 | `P3` | Plan 1 / P1-C (`BUG-028`) | `Needs You` card heading still truncates `uptimeSecon`, and the resolved receipt is hidden in the default view. | Expand card heading truncation (`line-clamp-2` + full tooltip) and include a subtle collapsed/toggleable resolved-receipt summary directly in default view. |

## Progress, Latency & Feedback

| ID | Priority | Evidence / Wave | Observation | Concrete Recommendation |
| --- | --- | --- | --- | --- |
| UX-012 | `P1` | Wave 1 / F01–F03 (`BUG-006`, `BUG-008`) | `Runs` always reports `0 / 500,000` tokens across all 12 completed Bob runs, and `Registry` Projects card / History tab show `0` after Rev 2 and 3. | Wire real token counts (or display `"N/A (not reported by runtime)"` instead of misleading `0`), and keep Registry card revision + History count synchronized with applied revisions. |
| UX-013 | `P2` | Wave 1 / F03 (`BUG-007`) | During F03 retry (`run-e44314e6-...` `Running`), Manager header badge remained `paused` and kept showing the stale `"Invalid manager plan..."` error. | Transition header badge to `Running` when a retry executes and visually scope/move prior errors into attempt history until the current attempt settles. |
| UX-014 | `P2` | Wave 1 / F01 (`BUG-014`) | `Team work` steps (which take 8s–42s on Bob) lack a spinner or elapsed-time counter. | Show an inline spinner, live elapsed timer, and current run phase (`Queued` / `Running` / `Reconciling`) on every active `Team work` step. |
| UX-021 | `P2` | Wave 1 / F01 r2b (`BUG-017`) | Clicking `Publish issue` or `Open spec PR` in `Manager` gave silent feedback after confirm (**A3 `dede7b1` added `publishNotices` banner**; still lacks returned `#issue`/`#pr` numbers and links). | Include the created GitHub `#number`, clickable PR URL, and History audit entry inside the confirmation banner. |
| UX-024 | `P1` | Wave 1 / F01 A3 (`BUG-019`) | `pr-2` displays `ciPassed: false` (`"CI failed"`) and `ownerDecisionSatisfied: false` (`"Owner decision: Pending"`) even though GitHub CI `verify` succeeded (`runs/51082764457`) and planning decision `dec-room-planning-af30fa09-ffd47ba7` was already accepted. | Sync live GitHub check-run conclusions and linked planning decisions into `Delivery` PR cards (and distinguish `"CI pending / not synced"` from `"CI failed"`). |
| UX-025 | `P2` | Wave 1 / F01 A3, A4 (`BUG-020`) | **FIXED in A4 (`2637f74`):** `CandidateCard` now renders inline PR-scoped feedback banners for verdict submission and `Queue merge`/`Merge now`. | Preserve inline feedback across other Delivery sections (trace actions, rollback, archive) so no alerts render offscreen. |
| UX-015 | `P3` | Wave 1 / F01–F03 (`BUG-009`) | Per-run spend bar compares against the full `$25.00` project cap instead of run reservation, and timestamps mix UTC and local time without timezone labels. | Scale per-run spend bars against the run's own reservation/cap (with project-cap share as secondary text) and standardize timestamps with explicit timezone labels (e.g., `UTC` or local offset). |
| UX-032 | `P3` | Plan 1 / P1-C (`BUG-029`) | Manager `Project usage` still displays `0 tokens` instead of `Not reported by runtime` (fixed in `Runs` view). | Reuse the same token-display helper across `Manager` and `Runs` so 0-token Bob runs consistently show `"Not reported by runtime"`. |
| UX-033 | `P3` | Plan 1 / P1-C (`BUG-031`) | `Sync CI` banner repeats `"(2/2 checks completed successfully). (2 checks)"`. | Deduplicate the check count suffix in the `Sync CI` status notice. |

## Layout & Polish

| ID | Priority | Evidence / Wave | Observation | Concrete Recommendation |
| --- | --- | --- | --- | --- |
| UX-016 | `P2` | Wave 1 / Setup, A5 (`BUG-010`, `BUG-025`) | Top nav bar single-row at `1280×800` **FIXED in r2 (`6326530`)** (verified again in A5 smoke walk). `Office` still shows `Observation` pill in Portfolio header view (and at L2 Develop). | Bind the `Office` header autonomy pill to the active project's Registry level (or label as `"Portfolio"` / `"Mixed"` when viewing multiple projects). |
| UX-017 | `P2` | Wave 1 / Setup, F01–F02 (`BUG-011`) | `<select>` double-caret (`⌄` + native white `▾`) **FIXED in r2b (`f134c61`)** via `::picker-icon { display: none; content: none; }` (single crisp inline chevron on `Office`, `Manager`, `Rooms`, `Delivery`). Remaining layout items: Delivery checkboxes center above labels, `RESEARCH` badge wraps as `RESEARC / H`, and `Live inbox`/`Live delivery` headers wrap. | Keep `::picker-icon` suppression; left-align checkbox+label rows (`flex items-center gap-2`) and add `whitespace-nowrap` to badges and panel headers. |
| UX-018 | `P3` | Wave 1 / F01–F03 (`BUG-009`, `BUG-013`) | `Runs` titles truncate mid-word (`timestam`), F02's 2nd planning room hardcodes title `"First planning meeting"`, and Manager History logs `"Approve a planning meeting with the manager and researcher."` 3 times. | Use clean CSS ellipsis with full title tooltip on `Runs` rows, generate unique room titles from the goal/feature, and deduplicate or label repeated Manager History entries with goal/feature context. |
| UX-034 | `P3` | Plan 1 / P1-C (`BUG-029`, `BUG-030`) | `Issue #1` / `Spec PR #2` chips sit spread `justify-between` in Manager, and `Memory`/`Research` `<select>` text sits slightly high. | Group `Issue #1` / `Spec PR #2` chips left-aligned with `gap-2`, and match vertical padding / `line-height` on `Memory`/`Research` `<select>` controls. |
