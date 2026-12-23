import { spawn } from 'node:child_process'
import type { CheckStatus } from '../../contracts/delivery-v1.ts'
import { redactSecrets, sanitizeSummary } from '../runs/validation.ts'
import { logError, logWarn } from '../logger.ts'
import type {
  ArchiveCommitInput,
  ArchiveCommitResult,
  DeliveryRepoAdapter,
  FetchCheckStatusResult,
  FetchIssueStatusResult,
  PublishCheckInput,
  PublishCheckResult,
  PublishPrCommentInput,
  PublishPrCommentResult,
  QueueMergeInput,
  QueueMergeResult,
  RollbackCommitInput,
  RollbackCommitResult,
} from './adapter.ts'

export type GhRunOptions = {
  input?: string
  timeoutMs?: number
}

export type GhRunResult = {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut?: boolean
}

export type GhRunner = (
  args: string[],
  options?: GhRunOptions,
) => Promise<GhRunResult> | GhRunResult

export type GitHubDeliveryAdapterOptions = {
  repo: string
  runner?: GhRunner
  defaultTimeoutMs?: number
  clock?: () => number
}

export type CreateGitHubIssueInput = {
  repo: string
  title: string
  body: string
  runner?: GhRunner
  timeoutMs?: number
}

export type CreateGitHubIssueResult = {
  number: number
  url: string
  title: string
}

export type CreateGitHubPrInput = {
  repo: string
  title: string
  body: string
  head: string
  base: string
  runner?: GhRunner
  timeoutMs?: number
}

export type CreateGitHubPrResult = {
  number: number
  url: string
  headSha: string | null
  title: string
}

const DEFAULT_TIMEOUT_MS = 15_000
const MAX_TITLE_LENGTH = 240
const MAX_DESCRIPTION_LENGTH = 140
const MAX_BODY_LENGTH = 16_000

const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/
const SHA_OR_REF_RE = /^[A-Za-z0-9._-]+$/
const BRANCH_REF_RE = /^[A-Za-z0-9._/-]+$/
const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i
const PR_ID_RE = /^(?:#|pr-)?(\d+)$/i
const UNSAFE_BODY_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g

export function buildGhEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const token =
    baseEnv.WATCHHOUSE_MANAGER_GITHUB_TOKEN?.trim() ||
    baseEnv.WATCHHOUSE_IMPORT_TOKEN?.trim()
  if (token) {
    return {
      ...baseEnv,
      GH_TOKEN: token,
      GH_HOST: baseEnv.WATCHHOUSE_GITHUB_HOST?.trim() || 'github.com',
    }
  }
  return baseEnv
}

export function defaultGhRunner(args: string[], options?: GhRunOptions): Promise<GhRunResult> {
  const timeoutMs = resolveTimeoutMs(options?.timeoutMs)
  return new Promise((resolve) => {
    let settled = false
    let timedOut = false
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []

    const finish = (result: GhRunResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    const child = spawn('gh', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      env: buildGhEnv(),
    })

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGTERM')
      } catch {
        // ignore if process already exited
      }
      finish({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr:
          Buffer.concat(stderrChunks).toString('utf8') ||
          `gh command timed out after ${timeoutMs}ms`,
        exitCode: null,
        timedOut: true,
      })
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk)
    })

    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk)
    })

    child.on('error', (err) => {
      const errCode = (err as NodeJS.ErrnoException | undefined)?.code
      finish({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8') || err.message,
        exitCode: null,
        timedOut: timedOut || errCode === 'ETIMEDOUT',
      })
    })

    child.on('close', (code) => {
      finish({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        exitCode: typeof code === 'number' ? code : null,
        timedOut,
      })
    })

    if (options?.input !== undefined) {
      child.stdin.write(options.input)
    }
    child.stdin.end()
  })
}

function resolveTimeoutMs(timeoutMs?: number): number {
  if (timeoutMs === undefined) return DEFAULT_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Invalid GitHub CLI timeout: ${String(timeoutMs)}`)
  }
  return Math.trunc(timeoutMs)
}

export function validateGitHubRepo(repo: string): string {
  if (typeof repo !== 'string' || !REPO_RE.test(repo)) {
    throw new Error(`Invalid GitHub repository "${String(repo)}". Expected "owner/repo".`)
  }
  const [owner, name] = repo.split('/')
  if (
    !owner ||
    !name ||
    owner.startsWith('-') ||
    name.startsWith('-') ||
    owner === '.' ||
    name === '.' ||
    owner.includes('..') ||
    name.includes('..')
  ) {
    throw new Error(`Invalid GitHub repository "${repo}". Expected safe "owner/repo".`)
  }
  return repo
}

function validateCommitSha(sha: string, fieldName: string): string {
  if (
    typeof sha !== 'string' ||
    sha.length === 0 ||
    !SHA_OR_REF_RE.test(sha) ||
    sha.startsWith('-') ||
    sha === '.' ||
    sha.includes('..')
  ) {
    throw new Error(`Invalid ${fieldName} "${String(sha)}".`)
  }
  return sha
}

function validateBranchRef(ref: string, fieldName: string): string {
  if (
    typeof ref !== 'string' ||
    ref.length === 0 ||
    !BRANCH_REF_RE.test(ref) ||
    ref.startsWith('-') ||
    ref.startsWith('/') ||
    ref.endsWith('/') ||
    ref.includes('//') ||
    ref.includes('..')
  ) {
    throw new Error(`Invalid ${fieldName} branch "${String(ref)}".`)
  }
  return ref
}

function parsePrNumber(prId: string): number {
  if (typeof prId !== 'string') {
    throw new Error(`Invalid pull request identifier "${String(prId)}".`)
  }
  const match = PR_ID_RE.exec(prId)
  if (!match) {
    throw new Error(
      `Invalid pull request identifier "${prId}". Expected numeric string, "#<n>", or "pr-<n>".`,
    )
  }
  const num = Number(match[1])
  if (!Number.isSafeInteger(num) || num < 1) {
    throw new Error(`Invalid pull request number in "${prId}".`)
  }
  return num
}

function mapCheckStatusToGitHubState(status: CheckStatus): 'pending' | 'success' | 'failure' {
  switch (status) {
    case 'pending':
      return 'pending'
    case 'passed':
      return 'success'
    case 'failed':
      return 'failure'
  }
}

function sanitizeDescription(raw: string, fallback: string): string {
  const clean = sanitizeSummary(raw || fallback, MAX_DESCRIPTION_LENGTH)
  return clean.length > 0 ? clean : sanitizeSummary(fallback, MAX_DESCRIPTION_LENGTH)
}

function sanitizeTitle(raw: string, fallback?: string): string {
  const clean = sanitizeSummary(raw, MAX_TITLE_LENGTH)
  if (clean.length > 0) return clean
  if (fallback !== undefined) {
    return sanitizeSummary(fallback, MAX_TITLE_LENGTH)
  }
  throw new Error('GitHub title must be a non-empty string.')
}

export function sanitizeBody(raw: string): string {
  const normalized = redactSecrets(
    (typeof raw === 'string' ? raw : '')
      .replace(/\r\n/g, '\n')
      .replace(UNSAFE_BODY_CONTROL_RE, ''),
  ).trim()
  if (normalized.length > MAX_BODY_LENGTH) {
    return `${normalized.slice(0, MAX_BODY_LENGTH - 3)}...`
  }
  return normalized
}

function sanitizeReceiptField(raw: string, maxLen = 280): string {
  const clean = sanitizeSummary(raw, maxLen)
  return clean.length > 0 ? clean : 'unknown'
}

async function runGhCommand(
  runner: GhRunner,
  args: string[],
  timeoutMs: number,
  context: string,
): Promise<GhRunResult> {
  const res = await runner(args, { timeoutMs })
  if (res.timedOut) {
    logError('delivery_gh_timeout', { context, timeoutMs })
    throw new Error(`GitHub CLI timed out during ${context} after ${timeoutMs}ms.`)
  }
  if (res.exitCode !== 0) {
    const detail = sanitizeSummary(res.stderr || res.stdout || 'unknown error', 400)
    logWarn('delivery_gh_failed', {
      context,
      exitCode: res.exitCode ?? undefined,
      error: detail,
    })
    throw new Error(
      `GitHub CLI failed during ${context} (exit ${res.exitCode ?? 'null'}): ${detail}`,
    )
  }
  return res
}

function parseJsonObject(stdout: string, context: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new Error(`GitHub CLI returned invalid JSON during ${context}.`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`GitHub CLI returned unexpected JSON shape during ${context}.`)
  }
  return parsed as Record<string, unknown>
}

function extractIssueOrPrNumber(payload: Record<string, unknown>, context: string): number {
  const num = payload.number
  if (typeof num !== 'number' || !Number.isSafeInteger(num) || num < 1) {
    throw new Error(`GitHub CLI response missing valid issue/PR number during ${context}.`)
  }
  return num
}

function extractMergedShaFromOutput(stdout: string): string | null {
  const trimmed = stdout.trim()
  if (!trimmed) return null
  if (HEX_SHA_RE.test(trimmed)) {
    return trimmed
  }
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      const mergeCommit = parsed.mergeCommit as Record<string, unknown> | null | undefined
      if (mergeCommit && typeof mergeCommit.oid === 'string' && mergeCommit.oid.length > 0) {
        return mergeCommit.oid
      }
      if (typeof parsed.oid === 'string' && parsed.oid.length > 0) {
        return parsed.oid
      }
      if (typeof parsed.sha === 'string' && parsed.sha.length > 0) {
        return parsed.sha
      }
    } catch {
      return null
    }
  }
  return null
}

async function postCommitStatus(
  runner: GhRunner,
  repo: string,
  headSha: string,
  state: 'pending' | 'success' | 'failure',
  description: string,
  timeoutMs: number,
  context: string,
): Promise<void> {
  await runGhCommand(
    runner,
    [
      'api',
      '--method',
      'POST',
      `repos/${repo}/statuses/${headSha}`,
      '-f',
      `state=${state}`,
      '-f',
      'context=dam/peer-review',
      '-f',
      `description=${description}`,
    ],
    timeoutMs,
    context,
  )
}

export async function createGitHubIssue(
  input: CreateGitHubIssueInput,
): Promise<CreateGitHubIssueResult> {
  const repo = validateGitHubRepo(input.repo)
  const title = sanitizeTitle(input.title)
  const body = sanitizeBody(input.body)
  const runner = input.runner ?? defaultGhRunner
  const timeoutMs = resolveTimeoutMs(input.timeoutMs)

  const res = await runGhCommand(
    runner,
    [
      'api',
      '--method',
      'POST',
      `repos/${repo}/issues`,
      '-f',
      `title=${title}`,
      '-f',
      `body=${body}`,
    ],
    timeoutMs,
    'createGitHubIssue',
  )
  const payload = parseJsonObject(res.stdout, 'createGitHubIssue')
  const number = extractIssueOrPrNumber(payload, 'createGitHubIssue')
  const url =
    typeof payload.html_url === 'string'
      ? payload.html_url
      : typeof payload.url === 'string'
        ? payload.url
        : ''
  return { number, url, title }
}

export async function createGitHubPr(input: CreateGitHubPrInput): Promise<CreateGitHubPrResult> {
  const repo = validateGitHubRepo(input.repo)
  const title = sanitizeTitle(input.title)
  const body = sanitizeBody(input.body)
  const head = validateBranchRef(input.head, 'head')
  const base = validateBranchRef(input.base, 'base')
  const runner = input.runner ?? defaultGhRunner
  const timeoutMs = resolveTimeoutMs(input.timeoutMs)

  const res = await runGhCommand(
    runner,
    [
      'api',
      '--method',
      'POST',
      `repos/${repo}/pulls`,
      '-f',
      `title=${title}`,
      '-f',
      `body=${body}`,
      '-f',
      `head=${head}`,
      '-f',
      `base=${base}`,
    ],
    timeoutMs,
    'createGitHubPr',
  )
  const payload = parseJsonObject(res.stdout, 'createGitHubPr')
  const number = extractIssueOrPrNumber(payload, 'createGitHubPr')
  const url =
    typeof payload.html_url === 'string'
      ? payload.html_url
      : typeof payload.url === 'string'
        ? payload.url
        : ''
  const headObj = payload.head as Record<string, unknown> | null | undefined
  const headSha = headObj && typeof headObj.sha === 'string' ? headObj.sha : null
  return { number, url, headSha, title }
}

export function createGitHubDeliveryAdapter(
  options: GitHubDeliveryAdapterOptions,
): DeliveryRepoAdapter {
  const repo = validateGitHubRepo(options.repo)
  const runner = options.runner ?? defaultGhRunner
  const defaultTimeoutMs = resolveTimeoutMs(options.defaultTimeoutMs)
  const clock = options.clock ?? Date.now

  return {
    async publishCheck(input: PublishCheckInput): Promise<PublishCheckResult> {
      const headSha = validateCommitSha(input.headSha, 'headSha')
      const state = mapCheckStatusToGitHubState(input.status)
      const description = sanitizeDescription(
        input.summary,
        `${input.changeId} ${input.checkName}: ${input.status}`,
      )

      await postCommitStatus(
        runner,
        repo,
        headSha,
        state,
        description,
        defaultTimeoutMs,
        'publishCheck',
      )

      return {
        checkName: input.checkName,
        status: input.status,
        recordedAt: new Date(clock()).toISOString(),
      }
    },

    async publishPrComment(input: PublishPrCommentInput): Promise<PublishPrCommentResult> {
      const prNumber = parsePrNumber(input.prId)
      const body = sanitizeBody(input.body)
      if (!body) {
        throw new Error('GitHub PR comment body must be non-empty.')
      }

      // Intentionally post via issues/{n}/comments (COMMENT semantics) rather than
      // pulls/{n}/reviews APPROVE/REQUEST_CHANGES so shared tokens never fail with
      // GitHub's "422 Can not approve your own pull request".
      const res = await runGhCommand(
        runner,
        [
          'api',
          '--method',
          'POST',
          `repos/${repo}/issues/${prNumber}/comments`,
          '-f',
          `body=${body}`,
        ],
        defaultTimeoutMs,
        'publishPrComment',
      )

      let commentId: string | null = null
      let url: string | null = null
      const trimmed = res.stdout.trim()
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed) as Record<string, unknown>
          if (typeof parsed.id === 'number' && Number.isSafeInteger(parsed.id)) {
            commentId = String(parsed.id)
          } else if (typeof parsed.id === 'string' && parsed.id.trim().length > 0) {
            commentId = parsed.id.trim()
          }
          if (typeof parsed.html_url === 'string' && parsed.html_url.trim().length > 0) {
            url = parsed.html_url.trim()
          } else if (typeof parsed.url === 'string' && parsed.url.trim().length > 0) {
            url = parsed.url.trim()
          }
        } catch {
          // Ignore malformed optional metadata in gh response.
        }
      }

      return {
        commentId,
        url,
        recordedAt: new Date(clock()).toISOString(),
      }
    },

    async fetchCheckStatus(headShaInput: string): Promise<FetchCheckStatusResult> {
      const headSha = validateCommitSha(headShaInput, 'headSha')
      const recordedAt = new Date(clock()).toISOString()
      const res = await runGhCommand(
        runner,
        ['api', `repos/${repo}/commits/${headSha}/check-runs`],
        defaultTimeoutMs,
        'fetchCheckStatus',
      )
      const payload = parseJsonObject(res.stdout, 'fetchCheckStatus')
      const rawRuns = payload.check_runs
      if (!Array.isArray(rawRuns)) {
        return {
          headSha,
          ciPassed: false,
          state: 'unknown',
          summary: sanitizeSummary('GitHub check-runs response was missing check_runs array.', 240),
          checkCount: 0,
          recordedAt,
        }
      }

      const runs: Array<{ name: string; status: string; conclusion: string | null }> = []
      for (const item of rawRuns) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return {
            headSha,
            ciPassed: false,
            state: 'unknown',
            summary: sanitizeSummary('GitHub check-runs response contained invalid entry.', 240),
            checkCount: rawRuns.length,
            recordedAt,
          }
        }
        const entry = item as Record<string, unknown>
        const name = typeof entry.name === 'string' ? entry.name.trim() : ''
        // Exclude Watchhouse's own peer-review status/checks if ever surfaced as check-runs.
        if (name === 'dam/peer-review' || name.startsWith('dam/')) continue
        const status = typeof entry.status === 'string' ? entry.status.toLowerCase() : ''
        const conclusion =
          typeof entry.conclusion === 'string' ? entry.conclusion.toLowerCase() : null
        runs.push({ name: name || 'unnamed-check', status, conclusion })
      }

      if (runs.length === 0) {
        return {
          headSha,
          ciPassed: false,
          state: 'unknown',
          summary: sanitizeSummary('No CI check runs found for commit.', 240),
          checkCount: 0,
          recordedAt,
        }
      }

      const passingConclusions = new Set(['success', 'neutral', 'skipped'])
      const failedRuns = runs.filter(
        (r) =>
          r.status === 'completed' &&
          (r.conclusion === null || !passingConclusions.has(r.conclusion)),
      )
      if (failedRuns.length > 0) {
        const names = failedRuns.map((r) => `${r.name} (${r.conclusion ?? 'no conclusion'})`).join(', ')
        return {
          headSha,
          ciPassed: false,
          state: 'failed',
          summary: sanitizeSummary(
            `CI failed (${failedRuns.length}/${runs.length}): ${names}`,
            240,
          ),
          checkCount: runs.length,
          recordedAt,
        }
      }

      const pendingRuns = runs.filter((r) => r.status === 'queued' || r.status === 'in_progress')
      if (pendingRuns.length > 0) {
        const names = pendingRuns.map((r) => `${r.name} (${r.status})`).join(', ')
        return {
          headSha,
          ciPassed: false,
          state: 'pending',
          summary: sanitizeSummary(
            `CI pending (${pendingRuns.length}/${runs.length}): ${names}`,
            240,
          ),
          checkCount: runs.length,
          recordedAt,
        }
      }

      if (
        runs.every(
          (r) => r.status === 'completed' && r.conclusion !== null && passingConclusions.has(r.conclusion),
        )
      ) {
        return {
          headSha,
          ciPassed: true,
          state: 'passed',
          summary: sanitizeSummary(
            `CI passed (${runs.length}/${runs.length} checks completed successfully).`,
            240,
          ),
          checkCount: runs.length,
          recordedAt,
        }
      }

      return {
        headSha,
        ciPassed: false,
        state: 'unknown',
        summary: sanitizeSummary(`CI status could not be determined (${runs.length} checks).`, 240),
        checkCount: runs.length,
        recordedAt,
      }
    },

    async fetchIssueStatus(parentIssueId: string): Promise<FetchIssueStatusResult> {
      const issueNumber = parsePrNumber(parentIssueId)
      const recordedAt = new Date(clock()).toISOString()
      const res = await runGhCommand(
        runner,
        ['api', `repos/${repo}/issues/${issueNumber}`],
        defaultTimeoutMs,
        'fetchIssueStatus',
      )
      const payload = parseJsonObject(res.stdout, 'fetchIssueStatus')
      const rawState = typeof payload.state === 'string' ? payload.state.toLowerCase() : ''
      if (rawState === 'closed') {
        return { parentIssueId, open: false, state: 'closed', recordedAt }
      }
      if (rawState === 'open') {
        return { parentIssueId, open: true, state: 'open', recordedAt }
      }
      return { parentIssueId, open: true, state: 'unknown', recordedAt }
    },

    async queueMerge(input: QueueMergeInput): Promise<QueueMergeResult> {
      const headSha = validateCommitSha(input.headSha, 'headSha')
      const recordedAt = new Date(clock()).toISOString()

      if (input.shadowComparisonMode) {
        const state: 'pending' | 'success' = input.mergeNow ? 'success' : 'pending'
        const description = sanitizeDescription(
          `[shadow] ${input.changeId}: merge ${input.mergeNow ? 'eligible' : 'pending'} (not merged)`,
          '[shadow] dam/peer-review shadow verdict',
        )
        await postCommitStatus(
          runner,
          repo,
          headSha,
          state,
          description,
          defaultTimeoutMs,
          'queueMerge(shadow)',
        )
        return {
          queued: true,
          shadowOnly: true,
          mergedCommitSha: null,
          recordedAt,
        }
      }

      if (input.mergeNow) {
        const prNumber = parsePrNumber(input.prId)
        const mergeRes = await runGhCommand(
          runner,
          [
            'pr',
            'merge',
            String(prNumber),
            '--repo',
            repo,
            '--squash',
            '--match-head-commit',
            headSha,
          ],
          defaultTimeoutMs,
          'queueMerge',
        )

        let mergedCommitSha = extractMergedShaFromOutput(mergeRes.stdout)
        if (!mergedCommitSha) {
          const viewRes = await runGhCommand(
            runner,
            ['pr', 'view', String(prNumber), '--repo', repo, '--json', 'mergeCommit'],
            defaultTimeoutMs,
            'queueMerge(view)',
          )
          const payload = parseJsonObject(viewRes.stdout, 'queueMerge(view)')
          const mergeCommit = payload.mergeCommit as Record<string, unknown> | null | undefined
          const oid = mergeCommit && typeof mergeCommit.oid === 'string' ? mergeCommit.oid : ''
          if (!oid) {
            throw new Error(
              `GitHub PR #${prNumber} merge completed but mergeCommit.oid was missing.`,
            )
          }
          mergedCommitSha = oid
        }

        return {
          queued: true,
          shadowOnly: false,
          mergedCommitSha,
          recordedAt,
        }
      }

      return {
        queued: true,
        shadowOnly: false,
        mergedCommitSha: null,
        recordedAt,
      }
    },

    /**
     * Records a non-destructive archive receipt as a GitHub issue (`gh-archive-<number>`).
     * This adapter does not hold a local git working tree and intentionally never rewrites
     * or force-pushes the default branch; the returned receipt id links directly to the
     * immutable audit issue in the target repository.
     */
    async archiveCommit(input: ArchiveCommitInput): Promise<ArchiveCommitResult> {
      const changeId = sanitizeReceiptField(input.changeId, 160)
      const specDigest = sanitizeReceiptField(input.specDigest, 160)
      const mergedShas =
        input.mergedShas.length > 0
          ? input.mergedShas.map((sha) => sanitizeReceiptField(sha, 80)).join(', ')
          : 'none'
      const title = sanitizeTitle(`[Watchhouse Archive] ${changeId}`, '[Watchhouse Archive]')
      const body = sanitizeBody(
        [
          'Watchhouse archive receipt (non-destructive).',
          '',
          `- changeId: ${changeId}`,
          `- specDigest: ${specDigest}`,
          `- mergedShas: ${mergedShas}`,
        ].join('\n'),
      )

      const res = await runGhCommand(
        runner,
        [
          'api',
          '--method',
          'POST',
          `repos/${repo}/issues`,
          '-f',
          `title=${title}`,
          '-f',
          `body=${body}`,
        ],
        defaultTimeoutMs,
        'archiveCommit',
      )
      const payload = parseJsonObject(res.stdout, 'archiveCommit')
      const number = extractIssueOrPrNumber(payload, 'archiveCommit')

      return {
        archiveCommitSha: `gh-archive-${number}`,
        recordedAt: new Date(clock()).toISOString(),
      }
    },

    /**
     * Records a non-destructive rollback receipt as a GitHub issue (`gh-rollback-<number>`).
     * Because this adapter operates solely over the GitHub CLI without a checked-out repo,
     * it records the revert request and target SHA as an audit issue rather than force-pushing
     * or automatically reverting commits on the default branch.
     */
    async rollbackCommit(input: RollbackCommitInput): Promise<RollbackCommitResult> {
      const changeId = sanitizeReceiptField(input.changeId, 160)
      const candidateSha = sanitizeReceiptField(input.candidateSha, 120)
      const specDigest = sanitizeReceiptField(input.specDigest, 160)
      const reason = sanitizeReceiptField(input.reason, 400)
      const title = sanitizeTitle(`[Watchhouse Rollback] ${changeId}`, '[Watchhouse Rollback]')
      const body = sanitizeBody(
        [
          'Watchhouse rollback receipt (non-destructive).',
          '',
          `- changeId: ${changeId}`,
          `- candidateSha: ${candidateSha}`,
          `- specDigest: ${specDigest}`,
          `- reason: ${reason}`,
        ].join('\n'),
      )

      const res = await runGhCommand(
        runner,
        [
          'api',
          '--method',
          'POST',
          `repos/${repo}/issues`,
          '-f',
          `title=${title}`,
          '-f',
          `body=${body}`,
        ],
        defaultTimeoutMs,
        'rollbackCommit',
      )
      const payload = parseJsonObject(res.stdout, 'rollbackCommit')
      const number = extractIssueOrPrNumber(payload, 'rollbackCommit')

      return {
        rollbackCommitSha: `gh-rollback-${number}`,
        recordedAt: new Date(clock()).toISOString(),
      }
    },
  }
}
