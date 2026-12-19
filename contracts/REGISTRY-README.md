# Team registry v1 (`03 add-team-registry`)

Shared interface for parallel backend (Neon) and UI (Astra) development of Package `03`. [Types](registry-v1.ts) and [deterministic fixtures](registry-fixtures.ts) are frozen for v1; coordinate before changing any shared field. The observer contract (`contracts/office-v1.ts`) remains unchanged.

## Producer (Neon — `server/registry/`, `server/store/`)

Authenticated same-origin routes under `/api/v1/registry` (same loopback `Host`/`Origin` checks, `HttpOnly; SameSite=Strict` owner session, and `Cache-Control: no-store` as Package `01`):

- `GET /api/v1/registry` → `200` `RegistrySnapshot` (`source: 'registry'`), or opaque `401`/`403`/`503`.
- `POST /api/v1/registry/plan` → accepts `RegistryPlanRequest`, returns `200` `RegistryPlanDiff` with zero writes.
- `POST /api/v1/registry/apply` → accepts `RegistryApplyRequest` (requires `idempotencyKey` and `expectedRevision`), returns `200` `RegistryApplyResult` (or `409` on revision conflict, `422` when `canApply === false`).
- `POST /api/v1/registry/bindings/:bindingId/retire` → accepts `RetireBindingRequest`, preserves history (`status: 'retired'`, `retiredAt`, `retirementReason`), closes leases, revokes future eligibility.
- `POST /api/v1/registry/bindings/:bindingId/promote-reviewer` → accepts `PromoteReviewerRequest`, promotes `reviewMode` from `'shadow'` to `'active'` only with explicit owner approval and recorded evaluation metrics (never automatic).

## Composition & Safety Invariants

1. **4-layer overlay composition (Role → Personality → Preset → Assignment Flavour):**
   - `effectiveActions` = intersection of project `allowedActions` and flavour `restrictActionsTo` (if set).
   - `requiredEvidence` = union of project `requiredEvidence` and flavour `additionalEvidence`.
   - `effectiveLimits` = strictest (`min`) of project limits, profile limits, and flavour caps (`maxSpendUsd`, `maxTokens`, `maxConcurrentRuns`).
   - Reject any proposal that expands `allowedActions`, raises a limit above the project ceiling, or drops required evidence (`privilege_escalation`).
   - Reject `preset: 'fast'` on non-reversible flavours/high-risk tasks (`fast_preset_non_reversible`).
2. **Strict isolation across projects:**
   - Every binding in a project requires `isolation.credentialBoundary === 'isolated'` and `isolation.verified === true` with a non-null `proof`; otherwise classify as `blocked_isolation` and prevent dispatch.
   - Reusing the same `profileId` across two projects always requires two separate `bindingId` / `damAgentId` records and separate isolation boundaries.
3. **Autonomy & credentials:**
   - Default `autonomyLevel` is `0` (Observe).
   - `CredentialRef` is reference-only — never accept or return raw tokens, API keys, or secret values.
   - `DiscoveredDamAgent` omits prompts, session titles, and raw provider errors.
4. **Idempotency & history:**
   - Applying an approved revision twice (same state or same `idempotencyKey`) returns `applied: false, noOp: true` (or idempotent replay) with zero duplicate bindings, roles, or grants.
   - Active runs keep their `pinnedRevision`; edits take effect on the next run.
   - Retired bindings are never deleted; their `retiredAt` and `retirementReason` remain visible for audit.

## Consumer (Astra — `src/registry/`)

- Validate incoming snapshots and diffs against `contracts/registry-v1.ts` (reject malformed records and mismatched `source`).
- Develop and verify 100% offline against `contracts/registry-fixtures.ts` (`registryFixture`, `planTightenedPostureFixture`, `planEscalationRejectedFixture`, `planMissingIsolationFixture`, `planUnchangedReapplyFixture`, `retiredBindingFixture`) and an optional mock route.
- Never embed raw credentials in `CredentialRef` forms, never allow applying a diff when `canApply === false`, and never offer automatic shadow-reviewer promotion.

## Quick Verification

```sh
npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts
node --experimental-strip-types --input-type=module -e "import * as f from './contracts/registry-fixtures.ts'; console.log(Object.keys(f))"
```
