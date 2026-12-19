import test from 'node:test'
import assert from 'node:assert/strict'
import { createDamRunProvider } from '../server/runs/dam-run-provider.ts'

const SERVER_URL = 'https://dam.res.ibm.com'
const AGENT_ID = 'agent-4ef462ff77ae1639'

test('createDamRunProvider enforces allowlist, parses stdout ignoring stderr skew, and handles cancel timeout', async () => {
  const calls = []
  let cancelMode = 'timeout'
  const provider = createDamRunProvider({
    serverUrl: SERVER_URL,
    allowedAgentIds: [AGENT_ID],
    bindingToAgentId: { 'binding-dammy': AGENT_ID },
    runner: async (args, opts) => {
      calls.push({ args, stdin: opts.stdin })
      if (args[0] === 'run' && args[1] === AGENT_ID) {
        return {
          exitCode: 0,
          stderr: "warning: CLI 0.3.5 is behind the server's recommended CLI 0.3.7\n",
          stdout: JSON.stringify({ sessionId: 'sess-live-001' }),
        }
      }
      if (args[0] === 'run' && args[1] === 'cancel') {
        if (cancelMode === 'timeout') {
          return { exitCode: null, stdout: '', stderr: '', timedOut: true }
        }
        return { exitCode: 0, stdout: JSON.stringify({ cancelled: true }), stderr: '' }
      }
      if (args[0] === 'run' && args[1] === 'get') {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ sessionId: 'sess-live-001', status: 'completed' }),
          stderr: '',
        }
      }
      if (args[0] === 'metrics') {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ costMicros: 0, inputTokens: 1200, outputTokens: 300 }),
          stderr: '',
        }
      }
      throw new Error(`Unexpected args: ${args.join(' ')}`)
    },
  })

  // Disallowed agent refused
  await assert.rejects(() =>
    provider.submit({
      runId: 'r-bad',
      assignmentId: 'a-bad',
      projectId: 'atlas',
      bindingId: 'b-bad',
      damAgentId: 'agent-not-allowed',
      taskLabel: 'Blocked',
      room: null,
      pinnedRevision: 1,
      leaseFencingToken: 1,
      idempotencyKey: 'k-bad',
    }),
  )

  // Allowed async submit passes prompt over stdin
  const submitted = await provider.submit({
    runId: 'r-1',
    assignmentId: 'a-1',
    projectId: 'atlas',
    bindingId: 'binding-dammy',
    damAgentId: AGENT_ID,
    taskLabel: 'Verify dummy repo',
    room: 'backend',
    pinnedRevision: 2,
    leaseFencingToken: 3,
    idempotencyKey: 'k-1',
  })
  assert.equal(submitted.accepted, true)
  assert.equal(submitted.damSessionId, 'sess-live-001')
  assert.ok(calls[0].args.includes('--async'))
  assert.ok(calls[0].args.includes('--prompt-file'))
  assert.ok(String(calls[0].stdin).includes('Verify dummy repo'))

  // Cancel timeout never falsely confirms cancellation
  const timedOutCancel = await provider.cancel({
    runId: 'r-1',
    projectId: 'atlas',
    bindingId: 'binding-dammy',
    damSessionId: 'sess-live-001',
    leaseFencingToken: 3,
    reason: 'Operator cancel',
  })
  assert.equal(timedOutCancel.confirmed, false)
  assert.equal(timedOutCancel.timedOut, true)

  // Confirmed cancel
  cancelMode = 'ok'
  const confirmedCancel = await provider.cancel({
    runId: 'r-1',
    projectId: 'atlas',
    bindingId: 'binding-dammy',
    damSessionId: 'sess-live-001',
    leaseFencingToken: 3,
    reason: 'Operator cancel',
  })
  assert.equal(confirmedCancel.confirmed, true)
  assert.equal(confirmedCancel.terminalState, 'cancelled')

  // Reconcile + zero-cost token metrics
  const rec = await provider.reconcile({
    runId: 'r-1',
    assignmentId: 'a-1',
    projectId: 'atlas',
    bindingId: 'binding-dammy',
    damSessionId: 'sess-live-001',
  })
  assert.equal(rec.found, true)
  assert.equal(rec.state, 'completed')
  assert.equal(rec.usage?.costMicros, 0)
  assert.equal(rec.usage?.tokensUsed, 1500)
  assert.equal(rec.usage?.zeroCostModel, true)
})

test('createDamRunProvider parses live DAM 0.3.7 run get status="done" and metrics sessions/totals arrays', async () => {
  const provider = createDamRunProvider({
    serverUrl: SERVER_URL,
    allowedAgentIds: [AGENT_ID],
    runner: async (args) => {
      if (args[0] === 'run' && args[1] === 'get') {
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({ status: 'done', result: { stopReason: 'end_turn', finalText: 'ok', truncated: false } }),
        }
      }
      if (args[0] === 'metrics') {
        return {
          exitCode: 0,
          stderr: "warning: CLI 0.3.5 is behind the server's recommended CLI 0.3.7\n",
          stdout: JSON.stringify({
            totals: [{ unit: 'usd', costMicros: 0 }],
            sessions: [{ sessionId: 's-live', uncachedInputTokens: 500, cacheReadTokens: 1000, outputTokens: 120 }],
          }),
        }
      }
      throw new Error(`Unexpected: ${args.join(' ')}`)
    },
  })
  const rec = await provider.reconcile({
    runId: 'r-live',
    assignmentId: 'a-live',
    projectId: 'dummy',
    bindingId: AGENT_ID,
    damSessionId: 's-live',
  })
  assert.equal(rec.state, 'completed')
  assert.equal(rec.usage?.costMicros, 0)
  assert.equal(rec.usage?.tokensUsed, 1620)
  assert.equal(rec.usage?.zeroCostModel, true)
})
