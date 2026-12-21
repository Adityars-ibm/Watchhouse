import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createGitHubDeliveryAdapter,
  createGitHubIssue,
  createGitHubPr,
  validateGitHubRepo,
} from '../server/delivery/github-adapter.ts'

test('validateGitHubRepo accepts owner/repo and rejects unsafe values', () => {
  assert.equal(validateGitHubRepo('Adityars-ibm/dummy-test-repo'), 'Adityars-ibm/dummy-test-repo')
  assert.throws(() => validateGitHubRepo('https://github.com/Adityars-ibm/dummy-test-repo'))
  assert.throws(() => validateGitHubRepo('--evil/repo'))
  assert.throws(() => validateGitHubRepo('owner/repo/extra'))
  assert.throws(() => validateGitHubRepo('owner/repo;rm -rf'))
})

test('createGitHubDeliveryAdapter handles publishCheck, shadow vs real merge, archive, rollback, and helpers', async () => {
  const calls = []
  const runner = async (args) => {
    await Promise.resolve()
    calls.push(args)
    if (args[0] === 'api' && args.some((a) => a.includes('/statuses/'))) {
      return { exitCode: 0, stdout: '{}', stderr: '' }
    }
    if (args[0] === 'pr' && args[1] === 'merge') {
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      return { exitCode: 0, stdout: JSON.stringify({ mergeCommit: { oid: 'deadbeef1234' } }), stderr: '' }
    }
    if (args[0] === 'api' && args.some((a) => a.endsWith('/issues'))) {
      return { exitCode: 0, stdout: JSON.stringify({ number: 7, html_url: 'https://github.com/Adityars-ibm/dummy-test-repo/issues/7' }), stderr: '' }
    }
    if (args[0] === 'api' && args.some((a) => a.endsWith('/pulls'))) {
      return { exitCode: 0, stdout: JSON.stringify({ number: 8, html_url: 'https://github.com/Adityars-ibm/dummy-test-repo/pull/8', head: { sha: 'abc1234' } }), stderr: '' }
    }
    return { exitCode: 0, stdout: '{}', stderr: '' }
  }

  const adapter = createGitHubDeliveryAdapter({
    repo: 'Adityars-ibm/dummy-test-repo',
    runner,
  })

  const chk = await adapter.publishCheck({
    prId: 'pr-8',
    changeId: 'chg-1',
    checkName: 'dam/peer-review',
    status: 'passed',
    headSha: 'abc1234',
    baseSha: 'base123',
    specDigest: 'sha256:s1',
    policyVersion: 'v1',
    summary: '2 distinct approvals verified',
  })
  assert.equal(chk.checkName, 'dam/peer-review')
  assert.equal(chk.status, 'passed')

  // Shadow mode never calls gh pr merge
  const shadow = await adapter.queueMerge({
    prId: 'pr-8',
    changeId: 'chg-1',
    headSha: 'abc1234',
    baseSha: 'base123',
    specDigest: 'sha256:s1',
    policyVersion: 'v1',
    shadowComparisonMode: true,
    mergeNow: true,
  })
  assert.equal(shadow.shadowOnly, true)
  assert.equal(shadow.mergedCommitSha, null)
  assert.ok(!calls.some((c) => c[0] === 'pr' && c[1] === 'merge'))

  // Real merge uses --match-head-commit
  const merged = await adapter.queueMerge({
    prId: 'pr-8',
    changeId: 'chg-1',
    headSha: 'abc1234',
    baseSha: 'base123',
    specDigest: 'sha256:s1',
    policyVersion: 'v1',
    shadowComparisonMode: false,
    mergeNow: true,
  })
  assert.equal(merged.shadowOnly, false)
  assert.equal(merged.mergedCommitSha, 'deadbeef1234')
  assert.ok(calls.some((c) => c[0] === 'pr' && c[1] === 'merge' && c.includes('--match-head-commit')))

  const arc = await adapter.archiveCommit({
    changeId: 'chg-1',
    specDigest: 'sha256:s1',
    mergedShas: ['deadbeef1234'],
  })
  assert.ok(arc.archiveCommitSha.includes('7'))

  const rb = await adapter.rollbackCommit({
    changeId: 'chg-1',
    candidateSha: 'deadbeef1234',
    specDigest: 'sha256:s1',
    reason: 'Smoke test rollback',
  })
  assert.ok(rb.rollbackCommitSha.includes('7'))

  const issue = await createGitHubIssue({
    repo: 'Adityars-ibm/dummy-test-repo',
    title: 'Test issue',
    body: 'Body',
    runner,
  })
  assert.equal(issue.number, 7)

  const pr = await createGitHubPr({
    repo: 'Adityars-ibm/dummy-test-repo',
    title: 'Test PR',
    body: 'Body',
    head: 'feat/test',
    base: 'main',
    runner,
  })
  assert.equal(pr.number, 8)
})
