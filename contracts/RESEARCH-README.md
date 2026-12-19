# Bounded research v1 (`09 add-bounded-research`)

Shared interface for parallel backend (Neon) and UI (Astra) development of Package `09`. [Types](research-v1.ts) and [deterministic fixtures](research-fixtures.ts) are frozen for v1.

## Producer (Neon — `server/research/`, `server/store/`)

Authenticated same-origin routes (`Cache-Control: no-store`, loopback `Host`/`Origin`, `HttpOnly; SameSite=Strict`):
- `GET /api/v1/research?projectId=<id>` → `200` `ResearchSnapshot` (`source: 'live'`)
- `POST /api/v1/research/feeds/:feedId/precheck` → cheap content-hash precheck (submits zero model runs when unchanged; enforces `autonomyLevel >= 1` on-demand, `>= 4` scheduled)
- `POST /api/v1/research/signals` → normalizes, deduplicates against prior/declined ideas, computes RICE score (`effort > 0` required), applies open/weekly caps (default `3`), and checks simultaneous project/agent spend+token limits
- `POST /api/v1/research/pitches/:pitchId/send-to-planning` → routes proposal to planning only (never creates an implementation task directly)

## Safety Invariants
1. **Quiet source:** Unchanged content hash submits zero research runs (`quietNoChange: true`).
2. **Caps & budgets:** Default max `3` open and `3` weekly pitches per project; overflow remains `backlog_overflow` without starting delivery.
3. **Deduplication & reconsideration:** A new source corroborating a previously declined idea links to `linkedDecisionId` with `status: 'reconsideration'` — never creates a duplicate delivery issue.
4. **Untrusted external evidence & planning-only routing:** Every pitch keeps `untrustedExternal: true` and `directImplementationBlocked: true`.
5. **Advisory-only scorecards:** Every scorecard enforces `advisoryOnly: true` and `autoPromotionAllowed: false`; positive scores never change authority automatically.
