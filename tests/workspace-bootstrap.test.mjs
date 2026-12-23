import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  bootstrapWorkspace,
  buildSanitizedSubprocessEnv,
  cloneAndInspectWorkspace,
  ensureProjectWorkspacesTable,
  getWorkspaceState,
  inspectRepoSetup,
  resolveManagedProjectWorkspace,
} from '../server/onboarding/workspace-bootstrap.ts'
import { prepareBobWorkspace } from '../server/runs/bob-workspace.ts'
import { createBobRunProvider } from '../server/runs/bob-run-provider.ts'

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => {
    // Ensure any read-only test .venv dirs are writable before cleanup.
    try {
      execFileSync('chmod', ['-R', 'u+w', dir], { stdio: 'ignore' })
    } catch {
      // Ignore chmod errors during cleanup.
    }
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function createMemoryDb(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  ensureProjectWorkspacesTable(db)
  return db
}

function createLocalBareRepo(t, files = {}) {
  const root = makeTempDir(t, 'wh-bare-test-')
  const bareDir = join(root, 'origin.git')
  const workDir = join(root, 'seed')
  mkdirSync(bareDir, { recursive: true })
  mkdirSync(workDir, { recursive: true })
  git(bareDir, ['init', '--bare', '-b', 'main'])
  git(workDir, ['init', '-b', 'main'])
  git(workDir, ['config', 'user.email', 'test@watchhouse.local'])
  git(workDir, ['config', 'user.name', 'Watchhouse Test'])

  const defaultFiles = {
    'README.md': '# Demo Repo\n\n## Setup\nRun tests locally.\n',
    ...files,
  }
  for (const [relPath, content] of Object.entries(defaultFiles)) {
    const full = join(workDir, relPath)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
  git(workDir, ['add', '.'])
  git(workDir, ['commit', '-m', 'seed'])
  git(workDir, ['remote', 'add', 'origin', bareDir])
  git(workDir, ['push', '-u', 'origin', 'main'])
  git(bareDir, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
  return { bareDir, workDir }
}

function resolveExcludeFile(worktreePath) {
  const raw = git(worktreePath, ['rev-parse', '--git-path', 'info/exclude'])
  return isAbsolute(raw) ? raw : resolve(worktreePath, raw)
}

test('buildSanitizedSubprocessEnv strips secrets and preserves safe baseline + extra', () => {
  const env = buildSanitizedSubprocessEnv(
    {
      PATH: '/usr/bin:/bin',
      HOME: '/Users/tester',
      USER: 'tester',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      TMPDIR: '/tmp',
      TERM: 'xterm-256color',
      SHELL: '/bin/zsh',
      VIRTUAL_ENV: '/opt/base/.venv',
      WATCHHOUSE_API_KEY: 'wh-secret',
      WATCHHOUSE_ADMIN: 'true',
      GITHUB_TOKEN: 'ghp_1234567890abcdef',
      GH_TOKEN: 'gho_1234567890abcdef',
      AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
      OPENAI_API_KEY: 'sk-openai-12345',
      ANTHROPIC_API_KEY: 'sk-ant-12345',
      GOOGLE_API_KEY: 'AIzaSyFakeKey123456',
      GEMINI_API_KEY: 'AIzaSyFakeGemini123',
      MY_CUSTOM_SECRET: 'nope',
      SERVICE_TOKEN: 'nope',
      DB_PASSWORD: 'nope',
      ADMIN_PASSWD: 'nope',
      CLOUD_CREDENTIAL: 'nope',
      THIRD_PARTY_API_KEY: 'nope',
      SSH_PRIVATE_KEY: 'nope',
      RANDOM_UNLISTED: 'omit-me',
    },
    {
      VIRTUAL_ENV: '/tmp/override/.venv',
      GIT_TERMINAL_PROMPT: '0',
      EXTRA_TOKEN: 'must-strip',
    },
  )

  assert.equal(env.PATH, '/usr/bin:/bin')
  assert.equal(env.HOME, '/Users/tester')
  assert.equal(env.USER, 'tester')
  assert.equal(env.LANG, 'en_US.UTF-8')
  assert.equal(env.LC_ALL, 'en_US.UTF-8')
  assert.equal(env.TMPDIR, '/tmp')
  assert.equal(env.TERM, 'xterm-256color')
  assert.equal(env.SHELL, '/bin/zsh')
  assert.equal(env.VIRTUAL_ENV, '/tmp/override/.venv')
  assert.equal(env.GIT_TERMINAL_PROMPT, '0')

  for (const forbidden of [
    'WATCHHOUSE_API_KEY',
    'WATCHHOUSE_ADMIN',
    'GITHUB_TOKEN',
    'GH_TOKEN',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GOOGLE_API_KEY',
    'GEMINI_API_KEY',
    'MY_CUSTOM_SECRET',
    'SERVICE_TOKEN',
    'DB_PASSWORD',
    'ADMIN_PASSWD',
    'CLOUD_CREDENTIAL',
    'THIRD_PARTY_API_KEY',
    'SSH_PRIVATE_KEY',
    'RANDOM_UNLISTED',
    'EXTRA_TOKEN',
  ]) {
    assert.equal(env[forbidden], undefined, `expected ${forbidden} to be stripped`)
  }
})

test('inspectRepoSetup detects Python uv/venv, Node npm/pnpm, and extracts bounded sanitized conventions', (t) => {
  const uvDir = makeTempDir(t, 'wh-stack-uv-')
  writeFileSync(join(uvDir, 'uv.lock'), 'version = 1\n', 'utf8')
  writeFileSync(join(uvDir, 'pyproject.toml'), '[project]\nname = "uvapp"\n', 'utf8')
  writeFileSync(
    join(uvDir, 'README.md'),
    [
      '# UV App',
      '',
      '## Setup',
      'Install with uv sync --frozen.',
      'Token example: ghp_supersecret1234567890',
      '',
      '## Testing',
      'Run pytest before opening a PR.',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(
    join(uvDir, 'CONTRIBUTING.md'),
    `# Contributing\n\n## Style Guidelines\n${'Use strict typing everywhere. '.repeat(120)}\n`,
    'utf8',
  )
  const uvInfo = inspectRepoSetup(uvDir)
  assert.equal(uvInfo.detectedStack, 'Python (uv)')
  assert.equal(uvInfo.proposedSetupCmd, 'uv sync --frozen')
  assert.equal(uvInfo.testCmd, 'uv run pytest')
  assert.ok(uvInfo.conventionsSummary)
  assert.ok(uvInfo.conventionsSummary.length <= 2000)
  assert.match(uvInfo.conventionsSummary, /# UV App/)
  assert.match(uvInfo.conventionsSummary, /## Setup/)
  assert.doesNotMatch(uvInfo.conventionsSummary, /ghp_supersecret/)
  assert.match(uvInfo.conventionsSummary, /\[redacted\]/)

  const pyVenvDir = makeTempDir(t, 'wh-stack-venv-')
  writeFileSync(join(pyVenvDir, 'requirements.txt'), 'pytest==8.0.0\n', 'utf8')
  writeFileSync(join(pyVenvDir, 'Makefile'), 'test:\n\tpytest\n', 'utf8')
  const pyVenvInfo = inspectRepoSetup(pyVenvDir)
  assert.equal(pyVenvInfo.detectedStack, 'Python (venv)')
  assert.equal(
    pyVenvInfo.proposedSetupCmd,
    'python3 -m venv "$VIRTUAL_ENV" && "$VIRTUAL_ENV/bin/pip" install -r requirements.txt',
  )
  assert.equal(pyVenvInfo.testCmd, 'make test')

  const npmDir = makeTempDir(t, 'wh-stack-npm-')
  writeFileSync(
    join(npmDir, 'package.json'),
    JSON.stringify({ name: 'npmapp', scripts: { test: 'node --test' } }),
    'utf8',
  )
  const npmInfo = inspectRepoSetup(npmDir)
  assert.equal(npmInfo.detectedStack, 'Node (npm)')
  assert.equal(npmInfo.proposedSetupCmd, 'npm install --ignore-scripts')
  assert.equal(npmInfo.testCmd, 'npm test')

  writeFileSync(join(npmDir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3 }), 'utf8')
  const npmLockedInfo = inspectRepoSetup(npmDir)
  assert.equal(npmLockedInfo.detectedStack, 'Node (npm)')
  assert.equal(npmLockedInfo.proposedSetupCmd, 'npm ci --ignore-scripts')

  const pnpmDir = makeTempDir(t, 'wh-stack-pnpm-')
  writeFileSync(join(pnpmDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8')
  writeFileSync(
    join(pnpmDir, 'package.json'),
    JSON.stringify({
      name: 'pnpmapp',
      scripts: { test: 'echo "Error: no test specified" && exit 1' },
    }),
    'utf8',
  )
  const pnpmInfo = inspectRepoSetup(pnpmDir)
  assert.equal(pnpmInfo.detectedStack, 'Node (pnpm)')
  assert.equal(pnpmInfo.proposedSetupCmd, 'pnpm install --frozen-lockfile --ignore-scripts')
  assert.equal(pnpmInfo.testCmd, null)
})

test('cloneAndInspectWorkspace clones from bare repo, prevents secret leaks in git config, and tracks worktree count', (t) => {
  const db = createMemoryDb(t)
  const workspaceRoot = makeTempDir(t, 'wh-ws-root-')
  const { bareDir } = createLocalBareRepo(t, {
    'requirements.txt': 'requests==2.32.0\n',
    'README.md': '# Demo\n\n## Development\nUse the shared venv.\n',
    'CONTRIBUTING.md': '# Contributing\n\n## Conventions\nKeep diffs small.\n',
  })

  const initial = getWorkspaceState(db, 'proj-1', 'acme/demo', workspaceRoot)
  assert.equal(initial.status, 'not_cloned')
  assert.equal(initial.worktreeCount, 0)
  assert.equal(initial.baseEnvReadonly, false)
  assert.equal(initial.sandboxMode, 'seatbelt')

  assert.throws(
    () =>
      cloneAndInspectWorkspace(db, {
        projectId: 'proj-1',
        repoFullName: '../evil',
        workspaceRoot,
        remoteUrlOverride: bareDir,
      }),
    (err) => err.status === 422,
  )

  assert.throws(
    () =>
      cloneAndInspectWorkspace(db, {
        projectId: 'proj-1',
        repoFullName: 'acme/demo',
        workspaceRoot,
        remoteUrlOverride: 'ssh://git@example.com/acme/demo.git',
      }),
    (err) => err.status === 422,
  )

  const secretToken = 'ghp_FAKE_TEST_TOKEN_9876543210'
  const state = cloneAndInspectWorkspace(db, {
    projectId: 'proj-1',
    repoFullName: 'acme/demo',
    workspaceRoot,
    githubToken: secretToken,
    remoteUrlOverride: bareDir,
  })

  assert.equal(state.projectId, 'proj-1')
  assert.equal(state.repoFullName, 'acme/demo')
  assert.equal(state.status, 'cloned')
  assert.equal(state.detectedStack, 'Python (venv)')
  assert.ok(state.clonePath && existsSync(join(state.clonePath, '.git')))
  assert.match(state.conventionsSummary ?? '', /Use the shared venv/)

  const gitConfig = readFileSync(join(state.clonePath, '.git', 'config'), 'utf8')
  assert.doesNotMatch(gitConfig, new RegExp(secretToken))
  assert.doesNotMatch(gitConfig, /extraheader/i)
  assert.doesNotMatch(gitConfig, /AUTHORIZATION/i)

  const managed = resolveManagedProjectWorkspace(db, 'proj-1', workspaceRoot)
  assert.equal(managed?.repoPath, state.clonePath)
  assert.match(managed?.conventionsSummary ?? '', /Keep diffs small/)
  assert.equal(resolveManagedProjectWorkspace(db, 'missing', workspaceRoot), undefined)

  // Add a live worktree directory and verify count reflects it.
  mkdirSync(join(workspaceRoot, 'worktrees', 'proj-1', 'binding-a'), { recursive: true })
  const withWorktree = getWorkspaceState(db, 'proj-1', 'acme/demo', workspaceRoot)
  assert.equal(withWorktree.worktreeCount, 1)

  // Re-fetch preserves valid existing base env metadata.
  const baseEnvPath = join(workspaceRoot, 'envs', 'proj-1', 'base', '.venv')
  mkdirSync(baseEnvPath, { recursive: true })
  db.prepare(
    `UPDATE project_workspaces
        SET approved_setup_cmd = ?, base_env_path = ?, base_env_readonly = 1
      WHERE project_id = ?`,
  ).run('echo setup', baseEnvPath, 'proj-1')

  const refetched = cloneAndInspectWorkspace(db, {
    projectId: 'proj-1',
    repoFullName: 'acme/demo',
    workspaceRoot,
    remoteUrlOverride: bareDir,
  })
  assert.equal(refetched.status, 'cloned')
  assert.equal(refetched.approvedSetupCmd, 'echo setup')
  assert.equal(refetched.baseEnvPath, baseEnvPath)
  assert.equal(refetched.baseEnvReadonly, true)
})

test('bootstrapWorkspace enforces approval/validation, creates read-only .venv, sanitizes logs, and handles failures', async (t) => {
  const db = createMemoryDb(t)
  const workspaceRoot = makeTempDir(t, 'wh-boot-root-')
  const { bareDir } = createLocalBareRepo(t, {
    'requirements.txt': 'pytest==8.0.0\n',
  })

  await assert.rejects(
    () =>
      bootstrapWorkspace(db, {
        projectId: 'proj-boot',
        repoFullName: 'acme/boot',
        workspaceRoot,
        approved: false,
        setupCommand: 'echo ok',
      }),
    (err) => err.status === 422,
  )

  await assert.rejects(
    () =>
      bootstrapWorkspace(db, {
        projectId: 'proj-boot',
        repoFullName: 'acme/boot',
        workspaceRoot,
        approved: true,
        setupCommand: 'echo ok\x00evil',
      }),
    (err) => err.status === 422,
  )

  await assert.rejects(
    () =>
      bootstrapWorkspace(db, {
        projectId: 'proj-boot',
        repoFullName: 'acme/boot',
        workspaceRoot,
        approved: true,
        setupCommand: 'a'.repeat(1001),
      }),
    (err) => err.status === 422,
  )

  await assert.rejects(
    () =>
      bootstrapWorkspace(db, {
        projectId: 'proj-boot',
        repoFullName: 'acme/boot',
        workspaceRoot,
        approved: true,
        setupCommand: 'echo before-clone',
      }),
    (err) => err.status === 409,
  )

  cloneAndInspectWorkspace(db, {
    projectId: 'proj-boot',
    repoFullName: 'acme/boot',
    workspaceRoot,
    remoteUrlOverride: bareDir,
  })

  const prevWh = process.env.WATCHHOUSE_TEST_SECRET
  const prevGh = process.env.GITHUB_TOKEN
  process.env.WATCHHOUSE_TEST_SECRET = 'super-watchhouse-secret'
  process.env.GITHUB_TOKEN = 'ghp_1111222233334444'
  t.after(() => {
    if (prevWh === undefined) delete process.env.WATCHHOUSE_TEST_SECRET
    else process.env.WATCHHOUSE_TEST_SECRET = prevWh
    if (prevGh === undefined) delete process.env.GITHUB_TOKEN
    else process.env.GITHUB_TOKEN = prevGh
  })

  const setupCmd =
    'mkdir -p "$VIRTUAL_ENV/bin" && echo "#!/bin/sh" > "$VIRTUAL_ENV/bin/python" && chmod +x "$VIRTUAL_ENV/bin/python" && echo "wh=${WATCHHOUSE_TEST_SECRET:-EMPTY} gh=${GITHUB_TOKEN:-EMPTY} leak=sk-testsecret9999"'

  const ready = await bootstrapWorkspace(db, {
    projectId: 'proj-boot',
    repoFullName: 'acme/boot',
    workspaceRoot,
    approved: true,
    setupCommand: setupCmd,
    testCommand: 'pytest -q',
    sandboxMode: 'stripped_env',
  })

  assert.equal(ready.status, 'ready')
  assert.equal(ready.baseEnvReadonly, true)
  assert.ok(ready.baseEnvPath && existsSync(join(ready.baseEnvPath, 'bin', 'python')))
  assert.equal(ready.testCmd, 'pytest -q')
  assert.equal(ready.lastError, null)
  assert.match(ready.lastLog ?? '', /wh=EMPTY gh=EMPTY/)
  assert.doesNotMatch(ready.lastLog ?? '', /sk-testsecret9999/)
  assert.match(ready.lastLog ?? '', /\[redacted\]/)

  // Verify the shared base .venv is read-only (cannot write new files inside it).
  // Skip root user check since root bypasses DAC permissions.
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    assert.throws(
      () => writeFileSync(join(ready.baseEnvPath, 'should-fail.txt'), 'nope', 'utf8'),
      (err) => err.code === 'EACCES' || err.code === 'EPERM',
    )
  }

  // Re-bootstrapping unlocks the prior read-only .venv and succeeds again.
  const rebooted = await bootstrapWorkspace(db, {
    projectId: 'proj-boot',
    repoFullName: 'acme/boot',
    workspaceRoot,
    approved: true,
    setupCommand: 'mkdir -p "$VIRTUAL_ENV/bin" && echo ok > "$VIRTUAL_ENV/marker.txt"',
    sandboxMode: 'stripped_env',
  })
  assert.equal(rebooted.status, 'ready')
  assert.equal(rebooted.baseEnvReadonly, true)
  assert.equal(readFileSync(join(rebooted.baseEnvPath, 'marker.txt'), 'utf8').trim(), 'ok')

  // Failure captures sanitized lastError/lastLog and marks failed.
  const failed = await bootstrapWorkspace(db, {
    projectId: 'proj-boot',
    repoFullName: 'acme/boot',
    workspaceRoot,
    approved: true,
    setupCommand: 'echo "oops ghp_failtoken1234567890" >&2 && exit 42',
    sandboxMode: 'stripped_env',
  })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.baseEnvReadonly, false)
  assert.match(failed.lastError ?? '', /exit 42/)
  assert.doesNotMatch(failed.lastLog ?? '', /ghp_failtoken1234567890/)
  assert.match(failed.lastLog ?? '', /\[redacted\]/)

  // Ensure read-only permission helper didn't affect clone dir writability.
  chmodSync(ready.clonePath, 0o755)
})

test('prepareBobWorkspace excludes .venv/, writes .bob/workspace-conventions.md, and documents shared base venv in AGENTS.md', (t) => {
  const workspaceRoot = makeTempDir(t, 'wh-bob-ws-root-')
  const repoDir = makeTempDir(t, 'wh-bob-repo-')
  git(repoDir, ['init', '-b', 'main'])
  git(repoDir, ['config', 'user.email', 'test@watchhouse.local'])
  git(repoDir, ['config', 'user.name', 'Watchhouse Test'])
  writeFileSync(join(repoDir, 'README.md'), '# Repo\n', 'utf8')
  git(repoDir, ['add', 'README.md'])
  git(repoDir, ['commit', '-m', 'init'])

  const baseVenvPath = join(workspaceRoot, 'envs', 'proj-1', 'base', '.venv')
  const prepared = prepareBobWorkspace({
    workspaceRoot,
    configuredWorkspace: repoDir,
    projectId: 'proj-1',
    bindingId: 'bind-1',
    pinnedRevision: 3,
    conventionsSummary: '## Setup\nRun npm test. Secret: sk-shouldredact12345',
    sharedBaseVenvPath: baseVenvPath,
  })

  assert.equal(prepared.mode, 'worktree')
  assert.ok(prepared.syncedFiles.includes('.bob/workspace-conventions.md'))

  const excludeContent = readFileSync(resolveExcludeFile(prepared.workspacePath), 'utf8')
  assert.ok(excludeContent.split(/\r?\n/).includes('.venv/'))

  const conventionsContent = readFileSync(
    join(prepared.workspacePath, '.bob', 'workspace-conventions.md'),
    'utf8',
  )
  assert.match(conventionsContent, /Run npm test\./)
  assert.doesNotMatch(conventionsContent, /sk-shouldredact12345/)
  assert.match(conventionsContent, /\[redacted\]/)

  const agentsContent = readFileSync(join(prepared.workspacePath, 'AGENTS.md'), 'utf8')
  assert.match(agentsContent, /\.bob\/workspace-conventions\.md/)
  assert.match(agentsContent, /read-only shared base virtual environment/i)
  assert.match(agentsContent, new RegExp(baseVenvPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
})

test('BobRunProvider uses resolveProjectWorkspace for managed worktrees and injects shared base venv into child env when worktree lacks .venv/bin', async (t) => {
  const db = createMemoryDb(t)
  const workspaceRoot = makeTempDir(t, 'wh-provider-ws-')
  const { bareDir } = createLocalBareRepo(t, {
    'requirements.txt': 'pytest==8.0.0\n',
    'README.md': '# Provider Repo\n\n## Testing\nRun pytest.\n',
  })

  cloneAndInspectWorkspace(db, {
    projectId: 'proj-prov',
    repoFullName: 'acme/prov',
    workspaceRoot,
    remoteUrlOverride: bareDir,
  })
  const boot = await bootstrapWorkspace(db, {
    projectId: 'proj-prov',
    repoFullName: 'acme/prov',
    workspaceRoot,
    approved: true,
    setupCommand: 'mkdir -p "$VIRTUAL_ENV/bin" && echo "#!/bin/sh" > "$VIRTUAL_ENV/bin/python" && chmod +x "$VIRTUAL_ENV/bin/python"',
    sandboxMode: 'stripped_env',
  })
  assert.equal(boot.status, 'ready')

  const calls = []
  const provider = createBobRunProvider({
    allowedAgentIds: ['bob-builder'],
    workspaceRoot,
    persistSessions: false,
    resolveProjectWorkspace: (projectId) =>
      resolveManagedProjectWorkspace(db, projectId, workspaceRoot),
    starter: (_cmd, _args, options) => {
      calls.push(options)
      return {
        kill: () => true,
        onExit: () => {},
        onStdout: () => {},
        onStderr: () => {},
      }
    },
  })

  await provider.submit({
    runId: 'run-1',
    assignmentId: 'assign-1',
    projectId: 'proj-prov',
    bindingId: 'bob-builder',
    pinnedRevision: 1,
    taskLabel: 'Check env',
    room: 'backend',
    isReviewTask: false,
    budgetCapUsd: 1,
    maxCostUsd: 1,
    idempotencyKey: 'idem-1',
  })

  assert.equal(calls.length, 1)
  const firstOpts = calls[0]
  assert.ok(firstOpts.cwd.startsWith(join(resolve(workspaceRoot), 'worktrees', 'proj-prov')))
  assert.equal(firstOpts.env?.VIRTUAL_ENV, boot.baseEnvPath)
  assert.ok(firstOpts.env?.PATH?.startsWith(`${join(boot.baseEnvPath, 'bin')}:`))
  assert.ok(existsSync(join(firstOpts.cwd, '.bob', 'workspace-conventions.md')))

  // When the agent creates a worktree-local .venv/bin, do not override with shared base venv.
  mkdirSync(join(firstOpts.cwd, '.venv', 'bin'), { recursive: true })
  await provider.submit({
    runId: 'run-2',
    assignmentId: 'assign-2',
    projectId: 'proj-prov',
    bindingId: 'bob-builder',
    pinnedRevision: 1,
    taskLabel: 'Check local venv',
    room: 'backend',
    isReviewTask: false,
    budgetCapUsd: 1,
    maxCostUsd: 1,
    idempotencyKey: 'idem-2',
  })

  assert.equal(calls.length, 2)
  assert.equal(calls[1].env, undefined)
})

test('bootstrapWorkspace redirects package manager caches and UV_PROJECT_ENVIRONMENT into base env dir', async (t) => {
  const db = createMemoryDb(t)
  const { bareDir } = createLocalBareRepo(t)
  const workspaceRoot = makeTempDir(t, 'wh-cache-ws-')

  await cloneAndInspectWorkspace(db, {
    projectId: 'proj-cache',
    repoFullName: 'acme/cache-demo',
    workspaceRoot,
    remoteUrlOverride: bareDir,
  })

  const boot = await bootstrapWorkspace(db, {
    projectId: 'proj-cache',
    repoFullName: 'acme/cache-demo',
    workspaceRoot,
    approved: true,
    setupCommand: [
      'mkdir -p "$UV_PROJECT_ENVIRONMENT/bin" "$UV_CACHE_DIR" "$PIP_CACHE_DIR" "$npm_config_cache" "$XDG_CACHE_HOME"',
      'echo ok > "$UV_CACHE_DIR/probe"',
      'echo ok > "$PIP_CACHE_DIR/probe"',
      'echo ok > "$npm_config_cache/probe"',
      'echo ok > "$XDG_CACHE_HOME/probe"',
      'printf "UV_PROJECT_ENVIRONMENT=%s\\nXDG_CACHE_HOME=%s\\nUV_CACHE_DIR=%s\\nPIP_CACHE_DIR=%s\\nnpm_config_cache=%s\\n" "$UV_PROJECT_ENVIRONMENT" "$XDG_CACHE_HOME" "$UV_CACHE_DIR" "$PIP_CACHE_DIR" "$npm_config_cache"',
    ].join(' && '),
    sandboxMode: 'stripped_env',
  })

  assert.equal(boot.status, 'ready', boot.lastLog ?? boot.lastError ?? '')
  assert.equal(boot.baseEnvReadonly, true)

  const expectedBaseDir = join(resolve(workspaceRoot), 'envs', 'proj-cache', 'base')
  const expectedCacheDir = join(expectedBaseDir, '.cache')
  const expectedVenvDir = join(expectedBaseDir, '.venv')

  assert.equal(boot.baseEnvPath, expectedVenvDir)
  assert.ok(boot.lastLog.includes(`UV_PROJECT_ENVIRONMENT=${expectedVenvDir}`))
  assert.ok(boot.lastLog.includes(`XDG_CACHE_HOME=${expectedCacheDir}`))
  assert.ok(boot.lastLog.includes(`UV_CACHE_DIR=${join(expectedCacheDir, 'uv')}`))
  assert.ok(boot.lastLog.includes(`PIP_CACHE_DIR=${join(expectedCacheDir, 'pip')}`))
  assert.ok(boot.lastLog.includes(`npm_config_cache=${join(expectedCacheDir, 'npm')}`))

  // Cache directory must remain writable even after base/.venv is locked read-only.
  const reWriteFile = join(expectedCacheDir, 'uv', 'rewrite-check')
  writeFileSync(reWriteFile, 'still-writable', 'utf8')
  assert.equal(readFileSync(reWriteFile, 'utf8'), 'still-writable')
})
