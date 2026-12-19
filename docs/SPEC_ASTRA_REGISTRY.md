# Watchhouse · Astra Specification for Package `03` (`add-team-registry`)

**Owner:** Astra  
**Scope:** Package `03` task `1.3` ([add-team-registry/tasks.md](../openspec/changes/add-team-registry/tasks.md)) + optional Milestone A live-auth UX polish  
**Shared Contract:** [REGISTRY-README.md](../contracts/REGISTRY-README.md) · [registry-v1.ts](../contracts/registry-v1.ts) · [registry-fixtures.ts](../contracts/registry-fixtures.ts)  
**Prerequisite Status:** Milestone A (`01` + `02`) is complete and verified live.

---

## 1. Mission & Ownership Boundary

Astra builds the offline-testable Registry Editor & Diff Comparison UI against the frozen `contracts/registry-v1.ts` contract and synthetic fixtures, in parallel with Neon building the SQLite store + registry policy engine (`server/store/`, `server/registry/`).

| Owner | Paths Owned | Notes |
| --- | --- | --- |
| **Astra** | `src/registry/*`, `tests/registry-ui*.test.mjs`, `server/mock-registry.ts`, `docs/astra-registry-delivery.md`, minimal nav/entry wiring in `src/main.tsx` + scoped styles in `src/style.css` | Offline UI, pure validation/diff helpers, fixture mock |
| **Neon (do not edit)** | `server/store/*`, `server/registry/*`, `server/index.ts`, `server/auth.ts`, `server/dam/*`, `tests/registry-server*.test.mjs`, `package.json` server scripts/deps | SQLite, migrations, policy engine, idempotency, real routes |
| **Frozen shared** | `contracts/office-v1.ts`, `contracts/fixtures.ts`, `contracts/README.md`, `contracts/registry-v1.ts`, `contracts/registry-fixtures.ts`, `contracts/REGISTRY-README.md` | Coordinate before changing |
| **Keep stable** | `src/model.ts`, `src/art.ts`, `src/office/*`, `tests/model.test.mjs`, `tests/office*.test.mjs`, `.env` | Do not regress Milestone A |

**Hard prohibitions for Astra:**
- Never spawn `dam` CLI or read `.env` / credentials.
- Never allow raw secret values in `CredentialRef` inputs (reference strings only).
- Never enable **Apply** when `plan.canApply === false` or when `violations.length > 0`.
- Never write registry live data to `localStorage` (`watchhouse:v1` / `damtown:v1` remain Simulation-only).

---

## 2. UI Requirements (`03` task `1.3`)

1. **Source / Mode Isolation:**
   - Provide a **Registry** panel/view with explicit **Fixture preview** (offline default using `contracts/registry-fixtures.ts`) and **Live registry** mode (hitting `/api/v1/registry`, `/plan`, `/apply`, `/retire`, `/promote-reviewer` via injected client transport).
   - Never fall back silently to fixtures if live registry requests fail or return `401`/`403`.
2. **Project & Profile Editors:**
   - List and edit projects (`autonomyLevel` defaulting to `0`, `riskTier`, `limits`, reference-only `credentialRefs`).
   - List and edit shared profiles (`defaultRole`, 4-layer persona: `personality` voice/values/workingStyle/reviewLens/escalationCues, `preset` selector including `fast` warning for non-reversible tasks, versioned `skills` with example/regression-test badges, `maxConcurrentRuns`, `reservedReviewPercent`).
3. **Discovered DAM Agent Picker & Binding Editor:**
   - Render `discoveredAgents` (`displayLabel`, `damAgentId`, `alreadyBoundToProjectId`, `disabled`/`overBudget` badges — never prompts/tokens).
   - Create/edit project bindings: select discovered agent, project, profile, role, assignment flavour (`additionalEvidence`, `restrictActionsTo`, stricter caps), `reviewMode` (`shadow` vs `active`), and `isolation` attestation (`boundaryId`, `workspaceType`, `credentialBoundary`, `proof`, `verified`).
   - Explicitly surface `status: 'blocked_isolation'` and `status: 'retired'` (showing `retiredAt` and `retirementReason` read-only in a preserved history section).
4. **Effective Policy Preview (4-Layer Result):**
   - Display each binding's `EffectivePolicyPreview`: pinned versions (`profileRevision`, `personalityVersion`, `preset`, `flavourVersion`, `skillVersions`), intersected `effectiveActions`, unioned `requiredEvidence`, strictest `effectiveLimits`, and `renderedSummary`.
   - Clearly contrast `Atlas` (`Ada` with `payments` evidence) vs. `Beacon` (`Ada` standard) so the owner can verify isolation at a glance.
5. **Dry-Run Plan, Drift Diff & Violations:**
   - Render `RegistryPlanDiff` items color-and-text-coded by `classification` (`create`, `update`, `unchanged`, `drift`, `missing_access`, `retire`, `blocked_isolation`, `rejected_escalation`).
   - Support switching fixture scenarios directly: `registryFixture`, `planTightenedPostureFixture`, `planEscalationRejectedFixture`, `planMissingIsolationFixture`, `planUnchangedReapplyFixture`, `retiredBindingFixture`.
   - Disable **Apply** whenever `!plan.canApply`, `!plan.hasChanges` (show "No-op: revision unchanged"), or `violations.length > 0`.
6. **Optional Milestone A Polish (Non-Blocking):**
   - On `401` in `Live read-only` office mode, optionally render a minimal in-memory password input that posts `Authorization: Bearer <secret>` to `POST /api/v1/auth/session` (never persisted to `localStorage`, URL, or logs) and restarts live polling on `200`.

---

## 3. Pure Helpers & Tests (`tests/registry-ui.test.mjs`)

Keep validation/preview helpers pure in `src/registry/validation.ts` (explicit `.ts` imports, no DOM/fetch/`Date.now()`):
- Validate `RegistrySnapshot` and `RegistryPlanDiff` against `contracts/registry-v1.ts` (reject invalid `schemaVersion`, mismatched `source`, missing `violations` when `classification` is `'rejected_escalation'`/`'blocked_isolation'`, raw secret-looking keys in `credentialRefs`).
- Test `applyEnabled(plan)` logic (`true` only when `canApply && hasChanges && violations.length === 0`).
- Exercise all 6 shared fixtures in `contracts/registry-fixtures.ts`.
- Verify keyboard accessibility, `prefers-reduced-motion`, and clean `390px` + `1440px` layouts (screenshots in `docs/astra-registry-screenshots/`).

---

## 4. Verification & Delivery (`docs/astra-registry-delivery.md`)

1. `npm test` — all existing 39 tests + new `tests/registry-ui*.test.mjs` pass.
2. `npm run build` — `tsc --noEmit && vite build` pass.
3. `npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts server/mock-registry.ts` (if `server/mock-registry.ts` is added).
4. `openspec validate --all --strict --no-interactive` — all 10 changes pass.
5. Check off only task `1.3` in `openspec/changes/add-team-registry/tasks.md` (leave `1.1`, `1.2`, `1.4` for Neon and `2.1` for joint pairing).

### Copy-Ready Prompt for Astra

> Work in Watchhouse (`/Users/adityars/personal_projects/DamTown`). Milestone A (`01` + `02`) is complete and signed off. Read `docs/SPEC_ASTRA_REGISTRY.md`, `contracts/REGISTRY-README.md`, `contracts/registry-v1.ts`, `contracts/registry-fixtures.ts`, and `openspec/changes/add-team-registry/`. Implement Astra's Package `03` scope (task `1.3`): (1) pure runtime validators & `applyEnabled` helpers in `src/registry/` + `tests/registry-ui.test.mjs` covering all 6 shared fixtures, (2) Registry UI (`src/registry/*`, minimal entry wiring in `src/main.tsx`, scoped styles in `src/style.css`) with Fixture preview and Live registry modes, project/profile/binding editors, discovered DAM agent picker, 4-layer Effective Policy Preview, dry-run diff/violation display (`Apply` disabled on `rejected_escalation`, `blocked_isolation`, or unchanged reapply), and retired binding history, (3) optional loopback mock `server/mock-registry.ts`, and (4) optional minimal in-memory `401` owner-secret prompt in `Live read-only` office mode that posts to `POST /api/v1/auth/session` (never persisted). Stay strictly within Astra's file ownership boundary — do not touch `server/store/*`, `server/registry/*`, `server/index.ts`, `server/auth.ts`, `server/dam/*`, `contracts/*`, `src/model.ts`, `src/art.ts`, or `.env`. Run all verification commands from `docs/SPEC_ASTRA_REGISTRY.md` §4, capture `390px` and `1440px` fixture screenshots (`docs/astra-registry-screenshots/`), check off only task `1.3` in `openspec/changes/add-team-registry/tasks.md`, and write `docs/astra-registry-delivery.md`.
