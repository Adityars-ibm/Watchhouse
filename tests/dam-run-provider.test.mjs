import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { DamAdapterError } from '../server/dam/cli-adapter.ts'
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
      let promptFile = null
      let promptMode = null
      let promptContent = null
      if (args[0] === 'run' && args[1] === AGENT_ID) {
        const idx = args.indexOf('--prompt-file')
        if (idx !== -1) {
          promptFile = args[idx + 1]
          promptMode = statSync(promptFile).mode & 0o777
          promptContent = readFileSync(promptFile, 'utf8')
        }
        calls.push({ args, stdin: opts.stdin, promptFile, promptMode, promptContent })
        return {
          exitCode: 0,
          stderr: "warning: CLI 0.3.5 is behind the server's recommended CLI 0.3.7\n",
          stdout: JSON.stringify({ sessionId: 'sess-live-001' }),
        }
      }
      calls.push({ args, stdin: opts.stdin })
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

  // Allowed async submit passes prompt via 0600 temp file (not stdin)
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
  assert.notEqual(calls[0].promptFile, '-')
  assert.equal(calls[0].stdin, undefined)
  assert.equal(calls[0].promptMode, 0o600)
  assert.ok(String(calls[0].promptContent).startsWith('Watchhouse Supervised Run Assignment\n'))
  assert.equal(String(calls[0].promptContent).includes('DamTown Supervised Run Assignment'), false)
  assert.ok(String(calls[0].promptContent).includes('Verify dummy repo'))
  assert.equal(existsSync(calls[0].promptFile), false)
  assert.equal(existsSync(dirname(calls[0].promptFile)), false)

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

test('DAM done retrieves finalText only for a complete matching session',async()=>{
  let result={finalText:'answer',truncated:false}
  let sessionId='s1'
  const provider=createDamRunProvider({serverUrl:SERVER_URL,allowedAgentIds:[AGENT_ID],
    runner:async()=>({exitCode:0,stderr:'',stdout:JSON.stringify({status:'done',sessionId,result})})})
  const read=()=>provider.reconcile({bindingId:AGENT_ID,damSessionId:'s1',projectId:'p',runId:'r',assignmentId:'a'})
  assert.equal((await read()).finalText,'answer')
  result.truncated=true
  assert.equal((await read()).finalText,undefined)
  result.truncated=false
  sessionId='s2'
  assert.equal((await read()).finalText,undefined)
})

test('createDamRunProvider handles >10 KB prompts via 0600 temp file without stdin and cleans up', async () => {
  let observedFile = null
  let observedMode = null
  let observedBytes = 0
  let observedStdin = 'sentinel'

  const provider = createDamRunProvider({
    serverUrl: SERVER_URL,
    allowedAgentIds: [AGENT_ID],
    runner: async (args, opts) => {
      const idx = args.indexOf('--prompt-file')
      assert.ok(idx !== -1)
      observedFile = args[idx + 1]
      assert.notEqual(observedFile, '-')
      observedMode = statSync(observedFile).mode & 0o777
      observedBytes = Buffer.byteLength(readFileSync(observedFile, 'utf8'), 'utf8')
      observedStdin = opts.stdin
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({ sessionId: 'sess-large-001' }),
      }
    },
  })

  const largeGoal = 'x'.repeat(12_000)
  const submitted = await provider.submit({
    runId: 'r-large',
    assignmentId: 'a-large',
    projectId: 'atlas',
    bindingId: AGENT_ID,
    damAgentId: AGENT_ID,
    taskLabel: 'Large planning prompt',
    room: 'backend',
    pinnedRevision: 1,
    leaseFencingToken: 1,
    idempotencyKey: 'k-large',
    planning: {
      stage: 'spec',
      goal: largeGoal,
      evidence: [],
    },
  })

  assert.equal(submitted.accepted, true)
  assert.equal(submitted.damSessionId, 'sess-large-001')
  assert.equal(observedStdin, undefined)
  assert.equal(observedMode, 0o600)
  assert.ok(observedBytes > 10 * 1024, `expected >10KB prompt file, got ${observedBytes}`)
  assert.equal(existsSync(observedFile), false)
  assert.equal(existsSync(dirname(observedFile)), false)
})

test('createDamRunProvider cleans up temp file on failure and appends redacted stderr snippet', async () => {
  let observedFile = null
  let observedMode = null
  const provider = createDamRunProvider({
    serverUrl: SERVER_URL,
    allowedAgentIds: [AGENT_ID],
    runner: async (args, opts) => {
      const idx = args.indexOf('--prompt-file')
      observedFile = args[idx + 1]
      observedMode = statSync(observedFile).mode & 0o777
      assert.equal(opts.stdin, undefined)
      return {
        exitCode: 1,
        stdout: '',
        stderr:
          'Error: request rejected\nAuthorization: Bearer super-secret-token-12345 ' +
          'details '.repeat(30),
      }
    },
  })

  await assert.rejects(
    () =>
      provider.submit({
        runId: 'r-fail',
        assignmentId: 'a-fail',
        projectId: 'atlas',
        bindingId: AGENT_ID,
        damAgentId: AGENT_ID,
        taskLabel: 'Failing submit',
        room: 'backend',
        pinnedRevision: 1,
        leaseFencingToken: 1,
        idempotencyKey: 'k-fail',
      }),
    (err) => {
      assert.ok(err instanceof DamAdapterError)
      assert.equal(err.code, 'cli_error')
      assert.ok(err.message.startsWith('DAM CLI run submission failed: '))
      assert.ok(!err.message.includes('super-secret-token-12345'))
      assert.ok(err.message.includes('[redacted]'))
      assert.ok(!err.message.includes('\n'))
      const snippet = err.message.slice('DAM CLI run submission failed: '.length)
      assert.ok(snippet.length <= 120, `expected snippet <= 120 chars, got ${snippet.length}`)
      return true
    },
  )

  assert.equal(observedMode, 0o600)
  assert.equal(existsSync(observedFile), false)
  assert.equal(existsSync(dirname(observedFile)), false)
})
