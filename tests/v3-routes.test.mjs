import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registryFixture } from '../contracts/registry-fixtures.ts'
import { createSessionManager } from '../server/auth.ts'
import { createDamPoller } from '../server/dam/poller.ts'
import { createOfficeServer } from '../server/index.ts'
import { ensureArchivedProjectsTable } from '../server/onboarding/lifecycle.ts'
import { ensureProjectWorkspacesTable } from '../server/onboarding/workspace-bootstrap.ts'
import { createRegistryService } from '../server/registry/service.ts'
import { createRunControlStore } from '../server/store/run-control-store.ts'
import { openRegistryStore } from '../server/store/sqlite-store.ts'

const BOOTSTRAP_SECRET = 'test-bootstrap-secret-v3-routes-123456'

function dispatchToServer({ server, port, path, method = 'GET', headers = {}, body = undefined }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8')
    const normalizedHeaders = {}
    for (const [k, v] of Object.entries({ Host: `127.0.0.1:${port}`, ...headers })) {
      normalizedHeaders[k.toLowerCase()] = String(v)
    }
    if (payload !== undefined) {
      normalizedHeaders['content-type'] = 'application/json'
      normalizedHeaders['content-length'] = String(payload.byteLength)
    }

    const reqSocket = {
      remoteAddress: '127.0.0.1',
      localPort: port,
      encrypted: false,
      writable: true,
      destroyed: false,
      destroy() {
        this.destroyed = true
      },
      cork() {},
      uncork() {},
      setTimeout() {},
      removeListener() {},
      on() {
        return this
      },
      once() {
        return this
      },
      emit() {
        return false
      },
    }

    const req = new http.IncomingMessage(reqSocket)
    req.url = path
    req.method = method
    req.headers = normalizedHeaders

    const res = new http.ServerResponse(req)
    const chunks = []
    const capturedHeaders = {}
    res.assignSocket(reqSocket)
    const origWriteHead = res.writeHead.bind(res)
    res.writeHead = (statusCode, statusMessage, hdrs) => {
      const headerObj = typeof statusMessage === 'object' && statusMessage !== null ? statusMessage : hdrs
      if (headerObj && typeof headerObj === 'object') {
        for (const [k, v] of Object.entries(headerObj)) {
          capturedHeaders[k.toLowerCase()] = v
        }
      }
      return origWriteHead(statusCode, statusMessage, hdrs)
    }
    res.write = (chunk, encoding, cb) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding))
      }
      if (typeof encoding === 'function') encoding()
      else if (typeof cb === 'function') cb()
      return true
    }
    res.end = (chunk, encoding, cb) => {
      if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding))
      }
      res.emit('finish')
      const text = Buffer.concat(chunks).toString('utf8')
      let json = null
      try {
        json = text ? JSON.parse(text) : null
      } catch (err) {
        reject(err)
        return res
      }
      const mergedHeaders = {}
      for (const [k, v] of Object.entries(res.getHeaders())) {
        mergedHeaders[k.toLowerCase()] = v
      }
      Object.assign(mergedHeaders, capturedHeaders)
      resolve({
        status: res.statusCode ?? 0,
        headers: mergedHeaders,
        text,
        json,
      })
      if (typeof chunk === 'function') chunk()
      else if (typeof encoding === 'function') encoding()
      else if (typeof cb === 'function') cb()
      return res
    }

    server.server.emit('request', req, res)
    if (payload !== undefined) {
      req.push(payload)
    }
    req.push(null)
  })
}

function createMockPoller() {
  const adapter = {
    async listAgents() {
      return [{ id: 'agent-atlas-ada', name: 'Ada', disabled: false, overBudget: false }]
    },
    async listPendingApprovals() {
      return []
    },
    async listSessions() {
      return []
    },
    async getCliVersion() {
      return 'dam-test-1.0'
    },
    getDetectedVersions() {
      return { cliVersion: 'dam-test-1.0', serverVersion: 'srv-test-1.0' }
    },
  }
  return createDamPoller({
    adapter,
    bindings: [
      {
        bindingId: 'agent-atlas-ada',
        projectId: 'atlas',
        projectName: 'Atlas',
        displayName: 'Ada',
        role: 'backend',
        room: 'build',
      },
    ],
  })
}

async function createTestServer(t, { activeRunProjectIds = new Set() } = {}) {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'wh-v3-routes-'))
  const poller = createMockPoller()
  await poller.pollOnce()

  const registryStore = openRegistryStore({ dbPath: ':memory:' })
  ensureArchivedProjectsTable(registryStore.db)
  ensureProjectWorkspacesTable(registryStore.db)

  const registry = createRegistryService({
    store: registryStore,
    getDiscoveredAgents: () => poller.getDiscoveredAgents(),
  })
  const fx = registryFixture()
  registry.apply({
    expectedRevision: 0,
    idempotencyKey: 'seed-v3-routes-1',
    projects: fx.projects,
    profiles: fx.profiles,
    bindings: fx.bindings,
  })

  const baseRunStore = createRunControlStore({
    db: registryStore.db,
    transaction: registryStore.transaction,
  })
  const runStore = {
    listRuns(filter) {
      if (filter?.projectId && activeRunProjectIds.has(filter.projectId)) {
        return [{ runId: 'run-active-1', projectId: filter.projectId, state: 'running' }]
      }
      return baseRunStore.listRuns(filter)
    },
  }

  const sessionManager = createSessionManager({
    bootstrapSecret: BOOTSTRAP_SECRET,
    ownerId: 'local-owner',
  })

  const port = 8787
  const server = createOfficeServer({
    poller,
    sessionManager,
    registry,
    projectLifecycle: {
      db: registryStore.db,
      runStore,
      workspaceRoot,
      getGithubToken: () => 'ghp_FAKE_TOKEN_FOR_REDACTION_CHECK',
    },
    port,
  })

  const requestJson = (opts) => dispatchToServer({ server, port, ...opts })

  t.after(() => {
    registryStore.close()
    rmSync(workspaceRoot, { recursive: true, force: true })
  })

  const authRes = await requestJson({
    path: '/api/v1/auth/session',
    method: 'POST',
    headers: { Authorization: `Bearer ${BOOTSTRAP_SECRET}` },
  })
  assert.equal(authRes.status, 200)
  const rawSetCookie = authRes.headers['set-cookie']
  const setCookieList = Array.isArray(rawSetCookie)
    ? rawSetCookie
    : typeof rawSetCookie === 'string'
      ? [rawSetCookie]
      : []
  assert.ok(setCookieList.length > 0)
  const cookie = setCookieList[0].split(';')[0]

  return { requestJson, cookie, db: registryStore.db, workspaceRoot, projects: fx.projects }
}

test('v3 lifecycle & workspace routes enforce auth (401), origin (403), route ordering, and safe :id decoding', async (t) => {
  const { requestJson, cookie } = await createTestServer(t)

  const protectedRoutes = [
    ['GET', '/api/v1/onboarding/projects/archived'],
    ['POST', '/api/v1/onboarding/projects/atlas/archive'],
    ['POST', '/api/v1/onboarding/projects/atlas/restore'],
    ['DELETE', '/api/v1/onboarding/projects/atlas'],
    ['GET', '/api/v1/onboarding/projects/atlas/workspace'],
    ['POST', '/api/v1/onboarding/projects/atlas/workspace/clone'],
    ['POST', '/api/v1/onboarding/projects/atlas/workspace/bootstrap'],
  ]

  for (const [method, path] of protectedRoutes) {
    const res = await requestJson({ path, method })
    assert.equal(res.status, 401, `${method} ${path} should require owner session`)
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
  }

  // Untrusted Origin rejected with 403 before route handling.
  const badOriginRes = await requestJson({
    path: '/api/v1/onboarding/projects/archived',
    method: 'GET',
    headers: { Cookie: cookie, Origin: 'https://evil.example' },
  })
  assert.equal(badOriginRes.status, 403)

  // Route ordering: /archived must not match /:id DELETE.
  const wrongMethodArchived = await requestJson({
    path: '/api/v1/onboarding/projects/archived',
    method: 'DELETE',
    headers: { Cookie: cookie },
    body: { confirmName: 'archived' },
  })
  assert.equal(wrongMethodArchived.status, 405)

  // Invalid/traversal :id segments rejected with 400.
  for (const badId of ['%2e%2e', '%2e', 'foo%2fbar', 'foo%5cbar', 'foo%00bar', '%E0%A4%A']) {
    const res = await requestJson({
      path: `/api/v1/onboarding/projects/${badId}/workspace`,
      method: 'GET',
      headers: { Cookie: cookie },
    })
    assert.equal(res.status, 400, `Expected 400 for projectId=${badId}`)
  }
})

test('v3 lifecycle routes support archive, list archived, restore, confirmName 422, active-run 409, and delete', async (t) => {
  const activeRunProjectIds = new Set(['atlas'])
  const { requestJson, cookie, db, workspaceRoot, projects } = await createTestServer(t, {
    activeRunProjectIds,
  })
  const atlas = projects.find((p) => p.id === 'atlas')
  assert.ok(atlas)

  // Initially empty archived list.
  const emptyList = await requestJson({
    path: '/api/v1/onboarding/projects/archived',
    method: 'GET',
    headers: { Cookie: cookie },
  })
  assert.equal(emptyList.status, 200)
  assert.equal(emptyList.headers['cache-control'], 'no-store')
  assert.deepEqual(emptyList.json, { schemaVersion: 1, projects: [] })

  // Active run blocks archive (409) and delete (409).
  const archiveBlocked = await requestJson({
    path: '/api/v1/onboarding/projects/atlas/archive',
    method: 'POST',
    headers: { Cookie: cookie },
    body: {},
  })
  assert.equal(archiveBlocked.status, 409)

  const deleteBlocked = await requestJson({
    path: '/api/v1/onboarding/projects/atlas',
    method: 'DELETE',
    headers: { Cookie: cookie },
    body: { confirmName: atlas.name },
  })
  assert.equal(deleteBlocked.status, 409)

  // Confirm name mismatch returns 422.
  const badConfirm = await requestJson({
    path: '/api/v1/onboarding/projects/atlas',
    method: 'DELETE',
    headers: { Cookie: cookie },
    body: { confirmName: 'Wrong Name' },
  })
  assert.equal(badConfirm.status, 422)

  // Non-object JSON body returns 400.
  const badBody = await requestJson({
    path: '/api/v1/onboarding/projects/atlas',
    method: 'DELETE',
    headers: { Cookie: cookie },
    body: ['not-an-object'],
  })
  assert.equal(badBody.status, 400)

  // Clear active run -> archive succeeds.
  activeRunProjectIds.delete('atlas')
  const archived = await requestJson({
    path: '/api/v1/onboarding/projects/atlas/archive',
    method: 'POST',
    headers: { Cookie: cookie },
    body: {},
  })
  assert.equal(archived.status, 200)
  assert.equal(archived.json.schemaVersion, 1)
  assert.equal(archived.json.projectId, 'atlas')
  assert.ok(typeof archived.json.archivedAt === 'string')

  // List archived returns atlas.
  const listRes = await requestJson({
    path: '/api/v1/onboarding/projects/archived',
    method: 'GET',
    headers: { Cookie: cookie },
  })
  assert.equal(listRes.status, 200)
  assert.equal(listRes.json.schemaVersion, 1)
  assert.equal(listRes.json.projects.length, 1)
  assert.equal(listRes.json.projects[0].id, 'atlas')
  assert.equal(listRes.json.projects[0].name, atlas.name)

  // Restore succeeds.
  const restored = await requestJson({
    path: '/api/v1/onboarding/projects/atlas/restore',
    method: 'POST',
    headers: { Cookie: cookie },
    body: {},
  })
  assert.equal(restored.status, 200)
  assert.deepEqual(restored.json, { schemaVersion: 1, projectId: 'atlas', restored: true })

  // Restore again returns 404.
  const restoreMissing = await requestJson({
    path: '/api/v1/onboarding/projects/atlas/restore',
    method: 'POST',
    headers: { Cookie: cookie },
  })
  assert.equal(restoreMissing.status, 404)

  // Create managed workspace dir for atlas and verify delete removes it and DB row.
  const managedRepoDir = join(workspaceRoot, 'repos', 'atlas')
  mkdirSync(managedRepoDir, { recursive: true })
  writeFileSync(join(managedRepoDir, 'README.md'), 'temp\n')

  const deleted = await requestJson({
    path: '/api/v1/onboarding/projects/atlas',
    method: 'DELETE',
    headers: { Cookie: cookie },
    body: { confirmName: atlas.name },
  })
  assert.equal(deleted.status, 200)
  assert.equal(deleted.json.schemaVersion, 1)
  assert.equal(deleted.json.projectId, 'atlas')
  assert.equal(deleted.json.deleted, true)
  assert.ok(deleted.json.removedPaths >= 1)
  assert.equal(existsSync(managedRepoDir), false)
  assert.equal(db.prepare('SELECT id FROM projects WHERE id = ?').get('atlas'), undefined)
})

test('v3 workspace routes handle GET (404/200), clone (422 when no repo), and bootstrap (422 without approval, 409 before clone, 200 when cloned)', async (t) => {
  const { requestJson, cookie, db, workspaceRoot } = await createTestServer(t)

  // Unknown project -> 404.
  const missingWs = await requestJson({
    path: '/api/v1/onboarding/projects/does-not-exist/workspace',
    method: 'GET',
    headers: { Cookie: cookie },
  })
  assert.equal(missingWs.status, 404)

  // Existing project without connected repo -> 200 not_cloned with repoFullName: null.
  const wsNoRepo = await requestJson({
    path: '/api/v1/onboarding/projects/atlas/workspace',
    method: 'GET',
    headers: { Cookie: cookie },
  })
  assert.equal(wsNoRepo.status, 200)
  assert.equal(wsNoRepo.headers['cache-control'], 'no-store')
  assert.equal(wsNoRepo.json.schemaVersion, 1)
  assert.equal(wsNoRepo.json.workspace.projectId, 'atlas')
  assert.equal(wsNoRepo.json.workspace.repoFullName, null)
  assert.equal(wsNoRepo.json.workspace.status, 'not_cloned')

  // Clone without connected repo (with NO body, matching UI fetch) -> 422.
  const cloneNoRepo = await requestJson({
    path: '/api/v1/onboarding/projects/atlas/workspace/clone',
    method: 'POST',
    headers: { Cookie: cookie },
  })
  assert.equal(cloneNoRepo.status, 422)
  assert.ok(!cloneNoRepo.text.includes('ghp_FAKE_TOKEN_FOR_REDACTION_CHECK'))

  // Bootstrap without explicit approval -> 422.
  const bootstrapUnapproved = await requestJson({
    path: '/api/v1/onboarding/projects/atlas/workspace/bootstrap',
    method: 'POST',
    headers: { Cookie: cookie },
    body: { approved: false, setupCommand: 'echo hi' },
  })
  assert.equal(bootstrapUnapproved.status, 422)

  // Bootstrap approved before clone exists -> 409.
  const bootstrapNotCloned = await requestJson({
    path: '/api/v1/onboarding/projects/atlas/workspace/bootstrap',
    method: 'POST',
    headers: { Cookie: cookie },
    body: { approved: true, setupCommand: 'echo hi', sandboxMode: 'stripped_env' },
  })
  assert.equal(bootstrapNotCloned.status, 409)

  // Seed connected repo metadata in project_intake.review_json -> GET resolves repoFullName.
  db.prepare(
    'INSERT INTO project_intake (project_id, owner_id, goal, repository_id, review_json) VALUES (?, ?, ?, ?, ?)',
  ).run(
    'atlas',
    'local-owner',
    'Test goal',
    'repo-1',
    JSON.stringify({ report: { repository: { name: 'octocat/hello-world' } } }),
  )
  const wsWithRepo = await requestJson({
    path: '/api/v1/onboarding/projects/atlas/workspace',
    method: 'GET',
    headers: { Cookie: cookie },
  })
  assert.equal(wsWithRepo.status, 200)
  assert.equal(wsWithRepo.json.workspace.repoFullName, 'octocat/hello-world')

  // Simulate a cloned repo directory so bootstrap succeeds via HTTP.
  const cloneDir = join(workspaceRoot, 'repos', 'atlas')
  mkdirSync(join(cloneDir, '.git'), { recursive: true })

  const bootstrapOk = await requestJson({
    path: '/api/v1/onboarding/projects/atlas/workspace/bootstrap',
    method: 'POST',
    headers: { Cookie: cookie },
    body: {
      approved: true,
      setupCommand: 'echo bootstrapped-ok',
      testCommand: 'echo tests-ok',
      sandboxMode: 'stripped_env',
    },
  })
  assert.equal(bootstrapOk.status, 200)
  assert.equal(bootstrapOk.json.schemaVersion, 1)
  assert.equal(bootstrapOk.json.workspace.status, 'ready')
  assert.equal(bootstrapOk.json.workspace.repoFullName, 'octocat/hello-world')
  assert.equal(bootstrapOk.json.workspace.approvedSetupCmd, 'echo bootstrapped-ok')
  assert.equal(bootstrapOk.json.workspace.testCmd, 'echo tests-ok')
  assert.match(bootstrapOk.json.workspace.lastLog ?? '', /bootstrapped-ok/)
})
