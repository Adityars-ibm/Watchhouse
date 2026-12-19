# Astra UI Delivery — Packages `08` & `09`

Scope: `08 add-governed-delivery` (task `1.3`) and `09 add-bounded-research` (task `1.3`).

## Files Created & Updated

### Package `08` — Governed Delivery
- [validation.ts](file:///Users/adityars/personal_projects/DamTown/src/delivery/validation.ts) — strict `schemaVersion === 1` and `source` snapshot validator enforcing:
  - `eligible === false` for shadow, contributor/alias, and non-independent votes (with required `ineligibilityReason`)
  - Immediate invalidation and merge blocking on stale revision changes (`headSha`, `baseSha`, `specDigest`, `policyVersion`)
  - Spec-first gate (no `implementation` / `fast_path` queued or merged while `specApproved === false`)
  - Security veto blocking `passed` / `queued` / `merged`
  - Fast-path-only `requiredApprovals === 1`
  - Multi-PR open parent issue and single-archive (`archivedOnce`) invariants
  - Pure helpers: `isVerdictStale`, `verdictMismatchFields`, `countFreshEligibleApprovals`, `ineligibleVerdictFlags`, `traceTimelineSteps`, `filterDeliveryTraces`
- [preview.ts](file:///Users/adityars/personal_projects/DamTown/src/delivery/preview.ts) — validated loaders for all 5 frozen fixtures (`deliveryFixture`, `specNotApprovedFixture`, `ineligibleVotesFixture`, `staleRevisionFixture`, `multiPrArchiveFixture`).
- [client.ts](file:///Users/adityars/personal_projects/DamTown/src/delivery/client.ts) — same-origin `no-store` `redirect: 'error'` client for `/api/v1/delivery*` and `/api/v1/auth/session` with `401 Owner session required.` handling and zero silent fallback to fixtures.
- [Delivery.tsx](file:///Users/adityars/personal_projects/DamTown/src/delivery/Delivery.tsx) — Watchhouse dark-theme Delivery panel with fixture preview + live mode, in-memory `401` secret prompt, trace sidebar, end-to-end trace timeline (Decision → Parent issue → G1 Spec → G2 Impl PRs → G3 Merge queue → Single archive / Rollback), `dam/peer-review` check badge, shadow-mode indicator, ineligible vote flags/reasons, stale revision invalidation banner, multi-PR open parent issue banner, and receipts log.
- [delivery-ui.test.mjs](file:///Users/adityars/personal_projects/DamTown/tests/delivery-ui.test.mjs) — 9 unit tests covering all 5 fixtures, invariants, helpers, and client policy/routes.

### Package `09` — Bounded Research
- [validation.ts](file:///Users/adityars/personal_projects/DamTown/src/research/validation.ts) — strict `schemaVersion === 1` and `source` snapshot validator enforcing:
  - `effort > 0`, `confidence` in `[0, 1]`, nonnegative finite metrics
  - `untrustedExternal === true` and `directImplementationBlocked === true` on every pitch
  - `advisoryOnly === true` and `autoPromotionAllowed === false` on every scorecard
  - Quiet-source zero-run invariant (`quietNoChange === true` ⇒ `runsSubmitted === 0`)
  - Reconsideration pitches linked to `linkedDecisionId`
  - Pure helpers: `computeRiceScore`, `usagePercent`, `filterResearchSnapshot`, `isBudgetAtCap`
- [preview.ts](file:///Users/adityars/personal_projects/DamTown/src/research/preview.ts) — validated loaders for all 5 frozen fixtures (`researchFixture`, `quietSourceFixture`, `overCapBacklogFixture`, `repeatedDiscoveryFixture`, `advisoryScorecardFixture`).
- [client.ts](file:///Users/adityars/personal_projects/DamTown/src/research/client.ts) — same-origin `no-store` `redirect: 'error'` client for `/api/v1/research*` and `/api/v1/auth/session` with `401 Owner session required.` handling and zero silent fallback to fixtures.
- [Research.tsx](file:///Users/adityars/personal_projects/DamTown/src/research/Research.tsx) — Watchhouse dark-theme Research panel with fixture preview + live mode, in-memory `401` secret prompt, hybrid budget progress bars (`openPitches/openCap`, `weeklyPitches/weeklyCap`, spend, tokens), feed precheck status (Autonomy L1 vs L4, quiet no-change badge, runs submitted), RICE-sorted shortlist & backlog overflow, assumptions/counterevidence/reversible experiment, repeated discovery reconsideration callout (`linkedDecisionId`, corroborating sources), untrusted-external & planning-only badges, and advisory-only reviewer scorecards (`autoPromotionAllowed: false`).
- [research-ui.test.mjs](file:///Users/adityars/personal_projects/DamTown/tests/research-ui.test.mjs) — 9 unit tests covering all 5 fixtures, invariants, helpers, and client policy/routes.

### Shell & Styling
- [main.tsx](file:///Users/adityars/personal_projects/DamTown/src/main.tsx) — added `Delivery` and `Research` nav tabs in `panelEntries`.
- [style.css](file:///Users/adityars/personal_projects/DamTown/src/style.css) — appended scoped `.delivery-*` and `.research-*` responsive dark-theme styles with `prefers-reduced-motion: reduce`.

## Verification Results

### Unit Tests & Production Build
- `node --experimental-strip-types --test tests/delivery-ui.test.mjs tests/research-ui.test.mjs` — **18/18 passed** (0 failed).
- `npm run build` (`tsc --noEmit && vite build`) — **passed** (`dist/assets/index-CWGerKKg.css`, `dist/assets/index-5imp38cE.js`).

### Reduced-Motion Screenshots (`http://127.0.0.1:5174`, Chrome CDP `9224`)
All captures verified with `prefers-reduced-motion: reduce`, zero horizontal overflow (`scrollWidth === innerWidth`), `consoleErrors=0`, and `pageExceptions=0`. Office header overflow was also checked at `1440px` (`1440 === 1440`) and `390px` (`390 === 390`).

| File | Viewport | Scenario |
| --- | --- | --- |
| [delivery-390.png](file:///Users/adityars/personal_projects/DamTown/docs/astra-delivery-research-screenshots/delivery-390.png) | `390×2574` | `deliveryFixture` (`Queued merge`) |
| [delivery-1440.png](file:///Users/adityars/personal_projects/DamTown/docs/astra-delivery-research-screenshots/delivery-1440.png) | `1440×1253` | `deliveryFixture` (`Queued merge`) |
| [delivery-ineligible-1440.png](file:///Users/adityars/personal_projects/DamTown/docs/astra-delivery-research-screenshots/delivery-ineligible-1440.png) | `1440×1362` | `ineligibleVotesFixture` (`Ineligible votes`) |
| [delivery-stale-1440.png](file:///Users/adityars/personal_projects/DamTown/docs/astra-delivery-research-screenshots/delivery-stale-1440.png) | `1440×1443` | `staleRevisionFixture` (`Stale revision`) |
| [research-390.png](file:///Users/adityars/personal_projects/DamTown/docs/astra-delivery-research-screenshots/research-390.png) | `390×3517` | `researchFixture` (`Active shortlist`) |
| [research-1440.png](file:///Users/adityars/personal_projects/DamTown/docs/astra-delivery-research-screenshots/research-1440.png) | `1440×1875` | `researchFixture` (`Active shortlist`) |
| [research-overcap-1440.png](file:///Users/adityars/personal_projects/DamTown/docs/astra-delivery-research-screenshots/research-overcap-1440.png) | `1440×3092` | `overCapBacklogFixture` (`Over-cap backlog`) |
| [research-scorecard-1440.png](file:///Users/adityars/personal_projects/DamTown/docs/astra-delivery-research-screenshots/research-scorecard-1440.png) | `1440×1875` | `advisoryScorecardFixture` (`Advisory scorecard`) |

## Cleanup
- Stopped Vite (`127.0.0.1:5174`) and headless Chrome CDP (`9224`) daemons.
- Removed `/tmp/watchhouse-cdp-0809`.
- Frozen contracts, server modules, `docs/neon-*`, `openspec/changes/*/tasks.md`, `src/model.ts`, `src/art.ts`, `.env`, and `package.json` were untouched.
