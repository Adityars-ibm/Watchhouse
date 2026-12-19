import { spawn } from 'node:child_process'

export type CliRunOptions = {
  timeoutMs: number
  signal?: AbortSignal
}

export type CliRunResult = {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut?: boolean
  aborted?: boolean
}

export type CliRunner = (
  args: string[],
  options: CliRunOptions,
) => Promise<CliRunResult>

export type DamAdapterLogEvent = {
  level: 'info' | 'warn' | 'error'
  event: string
  command?: string
  durationMs?: number
  exitCode?: number | null
  errorCode?: DamAdapterErrorCode
  cliVersion?: string | null
  serverVersion?: string | null
  count?: number
}

export type DamAdapterLogger = (event: DamAdapterLogEvent) => void

export type DamAdapterErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'timeout'
  | 'malformed'
  | 'cli_error'
  | 'invalid_input'

export class DamAdapterError extends Error {
  readonly code: DamAdapterErrorCode

  constructor(code: DamAdapterErrorCode, message: string) {
    super(message)
    this.name = 'DamAdapterError'
    this.code = code
  }
}

export type RawDamAgent = {
  id: string
  name: string
  state?: string
  disabled?: boolean
  overBudget?: boolean
  stopRequested?: boolean
}

export type RawDamApproval = {
  id?: string
  agentId?: string
  agent?: string
  kind?: string
  type?: string
  category?: string
  status?: string
  createdAt?: string
}

export type RawDamSession = {
  sessionId: string
  agentId?: string
  running?: boolean
  runStartedAt?: string | null
  createdAt?: string | null
  updatedAt?: string | null
  state?: string
  // Present in CLI output but MUST NEVER be forwarded or logged.
  title?: string | null
}

const MAX_STDIO_BYTES = 5 * 1024 * 1024
const AGENT_ID_CONTROL_RE = /[\s\x00-\x1f\x7f]/
const VERSION_SKEW_RE =
  /CLI\s+(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)\s+is behind.*?(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)/i
const SEMVER_RE = /\b(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)\b/

export function validateServerUrl(rawUrl: string): string {
  const trimmed = rawUrl?.trim() ?? ''
  if (!trimmed || !URL.canParse(trimmed)) {
    throw new DamAdapterError(
      'invalid_input',
      'DAM server URL must be a valid HTTPS base URL',
    )
  }
  const parsed = new URL(trimmed)
  if (parsed.protocol !== 'https:') {
    throw new DamAdapterError(
      'invalid_input',
      'DAM server URL must use HTTPS',
    )
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new DamAdapterError(
      'invalid_input',
      'DAM server URL must not contain credentials, path, query, or fragment',
    )
  }
  return parsed.origin
}

export function validateAgentId(rawId: string): string {
  const id = rawId?.trim() ?? ''
  if (!id || id.startsWith('-') || AGENT_ID_CONTROL_RE.test(id)) {
    throw new DamAdapterError(
      'invalid_input',
      'Agent ID must be a non-empty opaque identifier',
    )
  }
  return id
}

function defaultLogger(_event: DamAdapterLogEvent): void {
  // Silent by default so tests stay quiet; server/index.ts supplies a redacted logger.
}

/**
 * Default subprocess runner invoking `dam` directly (no shell) with bounded
 * timeout, AbortSignal support, and capped stdio buffers.
 */
export function defaultCliRunner(
  args: string[],
  options: CliRunOptions,
): Promise<CliRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('dam', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdoutBytes = 0
    let stderrBytes = 0
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let settled = false
    let timedOut = false
    let aborted = false
    let killTimer: ReturnType<typeof setTimeout> | undefined

    function stopChild(): void {
      if (child.killed) return
      child.kill('SIGTERM')
      killTimer = setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL')
      }, 1_000)
      killTimer.unref?.()
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true
      stopChild()
    }, Math.max(1, options.timeoutMs))
    timeoutTimer.unref?.()

    const onAbort = (): void => {
      aborted = true
      stopChild()
    }
    if (options.signal) {
      if (options.signal.aborted) {
        onAbort()
      } else {
        options.signal.addEventListener('abort', onAbort, { once: true })
      }
    }

    function cleanup(): void {
      clearTimeout(timeoutTimer)
      if (killTimer) clearTimeout(killTimer)
      options.signal?.removeEventListener('abort', onAbort)
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_STDIO_BYTES) {
        stopChild()
        if (!settled) {
          settled = true
          cleanup()
          reject(new DamAdapterError('malformed', 'CLI stdout exceeded size cap'))
        }
        return
      }
      stdoutChunks.push(chunk)
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length
      if (stderrBytes <= MAX_STDIO_BYTES) {
        stderrChunks.push(chunk)
      }
    })

    child.on('error', () => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ stdout: '', stderr: 'spawn_error', exitCode: -1 })
    })

    child.on('close', (code) => {
      if (settled) return
      settled = true
      cleanup()
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        exitCode: code,
        timedOut,
        aborted,
      })
    })
  })
}

function classifyFailure(stderr: string, exitCode: number | null): DamAdapterErrorCode {
  const lower = stderr.toLowerCase()
  if (
    /\b401\b/.test(lower) ||
    lower.includes('unauthorized') ||
    lower.includes('unauthenticated') ||
    lower.includes('not logged in') ||
    lower.includes('login required') ||
    lower.includes('invalid token')
  ) {
    return 'unauthorized'
  }
  if (
    /\b403\b/.test(lower) ||
    lower.includes('forbidden') ||
    lower.includes('access denied') ||
    lower.includes('permission denied') ||
    lower.includes('revoked')
  ) {
    return 'forbidden'
  }
  if (exitCode === null) return 'timeout'
  return 'cli_error'
}

export type DamCliAdapterOptions = {
  serverUrl: string
  runner?: CliRunner
  logger?: DamAdapterLogger
  defaultTimeoutMs?: number
}

export type DamCliAdapter = {
  listAgents(options?: Partial<CliRunOptions>): Promise<RawDamAgent[]>
  listPendingApprovals(options?: Partial<CliRunOptions>): Promise<RawDamApproval[]>
  listSessions(agentId: string, options?: Partial<CliRunOptions>): Promise<RawDamSession[]>
  getCliVersion(options?: Partial<CliRunOptions>): Promise<string | null>
  getDetectedVersions(): { cliVersion: string | null; serverVersion: string | null }
}

/**
 * Strictly read-only DAM CLI adapter. Only invokes allowlisted `--json` read
 * subcommands (`agent list`, `approval list --status pending`, `session list`)
 * plus `--version`. Never invokes `run`, `cancel`, `approve`, `deny`, or
 * `session show`.
 */
export function createDamCliAdapter(options: DamCliAdapterOptions): DamCliAdapter {
  const serverUrl = validateServerUrl(options.serverUrl)
  const runner = options.runner ?? defaultCliRunner
  const logger = options.logger ?? defaultLogger
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 10_000

  let detectedCliVersion: string | null = null
  let detectedServerVersion: string | null = null

  function inspectStderrVersions(stderr: string, command: string): void {
    if (!stderr) return
    const skew = VERSION_SKEW_RE.exec(stderr)
    if (skew) {
      detectedCliVersion = skew[1]
      detectedServerVersion = skew[2]
      logger({
        level: 'warn',
        event: 'dam_cli_version_skew',
        command,
        cliVersion: skew[1],
        serverVersion: skew[2],
      })
    }
  }

  async function runJsonArray<T>(
    commandLabel: string,
    args: string[],
    override?: Partial<CliRunOptions>,
  ): Promise<T[]> {
    const timeoutMs = override?.timeoutMs ?? defaultTimeoutMs
    const started = Date.now()
    let result: CliRunResult
    try {
      result = await runner(args, { timeoutMs, signal: override?.signal })
    } catch (err) {
      const durationMs = Date.now() - started
      if (err instanceof DamAdapterError) {
        logger({
          level: 'error',
          event: 'dam_cli_failed',
          command: commandLabel,
          durationMs,
          errorCode: err.code,
        })
        throw err
      }
      logger({
        level: 'error',
        event: 'dam_cli_failed',
        command: commandLabel,
        durationMs,
        errorCode: 'cli_error',
      })
      throw new DamAdapterError('cli_error', 'DAM CLI invocation failed')
    }

    const durationMs = Date.now() - started
    inspectStderrVersions(result.stderr, commandLabel)

    if (result.timedOut || result.aborted) {
      logger({
        level: 'warn',
        event: 'dam_cli_timeout',
        command: commandLabel,
        durationMs,
        exitCode: result.exitCode,
        errorCode: 'timeout',
      })
      throw new DamAdapterError('timeout', 'DAM CLI command timed out')
    }

    if (result.exitCode !== 0) {
      const code = classifyFailure(result.stderr, result.exitCode)
      logger({
        level: 'warn',
        event: 'dam_cli_exit_nonzero',
        command: commandLabel,
        durationMs,
        exitCode: result.exitCode,
        errorCode: code,
      })
      throw new DamAdapterError(code, 'DAM CLI read failed')
    }

    // Parse stdout strictly; stderr warnings (e.g., CLI 0.3.5 vs server 0.3.7) never pollute JSON.
    let parsed: unknown
    try {
      parsed = JSON.parse(result.stdout)
    } catch {
      logger({
        level: 'error',
        event: 'dam_cli_malformed_json',
        command: commandLabel,
        durationMs,
        exitCode: result.exitCode,
        errorCode: 'malformed',
      })
      throw new DamAdapterError('malformed', 'DAM CLI returned invalid JSON')
    }

    if (!Array.isArray(parsed)) {
      logger({
        level: 'error',
        event: 'dam_cli_malformed_shape',
        command: commandLabel,
        durationMs,
        exitCode: result.exitCode,
        errorCode: 'malformed',
      })
      throw new DamAdapterError('malformed', 'DAM CLI returned unexpected JSON shape')
    }

    logger({
      level: 'info',
      event: 'dam_cli_ok',
      command: commandLabel,
      durationMs,
      exitCode: result.exitCode,
      count: parsed.length,
    })

    return parsed as T[]
  }

  return {
    listAgents(override?: Partial<CliRunOptions>): Promise<RawDamAgent[]> {
      return runJsonArray<RawDamAgent>(
        'agent list',
        ['agent', 'list', '--server', serverUrl, '--json'],
        override,
      )
    },

    listPendingApprovals(override?: Partial<CliRunOptions>): Promise<RawDamApproval[]> {
      return runJsonArray<RawDamApproval>(
        'approval list',
        ['approval', 'list', '--status', 'pending', '--server', serverUrl, '--json'],
        override,
      )
    },

    listSessions(agentId: string, override?: Partial<CliRunOptions>): Promise<RawDamSession[]> {
      const safeAgentId = validateAgentId(agentId)
      return runJsonArray<RawDamSession>(
        'session list',
        ['session', 'list', safeAgentId, '--server', serverUrl, '--json'],
        override,
      )
    },

    async getCliVersion(override?: Partial<CliRunOptions>): Promise<string | null> {
      try {
        const result = await runner(['--version'], {
          timeoutMs: override?.timeoutMs ?? Math.min(defaultTimeoutMs, 5_000),
          signal: override?.signal,
        })
        if (result.exitCode === 0) {
          const match = SEMVER_RE.exec(result.stdout)
          if (match) {
            detectedCliVersion = match[1]
            return match[1]
          }
        }
      } catch {
        // Non-fatal; health reports null.
      }
      return detectedCliVersion
    },

    getDetectedVersions() {
      return {
        cliVersion: detectedCliVersion,
        serverVersion: detectedServerVersion,
      }
    },
  }
}
