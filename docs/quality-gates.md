# Quality gates

Current state of the repository checks, and the approved additive changes that are pending owner approval.

## Current checks

| Command | Scope |
| --- | --- |
| `npm test` | `tests/*.test.mjs` (run with `--experimental-strip-types`). Excludes `tests/e2e`. |
| `npm run build` | `tsc --noEmit` over `src` and `contracts`, then `vite build`. |
| `npm run typecheck:server` | `tsc -p tsconfig.server.json` over `contracts` and `server`. |
| `npm run test:e2e` | `tests/e2e/*.spec.mjs`. Manual only. |

`tests/` and `scripts/` are `.mjs` files. They are not covered by either tsconfig.

## Clean install

Run `npm ci` before any check. `node_modules` is not committed. Earlier `ERR_MODULE_NOT_FOUND` failures for `typescript` are probably environmental. If they persist after `npm ci`, treat them as a real defect and open a separate issue.

## E2E

`tests/e2e/smoke.spec.mjs` skips itself unless `WATCHHOUSE_E2E_URL` and `WATCHHOUSE_OWNER_SECRET` are set and `playwright` is installed. `playwright` is not a devDependency. Running it in CI needs owner approval, a running stack, a Chromium install and secrets from the CI provider's secret store. Never commit the owner secret.

## Pending changes (need owner approval, and `package.json` is outside the allowed paths for this run)

These edits to `package.json` are intentionally not included. `tests/quality-gates.test.mjs` already accepts them once they are made.

```json
"scripts": {
  "typecheck": "tsc --noEmit && tsc -p tsconfig.server.json",
  "ci": "npm run typecheck && npm test"
},
"engines": { "node": ">=22.15.0" }
```

- `engines.node` must match `MIN_NODE_MAJOR` and `MIN_NODE_MINOR` in `scripts/dev-all.mjs`. The test enforces this.
- A CI workflow, once approved, only needs to call `npm ci` and `npm run ci`.
- A linter and Playwright are deferred. Each needs owner approval and a dependency maintenance, licence and vulnerability check.
- `@fontsource-variable/inter` and `@types/node` use caret ranges, and the other dependencies are exact pins. Pinning them is optional and needs a lockfile review.

## Deferred, unconfirmed and sensitive

These were not verified and need a dedicated review before any change:

- The origin of command, args and cwd for `spawn` and `execFile` in `server/runs`, `server/manager/spec.ts` and `server/onboarding/workspace-bootstrap.ts`. Check also for `shell: true`.
- The source of the `SAVEPOINT ${savepoint}` value in `server/store/governance-store.ts`.
- The default bind host of the server entry. It must be `127.0.0.1`.
- Secret and sensitive-logging patterns, route input validation and file-path handling.
- `npm audit`, `npm outdated`, and whether `@types/node@26.6.12` exists and matches the runtime.
