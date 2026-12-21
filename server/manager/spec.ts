import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { promisify } from 'node:util'
import { check } from './plan.ts'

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
  } catch {
    check(false, 'Strict validation failed. Inspect the proposed change and OpenSpec installation.')
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
