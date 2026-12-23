import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const MIN_NODE_MAJOR = 22
const MIN_NODE_MINOR = 15
const MIN_SECRET_LENGTH = 16
const DEFAULT_API_PORT = 8787
const DEFAULT_DEV_PORT = 5173

const ENV_HINT_KEYS = new Set([
  'WATCHHOUSE_OWNER_SECRET',
  'WATCHHOUSE_API_PORT',
  'WATCHHOUSE_DEV_PORT',
  'WATCHHOUSE_PROVIDER',
  'WATCHHOUSE_BOB_BIN',
  'WATCHHOUSE_DISABLE_BOB',
  'DAM_SERVER',
])

export function parseNodeVersion(version = process.versions.node) {
  const match = String(version).trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)/)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  }
}

export function checkNodeVersion(version = process.versions.node) {
  const parsed = parseNodeVersion(version)
  const ok =
    parsed !== null &&
    (parsed.major > MIN_NODE_MAJOR ||
      (parsed.major === MIN_NODE_MAJOR && parsed.minor >= MIN_NODE_MINOR))
  if (ok) return { ok: true, version }
  return {
    ok: false,
    version,
    message:
      `Watchhouse requires Node.js ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}+ (detected v${String(version).replace(/^v/, '')}).\n` +
      'Please upgrade Node.js (https://nodejs.org/ or `nvm install 22`) and try again.',
  }
}

function parsePort(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback
  const num = Number(String(raw).trim())
  if (!Number.isInteger(num) || num < 1 || num > 65535) return fallback
  return num
}

function stripQuotes(value) {
  const trimmed = value.trim()
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export function readEnvHints(envFilePath = resolve(process.cwd(), '.env')) {
  const hints = {}
  if (!existsSync(envFilePath)) return hints
  let contents = ''
  try {
    contents = readFileSync(envFilePath, 'utf8')
  } catch {
    return hints
  }
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const normalized = line.startsWith('export ') ? line.slice('export '.length).trim() : line
    const eqIndex = normalized.indexOf('=')
    if (eqIndex <= 0) continue
    const key = normalized.slice(0, eqIndex).trim()
    if (!ENV_HINT_KEYS.has(key)) continue
    const rawValue = normalized.slice(eqIndex + 1)
    hints[key] = stripQuotes(rawValue)
  }
  return hints
}

export function detectBobOnPath(bobBin = 'bob', platform = process.platform) {
  const bin = String(bobBin || 'bob').trim() || 'bob'
  const locator = platform === 'win32' ? 'where' : 'which'
  try {
    execFileSync(locator, [bin], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export function buildStartupPlan({
  env = process.env,
  envHints = {},
  platform = process.platform,
  bobDetector = detectBobOnPath,
  generateSecret = () => `wh-${randomBytes(16).toString('hex')}`,
} = {}) {
  const readValue = (key) => {
    const fromEnv = env[key]
    if (fromEnv !== undefined && String(fromEnv).trim() !== '') {
      return { value: String(fromEnv).trim(), source: 'env' }
    }
    const fromFile = envHints[key]
    if (fromFile !== undefined && String(fromFile).trim() !== '') {
      return { value: String(fromFile).trim(), source: 'dotenv' }
    }
    return { value: '', source: 'unset' }
  }

  const devPortEntry = readValue('WATCHHOUSE_DEV_PORT')
  const apiPortEntry = readValue('WATCHHOUSE_API_PORT')
  const devPort = parsePort(devPortEntry.value, DEFAULT_DEV_PORT)
  const apiPort = parsePort(apiPortEntry.value, DEFAULT_API_PORT)
  const uiUrl = `http://127.0.0.1:${devPort}`
  const apiUrl = `http://127.0.0.1:${apiPort}`

  const damServer = readValue('DAM_SERVER').value
  const disableBob = readValue('WATCHHOUSE_DISABLE_BOB').value === '1'
  const bobBin = readValue('WATCHHOUSE_BOB_BIN').value || 'bob'
  const bobFound = !disableBob && bobDetector(bobBin, platform)

  const providerEntry = readValue('WATCHHOUSE_PROVIDER')
  const explicitProvider = providerEntry.value.toLowerCase()

  const serverEnv = { ...env }
  const uiEnv = { ...env }

  // Keep Vite proxy target in sync if WATCHHOUSE_API_PORT was configured via .env.
  if (apiPortEntry.source === 'dotenv') {
    uiEnv.WATCHHOUSE_API_PORT = String(apiPort)
  }

  let runtimeLabel = 'Observe mode'
  if (explicitProvider === 'bob') {
    runtimeLabel = bobFound ? 'Bob Shell' : 'Bob Shell (bob CLI not found on PATH)'
  } else if (explicitProvider === 'dam') {
    runtimeLabel = damServer ? 'DAM (remote)' : 'Observe mode (DAM_SERVER not set)'
  } else if (bobFound && !damServer) {
    serverEnv.WATCHHOUSE_PROVIDER = 'bob'
    runtimeLabel = 'Bob Shell'
  } else if (damServer) {
    runtimeLabel = 'DAM (remote)'
  } else {
    runtimeLabel = 'Observe mode'
  }

  const secretEntry = readValue('WATCHHOUSE_OWNER_SECRET')
  let ownerSecretDisplay = ''
  let secretError = null

  if (secretEntry.source === 'env') {
    if (secretEntry.value.length < MIN_SECRET_LENGTH) {
      secretError = `WATCHHOUSE_OWNER_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`
    }
    ownerSecretDisplay = '(from WATCHHOUSE_OWNER_SECRET)'
  } else if (secretEntry.source === 'dotenv') {
    if (secretEntry.value.length < MIN_SECRET_LENGTH) {
      secretError = `WATCHHOUSE_OWNER_SECRET in .env must be at least ${MIN_SECRET_LENGTH} characters.`
    }
    ownerSecretDisplay = '(loaded from .env)'
  } else {
    const generated = generateSecret()
    serverEnv.WATCHHOUSE_OWNER_SECRET = generated
    ownerSecretDisplay = generated
  }

  const uiArgs =
    devPortEntry.source !== 'unset' && devPort !== DEFAULT_DEV_PORT
      ? ['run', 'dev', '--', '--port', String(devPort)]
      : ['run', 'dev']

  return {
    uiUrl,
    apiUrl,
    devPort,
    apiPort,
    bobFound,
    runtimeLabel,
    ownerSecretDisplay,
    secretError,
    serverEnv,
    uiEnv,
    uiArgs,
  }
}

export function formatBanner(plan) {
  const divider = '─'.repeat(58)
  return [
    '',
    'Watchhouse',
    divider,
    `  UI:            ${plan.uiUrl}`,
    `  API:           ${plan.apiUrl}`,
    `  Runtime:       ${plan.runtimeLabel}`,
    `  Owner secret:  ${plan.ownerSecretDisplay}`,
    divider,
    '  Press Ctrl+C to stop both API and UI.',
    '',
  ].join('\n')
}

function main() {
  const nodeCheck = checkNodeVersion(process.versions.node)
  if (!nodeCheck.ok) {
    console.error(nodeCheck.message)
    process.exit(1)
  }

  const plan = buildStartupPlan({
    env: process.env,
    envHints: readEnvHints(),
    platform: process.platform,
  })

  if (plan.secretError) {
    console.error(plan.secretError)
    process.exit(1)
  }

  console.log(formatBanner(plan))

  const useShell = process.platform === 'win32'
  const children = [
    spawn('npm', ['run', 'server:live'], {
      stdio: 'inherit',
      shell: useShell,
      env: plan.serverEnv,
    }),
    spawn('npm', plan.uiArgs, {
      stdio: 'inherit',
      shell: useShell,
      env: plan.uiEnv,
    }),
  ]

  let shuttingDown = false
  function shutdown(code = 0) {
    if (shuttingDown) return
    shuttingDown = true
    for (const child of children) {
      if (!child.killed && child.exitCode === null) {
        child.kill('SIGTERM')
      }
    }
    setTimeout(() => process.exit(code), 250).unref()
  }

  for (const child of children) {
    child.on('error', (error) => {
      console.error(`Failed to start Watchhouse child process: ${error.message}`)
      if (!shuttingDown) {
        shutdown(1)
      }
    })
    child.on('exit', (code) => {
      if (!shuttingDown) {
        shutdown(code ?? 0)
      }
    })
  }

  process.on('SIGINT', () => shutdown(0))
  process.on('SIGTERM', () => shutdown(0))
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main()
}
