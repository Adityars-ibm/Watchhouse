import { checkSpec } from './spec.ts'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { check, shortenTitle } from './plan.ts'

function escapeJsonStringNewlines(raw: string): string {
  let out = ''
  let inStr = false
  let esc = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (esc) {
      out += ch
      esc = false
      continue
    }
    if (ch === '\\') {
      out += ch
      esc = true
      continue
    }
    if (ch === '"') {
      inStr = !inStr
      out += ch
      continue
    }
    if (inStr && ch === '\n') {
      out += '\\n'
      continue
    }
    if (inStr && ch === '\r') {
      out += '\\r'
      continue
    }
    out += ch
  }
  return out
}

export function parseFileProposalJson(
  raw: string,
): { files: Array<{ path: string; content: string }> } {
  const cleaned = raw
    .replace(/\r?\n\r?\n_\[Continuing response due to length limit\.\.\.\]_[\t ]*\r?\n\r?\n/g, '')
    .trim()
    .replace(/^```(?:json)?\s*\n/i, '')
    .replace(/\n```$/, '')
    .trim()
  let data: unknown
  try {
    data = JSON.parse(cleaned)
  } catch {
    try {
      data = JSON.parse(escapeJsonStringNewlines(cleaned))
    } catch {
      check(
        false,
        'Output is not valid JSON (expected {"files":[{"path":"...","content":"..."}]}).',
      )
    }
  }
  const filesRaw = (data as { files?: unknown } | null)?.files
  check(
    Array.isArray(filesRaw) && filesRaw.length > 0 && filesRaw.length <= 24,
    'Expected a bounded file proposal.',
  )
  const files = filesRaw.map((f: unknown) => {
    check(
      f &&
        typeof f === 'object' &&
        'path' in f &&
        'content' in f &&
        typeof f.path === 'string' &&
        f.path.trim().length > 0 &&
        typeof f.content === 'string' &&
        !f.content.includes('\0'),
      'Invalid proposed file.',
    )
    return { path: f.path, content: f.content }
  })
  return { files }
}

// Only regular UTF-8 files. No local checkout, hooks, symlinks or execution.
export function documents(raw: string, stage: 'spec' | 'implementation', change: string) {
  const data = parseFileProposalJson(raw)
  const seen = new Set<string>()
  const root = 'openspec/changes/' + change + '/'
  const files = data.files.map((f) => {
    const path = f.path
    check(
      path.length < 220 &&
        /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)+$/.test(path) &&
        !seen.has(path.toLowerCase()),
      'Duplicate or unsafe file.',
    )
    seen.add(path.toLowerCase())
    check(
      stage === 'spec'
        ? path.startsWith(root) && path.endsWith('.md')
        : /^(src|tests|docs)\//.test(path),
      'File outside the allowed scope.',
    )
    return { path, content: f.content, mode: '100644', type: 'blob' }
  }) as { path: string; content: string; mode: string; type: string }[]
  if (stage === 'spec')
    check(
      ['proposal.md', 'tasks.md', 'design.md'].every((p) =>
        files.some((f) => f.path === root + p && f.content.trim()),
      ) &&
        files.some(
          (f) =>
            f.path.startsWith(root + 'specs/') &&
            f.path.endsWith('/spec.md') &&
            f.content.includes('#### Scenario:'),
        ),
      'Incomplete OpenSpec package.',
    )
  return files
}
export type Target = {
  revision?: number
  implRevision?: number
  repo: string
  repositoryId: string
  change: string
  decision: string
  title: string
  summary: string
  goal?: string
  rationale?: string
  revisionDetails?: string
  ownerFeedback?: string
  researchFindings?: Array<{ stepId: string; summary: string }>
  roomPositions?: Array<{
    role: string
    stance: string
    summary: string
    proposedAction?: string | null
  }>
  actionItems?: Array<{ owner: string; summary: string; dueCondition?: string }>
  dissent?: string[]
  plannedSteps?: Array<{ id: string; action: string; instruction: string; check: string }>
}
export function formatIssueBody(t: Target): string {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
  const summary = (t.summary ?? '').trim() || t.title.trim()
  const sections = ['## Summary', '', summary]
  const goal = t.goal?.trim()
  const normGoal = goal ? norm(goal) : ''
  if (normGoal && normGoal !== norm(t.title) && !norm(summary).includes(normGoal)) {
    sections.push('', '## Goal', '', goal!)
  }
  const revisionDetails = t.revisionDetails?.trim()
  if (revisionDetails) {
    sections.push('', '## Details', '', revisionDetails)
  }
  const rationale = t.rationale?.trim()
  const normRationale = rationale ? norm(rationale) : ''
  if (
    normRationale &&
    normRationale !== norm(t.title) &&
    normRationale !== norm(summary) &&
    normRationale !== normGoal
  ) {
    sections.push('', '## Manager Plan Rationale', '', rationale!)
  }
  if (t.researchFindings?.length) {
    sections.push('', '## Research Findings')
    for (const item of t.researchFindings) {
      sections.push('', `### ${item.stepId}`, '', item.summary.trim())
    }
  }
  if (t.roomPositions?.length) {
    sections.push('', '## Planning Room Positions', '')
    for (const pos of t.roomPositions) {
      sections.push(`- **${pos.role}** (\`${pos.stance}\`): ${pos.summary.trim()}`)
      if (pos.proposedAction?.trim()) {
        sections.push(`  - Proposed action: ${pos.proposedAction.trim()}`)
      }
    }
  }
  if (t.actionItems?.length) {
    sections.push('', '## Action Items', '')
    for (const item of t.actionItems) {
      const due = item.dueCondition?.trim() ? ` (${item.dueCondition.trim()})` : ''
      sections.push(`- [ ] **${item.owner}**: ${item.summary.trim()}${due}`)
    }
  }
  if (t.dissent?.length) {
    sections.push('', '## Recorded Dissent', '')
    for (const item of t.dissent) {
      sections.push(`- ${item.trim()}`)
    }
  }
  if (t.plannedSteps?.length) {
    sections.push('', '## Planned Steps', '')
    for (const step of t.plannedSteps) {
      const checkNote = step.check?.trim() ? ` — _Check:_ ${step.check.trim()}` : ''
      sections.push(
        `- \`${step.id}\` (${step.action}): ${step.instruction.trim()}${checkNote}`,
      )
    }
  }
  const ownerFeedback = t.ownerFeedback?.trim()
  if (ownerFeedback) {
    sections.push('', '## Owner Feedback Addressed', '', ownerFeedback)
  }
  const change = t.change?.trim()
  if (change) {
    sections.push('', '## Scope', '', `Tracked under OpenSpec change \`${change}\`.`)
  }
  sections.push('', `<!-- watchhouse:${t.decision} -->`)
  return sections.join('\n')
}
export function formatCommitMessage(stage: 'spec' | 'implementation', parent: number): string {
  return stage === 'spec' ? `Add OpenSpec proposal for #${parent}` : `Implement #${parent}`
}
export function formatPrTitle(stage: 'spec' | 'implementation', title: string): string {
  const label = stage === 'spec' ? 'Spec: ' : 'Implementation: '
  return label + shortenTitle(title, 120 - label.length)
}
export function formatPrBody(
  t: Target,
  stage: 'spec' | 'implementation',
  parent: number,
  files: { path: string }[],
): string {
  const MAX_LISTED_FILES = 20
  const listed = files.slice(0, MAX_LISTED_FILES).map((f) => `- \`${f.path}\``)
  const remaining = files.length - listed.length
  if (remaining > 0) {
    listed.push(`- …and ${remaining} more file${remaining === 1 ? '' : 's'}`)
  }
  const fileLabel = `${files.length} file${files.length === 1 ? '' : 's'}`
  const description =
    stage === 'spec'
      ? `OpenSpec proposal draft covering the scope, design, and task breakdown for #${parent}.`
      : `Implementation draft addressing the approved OpenSpec proposal for #${parent}.`
  const checklist =
    stage === 'spec'
      ? [
          '- [ ] Proposal scope matches the parent issue and goal',
          '- [ ] Design and task breakdown are clear and testable',
          '- [ ] Spec scenarios cover acceptance and edge cases',
        ]
      : [
          '- [ ] Changes stay within the approved OpenSpec scope',
          '- [ ] Automated tests pass and cover the new behavior',
          '- [ ] No unintended edits or sensitive data introduced',
        ]
  const metadataLines = [
    `- Decision: \`${t.decision}\``,
    ...(t.change ? [`- Change: \`${t.change}\``] : []),
    ...(t.revision ? [`- Revision: \`r${t.revision}\``] : []),
  ]
  return [
    `Refs #${parent}`,
    '',
    description,
    '',
    `### Changed files (${fileLabel})`,
    '',
    ...listed,
    '',
    '### Review checklist',
    '',
    ...checklist,
    '',
    '<details>',
    '<summary>Watchhouse metadata</summary>',
    '',
    ...metadataLines,
    '',
    '</details>',
  ].join('\n')
}
export function githubWorkspace(db: DatabaseSync, repo: string, token: string, transport = fetch) {
  check(
    /^[\w-]+\/[\w.-]+$/.test(repo) && !repo.endsWith('/..') && token,
    'Configure the approved repository and scoped token.',
  )
  db.exec(
    'CREATE TABLE IF NOT EXISTS manager_writes(effect TEXT PRIMARY KEY,digest TEXT NOT NULL,receipt TEXT)',
  )
  db.exec(
    'CREATE TABLE IF NOT EXISTS manager_commit_authors(effect TEXT PRIMARY KEY,author TEXT NOT NULL)',
  )
  async function api(
    path: string,
    body?: unknown,
    guard?: () => void,
    method?: 'GET' | 'POST' | 'PATCH',
  ): Promise<any> {
    if (body) guard!()
    const res = await transport('https://api.github.com/' + path, {
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      redirect: 'error',
      method: method ?? (body ? 'POST' : 'GET'),
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12000),
    })
    check(
      res.ok,
      'GitHub request failed (' + res.status + '). Check access and reconcile before retry.',
    )
    return res.json()
  }
  const base = 'repos/' + repo
  async function identity(t: Target) {
    check(t.repo === repo, 'Repository outside configured scope.')
    const info = await api(base)
    check(
      String(info.id) === t.repositoryId &&
        info.full_name === repo &&
        typeof info.default_branch === 'string',
      'Repository changed.',
    )
    return info.default_branch as string
  }
  function fingerprint(path: string, body: object) {
    return createHash('sha256')
      .update(JSON.stringify([path, body]))
      .digest('hex')
  }
  // Reserve before I/O. Only identical, content-addressed objects can be replayed.
  async function write(
    key: string,
    path: string,
    body: object,
    guard: () => void,
    recover?: () => Promise<unknown>,
  ) {
    const digest = fingerprint(path, body)
    const prior = db.prepare('SELECT * FROM manager_writes WHERE effect=?').get(key)
    if (prior) {
      check(prior.digest === digest, 'Publication changed. Reconcile the existing attempt.')
      if (prior.receipt) return JSON.parse(String(prior.receipt))
      let found: unknown
      if (path === '/git/trees' || path === '/git/commits') {
        const res = await api(base + path, body, guard)
        check(
          typeof res?.sha === 'string' && res.sha.length > 0,
          'Uncertain GitHub operation. Check the remote before reconciliation.',
        )
        found = { sha: res.sha }
      } else {
        found = await recover?.()
      }
      check(found, 'Uncertain GitHub operation. Check the remote before reconciliation.')
      db.prepare('UPDATE manager_writes SET receipt=? WHERE effect=?').run(
        JSON.stringify(found),
        key,
      )
      return found
    }
    guard()
    db.prepare('INSERT INTO manager_writes VALUES(?,?,NULL)').run(key, digest)
    const result = await api(base + path, body, guard)
    const receipt = { number: result.number, sha: result.sha, ref: result.ref }
    db.prepare('UPDATE manager_writes SET receipt=? WHERE effect=?').run(
      JSON.stringify(receipt),
      key,
    )
    return receipt
  }
  async function issue(t: Target, guard: () => void) {
    await identity(t)
    const issueTitle = shortenTitle(t.title, 120)
    const originalTitle = t.title.trim()
    const body = formatIssueBody({
      ...t,
      title: issueTitle,
      goal: t.goal ?? (issueTitle !== originalTitle ? originalTitle : undefined),
    })
    const key = t.repositoryId + ':issue:' + t.decision
    const receipt = await write(key, '/issues', { title: issueTitle, body }, guard, async () => {
      const user = await api('user')
      const creatorFilter =
        typeof user.login === 'string' && user.login
          ? '&creator=' + encodeURIComponent(user.login)
          : ''
      const MAX_ISSUE_RECOVERY_PAGES = 10
      const found = []
      for (let page = 1; page <= MAX_ISSUE_RECOVERY_PAGES; page++) {
        const list = await api(
          base + '/issues?state=all&per_page=100' + creatorFilter + '&page=' + page,
        )
        found.push(
          ...list.filter(
            (x: { user: { id: number }; body: string; title: string; pull_request?: unknown }) =>
              !x.pull_request && x.user.id === user.id && x.body === body && x.title === issueTitle,
          ),
        )
        if (found.length > 1) return null
        if (list.length < 100) break
      }
      return found.length === 1 ? { number: found[0].number } : null
    })
    check(Number.isSafeInteger(receipt.number), 'Unverified GitHub issue.')
    return receipt.number as number
  }
  async function publish(
    t: Target,
    stage: 'spec' | 'implementation',
    raw: string,
    parent: number,
    guard: () => void,
    expectedBase?: string,
  ) {
    const files = documents(raw, stage, t.change)
    if (stage === 'spec') await checkSpec(t.change, files)
    const branch = await identity(t)
    const head = await api(base + '/commits/' + encodeURIComponent(branch))
    check(!expectedBase || head.sha === expectedBase, 'Base changed. Review the new revision.')
    const label =
      stage +
      (t.revision ? '-r' + t.revision : '') +
      (t.implRevision ? '-i' + t.implRevision : '')
    const prefix = t.repositoryId + ':' + t.change + ':' + label
    const name = 'watchhouse/' + t.change + '/' + label
    const tree = await write(
      prefix + ':tree',
      '/git/trees',
      { base_tree: head.commit.tree.sha, tree: files },
      guard,
    )
    // GitHub defaults dates to the request time. Pin both identities before the first POST.
    const key = prefix + ':commit'
    const authorRow = () =>
      db.prepare('SELECT author FROM manager_commit_authors WHERE effect=?').get(key)
    const legacy = db.prepare('SELECT receipt FROM manager_writes WHERE effect=?').get(key)
    if (!authorRow() && !legacy?.receipt) {
      guard()
      const user = await api('user')
      check(user.login && Number.isSafeInteger(user.id), 'Missing GitHub identity.')
      const identity = {
        name: user.login,
        email: user.id + '+' + user.login + '@users.noreply.github.com',
        date: new Date().toISOString(),
      }
      db.prepare('INSERT OR IGNORE INTO manager_commit_authors VALUES(?,?)').run(
        key,
        JSON.stringify(identity),
      )
    }
    const saved = authorRow()
    const author = saved && JSON.parse(String(saved.author))
    const content = { message: formatCommitMessage(stage, parent), tree: tree.sha, parents: [head.sha] }
    const payload = { ...content, author, committer: author }
    // A pre-upgrade timeout could leave an unreachable commit without a pinned date.
    // Upgrade only its exact pending request, before any ref has been written.
    if (legacy && !legacy.receipt && saved) {
      db.prepare(
        'UPDATE manager_writes SET digest=? WHERE effect=? AND digest=? AND receipt IS NULL',
      ).run(fingerprint('/git/commits', payload), key, fingerprint('/git/commits', content))
    }
    const commit = await write(key, '/git/commits', payload, guard)
    const ref = 'refs/heads/' + name
    await write(prefix + ':ref', '/git/refs', { ref, sha: commit.sha }, guard, async () => {
      const current = await api(base + '/git/ref/heads/' + name)
      return current.object.sha === commit.sha ? { ref } : null
    })
    const body = formatPrBody(t, stage, parent, files)
    const pr = await write(
      prefix + ':pr',
      '/pulls',
      { head: name, base: branch, title: formatPrTitle(stage, t.title), body, draft: true },
      guard,
      async () => {
        const list = await api(
          base + '/pulls?state=all&head=' + encodeURIComponent(repo.split('/')[0] + ':' + name),
        )
        const found = list.filter(
          (x: { head: { sha: string }; body: string }) =>
            x.head.sha === commit.sha && x.body === body,
        )
        return found.length === 1 ? { number: found[0].number } : null
      },
    )
    check(Number.isSafeInteger(pr.number), 'Unverified GitHub PR.')
    return { number: pr.number as number, head: String(commit.sha), base: String(head.sha) }
  }
  async function merged(t: Target, number: number, head: string, baseSha: string) {
    const branch = await identity(t)
    const pr = await api(base + '/pulls/' + number)
    check(
      pr.base.ref === branch &&
        pr.base.sha === baseSha &&
        pr.head.sha === head &&
        pr.head.repo.full_name === repo &&
        pr.merged === true &&
        pr.merged_by?.type === 'User' &&
        /^[a-f0-9]{40}$/.test(pr.merge_commit_sha),
      'Waiting for verified human merge of this revision.',
    )
    return pr.merge_commit_sha as string
  }
  async function archive(t: Target, parent: number, implementation: string) {
    const branch = await identity(t)
    const issue = await api(base + '/issues/' + parent)
    check(
      issue.state === 'closed' &&
        !issue.pull_request &&
        issue.body?.includes('<!-- watchhouse:' + t.decision + ' -->'),
      'Close the matching parent issue after delivery.',
    )
    const head = await api(base + '/commits/' + encodeURIComponent(branch))
    const comparison = await api(base + '/compare/' + implementation + '...' + head.sha)
    check(
      ['identical', 'ahead'].includes(comparison.status),
      'The merged implementation is missing from the default branch.',
    )
    const tree = await api(base + '/git/trees/' + head.commit.tree.sha + '?recursive=1')
    check(tree.truncated === false && Array.isArray(tree.tree), 'Incomplete archive evidence.')
    const paths: string[] = tree.tree.map((e: { path: string }) => e.path)
    const roots = paths.filter(
      (p) =>
        p.startsWith('openspec/changes/archive/') && p.endsWith('-' + t.change + '/proposal.md'),
    )
    check(
      roots.length === 1 && !paths.some((p) => p.startsWith('openspec/changes/' + t.change + '/')),
      'Verify a single archived change on the default branch.',
    )
    const commits = await api(
      base + '/commits?sha=' + head.sha + '&per_page=1&path=' + encodeURIComponent(roots[0]),
    )
    check(/^[a-f0-9]{40}$/.test(commits[0]?.sha), 'Missing archive commit.')
    return commits[0].sha as string
  }
  async function updateIssue(
    t: Target,
    issueNumber: number,
    guard: () => void,
    revisionKey: string,
  ): Promise<number> {
    await identity(t)
    check(Number.isSafeInteger(issueNumber) && issueNumber > 0, 'Invalid issue number.')
    const existing = await api(base + '/issues/' + issueNumber)
    check(
      !existing.pull_request &&
        typeof existing.body === 'string' &&
        existing.body.includes('<!-- watchhouse:' + t.decision + ' -->'),
      'Issue does not match this Watchhouse decision.',
    )
    const issueTitle = shortenTitle(t.title, 120)
    const originalTitle = t.title.trim()
    const body = formatIssueBody({
      ...t,
      title: issueTitle,
      goal: t.goal ?? (issueTitle !== originalTitle ? originalTitle : undefined),
    })
    const payload = { title: issueTitle, body }
    const path = '/issues/' + issueNumber
    const digest = fingerprint(path, payload)
    const key = t.repositoryId + ':issue-update:' + t.decision + ':' + revisionKey
    const prior = db.prepare('SELECT * FROM manager_writes WHERE effect=?').get(key)
    if (prior) {
      check(prior.digest === digest, 'Issue update changed. Reconcile the existing attempt.')
      if (prior.receipt) return issueNumber
    } else {
      guard()
      db.prepare('INSERT INTO manager_writes VALUES(?,?,NULL)').run(key, digest)
    }
    await api(base + path, payload, guard, 'PATCH')
    db.prepare('UPDATE manager_writes SET receipt=? WHERE effect=?').run(
      JSON.stringify({ number: issueNumber }),
      key,
    )
    return issueNumber
  }
  async function replaceIssue(
    t: Target,
    oldIssueNumber: number,
    feedback: string,
    guard: () => void,
    revisionKey: string,
  ): Promise<number> {
    await identity(t)
    check(Number.isSafeInteger(oldIssueNumber) && oldIssueNumber > 0, 'Invalid issue number.')
    const existing = await api(base + '/issues/' + oldIssueNumber)
    check(
      !existing.pull_request &&
        typeof existing.body === 'string' &&
        existing.body.includes('<!-- watchhouse:' + t.decision + ' -->'),
      'Issue does not match this Watchhouse decision.',
    )
    const issueTitle = shortenTitle(t.title, 120)
    const originalTitle = t.title.trim()
    const body = formatIssueBody({
      ...t,
      title: issueTitle,
      goal: t.goal ?? (issueTitle !== originalTitle ? originalTitle : undefined),
    })
    const createKey = t.repositoryId + ':issue-replace:' + t.decision + ':' + revisionKey
    const receipt = await write(createKey, '/issues', { title: issueTitle, body }, guard, async () => {
      const user = await api('user')
      const creatorFilter =
        typeof user.login === 'string' && user.login
          ? '&creator=' + encodeURIComponent(user.login)
          : ''
      const list = await api(base + '/issues?state=all&per_page=100' + creatorFilter)
      const found = list.filter(
        (x: { user: { id: number }; body: string; title: string; pull_request?: unknown }) =>
          !x.pull_request && x.user.id === user.id && x.body === body && x.title === issueTitle,
      )
      return found.length === 1 ? { number: found[0].number } : null
    })
    check(Number.isSafeInteger(receipt.number), 'Unverified replacement GitHub issue.')
    const newNumber = receipt.number as number

    const closeKey = t.repositoryId + ':issue-close:' + t.decision + ':' + revisionKey
    const closePayload = { state: 'closed', state_reason: 'not_planned' }
    const closeDigest = fingerprint('/issues/' + oldIssueNumber, closePayload)
    const closePrior = db.prepare('SELECT * FROM manager_writes WHERE effect=?').get(closeKey)
    if (!closePrior?.receipt) {
      const commentLines = [`Superseded by #${newNumber}.`]
      if (feedback.trim()) {
        commentLines.push('', `Owner feedback: ${feedback.trim()}`)
      }
      await api(
        base + '/issues/' + oldIssueNumber + '/comments',
        { body: commentLines.join('\n') },
        guard,
        'POST',
      )
      if (!closePrior) {
        guard()
        db.prepare('INSERT INTO manager_writes VALUES(?,?,NULL)').run(closeKey, closeDigest)
      }
      await api(base + '/issues/' + oldIssueNumber, closePayload, guard, 'PATCH')
      db.prepare('UPDATE manager_writes SET receipt=? WHERE effect=?').run(
        JSON.stringify({ number: oldIssueNumber, supersededBy: newNumber }),
        closeKey,
      )
    }
    return newNumber
  }
  async function closePr(
    t: Target,
    prNumber: number,
    reason: string,
    guard: () => void,
    redoKey: string,
  ): Promise<{ closed: boolean; alreadyClosed: boolean }> {
    await identity(t)
    check(Number.isSafeInteger(prNumber) && prNumber > 0, 'Invalid PR number.')
    const existing = await api(base + '/pulls/' + prNumber)
    check(
      typeof existing.head?.ref === 'string' &&
        existing.head.ref.startsWith('watchhouse/' + t.change + '/'),
      'PR does not belong to this Watchhouse goal.',
    )
    if (existing.state !== 'open') {
      return { closed: false, alreadyClosed: true }
    }
    const closeKey = t.repositoryId + ':pr-close:' + t.change + ':' + prNumber + ':' + redoKey
    const closePayload = { state: 'closed' }
    const closeDigest = fingerprint('/pulls/' + prNumber, closePayload)
    const prior = db.prepare('SELECT * FROM manager_writes WHERE effect=?').get(closeKey)
    if (!prior?.receipt) {
      const commentLines = ['Closing this PR to redo it.']
      if (reason.trim()) {
        commentLines.push('', `Owner feedback: ${reason.trim()}`)
      }
      await api(
        base + '/issues/' + prNumber + '/comments',
        { body: commentLines.join('\n') },
        guard,
        'POST',
      )
      if (!prior) {
        guard()
        db.prepare('INSERT INTO manager_writes VALUES(?,?,NULL)').run(closeKey, closeDigest)
      }
      await api(base + '/pulls/' + prNumber, closePayload, guard, 'PATCH')
      db.prepare('UPDATE manager_writes SET receipt=? WHERE effect=?').run(
        JSON.stringify({ number: prNumber, closed: true }),
        closeKey,
      )
    }
    return { closed: true, alreadyClosed: false }
  }
  return { issue, publish, merged, archive, updateIssue, replaceIssue, closePr }
}
