import { createHash } from 'node:crypto'
import type {
  GovernanceLedgerStore,
  LedgerEvent,
  LedgerEventAppendInput,
  LedgerGapMarker,
  LedgerPinnedVersions,
} from '../../contracts/governance-v1.ts'
import type { ProfileConfig, ProjectBindingConfig } from '../../contracts/registry-v1.ts'
import { RAW_SECRET_PATTERNS } from '../runs/validation.ts'

export class LedgerUnavailableError extends Error {
  readonly statusCode = 503
  readonly code = 'ledger_unavailable'
  readonly projectId: string
  readonly action: string
  readonly idempotencyKey: string

  constructor(
    message: string,
    context: { projectId: string; action: string; idempotencyKey: string; cause?: unknown },
  ) {
    super(message, context.cause !== undefined ? { cause: context.cause } : undefined)
    this.name = 'LedgerUnavailableError'
    this.projectId = context.projectId
    this.action = context.action
    this.idempotencyKey = context.idempotencyKey
  }
}

export type LedgerGapRecord = {
  projectId: string
  idempotencyKey: string
  action: string
  gap: LedgerGapMarker
  timestamp: string
}

export type LedgerServiceOptions = {
  store?: GovernanceLedgerStore | null
  clock?: () => number
  onGap?: (record: LedgerGapRecord) => void
  maxBufferedGaps?: number
}

export type LedgerService = {
  setLedgerStore(store: GovernanceLedgerStore | null): void
  getLedgerStore(): GovernanceLedgerStore | null
  hasStore(): boolean
  appendEvent(input: LedgerEventAppendInput): LedgerEvent | null
  recordLedgerEvent(input: LedgerEventAppendInput): LedgerEvent | null
  getPendingGaps(): LedgerGapRecord[]
  clearPendingGaps(): void
}

const EXTRA_SECRET_PATTERNS: RegExp[] = [
  /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\bnpm_[A-Za-z0-9]{10,}\b/,
]

const ALL_SECRET_PATTERNS: RegExp[] = [...RAW_SECRET_PATTERNS, ...EXTRA_SECRET_PATTERNS]

const KEY_VALUE_SECRET_RE =
  /\b(password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|viewer[_-]?token|private[_-]?key|client[_-]?secret)\s*[:=]\s*["']?[^\s"',;]{4,}/gi

/**
 * Normalized (lowercase, alphanumeric-only) field names whose values must
 * ALWAYS be excluded/redacted before entering the ledger.
 * Carefully avoids matching numeric metadata like `tokensUsed`, `tokenCap`,
 * `maxTokens`, `estimatedTokens`, or `privateNoteCount`.
 */
const EXACT_SENSITIVE_FIELDS = new Set<string>([
  'password',
  'passwd',
  'pwd',
  'secret',
  'secrets',
  'clientsecret',
  'sharedsecret',
  'webhooksecret',
  'apikey',
  'apikeys',
  'token',
  'tokens',
  'accesstoken',
  'refreshtoken',
  'authtoken',
  'bearertoken',
  'sessiontoken',
  'viewertoken',
  'idtoken',
  'csrftoken',
  'authorization',
  'authheader',
  'cookie',
  'setcookie',
  'credential',
  'credentials',
  'privatekey',
  'signingkey',
  'sshkey',
  'prompt',
  'prompts',
  'rawprompt',
  'rawprompts',
  'systemprompt',
  'userprompt',
  'developerprompt',
  'reasoning',
  'privatereasoning',
  'rawreasoning',
  'chainofthought',
  'thought',
  'thoughts',
  'thinking',
  'privatenote',
  'privatenotes',
  'notebody',
  'notecontent',
  'rawbody',
  'rawcontent',
  'rawtext',
  'finaltext',
  'rawoutput',
  'rawinput',
  'submissioncontent',
])

const MAX_REDACTION_DEPTH = 12

function normalizeFieldName(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function isSensitiveFieldName(key: string): boolean {
  const norm = normalizeFieldName(key)
  if (!norm) return false
  if (EXACT_SENSITIVE_FIELDS.has(norm)) return true
  if (
    norm.endsWith('password') ||
    norm.endsWith('secret') ||
    norm.endsWith('apikey') ||
    norm.endsWith('privatekey') ||
    norm.endsWith('accesstoken') ||
    norm.endsWith('refreshtoken') ||
    norm.endsWith('authtoken') ||
    norm.endsWith('bearertoken') ||
    norm.endsWith('viewertoken') ||
    norm.endsWith('rawprompt') ||
    norm.endsWith('systemprompt') ||
    norm.endsWith('privatereasoning') ||
    norm.endsWith('privatenote') ||
    norm.endsWith('privatenotes')
  ) {
    return true
  }
  return false
}

export function redactStringValue(value: string): { value: string; redacted: boolean } {
  let out = value
  let redacted = false
  for (const pattern of ALL_SECRET_PATTERNS) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
    const re = new RegExp(pattern.source, flags)
    const replaced = out.replace(re, '[redacted]')
    if (replaced !== out) {
      redacted = true
      out = replaced
    }
  }
  const kvReplaced = out.replace(KEY_VALUE_SECRET_RE, (_match, key: string) => `${key}=[redacted]`)
  if (kvReplaced !== out) {
    redacted = true
    out = kvReplaced
  }
  return { value: out, redacted }
}

function redactUnknown(
  value: unknown,
  path: string,
  redactedFields: Set<string>,
  seen: WeakSet<object>,
  depth: number,
): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    const res = redactStringValue(value)
    if (res.redacted) {
      redactedFields.add(path || 'value')
    }
    return res.value
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (typeof value !== 'object') return '[redacted]'
  if (depth >= MAX_REDACTION_DEPTH) {
    redactedFields.add(path || 'value')
    return '[truncated]'
  }
  if (seen.has(value)) {
    return '[circular]'
  }
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item, idx) =>
        redactUnknown(item, `${path}[${idx}]`, redactedFields, seen, depth + 1),
      )
    }
    if (value instanceof Date) {
      return value.toISOString()
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const nextPath = path ? `${path}.${k}` : k
      if (isSensitiveFieldName(k)) {
        redactedFields.add(nextPath)
        out[k] = '[redacted]'
        continue
      }
      out[k] = redactUnknown(v, nextPath, redactedFields, seen, depth + 1)
    }
    return out
  } finally {
    seen.delete(value)
  }
}

export function sanitizeLedgerInput(input: LedgerEventAppendInput): {
  sanitized: LedgerEventAppendInput
  redactedFields: string[]
} {
  const redactedFields = new Set<string>()
  const seen = new WeakSet<object>()

  const summaryRes = redactStringValue(input.summary)
  if (summaryRes.redacted) redactedFields.add('summary')

  let statedRationale = input.statedRationale ?? null
  if (typeof statedRationale === 'string') {
    const ratRes = redactStringValue(statedRationale)
    if (ratRes.redacted) redactedFields.add('statedRationale')
    statedRationale = ratRes.value
  }

  const evidenceRefs = (input.evidenceRefs ?? []).map((ref, idx) => {
    const labelRes = ref.label !== undefined ? redactStringValue(ref.label) : null
    if (labelRes?.redacted) redactedFields.add(`evidenceRefs[${idx}].label`)
    const uriRes = typeof ref.uri === 'string' ? redactStringValue(ref.uri) : null
    if (uriRes?.redacted) redactedFields.add(`evidenceRefs[${idx}].uri`)
    return {
      kind: ref.kind,
      id: ref.id,
      ...(labelRes !== null ? { label: labelRes.value } : {}),
      ...(ref.digest !== undefined ? { digest: ref.digest } : {}),
      ...(ref.uri !== undefined ? { uri: uriRes ? uriRes.value : ref.uri } : {}),
    }
  })

  let pinnedVersions = input.pinnedVersions
  if (input.pinnedVersions && typeof input.pinnedVersions === 'object' && !Array.isArray(input.pinnedVersions)) {
    pinnedVersions = redactUnknown(
      input.pinnedVersions,
      'pinnedVersions',
      redactedFields,
      seen,
      0,
    ) as LedgerEventAppendInput['pinnedVersions']
  }

  let payload: Record<string, unknown> | null = null
  if (input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload)) {
    payload = redactUnknown(input.payload, 'payload', redactedFields, seen, 0) as Record<
      string,
      unknown
    >
  }

  const redactedList = Array.from(
    new Set([
      ...(Array.isArray(input.redactedFields) ? input.redactedFields : []),
      ...redactedFields,
    ]),
  ).sort()
  const gap: LedgerGapMarker | null =
    input.gap ??
    (redactedList.length > 0
      ? {
          code: 'redacted_secret',
          field: redactedList[0] ?? 'payload',
          message: `Sensitive content excluded prior to ledger persistence (${redactedList.length} field${redactedList.length === 1 ? '' : 's'}).`,
        }
      : null)

  return {
    sanitized: {
      ...input,
      summary: summaryRes.value,
      statedRationale,
      evidenceRefs,
      ...(pinnedVersions !== undefined ? { pinnedVersions } : {}),
      payload,
      gap,
      ...(redactedList.length > 0 ? { redactedFields: redactedList } : {}),
    },
    redactedFields: redactedList,
  }
}

export function buildIdempotencyKey(
  source: string,
  action: string,
  ...parts: Array<string | number | boolean | null | undefined>
): string {
  const normalized = [source, action, ...parts.map((p) => (p === null || p === undefined ? '' : String(p)))]
    .map((segment) => segment.trim().replace(/\s+/g, '_'))
    .join(':')
  if (normalized.length <= 160 && /^[A-Za-z0-9._:@/-]+$/.test(normalized)) {
    return normalized
  }
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 32)
  const prefix = `${source}:${action}`.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 64)
  return `${prefix}:${digest}`
}

export type PinnedVersionsContext = {
  profile?: Pick<ProfileConfig, 'id' | 'revision' | 'preset' | 'personality' | 'skills'> | null
  binding?: Pick<ProjectBindingConfig, 'flavour' | 'pinnedRevision'> | null
  assignmentFlavour?: string | null
  skills?: Record<string, string> | null
  model?: string | null
  policy?: string | null
  memorySnapshot?: string | null
  rubric?: string | null
}

export function buildPinnedVersions(ctx: PinnedVersionsContext): LedgerPinnedVersions {
  const skills: Record<string, string> = {}
  if (ctx.profile?.skills) {
    for (const s of ctx.profile.skills) {
      if (s && typeof s.id === 'string' && typeof s.version === 'string') {
        skills[s.id] = s.version
      }
    }
  }
  if (ctx.skills) {
    for (const [k, v] of Object.entries(ctx.skills)) {
      skills[k] = v
    }
  }

  const flavour =
    ctx.assignmentFlavour ??
    (ctx.binding?.flavour ? `${ctx.binding.flavour.id}@${ctx.binding.flavour.version}` : null)

  return {
    profile: ctx.profile ? `${ctx.profile.id}@r${ctx.profile.revision}` : null,
    personality: ctx.profile?.personality?.version ?? null,
    preset: ctx.profile?.preset ?? null,
    assignmentFlavour: flavour,
    skills: Object.keys(skills).length > 0 ? skills : null,
    model: ctx.model ?? null,
    policy:
      ctx.policy ??
      (ctx.binding?.pinnedRevision !== undefined && ctx.binding?.pinnedRevision !== null
        ? `registry@r${ctx.binding.pinnedRevision}`
        : null),
    memorySnapshot: ctx.memorySnapshot ?? null,
    rubric: ctx.rubric ?? null,
  }
}

export function createLedgerService(options: LedgerServiceOptions = {}): LedgerService {
  let store: GovernanceLedgerStore | null = options.store ?? null
  const clock = options.clock ?? Date.now
  const maxBufferedGaps = options.maxBufferedGaps ?? 200
  const pendingGaps: LedgerGapRecord[] = []

  function recordGap(
    input: LedgerEventAppendInput,
    code: LedgerGapMarker['code'],
    message: string,
  ): void {
    const gapRecord: LedgerGapRecord = {
      projectId: input.projectId,
      idempotencyKey: input.idempotencyKey,
      action: input.action,
      gap: {
        code,
        field: 'ledger_event',
        message,
      },
      timestamp: new Date(clock()).toISOString(),
    }
    pendingGaps.push(gapRecord)
    if (pendingGaps.length > maxBufferedGaps) {
      pendingGaps.shift()
    }
    try {
      options.onGap?.(gapRecord)
    } catch {
      // Gap callbacks must never break low-risk execution paths.
    }
  }

  function recordLedgerEvent(input: LedgerEventAppendInput): LedgerEvent | null {
    const { sanitized, redactedFields } = sanitizeLedgerInput({
      ...input,
      timestamp: input.timestamp ?? new Date(clock()).toISOString(),
    })

    if (!store) {
      if (sanitized.highRisk) {
        throw new LedgerUnavailableError(
          `High-risk action "${sanitized.action}" blocked: audit ledger store is unavailable.`,
          {
            projectId: sanitized.projectId,
            action: sanitized.action,
            idempotencyKey: sanitized.idempotencyKey,
          },
        )
      }
      recordGap(
        sanitized,
        'missing_upstream',
        `Ledger store unavailable while recording low-risk action "${sanitized.action}".`,
      )
      return null
    }

    try {
      const event = store.appendEvent(sanitized)
      if (redactedFields.length > 0) {
        const merged = Array.from(new Set([...(event.redactedFields ?? []), ...redactedFields])).sort()
        return {
          ...event,
          redactedFields: merged,
          gap: event.gap ?? sanitized.gap ?? null,
        }
      }
      return event
    } catch (err) {
      if (sanitized.highRisk) {
        const detail = err instanceof Error ? err.message : String(err)
        throw new LedgerUnavailableError(
          `High-risk action "${sanitized.action}" blocked: audit ledger write failed (${detail}).`,
          {
            projectId: sanitized.projectId,
            action: sanitized.action,
            idempotencyKey: sanitized.idempotencyKey,
            cause: err,
          },
        )
      }
      const detail = err instanceof Error ? err.message : String(err)
      recordGap(
        sanitized,
        'missing_upstream',
        `Ledger write failed for low-risk action "${sanitized.action}": ${detail}`,
      )
      return null
    }
  }

  return {
    setLedgerStore(next: GovernanceLedgerStore | null): void {
      store = next
    },
    getLedgerStore(): GovernanceLedgerStore | null {
      return store
    },
    hasStore(): boolean {
      return store !== null
    },
    appendEvent: recordLedgerEvent,
    recordLedgerEvent,
    getPendingGaps(): LedgerGapRecord[] {
      return [...pendingGaps]
    },
    clearPendingGaps(): void {
      pendingGaps.length = 0
    },
  }
}
