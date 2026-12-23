import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { promisify } from 'node:util'
import { check } from './plan.ts'

const MAX_DIAGNOSTIC_LENGTH = 300

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
}

function stripTempPath(value: string, cwd: string): string {
  const candidates = new Set([cwd])
  if (cwd.startsWith('/var/')) candidates.add('/private' + cwd)
  else if (cwd.startsWith('/private/var/')) candidates.add(cwd.slice('/private'.length))
  let out = value
  for (const dir of [...candidates].sort((a, b) => b.length - a.length)) {
    out = out.replaceAll(dir + '/', '').replaceAll(dir, '')
  }
  return out
}

export function formatSpecDiagnostic(err: unknown, cwd: string): string {
  if (!err || typeof err !== 'object') return ''
  const rec = err as { stderr?: unknown; stdout?: unknown }
  const streams = [rec.stderr, rec.stdout]
    .filter((v) => typeof v === 'string' || Buffer.isBuffer(v))
    .map((v) => stripTempPath(stripAnsi(String(v)), cwd))

  const diagnosticLines: string[] = []
  for (const stream of streams) {
    for (const rawLine of stream.split(/\r?\n/)) {
      const line = rawLine.replace(/[\u0000-\u001f\u007f]/g, '').trim()
      if (!line) continue
      if (/^next steps:/i.test(line)) break
      if (/^change '[^']+' has issues$/i.test(line)) continue
      diagnosticLines.push(line.replace(/^[✗⚠×!]\s*/, ''))
    }
  }
  const tagged = diagnosticLines.filter((line) => /\[(ERROR|WARNING)\]/i.test(line))
  const chosen = tagged.length > 0 ? tagged : diagnosticLines
  const summary = chosen.join('; ').replace(/\s+/g, ' ').trim()
  if (!summary) return ''
  return summary.length > MAX_DIAGNOSTIC_LENGTH
    ? summary.slice(0, MAX_DIAGNOSTIC_LENGTH - 1).trimEnd() + '…'
    : summary
}

// Only validated Markdown paths are staged here. Never execute proposed code.
export async function checkSpec(change: string, files: { path: string; content: string }[]) {
  check(/^goal-[a-z0-9-]+$/.test(change), 'Invalid change ID.')
  const cwd = await mkdtemp(join(tmpdir(), 'watchhouse-spec-'))
  try {
    await mkdir(join(cwd, 'openspec', 'specs'), { recursive: true })
    await writeFile(join(cwd, 'openspec', 'config.yaml'), 'schema: spec-driven\n')
    for (const file of files) {
      check(
        file.path.startsWith('openspec/changes/' + change + '/') &&
          file.path.endsWith('.md') &&
          file.path.split('/').every((p) => /^[\w-][\w.-]*$/.test(p)),
        'Invalid change file.',
      )
      const path = join(cwd, file.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, file.content, { flag: 'wx' })
    }
    await promisify(execFile)('openspec', ['validate', change, '--strict', '--no-interactive'], {
      cwd,
      timeout: 15000,
      maxBuffer: 65536,
      env: { PATH: process.env.PATH, HOME: cwd, OPENSPEC_TELEMETRY: '0' },
    })
  } catch (err) {
    const detail = formatSpecDiagnostic(err, cwd)
    check(
      false,
      detail
        ? 'Strict validation failed: ' + detail
        : 'Strict validation failed. Inspect the proposed change and OpenSpec installation.',
    )
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
