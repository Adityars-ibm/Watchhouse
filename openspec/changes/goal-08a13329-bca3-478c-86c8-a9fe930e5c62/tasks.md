# Tasks

## 1. Verify the environmental baseline (High)
- [ ] 1.1 Run `npm ci` and then `npm test`. Record the pass and fail counts.
- [ ] 1.2 If any test still fails after a clean install, open a separate defect. Do not mark it environmental.

## 2. Entry points (Medium)
- [ ] 2.1 Add a `typecheck` script that runs `tsc --noEmit` and `tsc -p tsconfig.server.json`.
- [ ] 2.2 Add a `ci` script that runs `typecheck` and then `npm test`.
- [ ] 2.3 Read both tsconfig `include` lists. Record whether `tests/` and `scripts/` are covered.

## 3. CI (High, needs owner approval)
- [ ] 3.1 Get the owner's decision on provider and cost.
- [ ] 3.2 Add a CI definition that runs `npm ci` and `npm run ci` on push and pull request.

## 4. E2E (Medium)
- [ ] 4.1 Read `tests/e2e/smoke.spec.mjs` and document its prerequisites.
- [ ] 4.2 Add an e2e job, or document why it stays manual.

## 5. Lint (Medium, needs owner approval)
- [ ] 5.1 Choose a linter. Check its maintenance, licence and vulnerabilities.
- [ ] 5.2 Add a `lint` script with a minimal rule set and include it in `ci`.

## 6. Metadata (Low)
- [ ] 6.1 Add `engines.node` after verifying the minimum version that supports `--experimental-strip-types`.
- [ ] 6.2 Pick and document one version-pinning policy. Make no version changes.

## 7. Deferred follow-ups (separate changes, sensitive)
- [ ] 7.1 Trace the command, args and cwd origins at the spawn and execFile sites.
- [ ] 7.2 Check where the `savepoint` value comes from in `server/store/governance-store.ts`.
- [ ] 7.3 Verify the server's default bind address.
- [ ] 7.4 Re-run the pattern scan per directory without truncation, adding secret and logging patterns.
- [ ] 7.5 Run `npm audit` and `npm outdated`, and check that `@types/node@26.6.12` exists.
