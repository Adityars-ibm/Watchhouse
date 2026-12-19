import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createWatchhouseMcpHandler, parseMcpTokensEnv } from '../server/mcp/http-server.ts'

const TOKEN_A = 'mcp-scoped-token-agent-a-1234567890'

function post(port, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body)
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path,
        headers: {
          Host: `127.0.0.1:${port}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
      },
    )
    req.on('error', reject)
    req.end(payload)
  })
}

test('parseMcpTokensEnv validates JSON array and rejects short tokens', () => {
  assert.deepEqual(parseMcpTokensEnv(undefined), [])
  const parsed = parseMcpTokensEnv(
    JSON.stringify([{ token: TOKEN_A, bindingId: 'agent-1', participantId: 'ada', projectId: 'atlas' }]),
  )
  assert.equal(parsed.length, 1)
  assert.throws(() => parseMcpTokensEnv('not-json'))
  assert.throws(() =>
    parseMcpTokensEnv(JSON.stringify([{ token: 'short', bindingId: 'agent-1', participantId: 'ada', projectId: 'atlas' }])),
  )
})

test('MCP HTTP handler enforces bearer auth, initialize, tools/list, and anti-spoofing scoping', async () => {
  const handoffCalls = []
  const handler = createWatchhouseMcpHandler({
    tokens: [{ token: TOKEN_A, bindingId: 'agent-1', participantId: 'ada', projectId: 'atlas', role: 'backend' }],
    handoffService: {
      submitHandoff(payload, scopedBindingId) {
        handoffCalls.push({ payload, scopedBindingId })
        if (payload.bindingId !== scopedBindingId) {
          const err = new Error('Cross-binding denied')
          err.statusCode = 403
          throw err
        }
        return {
          schemaVersion: 2,
          receiptId: 'rcpt-1',
          idempotencyKey: payload.idempotencyKey,
          accepted: true,
          noOp: false,
          projectId: 'atlas',
          sequence: 1,
          runId: payload.runId,
          state: 'running',
          requiresReconciliation: false,
          confirmedAt: new Date().toISOString(),
          summary: 'ok',
        }
      },
    },
  })

  const srv = http.createServer((req, res) => {
    void handler.handleRequest(req, res)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const { port } = srv.address()

  try {
    // Missing auth -> 401
    const unauth = await post(port, '/api/v1/mcp/rpc', { jsonrpc: '2.0', id: 1, method: 'initialize' })
    assert.equal(unauth.status, 401)
    assert.equal(unauth.headers['cache-control'], 'no-store')

    // Query token rejected -> 401
    const qTok = await post(port, `/api/v1/mcp/rpc?token=${TOKEN_A}`, { jsonrpc: '2.0', id: 1, method: 'initialize' }, { Authorization: `Bearer ${TOKEN_A}` })
    assert.equal(qTok.status, 401)

    // initialize -> 200
    const init = await post(port, '/api/v1/mcp/rpc', { jsonrpc: '2.0', id: 1, method: 'initialize' }, { Authorization: `Bearer ${TOKEN_A}` })
    assert.equal(init.status, 200)
    assert.equal(JSON.parse(init.body).result.serverInfo.name, 'watchhouse-mcp')

    // tools/list -> 3 tools
    const list = await post(port, '/api/v1/mcp/rpc', { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { Authorization: `Bearer ${TOKEN_A}` })
    assert.equal(list.status, 200)
    const toolNames = JSON.parse(list.body).result.tools.map((t) => t.name)
    assert.deepEqual(toolNames.sort(), [
      'watchhouse_submit_handoff',
      'watchhouse_submit_pr_verdict',
      'watchhouse_submit_room_position',
    ])

    // Valid scoped handoff call
    const ok = await post(
      port,
      '/api/v1/mcp/rpc',
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'watchhouse_submit_handoff',
          arguments: {
            runId: 'run-1',
            assignmentId: 'asgn-1',
            bindingId: 'agent-1',
            leaseFencingToken: 1,
            status: 'progress',
            verifiedProgress: 'Ran tests',
            artifacts: [],
            rejectedPaths: [],
            openQuestions: [],
            nextCheck: null,
            idempotencyKey: 'k-1',
          },
        },
      },
      { Authorization: `Bearer ${TOKEN_A}` },
    )
    assert.equal(ok.status, 200)
    assert.equal(handoffCalls.length, 1)
    assert.equal(handoffCalls[0].scopedBindingId, 'agent-1')

    // Cross-binding spoofing rejected
    const spoof = await post(
      port,
      '/api/v1/mcp/rpc',
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'watchhouse_submit_handoff',
          arguments: {
            runId: 'run-1',
            assignmentId: 'asgn-1',
            bindingId: 'agent-OTHER',
            leaseFencingToken: 1,
            status: 'progress',
            verifiedProgress: 'Spoof',
            artifacts: [],
            rejectedPaths: [],
            openQuestions: [],
            nextCheck: null,
            idempotencyKey: 'k-2',
          },
        },
      },
      { Authorization: `Bearer ${TOKEN_A}` },
    )
    const spoofJson = JSON.parse(spoof.body)
    assert.ok(spoofJson.error || spoofJson.result?.isError === true)
  } finally {
    await new Promise((r) => srv.close(r))
  }
})
