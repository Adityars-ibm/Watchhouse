import type { AgentView, RunView } from '../../contracts/office-v1.ts'

export type AgentRole = AgentView['role']
export type RoomId = NonNullable<RunView['room']>
export type BindingEntry = {
  projectId: string
  projectName: string
  profileId: string
  bindingId: string
  displayName: string
  role: AgentRole
  defaultRoom?: RoomId | null
  allowedOwnerIds?: string[]
}
export type BindingsConfig = { schemaVersion: 1; bindings: BindingEntry[] }
export type ValidationResult<T> =
  { ok: true; value: T } | { ok: false; errors: string[] }

const roles: AgentRole[] = [
  'manager',
  'research',
  'architect',
  'backend',
  'ui',
  'qa',
  'security',
  'unknown',
]
const rooms: RoomId[] = [
  'management',
  'research',
  'design',
  'backend',
  'ui',
  'review',
]
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function isId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && !/[\s\p{Cc}]/u.test(value)
  )
}
function isName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/\p{Cc}/u.test(value)
}

export function validateBindingsConfig(
  input: unknown,
): ValidationResult<BindingsConfig> {
  if (
    !isRecord(input) ||
    input.schemaVersion !== 1 ||
    !Array.isArray(input.bindings)
  )
    return {
      ok: false,
      errors: ['Expected schemaVersion 1 and a bindings array'],
    }
  const errors: string[] = []
  const bindings: BindingEntry[] = []
  const names = new Map<string, string>(),
    ids = new Set<string>()
  for (const [index, entry] of input.bindings.entries()) {
    const path = 'bindings[' + index + ']'
    if (!isRecord(entry)) {
      errors.push(path + ' must be an object')
      continue
    }
    const {
      projectId,
      projectName,
      bindingId,
      profileId,
      displayName,
      role,
      defaultRoom,
      allowedOwnerIds,
    } = entry
    if (!isId(projectId) || !isId(profileId) || !isId(bindingId)) {
      errors.push(path + ' requires valid projectId, profileId and bindingId')
      continue
    }
    if (ids.has(bindingId)) errors.push(path + ' duplicates a bindingId')
    ids.add(bindingId)
    if (!isName(projectName) || !isName(displayName)) {
      errors.push(path + ' requires valid projectName and displayName')
      continue
    }
    if (names.has(projectId) && names.get(projectId) !== projectName)
      errors.push(path + ' has conflicting projectName')
    names.set(projectId, projectName)
    const knownRole = roles.find((value) => value === role)
    if (!knownRole) {
      errors.push(path + ' has invalid role')
      continue
    }
    const binding: BindingEntry = {
      projectId,
      projectName,
      profileId,
      bindingId,
      displayName,
      role: knownRole,
    }
    if (defaultRoom !== undefined) {
      const room =
        defaultRoom === null
          ? null
          : rooms.find((value) => value === defaultRoom)
      if (room === undefined) errors.push(path + ' has invalid defaultRoom')
      else binding.defaultRoom = room
    }
    if (allowedOwnerIds !== undefined) {
      if (
        !Array.isArray(allowedOwnerIds) ||
        !Array.from(allowedOwnerIds).every(isId)
      )
        errors.push(path + ' has invalid allowedOwnerIds')
      else binding.allowedOwnerIds = [...allowedOwnerIds]
    }
    bindings.push(binding)
  }
  return errors.length
    ? { ok: false, errors }
    : { ok: true, value: { schemaVersion: 1, bindings } }
}
