# Governance & Evaluations v1 (Issue #1 Wave A)

Shared contract for parallel implementation of:
- `10 · add-audit-ledger`
- `11 · add-human-governance`
- `12 · add-agent-evaluations`

(`13`–`14` are deferred to Wave B.)

Files:
- Types & store interface: [governance-v1.ts](governance-v1.ts)
- Deterministic fixtures: [governance-fixtures.ts](governance-fixtures.ts)

## Security & Authentication Boundary

All routes require loopback `Host`/`Origin`, `Cache-Control: no-store`, and either:
1. An authenticated **owner** session (`HttpOnly; SameSite=Strict`), OR
2. For explicitly scoped read/export endpoints only, a valid active **project-scoped viewer grant token** (`Authorization: Bearer <token>` or `X-Watchhouse-Viewer-Token`), validated against its SHA-256 hash in `viewer_grants`.

Enforcement rules:
- Viewer grants are strictly read-only and bound to ONE `projectId`.
- Unauthorized, expired, revoked, or cross-project viewer tokens receive `403` (or `404` for scoped item lookup) with **zero cross-project counts or inference**.
- Agent evaluations and rubrics (`/api/v1/evaluations/*`) are **owner-only** in Wave A (agents and viewer grants cannot read them).
- Secrets, raw prompts, private reasoning, and private notes are ALWAYS stripped/redacted before entering SQLite, responses, or exports.
- Blind submissions remain masked until reveal (`blindMasked: true`).

## REST API Routes

### Audit Ledger & Human Governance (`/api/v1/governance`)

| Method | Path | Auth | Scope / Purpose |
|---|---|---|---|
| `GET` | `/api/v1/governance/timeline?projectId=...&search=...&source=...&eventType=...&result=...&correlationId=...&highRiskOnly=...&includeTombstoned=...&from=...&to=...&afterSequence=...&limit=...` | Owner or Viewer | `timeline:read` — Searchable plain-language timeline with attached corrections and blind masking |
| `GET` | `/api/v1/governance/events?projectId=...` | Owner or Viewer | `audit:read` — Raw `LedgerEvent[]` list ordered by monotonic `sequence` |
| `POST` | `/api/v1/governance/events` | Owner (or internal service) | Append a ledger event (`LedgerEventAppendInput`); high-risk writes fail closed |
| `POST` | `/api/v1/governance/events/:id/corrections` | Owner | Append an attributed `LedgerCorrection` referencing `:id` without modifying the original event |
| `GET` | `/api/v1/governance/verify?projectId=...` | Owner or Viewer | `audit:read` — Recompute SHA-256 `prev_hash` / `event_hash` chain and return `LedgerChainVerification` |
| `GET` | `/api/v1/governance/controls?projectId=...` | Owner or Viewer | `controls:read` — List governance controls (approval, freeze, unfreeze, revoke, rollback, pause, resume) with scope, impact, verification status |
| `POST` | `/api/v1/governance/controls` | Owner | Execute/record a governance control action (`GovernanceControlRequest`) and audit in ledger |
| `GET` | `/api/v1/governance/export?projectId=...&format=md\|html\|pdf` | Owner or Viewer | `export:read` — Zero-dependency export: `text/markdown`, standalone `text/html`, or built-in PDF 1.4 `application/pdf`; **every export is audited in the ledger** |
| `GET` | `/api/v1/governance/retention?projectId=...` | Owner | Read per-project retention policy (default `365` days) |
| `PUT` | `/api/v1/governance/retention` | Owner | Update per-project retention days or trigger sweep (`{ projectId, retentionDays, runSweep? }`) — expiry redacts payloads into tombstones while preserving chain metadata |
| `GET` | `/api/v1/governance/grants?projectId=...` | Owner | List `ViewerGrant[]` (never returns plaintext tokens or hashes) |
| `POST` | `/api/v1/governance/grants` | Owner | Issue hashed project-scoped token (`ViewerGrantIssueResponse` returns plaintext `token` once); audited in ledger |
| `POST` | `/api/v1/governance/grants/:id/revoke` | Owner | Revoke viewer grant immediately (`ViewerGrantRevokeRequest`); audited in ledger |

### Agent Evaluations & Rubrics (`/api/v1/evaluations`, Owner-Only in Wave A)

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/evaluations/rubrics?projectId=...` | Owner only | List role rubrics across all 8 `RegistryRole` values (`draft`, `published`, `superseded`) |
| `POST` | `/api/v1/evaluations/rubrics/:id/publish` | Owner only | Approve & Publish draft rubric (`EvaluationRubricPublishRequest`); audited in ledger |
| `GET` | `/api/v1/evaluations?projectId=...` | Owner only | List `EvaluationRecord[]` with dimension scores, `insufficient_evidence` withholdings, `not_applicable` re-normalizations, critical incidents, disputes, and corrections |
| `POST` | `/api/v1/evaluations/:id/disputes` | Owner only | Record dispute against evaluation (`EvaluationDisputeCreateRequest`); audited in ledger |
| `POST` | `/api/v1/evaluations/:id/corrections` | Owner only | Append attributed correction (`EvaluationCorrectionCreateRequest`) preserving original evaluation; audited in ledger |

## Store Interface (`GovernanceLedgerStore`)

Exported from [governance-v1.ts](governance-v1.ts) for parallel backend workers:
- `server/store/ledger-store.ts` implements `GovernanceLedgerStore` over SQLite (`ledger_events`, `ledger_corrections`, `ledger_retention_policies`).
- Legacy `audit_events` and `activity_events` tables remain intact; all 7 subsystems (`registry`, `runs`, `memory`, `inbox`, `rooms`, `delivery`, `manager`) dual-write into `ledger_events`.
- High-risk writes (`highRisk: true`) MUST fail closed if `appendEvent` throws.

## UI Navigation

One new top-level `Governance` tab with 4 internal sub-tabs (`GovernanceSubTab`):
1. `Timeline & Audit` (`timeline`)
2. `Controls & Exports` (`controls`)
3. `Access & Retention` (`access`)
4. `Evaluations & Rubrics` (`evaluations`)

## Locked Invariants

1. **Hash chain & tombstones:** Retention expiry sets `payload: null` and `isTombstoned: true` while keeping `sequence`, `prevHash`, `eventHash`, and structural metadata intact so `verifyChain()` still returns `valid: true`.
2. **Append-only corrections:** Corrections never mutate `ledger_events` or original evaluation scores.
3. **Review-approval policy (BUG-016):** `fast_path` (`requiredApprovals: 1`) is strictly for non-functional low-risk changes; functional and spec PRs require `requiredApprovals: 2`, and any active non-author independent role may satisfy the 2nd approval.
4. **Default evaluation weights (100 pts):** `task_success` 25, `quality` 20, `learning_and_memory` 15, `decision_quality` 10, `collaboration` 10, `efficiency` 10, `governance` 10.
5. **Score withholding & re-normalization:** Withhold total score as `insufficient_evidence` if outcome is unverified OR `<60%` of rubric weight has evidence. Mark unreported/inapplicable metrics as `not_applicable` and re-normalize applicable weights with exclusions shown explicitly.
6. **No automatic consequences:** `autoPermissionGrant: false`, `autoReviewerPromotion: false`, `autoPersonalityRewrite: false`. Critical governance incidents always remain visible independently of total score.

## Verification

```sh
npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts
openspec validate --all --strict --no-interactive
```
