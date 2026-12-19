# Owner inbox v1 (`06 add-owner-inbox` — "Needs You")

Shared interface for parallel backend (Neon) and UI (Astra) development of Package `06`. [Types](inbox-v1.ts) and [deterministic fixtures](inbox-fixtures.ts) are frozen for v1.

## Producer (Neon — `server/inbox/`, `server/store/`)

Authenticated same-origin routes (loopback `Host`/`Origin` checks, `HttpOnly; SameSite=Strict` owner session, `Cache-Control: no-store`):

- `GET /api/v1/inbox` → `200` `OwnerInboxSnapshot` (`source: 'live'`).
- `POST /api/v1/inbox/:requestId/reply` → accepts `ReplyInboxRequest` (idempotent by `idempotencyKey`), records durable `InboxDecisionReceipt`, runs independent verification when required, and dispatches **exactly one** resume command only after verification passes.
- `POST /api/v1/inbox/:requestId/verify` → runs the independent verification check; on failure leaves status `verification_failed` (dependent work remains blocked).

## Safety & Expiry Invariants

1. **Never consent by timeout:** Unanswered `credential`, `production`, `spending`, `security`, and `irreversible` requests transition to `expired_parked` with `escalated: true` and keep dependent work blocked.
2. **Pre-authorized reversible assumptions only:** Only `riskCategory: 'reversible_assumption'` with a non-null `preAuthorizedReversibleFallback` may transition to `proceeded_reversible`, always recording `fallbackOwner` and `revisitAt`.
3. **Verified resume:** Marking a request complete never resumes work if the independent check fails (`status: 'verification_failed'`).
4. **Exactly-once resume:** Duplicate replies with the same `idempotencyKey` (or already-resolved request) return the existing receipt without issuing a second resume command.
5. **Credentials:** Never collect secrets in-app — always render `secureProviderUrl` (HTTPS only) linking directly to the provider's secure flow.
