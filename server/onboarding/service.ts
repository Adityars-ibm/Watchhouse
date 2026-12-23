import { teamAction } from './work.ts'
import type { ResearchService } from '../research/service.ts'
import { randomUUID } from 'node:crypto'
import {
  requests,
  isPortfolio,
  isRuntime,
  isScan,
  safeText,
  type PreviewInput,
  type Report,
  type Review,
  type RuntimeProvider,
  type RuntimeState,
} from '../../contracts/onboarding-v1.ts'
import type { RegistryService } from '../registry/service.ts'
import type { RegistryStore } from '../store/sqlite-store.ts'
import type { MemoryService } from '../memory/service.ts'
import { hashRequestPayload } from '../registry/validation.ts'
import {
  IntakeError,
  ensureOnboardingReposTable,
  isValidRepoSlug,
  listOnboardingRepos,
  mergeRepoNames,
  saveOnboardingRepo,
  validateNewRepoName,
  validateOwnerRepo,
  type Reader,
} from './github.ts'
import { readiness, startPlanning, type Planning } from './meeting.ts'
import { getArchivedProjectIds } from './lifecycle.ts'

type Row = {
  project_id: string
  owner_id: string
  goal: string
  repository_id: string | null
  review_json: string | null
  room_id: string | null
}
type Draft = { owner: string; expires: number; source: string; report: Report }
type Preview = { owner: string; expires: number; input: PreviewInput }
export type Onboarding = ReturnType<typeof createOnboarding>
export function projectAccess(store: RegistryStore, legacyOwner: string) {
  return (owner: string, id: string) => {
    const row = store.db.prepare('SELECT owner_id FROM project_intake WHERE project_id=?').get(id)
    return owner === (row?.owner_id ?? legacyOwner)
  }
}
function invalid(message = 'Check your project details and try again.'): never {
  throw new IntakeError(422, message)
}
function stale(): never {
  throw new IntakeError(409, 'Setup changed or expired. Refresh your portfolio and review again.')
}
function forbidden(): never {
  throw new IntakeError(403, 'Access denied.')
}
const version = { schemaVersion: 1 } as const
function parseReview(row: Row): Review | null {
  return row.review_json ? JSON.parse(row.review_json) : null
}

function persistReport(memory: MemoryService, projectId: string, review: Review) {
  const { report, decisions } = review
  const items = (category: string) =>
    report.findings.filter((f) => f.category === category).map((f) => f.text)
  const open: string[] = []
  for (const d of decisions) {
    const f = report.findings.find((f) => f.id === d.id)!
    if (d.status === 'open' && f.category === 'Assumption') open.push(f.text)
    if (d.conflictWith) {
      const base = 'https://github.com/' + report.repository.name + '/blob/' + report.revision + '/'
      memory.recordDriftConflict({
        id: randomUUID(),
        projectId,
        title: 'Onboarding review · ' + f.category,
        summary: d.correction || f.text,
        observedCodeRef: {
          kind: 'code',
          uri: base + f.path,
          label: f.path,
          recordedAt: report.scannedAt,
        },
        approvedSpecRef: {
          kind: 'spec',
          uri: base + d.conflictWith,
          label: d.conflictWith,
          recordedAt: review.reviewedAt,
        },
      })
    }
  }
  memory.saveOnboardingReport({
    projectId,
    scannedAt: report.scannedAt,
    architectureSummary: [...items('Architecture'), ...items('Features')],
    dependencies: items('Dependencies'),
    testEntryPoints: items('Tests'),
    risks: items('Risk'),
    unverifiedInferences: open,
  })
}
export function createOnboarding(options: {
  store: RegistryStore
  registry: RegistryService
  memory: MemoryService
  reader: Reader
  research?: ResearchService
  planning: Planning
  observing: boolean | (() => boolean)
  getRuntime?: () => RuntimeState
  setRuntime?: (provider: RuntimeProvider) => Promise<RuntimeState> | RuntimeState
  ownerId: string
  clock?: () => number
  envRepos?: string[] | (() => string[])
  readToken?: string
  writeToken?: string
  repoTransport?: typeof fetch
}) {
  const {
    store,
    registry,
    memory,
    reader,
    planning,
    observing,
    getRuntime,
    setRuntime,
    ownerId,
    clock = Date.now,
    envRepos,
    readToken = '',
    writeToken = '',
    repoTransport = fetch,
  } = options
  const isObserving = () => (typeof observing === 'function' ? observing() : observing)
  const readRuntime: () => RuntimeState =
    getRuntime ??
    (() => ({
      provider: 'dam',
      bobAvailable: false,
      damConfigured: isObserving(),
    }))
  const { db } = store
  ensureOnboardingReposTable(db)
  const currentMergedRepos = () => {
    const configured =
      typeof envRepos === 'function'
        ? envRepos()
        : (envRepos ?? reader.repositories.map((r) => r.name))
    return mergeRepoNames(configured, listOnboardingRepos(db))
  }
  const drafts = new Map<string, Draft>(),
    previews = new Map<string, Preview>()
  const lookup = (owner: string, id: string) =>
    db.prepare('SELECT * FROM project_intake WHERE owner_id=? AND project_id=?').get(owner, id) as
      Row | undefined
  function draftFor(owner: string, id: string) {
    const draft = drafts.get(id)
    if (!draft || draft.expires <= clock()) stale()
    if (draft.owner !== owner) forbidden()
    return draft
  }
  function check(owner: string, input: PreviewInput) {
    if (input.name.length > 90 || input.goal.length > 500 || !input.name.trim()) invalid()
    const draft = input.draftId ? draftFor(owner, input.draftId) : null
    if (!draft && !input.goal.trim()) invalid('Describe the idea before saving.')
    if (input.projectId) {
      const row = lookup(owner, input.projectId)
      if (!row) forbidden()
      if (!draft || row.repository_id) stale()
    }
    const findings = draft?.report.findings ?? []
    const seen = new Set<string>()
    for (const d of input.decisions) {
      const f = findings.find((f) => f.id === d.id)
      if (
        !f ||
        seen.has(d.id) ||
        d.correction.length > 400 ||
        (d.status === 'corrected') !== !!d.correction.trim()
      )
        invalid()
      if (f.category !== 'Assumption' && (d.status !== 'open' || !d.conflictWith)) invalid()
      if (
        d.conflictWith &&
        (!f.path ||
          f.category === 'OpenSpec' ||
          f.path.startsWith('openspec/') ||
          f.path === d.conflictWith ||
          !findings.some((s) => s.category === 'OpenSpec' && s.path === d.conflictWith))
      )
        invalid()
      seen.add(d.id)
    }
    if (findings.some((f) => f.category === 'Assumption' && !seen.has(f.id))) invalid()
    return draft
  }
  function duplicate(owner: string, draft: Draft | null) {
    return draft
      ? (db
          .prepare('SELECT project_id FROM project_intake WHERE owner_id=? AND repository_id=?')
          .get(owner, draft.report.repository.id)?.project_id as string | undefined)
      : undefined
  }
  function commit(owner: string, input: PreviewInput, draft: Draft | null) {
    const snapshot = registry.getSnapshot()
    const existing = duplicate(owner, draft)
    if (existing) return existing
    if (snapshot.revision !== input.revision) stale()
    const id = input.projectId ?? 'project-' + randomUUID()
    if (!input.projectId) {
      const request = {
        expectedRevision: snapshot.revision,
        profiles: snapshot.profiles,
        bindings: snapshot.bindings,
        projects: [
          ...snapshot.projects,
          {
            id,
            name: input.name.trim(),
            revision: 0,
            autonomyLevel: 0 as const,
            riskTier: 'medium' as const,
            credentialRefs: [],
            limits: {
              allowedActions: ['observe'],
              requiredEvidence: [],
              maxTokens: 0,
              maxSpendUsd: 0,
              maxConcurrentRuns: 1,
            },
          },
        ],
      }
      if (!registry.plan(request).canApply)
        invalid('Resolve Registry policy conflicts before adding a project.')
      registry.apply({ ...request, idempotencyKey: 'intake-' + id }, owner)
    }
    const review = draft
      ? {
          report: draft.report,
          decisions: input.decisions,
          reviewedAt: new Date(clock()).toISOString(),
          reviewedBy: owner,
        }
      : null
    db.prepare(
      `INSERT INTO project_intake(project_id,owner_id,goal,repository_id,review_json) VALUES(?,?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET repository_id=excluded.repository_id,review_json=excluded.review_json`,
    ).run(
      id,
      owner,
      input.goal.trim(),
      draft?.report.repository.id ?? null,
      review ? JSON.stringify(review) : null,
    )
    if (review) persistReport(memory, id, review)
    return id
  }
  function activeIntakeRoomId(roomId: string | null): string | null {
    if (!roomId) return null
    const row = db
      .prepare('SELECT outcome FROM room_decisions WHERE room_id = ?')
      .get(roomId) as { outcome?: string } | undefined
    if (
      row?.outcome === 'decline' ||
      row?.outcome === 'defer' ||
      row?.outcome === 'revise'
    ) {
      return null
    }
    return roomId
  }
  async function handle(owner: string, action: string, body: unknown, sessionValid = () => true) {
    function requireSession() {
      if (!sessionValid()) throw new IntakeError(401, 'Owner session expired.')
    }
    requireSession()
    if (owner !== ownerId) forbidden()
    for (const map of [drafts, previews])
      for (const [id, d] of map) if (d.expires <= clock()) map.delete(id)
    const expires = clock() + 15 * 60 * 1000
    if (action === 'team') {
      if (!body || typeof body !== 'object' || !('projectId' in body) || typeof body.projectId !== 'string') invalid()
      const row = lookup(owner, body.projectId)
      if (!row) forbidden()
      return store.transaction(() => teamAction(store, planning, options.research, registry.getSnapshot(),
        owner, row.project_id, parseReview(row), body as Record<string,unknown>))
    }
    if (action === 'github/repos') {
      if (!body || typeof body !== 'object' || Array.isArray(body)) invalid()
      const payload = body as Record<string, unknown>
      const op = payload.action
      if (op === 'add') {
        if (!Object.keys(payload).every((k) => k === 'action' || k === 'repo')) invalid()
        const requested = validateOwnerRepo(payload.repo)
        const token = readToken.trim()
        if (!token) {
          throw new IntakeError(422, 'GitHub token is not configured on the server.')
        }
        let response: Response
        try {
          response = await repoTransport('https://api.github.com/repos/' + requested, {
            method: 'GET',
            redirect: 'error',
            headers: {
              Authorization: 'Bearer ' + token,
              Accept: 'application/vnd.github+json',
            },
            signal: AbortSignal.timeout(12000),
          })
        } catch {
          throw new IntakeError(503, 'Unable to verify repository on GitHub. Try again.')
        }
        if (response.status === 401 || response.status === 403) {
          throw new IntakeError(
            403,
            'GitHub denied access to this repository. Check token permissions.',
          )
        }
        if (response.status === 404) {
          throw new IntakeError(404, 'Repository not found or inaccessible on GitHub.')
        }
        if (!response.ok) {
          throw new IntakeError(503, 'Unable to verify repository on GitHub. Try again.')
        }
        let canonical = requested
        try {
          const info = (await response.json()) as { full_name?: unknown }
          if (isValidRepoSlug(info?.full_name)) canonical = info.full_name
        } catch {
          throw new IntakeError(503, 'Unexpected response from GitHub. Try again.')
        }
        requireSession()
        const savedRepo = saveOnboardingRepo(db, canonical, new Date(clock()).toISOString())
        return { repo: savedRepo, repos: currentMergedRepos() }
      }
      if (op === 'create') {
        if (
          !Object.keys(payload).every((k) =>
            ['action', 'name', 'description', 'private'].includes(k),
          )
        ) {
          invalid()
        }
        const repoName = validateNewRepoName(payload.name)
        let description: string | undefined
        if (payload.description !== undefined) {
          if (typeof payload.description !== 'string') invalid('Description must be text.')
          const trimmed = payload.description.trim()
          if (trimmed.length > 350 || !safeText(trimmed)) {
            invalid('Description must be safe text up to 350 characters.')
          }
          if (trimmed) description = trimmed
        }
        if (payload.private !== undefined && typeof payload.private !== 'boolean') {
          invalid('Visibility must be a boolean.')
        }
        const isPrivate = payload.private !== false
        const token = writeToken.trim()
        if (!token) {
          throw new IntakeError(422, 'GitHub token is not configured on the server.')
        }
        let response: Response
        try {
          response = await repoTransport('https://api.github.com/user/repos', {
            method: 'POST',
            redirect: 'error',
            headers: {
              Authorization: 'Bearer ' + token,
              Accept: 'application/vnd.github+json',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              name: repoName,
              ...(description ? { description } : {}),
              private: isPrivate,
              auto_init: true,
            }),
            signal: AbortSignal.timeout(12000),
          })
        } catch {
          throw new IntakeError(503, 'Unable to create repository on GitHub. Try again.')
        }
        if (response.status === 401 || response.status === 403) {
          throw new IntakeError(
            403,
            'GitHub denied repository creation. Check token permissions.',
          )
        }
        if (response.status === 422) {
          let message = 'GitHub rejected repository creation. Check the name and try again.'
          try {
            const detail = (await response.json()) as {
              errors?: { message?: unknown }[]
              message?: unknown
            }
            const joined = JSON.stringify(detail ?? '').toLowerCase()
            if (joined.includes('already exists')) {
              message = 'A repository with that name already exists on GitHub.'
            }
          } catch {
            // Keep generic safe error message.
          }
          throw new IntakeError(422, message)
        }
        if (!response.ok) {
          throw new IntakeError(503, 'Unable to create repository on GitHub. Try again.')
        }
        let created: { full_name?: unknown; html_url?: unknown }
        try {
          created = (await response.json()) as { full_name?: unknown; html_url?: unknown }
        } catch {
          throw new IntakeError(503, 'Unexpected response from GitHub. Try again.')
        }
        if (!isValidRepoSlug(created?.full_name)) {
          throw new IntakeError(503, 'GitHub returned an invalid repository name.')
        }
        const url =
          typeof created.html_url === 'string' &&
          created.html_url.startsWith('https://github.com/') &&
          safeText(created.html_url)
            ? created.html_url
            : 'https://github.com/' + created.full_name
        requireSession()
        const savedRepo = saveOnboardingRepo(
          db,
          created.full_name,
          new Date(clock()).toISOString(),
        )
        return { repo: savedRepo, url, repos: currentMergedRepos() }
      }
      invalid('Choose whether to add or create a repository.')
    }
    if (action === 'portfolio') {
      const snapshot = registry.getSnapshot()
      const runs = planning.supervisor.getSnapshot(owner)
      const archivedIds = getArchivedProjectIds(db)
      const projects = snapshot.projects.flatMap((project) => {
        if (archivedIds.has(project.id)) return []
        const row = lookup(owner, project.id)
        if (!row) return []
        return [
          {
            id: project.id,
            name: project.name,
            goal: row.goal,
            review: parseReview(row),
            level: project.autonomyLevel,
            meeting: readiness(planning, owner, project, snapshot, activeIntakeRoomId(row.room_id), runs).view,
          },
        ]
      })
      const result = {
        ...version,
        projects,
        revision: snapshot.revision,
        repositories: reader.repositories,
        observing: isObserving(),
        runtime: readRuntime(),
      }
      if (!isPortfolio(result)) invalid('Portfolio data failed validation.')
      return result
    }
    if (action === 'runtime') {
      if (!requests.runtime(body)) invalid()
      if (!setRuntime) throw new IntakeError(422, 'Runtime switching is unavailable.')
      let next: RuntimeState
      try {
        next = await setRuntime(body.provider)
      } catch (err) {
        if (err instanceof IntakeError) throw err
        throw new IntakeError(
          422,
          err instanceof Error && err.message
            ? err.message
            : 'Unable to switch runtime provider.',
        )
      }
      requireSession()
      const result = { ...version, runtime: next }
      if (!isRuntime(result)) invalid('Runtime data failed validation.')
      return result
    }
    if (action === 'scan' && requests.scan(body)) {
      const report = await reader.scan(body.repositoryId)
      requireSession()
      const draftId = randomUUID()
      const result = { ...version, draftId, report }
      if (!isScan(result)) invalid('Scan failed validation.')
      drafts.set(draftId, { owner, expires, report, source: body.repositoryId })
      return result
    }
    if (action === 'discard' && requests.discard(body)) {
      if (drafts.get(body.draftId)?.owner === owner) drafts.delete(body.draftId)
      if (previews.get(body.draftId)?.owner === owner) previews.delete(body.draftId)
      return version
    }
    if (action === 'preview' && requests.preview(body)) {
      const draft = check(owner, body)
      const existingId = duplicate(owner, draft) ?? null
      if (!existingId && store.getRevision() !== body.revision) stale()
      const previewId = randomUUID()
      if (!existingId) previews.set(previewId, { owner, expires, input: body })
      return { ...version, previewId, existingId }
    }
    if (action !== 'confirm' && action !== 'meeting') invalid()
    if (!requests[action](body)) invalid()
    const key = body.idempotencyKey
    const hash = hashRequestPayload(body)
    function replay() {
      const row = db
        .prepare(
          'SELECT * FROM onboarding_receipts WHERE owner_id=? AND operation=? AND request_key=?',
        )
        .get(owner, action, key)
      if (row && row.payload_hash !== hash) stale()
      return row?.result_id as string | undefined
    }
    function record(create: () => string) {
      return store.transaction(() => {
        const prior = replay()
        if (prior) return prior
        const id = create()
        db.prepare('INSERT INTO onboarding_receipts VALUES(?,?,?,?,?)').run(
          owner,
          action,
          key,
          hash,
          id,
        )
        return id
      })
    }
    const prior = replay()
    if (requests.confirm(body)) {
      if (prior) return { ...version, projectId: prior }
      const preview = previews.get(body.previewId)
      if (!preview || preview.owner !== owner) stale()
      const draft = check(owner, preview.input)
      if (draft) {
        try {
          await reader.verify(draft.source, draft.report)
        } catch (e) {
          if (e instanceof IntakeError && (e.status === 403 || e.status === 409)) {
            drafts.delete(preview.input.draftId!)
            previews.delete(body.previewId)
          }
          throw e
        }
      }
      requireSession()
      const projectId = record(() => {
        if (!previews.has(body.previewId) || preview.expires <= clock()) stale()
        return commit(owner, preview.input, check(owner, preview.input))
      })
      previews.delete(body.previewId)
      if (preview.input.draftId) drafts.delete(preview.input.draftId)
      return { ...version, projectId }
    }
    if (!requests.meeting(body)) invalid()
    const roomId = record(() => {
      const row = lookup(owner, body.projectId)
      if (!row) forbidden()
      const activeRoomId = activeIntakeRoomId(row.room_id)
      if (activeRoomId) return activeRoomId
      const isFollowUp = Boolean(row.room_id)
      const snapshot = registry.getSnapshot()
      const project = snapshot.projects.find((p) => p.id === row.project_id)
      if (!project || snapshot.revision !== body.revision) stale()
      const goal = body.goal.trim()
      if (!goal || goal.length > 500) invalid()
      let id: string
      try {
        id = startPlanning(
          planning,
          owner,
          project,
          snapshot,
          goal,
          parseReview(row),
          'meeting-' + randomUUID(),
          undefined,
          undefined,
          undefined,
          undefined,
          isFollowUp ? 'Follow-up planning meeting' : undefined,
        )
      } catch (err) {
        if (err instanceof IntakeError) throw err
        invalid('Check available capacity, grants and budget before starting.')
      }
      db.prepare('UPDATE project_intake SET goal=?,room_id=? WHERE project_id=?').run(
        goal,
        id,
        row.project_id,
      )
      return id
    })
    return { ...version, roomId }
  }
  return { handle }
}
