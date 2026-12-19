// Synthetic, process-local test service. Never connect this to a provider or a real store.
import { createServer } from 'node:http'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import {
  fixturePlan,
  proposal,
  updatedFixture,
} from '../src/registry/fixtures.ts'
import { applyEnabled, isPlanRequest } from '../src/registry/validation.ts'

const port = Number(process.env.MOCK_REGISTRY_PORT ?? 8788)
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('Invalid mock registry port')
let snapshot = registryFixture()
const prefix = '/api/v1/registry'
const liveShape = process.env.MOCK_REGISTRY_AS_LIVE === '1'
const errorStatus = Number(process.env.MOCK_REGISTRY_STATUS)
createServer(async (req, res) => {
  function send(
    status: number,
    body: unknown = { error: 'mock_request_failed' },
  ) {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    })
    res.end(JSON.stringify(body))
  }
  const path = req.url ?? ''
  if (!path.startsWith(prefix)) return send(404)
  if ([401, 403, 503].includes(errorStatus)) return send(errorStatus)
  if (req.method === 'GET' && path === prefix)
    return send(200, {
      ...snapshot,
      source: liveShape ? 'registry' : 'fixture',
    })
  if (
    req.method !== 'POST' ||
    req.headers['content-type'] !== 'application/json'
  )
    return send(405)
  try {
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 1_000_000) return send(413)
    }
    const body = JSON.parse(raw)
    if (body.expectedRevision !== snapshot.revision) return send(409)
    const { idempotencyKey, ...draft } = body
    if (
      path !== prefix + '/plan' &&
      (typeof idempotencyKey !== 'string' || !idempotencyKey)
    )
      return send(422)
    if (path === prefix + '/plan' || path === prefix + '/apply') {
      if (!isPlanRequest(draft)) return send(422)
      const diff = fixturePlan(snapshot, draft)
      if (path === prefix + '/plan') return send(200, diff)
      if (!diff.canApply || diff.violations.length) return send(422)
      const applied = applyEnabled(diff)
      if (applied) snapshot = updatedFixture(snapshot, draft)
      return send(200, {
        schemaVersion: 1,
        applied,
        noOp: !applied,
        revision: snapshot.revision,
        diff,
      })
    }
    const match =
      /^\/api\/v1\/registry\/bindings\/([^/]+)\/(retire|promote-reviewer)$/.exec(
        path,
      )
    if (!match) return send(404)
    const config = structuredClone(proposal(snapshot))
    const binding = config.bindings.find(
      (b) =>
        b.bindingId === decodeURIComponent(match[1]) && b.status === 'active',
    )
    if (!binding) return send(404)
    if (match[2] === 'retire') {
      if (typeof body.reason !== 'string' || !body.reason.trim())
        return send(422)
      binding.status = 'retired'
      binding.retiredAt = new Date().toISOString()
      binding.retirementReason = body.reason
    } else {
      if (
        binding.reviewMode !== 'shadow' ||
        typeof body.evidenceSummary !== 'string' ||
        !body.evidenceSummary.trim() ||
        ![body.missedDefects, body.falsePositives].every(
          (v) => Number.isSafeInteger(v) && v >= 0,
        )
      )
        return send(422)
      binding.reviewMode = 'active'
    }
    snapshot = updatedFixture(snapshot, config)
    send(200, { revision: snapshot.revision })
  } catch {
    send(400)
  }
}).listen(port, '127.0.0.1', () =>
  console.log('Synthetic registry on 127.0.0.1:' + port),
)
