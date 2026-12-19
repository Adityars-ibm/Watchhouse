import { createServer } from 'node:http'
import {
  fixture,
  recovery,
  emptyFixture,
  edgeCasesFixture,
} from '../contracts/fixtures.ts'

const host = '127.0.0.1'
if (process.env.MOCK_OFFICE_HOST && process.env.MOCK_OFFICE_HOST !== host) {
  throw new Error('The mock only binds to 127.0.0.1')
}
const port = Number(process.env.MOCK_OFFICE_PORT ?? 8787)
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('Invalid mock port')

createServer((req, res) => {
  function send(status: number, body: unknown) {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    })
    res.end(JSON.stringify(body))
  }
  if (req.method !== 'GET') return send(405, { error: 'method_not_allowed' })
  const url = URL.parse(req.url ?? '', 'http://127.0.0.1')
  if (url?.pathname === '/api/v1/health')
    return send(200, { ok: true, mode: 'mock' })
  if (url?.pathname !== '/api/v1/office')
    return send(404, { error: 'not_found' })
  const scenario =
    url.searchParams.get('scenario') ??
    process.env.MOCK_OFFICE_SCENARIO ??
    'default'
  function respond(make: typeof fixture) {
    const data = make(Date.now())
    if (url?.searchParams.get('asDam') === '1') data.source = 'dam'
    send(200, data)
  }
  switch (scenario) {
    case 'default':
      return respond(fixture)
    case 'recovery':
      return respond(recovery)
    case 'empty':
      return respond(emptyFixture)
    case 'edge':
      return respond(edgeCasesFixture)
    case '401':
      return send(401, { error: 'unauthorized' })
    case '403':
      return send(403, { error: 'forbidden' })
    case '503':
      return send(503, { error: 'unavailable' })
    case 'malformed':
      return send(200, { schemaVersion: 0 })
    case 'slow': {
      const delay = setTimeout(() => respond(fixture), 10_000)
      res.on('close', () => clearTimeout(delay))
      return
    }
    default:
      return send(400, { error: 'unknown_scenario' })
  }
}).listen(port, host, () =>
  console.log(`Mock office listening at http://${host}:${port}`),
)
