# Repo Quality Gates

## ADDED Requirements

### Requirement: Automated CI pipeline
The repository SHALL define a CI pipeline that installs dependencies from the lockfile and runs typecheck and unit tests on every push and pull request.

#### Scenario: Pull request is opened
- **WHEN** a pull request is opened or updated
- **THEN** CI runs `npm ci` followed by `npm run ci`
- **AND** the check fails if any step exits non-zero

#### Scenario: Clean checkout
- **WHEN** CI runs on a checkout without `node_modules`
- **THEN** dependencies are installed before any test starts
- **AND** no test fails with `ERR_MODULE_NOT_FOUND` for `typescript`

### Requirement: Single quality entry point
The `package.json` file SHALL provide `typecheck` and `ci` scripts without changing the existing `build`, `typecheck:server` and `test` scripts.

#### Scenario: Combined typecheck
- **WHEN** `npm run typecheck` is run
- **THEN** both `tsc --noEmit` and `tsc -p tsconfig.server.json` run
- **AND** a type error in either makes the command fail

#### Scenario: Existing scripts unchanged
- **WHEN** `npm test` is run after this change
- **THEN** it runs the same `tests/*.test.mjs` glob as before

### Requirement: End-to-end test execution
The e2e smoke test SHALL either run in a documented CI job or be documented as manual, with its prerequisites stated.

#### Scenario: E2E prerequisites documented
- **WHEN** a contributor reads the README or the CI definition
- **THEN** the prerequisites of `tests/e2e/smoke.spec.mjs` are listed
- **AND** it is clear whether CI runs `npm run test:e2e`

### Requirement: Lint script
The repository SHALL provide a `lint` script backed by a maintained linter, and the `ci` script SHALL include it. Adoption requires owner approval.

#### Scenario: Lint violation
- **WHEN** `npm run lint` finds a violation
- **THEN** the command exits non-zero
- **AND** the `ci` script fails

#### Scenario: Linter approval gate
- **WHEN** a linter is proposed
- **THEN** its maintenance status, licence and known vulnerabilities are recorded before it is added

### Requirement: Declared Node engine
The `package.json` file SHALL declare `engines.node` as a range that supports `--experimental-strip-types`.

#### Scenario: Supported runtime
- **WHEN** `npm install` runs on a Node version inside the range
- **THEN** no engine warning appears

#### Scenario: Unsupported runtime
- **WHEN** `npm install` runs on a Node version below the range
- **THEN** npm warns about the engine mismatch

### Requirement: Consistent dependency pinning
The repository SHALL apply one documented version-specifier policy to all dependencies, and this change SHALL NOT alter resolved versions.

#### Scenario: Specifier normalisation
- **WHEN** the policy is applied
- **THEN** `package-lock.json` resolves to the same versions as before
- **AND** `@types/node` is changed only after confirming the target version exists on the registry

### Requirement: Deferred items stay out of scope
Unconfirmed suspicions SHALL NOT be implemented here. They SHALL be tracked as separate, sensitive follow-ups until confirmed.

#### Scenario: Unconfirmed spawn finding
- **WHEN** a spawn, execFile, SQL savepoint or bind-address concern is not yet traced to a source
- **THEN** it appears only under deferred tasks
- **AND** no code change for it ships in this change
