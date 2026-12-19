# Run control v2 (`04 add-run-control`)

Shared interface for parallel backend (Neon) and UI (Astra) development of Package `04`. [Types](run-control-v2.ts) and [deterministic fixtures](run-control-fixtures.ts) are frozen for v2; `contracts/office-v1.ts` and `contracts/registry-v1.ts` remain untouched.

## Producer (Neon — `server/runs/`, `server/mcp/`, `server/store/`)

Authenticated same-origin routes under `/api/v1/runs` (same loopback `Host`/`Origin` checks, `HttpOnly; SameSite=Strict` owner session, and `Cache-Control: no-store`):

- `GET /api/v1/runs` → `200` `RunControlSnapshot` (`schemaVersion: 2`, `source: 'live'`), or opaque `401`/`403`/`503`.
- `POST /api/v1/runs/dispatch` → accepts `DispatchRunRequest`, enforces project autonomy (`>= 1`) + isolation + hybrid budget + cross-project profile capacity atomically before creating a durable assignment + outbox record. Returns `200` `CommandReceipt` (`409` idempotency conflict, `422` policy/capacity/budget refusal).
- `POST /api/v1/runs/projects/:projectId/command` → accepts `ProjectControlCommandRequest` (`pause`, `resume`, `freeze`, `unfreeze`; requires `confirmed: true` for `freeze`). Returns `200` `CommandReceipt`.
- `POST /api/v1/runs/:runId/command` → accepts `RunCommandRequest` (`cancel`, `reconcile`; requires `confirmed: true` for `cancel`). Returns `200` `CommandReceipt`.
- Scoped per-agent MCP endpoint (`server/mcp/`) attached via `dam connection` accepting `McpHandoffPayload` verified against active `bindingId` + `leaseFencingToken` (never scrapes stdout).

## Safety & Supervision Invariants

1. **Fenced leases & crash reconciliation:** Every active execution carries a monotonic `leaseFencingToken` and expiring `leaseExpiresAt`. Stale worker writes with an older token are rejected. If a worker restarts after provider acceptance and before saving a receipt, the run transitions to `state: 'reconciling'` (`requiresReconciliation: true`) and never submits a duplicate.
2. **Truthful operator commands:**
   - `pause` stops new dispatches while keeping existing active runs visible and running.
   - `freeze` stops new dispatches and writes while reconciling in-flight work.
   - A timed-out `cancel` keeps the run in `cancel_requested` (`terminalConfirmedAt: null`) until the provider confirms the terminal state. Never infer cancellation from elapsed time.
3. **Hybrid dollar + token budgets:** Internal zero-cost models report `costMicros: 0` (`zeroCostModel: true`). Enforce both `spendUsd < spendCapUsd` and `tokensUsed < tokenCap` atomically before dispatch.
4. **Cross-project capacity & fair queuing:** Enforce `maxConcurrentRuns` per profile across all projects while reserving `reservedReviewPercent` for review tasks. When a profile is exhausted, its next assignment waits in `queued` while other eligible profiles continue.
5. **Capability gating:** When `capabilities.runControl === false` or a project is at `autonomyLevel: 0`, reject all dispatch/control mutations server-side (`422` / `403`).
6. **Zero secret/prompt leaks:** `taskLabel`, `lastToolSummary`, `handoffSummary`, and `activity[].summary` are sanitized summaries only. Never expose tokens, raw stdout transcripts, or raw prompts.

## Consumer (Astra — `src/runs/`)

- Validate incoming snapshots and receipts against `contracts/run-control-v2.ts` (reject `schemaVersion !== 2`, mismatched `source`, missing `blocker` where required, negative budget numbers).
- Develop and verify 100% offline against `contracts/run-control-fixtures.ts` (`runControlFixture`, `crashAfterSubmitFixture`, `pauseDuringWorkFixture`, `delayedCancelFixture`, `budgetExhaustedFixture`, `observerOnlyReadOnlyFixture`) and an optional mock route.
- Disable all controls when `capabilities.runControl === false` or `project.autonomyLevel === 0`. Require an explicit confirmation dialog for `freeze` and `cancel`.

## Quick Verification

```sh
npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts
node --experimental-strip-types --input-type=module -e "import * as f from './contracts/run-control-fixtures.ts'; console.log(Object.keys(f))"
```
