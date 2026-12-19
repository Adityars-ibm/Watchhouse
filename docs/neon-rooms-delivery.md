# Neon Design Rooms Delivery (`07 add-design-rooms`)

Backend implementation for Package `07 add-design-rooms` (tasks `1.2`, `1.3`, `1.5`) adhering to the frozen [rooms v1 contract](../contracts/rooms-v1.ts) and [protocol README](../contracts/ROOMS-README.md).

## Files Added / Modified

- `server/store/migrations.ts` — appended migration `4` (`004_design_rooms`) creating `design_rooms`, `room_positions`, `room_demo_feedback`, `room_decisions` (with `CHECK (pr_vote_authority = 0)`), `room_issue_intents` (with `UNIQUE (decision_id)` and `CHECK (status = 'queued_for_08')`), and `room_idempotency_keys`.
- `server/store/rooms-store.ts` — SQLite store with metadata-only position queries (`listPositionMetadata`, `getPositionByParticipant`) for blind round-1 safety and deterministic `rowid` tie-breaking.
- `server/rooms/validation.ts` — request validation and opaque error classes (`400`, `403`, `404`, `409`, `422`), enforcing two-round limits, non-empty `summary`/`rationale`, safe evidence URI schemes, and rejecting `prVoteAuthority: true`.
- `server/rooms/service.ts` — protocol logic for blind round 1, deadline-gated reveal with missing roles kept `submitted: false`, round-2 rebuttal and challenger tracking, unresolved veto blocking `accept`, deadlock escalation creating a deduplicated `OwnerInboxRequest` when `inboxStore` is wired, deduplicated planning `IssueIntentRecord` (`queued_for_08`), and append-only demo `scope_change` reopening the spec gate.
- `server/index.ts` — added optional `rooms?: RoomsService`, authenticated same-origin `/api/v1/rooms*` routes (`Cache-Control: no-store`, opaque errors, optional empty body on `/reveal`), and wired `roomsStore`/`rooms` into `main()` sharing the SQLite DB and `memoryInboxStore`. All `01`–`06` routes remain unchanged.
- `package.json` — added `server/rooms/*.ts` to `typecheck:server`.
- `tests/rooms-server.test.mjs` — integration tests covering all protocol and HTTP security invariants.

## HTTP Routes

| Method & Path | Purpose |
| --- | --- |
| `GET /api/v1/rooms[?projectId=]` | Returns `DesignRoomsSnapshot` (`source: 'live'`). `revealedPositions` is strictly `[]` during `blind_round_1`. |
| `POST /api/v1/rooms` | Creates a room agenda (`idempotencyKey` deduplicated). |
| `POST /api/v1/rooms/:roomId/positions` | Submits round-1 (blind) or round-2 (rebuttal) position. Completing round 2 with an unresolved veto transitions to `deadlocked_escalated` and creates an owner inbox request. |
| `POST /api/v1/rooms/:roomId/reveal` | Reveals round 1 once all `requiredRoles` submitted, or after deadline with `forceAfterDeadline` (missing roles remain `submitted: false`). Accepts empty body. |
| `POST /api/v1/rooms/:roomId/decision` | Records decision (`prVoteAuthority: false`), blocks `accept` with `422` on unresolved veto, supports explicit deadlock escalation (`escalateDeadlock: true` / `deadlock: true` / `outcome: 'deadlock'`), and deduplicates planning `accept` issue intents (`noOp: true`). |
| `POST /api/v1/rooms/:roomId/demo-feedback` | Appends structured feedback on `demo` rooms. `kind: 'scope_change'` sets `reopensSpecGate`, `implementationPausedForSpec`, `specAmendmentRequested`, and `requiresReDemo` without clearing prior history. |

## Protocol Invariants Verified

1. **Blind round 1:** `GET /api/v1/rooms` and `POST /positions` return `revealedPositions: []` and only `{ participantId, role, submitted, submittedAt, isChallenger }` while `phase === 'blind_round_1'`.
2. **Missing roles & veto:** Early reveal with missing roles fails (`422`) even with `forceAfterDeadline: true`. Post-deadline reveal keeps missing roles `submitted: false`. Unresolved `veto` blocks `accept` (`422`); withdrawing veto in round 2 allows `accept`.
3. **Two-round limit & deadlock:** Round `> 2` fails (`422`). Completing round 2 with an unresolved veto or recording explicit deadlock transitions to `deadlocked_escalated`, creates a deduplicated `inbox_requests` row (`preAuthorizedReversibleFallback: null`), and keeps `accept` blocked (`422`).
4. **Deduplicated planning issue intent:** Only `kind: 'planning'` + `outcome: 'accept'` emits `IssueIntentRecord` (`status: 'queued_for_08'`). Repeated acceptance delivery (same or new `idempotencyKey`) returns the existing intent with `noOp: true`.
5. **Demo scope change:** Preserves all prior positions and feedback while setting spec-gate pause/re-demo flags. Non-demo rooms reject demo feedback (`422`).
6. **No PR vote authority:** Every decision persists `prVoteAuthority: false` with a DB `CHECK (pr_vote_authority = 0)` constraint; payloads claiming `prVoteAuthority: true` are rejected (`422`).

## Verification Results

- `npm run typecheck:server` — passed (exit code `0`).
- `node --experimental-strip-types --test tests/rooms-server.test.mjs` — passed (`6/6` tests, `0` failures, `219.6ms`).

Note: Full `npm test` was intentionally skipped per task instructions to avoid racing with sibling UI edits. GitHub issue creation for `queued_for_08` intents remains deferred to Package `08`.


## Task 2.1 Joint Acceptance & Live Pairing Evidence (Milestone D Sign-Off)

Executed `2026-12-19` pairing the **Design Rooms** Live UI (`src/rooms/*`) via Vite proxy (`http://127.0.0.1:5175/`) with Neon's live server (`127.0.0.1:8788`, temporary SQLite DB `/tmp/watchhouse-07-pair.sqlite`, temporary bindings `/tmp/watchhouse-07-bindings.local.json` binding only `Dammy` `agent-4ef462ff77ae1639` — all deleted after completion).

| Scenario (`specs/design-rooms/spec.md`) | Evidence (Unit + Live Pairing) |
| --- | --- |
| Blind first round | `tests/rooms-server.test.mjs`, `tests/rooms-ui.test.mjs` + live pairing: after first position submitted (`SECRET_BLIND_TEXT_DO_NOT_LEAK`), `GET /api/v1/rooms` returned `revealedPositions: []`, zero leaked text (`blindLeakedText: false`), and Live UI displayed `Blind round active — responses hidden until reveal · Transcript sealed`. |
| Deadlock & unresolved veto | `tests/rooms-server.test.mjs` + live pairing: `accept` blocked by unresolved veto (`422`); after round-2 veto, deadlock transition returned `200`, `phase: 'deadlocked_escalated'`, created owner inbox request `req-deadlock-room-architecture-f0332195`, and Live UI rendered deadlock banner + inbox reference. |
| Duplicate acceptance | `tests/rooms-server.test.mjs`, `tests/rooms-ui.test.mjs` + live pairing: repeated planning acceptance returned `200` (`d2NoOp: true`), exactly `1` `IssueIntentRecord` (`status: 'queued_for_08'`), and `prVoteAuthority: false`. Live UI rendered `Zero PR vote authority` and `queued_for_08`. |
| New requirement (demo scope change) | `tests/rooms-server.test.mjs`, `tests/rooms-ui.test.mjs` + live pairing: `scope_change` feedback returned `200`, set `implementationPausedForSpec: true`, `specAmendmentRequested: true`, `requiresReDemo: true`, preserved all prior positions & feedback, and Live UI rendered the paused banner with full history intact. |

- **UI checks:** Zero horizontal overflow at `1440×950` across all rooms, zero console errors.
- **Note:** GitHub issue writes remain intentionally stubbed as `queued_for_08` pending Package `08 add-governed-delivery`.
