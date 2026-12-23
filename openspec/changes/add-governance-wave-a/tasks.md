# Issue #1 Wave A implementation tasks

## 1. Contracts and OpenSpec

- [x] 1.1 contracts-architect — Define `contracts/governance-v1.ts`, `contracts/governance-fixtures.ts`, `contracts/GOVERNANCE-README.md`, and OpenSpec Wave A specs. Verify with `npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts` and `openspec validate --all --strict --no-interactive`.

## 2. Audit Ledger (`10 · add-audit-ledger`)

- [x] 2.1 ledger-store — Add SQLite migrations for `ledger_events`, `ledger_corrections`, `ledger_retention_policies`, `viewer_grants`, `evaluation_rubrics`, `agent_evaluations` (with inline `disputes_json`), and `evaluation_corrections`. Implement `GovernanceLedgerStore` with monotonic project sequences, SHA-256 `prev_hash`/`event_hash` chain, idempotency deduplication, secret/prompt/private-note redaction, tamper verification, append-only corrections, and 365-day tombstone retention sweep. Acceptance: unit tests verify chain validity, tampering detection, idempotent replay, redaction, and valid chain after tombstoning.
- [x] 2.2 subsystem-hooks — Wire dual-write hooks from all 7 subsystems (`registry`, `runs`, `memory`, `inbox`, `rooms`, `delivery`, `manager`) into `ledger_events` while keeping legacy `audit_events` and `activity_events` intact. Enforce fail-closed behavior for high-risk actions when ledger write fails. Acceptance: integration tests verify dual-write coverage, pinned versions, and high-risk abort on injected write failure.

## 3. Human Governance (`11 · add-human-governance`)

- [x] 3.1 governance-api — Implement `/api/v1/governance/*` endpoints, viewer grant issuance/hashing/revocation with strict cross-project isolation (403/404 with zero cross-project counts or inference), blind-submission masking, BUG-016 review-approval policy exposure, and zero-dependency Markdown (`text/markdown`), standalone HTML (`text/html`), and built-in PDF 1.4 (`application/pdf`) exporters. Every export, grant issue/revoke, control, and correction is audited in the ledger. Acceptance: API tests verify valid/revoked/cross-project viewer tokens, export MIME types and PDF header, audit receipts, and redaction.

## 4. Agent Evaluations (`12 · add-agent-evaluations`)

- [x] 4.1 evaluations-engine — Implement owner-only `/api/v1/evaluations/*` endpoints, default v1 `draft` rubrics for all 8 `RegistryRole` values (7-dimension 100-pt weights), owner Approve & Publish flow, deterministic scoring with `insufficient_evidence` withholding (unverified outcome or `<60%` evidence weight), `not_applicable` weight re-normalization (e.g., Bob unreported tokens), independent critical governance incident surfacing, disputes, and append-only attributed corrections. Ensure zero automatic permission grants, promotions, or personality/memory rewrites. Acceptance: unit/API tests cover all scoring branches, owner-only enforcement, and immutable originals.

## 5. Governance UI (`11`–`12`)

- [x] 5.1 governance-ui — Add one top-level `Governance` tab with 4 internal sub-tabs (`Timeline & Audit`, `Controls & Exports`, `Access & Retention`, `Evaluations & Rubrics`) backed by fixtures and live APIs. Display the full assignment story, hash verification status, tombstoned events, controls with scope/impact/verification, MD/HTML/PDF export buttons, retention settings, active/revoked viewer grants, BUG-016 policy summary, draft/published rubrics, `insufficient_evidence`, `not_applicable` exclusions, critical incidents independently of total score, and disputes/corrections. Acceptance: `npm run build` succeeds and UI checks verify all 4 sub-tabs in desktop and mobile viewports.

## 6. Verification and Wave B tracking

- [x] 6.1 verifier — Run `npm test`, `npm run typecheck:server`, `npm run build`, and `openspec validate --all --strict --no-interactive`. Track Wave B (`13`–`14`) and live provider verification separately from fixture/local tests.
