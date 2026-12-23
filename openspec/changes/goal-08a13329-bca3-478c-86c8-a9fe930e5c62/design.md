# Design: repository quality gates

## Principles

- Keep the change minimal and additive. Existing script names and behaviour are unchanged.
- Put orchestration in one `ci` script, so any CI provider only has to call a single entry point.
- Do not change runtime code.

## Decisions

1. **Aggregate scripts.** Add `typecheck` as `tsc --noEmit && tsc -p tsconfig.server.json`. Add `ci` as the sequence `typecheck`, then `npm test`. `build`, `typecheck:server` and `test` stay unchanged. The e2e spec is not part of `ci` by default.
2. **Clean install.** CI starts with `npm ci`. This resolves the `ERR_MODULE_NOT_FOUND` failures if they are environmental. A failure after a clean install is a real defect and needs a separate issue.
3. **CI provider.** The repo has no CI today and no host is stated. Owner approval is required before any workflow file is added. The workflow only calls `npm ci` and `npm run ci`.
4. **E2E.** `tests/e2e/smoke.spec.mjs` already skips cleanly when `WATCHHOUSE_E2E_URL`, `WATCHHOUSE_OWNER_SECRET` or `playwright` is missing. It stays a manual `npm run test:e2e` until the owner approves a separate job that provides a running stack, a Chromium install and secrets from the provider's secret store.
5. **Typecheck scope.** `tests/` and `scripts/` are `.mjs` files and are not in either tsconfig `include`. Covering them needs `allowJs` and `checkJs` and may produce many new errors. This is optional and needs owner approval. The default is to document the current scope and leave it unchanged.
6. **Lint.** Adding a linter means new devDependencies. It needs owner approval and the dependency checks for maintenance, licence and vulnerabilities. Do this last, and start with a minimal rule set so existing code does not fail on introduction.
7. **Engines.** Add `engines.node` as `>=22.15.0`. This matches `MIN_NODE_MAJOR` and `MIN_NODE_MINOR` in `scripts/dev-all.mjs`, so there is one source of truth. The observed runtime is 24.13.0. A test or comment must keep the two values in sync.
8. **Pinning.** Apply a single policy, either exact pins or carets with the lockfile as the authority. Do not change versions in this change, only the specifier style. If `@types/node` is changed, first verify that the version exists on the registry.

## Invariants

- `npm test` keeps its current glob and meaning.
- No dependency version changes unless the owner approves.
- No secrets in CI config. Any token comes from the provider's secret store.
- No runtime source file under `server/`, `src/` or `contracts/` changes.

## Risks

- A first CI run may expose failures that were hidden before. Treat them as new findings and do not suppress them.
- An `engines` value that is stricter than the startup check would block valid environments. Use the same value.
- Widening typecheck scope may fail on existing code. Gate it behind owner approval.
