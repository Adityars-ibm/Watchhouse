# Watchhouse · Astra Specification for Packages `05` (`add-team-memory`) & `06` (`add-owner-inbox`)

**Owner:** Astra  
**Scope:** Package `05` task `1.3` ([add-team-memory/tasks.md](../openspec/changes/add-team-memory/tasks.md)) + Package `06` tasks `1.1`, `1.3` ([add-owner-inbox/tasks.md](../openspec/changes/add-owner-inbox/tasks.md))  
**Shared Contracts:** [MEMORY-README.md](../contracts/MEMORY-README.md) · [memory-v1.ts](../contracts/memory-v1.ts) · [memory-fixtures.ts](../contracts/memory-fixtures.ts) · [INBOX-README.md](../contracts/INBOX-README.md) · [inbox-v1.ts](../contracts/inbox-v1.ts) · [inbox-fixtures.ts](../contracts/inbox-fixtures.ts)  
**Prerequisite Status:** Packages `01`–`04` are complete and pushed (`977370a`).

---

## 1. File Ownership Boundary

| Owner | Paths Owned | Notes |
| --- | --- | --- |
| **Astra** | `src/memory/*`, `src/inbox/*`, `tests/memory-ui.test.mjs`, `tests/inbox-ui.test.mjs`, `server/mock-memory.ts`, `server/mock-inbox.ts`, `docs/astra-memory-inbox-delivery.md`, minimal nav wiring in `src/main.tsx` + scoped styles in `src/style.css` | Offline UIs, pure validators, mocks, keyboard tests |
| **Neon (do not edit)** | `server/memory/*`, `server/inbox/*`, `server/store/*`, `server/runs/*`, `server/mcp/*`, `server/registry/*`, `server/index.ts`, `server/auth.ts`, `server/dam/*`, `tests/memory-server*.test.mjs`, `tests/inbox-server*.test.mjs` | SQLite, expiry, drift, verified resume, real routes |
| **Frozen shared** | `contracts/*` | Coordinate before editing |
| **Keep stable** | `src/model.ts`, `src/art.ts`, `src/office/*`, `src/registry/*`, `src/runs/*`, existing tests, `.env` | Do not regress `01`–`04` |

---

## 2. UI Requirements

### `05` Memory View (`src/memory/`, task `1.3`)
- **Fixture preview** (all 4 fixtures: `memoryFixture`, `replacementHandoffFixture`, `untrustedLessonFixture`, `behaviorMismatchDriftFixture`) and **Live memory** mode (`/api/v1/memory*`, no silent fixture fallback).
- Project-scoped search + layer filters (`assignment_handoff`, `project_decision`, `org_lesson`, `private_note`).
- Distinctly show **superseded** chain links (`supersedesId` / `supersededById`), **dead ends / failed options**, **source citations**, **30-day expiry countdown** on private notes, and **untrusted evidence / policy writes blocked** quarantine badge.
- Highlight unresolved **Code-vs-Spec Drift** conflicts linking both `observedCodeRef` and `approvedSpecRef` side by side.
- Display read-only **Onboarding Report** (marking `unverifiedInferences` clearly).

### `06` Needs You Inbox (`src/inbox/`, tasks `1.1`, `1.3`)
- **Fixture preview** (all 5 fixtures: `inboxFixture`, `verificationFailedFixture`, `expiredHighRiskFixture`, `duplicateReplyReceiptFixture`, `reversibleFallbackFixture`) and **Live inbox** mode (`/api/v1/inbox*`, no silent fixture fallback).
- Compact **digest header** strictly separating `Needs You` counts (`waitingOwnerCount`, `verificationFailedCount`, `expiredParkedCount`) from `ordinaryBlockedCount`.
- Each request card shows: priority, risk category, effort estimate, `whatIsBlocked`, `whatWasTried`, `parallelWorkContinuing`, `exactDecision`, `options`, `deadlineAt`, and `verification` status.
- Explicitly distinguish:
  - `verification_failed` (request stays open; blocked work cannot resume)
  - `expired_parked` (escalated; timeout never grants consent on high-risk categories)
  - `proceeded_reversible` (shows `preAuthorizedReversibleFallback`, `fallbackOwner`, `revisitAt`)
  - `receipts` (shows single receipt + single `resumeCommandId` for duplicate replies)
- Render `secureProviderUrl` as an external HTTPS link (`target="_blank" rel="noopener noreferrer"`) — never render password/secret inputs for provider credentials.
- Full keyboard navigation (`Tab`, `Enter`, `Escape`) and clean `390px` + `1440px` layouts (`docs/astra-memory-inbox-screenshots/`).

---

## 3. Verification & Delivery (`docs/astra-memory-inbox-delivery.md`)

1. `npm test` — all existing 89 tests + new `tests/memory-ui.test.mjs` & `tests/inbox-ui.test.mjs` pass.
2. `npm run build` — `tsc --noEmit && vite build` pass.
3. `openspec validate --all --strict --no-interactive` — all 10 changes pass.
4. Check off only `05` task `1.3` and `06` tasks `1.1`, `1.3`.

### Copy-Ready Prompt for Astra

> Work in Watchhouse (`/Users/adityars/personal_projects/DamTown`, clean `main` at `977370a`; Packages `01`–`04` are complete). Read `docs/SPEC_ASTRA_MEMORY_INBOX.md`, `contracts/MEMORY-README.md`, `contracts/memory-v1.ts`, `contracts/memory-fixtures.ts`, `contracts/INBOX-README.md`, `contracts/inbox-v1.ts`, `contracts/inbox-fixtures.ts`, `openspec/changes/add-team-memory/`, and `openspec/changes/add-owner-inbox/`. Implement Astra's UI scope for both packages in parallel: (1) `src/memory/*` + `tests/memory-ui.test.mjs` (project-scoped recall search, decision history, supersession links, dead ends, untrusted-evidence quarantine badge, 30-day private expiry, code-vs-spec drift conflicts, onboarding report, Fixture preview + Live mode), (2) `src/inbox/*` + `tests/inbox-ui.test.mjs` (Needs You compact digest separating ordinary blocked vs. owner-required, priority/risk/effort/parallel-work cards, `verification_failed` open warning, `expired_parked` escalation, `proceeded_reversible` fallback metadata, duplicate-reply single-receipt view, external HTTPS `secureProviderUrl` link with zero secret inputs, keyboard navigation, Fixture preview + Live mode), (3) minimal nav wiring in `src/main.tsx` + scoped styles in `src/style.css`, and (4) optional loopback mocks `server/mock-memory.ts` & `server/mock-inbox.ts`. Stay strictly within Astra's file ownership boundary — do not touch `server/memory/*`, `server/inbox/*`, `server/store/*`, `server/runs/*`, `server/mcp/*`, `server/registry/*`, `server/index.ts`, `server/auth.ts`, `server/dam/*`, `contracts/*`, `src/model.ts`, `src/art.ts`, or `.env`. Run all checks in `docs/SPEC_ASTRA_MEMORY_INBOX.md` §3, capture `390px` and `1440px` fixture screenshots (`docs/astra-memory-inbox-screenshots/`), check off only `05` task `1.3` and `06` tasks `1.1`, `1.3`, and write `docs/astra-memory-inbox-delivery.md`.
