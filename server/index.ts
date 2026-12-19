import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { pathToFileURL } from 'node:url'
import {
  buildDefaultAllowedOrigins,
  createSessionManager,
  isLoopbackBindHost,
  validateLoopbackRequest,
  type SessionManager,
} from './auth.ts'
import { loadBindingsConfigFromFile } from './dam/bindings-loader.ts'
import { createDamCliAdapter, type DamAdapterLogEvent } from './dam/cli-adapter.ts'
import { createDamPoller, type DamPoller, type PollerLogEvent } from './dam/poller.ts'

export type OfficeServerOptions = {
  poller: DamPoller
  sessionManager: SessionManager
  host?: string
  port?: number
  allowedOrigins?: ReadonlySet<string>
}

export type OfficeServerHandle = {
  server: Server
  listen(): Promise<{ host: string; port: number }>
  close(): Promise<void>
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(payload),
    ...extraHeaders,
  })
  res.end(payload)
}

function getPathname(req: IncomingMessage): string {
  const raw = req.url ?? '/'
  const qIdx = raw.indexOf('?')
  return qIdx === -1 ? raw : raw.slice(0, qIdx)
}

export function createOfficeServer(options: OfficeServerOptions): OfficeServerHandle {
  const host = options.host ?? '127.0.0.1'
  if (!isLoopbackBindHost(host)) {
    throw new Error('Watchhouse live server must bind strictly to 127.0.0.1')
  }

  let activePort = options.port ?? 8787
  let allowedOrigins =
    options.allowedOrigins ?? buildDefaultAllowedOrigins(activePort)

  const server = createServer((req, res) => {
    const address = server.address()
    const currentPort =
      address && typeof address === 'object' ? address.port : activePort

    if (
      !validateLoopbackRequest(req, {
        serverPort: currentPort,
        allowedOrigins,
      })
    ) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }

    const pathname = getPathname(req)
    const method = (req.method ?? 'GET').toUpperCase()

    if (pathname === '/api/v1/health') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      sendJson(res, 200, options.poller.getHealth())
      return
    }

    if (pathname === '/api/v1/auth/session') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      if (!options.sessionManager.verifyBootstrapBearer(req)) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      const { cookie } = options.sessionManager.issueSessionCookie()
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie })
      return
    }

    if (pathname === '/api/v1/office') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const session = options.sessionManager.authenticateRequest(req)
      if (!session) {
        sendJson(res, 401, { error: 'unauthorized' })
        return
      }
      if (!options.poller.isReady()) {
        sendJson(res, 503, { error: 'unavailable' })
        return
      }
      try {
        const snapshot = options.poller.getSnapshotForOwner(session.ownerId)
        sendJson(res, 200, snapshot)
      } catch {
        sendJson(res, 503, { error: 'unavailable' })
      }
      return
    }

    sendJson(res, 404, { error: 'not_found' })
  })

  return {
    server,
    listen(): Promise<{ host: string; port: number }> {
      return new Promise((resolve, reject) => {
        const onError = (err: Error) => {
          reject(err)
        }
        server.once('error', onError)
        server.listen(activePort, host, () => {
          server.removeListener('error', onError)
          const addr = server.address()
          const boundPort = addr && typeof addr === 'object' ? addr.port : activePort
          activePort = boundPort
          if (!options.allowedOrigins) {
            allowedOrigins = buildDefaultAllowedOrigins(boundPort)
          }
          resolve({ host, port: boundPort })
        })
      })
    },
    close(): Promise<void> {
      return new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err)
          else resolve()
        })
      })
    },
  }
}

function logRedacted(entry: DamAdapterLogEvent | PollerLogEvent): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    ...entry,
  })
  if (entry.level === 'error') {
    console.error(line)
  } else {
    console.log(line)
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) return fallback
  return n
}

async function main(): Promise<void> {
  const bindHost = process.env.WATCHHOUSE_API_HOST?.trim() || '127.0.0.1'
  if (!isLoopbackBindHost(bindHost)) {
    console.error('Refusing to start: WATCHHOUSE_API_HOST must be 127.0.0.1')
    process.exit(1)
  }

  const port = parsePositiveInt(process.env.WATCHHOUSE_API_PORT, 8787, 1, 65535)
  const devPort = parsePositiveInt(process.env.WATCHHOUSE_DEV_PORT, 5173, 1, 65535)
  const damServer = process.env.DAM_SERVER?.trim() ?? ''
  if (!damServer) {
    console.error('Missing DAM_SERVER (set in .env or environment).')
    process.exit(1)
  }

  const bindingsFile =
    process.env.WATCHHOUSE_BINDINGS_FILE?.trim() || 'bindings.local.json'
  const bindingsResult = await loadBindingsConfigFromFile(bindingsFile)
  if (!bindingsResult.ok) {
    console.error(`Invalid bindings config (${bindingsFile}): ${bindingsResult.errors.join('; ')}`)
    process.exit(1)
  }

  const pollIntervalMs = parsePositiveInt(
    process.env.WATCHHOUSE_POLL_INTERVAL_MS,
    8_000,
    2_000,
    60_000,
  )
  const commandTimeoutMs = parsePositiveInt(
    process.env.WATCHHOUSE_CLI_TIMEOUT_MS,
    10_000,
    1_000,
    30_000,
  )
  const sessionConcurrency = parsePositiveInt(
    process.env.WATCHHOUSE_SESSION_CONCURRENCY,
    4,
    1,
    8,
  )

  const envSecret = process.env.WATCHHOUSE_OWNER_SECRET?.trim()
  if (envSecret && envSecret.length < 16) {
    console.error('WATCHHOUSE_OWNER_SECRET must be at least 16 characters.')
    process.exit(1)
  }
  const bootstrapSecret = envSecret || randomBytes(24).toString('base64url')

  const adapter = createDamCliAdapter({
    serverUrl: damServer,
    defaultTimeoutMs: commandTimeoutMs,
    logger: logRedacted,
  })

  const poller = createDamPoller({
    adapter,
    bindings: bindingsResult.value.bindings,
    pollIntervalMs,
    commandTimeoutMs,
    sessionConcurrency,
    logger: logRedacted,
  })

  const sessionManager = createSessionManager({
    bootstrapSecret,
    ownerId: process.env.WATCHHOUSE_OWNER_ID?.trim() || 'local-owner',
  })

  const officeServer = createOfficeServer({
    poller,
    sessionManager,
    host: bindHost,
    port,
    allowedOrigins: buildDefaultAllowedOrigins(port, devPort),
  })

  poller.start()
  const bound = await officeServer.listen()
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'info',
      event: 'server_listening',
      origin: `http://${bound.host}:${bound.port}`,
      bindingsCount: bindingsResult.value.bindings.length,
      pollIntervalMs,
      secretSource: envSecret ? 'env' : 'generated',
    }),
  )
  if (!envSecret) {
    // Only print ephemeral generated secret once to local terminal stdout; never log in HTTP responses.
    console.log(`WATCHHOUSE_OWNER_SECRET (ephemeral): ${bootstrapSecret}`)
  }

  const shutdown = async (): Promise<void> => {
    poller.stop()
    await officeServer.close()
    process.exit(0)
  }

  process.once('SIGINT', () => {
    void shutdown()
  })
  process.once('SIGTERM', () => {
    void shutdown()
  })
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void main()
}
