# Design: repository quality gates

## Principles

- Keep the change minimal and additive. Existing script names and behaviour are unchanged.
- Put orchestration in one `ci` script, so any CI provider only has to call a single entry point.
- Do not change runtime code.

## Decisions

1. **Aggregate scripts.** Add `typecheck` as `tsc --noEmit && tsc -p tsconfig.server.json`. Add `ci` as the sequence typecheck, `npm test`, and optionally `test:e2e`. `build` and `typecheck:server` stay unchanged.
2. **Clean install.** CI starts with `npm ci`. This resolves the `ERR_MODULE_NOT_FOUND` failures if they are environmental. A failure after a clean install is a real defect and needs a separate issue.
3. **CI provider.** The repo has no CI today and no host is stated. The default proposal is a single workflow file on whichever provider the owner picks. Owner approval is required before any file is added.
4. **E2E.** Treated as a separate job. Its prerequisites (such as a running server) must be read from `tests/e2e/smoke.spec.mjs` before it is wired in. Until then it stays a manual `npm run test:e2e`.
5. **Lint.** Adding a linter means new devDependencies. It needs owner approval and the dependency checks for maintenance, licence and vulnerabilities. Do this last, and start with a minimal rule set so existing code does not fail on introduction.
6. **Engines.** Add `engines.node` with the lowest version that supports `--experimental-strip-types`. Verify that version against the Node docs before setting it. The observed runtime is 24.13.0.
7. **Pinning.** Apply a single policy, either exact pins or carets with the lockfile as the authority. Do not change versions in this change, only the specifier style. If `@types/node` is changed, first verify that the version exists on the registry.

## Invariants

- `npm test` keeps its current glob and meaning.
- No dependency version changes unless the owner approves.
- No secrets in CI config. Any token comes from the provider's secret store.

## Risks

- A first CI run may expose failures that were hidden before. Treat them as new findings and do not suppress them.
- A Node version in `engines` that is too strict can block valid environments.
