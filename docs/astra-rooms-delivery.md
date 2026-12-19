# Design Rooms UI Delivery (`07 add-design-rooms` · Tasks `1.1`, `1.4`)

Delivered by the **Design Rooms UI Builder** against frozen contract [`contracts/rooms-v1.ts`](../contracts/rooms-v1.ts) and [`contracts/rooms-fixtures.ts`](../contracts/rooms-fixtures.ts).

## Files Changed / Added

| File | Purpose |
| --- | --- |
| [`src/rooms/validation.ts`](../src/rooms/validation.ts) | Pure runtime validator & helpers (explicit `.ts` imports, no DOM/`fetch`/`Date.now()`). Validates `schemaVersion === 1`, matching `source`, unique IDs, empty `revealedPositions`/null `decision`/empty `issueIntents` during `blind_round_1`, null `decision` during `deadlocked_escalated`, `prVoteAuthority === false`, `submitted === (submittedAt !== null)`, planning-accept-only deduplicated `queued_for_08` issue intents, and `https:`-only `EvidenceLink.uri`. |
| [`src/rooms/preview.ts`](../src/rooms/preview.ts) | Exposes all 5 deterministic fixtures (`roomsFixture`, `blindRoundOneFixture`, `deadlockEscalationFixture`, `duplicateAcceptanceFixture`, `demoScopeChangeFixture`) validated via `validateDesignRoomsSnapshot(snap, 'fixture')`. |
| [`src/rooms/client.ts`](../src/rooms/client.ts) | Typed same-origin client for `/api/v1/rooms*` and `/api/v1/auth/session` with `credentials: 'same-origin'`, `cache: 'no-store'`, `redirect: 'error'`, 10s timeout, and zero silent fixture fallback. |
| [`src/rooms/Rooms.tsx`](../src/rooms/Rooms.tsx) | Accessible Watchhouse Design Rooms panel covering all 4 meeting kinds (`planning`, `architecture`, `demo`, `retrospective`), Fixture preview vs Live rooms switcher, in-memory `Owner session required` secret prompt on `401`, Blind Round 1 seal, revealed transcript grouped by Round 1 / Round 2 rebuttal, challenger/stance/severity badges, deadlock escalation banner (`escalatedInboxRequestId`), decision card with explicit **Meeting decision · Zero PR vote authority** badge (`prVoteAuthority: false`), deduplicated `queued_for_08` issue intents, and demo defects / scope-change pause banner preserving full prior history. |
| [`src/main.tsx`](../src/main.tsx) | Added `Rooms` button in `panelEntries` and `'rooms'` view switch matching `Registry`/`Runs`/`Memory`/`Inbox`. |
| [`src/style.css`](../src/style.css) | Scoped `.rooms-*` dark theme styles responsive at `390px` and `1440px` with `prefers-reduced-motion: reduce`, plus wrapping `.panel-entries` on `<= 740px` so all 5 Office nav buttons fit without overflow. |
| [`tests/rooms-ui.test.mjs`](../tests/rooms-ui.test.mjs) | 13 unit tests covering all 5 fixtures, malformed/negative snapshot invariants, blind-round defense-in-depth, `prVoteAuthority`, `https:`-only URIs, deduplicated intents, demo scope-change history preservation, filters, and mocked client behavior. |
| `docs/astra-rooms-screenshots/*` | 7 reduced-motion full-page CDP screenshots verified overflow-free (`scrollWidth <= innerWidth`) with zero console/page/HTTP errors. |

## Verification Results

### 1. Unit Tests & Build
- `node --experimental-strip-types --test tests/rooms-ui.test.mjs` — **13/13 passed**
- `npm run build` (`tsc --noEmit && vite build`) — **passed** (0 TypeScript errors, 1778 modules transformed)

### 2. Visual & Responsive Audit (Vite `http://127.0.0.1:5174` + Headless Chrome CDP `9224`, `prefers-reduced-motion: reduce`)

| Screenshot | Fixture | Viewport | `scrollWidth / innerWidth` | Overflow-free |
| --- | --- | --- | --- | --- |
| [`rooms-1440.png`](astra-rooms-screenshots/rooms-1440.png) | `roomsFixture` (`All rooms`) | `1440×2265` | `1440 / 1440` | Yes |
| [`rooms-390.png`](astra-rooms-screenshots/rooms-390.png) | `roomsFixture` (`All rooms`) | `390×3633` | `390 / 390` | Yes |
| [`rooms-blind-1440.png`](astra-rooms-screenshots/rooms-blind-1440.png) | `blindRoundOneFixture` | `1440×1115` | `1440 / 1440` | Yes |
| [`rooms-blind-390.png`](astra-rooms-screenshots/rooms-blind-390.png) | `blindRoundOneFixture` | `390×1857` | `390 / 390` | Yes |
| [`rooms-demo-scope-1440.png`](astra-rooms-screenshots/rooms-demo-scope-1440.png) | `demoScopeChangeFixture` | `1440×1633` | `1440 / 1440` | Yes |
| [`rooms-demo-scope-390.png`](astra-rooms-screenshots/rooms-demo-scope-390.png) | `demoScopeChangeFixture` | `390×2492` | `390 / 390` | Yes |
| [`rooms-deadlock-1440.png`](astra-rooms-screenshots/rooms-deadlock-1440.png) | `deadlockEscalationFixture` | `1440×1478` | `1440 / 1440` | Yes |

- Office header regression check (after adding 5th `Rooms` button): `1440 / 1440` and `390 / 390` — **overflow-free**.
- Runtime diagnostics: `consoleErrors: []`, `pageErrors: []`, `httpErrors: []`.
- Cleanup: stopped Vite (`5174`) and Chrome (`9224`) daemons and removed `/tmp/watchhouse-cdp-rooms`.

### Fix Applied During Visual Audit
- Replaced `<header className="rooms-detail-head">` with `<div className="rooms-detail-head">` after visual inspection caught the global `header { height: 72px; }` rule clipping the room detail header at `1440px`.
- Scoped `.rooms-controls select` (`width: auto; flex: none;`) and `.rooms-intents-group > .rooms-line > h4` so the project filter sits inline with `Reset preview` and issue intent titles stay in sentence case.

## Ownership & Scope Compliance
No files outside assigned UI ownership were modified (`server/*`, `contracts/*`, `docs/neon-*`, `openspec/changes/add-design-rooms/tasks.md`, `src/model.ts`, `src/art.ts`, `.env`, and `package.json` untouched).
