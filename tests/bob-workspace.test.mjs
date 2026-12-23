import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import {
  isSafeSkillSegment,
  prepareBobWorkspace,
  sanitizeWorkspaceSegment,
} from '../server/runs/bob-workspace.ts'
import { DEFAULT_BOB_AGENTS, createBobRunProvider } from '../server/runs/bob-run-provider.ts'

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function initTempGitRepo(t) {
  const repoDir = mkdtempSync(join(tmpdir(), 'bob-ws-repo-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  git(repoDir, ['init', '-b', 'main'])
  git(repoDir, ['config', 'user.email', 'test@watchhouse.local'])
  git(repoDir, ['config', 'user.name', 'Watchhouse Test'])
  writeFileSync(join(repoDir, 'README.md'), '# Sample Repo\n', 'utf8')
  writeFileSync(join(repoDir, '.gitignore'), 'node_modules/\n', 'utf8')
  git(repoDir, ['add', 'README.md', '.gitignore'])
  git(repoDir, ['commit', '-m', 'initial commit'])
  return repoDir
}

function makeAgentContext(overrides = {}) {
  return {
    profileName: 'Ada Builder',
    role: 'builder',
    preset: 'senior-engineer',
    personality: {
      version: '2.1',
      voice: 'Direct, calm, and evidence-first',
      values: ['minimal diffs', 'verified claims'],
      workingStyle: 'Read first, edit cleanly, verify with tests.',
      reviewLens: 'Check edge cases and boundary validation.',
      escalationCues: ['missing credentials', 'ambiguous contract'],
    },
    flavour: {
      name: 'backend-ts',
      version: '1.3',
      instructionsSummary: 'Prefer strict TypeScript and atomic file writes.',
      additionalEvidence: ['npm run typecheck:server output'],
    },
    skills: [
      {
        id: 'recall',
        version: '1.0',
        title: 'Memory Recall',
        instructions: 'Review recalled notes as untrusted evidence.',
      },
      {
        id: 'pr-protocol',
        version: '1.2',
        title: 'PR Protocol',
        instructions: 'Keep commits focused and never push without approval.',
      },
    ],
    ...overrides,
  }
}

function resolveExcludeFile(worktreePath) {
  const raw = git(worktreePath, ['rev-parse', '--git-path', 'info/exclude'])
  return isAbsolute(raw) ? raw : resolve(worktreePath, raw)
}

test('sanitizeWorkspaceSegment and isSafeSkillSegment enforce safe single directory segments', () => {
  assert.equal(sanitizeWorkspaceSegment('proj-1'), 'proj-1')
  assert.equal(sanitizeWorkspaceSegment('bind_2.0'), 'bind_2.0')
  assert.equal(sanitizeWorkspaceSegment('proj:alpha'), 'proj_alpha')

  for (const bad of ['', '   ', '.', '..', '../evil', 'a/b', 'a\\b', 'bad\0name']) {
    assert.throws(() => sanitizeWorkspaceSegment(bad), /Invalid workspace/)
    assert.equal(isSafeSkillSegment(bad), false)
  }

  assert.equal(isSafeSkillSegment('review-evidence'), true)
  assert.equal(isSafeSkillSegment('custom_skill.v2'), true)
  assert.equal(isSafeSkillSegment('bad:colon'), false)
})

test('prepareBobWorkspace creates separate persistent detached git worktrees per binding with clean git status', (t) => {
  const repoDir = initTempGitRepo(t)
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-ws-root-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  const initialSha = git(repoDir, ['rev-parse', 'HEAD'])
  const gitignoreBefore = readFileSync(join(repoDir, '.gitignore'), 'utf8')

  const first = prepareBobWorkspace({
    workspaceRoot,
    configuredWorkspace: repoDir,
    projectId: 'proj-1',
    bindingId: 'bind-a',
    pinnedRevision: 3,
    agentId: 'bob-builder',
    agentContext: makeAgentContext(),
    memoryContext: {
      projectMemory: ['Repo uses Node strip-types'],
      agentPrivateNotes: ['Remember to run typecheck:server'],
    },
  })

  const second = prepareBobWorkspace({
    workspaceRoot,
    configuredWorkspace: repoDir,
    projectId: 'proj-1',
    bindingId: 'bind-b',
    pinnedRevision: 3,
    agentId: 'bob-reviewer',
    agentContext: makeAgentContext({
      profileName: 'Grace Reviewer',
      role: 'reviewer',
      skills: [
        {
          id: 'review-evidence',
          version: '1.0',
          title: 'Review Evidence',
          instructions: 'Cite concrete file paths and test results.',
        },
      ],
    }),
    memoryContext: {
      projectMemory: ['Repo uses Node strip-types'],
      agentPrivateNotes: ['Focus on security boundaries'],
    },
  })

  assert.equal(first.isolated, true)
  assert.equal(first.mode, 'worktree')
  assert.equal(second.isolated, true)
  assert.equal(second.mode, 'worktree')
  assert.equal(first.workspacePath, join(workspaceRoot, 'worktrees', 'proj-1', 'bind-a'))
  assert.equal(second.workspacePath, join(workspaceRoot, 'worktrees', 'proj-1', 'bind-b'))
  assert.notEqual(first.workspacePath, second.workspacePath)
  assert.equal(first.headSha, initialSha)
  assert.equal(second.headSha, initialSha)

  // Both worktrees have completely clean git status and untouched .gitignore
  assert.equal(git(first.workspacePath, ['status', '--porcelain']), '')
  assert.equal(git(second.workspacePath, ['status', '--porcelain']), '')
  assert.equal(git(repoDir, ['status', '--porcelain']), '')
  assert.equal(readFileSync(join(repoDir, '.gitignore'), 'utf8'), gitignoreBefore)
  assert.equal(readFileSync(join(first.workspacePath, '.gitignore'), 'utf8'), gitignoreBefore)

  // info/exclude lists .bob/, IDENTITY.md, AGENTS.md once (idempotent)
  const excludePath = resolveExcludeFile(first.workspacePath)
  const excludeContent = readFileSync(excludePath, 'utf8')
  const excludeLines = excludeContent.split(/\r?\n/).filter(Boolean)
  assert.equal(excludeLines.filter((l) => l === '.bob/').length, 1)
  assert.equal(excludeLines.filter((l) => l === 'IDENTITY.md').length, 1)
  assert.equal(excludeLines.filter((l) => l === 'AGENTS.md').length, 1)

  // Governed files created with expected content
  const identityA = readFileSync(join(first.workspacePath, 'IDENTITY.md'), 'utf8')
  assert.match(identityA, /Ada Builder/)
  assert.match(identityA, /Personality \(v2\.1\)/)
  assert.match(identityA, /Direct, calm, and evidence-first/)
  assert.match(identityA, /backend-ts.*v1\.3/)
  assert.match(identityA, /missing credentials/)

  const agentsA = readFileSync(join(first.workspacePath, 'AGENTS.md'), 'utf8')
  assert.match(agentsA, /Pinned Revision:\*\* 3/)
  assert.match(agentsA, /unapproved external writes/i)
  assert.match(agentsA, /untrusted evidence/i)
  assert.match(agentsA, /`recall@1\.0`/)
  assert.match(agentsA, /`pr-protocol@1\.2`/)

  assert.equal(existsSync(join(first.workspacePath, '.bob', 'skills', 'recall', 'SKILL.md')), true)
  assert.equal(
    existsSync(join(first.workspacePath, '.bob', 'skills', 'pr-protocol', 'SKILL.md')),
    true,
  )
  assert.equal(
    existsSync(join(second.workspacePath, '.bob', 'skills', 'review-evidence', 'SKILL.md')),
    true,
  )
  assert.equal(existsSync(join(second.workspacePath, '.bob', 'skills', 'recall')), false)

  const recallA = readFileSync(
    join(first.workspacePath, '.bob', 'memory', 'watchhouse-recall.md'),
    'utf8',
  )
  assert.match(recallA, /untrusted evidence/i)
  assert.match(recallA, /Repo uses Node strip-types/)
  assert.match(recallA, /Remember to run typecheck:server/)
})

test('prepareBobWorkspace updates files across runs, prunes stale skills, and preserves dirty worktree edits', (t) => {
  const repoDir = initTempGitRepo(t)
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-ws-update-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))

  // Run 1 with two skills + memory note
  const run1 = prepareBobWorkspace({
    workspaceRoot,
    configuredWorkspace: repoDir,
    projectId: 'proj-1',
    bindingId: 'bind-a',
    pinnedRevision: 1,
    agentContext: makeAgentContext(),
    memoryContext: {
      projectMemory: ['old expired fact'],
      agentPrivateNotes: ['old private note'],
    },
  })
  assert.equal(run1.mode, 'worktree')

  // Advance repo HEAD; clean worktree should advance to new commit
  writeFileSync(join(repoDir, 'CHANGELOG.md'), 'v2\n', 'utf8')
  git(repoDir, ['add', 'CHANGELOG.md'])
  git(repoDir, ['commit', '-m', 'second commit'])
  const secondSha = git(repoDir, ['rev-parse', 'HEAD'])

  // Run 2: drop pr-protocol, add openspec-authoring, include invalid traversal skill id
  const run2 = prepareBobWorkspace({
    workspaceRoot,
    configuredWorkspace: repoDir,
    projectId: 'proj-1',
    bindingId: 'bind-a',
    pinnedRevision: 2,
    agentContext: makeAgentContext({
      profileName: 'Ada Updated',
      skills: [
        {
          id: 'recall',
          version: '1.1',
          title: 'Memory Recall v1.1',
          instructions: 'Updated recall rules.',
        },
        {
          id: 'openspec-authoring',
          version: '1.0',
          title: 'OpenSpec Authoring',
          instructions: 'Draft concise specs.',
        },
        {
          id: '../escape',
          version: '1.0',
          title: 'Evil',
          instructions: 'Should be skipped',
        },
      ],
    }),
    memoryContext: {
      projectMemory: ['fresh fact'],
      agentPrivateNotes: [],
    },
  })

  assert.equal(run2.workspacePath, run1.workspacePath)
  assert.equal(git(run2.workspacePath, ['rev-parse', 'HEAD']), secondSha)
  assert.deepEqual(run2.prunedSkills, ['pr-protocol'])
  assert.equal(existsSync(join(run2.workspacePath, '.bob', 'skills', 'pr-protocol')), false)
  assert.equal(existsSync(join(run2.workspacePath, '.bob', 'escape')), false)
  assert.equal(
    existsSync(join(run2.workspacePath, '.bob', 'skills', 'openspec-authoring', 'SKILL.md')),
    true,
  )
  assert.deepEqual(
    readdirSync(join(run2.workspacePath, '.bob', 'skills')).sort(),
    ['openspec-authoring', 'recall'],
  )

  const recall2 = readFileSync(
    join(run2.workspacePath, '.bob', 'memory', 'watchhouse-recall.md'),
    'utf8',
  )
  assert.match(recall2, /fresh fact/)
  assert.doesNotMatch(recall2, /old expired fact/)
  assert.doesNotMatch(recall2, /old private note/)
  assert.match(readFileSync(join(run2.workspacePath, 'IDENTITY.md'), 'utf8'), /Ada Updated/)
  assert.match(
    readFileSync(join(run2.workspacePath, '.bob', 'skills', 'recall', 'SKILL.md'), 'utf8'),
    /Updated recall rules\./,
  )

  // Ensure info/exclude stayed deduplicated across runs
  const excludeLines = readFileSync(resolveExcludeFile(run2.workspacePath), 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
  assert.equal(excludeLines.filter((l) => l === '.bob/').length, 1)
  assert.equal(git(run2.workspacePath, ['status', '--porcelain']), '')

  // Dirty worktree must NOT be wiped when repo HEAD moves again
  writeFileSync(join(run2.workspacePath, 'wip.txt'), 'uncommitted work\n', 'utf8')
  writeFileSync(join(repoDir, 'v3.txt'), 'v3\n', 'utf8')
  git(repoDir, ['add', 'v3.txt'])
  git(repoDir, ['commit', '-m', 'third commit'])

  // Run 3 without agentContext: minimal IDENTITY/AGENTS, stale skills pruned, dirty file preserved
  const run3 = prepareBobWorkspace({
    workspaceRoot,
    configuredWorkspace: repoDir,
    projectId: 'proj-1',
    bindingId: 'bind-a',
    pinnedRevision: 4,
    memoryContext: { projectMemory: [], agentPrivateNotes: [] },
  })
  assert.equal(git(run3.workspacePath, ['rev-parse', 'HEAD']), secondSha)
  assert.equal(readFileSync(join(run3.workspacePath, 'wip.txt'), 'utf8'), 'uncommitted work\n')
  assert.deepEqual(run3.prunedSkills.sort(), ['openspec-authoring', 'recall'])
  assert.deepEqual(readdirSync(join(run3.workspacePath, '.bob', 'skills')), [])
  assert.match(
    readFileSync(join(run3.workspacePath, 'IDENTITY.md'), 'utf8'),
    /No Watchhouse persona profile/,
  )
  assert.match(readFileSync(join(run3.workspacePath, 'AGENTS.md'), 'utf8'), /No skills pinned/)
})

test('prepareBobWorkspace never mutates a shared non-git folder (isolated: false)', (t) => {
  const sharedDir = mkdtempSync(join(tmpdir(), 'bob-ws-shared-'))
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-ws-root-'))
  t.after(() => {
    rmSync(sharedDir, { recursive: true, force: true })
    rmSync(workspaceRoot, { recursive: true, force: true })
  })
  writeFileSync(join(sharedDir, 'keep.txt'), 'original', 'utf8')

  const prepared = prepareBobWorkspace({
    workspaceRoot,
    configuredWorkspace: sharedDir,
    projectId: 'proj-1',
    bindingId: 'bind-a',
    pinnedRevision: 5,
    agentContext: makeAgentContext(),
    memoryContext: { projectMemory: ['fact'], agentPrivateNotes: ['note'] },
  })

  assert.equal(prepared.isolated, false)
  assert.equal(prepared.mode, 'shared_fallback')
  assert.equal(prepared.workspacePath, sharedDir)
  assert.deepEqual(prepared.syncedFiles, [])
  assert.deepEqual(readdirSync(sharedDir), ['keep.txt'])
  assert.equal(existsSync(join(sharedDir, '.bob')), false)
  assert.equal(existsSync(join(sharedDir, 'IDENTITY.md')), false)
  assert.equal(existsSync(join(sharedDir, 'AGENTS.md')), false)
})

test('prepareBobWorkspace redacts secrets in memory recall, identity, and skill files', (t) => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-ws-secrets-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))

  // Synthetic/dummy fixtures used solely to verify secret redaction (not real credentials).
  const fakeOpenAi = 'sk-1234567890abcdef1234'
  const fakeGh = 'ghp_ABCDEFGHIJKLMN123456'
  const fakeJwtHeader = ['eyJhbGci', 'OiJIUzI1NiJ9'].join('') // ggignore
  const fakeBearer = `Bearer ${fakeJwtHeader}.secret` // ggignore

  const prepared = prepareBobWorkspace({
    workspaceRoot,
    projectId: 'proj-sec',
    bindingId: 'bind-sec',
    pinnedRevision: 7,
    agentContext: makeAgentContext({
      personality: {
        version: '1.0',
        voice: `Never leak ${fakeOpenAi}`,
        values: ['security'],
        workingStyle: 'Safe',
        reviewLens: 'Thorough',
        escalationCues: [`Found ${fakeBearer}`],
      },
      skills: [
        {
          id: 'recall',
          version: '1.0',
          title: 'Recall',
          instructions: `Reject tokens like ${fakeGh}`,
        },
      ],
    }),
    memoryContext: {
      projectMemory: [`API key leaked: ${fakeOpenAi}`, `Header: ${fakeBearer}`],
      agentPrivateNotes: [`GitHub token: ${fakeGh}`],
    },
  })

  assert.equal(prepared.isolated, true)
  assert.equal(prepared.mode, 'persistent_dir')
  assert.equal(prepared.workspacePath, join(workspaceRoot, 'proj-sec', 'bind-sec'))

  const recall = readFileSync(
    join(prepared.workspacePath, '.bob', 'memory', 'watchhouse-recall.md'),
    'utf8',
  )
  const identity = readFileSync(join(prepared.workspacePath, 'IDENTITY.md'), 'utf8')
  const skill = readFileSync(
    join(prepared.workspacePath, '.bob', 'skills', 'recall', 'SKILL.md'),
    'utf8',
  )

  for (const content of [recall, identity, skill]) {
    assert.doesNotMatch(content, new RegExp(fakeOpenAi))
    assert.doesNotMatch(content, new RegExp(fakeGh))
    assert.doesNotMatch(content, new RegExp(fakeJwtHeader))
    assert.match(content, /\[redacted\]/)
  }
})

test('prepareBobWorkspace refuses to write through a planted .bob symlink', (t) => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-ws-sym-'))
  const outsideDir = mkdtempSync(join(tmpdir(), 'bob-ws-outside-'))
  t.after(() => {
    rmSync(workspaceRoot, { recursive: true, force: true })
    rmSync(outsideDir, { recursive: true, force: true })
  })

  const persistentDir = join(workspaceRoot, 'proj-1', 'bind-1')
  mkdirSync(persistentDir, { recursive: true })
  symlinkSync(outsideDir, join(persistentDir, '.bob'))

  assert.throws(
    () =>
      prepareBobWorkspace({
        workspaceRoot,
        projectId: 'proj-1',
        bindingId: 'bind-1',
        pinnedRevision: 1,
        memoryContext: { projectMemory: ['x'], agentPrivateNotes: [] },
      }),
    /not a regular directory/,
  )
  assert.deepEqual(readdirSync(outsideDir), [])
})

test('createBobRunProvider uses persistent git worktree and syncs agentContext without dirtying repo', async (t) => {
  const repoDir = initTempGitRepo(t)
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'bob-provider-wt-'))
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))

  let spawnCwd = null
  const exitCbs = []
  const provider = createBobRunProvider({
    allowedAgentIds: DEFAULT_BOB_AGENTS,
    workspaceRoot,
    projectWorkspaces: { 'proj-wt': repoDir },
    allowedWorkspaceRoots: [tmpdir()],
    starter: (_cmd, _args, opts) => {
      spawnCwd = opts.cwd
      return {
        kill: () => true,
        onExit: (cb) => exitCbs.push(cb),
        onStdout: () => {},
        onStderr: () => {},
      }
    },
  })

  await provider.submit({
    runId: 'run-wt-1',
    assignmentId: 'assign-wt-1',
    projectId: 'proj-wt',
    bindingId: 'bob-builder',
    damAgentId: 'bob-builder',
    taskLabel: 'Inspect worktree',
    room: 'backend',
    pinnedRevision: 9,
    leaseFencingToken: 1,
    idempotencyKey: 'idem-wt-1',
    memoryContext: {
      projectMemory: ['Use strict TS'],
      agentPrivateNotes: ['Keep diff minimal'],
    },
    agentContext: makeAgentContext(),
  })

  assert.equal(spawnCwd, join(workspaceRoot, 'worktrees', 'proj-wt', 'bob-builder'))
  assert.equal(existsSync(join(spawnCwd, 'IDENTITY.md')), true)
  assert.equal(existsSync(join(spawnCwd, 'AGENTS.md')), true)
  assert.equal(existsSync(join(spawnCwd, '.bob', 'skills', 'recall', 'SKILL.md')), true)
  assert.equal(existsSync(join(spawnCwd, '.bob', 'memory', 'watchhouse-recall.md')), true)
  assert.equal(git(spawnCwd, ['status', '--porcelain']), '')
  assert.equal(git(repoDir, ['status', '--porcelain']), '')

  // Worktree persists after subprocess exits
  for (const cb of exitCbs) cb(0, null)
  assert.equal(existsSync(spawnCwd), true)
})
