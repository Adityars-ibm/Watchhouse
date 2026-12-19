// Process-local synthetic data only. No session endpoint, provider or persistence.
import { createServer } from 'node:http'
import { scenarios, simulate } from '../src/runs/fixtures.ts'
import type { Submission } from '../src/runs/client.ts'

const port = Number(process.env.MOCK_RUNS_PORT ?? 8789)
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('Invalid mock port')
const name = process.env.MOCK_RUNS_SCENARIO ?? 'Run control'
if (!Object.hasOwn(scenarios, name)) throw new Error('Unknown fixture scenario')
let data = scenarios[name as keyof typeof scenarios](Date.now())
const status = Number(process.env.MOCK_RUNS_STATUS)
const live = process.env.MOCK_RUNS_AS_LIVE === '1'
const prefix = '/api/v1/runs'
const handled = new Set<string>()

createServer(async (req, res) => {
  function send(
    code: number,
    body: unknown = { error: 'mock_request_refused' },
  ) {
    res.writeHead(code, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    })
    res.end(JSON.stringify(body))
  }
  const path = req.url ?? ''
  if (!path.startsWith(prefix)) return send(404)
  if ([401, 403, 503].includes(status)) return send(status)
  if (path === prefix && req.method === 'GET')
    return send(200, { ...data, source: live ? 'live' : 'fixture' })
  if (
    req.method !== 'POST' ||
    req.headers['content-type'] !== 'application/json'
  )
    return send(405)
  try {
    req.setEncoding('utf8')
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 16384) return send(413)
    }
    const body = JSON.parse(raw)
    if (typeof body?.idempotencyKey !== 'string') return send(422)
    if (handled.has(body.idempotencyKey)) return send(409)
    const route = /^\/api\/v1\/runs\/(projects\/)?([^/]+)\/command$/.exec(path)
    let request: Submission
    if (path === prefix + '/dispatch') {
      if (typeof body.taskLabel !== 'string' || body.taskLabel.length > 140)
        return send(422)
      request = { kind: 'dispatch', projectId: body.projectId, body }
    } else if (route) {
      const id = decodeURIComponent(route[2])
      if (route[1]) request = { kind: 'project', projectId: id, body }
      else {
        const run = data.runs.find((r) => r.runId === id)
        if (!run) return send(404)
        request = { kind: 'run', runId: id, projectId: run.projectId, body }
      }
    } else return send(404)
    const result = simulate(data, request, new Date().toISOString())
    if (!result) return send(422)
    handled.add(body.idempotencyKey)
    data = result.snapshot
    send(200, result.receipt)
  } catch {
    send(400)
  }
}).listen(port, '127.0.0.1', () =>
  console.log('Synthetic runs at 127.0.0.1:' + port),
)
