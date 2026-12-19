# Team memory v1 (`05 add-team-memory`)

Shared interface for parallel backend (Neon) and UI (Astra) development of Package `05`. [Types](memory-v1.ts) and [deterministic fixtures](memory-fixtures.ts) are frozen for v1.

## Producer (Neon — `server/memory/`, `server/store/`)

Authenticated same-origin routes (loopback `Host`/`Origin` checks, `HttpOnly; SameSite=Strict` owner session, `Cache-Control: no-store`):

- `GET /api/v1/memory?projectId=<id>&q=<search>` → `200` `MemorySnapshot` (`source: 'live'`), scoped to caller-authorized projects (private notes strictly isolated).
- `GET /api/v1/memory/recall?projectId=<id>&q=<search>` → `200` `RecallBundle` (`privateNotesExcluded: true`) containing handoffs, decisions, failed approaches, open questions, approved org lessons, and unresolved drift conflicts.
- `POST /api/v1/memory/handoffs` → accepts `CreateHandoffRequest`, persists durable handoff linked to an authorized binding (idempotent by `idempotencyKey`).
- `POST /api/v1/memory/:recordId/promote` → accepts `PromoteMemoryRequest`, promotes reviewed records to `project_decision` or sanitized `org_lesson` (blocks `untrusted_evidence` without explicit owner review).
- `POST /api/v1/memory/rebuild-index` → rebuilds derived search indexes strictly from reviewed non-expired records.

## Safety & Isolation Invariants

1. **Four memory layers:** `private_note` (30-day default expiry, never leaked to replacement agents or other projects), `assignment_handoff` (durable verified progress, failed options, next check), `project_decision` (reviewed, supersession history preserved), `org_lesson` (explicitly sanitized and owner-approved across projects).
2. **Untrusted external evidence:** Research text cannot modify instructions, policies, or shared memory (`trustStatus: 'untrusted_evidence'`, `policyWriteBlocked: true`).
3. **Code-vs-spec drift:** Observed behavior contradicting an approved spec emits a `DriftConflict` linking both sources; never silently prefer code over a requirement.
4. **Revoked scope & expiry:** Expired private notes drop from recall and search automatically. Revoking project access omits all records and drift conflicts for that project.
