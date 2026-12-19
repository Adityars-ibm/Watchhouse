import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DamAdapterError,
  createDamCliAdapter,
  validateAgentId,
  validateServerUrl,
} from '../server/dam/cli-adapter.ts'
import {
  assertValidOfficeSnapshot,
  makeForbiddenProject,
  mapProjectObservations,
  sanitizeApprovalBlocker,
} from '../server/dam/mapper.ts'
import { validateBindingsConfigFallback } from '../server/dam/bindings-loader.ts'

const SERVER_URL = 'https://dam.res.ibm.com'
const NOW_ISO = '2026-12-19T10:00:00.000Z'

test('validateServerUrl accepts clean HTTPS origins and rejects unsafe URLs', () => {
  assert.equal(validateServerUrl(SERVER_URL), SERVER_URL)
  assert.equal(validateServerUrl('https://dam.res.ibm.com/'), SERVER_URL)
  assert.throws(() => validateServerUrl('http://dam.res.ibm.com'), DamAdapterError)
  assert.throws(() => validateServerUrl('https://user:pass@dam.res.ibm.com'), DamAdapterError)
  assert.throws(() => validateServerUrl('https://dam.res.ibm.com/api'), DamAdapterError)
  assert.throws(() => validateServerUrl('https://dam.res.ibm.com?x=1'), DamAdapterError)
})

test('validateAgentId rejects empty, leading dash, whitespace, and control chars', () => {
  assert.equal(validateAgentId('agent-4ef462ff77ae1639'), 'agent-4ef462ff77ae1639')
  assert.throws(() => validateAgentId(''), DamAdapterError)
  assert.throws(() => validateAgentId('--all'), DamAdapterError)
  assert.throws(() => validateAgentId('agent 123'), DamAdapterError)
  assert.throws(() => validateAgentId('agent\n123'), DamAdapterError)
})

test('adapter parses stdout strictly even when stderr emits CLI version skew warning', async () => {
  const logs = []
  const calls = []
  const adapter = createDamCliAdapter({
    serverUrl: SERVER_URL,
    logger: (event) => logs.push(event),
    runner: async (args) => {
      calls.push(args)
      if (args[0] === 'agent') {
        return {
          exitCode: 0,
          stderr: "warning: CLI 0.3.5 is behind the server's recommended CLI 0.3.7; run `dam update`\n",
          stdout: JSON.stringify([{ id: 'agent-1', name: 'Dammy', disabled: false, overBudget: false }]),
        }
      }
      if (args[0] === 'approval') {
        return {
          exitCode: 0,
          stderr: "warning: CLI 0.3.5 is behind the server's recommended CLI 0.3.7; run `dam update`\n",
          stdout: '[]',
        }
      }
      if (args[0] === 'session') {
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify([
            {
              sessionId: 'sess-1',
              agentId: 'agent-1',
              running: true,
              runStartedAt: '2026-12-19T09:58:00.000Z',
              title: 'TOP_SECRET_USER_PROMPT_DO_NOT_LEAK',
            },
          ]),
        }
      }
      throw new Error(`Unexpected args: ${args.join(' ')}`)
    },
  })

  const agents = await adapter.listAgents()
  const approvals = await adapter.listPendingApprovals()
  const sessions = await adapter.listSessions('agent-1')

  assert.equal(agents.length, 1)
  assert.equal(approvals.length, 0)
  assert.equal(sessions.length, 1)
  assert.deepEqual(adapter.getDetectedVersions(), {
    cliVersion: '0.3.5',
    serverVersion: '0.3.7',
  })
  // Ensure only read-only allowlisted subcommands were called.
  for (const args of calls) {
    assert.ok(['agent', 'approval', 'session'].includes(args[0]))
    assert.ok(!args.includes('show'))
    assert.ok(!args.includes('run'))
    assert.ok(!args.includes('cancel'))
  }
  const serializedLogs = JSON.stringify(logs)
  assert.ok(!serializedLogs.includes('TOP_SECRET_USER_PROMPT_DO_NOT_LEAK'))
})

test('adapter rejects malformed JSON and classifies timeout, 401, and 403 errors safely', async () => {
  const logs = []
  let mode = 'malformed'
  const adapter = createDamCliAdapter({
    serverUrl: SERVER_URL,
    logger: (event) => logs.push(event),
    runner: async () => {
      if (mode === 'malformed') {
        return { exitCode: 0, stdout: '{not-json', stderr: '' }
      }
      if (mode === 'object') {
        return { exitCode: 0, stdout: '{"items":[]}', stderr: '' }
      }
      if (mode === 'timeout') {
        return { exitCode: null, stdout: '', stderr: '', timedOut: true }
      }
      if (mode === '401') {
        return { exitCode: 1, stdout: '', stderr: 'HTTP 401 unauthorized token=SECRET_TOKEN_XYZ' }
      }
      return { exitCode: 1, stdout: '', stderr: 'HTTP 403 forbidden for SECRET_RESOURCE' }
    },
  })

  await assert.rejects(() => adapter.listAgents(), (err) => err instanceof DamAdapterError && err.code === 'malformed')
  mode = 'object'
  await assert.rejects(() => adapter.listAgents(), (err) => err instanceof DamAdapterError && err.code === 'malformed')
  mode = 'timeout'
  await assert.rejects(() => adapter.listAgents(), (err) => err instanceof DamAdapterError && err.code === 'timeout')
  mode = '401'
  await assert.rejects(() => adapter.listAgents(), (err) => err instanceof DamAdapterError && err.code === 'unauthorized')
  mode = '403'
  await assert.rejects(() => adapter.listAgents(), (err) => err instanceof DamAdapterError && err.code === 'forbidden')

  const serializedLogs = JSON.stringify(logs)
  assert.ok(!serializedLogs.includes('SECRET_TOKEN_XYZ'))
  assert.ok(!serializedLogs.includes('SECRET_RESOURCE'))
})

test('mapper drops unbound agents, redacts session.title, maps blockers, and deduplicates runs', () => {
  const bindings = [
    {
      projectId: 'watchhouse',
      projectName: 'Watchhouse',
      profileId: 'dammy',
      bindingId: 'agent-1',
      displayName: 'Dammy',
      role: 'research',
      defaultRoom: null,
    },
    {
      projectId: 'watchhouse',
      projectName: 'Watchhouse',
      profileId: 'ada',
      bindingId: 'agent-2',
      displayName: 'Ada',
      role: 'backend',
      defaultRoom: 'backend',
    },
    {
      projectId: 'watchhouse',
      projectName: 'Watchhouse',
      profileId: 'sage',
      bindingId: 'agent-3',
      displayName: 'Sage',
      role: 'qa',
    },
  ]

  const agents = [
    { id: 'agent-1', name: 'Dammy', disabled: false, overBudget: false },
    { id: 'agent-2', name: 'Ada', disabled: false, overBudget: true },
    { id: 'agent-3', name: 'Sage', disabled: true, overBudget: false },
    { id: 'agent-unbound', name: 'SecretOtherTeam', disabled: false, overBudget: false },
  ]

  const approvals = [
    {
      id: 'apr-1',
      agentId: 'agent-1',
      kind: 'egress',
      status: 'pending',
      createdAt: '2026-12-19T09:59:00.000Z',
    },
  ]

  const sessionsByAgentId = new Map([
    [
      'agent-1',
      [
        {
          sessionId: 'dup-1',
          running: true,
          runStartedAt: '2026-12-19T09:55:00.000Z',
          title: 'RAW_PROMPT_MUST_NOT_APPEAR',
        },
        {
          sessionId: 'dup-1',
          running: true,
          runStartedAt: '2026-12-19T09:55:00.000Z',
          title: 'SECOND_RAW_PROMPT',
        },
        {
          sessionId: 'inactive-1',
          running: false,
          runStartedAt: null,
          title: 'OLD_PROMPT',
        },
      ],
    ],
    ['agent-2', []],
    ['agent-3', []],
  ])

  const project = mapProjectObservations({
    projectId: 'watchhouse',
    projectName: 'Watchhouse',
    bindings,
    agents,
    approvals,
    sessionsByAgentId,
    observedAt: NOW_ISO,
  })

  assert.equal(project.status, 'ok')
  assert.equal(project.agents.length, 3)
  assert.ok(!JSON.stringify(project).includes('agent-unbound'))
  assert.ok(!JSON.stringify(project).includes('SecretOtherTeam'))
  assert.ok(!JSON.stringify(project).includes('RAW_PROMPT_MUST_NOT_APPEAR'))
  assert.ok(!JSON.stringify(project).includes('OLD_PROMPT'))

  const dammy = project.agents.find((a) => a.bindingId === 'agent-1')
  assert.equal(dammy.runs.length, 1)
  assert.equal(dammy.runs[0].id, 'dup-1')
  assert.equal(dammy.runs[0].task, null)
  assert.equal(dammy.runs[0].lastToolSummary, null)
  assert.equal(dammy.runs[0].room, null)
  assert.equal(dammy.runs[0].state, 'blocked')
  assert.equal(dammy.runs[0].blocker, 'Pending egress approval')

  const ada = project.agents.find((a) => a.bindingId === 'agent-2')
  assert.equal(ada.runs[0].state, 'blocked')
  assert.equal(ada.runs[0].room, 'backend')
  assert.equal(ada.runs[0].blocker, 'Agent over budget')

  const sage = project.agents.find((a) => a.bindingId === 'agent-3')
  assert.equal(sage.runs[0].state, 'blocked')
  assert.equal(sage.runs[0].blocker, 'Agent disabled')

  assertValidOfficeSnapshot({
    schemaVersion: 1,
    source: 'dam',
    snapshotAt: NOW_ISO,
    projects: [project, makeForbiddenProject('cipher', 'Cipher')],
  })
})

test('sanitizeApprovalBlocker maps unknown payloads to safe generic text', () => {
  assert.equal(sanitizeApprovalBlocker({ kind: 'egress' }), 'Pending egress approval')
  assert.equal(sanitizeApprovalBlocker({ type: 'external_authz' }), 'Pending external authz approval')
  assert.equal(sanitizeApprovalBlocker({ category: 'tool_exec' }), 'Pending tool approval')
  assert.equal(sanitizeApprovalBlocker({ kind: '/secret/path/token' }), 'Pending human approval')
})

test('validateBindingsConfigFallback enforces schema rules and rejects duplicates', () => {
  const valid = validateBindingsConfigFallback({
    schemaVersion: 1,
    bindings: [
      {
        projectId: 'atlas',
        projectName: 'Atlas',
        profileId: 'dammy',
        bindingId: 'agent-1',
        displayName: 'Dammy',
        role: 'research',
        defaultRoom: null,
      },
    ],
  })
  assert.equal(valid.ok, true)

  const duplicate = validateBindingsConfigFallback({
    schemaVersion: 1,
    bindings: [
      {
        projectId: 'atlas',
        projectName: 'Atlas',
        profileId: 'dammy',
        bindingId: 'agent-1',
        displayName: 'Dammy',
        role: 'research',
      },
      {
        projectId: 'beacon',
        projectName: 'Beacon',
        profileId: 'dammy',
        bindingId: 'agent-1',
        displayName: 'Dammy',
        role: 'research',
      },
    ],
  })
  assert.equal(duplicate.ok, false)

  const badFlag = validateBindingsConfigFallback({
    schemaVersion: 1,
    bindings: [
      {
        projectId: 'atlas',
        projectName: 'Atlas',
        profileId: 'dammy',
        bindingId: '--delete',
        displayName: 'Dammy',
        role: 'research',
      },
    ],
  })
  assert.equal(badFlag.ok, false)
})
