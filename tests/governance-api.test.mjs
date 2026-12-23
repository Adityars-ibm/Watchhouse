import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { createSessionManager } from '../server/auth.ts'
import { handleGovernanceRequest } from '../server/governance/routes.ts'
import {
  createGovernanceService,
  createInMemoryLedgerStore,
  createInMemoryViewerGrantStore,
} from '../server/governance/service.ts'

const BOOTSTRAP_SECRET = 'test-bootstrap-secret-1234567890'

function createMockRequest(method, url, headers = {}, body = undefined) {
  const emitter = new EventEmitter()
  const lowerHeaders = {}
  for (const [k, v] of Object.entries(headers)) {
    lowerHeaders[k.toLowerCase()] = v
  }
  emitter.method = method
  emitter.url = url
  emitter.headers = lowerHeaders
  emitter.destroy = () => {}

  queueMicrotask(() => {
    if (body !== undefined) {
      const buf = Buffer.isBuffer(body)
        ? body
        : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
      emitter.emit('data', buf)
    }
    emitter.emit('end')
  })

  return emitter
}

function createMockResponse() {
  const chunks = []
  let statusCode = 200
  const headers = new Map()
  let resolveDone
  const done = new Promise((resolve) => {
    resolveDone = resolve
  })

  const res = {
    writeHead(code, hdrs = {}) {
      statusCode = code
      for (const [k, v] of Object.entries(hdrs)) {
        headers.set(k.toLowerCase(), String(v))
      }
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      resolveDone()
    },
  }

  return {
    res,
    async finalize() {
      await done
      const buf = Buffer.concat(chunks)
      return {
        status: statusCode,
        headers: {
          get(name) {
            return headers.get(name.toLowerCase()) ?? null
          },
        },
        async arrayBuffer() {
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
        },
        async text() {
          return buf.toString('utf8')
        },
        async json() {
          return JSON.parse(buf.toString('utf8'))
        },
      }
    },
  }
}

async function startTestServer(opts = {}) {
  let nowMs = Date.parse('2026-12-23T04:00:00Z')
  const clock = opts.clock ?? (() => nowMs)
  const ledgerStore = opts.ledgerStore ?? createInMemoryLedgerStore(clock)
  const grantStore = opts.grantStore ?? createInMemoryViewerGrantStore()
  const sessionManager = createSessionManager({ bootstrapSecret: BOOTSTRAP_SECRET, clock })
  const service = createGovernanceService({
    ledgerStore,
    grantStore,
    controlAdapters: opts.controlAdapters,
    isRoomRevealed: opts.isRoomRevealed,
    clock,
  })
  const baseUrl = 'http://127.0.0.1:0'
  const ownerCookie = sessionManager.issueSessionCookie('owner-1').cookie.split(';')[0]

  async function request(urlStr, init = {}) {
    const parsed = new URL(urlStr)
    const pathWithQuery = `${parsed.pathname}${parsed.search}`
    const req = createMockRequest(init.method ?? 'GET', pathWithQuery, init.headers ?? {}, init.body)
    const mockRes = createMockResponse()
    const handled = await handleGovernanceRequest(req, mockRes.res, { service, sessionManager })
    if (!handled) {
      mockRes.res.writeHead(404, { 'Content-Type': 'application/json' })
      mockRes.res.end(JSON.stringify({ error: 'not_found' }))
    }
    return mockRes.finalize()
  }

  return {
    baseUrl,
    ownerCookie,
    service,
    ledgerStore,
    grantStore,
    request,
    advanceTime(ms) {
      nowMs += ms
    },
    async close() {},
  }
}

test('timeline search/filtering, append-only corrections, and chain tamper detection', async () => {
  const ctx = await startTestServer()
  try {
    const e1 = ctx.service.appendEvent({
      projectId: 'atlas',
      idempotencyKey: 'k-1',
      actor: { actorId: 'theo', actorKind: 'agent', displayName: 'Theo' },
      correlationId: 'corr-pr-42',
      source: 'delivery',
      action: 'delivery.pr.blocked',
      eventType: 'policy_check',
      summary: 'Blocked merge pending owner review.',
      result: 'blocked',
      highRisk: true,
      payload: {
        prId: 'pr-42',
        rawPrompt: 'TOP_SECRET_PROMPT_SHOULD_NOT_PERSIST',
        privateReasoning: 'PRIVATE_CHAIN_OF_THOUGHT',
        privateNotes: 'PRIVATE_NOTE_TEXT',
        candidateSecret: 'sk-1234567890abcdefghij',
      },
    })
    const originalHash = e1.eventHash
    const originalSeq = e1.sequence
    const originalSummary = e1.summary

    // Sensitive content stripped on write
    const serialized = JSON.stringify(e1)
    assert.equal(serialized.includes('TOP_SECRET_PROMPT_SHOULD_NOT_PERSIST'), false)
    assert.equal(serialized.includes('PRIVATE_CHAIN_OF_THOUGHT'), false)
    assert.equal(serialized.includes('PRIVATE_NOTE_TEXT'), false)
    assert.equal(serialized.includes('sk-1234567890abcdefghij'), false)
    assert.ok(e1.redactedFields.includes('payload.rawPrompt'))
    assert.ok(e1.redactedFields.includes('payload.privateReasoning'))
    assert.ok(e1.redactedFields.includes('payload.privateNotes'))
    assert.ok(e1.redactedFields.includes('payload.candidateSecret'))

    ctx.service.appendEvent({
      projectId: 'atlas',
      idempotencyKey: 'k-2',
      actor: { actorId: 'owner', actorKind: 'owner' },
      correlationId: 'corr-other',
      source: 'memory',
      action: 'memory.promote',
      eventType: 'memory_change',
      summary: 'Promoted project coding convention.',
      result: 'succeeded',
    })

    // Append-only correction via HTTP does NOT mutate original event
    const corrRes = await ctx.request(`${ctx.baseUrl}/api/v1/governance/events/${e1.id}/corrections`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ctx.ownerCookie,
      },
      body: JSON.stringify({
        projectId: 'atlas',
        reason: 'Updated test count from 40 to 42 after full matrix.',
        correctedFields: { testsPassed: 42 },
        idempotencyKey: 'corr-k-1',
      }),
    })
    assert.equal(corrRes.status, 201)
    assert.equal(corrRes.headers.get('cache-control'), 'no-store')

    // Filter by correlationId and search
    const tlRes = await ctx.request(
      `${ctx.baseUrl}/api/v1/governance/timeline?projectId=atlas&correlationId=corr-pr-42&search=42`,
      { headers: { Cookie: ctx.ownerCookie } },
    )
    assert.equal(tlRes.status, 200)
    const tlJson = await tlRes.json()
    assert.ok(tlJson.timeline.length >= 1)
    const origEntry = tlJson.timeline.find((x) => x.event.id === e1.id)
    assert.ok(origEntry)
    assert.equal(origEntry.event.eventHash, originalHash)
    assert.equal(origEntry.event.sequence, originalSeq)
    assert.equal(origEntry.event.summary, originalSummary)
    assert.equal(origEntry.corrections.length, 1)
    assert.equal(origEntry.corrections[0].correctedFields.testsPassed, 42)
    assert.equal(tlJson.reviewPolicy.fastPathRequiredApprovals, 1)
    assert.equal(tlJson.reviewPolicy.functionalRequiredApprovals, 2)

    // Verify chain passes
    const verifyRes = await ctx.request(`${ctx.baseUrl}/api/v1/governance/verify?projectId=atlas`, {
      headers: { Cookie: ctx.ownerCookie },
    })
    assert.equal(verifyRes.status, 200)
    const verified = await verifyRes.json()
    assert.equal(verified.valid, true)
    assert.equal(verified.brokenAtSequence, null)
  } finally {
    await ctx.close()
  }
})

test('blind-submission masking hides content in timeline, search, and exports until reveal', async () => {
  const ctx = await startTestServer()
  try {
    ctx.service.appendEvent({
      projectId: 'atlas',
      idempotencyKey: 'blind-1',
      actor: { actorId: 'sage', actorKind: 'agent', displayName: 'Sage' },
      correlationId: 'corr-room-9',
      source: 'rooms',
      action: 'rooms.position.submit',
      eventType: 'review',
      summary: 'VETO: HIDDEN_STANCE_SECRET_TEXT about auth schema',
      statedRationale: 'HIDDEN_RATIONALE_SECRET',
      result: 'recorded',
      evidenceRefs: [{ kind: 'position', id: 'pos-1', label: 'HIDDEN_EVIDENCE_LABEL' }],
      payload: {
        roomId: 'room-9',
        phase: 'blind_round_1',
        round: 1,
        stance: 'veto',
        positionText: 'HIDDEN_PAYLOAD_POSITION',
      },
    })

    // Timeline masks unrevealed blind submission
    const tl = ctx.service.getTimeline({ projectId: 'atlas' })
    assert.equal(tl.length, 1)
    assert.equal(tl[0].blindMasked, true)
    const json = JSON.stringify(tl[0])
    assert.equal(json.includes('HIDDEN_STANCE_SECRET_TEXT'), false)
    assert.equal(json.includes('HIDDEN_RATIONALE_SECRET'), false)
    assert.equal(json.includes('HIDDEN_EVIDENCE_LABEL'), false)
    assert.equal(json.includes('HIDDEN_PAYLOAD_POSITION'), false)

    // Search MUST NOT leak hidden blind content
    const searchHidden = ctx.service.getTimeline({
      projectId: 'atlas',
      search: 'HIDDEN_STANCE_SECRET_TEXT',
    })
    assert.equal(searchHidden.length, 0)

    // Exports preserve blind masking
    for (const format of ['md', 'html', 'pdf']) {
      const expRes = await ctx.request(
        `${ctx.baseUrl}/api/v1/governance/export?projectId=atlas&format=${format}`,
        { headers: { Cookie: ctx.ownerCookie } },
      )
      assert.equal(expRes.status, 200)
      const bodyText = await expRes.text()
      assert.equal(bodyText.includes('HIDDEN_STANCE_SECRET_TEXT'), false)
      assert.equal(bodyText.includes('HIDDEN_PAYLOAD_POSITION'), false)
      assert.equal(bodyText.includes('HIDDEN_EVIDENCE_LABEL'), false)
    }

    // Once revealed, timeline reveals content
    ctx.service.appendEvent({
      projectId: 'atlas',
      idempotencyKey: 'reveal-1',
      actor: { actorId: 'owner', actorKind: 'owner' },
      correlationId: 'corr-room-9',
      source: 'rooms',
      action: 'rooms.round.reveal',
      eventType: 'human_intervention',
      summary: 'Revealed round 1 for room-9.',
      result: 'succeeded',
      payload: { roomId: 'room-9', phase: 'revealed_round_1', revealed: true },
    })

    const afterReveal = ctx.service.getTimeline({ projectId: 'atlas' })
    const entry = afterReveal.find((e) => e.event.idempotencyKey === 'blind-1')
    assert.equal(entry.blindMasked, false)
    assert.ok(entry.event.summary.includes('HIDDEN_STANCE_SECRET_TEXT'))
  } finally {
    await ctx.close()
  }
})

test('viewer grant issuance, strict project scoping with zero cross-project leaks, and immediate revocation', async () => {
  const ctx = await startTestServer()
  try {
    // Seed events in two separate projects
    ctx.service.appendEvent({
      projectId: 'atlas',
      idempotencyKey: 'a-1',
      actor: { actorId: 'owner', actorKind: 'owner' },
      source: 'delivery',
      action: 'delivery.pr.merge',
      eventType: 'release',
      summary: 'Atlas release v1.0 shipped.',
      result: 'succeeded',
    })
    ctx.service.appendEvent({
      projectId: 'secret-proj',
      idempotencyKey: 's-1',
      actor: { actorId: 'owner', actorKind: 'owner' },
      source: 'delivery',
      action: 'delivery.pr.merge',
      eventType: 'release',
      summary: 'SECRET_PROJECT_TITLE_CONFIDENTIAL',
      result: 'succeeded',
    })

    // Unauthenticated rejected 401
    const unauthRes = await ctx.request(`${ctx.baseUrl}/api/v1/governance/timeline?projectId=atlas`)
    assert.equal(unauthRes.status, 401)

    // Query-string credentials rejected 403
    const qsRes = await ctx.request(
      `${ctx.baseUrl}/api/v1/governance/timeline?projectId=atlas&token=whv_live_fake`,
    )
    assert.equal(qsRes.status, 403)

    // Issue viewer grant scoped strictly to 'atlas'
    const issueRes = await ctx.request(`${ctx.baseUrl}/api/v1/governance/grants`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ctx.ownerCookie,
      },
      body: JSON.stringify({
        projectId: 'atlas',
        label: 'Q4 External Auditor',
        scopes: ['timeline:read', 'audit:read', 'controls:read', 'export:read'],
        idempotencyKey: 'grant-q4-1',
      }),
    })
    assert.equal(issueRes.status, 201)
    const issued = await issueRes.json()
    assert.ok(issued.token.startsWith('whv_live_'))
    assert.ok(issued.ledgerEventId)
    assert.equal('tokenHash' in issued.grant, false)

    // Stored grant has hash only, NEVER plaintext token
    const stored = ctx.grantStore.getById(issued.grant.id)
    assert.ok(stored.tokenHash)
    assert.notEqual(stored.tokenHash, issued.token)
    assert.equal(JSON.stringify(stored).includes(issued.token), false)

    // List grants NEVER returns plaintext token or tokenHash
    const listRes = await ctx.request(`${ctx.baseUrl}/api/v1/governance/grants?projectId=atlas`, {
      headers: { Cookie: ctx.ownerCookie },
    })
    assert.equal(listRes.status, 200)
    const listText = await listRes.text()
    assert.equal(listText.includes(issued.token), false)
    assert.equal(listText.includes(stored.tokenHash), false)

    // Valid viewer can read scoped project
    const okTl = await ctx.request(`${ctx.baseUrl}/api/v1/governance/timeline?projectId=atlas`, {
      headers: { Authorization: `Bearer ${issued.token}` },
    })
    assert.equal(okTl.status, 200)
    const okJson = await okTl.json()
    assert.ok(okJson.timeline.some((x) => x.event.summary.includes('Atlas release v1.0')))

    // Cross-project read returns 403 with ZERO counts, titles, or existence leaks
    for (const path of [
      '/api/v1/governance/timeline?projectId=secret-proj',
      '/api/v1/governance/events?projectId=secret-proj',
      '/api/v1/governance/verify?projectId=secret-proj',
      '/api/v1/governance/controls?projectId=secret-proj',
      '/api/v1/governance/export?projectId=secret-proj&format=md',
      '/api/v1/governance/timeline?projectId=nonexistent-proj',
    ]) {
      const crossRes = await ctx.request(`${ctx.baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${issued.token}` },
      })
      assert.equal(crossRes.status, 403, `expected 403 for ${path}`)
      const text = await crossRes.text()
      assert.equal(text, JSON.stringify({ error: 'forbidden' }))
      assert.equal(text.includes('SECRET_PROJECT_TITLE_CONFIDENTIAL'), false)
      assert.equal(text.includes('secret-proj'), false)
    }

    // Viewer blocked from ALL mutations and owner-only endpoints
    const viewerMutations = [
      { method: 'POST', path: '/api/v1/governance/events', body: { projectId: 'atlas' } },
      { method: 'POST', path: '/api/v1/governance/controls', body: { projectId: 'atlas' } },
      { method: 'GET', path: '/api/v1/governance/grants?projectId=atlas' },
      { method: 'POST', path: '/api/v1/governance/grants', body: { projectId: 'atlas' } },
      {
        method: 'POST',
        path: `/api/v1/governance/grants/${issued.grant.id}/revoke`,
        body: { reason: 'self', idempotencyKey: 'rk-bad' },
      },
      { method: 'GET', path: '/api/v1/governance/retention?projectId=atlas' },
      { method: 'PUT', path: '/api/v1/governance/retention', body: { projectId: 'atlas', retentionDays: 30 } },
    ]
    for (const reqSpec of viewerMutations) {
      const res = await ctx.request(`${ctx.baseUrl}${reqSpec.path}`, {
        method: reqSpec.method,
        headers: {
          Authorization: `Bearer ${issued.token}`,
          ...(reqSpec.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: reqSpec.body ? JSON.stringify(reqSpec.body) : undefined,
      })
      assert.equal(res.status, 403, `expected 403 for ${reqSpec.method} ${reqSpec.path}`)
    }

    // Revoke grant immediately via owner
    const revRes = await ctx.request(
      `${ctx.baseUrl}/api/v1/governance/grants/${issued.grant.id}/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ctx.ownerCookie,
        },
        body: JSON.stringify({
          reason: 'Audit window closed',
          idempotencyKey: 'revoke-q4-1',
        }),
      },
    )
    assert.equal(revRes.status, 200)
    const revJson = await revRes.json()
    assert.equal(revJson.grant.status, 'revoked')
    assert.ok(revJson.ledgerEventId)

    // Revoked token IMMEDIATELY denied on reads AND exports
    for (const path of [
      '/api/v1/governance/timeline?projectId=atlas',
      '/api/v1/governance/export?projectId=atlas&format=pdf',
    ]) {
      const deniedRes = await ctx.request(`${ctx.baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${issued.token}` },
      })
      assert.equal(deniedRes.status, 403)
      assert.equal(await deniedRes.text(), JSON.stringify({ error: 'forbidden' }))
    }

    // Ledger contains viewer_grant audit events and NEVER the plaintext token
    const auditEvents = ctx.service.listEvents({ projectId: 'atlas', eventType: 'viewer_grant' })
    assert.equal(auditEvents.length, 2)
    assert.equal(JSON.stringify(auditEvents).includes(issued.token), false)
  } finally {
    await ctx.close()
  }
})

test('exports: Markdown, XSS-escaped standalone HTML, valid PDF 1.4 with xref offsets, and ledger audit events', async () => {
  const ctx = await startTestServer()
  try {
    ctx.service.appendEvent({
      projectId: 'atlas',
      idempotencyKey: 'exp-src-1',
      actor: { actorId: 'theo', actorKind: 'agent', displayName: 'Theo <script>alert(1)</script>' },
      correlationId: 'corr-export-1',
      source: 'delivery',
      action: 'delivery.pr.merged',
      eventType: 'outcome',
      summary: 'Merged PR #77 safely <img src=x onerror=alert(2)> (parens) \\backslash.',
      statedRationale: 'All checks passed; secret sk-99999999999999999999 redacted.',
      result: 'succeeded',
      evidenceRefs: [
        {
          kind: 'pr',
          id: 'pr-77',
          label: 'PR #77',
          uri: 'https://github.com/org/repo/pull/77',
        },
      ],
    })

    // Markdown export
    const mdRes = await ctx.request(`${ctx.baseUrl}/api/v1/governance/export?projectId=atlas&format=md`, {
      headers: { Cookie: ctx.ownerCookie },
    })
    assert.equal(mdRes.status, 200)
    assert.match(mdRes.headers.get('content-type') ?? '', /^text\/markdown/)
    assert.ok(mdRes.headers.get('x-watchhouse-ledger-event-id'))
    const md = await mdRes.text()
    assert.ok(md.includes('Merged PR #77 safely'))
    assert.ok(md.includes('https://github.com/org/repo/pull/77'))
    assert.equal(md.includes('sk-99999999999999999999'), false)

    // Standalone HTML export (XSS escaped, zero external assets/scripts)
    const htmlRes = await ctx.request(
      `${ctx.baseUrl}/api/v1/governance/export?projectId=atlas&format=html`,
      { headers: { Cookie: ctx.ownerCookie } },
    )
    assert.equal(htmlRes.status, 200)
    assert.match(htmlRes.headers.get('content-type') ?? '', /^text\/html/)
    const html = await htmlRes.text()
    assert.equal(html.includes('<script>alert(1)</script>'), false)
    assert.equal(html.includes('<img src=x onerror=alert(2)>'), false)
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
    assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'))
    assert.ok(html.includes("default-src 'none'"))
    assert.equal(/https?:\/\/cdn\./i.test(html), false)

    // Built-in PDF 1.4 export (valid header, objects, accurate xref byte offsets, trailer, EOF)
    const pdfRes = await ctx.request(`${ctx.baseUrl}/api/v1/governance/export?projectId=atlas&format=pdf`, {
      headers: { Cookie: ctx.ownerCookie },
    })
    assert.equal(pdfRes.status, 200)
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf')
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer())
    const pdfText = pdfBuf.toString('utf8')
    assert.ok(pdfText.startsWith('%PDF-1.4\n'))
    assert.ok(pdfText.includes('/Type /Catalog'))
    assert.ok(pdfText.includes('/Type /Pages'))
    assert.ok(pdfText.includes('/BaseFont /Helvetica'))
    assert.ok(pdfText.includes('Merged PR #77 safely'))
    assert.ok(pdfText.includes('\\(parens\\)'))
    assert.ok(pdfText.includes('\\\\backslash'))
    assert.ok(pdfText.includes('xref\n'))
    assert.ok(pdfText.includes('trailer\n'))
    assert.ok(pdfText.trimEnd().endsWith('%%EOF'))

    // Validate EVERY xref byte offset points directly to its `<n> 0 obj`
    const startxrefMatch = /startxref\n(\d+)\n%%EOF/.exec(pdfText)
    assert.ok(startxrefMatch)
    const startxrefOffset = Number(startxrefMatch[1])
    assert.equal(pdfBuf.subarray(startxrefOffset, startxrefOffset + 5).toString('utf8'), 'xref\n')
    const xrefLines = pdfText.slice(startxrefOffset).split('\n')
    const headerParts = xrefLines[1].split(' ')
    const objCount = Number(headerParts[1])
    for (let i = 1; i < objCount; i += 1) {
      const entryOffset = Number(xrefLines[2 + i].slice(0, 10))
      const expectedPrefix = `${i} 0 obj\n`
      assert.equal(
        pdfBuf.subarray(entryOffset, entryOffset + expectedPrefix.length).toString('utf8'),
        expectedPrefix,
        `xref offset mismatch for object ${i}`,
      )
    }

    // All 3 exports recorded audited 'export' events in ledger
    const exportEvents = ctx.service.listEvents({ projectId: 'atlas', eventType: 'export' })
    assert.equal(exportEvents.length, 3)
  } finally {
    await ctx.close()
  }
})

test('retention policy defaults to 365 days, updates are audited, and tombstoning preserves chain validity', async () => {
  const ctx = await startTestServer()
  try {
    // Default is 365 days
    const defRes = await ctx.request(`${ctx.baseUrl}/api/v1/governance/retention?projectId=atlas`, {
      headers: { Cookie: ctx.ownerCookie },
    })
    assert.equal(defRes.status, 200)
    const defPolicy = await defRes.json()
    assert.equal(defPolicy.retentionDays, 365)

    // Seed one old event (400 days ago) and one recent event (5 days ago)
    ctx.service.appendEvent({
      projectId: 'atlas',
      idempotencyKey: 'old-evt-1',
      timestamp: '2025-11-18T00:00:00.000Z',
      actor: { actorId: 'theo', actorKind: 'agent' },
      source: 'runs',
      action: 'runs.completed',
      eventType: 'outcome',
      summary: 'Old run payload that should expire.',
      result: 'succeeded',
      payload: { detail: 'OLD_DATA_TO_TOMBSTONE' },
    })
    ctx.service.appendEvent({
      projectId: 'atlas',
      idempotencyKey: 'new-evt-1',
      timestamp: '2026-12-18T00:00:00.000Z',
      actor: { actorId: 'theo', actorKind: 'agent' },
      source: 'runs',
      action: 'runs.completed',
      eventType: 'outcome',
      summary: 'Recent run payload that stays intact.',
      result: 'succeeded',
      payload: { detail: 'KEEP_ME' },
    })

    // Update retention to 90 days and run sweep
    const putRes = await ctx.request(`${ctx.baseUrl}/api/v1/governance/retention`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ctx.ownerCookie,
      },
      body: JSON.stringify({
        projectId: 'atlas',
        retentionDays: 90,
        runSweep: true,
        idempotencyKey: 'ret-90-sweep',
      }),
    })
    assert.equal(putRes.status, 200)
    const putJson = await putRes.json()
    assert.equal(putJson.policy.retentionDays, 90)
    assert.equal(putJson.sweep.tombstonedCount, 1)
    assert.equal(putJson.sweep.verifiedAfterSweep, true)

    const events = ctx.service.listEvents({ projectId: 'atlas' })
    const oldEvt = events.find((e) => e.idempotencyKey === 'old-evt-1')
    const newEvt = events.find((e) => e.idempotencyKey === 'new-evt-1')
    assert.equal(oldEvt.isTombstoned, true)
    assert.equal(oldEvt.payload, null)
    assert.equal(oldEvt.gap.code, 'retention_tombstone')
    assert.equal(newEvt.isTombstoned, false)
    assert.deepEqual(newEvt.payload, { detail: 'KEEP_ME' })

    const verify = ctx.service.verifyChain('atlas')
    assert.equal(verify.valid, true)
    assert.equal(verify.tombstonedCount, 1)
  } finally {
    await ctx.close()
  }
})

test('controls fail closed when high-risk ledger write fails and revoke grant controls take immediate effect', async () => {
  let adapterCalled = false
  const failingLedger = createInMemoryLedgerStore()
  const originalAppend = failingLedger.appendEvent.bind(failingLedger)
  let shouldFail = true
  failingLedger.appendEvent = (input) => {
    if (shouldFail && input.highRisk) {
      throw new Error('disk full')
    }
    return originalAppend(input)
  }

  const ctx = await startTestServer({
    ledgerStore: failingLedger,
    controlAdapters: {
      freeze: () => {
        adapterCalled = true
        return { status: 'applied', verificationStatus: 'verified' }
      },
    },
  })

  try {
    await assert.rejects(
      () =>
        ctx.service.executeControl(
          {
            projectId: 'atlas',
            kind: 'freeze',
            targetKind: 'project',
            targetId: 'atlas',
            scope: 'project:atlas',
            impact: 'Pauses all active runs.',
            rationale: 'Investigating alert.',
            idempotencyKey: 'ctrl-fail-1',
          },
          { actorId: 'owner', actorKind: 'owner' },
        ),
      /disk full/,
    )
    assert.equal(adapterCalled, false)

    // Restore ledger and verify control executes & records cleanly
    shouldFail = false
    const ctrl = await ctx.service.executeControl(
      {
        projectId: 'atlas',
        kind: 'freeze',
        targetKind: 'project',
        targetId: 'atlas',
        scope: 'project:atlas',
        impact: 'Pauses all active runs.',
        rationale: 'Investigating alert.',
        idempotencyKey: 'ctrl-ok-1',
      },
      { actorId: 'owner', actorKind: 'owner' },
    )
    assert.equal(adapterCalled, true)
    assert.equal(ctrl.status, 'applied')
    assert.equal(ctrl.verificationStatus, 'verified')
    assert.ok(ctrl.ledgerEventId)
    assert.equal(ctx.service.getControls('atlas').length, 1)

    // Revoking a grant via unified control immediately invalidates the token
    const issued = ctx.service.issueGrant(
      {
        projectId: 'atlas',
        label: 'Scoped Control Test',
        scopes: ['timeline:read'],
        idempotencyKey: 'grant-ctrl-1',
      },
      { actorId: 'owner', actorKind: 'owner' },
    )
    // X-Watchhouse-Viewer-Token works for timeline:read, denied for export:read (no export event created)
    const okTl = await ctx.request(`${ctx.baseUrl}/api/v1/governance/timeline?projectId=atlas`, {
      headers: { 'X-Watchhouse-Viewer-Token': issued.token },
    })
    assert.equal(okTl.status, 200)
    const deniedExp = await ctx.request(
      `${ctx.baseUrl}/api/v1/governance/export?projectId=atlas&format=md`,
      { headers: { 'X-Watchhouse-Viewer-Token': issued.token } },
    )
    assert.equal(deniedExp.status, 403)
    assert.equal(ctx.service.listEvents({ projectId: 'atlas', eventType: 'export' }).length, 0)

    // Execute revoke control targeting the grant
    const revokeCtrl = await ctx.request(`${ctx.baseUrl}/api/v1/governance/controls`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ctx.ownerCookie },
      body: JSON.stringify({
        projectId: 'atlas',
        kind: 'revoke',
        targetKind: 'grant',
        targetId: issued.grant.id,
        scope: 'project:atlas viewer grant',
        impact: 'Invalidates token immediately',
        rationale: 'Completed review',
        idempotencyKey: 'ctrl-revoke-grant-1',
      }),
    })
    assert.equal(revokeCtrl.status, 201)

    const afterRevoke = await ctx.request(`${ctx.baseUrl}/api/v1/governance/timeline?projectId=atlas`, {
      headers: { Authorization: `Bearer ${issued.token}` },
    })
    assert.equal(afterRevoke.status, 403)
  } finally {
    await ctx.close()
  }
})

test('expired viewer grant tokens are rejected and tamper detection reports brokenAtSequence', async () => {
  const ctx = await startTestServer()
  try {
    const issued = ctx.service.issueGrant(
      {
        projectId: 'atlas',
        label: 'Short-lived auditor',
        scopes: ['timeline:read', 'audit:read'],
        expiresAt: '2026-12-23T04:05:00.000Z',
        idempotencyKey: 'grant-exp-1',
      },
      { actorId: 'owner', actorKind: 'owner' },
    )
    const beforeExp = await ctx.request(`${ctx.baseUrl}/api/v1/governance/timeline?projectId=atlas`, {
      headers: { Authorization: `Bearer ${issued.token}` },
    })
    assert.equal(beforeExp.status, 200)

    ctx.advanceTime(6 * 60 * 1000)
    const afterExp = await ctx.request(`${ctx.baseUrl}/api/v1/governance/timeline?projectId=atlas`, {
      headers: { Authorization: `Bearer ${issued.token}` },
    })
    assert.equal(afterExp.status, 403)
    assert.equal(await afterExp.text(), JSON.stringify({ error: 'forbidden' }))

    // Verify tamper detection surfaces valid: false + brokenAtSequence via /verify route
    const tamperedLedger = createInMemoryLedgerStore()
    const origVerify = tamperedLedger.verifyChain.bind(tamperedLedger)
    tamperedLedger.verifyChain = (projectId) => ({
      ...origVerify(projectId),
      valid: false,
      brokenAtSequence: 2,
      failureReason: 'eventHash mismatch',
    })
    const tamperedCtx = await startTestServer({ ledgerStore: tamperedLedger })
    try {
      const vRes = await tamperedCtx.request(
        `${tamperedCtx.baseUrl}/api/v1/governance/verify?projectId=atlas`,
        { headers: { Cookie: tamperedCtx.ownerCookie } },
      )
      assert.equal(vRes.status, 200)
      const vJson = await vRes.json()
      assert.equal(vJson.valid, false)
      assert.equal(vJson.brokenAtSequence, 2)
      assert.equal(vJson.failureReason, 'eventHash mismatch')
    } finally {
      await tamperedCtx.close()
    }
  } finally {
    await ctx.close()
  }
})
