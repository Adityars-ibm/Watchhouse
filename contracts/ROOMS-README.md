# Design rooms v1 (`07 add-design-rooms`)

Shared interface for parallel backend (Neon) and UI (Astra) development of Package `07`. [Types](rooms-v1.ts) and [deterministic fixtures](rooms-fixtures.ts) are frozen for v1.

## Producer (Neon — `server/rooms/`, `server/store/`)

Authenticated same-origin routes (loopback `Host`/`Origin` checks, `HttpOnly; SameSite=Strict` owner session, `Cache-Control: no-store`):

- `GET /api/v1/rooms?projectId=<id>` → `200` `DesignRoomsSnapshot` (`source: 'live'`).
- `POST /api/v1/rooms` → creates room agenda (`CreateRoomRequest`, idempotent by `idempotencyKey`).
- `POST /api/v1/rooms/:roomId/positions` → submits round 1 (blind) or round 2 (rebuttal) position (`SubmitPositionRequest`).
- `POST /api/v1/rooms/:roomId/reveal` → reveals round 1 once all required roles have submitted (or owner forces reveal after deadline with missing roles marked absent — never counted as agreement).
- `POST /api/v1/rooms/:roomId/decision` → records meeting decision (`RecordDecisionRequest`).
- `POST /api/v1/rooms/:roomId/demo-feedback` → records structured demo feedback (`SubmitDemoFeedbackRequest`).

## Safety & Protocol Invariants

1. **Blind round 1:** Unrevealed positions MUST NEVER appear in `GET /api/v1/rooms` (`revealedPositions: []` while `phase === 'blind_round_1'`), activity streams, or peer queries. Only `submissionStatuses` (`submitted: true/false`) are exposed before reveal.
2. **Missing roles & veto:** A missing vote never becomes agreement. An unresolved `veto` blocks `outcome: 'accept'` (`422`).
3. **Two-round limit & deadlock:** If round 2 ends without an eligible decision (or with an unresolved veto), transition to `phase: 'deadlocked_escalated'`, escalate to the owner (creating an inbox request when wired), and keep the affected transition blocked.
4. **Deduplicated planning issue intent:** Only `kind: 'planning'` with `outcome: 'accept'` creates an `IssueIntentRecord` (`status: 'queued_for_08'`, GitHub write deferred to `08`). Duplicate acceptance creates zero extra intents (unique key on `decisionId`).
5. **Demo scope change:** `demoFeedback` with `kind: 'scope_change'` sets `implementationPausedForSpec: true`, `specAmendmentRequested: true`, and `requiresReDemo: true` without clearing prior history.
6. **No PR vote conversion:** Every decision carries `prVoteAuthority: false`. Meeting feedback can never count as a PR approval vote.
