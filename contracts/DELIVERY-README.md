# Governed delivery v1 (`08 add-governed-delivery`)

Shared interface for parallel backend (Neon) and UI (Astra) development of Package `08`. [Types](delivery-v1.ts) and [deterministic fixtures](delivery-fixtures.ts) are frozen for v1.

## Producer (Neon — `server/delivery/`, `server/store/`)

Authenticated same-origin routes (`Cache-Control: no-store`, loopback `Host`/`Origin`, `HttpOnly; SameSite=Strict`):
- `GET /api/v1/delivery` → `200` `DeliverySnapshot` (`source: 'live'`)
- `POST /api/v1/delivery/traces` → create replay-safe parent trace & issue link (blocks impl until `specApproved === true`)
- `POST /api/v1/delivery/prs` → register spec / implementation / fast-path PR candidate
- `POST /api/v1/delivery/prs/:prId/verdicts` → record verdict & recompute `dam/peer-review` check
- `POST /api/v1/delivery/prs/:prId/queue-merge` → G3 reconciliation & merge-service queue (only trusted merge service may queue; blocks stale head/base/specDigest/policyVersion, ineligible votes, veto, failed CI, or unapproved spec)
- `POST /api/v1/delivery/traces/:changeId/archive` → exactly-once final archive commit (only after all required implementation PRs merge)
- `POST /api/v1/delivery/traces/:changeId/rollback` → record rollback receipt

## Safety Invariants
1. **Spec-first trace:** No implementation PR starts or queues while `specApproved === false`.
2. **Independent current evidence:** Two distinct eligible approvals required (one fast-path approval allowed only for `kind: 'fast_path'` non-functional low-risk changes). Contributors, aliases, shadow reviewers, and author delegates are ineligible (`eligible: false`).
3. **Revision binding:** Any change to `headSha`, `baseSha`, `specDigest`, or `policyVersion` invalidates prior approvals immediately.
4. **Multiple PRs & single archive:** Parent issue stays open until all implementation PRs merge and the single final archive commit lands (`archivedOnce: true`).
5. **Security veto:** Any unresolved `veto` blocks merge regardless of approval count.
