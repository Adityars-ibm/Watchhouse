import { createHash } from 'node:crypto'
import type { CheckStatus } from '../../contracts/delivery-v1.ts'

export type PublishCheckInput = {
  prId: string
  changeId: string
  checkName: 'dam/peer-review'
  status: CheckStatus
  headSha: string
  baseSha: string
  specDigest: string
  policyVersion: string
  summary: string
}

export type PublishCheckResult = {
  checkName: 'dam/peer-review'
  status: CheckStatus
  recordedAt: string
}

export type PublishPrCommentInput = {
  prId: string
  changeId: string
  body: string
  kind?: 'verdict' | 'room_reveal' | 'room_decision' | 'demo_feedback' | string
  tag?: string
}

export type PublishPrCommentResult = {
  commentId: string | null
  url: string | null
  recordedAt: string
}

export type QueueMergeInput = {
  prId: string
  changeId: string
  headSha: string
  baseSha: string
  specDigest: string
  policyVersion: string
  shadowComparisonMode: boolean
  mergeNow: boolean
}

export type QueueMergeResult = {
  queued: boolean
  shadowOnly: boolean
  mergedCommitSha: string | null
  recordedAt: string
}

export type ArchiveCommitInput = {
  changeId: string
  specDigest: string
  mergedShas: string[]
}

export type ArchiveCommitResult = {
  archiveCommitSha: string
  recordedAt: string
}

export type RollbackCommitInput = {
  changeId: string
  candidateSha: string
  specDigest: string
  reason: string
}

export type RollbackCommitResult = {
  rollbackCommitSha: string
  recordedAt: string
}

export type FetchCheckStatusResult = {
  headSha: string
  ciPassed: boolean
  state: 'passed' | 'failed' | 'pending' | 'unknown'
  summary: string
  checkCount: number
  recordedAt: string
}

export type FetchIssueStatusResult = {
  parentIssueId: string
  open: boolean
  state: 'open' | 'closed' | 'unknown'
  recordedAt: string
}

export type MaybePromise<T> = T | Promise<T>

export type DeliveryRepoAdapter = {
  publishCheck(input: PublishCheckInput): MaybePromise<PublishCheckResult>
  publishPrComment?(input: PublishPrCommentInput): MaybePromise<PublishPrCommentResult>
  fetchCheckStatus?(headSha: string): MaybePromise<FetchCheckStatusResult>
  fetchIssueStatus?(parentIssueId: string): MaybePromise<FetchIssueStatusResult>
  queueMerge(input: QueueMergeInput): MaybePromise<QueueMergeResult>
  archiveCommit(input: ArchiveCommitInput): MaybePromise<ArchiveCommitResult>
  rollbackCommit(input: RollbackCommitInput): MaybePromise<RollbackCommitResult>
}

export type DisposableRepoAdapter = DeliveryRepoAdapter & {
  getPublishedChecks(): PublishCheckInput[]
  getPublishedComments(): PublishPrCommentInput[]
  getQueuedMerges(): QueueMergeInput[]
  getArchiveCommits(): ArchiveCommitResult[]
  getRollbackCommits(): RollbackCommitResult[]
}

function deterministicSha(prefix: string, payload: string): string {
  return `${prefix}-${createHash('sha256').update(payload).digest('hex').slice(0, 10)}`
}

export function createDisposableRepoAdapter(
  clock: () => number = Date.now,
): DisposableRepoAdapter {
  const checks: PublishCheckInput[] = []
  const comments: PublishPrCommentInput[] = []
  const queued: QueueMergeInput[] = []
  const archives: ArchiveCommitResult[] = []
  const rollbacks: RollbackCommitResult[] = []

  return {
    publishCheck(input) {
      checks.push({ ...input })
      return {
        checkName: input.checkName,
        status: input.status,
        recordedAt: new Date(clock()).toISOString(),
      }
    },
    publishPrComment(input) {
      comments.push({ ...input })
      return {
        commentId: `disp-cmt-${comments.length}`,
        url: null,
        recordedAt: new Date(clock()).toISOString(),
      }
    },
    fetchIssueStatus(parentIssueId) {
      return {
        parentIssueId,
        open: true,
        state: 'open',
        recordedAt: new Date(clock()).toISOString(),
      }
    },
    queueMerge(input) {
      queued.push({ ...input })
      const recordedAt = new Date(clock()).toISOString()
      if (input.shadowComparisonMode) {
        return {
          queued: true,
          shadowOnly: true,
          mergedCommitSha: null,
          recordedAt,
        }
      }
      const mergedCommitSha = input.mergeNow
        ? deterministicSha('merge', `${input.changeId}:${input.prId}:${input.headSha}`)
        : null
      return {
        queued: true,
        shadowOnly: false,
        mergedCommitSha,
        recordedAt,
      }
    },
    archiveCommit(input) {
      const result: ArchiveCommitResult = {
        archiveCommitSha: deterministicSha(
          'archive',
          `${input.changeId}:${input.specDigest}:${input.mergedShas.join(',')}`,
        ),
        recordedAt: new Date(clock()).toISOString(),
      }
      archives.push(result)
      return result
    },
    rollbackCommit(input) {
      const result: RollbackCommitResult = {
        rollbackCommitSha: deterministicSha(
          'rollback',
          `${input.changeId}:${input.candidateSha}:${input.reason}`,
        ),
        recordedAt: new Date(clock()).toISOString(),
      }
      rollbacks.push(result)
      return result
    },
    getPublishedChecks() {
      return checks.map((c) => ({ ...c }))
    },
    getPublishedComments() {
      return comments.map((c) => ({ ...c }))
    },
    getQueuedMerges() {
      return queued.map((q) => ({ ...q }))
    },
    getArchiveCommits() {
      return archives.map((a) => ({ ...a }))
    },
    getRollbackCommits() {
      return rollbacks.map((r) => ({ ...r }))
    },
  }
}
