import { createHash } from 'node:crypto'
import { safeText, type Finding, type Report } from '../../contracts/onboarding-v1.ts'

export class IntakeError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
export type Reader = ReturnType<typeof githubReader>
const repoName = /^[\w-]+\/[\w.-]+$/
const shaPattern = /^[a-f0-9]{40}$/
const usablePath = /^[\w.-]+(?:\/[\w.-]+)*$/
const unavailable = () =>
  new IntakeError(503, 'Repository unavailable. Check the read connection and try again.')
type RecordValue = Record<string, unknown>
function object(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable()
  return value as RecordValue
}

// Only configured owner/repo pairs can generate requests. Never follow provider URLs.
export function githubReader(names: string[], token: string, transport: typeof fetch = fetch) {
  const repositories = token
    ? [...new Set(names)]
        .filter((n) => repoName.test(n) && !n.endsWith('/..') && !n.endsWith('/.') && safeText(n))
        .slice(0, 100)
        .map((name) => ({ id: createHash('sha256').update(name).digest('hex'), name }))
    : []
  function connection(id: string) {
    const repo = repositories.find((r) => r.id === id)
    if (!repo) throw new IntakeError(403, 'Repository access denied.')
    const signal = AbortSignal.timeout(18000)
    async function read(path: string, limit = 128 * 1024): Promise<unknown> {
      try {
        const response = await transport('https://api.github.com/repos/' + repo!.name + path, {
          method: 'GET',
          redirect: 'error',
          headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
          signal,
        })
        if ([401, 403, 404].includes(response.status))
          throw new IntakeError(403, 'Repository access denied.')
        if (!response.ok || !response.body) throw unavailable()
        const reader = response.body.getReader()
        let size = 0
        const chunks: Uint8Array[] = []
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > limit) {
            await reader.cancel()
            throw unavailable()
          }
          chunks.push(value)
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch (err) {
        if (err instanceof IntakeError) throw err
        throw unavailable()
      }
    }
    async function identity() {
      const info = object(await read(''))
      if (
        !Number.isSafeInteger(info.id) ||
        typeof info.default_branch !== 'string' ||
        !info.default_branch ||
        info.default_branch === '..' ||
        info.default_branch === '.'
      )
        throw unavailable()
      return { repository: { id: String(info.id), name: repo!.name }, branch: info.default_branch }
    }
    return { read, identity }
  }
  async function scan(id: string): Promise<Report> {
    const { read, identity } = connection(id)
    const { repository, branch } = await identity()
    const revision = object(await read('/commits/' + encodeURIComponent(branch), 1024 * 1024)).sha
    if (typeof revision !== 'string' || !shaPattern.test(revision)) throw unavailable()
    const tree = object(await read('/git/trees/' + revision + '?recursive=1', 4 * 1024 * 1024))
    if (!Array.isArray(tree.tree)) throw unavailable()
    const findings: Finding[] = [],
      gaps: string[] = []
    const add = (category: Finding['category'], text: string, path = '') => {
      if (safeText(text) && safeText(path))
        findings.push({ id: 'f' + findings.length, category, text, path })
    }
    if (tree.truncated || tree.tree.length > 10000)
      gaps.push('Only part of the repository tree was available.')
    const files = new Map<string, RecordValue>()
    for (const entry of tree.tree.slice(0, 10000)) {
      const item = object(entry),
        p = item.path
      if (
        typeof p !== 'string' ||
        p.length > 180 ||
        !usablePath.test(p) ||
        !safeText(p) ||
        p.split('/').some((s) => s.startsWith('.') || s === 'node_modules') ||
        item.type !== 'blob' ||
        !['100644', '100755'].includes(String(item.mode))
      )
        continue
      files.set(p, item)
    }
    const paths = [...files.keys()]
    for (const folder of ['src', 'app', 'server', 'client', 'api', 'packages', 'tests', 'docs']) {
      if (paths.some((p) => p.startsWith(folder + '/')))
        add('Architecture', folder + ' directory', folder)
    }
    for (const p of [
      'pyproject.toml',
      'requirements.txt',
      'go.mod',
      'Cargo.toml',
      'pom.xml',
      'Gemfile',
      'package.json',
    ])
      if (files.has(p)) add('Architecture', 'Manifest found · ' + p, p)
    const specs = paths.filter((p) => /^openspec\/specs\/[\w-]+\/spec\.md$/.test(p))
    for (const p of specs.slice(0, 12)) {
      add('OpenSpec', 'Requirement set · ' + p.split('/')[2], p)
      add('Assumption', 'The current project implements ' + p.split('/')[2] + ' as specified.', p)
    }
    if (specs.length > 12) gaps.push('Only the first 12 specification sets are listed.')
    const features = paths.filter((p) => /^(src\/)?(features|pages|routes)\/[\w-]+[./]/.test(p))
    for (const p of features.slice(0, 6))
      add(
        'Features',
        'Possible feature · ' + p.split(/(?:features|pages|routes)\//)[1].split(/[./]/)[0],
        p,
      )
    if (files.has('README.md')) add('Features', 'Project documentation available', 'README.md')
    const pkg = files.get('package.json')
    if (pkg) {
      try {
        if (
          typeof pkg.size !== 'number' ||
          pkg.size > 64000 ||
          typeof pkg.sha !== 'string' ||
          !shaPattern.test(pkg.sha)
        )
          throw unavailable()
        const blob = object(await read('/git/blobs/' + pkg.sha))
        if (blob.encoding !== 'base64' || typeof blob.content !== 'string') throw unavailable()
        const data = object(JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8')))
        const deps = Object.keys({
          ...object(data.dependencies ?? {}),
          ...object(data.devDependencies ?? {}),
        }).filter((d) => /^(@[\w-]+\/)?[\w.-]{1,64}$/.test(d) && safeText(d))
        if (deps.length) add('Dependencies', deps.slice(0, 15).join(', '), 'package.json')
        if (deps.length > 15)
          gaps.push(
            'Showing 15 package names. Versions and transitive dependencies were not inspected.',
          )
        if (typeof object(data.scripts ?? {}).test === 'string') {
          add('Tests', 'npm test · not run', 'package.json')
          add('Assumption', 'The default test script covers the main application.', 'package.json')
        } else add('Risk', 'No default test script found in the root manifest.', 'package.json')
      } catch {
        gaps.push('Could not inspect the root package manifest.')
      }
    }
    if (!findings.some((f) => f.category === 'Assumption'))
      add('Assumption', 'The default branch represents the currently deployed application.')
    try {
      const issues = await read('/issues?state=open&per_page=10', 512 * 1024)
      if (!Array.isArray(issues)) throw unavailable()
      const count = issues.filter((i) => !object(i).pull_request).length
      const issueSummary =
        issues.length === 0
          ? 'No open issues sampled'
          : count === 0
            ? 'No open issues (sampled from ' +
              issues.length +
              (issues.length === 1 ? ' item)' : ' items)')
            : count === issues.length
              ? count + ' open ' + (count === 1 ? 'issue' : 'issues') + ' sampled'
              : count +
                ' open ' +
                (count === 1 ? 'issue' : 'issues') +
                ' (sampled from ' +
                issues.length +
                ' items)'
      add('Issues', issueSummary)
      if (issues.length === 10) gaps.push('Only the first page of issues was checked.')
    } catch {
      gaps.push('Open issues unavailable. Check issue read access.')
    }
    for (const category of [
      'Architecture',
      'Features',
      'Dependencies',
      'Tests',
      'OpenSpec',
      'Risk',
    ]) {
      if (!findings.some((f) => f.category === category))
        gaps.push(category + ' · insufficient evidence')
    }
    return { repository, revision, scannedAt: new Date().toISOString(), findings, gaps }
  }
  return {
    repositories,
    scan,
    async verify(id: string, report: Report) {
      const { identity, read } = connection(id)
      const { repository, branch } = await identity()
      const current = object(await read('/commits/' + encodeURIComponent(branch), 1024 * 1024)).sha
      if (repository.id !== report.repository.id || current !== report.revision)
        throw new IntakeError(409, 'Repository changed. Scan again.')
    },
  }
}
