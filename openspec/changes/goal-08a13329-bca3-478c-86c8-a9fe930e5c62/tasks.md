# Tasks

## 1. Verify the environmental baseline (High)
- [ ] 1.1 Run `npm ci`, then `npm test`. Record the pass and fail counts.
- [ ] 1.2 If any test still fails after a clean install, open a separate defect issue and do not suppress it.

## 2. Aggregate scripts (Medium)
- [ ] 2.1 Add `typecheck` as `tsc --noEmit && tsc -p tsconfig.server.json`.
- [ ] 2.2 Add `ci` as `npm run typecheck && npm test`.
- [ ] 2.3 Confirm `build`, `typecheck:server`, `test` and `test:e2e` are unchanged.
- [ ] 2.4 Document `npm ci` and `npm run ci` in `README.md`.

## 3. CI workflow (High, owner approval required)
- [ ] 3.1 Get the owner's choice of CI provider and runner budget.
- [ ] 3.2 Add one workflow that runs `npm ci` and `npm run ci` on the pinned Node version, with no secrets in the file.

## 4. E2E (Medium, owner approval required)
- [ ] 4.1 Keep `npm run test:e2e` manual by default.
- [ ] 4.2 If the owner approves, add a separate job that installs `playwright`, starts the stack and reads the owner secret from the provider's secret store.

## 5. Engines and pinning (Low)
- [ ] 5.1 Add `engines.node` as `>=22.15.0`, matching `scripts/dev-all.mjs`.
- [ ] 5.2 Add a test that fails when `engines.node` and the `dev-all.mjs` minimum differ.
- [ ] 5.3 Choose one pinning policy with the owner and apply it to specifiers only.
- [ ] 5.4 Verify `@types/node@26.6.12` exists on the registry before keeping or changing it.

## 6. Lint and typecheck scope (Medium, owner approval required)
- [ ] 6.1 Get owner approval for a linter. Check maintenance, licence and `npm audit` results first.
- [ ] 6.2 Add a `lint` script with a minimal rule set that passes on the current code.
- [ ] 6.3 If the owner approves, evaluate `checkJs` for `tests/` and `scripts/` and report the error count before enabling it.

## 7. Validation
- [ ] 7.1 Run `npm ci`, `npm run ci` and `openspec validate --strict`. All must pass.

## Deferred (not in this change, sensitive)
- Review spawn and execFile call sites, the SAVEPOINT interpolation and the default bind address.
- Re-run the security grep per directory with no truncation, add secret and logging patterns, and run `npm audit` and `npm outdated`.
