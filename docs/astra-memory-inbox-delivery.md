# Watchhouse Team Memory & Needs You Inbox · Astra delivery

Package `05` [task 1.3](../openspec/changes/add-team-memory/tasks.md) and Package `06` [tasks 1.1 & 1.3](../openspec/changes/add-owner-inbox/tasks.md) are complete. Open **Memory** or **Needs You** from the office header. Both default to **Fixture preview**; **Live memory** (`/api/v1/memory*`) and **Live inbox** (`/api/v1/inbox*`) require real `source: "live"` server responses with no silent fixture fallback.

Only `05` task `1.3` and `06` tasks `1.1` / `1.3` were checked off here. Acceptance row `2.1` in both `tasks.md` files remains unchecked for the parent verification pass.

## Spec Audit (`docs/SPEC_ASTRA_MEMORY_INBOX.md` §2)

- **Team Memory (`src/memory/*`)**
  - Supports all 4 fixtures (`Overview` / `memoryFixture`, `Replacement handoff` / `replacementHandoffFixture`, `Untrusted lesson` / `untrustedLessonFixture`, `Code vs. spec drift` / `behaviorMismatchDriftFixture`) and **Live memory** mode.
  - Project-scoped search + layer filter (`assignment_handoff`, `project_decision`, `org_lesson`, `private_note`).
  - Distinct UI treatment for **superseded** chain links (`supersedesId` / `supersededById`), **dead ends / failed options**, **source citations** (HTTPS-only external links), **30-day expiry countdown** on private notes (verified on `Beacon`: `Expires in 29 days · Jan 17, 2027 UTC`), and **Untrusted evidence · Policy writes blocked** quarantine badge.
  - Highlights unresolved **Code vs. spec drift** linking both `observedCodeRef` and `approvedSpecRef` side by side on desktop (stacked on narrow mobile).
  - Read-only **Onboarding report** with `Unverified inferences` clearly separated.
- **Needs You Inbox (`src/inbox/*`)**
  - Supports all 5 fixtures (`Waiting for owner` / `inboxFixture`, `Verification failed` / `verificationFailedFixture`, `Expired high risk` / `expiredHighRiskFixture`, `Duplicate reply` / `duplicateReplyReceiptFixture`, `Reversible fallback` / `reversibleFallbackFixture`) and **Live inbox** mode.
  - Compact digest header strictly separates `Needs You` (`waitingOwnerCount`, `verificationFailedCount`, `expiredParkedCount`) from `Ordinary blocked` (`ordinaryBlockedCount`).
  - Request cards display priority, risk category, effort estimate, `whatIsBlocked`, `whatWasTried`, `parallelWorkContinuing`, `exactDecision`, `options`, `deadlineAt`, and `verification` status.
  - Explicitly distinguishes `verification_failed` (`Still open. Blocked work cannot resume.`), `expired_parked` (`Escalated. Timeout never grants consent.`), `proceeded_reversible` (pre-authorized reversible fallback, owner, revisit timestamp), and single-receipt `receipts` with a single `resumeCommandId`.
  - Renders `secureProviderUrl` as an external HTTPS link (`https://github.com/settings/apps`, `target="_blank" rel="noopener noreferrer"`). Zero password or secret inputs rendered (`secretOrPasswordInputCount: 0`).

## Defects Found & Fixed

Visual inspection of the initial `1440px` and `390px` captures surfaced two scoped CSS defects in `src/style.css` caused by global `select { width: 100% }` and a fixed 2-column grid on mobile:

1. **Header `Scenario` label wrapping at `1440px`**: `.wh-header label` wrapped `Scenario` into `Scena` / `rio`. Fixed by adding `white-space: nowrap` to `.wh-header label` and `width: auto` to `.wh-header select` (preserving `width: 100%` inside `@media (max-width: 780px)`).
2. **Memory desktop toolbar & mobile drift layout**: `.mem-controls select` stretched full-width on `1440px` rows; added `width: auto` so mode switch, project selector, layer selector, and search form sit on one row. In `.mem-comparison`, changed `repeat(2, minmax(0, 1fr))` to `repeat(auto-fit, minmax(220px, 1fr))` so `Observed code` and `Approved spec` sit side by side on desktop and stack cleanly on `390px` without breaking `openspec/specs/payments/spec.md` mid-word.

No edits were made to `src/memory/*`, `src/inbox/*`, `server/*`, `contracts/*`, `src/model.ts`, `src/art.ts`, `.env`, or `2.1` rows.

## Browser Verification & Screenshots

Captured with headless Chrome CDP (`prefers-reduced-motion: reduce`, verified `transitionDuration: 0s`) against Vite on `http://127.0.0.1:5174/`. Zero console errors, zero uncaught page errors, zero `/api/` requests in fixture mode, and zero horizontal overflow (`scrollWidth === innerWidth`) across all 9 captures.

| Scenario | Viewport | Screenshot | Dimensions | Overflow |
| --- | --- | --- | --- | --- |
| Memory default (`memoryFixture`) | `390×844` | [memory-390.png](astra-memory-inbox-screenshots/memory-390.png) | `390×2532` | None (`390 === 390`) |
| Memory default (`memoryFixture`) | `1440×950` | [memory-1440.png](astra-memory-inbox-screenshots/memory-1440.png) | `1440×1406` | None (`1440 === 1440`) |
| Memory drift (`behaviorMismatchDriftFixture`) | `390×844` | [memory-drift-390.png](astra-memory-inbox-screenshots/memory-drift-390.png) | `390×2872` | None (`390 === 390`) |
| Memory drift (`behaviorMismatchDriftFixture`) | `1440×950` | [memory-drift-1440.png](astra-memory-inbox-screenshots/memory-drift-1440.png) | `1440×1628` | None (`1440 === 1440`) |
| Inbox default (`inboxFixture`) | `390×844` | [inbox-390.png](astra-memory-inbox-screenshots/inbox-390.png) | `390×1853` | None (`390 === 390`) |
| Inbox default (`inboxFixture`) | `1440×950` | [inbox-1440.png](astra-memory-inbox-screenshots/inbox-1440.png) | `1440×950` | None (`1440 === 1440`) |
| Inbox verification failed (`verificationFailedFixture`) | `390×844` | [inbox-verification-failed-390.png](astra-memory-inbox-screenshots/inbox-verification-failed-390.png) | `390×1982` | None (`390 === 390`) |
| Inbox verification failed (`verificationFailedFixture`) | `1440×950` | [inbox-verification-failed-1440.png](astra-memory-inbox-screenshots/inbox-verification-failed-1440.png) | `1440×1034` | None (`1440 === 1440`) |
| Inbox expired high risk (`expiredHighRiskFixture`) | `1440×950` | [inbox-expired-1440.png](astra-memory-inbox-screenshots/inbox-expired-1440.png) | `1440×950` | None (`1440 === 1440`) |

### Keyboard & Security Checks

- **Inbox `Tab` traversal**: `SELECT:Inbox scenario` → `BUTTON:Reset preview` → `A:Open github.com` → `BUTTON:Rotation completed in provider` → `BUTTON:Keep parked` → `BUTTON:Verify`.
- **Inbox `Enter` / `Escape` dialog flow**: Pressing `Enter` on `Rotation completed in provider` opened `<dialog>` (`Review decision`); pressing `Escape` closed it cleanly (`dialogOpenAfterEsc: false`).
- **Memory search `Enter`**: Typing `payments` and pressing `Enter` filtered results to `1 record for “payments”`.
- **Credential safety**: `0` password/secret inputs rendered in Inbox; `secureProviderUrl` opens `https://github.com/settings/apps` externally with `target="_blank" rel="noopener noreferrer"`.

## Command Results

| Command | Result |
| --- | --- |
| `npm run build` | Passed (`tsc --noEmit && vite build`, `dist/assets/index-DfZv7MsN.css` & `index-IjLOTMPp.js`). |
| `npm test` | `109` passed, `0` failed (including `tests/memory-ui.test.mjs`, `tests/inbox-ui.test.mjs`, and all baseline/server tests). |
| `openspec validate --all --strict --no-interactive` | `10` passed, `0` failed. |

## OpenSpec Scenario Coverage (`05` `1.3` & `06` `1.1`/`1.3`)

| Package / Spec | Scenario | UI & Test Coverage |
| --- | --- | --- |
| `05` `team-memory` | **Replacement** (verified step, failed options, next check, no private notes) | `Replacement handoff` fixture (`Private notes excluded` banner); `tests/memory-ui.test.mjs` |
| `05` `team-memory` | **Untrusted lesson** (quarantined evidence, policy writes blocked) | `Untrusted lesson` fixture (`Untrusted evidence · Policy writes blocked` badge); `tests/memory-ui.test.mjs` |
| `05` `team-memory` | **Behavior mismatch** (code vs. spec drift linking both sources) | `Code vs. spec drift` fixture (`memory-drift-390.png`, `memory-drift-1440.png`); `tests/memory-ui.test.mjs` |
| `06` `owner-inbox` | **Owner replies / verification failed** (stays open, parallel work continues) | `Verification failed` fixture (`inbox-verification-failed-390.png`, `inbox-verification-failed-1440.png`); `tests/inbox-ui.test.mjs` |
| `06` `owner-inbox` | **Authorization expires** (parked with escalation, timeout never grants consent) | `Expired high risk` fixture (`inbox-expired-1440.png`); `tests/inbox-ui.test.mjs` |
| `06` `owner-inbox` | **Duplicate reply** (single receipt + single `resumeCommandId`) | `Duplicate reply` fixture (`receiptCount: 1`, `Resume · `); `tests/inbox-ui.test.mjs` |
| `06` `owner-inbox` | **Keyboard access & reversible fallback** | CDP `Tab`/`Enter`/`Escape` checks + `Reversible fallback` fixture (`Owner · `, `Revisit `); `tests/inbox-ui.test.mjs` |
