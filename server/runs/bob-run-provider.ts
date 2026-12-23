import { spawn } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { formatLogError, logError, logInfo, logWarn } from '../logger.ts'
import type { ControlRunState } from '../../contracts/run-control-v2.ts'
import {
  DamAdapterError,
  type RawDamAgent,
  type RawDamSession,
  validateAgentId,
} from '../dam/cli-adapter.ts'
import {
  prepareBobWorkspace,
  type LocalAgentContext,
} from './bob-workspace.ts'
import { buildStructuredPrompt } from './dam-run-provider.ts'
import type {
  ProviderCancelInput,
  ProviderCancelResult,
  ProviderReconcileInput,
  ProviderReconcileResult,
  ProviderSubmitInput,
  ProviderSubmitResult,
  ProviderUsageInput,
  ProviderUsageResult,
  ProviderUsageSnapshot,
  RunProviderAdapter,
} from './provider.ts'
import { sanitizeSummary } from './validation.ts'

export const DEFAULT_BOB_AGENTS = [
  'bob-manager',
  'bob-researcher',
  'bob-builder',
  'bob-reviewer',
] as const

export type BobProcessHandle = {
  kill(signal?: NodeJS.Signals): boolean
  onExit(cb: (code: number | null, signal: NodeJS.Signals | null) => void): void
  onStdout(cb: (chunk: string) => void): void
  onStderr(cb: (chunk: string) => void): void
}

export type BobProcessStarter = (
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
) => BobProcessHandle

export type BobSessionStateChangeEvent = {
  runId: string
  sessionId: string
  agentId: string
  state: ControlRunState
}

export type BobRunProviderOptions = {
  allowedAgentIds: readonly string[]
  bindingToAgentId?: Record<string, string>
  bobBin?: string
  workspaceRoot?: string
  projectWorkspaces?: Record<string, string>
  bindingWorkspaces?: Record<string, string>
  allowedWorkspaceRoots?: readonly string[]
  resolveProjectWorkspace?: (
    projectId: string,
  ) => { repoPath?: string; baseEnvPath?: string; conventionsSummary?: string } | undefined
  enableMcp?: boolean
  persistSessions?: boolean
  staleWorkspaceMaxAgeMs?: number
  onSessionStateChange?: (event: BobSessionStateChangeEvent) => void
  maxTurns?: number
  defaultTimeoutMs?: number
  starter?: BobProcessStarter
  clock?: () => number
}

export type BobRunProvider = RunProviderAdapter & {
  getObservedAgents(): RawDamAgent[]
  getObservedSessions(agentId: string): RawDamSession[]
  hasSession(sessionId: string): boolean
  isAllowedAgent(agentId: string): boolean
  registerAgent(agentId: string): void
}

const MAX_STDIO_BYTES = 5 * 1024 * 1024
const KILL_GRACE_MS = 1_000
const DEFAULT_TIMEOUT_MS = 180_000
const DEFAULT_STALE_WORKSPACE_MAX_AGE_MS = 60 * 60 * 1000
const SESSIONS_FILENAME = 'sessions.json'

type PersistedBobSession = {
  sessionId: string
  agentId: string
  runId: string
  state: ControlRunState
  startedAt: string
  updatedAt: string
  finalText?: string
  usage?: ProviderUsageSnapshot
  summary?: string
}

function isWithinRoot(targetPath: string, rootPath: string): boolean {
  const rel = relative(rootPath, targetPath)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function validateConfiguredWorkspace(
  rawPath: string,
  allowedRoots: readonly string[] | undefined,
): string {
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.includes('\0')) {
    throw new DamAdapterError('forbidden', 'Invalid configured Bob workspace path')
  }
  const resolved = resolve(trimmed)
  if (!existsSync(resolved)) {
    throw new DamAdapterError('cli_error', 'Configured Bob workspace directory does not exist')
  }
  let realTarget: string
  try {
    realTarget = realpathSync(resolved)
    if (!statSync(realTarget).isDirectory()) {
      throw new DamAdapterError('cli_error', 'Configured Bob workspace path is not a directory')
    }
  } catch (err) {
    if (err instanceof DamAdapterError) throw err
    throw new DamAdapterError('cli_error', 'Configured Bob workspace directory is inaccessible')
  }

  if (allowedRoots && allowedRoots.length > 0) {
    const allowed = allowedRoots.some((root) => {
      const trimmedRoot = root.trim()
      if (!trimmedRoot || trimmedRoot.includes('\0') || !existsSync(trimmedRoot)) return false
      try {
        const realRoot = realpathSync(resolve(trimmedRoot))
        return isWithinRoot(realTarget, realRoot)
      } catch {
        return false
      }
    })
    if (!allowed) {
      throw new DamAdapterError(
        'forbidden',
        'Configured Bob workspace is outside allowed workspace roots',
      )
    }
  }

  return realTarget
}

/**
 * Removes stale orphaned `goal-*` temp workspaces left behind under
 * `<workspaceRoot>/<agentId>/` by hard crashes (e.g. SIGKILL).
 */
export function sweepStaleGoalWorkspaces(
  workspaceRoot: string,
  options?: { maxAgeMs?: number; clock?: () => number },
): number {
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_STALE_WORKSPACE_MAX_AGE_MS
  const nowMs = (options?.clock ?? Date.now)()
  if (!existsSync(workspaceRoot)) return 0

  let removed = 0
  let agentEntries: string[]
  try {
    agentEntries = readdirSync(workspaceRoot)
  } catch {
    return 0
  }

  for (const agentEntry of agentEntries) {
    const agentPath = join(workspaceRoot, agentEntry)
    let agentStat
    try {
      agentStat = lstatSync(agentPath)
    } catch {
      continue
    }
    if (!agentStat.isDirectory() || agentStat.isSymbolicLink()) continue

    let childEntries: string[]
    try {
      childEntries = readdirSync(agentPath)
    } catch {
      continue
    }

    for (const childEntry of childEntries) {
      if (!childEntry.startsWith('goal-')) continue
      const childPath = join(agentPath, childEntry)
      let childStat
      try {
        childStat = lstatSync(childPath)
      } catch {
        continue
      }
      if (!childStat.isDirectory() || childStat.isSymbolicLink()) continue
      if (nowMs - childStat.mtimeMs < maxAgeMs) continue
      try {
        rmSync(childPath, { recursive: true, force: true, maxRetries: 3 })
        removed += 1
      } catch (err) {
        logWarn('bob_workspace_sweep_failed', { error: formatLogError(err) })
      }
    }
  }

  return removed
}

const MAX_STDERR_DIAGNOSTIC_BYTES = 4096

function extractDiagnosticStderr(chunks: string[]): string | null {
  const raw = chunks.join('')
  if (!raw.trim()) return null
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !/^\(node:\d+\)\s+ExperimentalWarning:/i.test(line) &&
        !/^\(Use `node --trace-warnings/i.test(line),
    )
  if (lines.length === 0) return null
  return formatLogError(lines.join(' | '), 320)
}

function classifyKnownBobStderr(chunks: string[]): string | null {
  const raw = chunks.join('')
  if (!raw) return null
  if (/BOB_API_KEY|Bob API key is required/i.test(raw)) {
    return 'BOB_API_KEY is required (set BOB_API_KEY in .env and restart Watchhouse)'
  }
  if (/--accept-license|license agreement/i.test(raw)) {
    return 'Bob license not accepted (run "bob --accept-license")'
  }
  if (/--team-id|team id.*required/i.test(raw)) {
    return 'Bob team ID required (--team-id)'
  }
  if (/ENOENT|command not found|not recognized as an internal/i.test(raw)) {
    return 'bob CLI binary not found on PATH'
  }
  if (/unauthorized|authentication|not logged in|invalid api key|\b401\b/i.test(raw)) {
    return 'Bob authentication failed — check BOB_API_KEY'
  }
  if (/rate limit|\b429\b|quota/i.test(raw)) {
    return 'Bob rate limit or quota exceeded'
  }
  return null
}

type BobRunState = {
  sessionId: string
  agentId: string
  runId: string
  state: ControlRunState
  startedAt: string
  updatedAt: string
  finalText?: string
  usage?: ProviderUsageSnapshot
  summary?: string
  handle: BobProcessHandle | null
  cancelled: boolean
  timedOut: boolean
  stdoutExceeded: boolean
  stdoutChunks: string[]
  stdoutBytes: number
  stderrChunks: string[]
  stderrDiagnosticBytes: number
  stderrBytes: number
  timeoutTimer?: ReturnType<typeof setTimeout>
  killTimer?: ReturnType<typeof setTimeout>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function looksLikeJsonObject(text: string): boolean {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*\n/i, '')
    .replace(/\n```$/, '')
    .trim()
  if (!cleaned.startsWith('{')) return false
  try {
    return isRecord(JSON.parse(cleaned))
  } catch {
    return false
  }
}

function readNonNegativeNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null
  }
  return value
}

const BOB_ACRONYMS: Record<string, string> = {
  ui: 'UI',
  qa: 'QA',
  api: 'API',
  cli: 'CLI',
  pr: 'PR',
  db: 'DB',
}

export function formatBobAgentLabel(agentId: string): string {
  const parts = agentId
    .trim()
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
  if (parts.length === 0) return agentId
  return parts
    .map((part) => {
      const lower = part.toLowerCase()
      return BOB_ACRONYMS[lower] ?? part[0].toUpperCase() + part.slice(1)
    })
    .join(' ')
}

/**
 * Default subprocess starter invoking `bob` directly (no shell) with ignored
 * stdin and piped stdout/stderr.
 */
export function defaultBobProcessStarter(
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
): BobProcessHandle {
  const SECRET_KEY_RE = /^(WATCHHOUSE_|DAM_|GH_TOKEN$|GITHUB_TOKEN$)/i
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !SECRET_KEY_RE.test(key)),
  )
  if (options.env) {
    for (const [key, value] of Object.entries(options.env)) {
      if (value !== undefined && !SECRET_KEY_RE.test(key)) {
        env[key] = value
      }
    }
  }
  const child = spawn(command, args, {
    cwd: options.cwd,
    // The local worker never needs the control plane's API or publication credentials.
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const exitListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = []
  let exited = false
  let exitCode: number | null = null
  let exitSignal: NodeJS.Signals | null = null

  function emitExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (exited) return
    exited = true
    exitCode = code
    exitSignal = signal
    for (const listener of exitListeners) {
      listener(code, signal)
    }
  }

  child.on('error', () => {
    emitExit(-1, null)
  })

  child.on('close', (code, signal) => {
    emitExit(code, signal)
  })

  return {
    kill(signal?: NodeJS.Signals): boolean {
      if (exited) return false
      return child.kill(signal)
    },
    onExit(cb): void {
      if (exited) {
        cb(exitCode, exitSignal)
        return
      }
      exitListeners.push(cb)
    },
    onStdout(cb): void {
      child.stdout?.on('data', (chunk: Buffer | string) => {
        cb(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
      })
    },
    onStderr(cb): void {
      child.stderr?.on('data', (chunk: Buffer | string) => {
        cb(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
      })
    },
  }
}

const BLOCKED_STATUS_RE = /^(?:max[_-]?turns|max[_-]?cost|interrupted|needs[_-]?input|blocked)$/i
const BLOCKED_TEXT_RE =
  /\b(?:cannot proceed|can't proceed|unable to complete|blocked on|need(?:s)? (?:more )?(?:context|clarification|information)|please provide|workspace is empty|no repository|missing required)\b/i

function detectBlockedOutput(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length >= 600) return null
  if (/^#\s/m.test(trimmed) || trimmed.includes('```')) return null
  if (trimmed.startsWith('--- ') || trimmed.includes('\n+++ ')) return null
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (isRecord(parsed)) return null
    } catch {
      // Not valid JSON; continue checking text.
    }
  }
  if (BLOCKED_TEXT_RE.test(trimmed)) {
    return sanitizeSummary(trimmed, 160) || 'Bob run is blocked awaiting input'
  }
  return null
}

function getStopReason(result: Record<string, unknown>): string | null {
  const candidates = [result.status, result.stop_reason, result.reason]
  for (const raw of candidates) {
    if (typeof raw === 'string' && BLOCKED_STATUS_RE.test(raw.trim())) {
      return raw.trim()
    }
  }
  return null
}

function parseBobResult(stdout: string): Record<string, unknown> | null {
  const lines = stdout.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const trimmed = lines[i].trim()
    if (!trimmed.startsWith('{')) continue
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (isRecord(parsed) && parsed.type === 'result') {
        return parsed
      }
    } catch {
      // Ignore malformed/non-result lines while scanning bottom-to-top.
    }
  }
  return null
}

function extractBobUsage(result: Record<string, unknown>): ProviderUsageSnapshot {
  const stats = isRecord(result.stats) ? result.stats : null
  const costUsd = stats ? readNonNegativeNumber(stats.session_costs) : null
  const costMicros = costUsd !== null ? Math.round(costUsd * 1_000_000) : 0

  let tokensUsed = 0
  if (stats) {
    const directTotal =
      readNonNegativeNumber(stats.total_tokens) ??
      readNonNegativeNumber(stats.totalTokens) ??
      readNonNegativeNumber(stats.tokens_used) ??
      readNonNegativeNumber(stats.tokensUsed)
    if (directTotal !== null) {
      tokensUsed = Math.round(directTotal)
    } else {
      const input =
        readNonNegativeNumber(stats.input_tokens) ??
        readNonNegativeNumber(stats.inputTokens)
      const output =
        readNonNegativeNumber(stats.output_tokens) ??
        readNonNegativeNumber(stats.outputTokens)
      const cacheRead =
        readNonNegativeNumber(stats.cache_read_tokens) ??
        readNonNegativeNumber(stats.cacheReadTokens) ??
        0
      const cacheWrite =
        readNonNegativeNumber(stats.cache_creation_tokens) ??
        readNonNegativeNumber(stats.cacheCreationTokens) ??
        0
      if (input !== null || output !== null || cacheRead > 0 || cacheWrite > 0) {
        tokensUsed = Math.round((input ?? 0) + (output ?? 0) + cacheRead + cacheWrite)
      }
    }
  }

  return {
    costMicros,
    tokensUsed,
    zeroCostModel: costMicros === 0,
  }
}

function isTerminalState(
  state: ControlRunState,
): state is 'completed' | 'failed' | 'cancelled' {
  return state === 'completed' || state === 'failed' || state === 'cancelled'
}

/**
 * Local Bob Shell execution provider implementing `RunProviderAdapter`.
 * Enforces an explicit `allowedAgentIds` allowlist, isolates per-agent
 * workspaces, caps stdio at 5 MB, enforces SIGTERM -> SIGKILL timeouts,
 * and parses `bob run --format json` output bottom-to-top for `type === 'result'`.
 */
export function createBobRunProvider(options: BobRunProviderOptions): BobRunProvider {
  const bobBin = options.bobBin?.trim() || 'bob'
  const workspaceRoot = options.workspaceRoot?.trim() || join(tmpdir(), 'watchhouse-bob')
  const projectWorkspaces = options.projectWorkspaces
  const bindingWorkspaces = options.bindingWorkspaces
  const allowedWorkspaceRoots = options.allowedWorkspaceRoots
  const resolveProjectWorkspace = options.resolveProjectWorkspace
  const enableMcp = Boolean(options.enableMcp)
  const persistSessions = options.persistSessions !== false
  const staleWorkspaceMaxAgeMs =
    options.staleWorkspaceMaxAgeMs ?? DEFAULT_STALE_WORKSPACE_MAX_AGE_MS
  const onSessionStateChange = options.onSessionStateChange
  const maxTurns = options.maxTurns
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS
  const starter = options.starter ?? defaultBobProcessStarter
  const clock = options.clock ?? (() => Date.now())
  const bindingToAgentId = options.bindingToAgentId

  const allowedAgentIds = new Set<string>()
  for (const rawId of options.allowedAgentIds) {
    allowedAgentIds.add(validateAgentId(rawId))
  }

  const sessions = new Map<string, BobRunState>()
  const sessionsFilePath = join(workspaceRoot, SESSIONS_FILENAME)

  function persistSessionsToDisk(): void {
    if (!persistSessions) return
    try {
      mkdirSync(workspaceRoot, { recursive: true, mode: 0o700 })
      const records: PersistedBobSession[] = []
      for (const s of sessions.values()) {
        records.push({
          sessionId: s.sessionId,
          agentId: s.agentId,
          runId: s.runId,
          state: s.state,
          startedAt: s.startedAt,
          updatedAt: s.updatedAt,
          ...(s.finalText !== undefined ? { finalText: s.finalText } : {}),
          ...(s.usage ? { usage: s.usage } : {}),
          ...(s.summary !== undefined ? { summary: s.summary } : {}),
        })
      }
      const tmpPath = `${sessionsFilePath}.tmp-${process.pid}-${clock()}`
      writeFileSync(tmpPath, JSON.stringify(records), { mode: 0o600 })
      renameSync(tmpPath, sessionsFilePath)
    } catch (err) {
      logWarn('bob_session_persist_failed', { error: formatLogError(err) })
    }
  }

  function loadAndRecoverPersistedSessions(): void {
    if (!persistSessions || !existsSync(sessionsFilePath)) return
    try {
      const raw = readFileSync(sessionsFilePath, 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return
      const nowIso = new Date(clock()).toISOString()
      let dirty = false
      for (const item of parsed) {
        if (!isRecord(item)) continue
        if (
          typeof item.sessionId !== 'string' ||
          typeof item.agentId !== 'string' ||
          typeof item.runId !== 'string' ||
          typeof item.state !== 'string' ||
          typeof item.startedAt !== 'string' ||
          typeof item.updatedAt !== 'string'
        ) {
          continue
        }
        let state = item.state as ControlRunState
        let updatedAt = item.updatedAt
        let summary = typeof item.summary === 'string' ? item.summary : undefined
        if (!isTerminalState(state) && state !== 'blocked') {
          state = 'failed'
          updatedAt = nowIso
          summary = 'Bob run interrupted by server restart'
          dirty = true
        }
        const usage =
          isRecord(item.usage) &&
          typeof item.usage.costMicros === 'number' &&
          typeof item.usage.tokensUsed === 'number' &&
          typeof item.usage.zeroCostModel === 'boolean'
            ? {
                costMicros: item.usage.costMicros,
                tokensUsed: item.usage.tokensUsed,
                zeroCostModel: item.usage.zeroCostModel,
              }
            : undefined
        sessions.set(item.sessionId, {
          sessionId: item.sessionId,
          agentId: item.agentId,
          runId: item.runId,
          state,
          startedAt: item.startedAt,
          updatedAt,
          ...(typeof item.finalText === 'string' ? { finalText: item.finalText } : {}),
          ...(usage ? { usage } : {}),
          ...(summary !== undefined ? { summary } : {}),
          handle: null,
          cancelled: state === 'cancelled',
          timedOut: false,
          stdoutExceeded: false,
          stdoutChunks: [],
          stdoutBytes: 0,
          stderrChunks: [],
          stderrDiagnosticBytes: 0,
          stderrBytes: 0,
        })
      }
      if (dirty) {
        persistSessionsToDisk()
      }
    } catch (err) {
      logWarn('bob_session_load_failed', { error: formatLogError(err) })
    }
  }

  function notifyStateChange(state: BobRunState): void {
    persistSessionsToDisk()
    if (!onSessionStateChange) return
    try {
      onSessionStateChange({
        runId: state.runId,
        sessionId: state.sessionId,
        agentId: state.agentId,
        state: state.state,
      })
    } catch {
      // Never let a listener failure break exit cleanup.
    }
  }

  // Startup maintenance: sweep stale hard-crashed goal-* temp workspaces and recover orphaned sessions.
  sweepStaleGoalWorkspaces(workspaceRoot, { maxAgeMs: staleWorkspaceMaxAgeMs, clock })
  loadAndRecoverPersistedSessions()

  function resolveAllowedAgentId(bindingId: string, explicitAgentId?: string): string {
    let candidate: string | undefined
    if (explicitAgentId !== undefined && explicitAgentId.trim().length > 0) {
      candidate = explicitAgentId
    } else if (
      bindingToAgentId &&
      Object.prototype.hasOwnProperty.call(bindingToAgentId, bindingId)
    ) {
      candidate = bindingToAgentId[bindingId]
    } else if (allowedAgentIds.has(bindingId.trim())) {
      candidate = bindingId.trim()
    }

    if (candidate === undefined) {
      throw new DamAdapterError('forbidden', 'Bob agent is not in the configured allowlist')
    }

    const safeAgentId = validateAgentId(candidate)
    if (!allowedAgentIds.has(safeAgentId)) {
      throw new DamAdapterError('forbidden', 'Bob agent is not in the configured allowlist')
    }
    return safeAgentId
  }

  function clearTimers(state: BobRunState): void {
    if (state.timeoutTimer) {
      clearTimeout(state.timeoutTimer)
      state.timeoutTimer = undefined
    }
    if (state.killTimer) {
      clearTimeout(state.killTimer)
      state.killTimer = undefined
    }
  }

  function stopProcess(state: BobRunState): void {
    const handle = state.handle
    if (!handle) return
    try {
      handle.kill('SIGTERM')
    } catch {
      // Ignore kill errors if process already exited.
    }
    if (state.killTimer) return
    state.killTimer = setTimeout(() => {
      state.killTimer = undefined
      const currentHandle = state.handle
      if (!currentHandle) return
      try {
        currentHandle.kill('SIGKILL')
      } catch {
        // Ignore kill errors if process already exited.
      }
    }, KILL_GRACE_MS)
    state.killTimer.unref?.()
  }

  function resolveSessionId(damSessionId: string | null | undefined, runId: string): string {
    return damSessionId ?? `bob-${runId}`
  }

  return {
    async submit(input: ProviderSubmitInput): Promise<ProviderSubmitResult> {
      const safeAgentId = resolveAllowedAgentId(input.bindingId, input.damAgentId)
      const prompt = buildStructuredPrompt(input)
      const bindingWorkspace =
        bindingWorkspaces && Object.prototype.hasOwnProperty.call(bindingWorkspaces, input.bindingId)
          ? bindingWorkspaces[input.bindingId]
          : undefined
      const staticProjectWorkspace =
        projectWorkspaces && Object.prototype.hasOwnProperty.call(projectWorkspaces, input.projectId)
          ? projectWorkspaces[input.projectId]
          : undefined
      const wildcardProjectWorkspace =
        projectWorkspaces && Object.prototype.hasOwnProperty.call(projectWorkspaces, '*')
          ? projectWorkspaces['*']
          : undefined
      const managedWorkspace =
        !bindingWorkspace && !staticProjectWorkspace && resolveProjectWorkspace
          ? resolveProjectWorkspace(input.projectId)
          : undefined
      const configuredWorkspace =
        bindingWorkspace ??
        staticProjectWorkspace ??
        managedWorkspace?.repoPath ??
        wildcardProjectWorkspace

      const effectiveAllowedRoots =
        managedWorkspace?.repoPath &&
        configuredWorkspace === managedWorkspace.repoPath &&
        allowedWorkspaceRoots &&
        allowedWorkspaceRoots.length > 0
          ? [...allowedWorkspaceRoots, workspaceRoot]
          : allowedWorkspaceRoots

      const validatedConfiguredWorkspace =
        configuredWorkspace !== undefined
          ? validateConfiguredWorkspace(configuredWorkspace, effectiveAllowedRoots)
          : undefined
      const rawAgentContext = (
        input as ProviderSubmitInput & { agentContext?: LocalAgentContext }
      ).agentContext
      const preparedWorkspace = prepareBobWorkspace({
        workspaceRoot,
        configuredWorkspace: validatedConfiguredWorkspace,
        projectId: input.projectId,
        bindingId: input.bindingId,
        pinnedRevision: input.pinnedRevision,
        agentId: safeAgentId,
        memoryContext: input.memoryContext,
        agentContext: rawAgentContext,
        conventionsSummary: managedWorkspace?.conventionsSummary,
        sharedBaseVenvPath: managedWorkspace?.baseEnvPath,
      })
      const agentWorkspace = preparedWorkspace.workspacePath
      const sharedBaseVenvPath = managedWorkspace?.baseEnvPath
      const baseVenvBin = sharedBaseVenvPath ? join(sharedBaseVenvPath, 'bin') : null
      const spawnEnvOverrides: NodeJS.ProcessEnv | undefined =
        sharedBaseVenvPath &&
        baseVenvBin &&
        existsSync(baseVenvBin) &&
        !existsSync(join(agentWorkspace, '.venv', 'bin'))
          ? {
              VIRTUAL_ENV: sharedBaseVenvPath,
              PATH: process.env.PATH ? `${baseVenvBin}:${process.env.PATH}` : baseVenvBin,
            }
          : undefined
      const sessionId = `bob-${input.runId}`
      const nowIso = new Date(clock()).toISOString()

      const disabledToolGroups = enableMcp ? 'subagent' : 'subagent,mcp'
      const args = [
        'run',
        '--format',
        'json',
        '--trust',
        '--disable-tool-groups',
        disabledToolGroups,
        ...(!enableMcp ? ['--disable-mcp'] : []),
        '--disable-subagents',
        ...(input.maxCostUsd && input.maxCostUsd > 0 && Number.isFinite(input.maxCostUsd)
          ? ['--max-cost', String(input.maxCostUsd)]
          : []),
        ...(maxTurns !== undefined ? ['--max-turns', String(maxTurns)] : []),
        '--log-level',
        'error',
        '--workspace',
        agentWorkspace,
        '--',
        prompt,
      ]

      const state: BobRunState = {
        sessionId,
        agentId: safeAgentId,
        runId: input.runId,
        state: 'running',
        startedAt: nowIso,
        updatedAt: nowIso,
        summary: 'Submitted to local Bob Shell',
        handle: null,
        cancelled: false,
        timedOut: false,
        stdoutExceeded: false,
        stdoutChunks: [],
        stdoutBytes: 0,
        stderrChunks: [],
        stderrDiagnosticBytes: 0,
        stderrBytes: 0,
      }
      sessions.set(sessionId, state)
      persistSessionsToDisk()

      let handle: BobProcessHandle
      try {
        handle = starter(
          bobBin,
          args,
          spawnEnvOverrides ? { cwd: agentWorkspace, env: spawnEnvOverrides } : { cwd: agentWorkspace },
        )
      } catch (err) {
        state.state = 'failed'
        state.updatedAt = new Date(clock()).toISOString()
        state.summary = 'Failed to start local Bob Shell process'
        logError(
          'bob_run_spawn_failed',
          {
            runId: input.runId,
            sessionId,
            agentId: safeAgentId,
            projectId: input.projectId,
            error: formatLogError(err),
          },
          clock,
        )
        persistSessionsToDisk()
        throw new DamAdapterError('cli_error', 'Failed to start local Bob Shell process')
      }

      logInfo(
        'bob_run_started',
        {
          runId: input.runId,
          sessionId,
          agentId: safeAgentId,
          projectId: input.projectId,
        },
        clock,
      )

      state.handle = handle

      state.timeoutTimer = setTimeout(() => {
        state.timeoutTimer = undefined
        if (state.cancelled || isTerminalState(state.state)) return
        state.timedOut = true
        stopProcess(state)
      }, Math.max(1, defaultTimeoutMs))
      state.timeoutTimer.unref?.()

      handle.onStdout((chunk: string) => {
        const bytes = Buffer.byteLength(chunk, 'utf8')
        state.stdoutBytes += bytes
        if (state.stdoutBytes > MAX_STDIO_BYTES) {
          if (!state.stdoutExceeded) {
            state.stdoutExceeded = true
            stopProcess(state)
          }
          return
        }
        state.stdoutChunks.push(chunk)
      })

      handle.onStderr((chunk: string) => {
        const bytes = Buffer.byteLength(chunk, 'utf8')
        state.stderrBytes += bytes
        if (state.stderrDiagnosticBytes < MAX_STDERR_DIAGNOSTIC_BYTES) {
          state.stderrChunks.push(chunk)
          state.stderrDiagnosticBytes += bytes
        }
        if (state.stderrBytes > MAX_STDIO_BYTES) {
          stopProcess(state)
        }
      })

      handle.onExit((exitCode, signal) => {
        clearTimers(state)
        state.handle = null
        state.updatedAt = new Date(clock()).toISOString()
        const diagnosticStderr = extractDiagnosticStderr(state.stderrChunks)
        const knownCause = classifyKnownBobStderr(state.stderrChunks)
        state.stderrChunks = []
        state.stderrDiagnosticBytes = 0

        if (state.cancelled) {
          state.state = 'cancelled'
          state.summary = 'Bob run cancelled'
          logInfo(
            'bob_run_cancelled',
            {
              runId: state.runId,
              sessionId: state.sessionId,
              agentId: state.agentId,
            },
            clock,
          )
          notifyStateChange(state)
          return
        }

        if (state.timedOut) {
          state.state = 'failed'
          state.summary = 'Bob run timed out'
          logError(
            'bob_run_failed',
            {
              runId: state.runId,
              sessionId: state.sessionId,
              agentId: state.agentId,
              exitCode,
              signal: signal ?? undefined,
              summary: state.summary,
              stderr: diagnosticStderr ?? undefined,
            },
            clock,
          )
          notifyStateChange(state)
          return
        }

        if (state.stdoutExceeded) {
          state.state = 'failed'
          state.summary = 'Bob run stdout exceeded size cap'
          logError(
            'bob_run_failed',
            {
              runId: state.runId,
              sessionId: state.sessionId,
              agentId: state.agentId,
              exitCode,
              signal: signal ?? undefined,
              summary: state.summary,
              stderr: diagnosticStderr ?? undefined,
            },
            clock,
          )
          notifyStateChange(state)
          return
        }

        const result = parseBobResult(state.stdoutChunks.join(''))
        if (result) {
          state.usage = extractBobUsage(result)
        }

        const stopReason = result ? getStopReason(result) : null
        if (stopReason && exitCode === 0) {
          const excerpt =
            result && typeof result.last_message === 'string' && result.last_message.trim()
              ? `: ${sanitizeSummary(result.last_message.trim(), 100)}`
              : ''
          state.state = 'blocked'
          state.finalText =
            result && typeof result.last_message === 'string' ? result.last_message : undefined
          state.summary = sanitizeSummary(
            `Bob run stopped before completing (${stopReason})${excerpt}`,
            160,
          )
          logWarn(
            'bob_run_blocked',
            {
              runId: state.runId,
              sessionId: state.sessionId,
              agentId: state.agentId,
              summary: state.summary,
            },
            clock,
          )
          notifyStateChange(state)
          return
        }

        if (
          exitCode === 0 &&
          result !== null &&
          result.status === 'success' &&
          typeof result.last_message === 'string'
        ) {
          const trimmedMessage = result.last_message.trim()
          if (!trimmedMessage) {
            state.state = 'failed'
            state.summary = 'Bob run returned empty output'
            logError(
              'bob_run_failed',
              {
                runId: state.runId,
                sessionId: state.sessionId,
                agentId: state.agentId,
                exitCode,
                summary: state.summary,
                stderr: diagnosticStderr ?? undefined,
              },
              clock,
            )
            notifyStateChange(state)
            return
          }
          const maxCostUsd = input.maxCostUsd
          const hitMaxCost = Boolean(
            maxCostUsd &&
              maxCostUsd > 0 &&
              Number.isFinite(maxCostUsd) &&
              state.usage &&
              state.usage.costMicros >= Math.round(maxCostUsd * 1_000_000),
          )
          const expectsJsonStage =
            input.planning?.stage === 'manage' ||
            input.planning?.stage === 'spec' ||
            input.planning?.stage === 'implement' ||
            input.planning?.stage === 'issue_revision' ||
            input.planning?.stage === 'pr_review'
          const truncatedToolOutput =
            /^Contents of file\b/i.test(trimmedMessage) ||
            (expectsJsonStage && !looksLikeJsonObject(trimmedMessage))
          if (hitMaxCost && truncatedToolOutput) {
            state.state = 'failed'
            state.finalText = result.last_message
            state.summary = `Bob run hit per-run cost limit ($${maxCostUsd!.toFixed(2)}) before finishing — raise Spend per run in Configure manager.`
            logError(
              'bob_run_failed',
              {
                runId: state.runId,
                sessionId: state.sessionId,
                agentId: state.agentId,
                exitCode,
                maxCostUsd,
                costMicros: state.usage?.costMicros,
                summary: state.summary,
              },
              clock,
            )
            notifyStateChange(state)
            return
          }
          const blockedSummary = detectBlockedOutput(trimmedMessage)
          if (blockedSummary) {
            state.state = 'blocked'
            state.finalText = result.last_message
            state.summary = blockedSummary
            logWarn(
              'bob_run_blocked',
              {
                runId: state.runId,
                sessionId: state.sessionId,
                agentId: state.agentId,
                summary: state.summary,
              },
              clock,
            )
            notifyStateChange(state)
            return
          }
          state.state = 'completed'
          state.finalText = result.last_message
          state.summary = input.planning?.managerId
            ? 'Managed Bob run completed'
            : sanitizeSummary(trimmedMessage, 160) || 'Bob run completed'
          logInfo(
            'bob_run_completed',
            {
              runId: state.runId,
              sessionId: state.sessionId,
              agentId: state.agentId,
              durationMs: Math.max(0, clock() - Date.parse(state.startedAt)),
              costMicros: state.usage?.costMicros,
              tokensUsed: state.usage?.tokensUsed,
            },
            clock,
          )
          notifyStateChange(state)
          return
        }

        state.state = 'failed'
        if (exitCode !== 0) {
          const reason = exitCode !== null ? `exit ${exitCode}` : `signal ${signal ?? 'unknown'}`
          state.summary = knownCause
            ? sanitizeSummary(`Bob run failed (${reason}): ${knownCause}`, 180)
            : `Bob run failed (${reason})`
        } else if (result === null) {
          state.summary = 'Bob run returned malformed output'
        } else if (stopReason) {
          state.summary = sanitizeSummary(`Bob run stopped before completing (${stopReason})`, 160)
        } else if (result.status !== 'success') {
          const statusText = sanitizeSummary(String(result.status ?? 'unknown'), 40)
          state.summary = `Bob run failed (status ${statusText})`
        } else {
          state.summary = 'Bob run result missing last_message'
        }
        logError(
          'bob_run_failed',
          {
            runId: state.runId,
            sessionId: state.sessionId,
            agentId: state.agentId,
            exitCode,
            signal: signal ?? undefined,
            summary: state.summary,
            stderr: diagnosticStderr ?? undefined,
          },
          clock,
        )
        notifyStateChange(state)
      })

      return {
        accepted: true,
        damSessionId: sessionId,
        summary: 'Submitted to local Bob Shell',
      }
    },

    async cancel(input: ProviderCancelInput): Promise<ProviderCancelResult> {
      const sessionId = resolveSessionId(input.damSessionId, input.runId)
      const state = sessions.get(sessionId)
      if (!state) {
        return {
          confirmed: false,
          timedOut: false,
          summary: 'Unknown Bob session',
        }
      }

      const confirmedAt = new Date(clock()).toISOString()
      if (isTerminalState(state.state)) {
        return {
          confirmed: true,
          terminalState: state.state,
          confirmedAt,
        }
      }

      state.cancelled = true
      state.state = 'cancelled'
      state.updatedAt = confirmedAt
      state.summary = 'Bob run cancelled'
      persistSessionsToDisk()
      stopProcess(state)

      return {
        confirmed: true,
        terminalState: 'cancelled',
        confirmedAt,
      }
    },

    async reconcile(input: ProviderReconcileInput): Promise<ProviderReconcileResult> {
      const sessionId = resolveSessionId(input.damSessionId, input.runId)
      const state = sessions.get(sessionId)
      if (!state) {
        return {
          found: false,
          damSessionId: null,
          state: 'unknown',
        }
      }

      return {
        found: true,
        damSessionId: state.sessionId,
        state: state.state,
        ...(state.finalText !== undefined ? { finalText: state.finalText } : {}),
        ...(state.usage ? { usage: { ...state.usage } } : {}),
        ...(state.summary ? { summary: state.summary } : {}),
      }
    },

    async getUsage(input: ProviderUsageInput): Promise<ProviderUsageResult> {
      const sessionId = resolveSessionId(input.damSessionId, input.runId)
      const state = sessions.get(sessionId)
      if (state?.usage) {
        return { ...state.usage }
      }
      return {
        costMicros: 0,
        tokensUsed: 0,
        zeroCostModel: true,
      }
    },

    getObservedAgents(): RawDamAgent[] {
      const agents: RawDamAgent[] = []
      for (const id of allowedAgentIds) {
        let hasRunning = false
        for (const session of sessions.values()) {
          if (session.agentId === id && session.state === 'running') {
            hasRunning = true
            break
          }
        }
        agents.push({
          id,
          name: formatBobAgentLabel(id),
          state: hasRunning ? 'running' : 'idle',
          disabled: false,
          overBudget: false,
        })
      }
      return agents
    },

    getObservedSessions(agentId: string): RawDamSession[] {
      const observed: RawDamSession[] = []
      for (const session of sessions.values()) {
        if (session.agentId !== agentId) continue
        observed.push({
          sessionId: session.sessionId,
          agentId: session.agentId,
          running: session.state === 'running',
          runStartedAt: session.startedAt,
          createdAt: session.startedAt,
          updatedAt: session.updatedAt,
          state: session.state,
          title: null,
        })
      }
      return observed
    },

    hasSession(sessionId: string): boolean {
      return sessions.has(sessionId)
    },

    isAllowedAgent(agentId: string): boolean {
      if (typeof agentId !== 'string') return false
      return allowedAgentIds.has(agentId.trim())
    },

    registerAgent(agentId: string): void {
      allowedAgentIds.add(validateAgentId(agentId))
    },
  }
}
