import { chmodSync, existsSync, lstatSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { ControlRunState } from '../../contracts/run-control-v2.ts'
import type { RunControlStore } from '../store/run-control-store.ts'
import { IntakeError } from './github.ts'

export type ArchivedProject = {
  id: string
  name: string
  goal: string
  archivedAt: string
}

const ACTIVE_RUN_STATES: readonly ControlRunState[] = [
  'queued',
  'running',
  'waiting',
  'blocked',
  'cancel_requested',
  'reconciling',
]
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/

type RunLister = Pick<RunControlStore, 'listRuns'>

function sanitizeProjectSegment(raw: string): string {
  if (typeof raw !== 'string') {
    throw new IntakeError(422, 'Invalid project workspace identifier.')
  }
  const trimmed = raw.trim()
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('\0') ||
    trimmed.includes('/') ||
    trimmed.includes('\\')
  ) {
    throw new IntakeError(422, 'Invalid project workspace identifier.')
  }
  const normalized = trimmed.replace(/[^A-Za-z0-9._-]/g, '_')
  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    !SAFE_SEGMENT_RE.test(normalized)
  ) {
    throw new IntakeError(422, 'Invalid project workspace identifier.')
  }
  return normalized
}

function listTables(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as Array<{ name: string }>
  return new Set(rows.map((row) => row.name))
}

function getTableColumns(db: DatabaseSync, tables: Set<string>, table: string): Set<string> {
  if (!tables.has(table)) return new Set()
  const rows = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>
  return new Set(rows.map((row) => row.name))
}

function inTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // Preserve original error if transaction was already aborted.
    }
    throw err
  }
}

function isStrictlyInside(rootReal: string, candidatePath: string): boolean {
  const rel = relative(rootReal, candidatePath)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function isInsideOrEqual(rootReal: string, candidatePath: string): boolean {
  const rel = relative(rootReal, candidatePath)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function makeWritableRecursive(targetPath: string): void {
  const stat = lstatSync(targetPath)
  // Never follow symlinks when relaxing permissions before removal.
  if (stat.isSymbolicLink()) return
  if (stat.isDirectory()) {
    if ((stat.mode & 0o700) !== 0o700) {
      chmodSync(targetPath, stat.mode | 0o700)
    }
    for (const entry of readdirSync(targetPath)) {
      makeWritableRecursive(join(targetPath, entry))
    }
    return
  }
  if ((stat.mode & 0o200) !== 0o200) {
    chmodSync(targetPath, stat.mode | 0o200)
  }
}

function removeProjectWorkspaceDirs(workspaceRoot: string, safeId: string): number {
  if (!existsSync(workspaceRoot)) return 0
  const rootReal = realpathSync(workspaceRoot)
  const candidates = [
    join(rootReal, 'repos', safeId),
    join(rootReal, 'worktrees', safeId),
    join(rootReal, 'envs', safeId),
    join(rootReal, safeId),
  ]
  let removed = 0
  for (const candidate of candidates) {
    const resolvedCandidate = resolve(candidate)
    if (!isStrictlyInside(rootReal, resolvedCandidate)) continue
    let stat
    try {
      stat = lstatSync(resolvedCandidate)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') continue
      throw err
    }
    const parentReal = realpathSync(dirname(resolvedCandidate))
    if (!isInsideOrEqual(rootReal, parentReal)) continue
    if (stat.isSymbolicLink()) {
      rmSync(resolvedCandidate, { force: true })
      removed += 1
      continue
    }
    if (stat.isDirectory()) {
      makeWritableRecursive(resolvedCandidate)
      rmSync(resolvedCandidate, { recursive: true, force: true })
      removed += 1
      continue
    }
    if ((stat.mode & 0o200) !== 0o200) {
      chmodSync(resolvedCandidate, stat.mode | 0o200)
    }
    rmSync(resolvedCandidate, { force: true })
    removed += 1
  }
  return removed
}

function deleteByProjectColumn(
  db: DatabaseSync,
  tables: Set<string>,
  table: string,
  projectId: string,
): void {
  const cols = getTableColumns(db, tables, table)
  if (cols.size === 0) return
  if (cols.has('project_id')) {
    db.prepare(`DELETE FROM "${table}" WHERE project_id = ?`).run(projectId)
  } else if (cols.has('project')) {
    db.prepare(`DELETE FROM "${table}" WHERE project = ?`).run(projectId)
  }
}

function deleteByParentSubquery(
  db: DatabaseSync,
  tables: Set<string>,
  childTable: string,
  childCol: string,
  parentTable: string,
  parentKeyCol: string,
  parentProjectCol: string,
  projectId: string,
): void {
  const childCols = getTableColumns(db, tables, childTable)
  const parentCols = getTableColumns(db, tables, parentTable)
  if (
    !childCols.has(childCol) ||
    !parentCols.has(parentKeyCol) ||
    !parentCols.has(parentProjectCol)
  ) {
    return
  }
  db.prepare(
    `DELETE FROM "${childTable}" WHERE "${childCol}" IN (SELECT "${parentKeyCol}" FROM "${parentTable}" WHERE "${parentProjectCol}" = ?)`,
  ).run(projectId)
}

export function ensureArchivedProjectsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS archived_projects (
      project_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      goal TEXT NOT NULL,
      archived_at TEXT NOT NULL
    )
  `)
}

export function getArchivedProjectIds(db: DatabaseSync): Set<string> {
  ensureArchivedProjectsTable(db)
  const rows = db.prepare('SELECT project_id FROM archived_projects').all() as Array<{
    project_id: string
  }>
  return new Set(rows.map((row) => row.project_id))
}

export function listArchivedProjects(db: DatabaseSync): ArchivedProject[] {
  ensureArchivedProjectsTable(db)
  const rows = db
    .prepare(
      'SELECT project_id, name, goal, archived_at FROM archived_projects ORDER BY archived_at DESC, rowid DESC',
    )
    .all() as Array<{
    project_id: string
    name: string
    goal: string
    archived_at: string
  }>
  return rows.map((row) => ({
    id: row.project_id,
    name: row.name,
    goal: row.goal,
    archivedAt: row.archived_at,
  }))
}

export function archiveProject(
  db: DatabaseSync,
  runStore: RunLister,
  projectId: string,
  clock: () => number = Date.now,
): { projectId: string; archivedAt: string } {
  ensureArchivedProjectsTable(db)
  const archivedAt = new Date(clock()).toISOString()

  return inTransaction(db, () => {
    const project = db
      .prepare('SELECT id, name FROM projects WHERE id = ?')
      .get(projectId) as { id: string; name: string } | undefined
    if (!project) {
      throw new IntakeError(404, 'Project not found.')
    }

    const activeRuns = runStore.listRuns({
      projectId,
      states: [...ACTIVE_RUN_STATES],
    })
    if (activeRuns.length > 0) {
      throw new IntakeError(
        409,
        'Stop or wait for active/queued runs before archiving this project.',
      )
    }

    const tables = listTables(db)
    let goal = ''
    const intakeCols = getTableColumns(db, tables, 'project_intake')
    if (intakeCols.has('project_id') && intakeCols.has('goal')) {
      const intakeRow = db
        .prepare('SELECT goal FROM project_intake WHERE project_id = ?')
        .get(projectId) as { goal?: string } | undefined
      goal = typeof intakeRow?.goal === 'string' ? intakeRow.goal : ''
    }

    db.prepare(
      `INSERT INTO archived_projects (project_id, name, goal, archived_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET
         name = excluded.name,
         goal = excluded.goal,
         archived_at = excluded.archived_at`,
    ).run(project.id, project.name, goal, archivedAt)

    const controlCols = getTableColumns(db, tables, 'project_control_state')
    if (controlCols.has('project_id')) {
      if (controlCols.has('paused')) {
        db.prepare('UPDATE project_control_state SET paused = 1 WHERE project_id = ?').run(
          project.id,
        )
      } else if (controlCols.has('dispatch_state')) {
        if (controlCols.has('updated_at')) {
          db.prepare(
            "UPDATE project_control_state SET dispatch_state = 'paused', updated_at = ? WHERE project_id = ? AND dispatch_state = 'active'",
          ).run(archivedAt, project.id)
        } else {
          db.prepare(
            "UPDATE project_control_state SET dispatch_state = 'paused' WHERE project_id = ? AND dispatch_state = 'active'",
          ).run(project.id)
        }
      }
    }

    return { projectId: project.id, archivedAt }
  })
}

export function restoreProject(
  db: DatabaseSync,
  projectId: string,
): { projectId: string; restored: true } {
  ensureArchivedProjectsTable(db)
  const result = db.prepare('DELETE FROM archived_projects WHERE project_id = ?').run(projectId)
  if (Number(result.changes) === 0) {
    throw new IntakeError(404, 'Archived project not found.')
  }
  return { projectId, restored: true }
}

export function deleteProject(
  db: DatabaseSync,
  runStore: RunLister,
  projectId: string,
  confirmName: string,
  workspaceRoot?: string,
): { projectId: string; deleted: true; removedPaths: number } {
  const project = db
    .prepare('SELECT id, name FROM projects WHERE id = ?')
    .get(projectId) as { id: string; name: string } | undefined
  if (!project) {
    throw new IntakeError(404, 'Project not found.')
  }

  if (typeof confirmName !== 'string' || confirmName.trim() !== project.name.trim()) {
    throw new IntakeError(422, 'Project name confirmation does not match.')
  }

  const safeId = workspaceRoot !== undefined ? sanitizeProjectSegment(project.id) : null

  inTransaction(db, () => {
    const existing = db
      .prepare('SELECT id, name FROM projects WHERE id = ?')
      .get(projectId) as { id: string; name: string } | undefined
    if (!existing) {
      throw new IntakeError(404, 'Project not found.')
    }

    const activeRuns = runStore.listRuns({
      projectId,
      states: [...ACTIVE_RUN_STATES],
    })
    if (activeRuns.length > 0) {
      throw new IntakeError(
        409,
        'Stop or wait for active/queued runs before deleting this project.',
      )
    }

    const tables = listTables(db)

    // Capture connected repo slug and manager goal IDs before deleting parent rows.
    const connectedRepos = new Set<string>()
    const intakeCols = getTableColumns(db, tables, 'project_intake')
    if (intakeCols.has('project_id') && intakeCols.has('review_json')) {
      const intakeRows = db
        .prepare('SELECT review_json FROM project_intake WHERE project_id = ?')
        .all(projectId) as Array<{ review_json?: string | null }>
      for (const row of intakeRows) {
        if (!row.review_json) continue
        try {
          const parsed = JSON.parse(row.review_json) as {
            report?: { repository?: { name?: unknown } }
          }
          const repoName = parsed?.report?.repository?.name
          if (typeof repoName === 'string' && repoName.trim()) {
            connectedRepos.add(repoName.trim())
          }
        } catch {
          // Ignore malformed review JSON during cleanup.
        }
      }
    }

    const goalIds = new Set<string>()
    const mgrCols = getTableColumns(db, tables, 'manager_projects')
    if (mgrCols.has('project') && mgrCols.has('state')) {
      const mgrRow = db
        .prepare('SELECT state FROM manager_projects WHERE project = ?')
        .get(projectId) as { state?: string } | undefined
      if (mgrRow?.state) {
        try {
          const parsed = JSON.parse(mgrRow.state) as { goal?: { id?: unknown } }
          if (typeof parsed?.goal?.id === 'string' && parsed.goal.id.trim()) {
            goalIds.add(parsed.goal.id.trim())
          }
        } catch {
          // Ignore malformed manager state JSON during cleanup.
        }
      }
    }

    // Design rooms children before design_rooms
    for (const roomChild of ['room_positions', 'room_demo_feedback', 'room_decisions']) {
      deleteByParentSubquery(db, tables, roomChild, 'room_id', 'design_rooms', 'id', 'project_id', projectId)
      deleteByProjectColumn(db, tables, roomChild, projectId)
    }
    deleteByParentSubquery(db, tables, 'room_issue_intents', 'room_id', 'design_rooms', 'id', 'project_id', projectId)
    deleteByProjectColumn(db, tables, 'room_issue_intents', projectId)
    deleteByProjectColumn(db, tables, 'room_idempotency_keys', projectId)
    deleteByProjectColumn(db, tables, 'design_rooms', projectId)

    // Delivery children before delivery_prs / delivery_traces
    const verdictCols = getTableColumns(db, tables, 'delivery_verdicts')
    const prCols = getTableColumns(db, tables, 'delivery_prs')
    const traceCols = getTableColumns(db, tables, 'delivery_traces')
    if (verdictCols.has('pr_id') && prCols.has('pr_id')) {
      if (prCols.has('project_id')) {
        db.prepare(
          'DELETE FROM delivery_verdicts WHERE pr_id IN (SELECT pr_id FROM delivery_prs WHERE project_id = ?)',
        ).run(projectId)
      }
      if (prCols.has('change_id') && traceCols.has('change_id') && traceCols.has('project_id')) {
        db.prepare(
          'DELETE FROM delivery_verdicts WHERE pr_id IN (SELECT pr_id FROM delivery_prs WHERE change_id IN (SELECT change_id FROM delivery_traces WHERE project_id = ?))',
        ).run(projectId)
      }
    }
    deleteByProjectColumn(db, tables, 'delivery_verdicts', projectId)
    deleteByParentSubquery(db, tables, 'delivery_receipts', 'change_id', 'delivery_traces', 'change_id', 'project_id', projectId)
    deleteByProjectColumn(db, tables, 'delivery_receipts', projectId)
    deleteByParentSubquery(db, tables, 'delivery_prs', 'change_id', 'delivery_traces', 'change_id', 'project_id', projectId)
    deleteByProjectColumn(db, tables, 'delivery_prs', projectId)
    deleteByProjectColumn(db, tables, 'delivery_traces', projectId)

    // Inbox children before inbox_requests
    deleteByParentSubquery(db, tables, 'inbox_decision_receipts', 'request_id', 'inbox_requests', 'id', 'project_id', projectId)
    deleteByProjectColumn(db, tables, 'inbox_decision_receipts', projectId)
    deleteByProjectColumn(db, tables, 'inbox_requests', projectId)

    // Run children before runs
    for (const runChild of ['mcp_handoffs', 'run_outputs']) {
      deleteByParentSubquery(db, tables, runChild, 'run_id', 'runs', 'run_id', 'project_id', projectId)
      deleteByProjectColumn(db, tables, runChild, projectId)
    }

    // Remaining project-scoped tables (children before parents)
    const directTables = [
      'run_budget_reservations',
      'run_inbox',
      'run_outbox',
      'activity_events',
      'runs',
      'run_assignments',
      'project_control_state',
      'memory_search_index',
      'memory_records',
      'drift_conflicts',
      'onboarding_reports',
      'research_feeds',
      'research_pitches',
      'research_budgets',
      'research_scorecards',
      'team_work',
      'project_workspaces',
      'manager_commands',
      'manager_history',
      'manager_results',
      'manager_projects',
      'project_intake',
      'archived_projects',
    ] as const
    for (const table of directTables) {
      deleteByProjectColumn(db, tables, table, projectId)
    }

    // Binding leases before bindings, bindings before projects
    deleteByParentSubquery(db, tables, 'binding_leases', 'binding_id', 'bindings', 'binding_id', 'project_id', projectId)
    deleteByProjectColumn(db, tables, 'binding_leases', projectId)
    deleteByProjectColumn(db, tables, 'bindings', projectId)

    db.prepare('DELETE FROM projects WHERE id = ?').run(projectId)

    // Remove orphaned dynamic repo entries that no remaining project references.
    if (connectedRepos.size > 0 && tables.has('onboarding_repos')) {
      const remainingIntakeRows =
        intakeCols.has('review_json')
          ? (db
              .prepare('SELECT review_json FROM project_intake WHERE review_json IS NOT NULL')
              .all() as Array<{ review_json: string }>)
          : []
      const stillReferenced = new Set<string>()
      for (const row of remainingIntakeRows) {
        try {
          const parsed = JSON.parse(row.review_json) as {
            report?: { repository?: { name?: unknown } }
          }
          const repoName = parsed?.report?.repository?.name
          if (typeof repoName === 'string' && repoName.trim()) {
            stillReferenced.add(repoName.trim().toLowerCase())
          }
        } catch {
          // Ignore malformed review JSON.
        }
      }
      const deleteRepoStmt = db.prepare('DELETE FROM onboarding_repos WHERE repo = ?')
      for (const repoName of connectedRepos) {
        if (!stillReferenced.has(repoName.toLowerCase())) {
          deleteRepoStmt.run(repoName)
        }
      }
    }

    // Clean up residual receipt / idempotency rows referencing this deleted project or its goals.
    const projectPattern = `%${projectId}%`
    const idempCols = getTableColumns(db, tables, 'idempotency_keys')
    if (idempCols.has('key') && idempCols.has('response_json')) {
      db.prepare('DELETE FROM idempotency_keys WHERE key LIKE ? OR response_json LIKE ?').run(
        projectPattern,
        projectPattern,
      )
    }
    const receiptCols = getTableColumns(db, tables, 'onboarding_receipts')
    if (receiptCols.has('result_id')) {
      db.prepare('DELETE FROM onboarding_receipts WHERE result_id = ? OR result_id LIKE ?').run(
        projectId,
        projectPattern,
      )
    }
    if (receiptCols.has('response_json')) {
      db.prepare('DELETE FROM onboarding_receipts WHERE response_json LIKE ?').run(projectPattern)
    }
    const deliveryIdempCols = getTableColumns(db, tables, 'delivery_idempotency')
    if (deliveryIdempCols.has('idempotency_key') && deliveryIdempCols.has('response_json')) {
      for (const goalId of goalIds) {
        const goalPattern = `%${goalId}%`
        db.prepare(
          'DELETE FROM delivery_idempotency WHERE idempotency_key LIKE ? OR response_json LIKE ?',
        ).run(goalPattern, goalPattern)
      }
      db.prepare(
        'DELETE FROM delivery_idempotency WHERE idempotency_key LIKE ? OR response_json LIKE ?',
      ).run(projectPattern, projectPattern)
    }
    const mwCols = getTableColumns(db, tables, 'manager_writes')
    if (mwCols.has('effect')) {
      for (const goalId of goalIds) {
        db.prepare('DELETE FROM manager_writes WHERE effect LIKE ?').run(`%${goalId}%`)
      }
    }
    const mcaCols = getTableColumns(db, tables, 'manager_commit_authors')
    if (mcaCols.has('effect')) {
      for (const goalId of goalIds) {
        db.prepare('DELETE FROM manager_commit_authors WHERE effect LIKE ?').run(`%${goalId}%`)
      }
    }
  })

  const removedPaths =
    workspaceRoot !== undefined && safeId !== null
      ? removeProjectWorkspaceDirs(workspaceRoot, safeId)
      : 0

  return { projectId: project.id, deleted: true, removedPaths }
}
