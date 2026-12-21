import { spawn } from 'node:child_process'

const children = [
  spawn('npm', ['run', 'server:live'], { stdio: 'inherit', shell: process.platform === 'win32' }),
  spawn('npm', ['run', 'dev'], { stdio: 'inherit', shell: process.platform === 'win32' }),
]

let shuttingDown = false
function shutdown(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  for (const child of children) {
    if (!child.killed && child.exitCode === null) {
      child.kill('SIGTERM')
    }
  }
  setTimeout(() => process.exit(code), 250).unref()
}

for (const child of children) {
  child.on('exit', (code) => {
    if (!shuttingDown) {
      shutdown(code ?? 0)
    }
  })
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
