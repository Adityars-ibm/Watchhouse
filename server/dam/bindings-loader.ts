import { existsSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export type AgentRole =
  | 'manager'
  | 'research'
  | 'architect'
  | 'backend'
  | 'ui'
  | 'qa'
  | 'security'
  | 'unknown'

export type RoomId =
  | 'management'
  | 'research'
  | 'design'
  | 'backend'
  | 'ui'
  | 'review'

export type BindingEntry = {
  damAgentId?: string
  projectId: string
  projectName: string
  profileId: string
  bindingId: string
  displayName: string
  role: AgentRole
  defaultRoom?: RoomId | null
  allowedOwnerIds?: string[]
}

export type BindingsConfig = {
  schemaVersion: 1
  bindings: BindingEntry[]
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] }

const VALID_ROLES = new Set<string>([
  'manager',
  'research',
  'architect',
  'backend',
  'ui',
  'qa',
  'security',
  'unknown',
])

const VALID_ROOMS = new Set<string>([
  'management',
  'research',
  'design',
  'backend',
  'ui',
  'review',
])

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const WHITESPACE_OR_CONTROL_RE = /[\s\x00-\x1f\x7f]/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOpaqueId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !WHITESPACE_OR_CONTROL_RE.test(value)
}

function isSafeDisplayText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !CONTROL_CHAR_RE.test(value)
  )
}

/**
 * Pure fallback validator matching Astra's `server/config/bindings-schema.ts`
 * contract (`docs/SPEC_ASTRA_UI.md` §3.3). Used only when Astra's module has
 * not landed yet.
 */
export function validateBindingsConfigFallback(
  input: unknown,
): ValidationResult<BindingsConfig> {
  const errors: string[] = []
  if (!isRecord(input)) {
    return { ok: false, errors: ['bindings config must be a JSON object'] }
  }
  if (input.schemaVersion !== 1) {
    errors.push('schemaVersion must be 1')
  }
  if (!Array.isArray(input.bindings)) {
    errors.push('bindings must be an array')
    return { ok: false, errors }
  }

  const bindings: BindingEntry[] = []
  const seenBindingIds = new Set<string>()
  const projectNames = new Map<string, string>()

  input.bindings.forEach((raw, index) => {
    const prefix = `bindings[${index}]`
    if (!isRecord(raw)) {
      errors.push(`${prefix} must be an object`)
      return
    }

    const {
      projectId,
      projectName,
      profileId,
      bindingId,
      displayName,
      role,
      defaultRoom,
      allowedOwnerIds,
    } = raw

    if (!isOpaqueId(projectId)) {
      errors.push(`${prefix}.projectId must be a non-empty string without whitespace or control chars`)
    }
    if (!isSafeDisplayText(projectName)) {
      errors.push(`${prefix}.projectName must be a non-empty string without control chars`)
    }
    if (!isOpaqueId(profileId)) {
      errors.push(`${prefix}.profileId must be a non-empty string without whitespace or control chars`)
    }
    if (!isOpaqueId(bindingId) || bindingId.startsWith('-')) {
      errors.push(`${prefix}.bindingId must be a non-empty ID without leading '-' or whitespace`)
    }
    if (!isSafeDisplayText(displayName)) {
      errors.push(`${prefix}.displayName must be a non-empty string without control chars`)
    }
    if (typeof role !== 'string' || !VALID_ROLES.has(role)) {
      errors.push(`${prefix}.role is invalid`)
    }
    if (
      defaultRoom !== undefined &&
      defaultRoom !== null &&
      (typeof defaultRoom !== 'string' || !VALID_ROOMS.has(defaultRoom))
    ) {
      errors.push(`${prefix}.defaultRoom must be a valid room ID or null`)
    }

    let validatedOwners: string[] | undefined
    if (allowedOwnerIds !== undefined) {
      if (!Array.isArray(allowedOwnerIds)) {
        errors.push(`${prefix}.allowedOwnerIds must be an array of IDs`)
      } else {
        const owners: string[] = []
        allowedOwnerIds.forEach((owner, ownerIdx) => {
          if (!isOpaqueId(owner)) {
            errors.push(`${prefix}.allowedOwnerIds[${ownerIdx}] must be a non-empty ID`)
          } else {
            owners.push(owner)
          }
        })
        validatedOwners = owners
      }
    }

    if (isOpaqueId(bindingId)) {
      if (seenBindingIds.has(bindingId)) {
        errors.push(`${prefix}.bindingId duplicates an earlier binding`)
      } else {
        seenBindingIds.add(bindingId)
      }
    }

    if (isOpaqueId(projectId) && isSafeDisplayText(projectName)) {
      const trimmedName = projectName.trim()
      const existingName = projectNames.get(projectId)
      if (existingName !== undefined && existingName !== trimmedName) {
        errors.push(`${prefix}.projectName conflicts with earlier name for projectId`)
      } else {
        projectNames.set(projectId, trimmedName)
      }
    }

    if (
      isOpaqueId(projectId) &&
      isSafeDisplayText(projectName) &&
      isOpaqueId(profileId) &&
      isOpaqueId(bindingId) &&
      !bindingId.startsWith('-') &&
      isSafeDisplayText(displayName) &&
      typeof role === 'string' &&
      VALID_ROLES.has(role) &&
      (defaultRoom === undefined ||
        defaultRoom === null ||
        (typeof defaultRoom === 'string' && VALID_ROOMS.has(defaultRoom))) &&
      (allowedOwnerIds === undefined || validatedOwners !== undefined)
    ) {
      const entry: BindingEntry = {
        projectId,
        projectName: projectName.trim(),
        profileId,
        bindingId,
        displayName: displayName.trim(),
        role: role as AgentRole,
      }
      if (defaultRoom !== undefined) {
        entry.defaultRoom = defaultRoom as RoomId | null
      }
      if (validatedOwners !== undefined) {
        entry.allowedOwnerIds = validatedOwners
      }
      bindings.push(entry)
    }
  })

  if (errors.length > 0) {
    return { ok: false, errors }
  }
  return { ok: true, value: { schemaVersion: 1, bindings } }
}

type ExternalValidatorModule = {
  validateBindingsConfig?: (input: unknown) => ValidationResult<BindingsConfig>
}

const ASTRA_SCHEMA_URL = new URL('../config/bindings-schema.ts', import.meta.url)

/**
 * Validates bindings using Astra's `server/config/bindings-schema.ts` when
 * present, falling back to `validateBindingsConfigFallback` while running in
 * parallel before Astra's file lands.
 */
export async function validateBindingsConfig(
  input: unknown,
): Promise<ValidationResult<BindingsConfig>> {
  if (existsSync(ASTRA_SCHEMA_URL)) {
    // Non-literal module specifier keeps tsc passing when Astra's file is absent.
    const modulePath = pathToFileURL(
      new URL(ASTRA_SCHEMA_URL.href).pathname,
    ).href
    const mod = (await import(modulePath)) as ExternalValidatorModule
    if (typeof mod.validateBindingsConfig === 'function') {
      return mod.validateBindingsConfig(input)
    }
  }
  return validateBindingsConfigFallback(input)
}

// A missing default file is valid on a fresh install. An explicit path must resolve.
export async function loadStartupBindings(
  configuredPath?: string,
  defaultPath = 'bindings.local.json',
): Promise<ValidationResult<BindingsConfig>> {
  const path = configuredPath?.trim()
  if (!path && !existsSync(defaultPath)) {
    return { ok: true, value: { schemaVersion: 1, bindings: [] } }
  }
  return loadBindingsConfigFromFile(path || defaultPath)
}

export async function loadBindingsConfigFromFile(
  filePath: string,
): Promise<ValidationResult<BindingsConfig>> {
  let rawText: string
  try {
    rawText = readFileSync(filePath, 'utf8')
  } catch {
    return { ok: false, errors: ['unable to read bindings configuration file'] }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, errors: ['bindings configuration file is not valid JSON'] }
  }

  return validateBindingsConfig(parsed)
}
