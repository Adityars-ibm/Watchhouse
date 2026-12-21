import { spawn } from 'node:child_process'
import type { BobRunProvider } from '../runs/bob-run-provider.ts'
import type {
  CliRunOptions,
  DamCliAdapter,
  RawDamAgent,
  RawDamApproval,
  RawDamSession,
} from './cli-adapter.ts'

export type BobCliAdapterOptions = {
  provider: BobRunProvider
  getVersion?: () => Promise<string | null>
}

const DEFAULT_VERSION_TIMEOUT_MS = 5_000
const SEMVER_RE = /\b(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)\b/

function defaultGetBobVersion(timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false
    let stdout = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    let killTimer: ReturnType<typeof setTimeout> | undefined

    const finish = (value: string | null): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      resolve(value)
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn('bob', ['--version'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    } catch {
      finish(null)
      return
    }

    timer = setTimeout(() => {
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore kill error.
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // Ignore kill error.
        }
      }, 1_000)
      killTimer.unref?.()
      finish(null)
    }, Math.max(1, timeoutMs))
    timer.unref?.()

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (stdout.length < 4096) {
        stdout += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      }
    })

    child.on('error', () => {
      finish(null)
    })

    child.on('close', (code) => {
      if (code !== 0) {
        finish(null)
        return
      }
      const trimmed = stdout.trim()
      if (!trimmed) {
        finish(null)
        return
      }
      const match = SEMVER_RE.exec(trimmed)
      finish(match ? match[1] : trimmed.split(/\r?\n/)[0].trim())
    })
  })
}

/**
 * Local Bob Shell discovery adapter implementing `DamCliAdapter`.
 * Surfaces observed Bob agents and sessions from the in-process provider
 * without contacting a remote DAM server.
 */
export function createBobCliAdapter(options: BobCliAdapterOptions): DamCliAdapter {
  const { provider, getVersion } = options
  let versionLoaded = false
  let cachedVersion: string | null = null

  return {
    listAgents(): Promise<RawDamAgent[]> {
      return Promise.resolve(provider.getObservedAgents())
    },

    listPendingApprovals(): Promise<RawDamApproval[]> {
      return Promise.resolve([])
    },

    listSessions(agentId: string): Promise<RawDamSession[]> {
      return Promise.resolve(provider.getObservedSessions(agentId))
    },

    async getCliVersion(override?: Partial<CliRunOptions>): Promise<string | null> {
      if (versionLoaded) {
        return cachedVersion
      }
      try {
        const result = getVersion
          ? await getVersion()
          : await defaultGetBobVersion(override?.timeoutMs ?? DEFAULT_VERSION_TIMEOUT_MS)
        cachedVersion = typeof result === 'string' && result.trim().length > 0 ? result.trim() : null
      } catch {
        cachedVersion = null
      }
      versionLoaded = true
      return cachedVersion
    },

    getDetectedVersions() {
      return {
        cliVersion: cachedVersion,
        serverVersion: 'bob-local',
      }
    },
  }
}
