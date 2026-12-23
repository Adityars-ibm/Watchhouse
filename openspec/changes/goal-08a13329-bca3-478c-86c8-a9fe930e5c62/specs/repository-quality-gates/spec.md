# Repository quality gates

## Purpose

Give contributors and CI one reproducible way to install dependencies, typecheck and test the repository.

## ADDED Requirements

### Requirement: Single quality entry point
The repository SHALL expose a `typecheck` script that runs both TypeScript projects and a `ci` script that runs `typecheck` and `npm test`. Existing script names and behaviour SHALL NOT change.

#### Scenario: Aggregate typecheck
- **WHEN** a contributor runs `npm run typecheck` after `npm ci`
- **THEN** `tsc --noEmit` and `tsc -p tsconfig.server.json` both run and any type error fails the command

#### Scenario: Aggregate CI
- **WHEN** a contributor runs `npm run ci` after `npm ci`
- **THEN** typecheck runs first, then `npm test`, and the command succeeds only if both pass

#### Scenario: Existing scripts unchanged
- **WHEN** the change is applied
- **THEN** `build`, `typecheck:server`, `test` and `test:e2e` have the same commands as before

### Requirement: Clean-install baseline
The test run SHALL pass from a clean `npm ci`. Any failure after a clean install SHALL be recorded as a defect and SHALL NOT be suppressed.

#### Scenario: Environmental failures resolved
- **WHEN** `npm ci` then `npm test` runs on a tree with no `node_modules`
- **THEN** the `delivery-ui` and `runs-ui-context` tests no longer fail with `ERR_MODULE_NOT_FOUND` for `typescript`

#### Scenario: Real failure after install
- **WHEN** a test still fails after `npm ci`
- **THEN** a separate defect is opened and the failing test is not skipped or removed

### Requirement: Automated CI run
Once the owner approves a provider, the repository SHALL include one workflow that runs `npm ci` and `npm run ci`. The workflow SHALL contain no secrets.

#### Scenario: Owner approval gate
- **WHEN** no provider has been approved by the owner
- **THEN** no CI configuration file is added

#### Scenario: Workflow content
- **WHEN** the workflow is added
- **THEN** it runs `npm ci` then `npm run ci` on a Node version of at least 22.15.0 and reads any token only from the provider's secret store

### Requirement: E2E stays opt-in
The e2e smoke spec SHALL remain outside `npm test` and `ci`. A CI job for it SHALL exist only with owner approval and SHALL supply `playwright`, a running stack and secrets from the provider's secret store.

#### Scenario: Skip without environment
- **WHEN** `npm run test:e2e` runs without `WATCHHOUSE_E2E_URL`, `WATCHHOUSE_OWNER_SECRET` or `playwright`
- **THEN** the spec is skipped and does not fail

#### Scenario: Unit run stays self-contained
- **WHEN** `npm test` runs
- **THEN** it does not need a browser, a running server or any secret

### Requirement: Node engine declaration
`package.json` SHALL declare `engines.node` as `>=22.15.0`, equal to the minimum enforced by `scripts/dev-all.mjs`. A test SHALL fail if the two values differ.

#### Scenario: Engines matches startup check
- **WHEN** the test compares `engines.node` with `MIN_NODE_MAJOR` and `MIN_NODE_MINOR` in `scripts/dev-all.mjs`
- **THEN** both describe the same minimum version

#### Scenario: Drift detected
- **WHEN** one of the two minimums is changed without the other
- **THEN** the test fails

### Requirement: Dependency specifier policy
The repository SHALL use one specifier style for all dependencies. A change of style SHALL NOT change any resolved version and SHALL have owner approval.

#### Scenario: Style applied
- **WHEN** the owner chooses exact pins
- **THEN** `@fontsource-variable/inter` and `@types/node` lose their caret and `package-lock.json` resolves to the same versions as before

#### Scenario: Unverified version
- **WHEN** `@types/node@26.6.12` cannot be found on the registry
- **THEN** it is reported as a finding and is not silently replaced

### Requirement: Lint is opt-in and vetted
A `lint` script and linter devDependencies SHALL be added only with owner approval. Each new package SHALL pass the maintenance, licence and vulnerability checks, and the initial rule set SHALL pass on existing code.

#### Scenario: No approval
- **WHEN** the owner has not approved a linter
- **THEN** `package.json` gains no linter dependency

#### Scenario: Approved linter
- **WHEN** the owner approves a linter that passes the checks
- **THEN** `npm run lint` passes on the current code and is added to `ci`

### Requirement: Typecheck scope disclosure
The typecheck scope SHALL be documented. `tests/` and `scripts/` are not covered today. Widening it SHALL need owner approval and a reported error count.

#### Scenario: Documented scope
- **WHEN** the README describes `npm run typecheck`
- **THEN** it states that `src`, `contracts` and `server` are covered and `tests` and `scripts` are not

#### Scenario: Widening proposed
- **WHEN** `checkJs` is evaluated for `tests/` and `scripts/`
- **THEN** the error count is reported to the owner before it is enabled

### Requirement: Deferred findings stay deferred
Unconfirmed security suspicions SHALL NOT be listed as defects. Each SHALL be marked sensitive and SHALL need its own verified evidence before it is fixed.

#### Scenario: Unverified suspicion
- **WHEN** a suspicion such as spawn arguments, SAVEPOINT interpolation or the default bind address has not been traced in source
- **THEN** it stays in the deferred list and no code change is made for it

#### Scenario: Later confirmation
- **WHEN** a deferred item is confirmed by reading the code
- **THEN** it is recorded as a separate sensitive change with its own acceptance criteria
