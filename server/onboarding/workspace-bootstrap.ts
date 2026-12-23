import { execFileSync, spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { logError, logInfo } from '../logger.ts'
import { sanitizeWorkspaceSegment } from '../runs/bob-workspace.ts'
import { redactSecrets } from '../runs/validation.ts'
import { IntakeError, validateOwnerRepo } from './github.ts'

export type WorkspaceStatus = 'not_cloned' | 'cloned' | 'bootstrapping' | 'ready' | 'failed'
export type WorkspaceSandboxMode = 'seatbelt' | 'stripped_env'

export type WorkspaceState = {
  projectId: string
  repoFullName: string | null
  clonePath: string | null
  status: WorkspaceStatus
  detectedStack: string | null
  proposedSetupCmd: string | null
  approvedSetupCmd: string | null
  testCmd: string | null
  baseEnvPath: string | null
  baseEnvReadonly: boolean
  sandboxMode: WorkspaceSandboxMode
  conventionsSummary: string | null
  worktreeCount: number
  lastError: string | null
  lastLog: string | null
  updatedAt: string | null
}

export type RepoSetupInspection = {
  detectedStack: string
  proposedSetupCmd: string | null
  testCmd: string | null
  conventionsSummary: string | null
}

export type CloneAndInspectInput = {
  projectId: string
  repoFullName: string
  workspaceRoot: string
  githubToken?: string
  remoteUrlOverride?: string
}

export type BootstrapWorkspaceInput = {
  projectId: string
  repoFullName?: string
  workspaceRoot: string
  approved: boolean
  setupCommand: string
  testCommand?: string
  sandboxMode?: WorkspaceSandboxMode
}

export type ManagedProjectWorkspace = {
  repoPath?: string
  baseEnvPath?: string
  conventionsSummary?: string
}

type WorkspaceRow = {
  project_id: string
  repo_full_name: string | null
  clone_path: string | null
  status: string
  detected_stack: string | null
  proposed_setup_cmd: string | null
  approved_setup_cmd: string | null
  test_cmd: string | null
  base_env_path: string | null
  base_env_readonly: number
  sandbox_mode: string
  conventions_summary: string | null
  last_error: string | null
  last_log: string | null
  updated_at: string | null
}

const SAFE_BASELINE_ENV_RE = /^(PATH|HOME|USER|LANG|LC_[A-Z0-9_]+|TMPDIR|TERM|SHELL|VIRTUAL_ENV)$/
const SECRET_ENV_KEY_RE =
  /^(WATCHHOUSE_|DAM_|AWS_|OPENAI_|ANTHROPIC_|GITHUB_TOKEN$|GH_TOKEN$|GOOGLE_API_KEY$|GEMINI_API_KEY$)|(SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|API_KEY|PRIVATE_KEY)/i
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const CONTROL_STRIP_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g
const GITHUB_HTTPS_REMOTE_RE = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\.git$/
const MAX_INSPECT_FILE_BYTES = 64 * 1024
const MAX_CONVENTIONS_CHARS = 2_000
const MAX_SETUP_CMD_CHARS = 1_000
const MAX_TEST_CMD_CHARS = 500
const MAX_LOG_BYTES = 16 * 1024
const GIT_TIMEOUT_MS = 60_000
const BOOTSTRAP_TIMEOUT_MS = 300_000
const KILL_GRACE_MS = 1_000
const VALID_STATUSES = new Set<WorkspaceStatus>([
  'not_cloned',
  'cloned',
  'bootstrapping',
  'ready',
  'failed',
])
const CONVENTION_HEADING_RE =
  /\b(setup|install(?:ation|ing)?|getting started|development|dev|tests?|testing|lint(?:ing)?|build(?:ing)?|format(?:ting)?|conventions?|style|contributing|architecture|guidelines?|workflows?|environments?|python|node)\b/i

export function ensureProjectWorkspacesTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_workspaces (
      project_id TEXT PRIMARY KEY,
      repo_full_name TEXT,
      clone_path TEXT,
      status TEXT NOT NULL,
      detected_stack TEXT,
      proposed_setup_cmd TEXT,
      approved_setup_cmd TEXT,
      test_cmd TEXT,
      base_env_path TEXT,
      base_env_readonly INTEGER NOT NULL DEFAULT 0,
      sandbox_mode TEXT NOT NULL DEFAULT 'seatbelt',
      conventions_summary TEXT,
      last_error TEXT,
      last_log TEXT,
      updated_at TEXT
    )
  `)
}

export function buildSanitizedSubprocessEnv(
  baseEnv: NodeJS.ProcessEnv,
  extra?: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue
    if (!SAFE_BASELINE_ENV_RE.test(key)) continue
    if (SECRET_ENV_KEY_RE.test(key)) continue
    sanitized[key] = value
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined) continue
      if (SECRET_ENV_KEY_RE.test(key)) continue
      sanitized[key] = value
    }
  }
  return sanitized
}

function safeProjectSegment(projectId: string): string {
  try {
    return sanitizeWorkspaceSegment(projectId, 'project')
  } catch {
    throw new IntakeError(422, 'Invalid project ID for workspace path.')
  }
}

function isWithinRoot(targetPath: string, rootPath: string, allowEqual = false): boolean {
  const rel = relative(resolve(rootPath), resolve(targetPath))
  if (rel === '') return allowEqual
  return !rel.startsWith('..') && !isAbsolute(rel)
}

function assertWithinRoot(targetPath: string, rootPath: string, label: string): void {
  if (!isWithinRoot(targetPath, rootPath, false)) {
    throw new IntakeError(422, `Resolved ${label} escapes workspace root.`)
  }
}

function redactOutput(raw: string, secrets: readonly string[] = []): string {
  let clean = raw
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      clean = clean.split(secret).join('[redacted]')
    }
  }
  clean = clean.replace(/AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+/gi, 'AUTHORIZATION: basic [redacted]')
  clean = clean.replace(/x-access-token:[^\s@'"]+/gi, 'x-access-token:[redacted]')
  return redactSecrets(clean)
}

function clampText(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw
  return `${raw.slice(0, Math.max(0, maxChars - 3))}...`
}

function readRegularRepoFile(repoPath: string, filename: string): string | null {
  const fullPath = join(repoPath, filename)
  if (!isWithinRoot(fullPath, repoPath, false)) return null
  if (!existsSync(fullPath)) return null
  try {
    const stat = lstatSync(fullPath)
    if (stat.isSymbolicLink() || !stat.isFile()) return null
    const raw = readFileSync(fullPath, 'utf8')
    return raw.length > MAX_INSPECT_FILE_BYTES ? raw.slice(0, MAX_INSPECT_FILE_BYTES) : raw
  } catch {
    return null
  }
}

function fileExistsInRepo(repoPath: string, filename: string): boolean {
  const fullPath = join(repoPath, filename)
  if (!isWithinRoot(fullPath, repoPath, false)) return false
  if (!existsSync(fullPath)) return false
  try {
    const stat = lstatSync(fullPath)
    return !stat.isSymbolicLink() && stat.isFile()
  } catch {
    return false
  }
}

function extractMarkdownHighlights(label: string, content: string): string[] {
  const lines = content.replace(CONTROL_STRIP_RE, '').split(/\r?\n/)
  const out: string[] = []
  let inCodeFence = false
  let includeSection = false
  let sectionLines = 0

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence
      continue
    }
    if (inCodeFence) continue
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/)
    if (headingMatch) {
      const heading = headingMatch[2].trim()
      includeSection = CONVENTION_HEADING_RE.test(heading)
      sectionLines = 0
      out.push(`${headingMatch[1]} ${heading}`)
      continue
    }
    if (includeSection && sectionLines < 4 && trimmed.length > 0 && !trimmed.startsWith('![')) {
      out.push(clampText(trimmed, 180))
      sectionLines += 1
    }
  }

  if (out.length === 0) return []
  return [`## ${label}`, ...out]
}

function hasMakefileTestTarget(content: string | null): boolean {
  if (!content) return false
  return /^test\s*:/m.test(content)
}

function parsePackageJsonInfo(content: string | null): { hasTestScript: boolean; hasPackageManagerPnpm: boolean } {
  if (!content) return { hasTestScript: false, hasPackageManagerPnpm: false }
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>
    const scripts =
      parsed.scripts && typeof parsed.scripts === 'object' && !Array.isArray(parsed.scripts)
        ? (parsed.scripts as Record<string, unknown>)
        : null
    const rawTest = scripts && typeof scripts.test === 'string' ? scripts.test.trim() : ''
    const hasTestScript = rawTest.length > 0 && !/no test specified/i.test(rawTest)
    const pm = typeof parsed.packageManager === 'string' ? parsed.packageManager : ''
    return {
      hasTestScript,
      hasPackageManagerPnpm: pm.startsWith('pnpm@'),
    }
  } catch {
    return { hasTestScript: false, hasPackageManagerPnpm: false }
  }
}

export function inspectRepoSetup(repoPath: string): RepoSetupInspection {
  const hasUvLock = fileExistsInRepo(repoPath, 'uv.lock')
  const pyprojectContent = readRegularRepoFile(repoPath, 'pyproject.toml')
  const hasRequirements = fileExistsInRepo(repoPath, 'requirements.txt')
  const hasPnpmLock = fileExistsInRepo(repoPath, 'pnpm-lock.yaml')
  const hasNpmLock =
    fileExistsInRepo(repoPath, 'package-lock.json') ||
    fileExistsInRepo(repoPath, 'npm-shrinkwrap.json')
  const packageJsonContent = readRegularRepoFile(repoPath, 'package.json')
  const makefileContent = readRegularRepoFile(repoPath, 'Makefile')
  const readmeContent = readRegularRepoFile(repoPath, 'README.md')
  const contributingContent = readRegularRepoFile(repoPath, 'CONTRIBUTING.md')

  const hasMakeTest = hasMakefileTestTarget(makefileContent)
  const hasUvConfig = pyprojectContent ? /\[tool\.uv\b/.test(pyprojectContent) : false
  const pkgInfo = parsePackageJsonInfo(packageJsonContent)

  let detectedStack = 'Unknown'
  let proposedSetupCmd: string | null = null
  let testCmd: string | null = null

  if (hasUvLock || hasUvConfig) {
    detectedStack = 'Python (uv)'
    proposedSetupCmd = hasUvLock ? 'uv sync --frozen' : 'uv sync'
    testCmd = hasMakeTest ? 'make test' : 'uv run pytest'
  } else if (hasRequirements) {
    detectedStack = 'Python (venv)'
    proposedSetupCmd = 'python3 -m venv "$VIRTUAL_ENV" && "$VIRTUAL_ENV/bin/pip" install -r requirements.txt'
    testCmd = hasMakeTest ? 'make test' : '"$VIRTUAL_ENV/bin/pytest"'
  } else if (pyprojectContent !== null) {
    detectedStack = 'Python (venv)'
    proposedSetupCmd = 'python3 -m venv "$VIRTUAL_ENV" && "$VIRTUAL_ENV/bin/pip" install -e .'
    testCmd = hasMakeTest ? 'make test' : '"$VIRTUAL_ENV/bin/pytest"'
  } else if (hasPnpmLock || (packageJsonContent !== null && pkgInfo.hasPackageManagerPnpm)) {
    detectedStack = 'Node (pnpm)'
    proposedSetupCmd = hasPnpmLock
      ? 'pnpm install --frozen-lockfile --ignore-scripts'
      : 'pnpm install --ignore-scripts'
    testCmd = pkgInfo.hasTestScript ? 'pnpm test' : hasMakeTest ? 'make test' : null
  } else if (packageJsonContent !== null) {
    detectedStack = 'Node (npm)'
    proposedSetupCmd = hasNpmLock ? 'npm ci --ignore-scripts' : 'npm install --ignore-scripts'
    testCmd = pkgInfo.hasTestScript ? 'npm test' : hasMakeTest ? 'make test' : null
  } else if (makefileContent !== null) {
    detectedStack = 'Make'
    proposedSetupCmd = null
    testCmd = hasMakeTest ? 'make test' : null
  }

  const sections: string[] = []
  if (readmeContent) {
    sections.push(...extractMarkdownHighlights('README.md', readmeContent))
  }
  if (contributingContent) {
    sections.push(...extractMarkdownHighlights('CONTRIBUTING.md', contributingContent))
  }

  let conventionsSummary: string | null = null
  if (sections.length > 0) {
    const cleaned = redactSecrets(sections.join('\n').replace(CONTROL_STRIP_RE, '')).trim()
    conventionsSummary = cleaned.length > 0 ? clampText(cleaned, MAX_CONVENTIONS_CHARS) : null
  }

  return {
    detectedStack,
    proposedSetupCmd,
    testCmd,
    conventionsSummary,
  }
}

function countLiveWorktrees(workspaceRoot: string, projectId: string): number {
  let safeProjectId: string
  try {
    safeProjectId = sanitizeWorkspaceSegment(projectId, 'project')
  } catch {
    return 0
  }
  const dir = join(resolve(workspaceRoot), 'worktrees', safeProjectId)
  if (!existsSync(dir)) return 0
  try {
    const stat = lstatSync(dir)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return 0
    let count = 0
    for (const entry of readdirSync(dir)) {
      const entryPath = join(dir, entry)
      try {
        const entryStat = lstatSync(entryPath)
        if (!entryStat.isSymbolicLink() && entryStat.isDirectory()) {
          count += 1
        }
      } catch {
        // Ignore entries removed concurrently.
      }
    }
    return count
  } catch {
    return 0
  }
}

function rowToWorkspaceState(
  row: WorkspaceRow,
  workspaceRoot: string,
  fallbackRepoFullName: string | null,
): WorkspaceState {
  const status: WorkspaceStatus = VALID_STATUSES.has(row.status as WorkspaceStatus)
    ? (row.status as WorkspaceStatus)
    : 'not_cloned'
  const sandboxMode: WorkspaceSandboxMode =
    row.sandbox_mode === 'stripped_env' ? 'stripped_env' : 'seatbelt'
  return {
    projectId: row.project_id,
    repoFullName: row.repo_full_name ?? fallbackRepoFullName,
    clonePath: row.clone_path ?? null,
    status,
    detectedStack: row.detected_stack ?? null,
    proposedSetupCmd: row.proposed_setup_cmd ?? null,
    approvedSetupCmd: row.approved_setup_cmd ?? null,
    testCmd: row.test_cmd ?? null,
    baseEnvPath: row.base_env_path ?? null,
    baseEnvReadonly: Boolean(row.base_env_readonly),
    sandboxMode,
    conventionsSummary: row.conventions_summary ?? null,
    worktreeCount: countLiveWorktrees(workspaceRoot, row.project_id),
    lastError: row.last_error ?? null,
    lastLog: row.last_log ?? null,
    updatedAt: row.updated_at ?? null,
  }
}

export function getWorkspaceState(
  db: DatabaseSync,
  projectId: string,
  repoFullName: string | null | undefined,
  workspaceRoot: string,
): WorkspaceState {
  ensureProjectWorkspacesTable(db)
  const row = db
    .prepare(
      `SELECT project_id, repo_full_name, clone_path, status, detected_stack,
              proposed_setup_cmd, approved_setup_cmd, test_cmd, base_env_path,
              base_env_readonly, sandbox_mode, conventions_summary, last_error,
              last_log, updated_at
         FROM project_workspaces
        WHERE project_id = ?`,
    )
    .get(projectId) as WorkspaceRow | undefined

  if (!row) {
    return {
      projectId,
      repoFullName: repoFullName ?? null,
      clonePath: null,
      status: 'not_cloned',
      detectedStack: null,
      proposedSetupCmd: null,
      approvedSetupCmd: null,
      testCmd: null,
      baseEnvPath: null,
      baseEnvReadonly: false,
      sandboxMode: 'seatbelt',
      conventionsSummary: null,
      worktreeCount: countLiveWorktrees(workspaceRoot, projectId),
      lastError: null,
      lastLog: null,
      updatedAt: null,
    }
  }

  return rowToWorkspaceState(row, workspaceRoot, repoFullName ?? null)
}

function validateRemoteUrlOverride(rawOverride: string): { url: string; isGithubHttps: boolean } {
  const trimmed = rawOverride.trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) {
    throw new IntakeError(422, 'Invalid remoteUrlOverride value.')
  }
  if (trimmed.includes('://')) {
    const match = trimmed.match(GITHUB_HTTPS_REMOTE_RE)
    if (!match) {
      throw new IntakeError(
        422,
        'remoteUrlOverride must be a valid https://github.com/<owner>/<repo>.git URL or local directory path.',
      )
    }
    const owner = match[1]
    const repo = match[2]
    if (owner.includes('..') || repo === '.' || repo === '..' || repo.includes('..')) {
      throw new IntakeError(422, 'Invalid GitHub remote URL.')
    }
    return { url: trimmed, isGithubHttps: true }
  }
  if (trimmed.startsWith('-')) {
    throw new IntakeError(422, 'Invalid local repository path.')
  }
  const resolved = resolve(trimmed)
  if (!existsSync(resolved)) {
    throw new IntakeError(422, 'Local remoteUrlOverride path does not exist.')
  }
  let realPath: string
  try {
    realPath = realpathSync(resolved)
    if (!statSync(realPath).isDirectory()) {
      throw new IntakeError(422, 'Local remoteUrlOverride path must be a directory.')
    }
  } catch (err) {
    if (err instanceof IntakeError) throw err
    throw new IntakeError(422, 'Local remoteUrlOverride path is inaccessible.')
  }
  return { url: realPath, isGithubHttps: false }
}

function buildGithubAuthArgs(githubToken: string | undefined, isGithubHttps: boolean): {
  args: string[]
  secrets: string[]
} {
  if (!isGithubHttps || !githubToken || githubToken.trim().length === 0) {
    return { args: [], secrets: [] }
  }
  const token = githubToken.trim()
  const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64')
  return {
    args: ['-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`],
    secrets: [token, basic],
  }
}

function runGitCommand(
  args: readonly string[],
  options: { cwd?: string; secrets: readonly string[] },
): string {
  try {
    return execFileSync('git', args as string[], {
      cwd: options.cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
      env: buildSanitizedSubprocessEnv(process.env, { GIT_TERMINAL_PROMPT: '0' }),
    }).trim()
  } catch (err: unknown) {
    const e = err as { stderr?: Buffer | string; stdout?: Buffer | string; message?: string }
    const rawDetail =
      (typeof e.stderr === 'string' ? e.stderr : e.stderr?.toString('utf8') ?? '') ||
      (typeof e.stdout === 'string' ? e.stdout : e.stdout?.toString('utf8') ?? '') ||
      e.message ||
      'git command failed'
    throw new Error(clampText(redactOutput(rawDetail.trim(), options.secrets), 1_000))
  }
}

function resolveRemoteDefaultRef(clonePath: string, secrets: readonly string[]): string {
  try {
    const sym = runGitCommand(['-C', clonePath, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], {
      secrets,
    })
    if (sym) return sym
  } catch {
    // Fallback below when origin/HEAD is unset.
  }
  for (const candidate of ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'FETCH_HEAD']) {
    try {
      runGitCommand(['-C', clonePath, 'rev-parse', '--verify', candidate], { secrets })
      return candidate
    } catch {
      // Try next candidate.
    }
  }
  return 'HEAD'
}

export function cloneAndInspectWorkspace(
  db: DatabaseSync,
  input: CloneAndInspectInput,
): WorkspaceState {
  ensureProjectWorkspacesTable(db)
  const safeProjectId = safeProjectSegment(input.projectId)
  const validatedRepo = validateOwnerRepo(input.repoFullName)
  const rootResolved = resolve(input.workspaceRoot)
  const reposDir = join(rootResolved, 'repos')
  const clonePath = join(reposDir, safeProjectId)
  assertWithinRoot(reposDir, rootResolved, 'repos directory')
  assertWithinRoot(clonePath, rootResolved, 'clone directory')

  const remote = input.remoteUrlOverride
    ? validateRemoteUrlOverride(input.remoteUrlOverride)
    : { url: `https://github.com/${validatedRepo}.git`, isGithubHttps: true }
  const auth = buildGithubAuthArgs(input.githubToken, remote.isGithubHttps)
  const nowIso = new Date().toISOString()

  mkdirSync(reposDir, { recursive: true, mode: 0o700 })

  const existingRow = db
    .prepare(
      `SELECT project_id, repo_full_name, clone_path, status, detected_stack,
              proposed_setup_cmd, approved_setup_cmd, test_cmd, base_env_path,
              base_env_readonly, sandbox_mode, conventions_summary, last_error,
              last_log, updated_at
         FROM project_workspaces
        WHERE project_id = ?`,
    )
    .get(input.projectId) as WorkspaceRow | undefined

  const cloneStartedAt = Date.now()
  logInfo('workspace_clone_started', {
    projectId: input.projectId,
    repo: validatedRepo,
    action: existsSync(clonePath) ? 'fetch' : 'clone',
  })

  let logSummary: string
  try {
    if (existsSync(clonePath)) {
      const stat = lstatSync(clonePath)
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new IntakeError(409, 'Workspace clone path is not a regular directory.')
      }
      if (!existsSync(join(clonePath, '.git'))) {
        throw new IntakeError(409, 'Workspace clone directory exists without a git repository.')
      }
      runGitCommand([...auth.args, '-C', clonePath, 'fetch', '--prune', 'origin'], {
        secrets: auth.secrets,
      })
      const defaultRef = resolveRemoteDefaultRef(clonePath, auth.secrets)
      runGitCommand(['-C', clonePath, 'checkout', '--detach', '--force', defaultRef], {
        secrets: auth.secrets,
      })
      logSummary = `Fetched origin and detached HEAD to ${defaultRef}.`
    } else {
      runGitCommand([...auth.args, 'clone', '--', remote.url, clonePath], {
        secrets: auth.secrets,
      })
      logSummary = `Cloned ${validatedRepo}.`
    }
  } catch (err) {
    if (err instanceof IntakeError) throw err
    const safeErr = clampText(
      redactOutput(err instanceof Error ? err.message : 'Git clone failed', auth.secrets),
      1_000,
    )
    logError('workspace_clone_failed', {
      projectId: input.projectId,
      repo: validatedRepo,
      durationMs: Math.max(0, Date.now() - cloneStartedAt),
      error: safeErr,
    })
    db.prepare(
      `INSERT INTO project_workspaces (
         project_id, repo_full_name, clone_path, status, last_error, last_log, updated_at
       ) VALUES (?, ?, ?, 'failed', ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET
         repo_full_name = excluded.repo_full_name,
         status = 'failed',
         last_error = excluded.last_error,
         last_log = excluded.last_log,
         updated_at = excluded.updated_at`,
    ).run(input.projectId, validatedRepo, existsSync(clonePath) ? clonePath : null, safeErr, safeErr, nowIso)
    throw new IntakeError(502, `Repository clone failed: ${safeErr}`)
  }

  const inspection = inspectRepoSetup(clonePath)
  const preserveBaseEnv =
    existingRow?.base_env_path !== null &&
    existingRow?.base_env_path !== undefined &&
    existsSync(existingRow.base_env_path)
  const approvedSetupCmd = preserveBaseEnv ? (existingRow?.approved_setup_cmd ?? null) : null
  const baseEnvPath = preserveBaseEnv ? (existingRow?.base_env_path ?? null) : null
  const baseEnvReadonly = preserveBaseEnv ? Number(existingRow?.base_env_readonly ?? 0) : 0
  const testCmd = existingRow?.test_cmd ?? inspection.testCmd
  const sandboxMode = existingRow?.sandbox_mode === 'stripped_env' ? 'stripped_env' : 'seatbelt'

  db.prepare(
    `INSERT INTO project_workspaces (
       project_id, repo_full_name, clone_path, status, detected_stack,
       proposed_setup_cmd, approved_setup_cmd, test_cmd, base_env_path,
       base_env_readonly, sandbox_mode, conventions_summary, last_error,
       last_log, updated_at
     ) VALUES (?, ?, ?, 'cloned', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET
       repo_full_name = excluded.repo_full_name,
       clone_path = excluded.clone_path,
       status = 'cloned',
       detected_stack = excluded.detected_stack,
       proposed_setup_cmd = excluded.proposed_setup_cmd,
       approved_setup_cmd = excluded.approved_setup_cmd,
       test_cmd = excluded.test_cmd,
       base_env_path = excluded.base_env_path,
       base_env_readonly = excluded.base_env_readonly,
       sandbox_mode = excluded.sandbox_mode,
       conventions_summary = excluded.conventions_summary,
       last_error = NULL,
       last_log = excluded.last_log,
       updated_at = excluded.updated_at`,
  ).run(
    input.projectId,
    validatedRepo,
    clonePath,
    inspection.detectedStack,
    inspection.proposedSetupCmd,
    approvedSetupCmd,
    testCmd,
    baseEnvPath,
    baseEnvReadonly,
    sandboxMode,
    inspection.conventionsSummary,
    redactOutput(logSummary, auth.secrets),
    nowIso,
  )

  logInfo('workspace_clone_completed', {
    projectId: input.projectId,
    repo: validatedRepo,
    stack: inspection.detectedStack ?? undefined,
    durationMs: Math.max(0, Date.now() - cloneStartedAt),
  })

  return getWorkspaceState(db, input.projectId, validatedRepo, input.workspaceRoot)
}

function makeWritableRecursive(targetPath: string): void {
  if (!existsSync(targetPath)) return
  const stat = lstatSync(targetPath)
  if (stat.isSymbolicLink()) return
  if (stat.isDirectory()) {
    try {
      chmodSync(targetPath, stat.mode | 0o200)
    } catch {
      // Best-effort permission restoration.
    }
    for (const entry of readdirSync(targetPath)) {
      makeWritableRecursive(join(targetPath, entry))
    }
  } else {
    try {
      chmodSync(targetPath, stat.mode | 0o200)
    } catch {
      // Best-effort permission restoration.
    }
  }
}

function makeReadOnlyRecursive(targetPath: string): void {
  if (!existsSync(targetPath)) return
  const stat = lstatSync(targetPath)
  if (stat.isSymbolicLink()) return
  if (stat.isDirectory()) {
    for (const entry of readdirSync(targetPath)) {
      makeReadOnlyRecursive(join(targetPath, entry))
    }
  }
  chmodSync(targetPath, stat.mode & ~0o222)
}

function escapeSbplString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function buildSeatbeltProfile(clonePath: string, envBaseDir: string): string {
  const realClone = realpathSync(clonePath)
  const realEnvBase = realpathSync(envBaseDir)
  const realHome = existsSync(homedir()) ? realpathSync(homedir()) : homedir()
  const deniedReads = [
    join(realHome, '.ssh'),
    join(realHome, '.aws'),
    join(realHome, '.config', 'gh'),
    join(realHome, '.gnupg'),
  ]
    .map((p) => `  (subpath "${escapeSbplString(p)}")`)
    .join('\n')

  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    '(allow file-write*',
    `  (subpath "${escapeSbplString(realClone)}")`,
    `  (subpath "${escapeSbplString(realEnvBase)}")`,
    '  (subpath "/tmp")',
    '  (subpath "/private/tmp")',
    '  (literal "/dev/null")',
    '  (literal "/dev/tty")',
    '  (literal "/dev/dtracehelper"))',
    '(deny file-read*',
    `${deniedReads})`,
  ].join('\n')
}

function findSandboxExec(): string | null {
  if (process.platform !== 'darwin') return null
  if (existsSync('/usr/bin/sandbox-exec')) return '/usr/bin/sandbox-exec'
  return null
}

function runBoundedShellCommand(params: {
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  timeoutMs: number
}): Promise<{ code: number | null; signal: NodeJS.Signals | null; timedOut: boolean; output: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(params.command, params.args, {
      cwd: params.cwd,
      env: params.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const chunks: Buffer[] = []
    let totalBytes = 0
    let truncated = false
    let timedOut = false
    let finished = false
    let killTimer: ReturnType<typeof setTimeout> | undefined

    const append = (chunk: Buffer | string) => {
      if (totalBytes >= MAX_LOG_BYTES) {
        truncated = true
        return
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')
      const remaining = MAX_LOG_BYTES - totalBytes
      if (buf.length > remaining) {
        chunks.push(buf.subarray(0, remaining))
        totalBytes += remaining
        truncated = true
      } else {
        chunks.push(buf)
        totalBytes += buf.length
      }
    }

    const timeoutTimer = setTimeout(() => {
      if (finished) return
      timedOut = true
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore kill failures.
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // Ignore kill failures.
        }
      }, KILL_GRACE_MS)
      killTimer.unref?.()
    }, params.timeoutMs)
    timeoutTimer.unref?.()

    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (finished) return
      finished = true
      clearTimeout(timeoutTimer)
      if (killTimer) clearTimeout(killTimer)
      const raw = Buffer.concat(chunks).toString('utf8')
      const output = truncated ? `${raw}\n...[output truncated]` : raw
      resolvePromise({ code, signal, timedOut, output })
    }

    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('error', (err) => {
      append(err.message)
      finish(-1, null)
    })
    child.on('close', (code, signal) => {
      finish(code, signal)
    })
  })
}

export async function bootstrapWorkspace(
  db: DatabaseSync,
  input: BootstrapWorkspaceInput,
): Promise<WorkspaceState> {
  ensureProjectWorkspacesTable(db)
  if (input.approved !== true) {
    throw new IntakeError(422, 'Workspace bootstrap requires explicit approval.')
  }
  if (typeof input.setupCommand !== 'string') {
    throw new IntakeError(422, 'Setup command must be a non-empty string.')
  }
  const setupCommand = input.setupCommand.trim()
  if (!setupCommand) {
    throw new IntakeError(422, 'Setup command must not be empty.')
  }
  if (setupCommand.length > MAX_SETUP_CMD_CHARS) {
    throw new IntakeError(422, `Setup command exceeds ${MAX_SETUP_CMD_CHARS} characters.`)
  }
  if (CONTROL_CHAR_RE.test(setupCommand)) {
    throw new IntakeError(422, 'Setup command contains disallowed control characters.')
  }

  let testCommand: string | null = null
  if (input.testCommand !== undefined) {
    if (typeof input.testCommand !== 'string') {
      throw new IntakeError(422, 'Test command must be a string.')
    }
    const trimmedTest = input.testCommand.trim()
    if (trimmedTest.length > MAX_TEST_CMD_CHARS) {
      throw new IntakeError(422, `Test command exceeds ${MAX_TEST_CMD_CHARS} characters.`)
    }
    if (CONTROL_CHAR_RE.test(trimmedTest)) {
      throw new IntakeError(422, 'Test command contains disallowed control characters.')
    }
    testCommand = trimmedTest || null
  }

  const sandboxMode: WorkspaceSandboxMode = input.sandboxMode ?? 'seatbelt'
  if (sandboxMode !== 'seatbelt' && sandboxMode !== 'stripped_env') {
    throw new IntakeError(422, 'sandboxMode must be seatbelt or stripped_env.')
  }

  const safeProjectId = safeProjectSegment(input.projectId)
  const rootResolved = resolve(input.workspaceRoot)
  const clonePath = join(rootResolved, 'repos', safeProjectId)
  assertWithinRoot(clonePath, rootResolved, 'clone directory')
  if (!existsSync(clonePath) || !existsSync(join(clonePath, '.git'))) {
    throw new IntakeError(409, 'Repository must be cloned before bootstrapping.')
  }
  const cloneStat = lstatSync(clonePath)
  if (cloneStat.isSymbolicLink() || !cloneStat.isDirectory()) {
    throw new IntakeError(409, 'Repository clone path is not a regular directory.')
  }

  const envBaseDir = join(rootResolved, 'envs', safeProjectId, 'base')
  const venvPath = join(envBaseDir, '.venv')
  const cacheDir = join(envBaseDir, '.cache')
  assertWithinRoot(envBaseDir, rootResolved, 'base env directory')
  assertWithinRoot(venvPath, rootResolved, 'base venv path')
  assertWithinRoot(cacheDir, rootResolved, 'base cache directory')
  mkdirSync(envBaseDir, { recursive: true, mode: 0o700 })
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 })

  if (existsSync(venvPath)) {
    makeWritableRecursive(venvPath)
  }

  const existingRow = db
    .prepare('SELECT repo_full_name, test_cmd FROM project_workspaces WHERE project_id = ?')
    .get(input.projectId) as { repo_full_name: string | null; test_cmd: string | null } | undefined
  const repoFullName = input.repoFullName
    ? validateOwnerRepo(input.repoFullName)
    : (existingRow?.repo_full_name ?? null)
  const resolvedTestCmd = testCommand ?? existingRow?.test_cmd ?? null
  const startIso = new Date().toISOString()

  db.prepare(
    `INSERT INTO project_workspaces (
       project_id, repo_full_name, clone_path, status, approved_setup_cmd,
       test_cmd, base_env_path, base_env_readonly, sandbox_mode, last_error, updated_at
     ) VALUES (?, ?, ?, 'bootstrapping', ?, ?, ?, 0, ?, NULL, ?)
     ON CONFLICT(project_id) DO UPDATE SET
       repo_full_name = COALESCE(excluded.repo_full_name, project_workspaces.repo_full_name),
       clone_path = excluded.clone_path,
       status = 'bootstrapping',
       approved_setup_cmd = excluded.approved_setup_cmd,
       test_cmd = excluded.test_cmd,
       base_env_path = excluded.base_env_path,
       base_env_readonly = 0,
       sandbox_mode = excluded.sandbox_mode,
       last_error = NULL,
       updated_at = excluded.updated_at`,
  ).run(input.projectId, repoFullName, clonePath, setupCommand, resolvedTestCmd, venvPath, sandboxMode, startIso)

  const sandboxExec = sandboxMode === 'seatbelt' ? findSandboxExec() : null
  const logNotes: string[] = []
  let command = '/bin/sh'
  let args = ['-c', setupCommand]
  const extraEnv: Record<string, string | undefined> = {
    VIRTUAL_ENV: venvPath,
    UV_PROJECT_ENVIRONMENT: venvPath,
    XDG_CACHE_HOME: cacheDir,
    UV_CACHE_DIR: join(cacheDir, 'uv'),
    PIP_CACHE_DIR: join(cacheDir, 'pip'),
    npm_config_cache: join(cacheDir, 'npm'),
  }

  if (sandboxMode === 'seatbelt') {
    if (sandboxExec) {
      const profile = buildSeatbeltProfile(clonePath, envBaseDir)
      command = sandboxExec
      args = ['-p', profile, '/bin/sh', '-c', setupCommand]
      extraEnv.TMPDIR = '/tmp'
      logNotes.push('[sandbox: seatbelt]')
    } else {
      logNotes.push('[sandbox: sandbox-exec unavailable; fell back to stripped_env]')
    }
  } else {
    logNotes.push('[sandbox: stripped_env]')
  }

  const childEnv = buildSanitizedSubprocessEnv(process.env, extraEnv)
  const bootstrapStartedAt = Date.now()
  logInfo('workspace_bootstrap_started', {
    projectId: input.projectId,
    repo: repoFullName ?? undefined,
    sandboxMode,
  })
  const result = await runBoundedShellCommand({
    command,
    args,
    cwd: clonePath,
    env: childEnv,
    timeoutMs: BOOTSTRAP_TIMEOUT_MS,
  })

  const combinedLog = redactOutput(
    [...logNotes, result.output.trim()].filter((part) => part.length > 0).join('\n'),
  )
  const boundedLog =
    Buffer.byteLength(combinedLog, 'utf8') > MAX_LOG_BYTES
      ? `${Buffer.from(combinedLog, 'utf8').subarray(0, MAX_LOG_BYTES - 24).toString('utf8')}\n...[output truncated]`
      : combinedLog
  const endIso = new Date().toISOString()

  if (!result.timedOut && result.code === 0) {
    let readonlyFlag = 0
    let savedEnvPath: string | null = null
    if (existsSync(venvPath)) {
      makeReadOnlyRecursive(venvPath)
      readonlyFlag = 1
      savedEnvPath = venvPath
    }
    db.prepare(
      `UPDATE project_workspaces
          SET status = 'ready',
              base_env_path = ?,
              base_env_readonly = ?,
              last_error = NULL,
              last_log = ?,
              updated_at = ?
        WHERE project_id = ?`,
    ).run(savedEnvPath, readonlyFlag, boundedLog || null, endIso, input.projectId)
    logInfo('workspace_bootstrap_completed', {
      projectId: input.projectId,
      repo: repoFullName ?? undefined,
      durationMs: Math.max(0, Date.now() - bootstrapStartedAt),
      readonlyEnv: readonlyFlag === 1,
    })
  } else {
    const errorMessage = result.timedOut
      ? `Bootstrap command timed out after ${Math.round(BOOTSTRAP_TIMEOUT_MS / 1000)}s.`
      : `Bootstrap command failed (${result.code !== null ? `exit ${result.code}` : `signal ${result.signal ?? 'unknown'}`}).`
    db.prepare(
      `UPDATE project_workspaces
          SET status = 'failed',
              base_env_readonly = 0,
              last_error = ?,
              last_log = ?,
              updated_at = ?
        WHERE project_id = ?`,
    ).run(redactOutput(errorMessage), boundedLog || null, endIso, input.projectId)
    logError('workspace_bootstrap_failed', {
      projectId: input.projectId,
      repo: repoFullName ?? undefined,
      durationMs: Math.max(0, Date.now() - bootstrapStartedAt),
      exitCode: result.code ?? undefined,
      signal: result.signal ?? undefined,
      timedOut: result.timedOut,
      error: redactOutput(errorMessage),
    })
  }

  return getWorkspaceState(db, input.projectId, repoFullName, input.workspaceRoot)
}

export function resolveManagedProjectWorkspace(
  db: DatabaseSync,
  projectId: string,
  workspaceRoot: string,
): ManagedProjectWorkspace | undefined {
  ensureProjectWorkspacesTable(db)
  const row = db
    .prepare(
      `SELECT clone_path, base_env_path, conventions_summary
         FROM project_workspaces
        WHERE project_id = ?`,
    )
    .get(projectId) as
    | {
        clone_path: string | null
        base_env_path: string | null
        conventions_summary: string | null
      }
    | undefined

  if (!row || !row.clone_path) return undefined
  const rootResolved = resolve(workspaceRoot)
  const clonePath = resolve(row.clone_path)
  if (!isWithinRoot(clonePath, rootResolved, false)) return undefined
  if (!existsSync(clonePath) || !existsSync(join(clonePath, '.git'))) return undefined
  try {
    const stat = lstatSync(clonePath)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return undefined
  } catch {
    return undefined
  }

  let validBaseEnvPath: string | undefined
  if (row.base_env_path) {
    const resolvedEnv = resolve(row.base_env_path)
    if (isWithinRoot(resolvedEnv, rootResolved, false) && existsSync(resolvedEnv)) {
      try {
        const envStat = lstatSync(resolvedEnv)
        if (!envStat.isSymbolicLink() && envStat.isDirectory()) {
          validBaseEnvPath = resolvedEnv
        }
      } catch {
        // Omit inaccessible baseEnvPath.
      }
    }
  }

  return {
    repoPath: clonePath,
    ...(validBaseEnvPath ? { baseEnvPath: validBaseEnvPath } : {}),
    ...(row.conventions_summary ? { conventionsSummary: row.conventions_summary } : {}),
  }
}
