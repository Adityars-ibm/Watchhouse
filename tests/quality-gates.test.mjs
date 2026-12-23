import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const pkg = JSON.parse(read('package.json'))

test('npm test glob excludes the browser e2e spec', () => {
  assert.match(pkg.scripts.test, /tests\/\*\.test\.mjs/)
  assert.doesNotMatch(pkg.scripts.test, /e2e/)
  assert.match(pkg.scripts['test:e2e'], /tests\/e2e\/\*\.spec\.mjs/)
})

test('e2e spec skips itself when its environment is missing', () => {
  const spec = read('tests/e2e/smoke.spec.mjs')
  assert.match(spec, /WATCHHOUSE_E2E_URL/)
  assert.match(spec, /WATCHHOUSE_OWNER_SECRET/)
  assert.match(spec, /t\.skip\(/)
})

test('dev-all enforces a Node minimum and engines (if declared) agrees with it', () => {
  const src = read('scripts/dev-all.mjs')
  const major = Number(/MIN_NODE_MAJOR = (\d+)/.exec(src)?.[1])
  const minor = Number(/MIN_NODE_MINOR = (\d+)/.exec(src)?.[1])
  assert.ok(Number.isInteger(major) && Number.isInteger(minor))
  if (pkg.engines?.node !== undefined) {
    assert.equal(pkg.engines.node, `>=${major}.${minor}.0`)
  }
})

test('server typecheck config covers contracts and server; root config covers src and contracts', () => {
  const server = JSON.parse(read('tsconfig.server.json'))
  const root = JSON.parse(read('tsconfig.json'))
  assert.deepEqual(server.include, ['contracts/**/*.ts', 'server/**/*.ts'])
  assert.deepEqual(root.include, ['src', 'contracts'])
})

test('if a ci script is declared it runs a clean typecheck then tests', () => {
  if (pkg.scripts.ci === undefined) return
  assert.match(pkg.scripts.ci, /typecheck/)
  assert.match(pkg.scripts.ci, /npm test/)
  assert.ok(pkg.scripts.typecheck, 'typecheck script must exist when ci is declared')
  assert.match(pkg.scripts.typecheck, /tsc --noEmit/)
  assert.match(pkg.scripts.typecheck, /tsconfig\.server\.json/)
})
