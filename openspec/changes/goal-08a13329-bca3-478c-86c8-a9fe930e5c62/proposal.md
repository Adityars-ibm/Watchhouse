# Remediation of confirmed test and tooling gaps

## Why

The goal was to find potential issues in the project. Two research passes (scan-coverage and scan-code) returned partial results. This revision re-read the repo directly. The only confirmed items are the test and tooling gaps below. Every code-level security suspicion came from a truncated grep and is deferred.

## What Changes

Confirmed issues, in priority order. All changes are additive. No runtime contract changes.

1. **High:** No CI configuration exists. `.github`, `.gitlab-ci.yml`, `Jenkinsfile` and `.circleci` are all absent, so nothing runs tests or typechecks automatically.
2. **High:** `node_modules` is absent and no script or CI step installs dependencies before `npm test`. Earlier notes report 2 of 392 tests failing with `ERR_MODULE_NOT_FOUND` for `typescript`. That is probably environmental, but a clean install has not confirmed it.
3. **Medium:** `test:e2e` (`tests/e2e/smoke.spec.mjs`) is outside the `npm test` glob and nothing runs it. The spec skips itself unless `WATCHHOUSE_E2E_URL` and `WATCHHOUSE_OWNER_SECRET` are set and `playwright` is installed. `playwright` is not in `devDependencies`.
4. **Medium:** There is no `lint` script, no linter in `devDependencies` and no ESLint or Prettier config file.
5. **Medium:** Typechecking is split between `build` (`tsc --noEmit`, which includes only `src` and `contracts`) and `typecheck:server` (which includes only `contracts` and `server`). Neither includes `tests/` or `scripts/`. There is no single `typecheck` or `ci` entry point.
6. **Low:** `package.json` has no `engines` field. `scripts/dev-all.mjs` already enforces Node 22.15 or later at startup, and `--experimental-strip-types` is used by `npm test`, `server:live` and `server:mock`.
7. **Low:** Version pinning is mixed. `@fontsource-variable/inter` and `@types/node` use caret ranges. The other dependencies are exact pins.

## Owner approval required

- Item 1 adds a CI system. Choosing the provider and the runner cost is a scope and budget decision.
- Item 3 needs Playwright, a Chromium download and a running stack. Adding `playwright` as a devDependency, and whether CI runs the e2e spec, are owner decisions.
- Item 4 adds new devDependencies and config. Each must pass the maintenance, licence and vulnerability checks before it is adopted.
- Item 5 may widen typecheck scope to `tests/` and `scripts/`. This is a scope expansion and may expose existing type errors.
- No confirmed item is security-related, so none is marked sensitive here. Any deferred item that is confirmed later must be marked sensitive.

## Deferred (not confirmed, out of scope)

- **Process spawning:** `server/runs/dam-run-provider.ts`, `server/runs/bob-run-provider.ts` and `server/onboarding/workspace-bootstrap.ts` call `spawn`. The `execFile` imports in `server/runs/bob-workspace.ts`, `server/manager/spec.ts` and `server/onboarding/workspace-bootstrap.ts` are also unchecked. Nobody has traced the origin of the command, args or cwd, or checked for `shell: true`. **Sensitive.**
- **SQL savepoint interpolation:** `SAVEPOINT ${savepoint}` in `server/store/governance-store.ts`. The source of the value is unchecked. **Sensitive.**
- **Default bind address:** The default host of the server entry is unverified. The `0.0.0.0` hit is in a test fixture only. **Sensitive.**
- **Grep coverage:** About 18 grep matches were truncated. Secret and sensitive-logging patterns, route input validation and file-path handling were not scanned. **Sensitive.**
- **Dependencies:** `npm audit`, `npm outdated`, and whether `@types/node@26.6.12` exists and matches the Node 24.13.0 runtime.

## Impact

- Affected: `package.json` scripts and `engines`, a new CI config file, and docs.
- No source, schema or API changes. Backward compatible, because existing scripts keep their names and behaviour.
