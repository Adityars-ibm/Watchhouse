# Remediation of confirmed test and tooling gaps

## Why

The goal was to find potential issues in the project. Two research passes (scan-coverage and scan-code) returned partial results. Only the test and tooling gaps below were read directly from the repo. They are the only confirmed items. Every code-level security suspicion came from a truncated grep and is deferred.

## What Changes

Confirmed issues, in priority order. All changes are additive. No runtime contract changes.

1. **High:** No CI configuration exists. `.github`, `.gitlab-ci.yml`, `Jenkinsfile` and `.circleci` are all absent, so nothing runs tests or typechecks automatically.
2. **High:** `node_modules` is absent and no script or CI step installs dependencies before `npm test`. Earlier notes report 2 of 392 tests failing with `ERR_MODULE_NOT_FOUND` for `typescript`. That is probably environmental, but a clean install has not confirmed it.
3. **Medium:** `test:e2e` (`tests/e2e/smoke.spec.mjs`) is outside the `npm test` glob and nothing runs it.
4. **Medium:** There is no `lint` script and no linter in `devDependencies`.
5. **Medium:** Typechecking is split between `build` and `typecheck:server`. There is no single `typecheck` or `ci` entry point.
6. **Low:** `package.json` has no `engines` field, although `--experimental-strip-types` needs a minimum Node version.
7. **Low:** Version pinning is mixed. `@fontsource-variable/inter` and `@types/node` use caret ranges. The other dependencies are exact pins.

## Owner approval required

- Item 1 adds a CI system. Choosing the provider and the runner cost is a scope and budget decision.
- Item 4 adds new devDependencies and config. Each must pass the maintenance and vulnerability checks before it is adopted.
- Item 3 may need a running server or other environment setup that has not been assessed. Whether CI runs it is an owner decision.
- No confirmed item is security-related, so none is marked sensitive here. Any deferred item that is confirmed later must be marked sensitive.

## Deferred (not confirmed, out of scope)

- **Process spawning:** `server/runs/dam-run-provider.ts`, `server/runs/bob-run-provider.ts` and `server/onboarding/workspace-bootstrap.ts` call `spawn`. The `execFile` imports in `server/runs/bob-workspace.ts`, `server/manager/spec.ts` and `server/onboarding/workspace-bootstrap.ts` are also unchecked. Nobody has traced the origin of the command, args or cwd, or checked for `shell: true`. **Sensitive.**
- **SQL savepoint interpolation:** `SAVEPOINT ${savepoint}` in `server/store/governance-store.ts`. The source of the value is unchecked. **Sensitive.**
- **Default bind address:** The default host of the server entry is unverified. The `0.0.0.0` hit is in a test fixture only. **Sensitive.**
- **Grep coverage:** About 18 grep matches were truncated. Secret and sensitive-logging patterns, route input validation and file-path handling were not scanned. **Sensitive.**
- **Dependencies:** `npm audit`, `npm outdated`, and whether `@types/node@26.6.12` exists and matches the Node 24.13.0 runtime.
- **Config coverage:** Whether the tsconfig `include` lists cover `tests/` and `scripts/`.

## Impact

- Affected: `package.json` scripts, a new CI config file, and docs.
- No source, schema or API changes. Backward compatible, because existing scripts keep their names and behaviour.
