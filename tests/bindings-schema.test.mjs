import test from 'node:test'
import assert from 'node:assert/strict'
import { validateBindingsConfig } from '../server/config/bindings-schema.ts'

const base = {
  projectId: 'atlas',
  projectName: 'Atlas',
  profileId: 'nova',
  bindingId: 'agent-1',
  displayName: 'Nova',
  role: 'research',
}
const config = (...bindings) => ({ schemaVersion: 1, bindings })
function invalid(input) {
  const result = validateBindingsConfig(input)
  assert.equal(result.ok, false)
  assert.ok(
    result.errors.length && result.errors.every((x) => typeof x === 'string'),
  )
  assert.ok(!('value' in result))
}
test('accepts shared profiles, optional fields and empty configurations', () => {
  const x = config(
    { ...base, defaultRoom: null, allowedOwnerIds: [] },
    {
      ...base,
      bindingId: 'agent-2',
      role: 'unknown',
      projectId: 'beacon',
      projectName: 'Beacon',
      defaultRoom: 'design',
      allowedOwnerIds: ['owner'],
    },
  )
  for (const input of [config(), config(base), x])
    assert.deepEqual(validateBindingsConfig(input), { ok: true, value: input })
})
test('returns only known fields and copies allowlists', () => {
  const entry = { ...base, unused: true, allowedOwnerIds: ['one'] }
  const result = validateBindingsConfig(config(entry))
  entry.allowedOwnerIds.push('two')
  assert.deepEqual(result.value, config({ ...base, allowedOwnerIds: ['one'] }))
})
test('rejects malformed roots and non-object entries', () => {
  for (const x of [
    null,
    false,
    [],
    {},
    { schemaVersion: 2, bindings: [] },
    { schemaVersion: 1, bindings: {} },
    config(null),
    config([]),
    config(4),
  ])
    invalid(x)
})
test('rejects invalid identifiers, labels, rooms, roles and allowlists', () => {
  for (const field of ['projectId', 'profileId', 'bindingId'])
    for (const value of ['', null, 'a b', 'a\n', 'a\x00b', 'a\x7f', 'a\u0085'])
      invalid(config({ ...base, [field]: value }))
  for (const bad of [
    { role: 'other' },
    { defaultRoom: 'kitchen' },
    { displayName: ' ' },
    { projectName: 'a\n' },
    { allowedOwnerIds: 'all' },
    { allowedOwnerIds: null },
    { allowedOwnerIds: [''] },
    { allowedOwnerIds: [1] },
  ])
    invalid(config({ ...base, ...bad }))
})
test('rejects global binding collisions and inconsistent project names', () => {
  invalid(config(base, { ...base, projectId: 'beacon', projectName: 'Beacon' }))
  invalid(
    config(base, { ...base, bindingId: 'agent-2', projectName: 'Beacon' }),
  )
})
