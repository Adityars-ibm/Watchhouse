import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type {
  DiscoveredDamAgent,
  ProfileConfig,
  ProjectBindingConfig,
  ProjectConfig,
  RegistryPlanDiff,
  RegistrySnapshot,
  SkillRef,
} from '../../contracts/registry-v1.ts'
import { runMigrations } from './migrations.ts'

export type IdempotencyRecord = {
  key: string
  operation: string
  requestHash: string
  responseJson: string
  createdAt: string
}

export type BindingLease = {
  leaseId: string
  bindingId: string
  projectId: string
  status: 'open' | 'closed'
  openedAt: string
  closedAt: string | null
  closeReason: string | null
}

export type AuditEvent = {
  id: number
  eventType: string
  revision: number
  bindingId: string | null
  projectId: string | null
  actorId: string | null
  payload: Record<string, unknown>
  createdAt: string
}

export type ApplyRevisionInput = {
  newRevision: number
  projects: ProjectConfig[]
  profiles: ProfileConfig[]
  skills: SkillRef[]
  bindings: ProjectBindingConfig[]
  retiredBindingIds: string[]
  diff: RegistryPlanDiff
  idempotencyKey: string
  requestHash: string
  response: unknown
  actorId: string | null
}

export type RetireBindingInput = {
  bindingId: string
  newRevision: number
  reason: string
  idempotencyKey: string
  requestHash: string
  actorId: string | null
  buildResponse: (result: {
    binding: ProjectBindingConfig
    revision: number
    closedLeaseCount: number
  }) => unknown
}

export type PromoteReviewerInput = {
  bindingId: string
  newRevision: number
  evidenceSummary: string
  missedDefects: number
  falsePositives: number
  idempotencyKey: string
  requestHash: string
  actorId: string | null
  buildResponse: (result: {
    binding: ProjectBindingConfig
    revision: number
  }) => unknown
}

export type RegistryStoreOptions = {
  dbPath?: string
  clock?: () => number
}

export type SeedRegistryInput = {
  revision: number
  projects: ProjectConfig[]
  profiles: ProfileConfig[]
  skills: SkillRef[]
  bindings: ProjectBindingConfig[]
}

export type RegistryStore = {
  readonly dbPath: string
  readonly db: DatabaseSync
  transaction<T>(fn: () => T): T
  getRevision(): number
  getSnapshot(discoveredAgents?: DiscoveredDamAgent[]): RegistrySnapshot
  getBinding(bindingId: string): ProjectBindingConfig | null
  getIdempotencyRecord(key: string): IdempotencyRecord | null
  saveIdempotencyRecord(
    key: string,
    operation: string,
    requestHash: string,
    response: unknown,
  ): void
  applyRevisionState(input: ApplyRevisionInput): void
  retireBindingRecord(input: RetireBindingInput): {
    binding: ProjectBindingConfig
    revision: number
    closedLeaseCount: number
  }
  promoteReviewerRecord(input: PromoteReviewerInput): {
    binding: ProjectBindingConfig
    revision: number
  }
  openLease(bindingId: string, projectId: string): BindingLease
  listLeases(bindingId?: string): BindingLease[]
  listAuditEvents(limit?: number): AuditEvent[]
  seedIfEmpty(seed: SeedRegistryInput): boolean
  close(): void
}

type ProjectRow = {
  id: string
  name: string
  revision: number
  autonomy_level: number
  risk_tier: ProjectConfig['riskTier']
  limits_json: string
  credential_refs_json: string
}

type SkillRow = {
  id: string
  version: string
  name: string
  summary: string
  has_example: number
  has_regression_test: number
}

type ProfileRow = {
  id: string
  name: string
  revision: number
  default_role: ProfileConfig['defaultRole']
  personality_json: string
  preset: ProfileConfig['preset']
  skills_json: string
  max_concurrent_runs: number
  reserved_review_percent: number
}

type BindingRow = {
  binding_id: string
  project_id: string
  profile_id: string
  dam_agent_id: string
  role: ProjectBindingConfig['role']
  flavour_json: string
  review_mode: ProjectBindingConfig['reviewMode']
  status: ProjectBindingConfig['status']
  isolation_json: string
  pinned_revision: number
  retired_at: string | null
  retirement_reason: string | null
}

type LeaseRow = {
  lease_id: string
  binding_id: string
  project_id: string
  status: 'open' | 'closed'
  opened_at: string
  closed_at: string | null
  close_reason: string | null
}

type AuditRow = {
  id: number
  event_type: string
  revision: number
  binding_id: string | null
  project_id: string | null
  actor_id: string | null
  payload_json: string
  created_at: string
}

type IdempotencyRow = {
  key: string
  operation: string
  request_hash: string
  response_json: string
  created_at: string
}

function rowToProject(row: ProjectRow): ProjectConfig {
  return {
    id: row.id,
    name: row.name,
    revision: row.revision,
    autonomyLevel: row.autonomy_level as ProjectConfig['autonomyLevel'],
    riskTier: row.risk_tier,
    limits: JSON.parse(row.limits_json) as ProjectConfig['limits'],
    credentialRefs: JSON.parse(row.credential_refs_json) as ProjectConfig['credentialRefs'],
  }
}

function rowToSkill(row: SkillRow): SkillRef {
  return {
    id: row.id,
    version: row.version,
    name: row.name,
    summary: row.summary,
    hasExample: row.has_example === 1,
    hasRegressionTest: row.has_regression_test === 1,
  }
}

function rowToProfile(row: ProfileRow): ProfileConfig {
  return {
    id: row.id,
    name: row.name,
    revision: row.revision,
    defaultRole: row.default_role,
    personality: JSON.parse(row.personality_json) as ProfileConfig['personality'],
    preset: row.preset,
    skills: JSON.parse(row.skills_json) as ProfileConfig['skills'],
    maxConcurrentRuns: row.max_concurrent_runs,
    reservedReviewPercent: row.reserved_review_percent,
  }
}

function rowToBinding(row: BindingRow): ProjectBindingConfig {
  return {
    bindingId: row.binding_id,
    projectId: row.project_id,
    profileId: row.profile_id,
    damAgentId: row.dam_agent_id,
    role: row.role,
    flavour: JSON.parse(row.flavour_json) as ProjectBindingConfig['flavour'],
    reviewMode: row.review_mode,
    status: row.status,
    isolation: JSON.parse(row.isolation_json) as ProjectBindingConfig['isolation'],
    pinnedRevision: row.pinned_revision,
    retiredAt: row.retired_at,
    retirementReason: row.retirement_reason,
  }
}

function rowToLease(row: LeaseRow): BindingLease {
  return {
    leaseId: row.lease_id,
    bindingId: row.binding_id,
    projectId: row.project_id,
    status: row.status,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    closeReason: row.close_reason,
  }
}

function rowToAudit(row: AuditRow): AuditEvent {
  return {
    id: row.id,
    eventType: row.event_type,
    revision: row.revision,
    bindingId: row.binding_id,
    projectId: row.project_id,
    actorId: row.actor_id,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    createdAt: row.created_at,
  }
}

export function openRegistryStore(options: RegistryStoreOptions = {}): RegistryStore {
  const dbPath =
    options.dbPath ?? (process.env.WATCHHOUSE_DB_PATH?.trim() || 'watchhouse.local.sqlite')
  const clock = options.clock ?? Date.now

  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON;')
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;')
    db.exec('PRAGMA busy_timeout = 5000;')
  }

  runMigrations(db, clock)

  let inTransaction = false

  function transaction<T>(fn: () => T): T {
    if (inTransaction) {
      return fn()
    }
    db.exec('BEGIN IMMEDIATE')
    inTransaction = true
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    } finally {
      inTransaction = false
    }
  }

  function upsertProject(project: ProjectConfig, nowIso: string): void {
    db.prepare(
      `INSERT INTO projects (
        id, name, revision, autonomy_level, risk_tier, limits_json, credential_refs_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        revision = excluded.revision,
        autonomy_level = excluded.autonomy_level,
        risk_tier = excluded.risk_tier,
        limits_json = excluded.limits_json,
        credential_refs_json = excluded.credential_refs_json,
        updated_at = excluded.updated_at`,
    ).run(
      project.id,
      project.name,
      project.revision,
      project.autonomyLevel,
      project.riskTier,
      JSON.stringify(project.limits),
      JSON.stringify(project.credentialRefs),
      nowIso,
    )
  }

  function upsertSkill(skill: SkillRef, nowIso: string): void {
    db.prepare(
      `INSERT INTO skills (
        id, version, name, summary, has_example, has_regression_test, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        version = excluded.version,
        name = excluded.name,
        summary = excluded.summary,
        has_example = excluded.has_example,
        has_regression_test = excluded.has_regression_test,
        updated_at = excluded.updated_at`,
    ).run(
      skill.id,
      skill.version,
      skill.name,
      skill.summary,
      skill.hasExample ? 1 : 0,
      skill.hasRegressionTest ? 1 : 0,
      nowIso,
    )
  }

  function upsertProfile(profile: ProfileConfig, nowIso: string): void {
    db.prepare(
      `INSERT INTO profiles (
        id, name, revision, default_role, personality_json, preset, skills_json,
        max_concurrent_runs, reserved_review_percent, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        revision = excluded.revision,
        default_role = excluded.default_role,
        personality_json = excluded.personality_json,
        preset = excluded.preset,
        skills_json = excluded.skills_json,
        max_concurrent_runs = excluded.max_concurrent_runs,
        reserved_review_percent = excluded.reserved_review_percent,
        updated_at = excluded.updated_at`,
    ).run(
      profile.id,
      profile.name,
      profile.revision,
      profile.defaultRole,
      JSON.stringify(profile.personality),
      profile.preset,
      JSON.stringify(profile.skills),
      profile.maxConcurrentRuns,
      profile.reservedReviewPercent,
      nowIso,
    )
  }

  function upsertBinding(binding: ProjectBindingConfig, nowIso: string): void {
    db.prepare(
      `INSERT INTO bindings (
        binding_id, project_id, profile_id, dam_agent_id, role, flavour_json,
        review_mode, status, isolation_json, pinned_revision, retired_at, retirement_reason, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(binding_id) DO UPDATE SET
        project_id = excluded.project_id,
        profile_id = excluded.profile_id,
        dam_agent_id = excluded.dam_agent_id,
        role = excluded.role,
        flavour_json = excluded.flavour_json,
        review_mode = excluded.review_mode,
        status = excluded.status,
        isolation_json = excluded.isolation_json,
        pinned_revision = excluded.pinned_revision,
        retired_at = excluded.retired_at,
        retirement_reason = excluded.retirement_reason,
        updated_at = excluded.updated_at`,
    ).run(
      binding.bindingId,
      binding.projectId,
      binding.profileId,
      binding.damAgentId,
      binding.role,
      JSON.stringify(binding.flavour),
      binding.reviewMode,
      binding.status,
      JSON.stringify(binding.isolation),
      binding.pinnedRevision,
      binding.retiredAt,
      binding.retirementReason,
      nowIso,
    )
  }

  function closeOpenLeases(bindingId: string, nowIso: string, reason: string): number {
    const result = db
      .prepare(
        `UPDATE binding_leases
         SET status = 'closed', closed_at = ?, close_reason = ?
         WHERE binding_id = ? AND status = 'open'`,
      )
      .run(nowIso, reason, bindingId)
    return Number(result.changes ?? 0)
  }

  function insertAuditEvent(params: {
    eventType: string
    revision: number
    bindingId?: string | null
    projectId?: string | null
    actorId?: string | null
    payload: Record<string, unknown>
    createdAt: string
  }): void {
    db.prepare(
      `INSERT INTO audit_events (
        event_type, revision, binding_id, project_id, actor_id, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      params.eventType,
      params.revision,
      params.bindingId ?? null,
      params.projectId ?? null,
      params.actorId ?? null,
      JSON.stringify(params.payload),
      params.createdAt,
    )
  }

  function setRevision(revision: number, nowIso: string): void {
    db.prepare(
      'UPDATE registry_meta SET revision = ?, updated_at = ? WHERE id = 1',
    ).run(revision, nowIso)
  }

  function getRevision(): number {
    const row = db
      .prepare('SELECT revision FROM registry_meta WHERE id = 1')
      .get() as { revision: number } | undefined
    return row ? row.revision : 0
  }

  function getSnapshot(discoveredAgents: DiscoveredDamAgent[] = []): RegistrySnapshot {
    const projects = (
      db.prepare('SELECT * FROM projects ORDER BY id ASC').all() as ProjectRow[]
    ).map(rowToProject)
    const profiles = (
      db.prepare('SELECT * FROM profiles ORDER BY id ASC').all() as ProfileRow[]
    ).map(rowToProfile)
    const skills = (
      db.prepare('SELECT * FROM skills ORDER BY id ASC').all() as SkillRow[]
    ).map(rowToSkill)
    const bindings = (
      db.prepare('SELECT * FROM bindings ORDER BY binding_id ASC').all() as BindingRow[]
    ).map(rowToBinding)

    return {
      schemaVersion: 1,
      source: 'registry',
      revision: getRevision(),
      generatedAt: new Date(clock()).toISOString(),
      projects,
      profiles,
      bindings,
      skills,
      discoveredAgents: discoveredAgents.map((agent) => ({ ...agent })),
    }
  }

  function getBinding(bindingId: string): ProjectBindingConfig | null {
    const row = db
      .prepare('SELECT * FROM bindings WHERE binding_id = ?')
      .get(bindingId) as BindingRow | undefined
    return row ? rowToBinding(row) : null
  }

  function getIdempotencyRecord(key: string): IdempotencyRecord | null {
    const row = db
      .prepare('SELECT * FROM idempotency_keys WHERE key = ?')
      .get(key) as IdempotencyRow | undefined
    if (!row) return null
    return {
      key: row.key,
      operation: row.operation,
      requestHash: row.request_hash,
      responseJson: row.response_json,
      createdAt: row.created_at,
    }
  }

  function saveIdempotencyRecord(
    key: string,
    operation: string,
    requestHash: string,
    response: unknown,
  ): void {
    db.prepare(
      `INSERT INTO idempotency_keys (key, operation, request_hash, response_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(key, operation, requestHash, JSON.stringify(response), new Date(clock()).toISOString())
  }

  function applyRevisionState(input: ApplyRevisionInput): void {
    transaction(() => {
      const nowIso = new Date(clock()).toISOString()

      for (const skill of input.skills) {
        upsertSkill(skill, nowIso)
      }
      for (const project of input.projects) {
        upsertProject(project, nowIso)
      }
      for (const profile of input.profiles) {
        upsertProfile(profile, nowIso)
      }
      // Never delete retired bindings: always upsert and retain history.
      for (const binding of input.bindings) {
        upsertBinding(binding, nowIso)
      }

      let totalClosedLeases = 0
      for (const retiredId of input.retiredBindingIds) {
        const closed = closeOpenLeases(retiredId, nowIso, 'binding_retired')
        totalClosedLeases += closed
        insertAuditEvent({
          eventType: 'binding_retired',
          revision: input.newRevision,
          bindingId: retiredId,
          actorId: input.actorId,
          payload: {
            source: 'registry_apply',
            closedLeaseCount: closed,
          },
          createdAt: nowIso,
        })
      }

      setRevision(input.newRevision, nowIso)

      const snapshotAfter = getSnapshot([])
      db.prepare(
        `INSERT INTO registry_revisions (revision, idempotency_key, snapshot_json, diff_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        input.newRevision,
        input.idempotencyKey,
        JSON.stringify(snapshotAfter),
        JSON.stringify(input.diff),
        nowIso,
      )

      insertAuditEvent({
        eventType: 'registry_applied',
        revision: input.newRevision,
        actorId: input.actorId,
        payload: {
          itemCount: input.diff.items.length,
          retiredCount: input.retiredBindingIds.length,
          closedLeaseCount: totalClosedLeases,
          idempotencyKey: input.idempotencyKey,
        },
        createdAt: nowIso,
      })

      saveIdempotencyRecord(
        input.idempotencyKey,
        'apply',
        input.requestHash,
        input.response,
      )
    })
  }

  function retireBindingRecord(input: RetireBindingInput): {
    binding: ProjectBindingConfig
    revision: number
    closedLeaseCount: number
  } {
    return transaction(() => {
      const nowIso = new Date(clock()).toISOString()
      const existing = getBinding(input.bindingId)
      if (!existing) {
        throw new Error(`Binding not found: ${input.bindingId}`)
      }

      const retired: ProjectBindingConfig = {
        ...existing,
        status: 'retired',
        retiredAt: nowIso,
        retirementReason: input.reason,
      }

      upsertBinding(retired, nowIso)
      const closedLeaseCount = closeOpenLeases(input.bindingId, nowIso, input.reason)
      setRevision(input.newRevision, nowIso)

      insertAuditEvent({
        eventType: 'binding_retired',
        revision: input.newRevision,
        bindingId: retired.bindingId,
        projectId: retired.projectId,
        actorId: input.actorId,
        payload: {
          reason: input.reason,
          closedLeaseCount,
          previousStatus: existing.status,
          pinnedRevision: existing.pinnedRevision,
        },
        createdAt: nowIso,
      })

      const result = {
        binding: retired,
        revision: input.newRevision,
        closedLeaseCount,
      }
      const response = input.buildResponse(result)
      saveIdempotencyRecord(input.idempotencyKey, 'retire', input.requestHash, response)
      return result
    })
  }

  function promoteReviewerRecord(input: PromoteReviewerInput): {
    binding: ProjectBindingConfig
    revision: number
  } {
    return transaction(() => {
      const nowIso = new Date(clock()).toISOString()
      const existing = getBinding(input.bindingId)
      if (!existing) {
        throw new Error(`Binding not found: ${input.bindingId}`)
      }

      const promoted: ProjectBindingConfig = {
        ...existing,
        reviewMode: 'active',
      }

      upsertBinding(promoted, nowIso)
      setRevision(input.newRevision, nowIso)

      insertAuditEvent({
        eventType: 'reviewer_promoted',
        revision: input.newRevision,
        bindingId: promoted.bindingId,
        projectId: promoted.projectId,
        actorId: input.actorId,
        payload: {
          previousReviewMode: existing.reviewMode,
          newReviewMode: 'active',
          evidenceSummary: input.evidenceSummary,
          missedDefects: input.missedDefects,
          falsePositives: input.falsePositives,
        },
        createdAt: nowIso,
      })

      const result = {
        binding: promoted,
        revision: input.newRevision,
      }
      const response = input.buildResponse(result)
      saveIdempotencyRecord(
        input.idempotencyKey,
        'promote_reviewer',
        input.requestHash,
        response,
      )
      return result
    })
  }

  function openLease(bindingId: string, projectId: string): BindingLease {
    const leaseId = `lease-${randomUUID()}`
    const openedAt = new Date(clock()).toISOString()
    db.prepare(
      `INSERT INTO binding_leases (lease_id, binding_id, project_id, status, opened_at, closed_at, close_reason)
       VALUES (?, ?, ?, 'open', ?, NULL, NULL)`,
    ).run(leaseId, bindingId, projectId, openedAt)
    return {
      leaseId,
      bindingId,
      projectId,
      status: 'open',
      openedAt,
      closedAt: null,
      closeReason: null,
    }
  }

  function listLeases(bindingId?: string): BindingLease[] {
    const rows = bindingId
      ? (db
          .prepare('SELECT * FROM binding_leases WHERE binding_id = ? ORDER BY opened_at ASC')
          .all(bindingId) as LeaseRow[])
      : (db
          .prepare('SELECT * FROM binding_leases ORDER BY opened_at ASC')
          .all() as LeaseRow[])
    return rows.map(rowToLease)
  }

  function listAuditEvents(limit = 100): AuditEvent[] {
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)))
    const rows = db
      .prepare('SELECT * FROM audit_events ORDER BY id DESC LIMIT ?')
      .all(safeLimit) as AuditRow[]
    return rows.map(rowToAudit)
  }

  function seedIfEmpty(seed: SeedRegistryInput): boolean {
    return transaction(() => {
      const currentRev = getRevision()
      const projectCount = (
        db.prepare('SELECT COUNT(*) as count FROM projects').get() as { count: number }
      ).count
      if (currentRev > 0 || projectCount > 0) {
        return false
      }
      const nowIso = new Date(clock()).toISOString()
      for (const skill of seed.skills) {
        upsertSkill(skill, nowIso)
      }
      for (const project of seed.projects) {
        upsertProject(project, nowIso)
      }
      for (const profile of seed.profiles) {
        upsertProfile(profile, nowIso)
      }
      for (const binding of seed.bindings) {
        upsertBinding(binding, nowIso)
      }
      setRevision(seed.revision, nowIso)
      insertAuditEvent({
        eventType: 'registry_seeded',
        revision: seed.revision,
        actorId: 'system',
        payload: {
          projects: seed.projects.length,
          profiles: seed.profiles.length,
          bindings: seed.bindings.length,
          skills: seed.skills.length,
        },
        createdAt: nowIso,
      })
      return true
    })
  }

  return {
    dbPath,
    db,
    transaction,
    getRevision,
    getSnapshot,
    getBinding,
    getIdempotencyRecord,
    saveIdempotencyRecord,
    applyRevisionState,
    retireBindingRecord,
    promoteReviewerRecord,
    openLease,
    listLeases,
    listAuditEvents,
    seedIfEmpty,
    close(): void {
      db.close()
    },
  }
}
