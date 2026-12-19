import { spawnSync } from 'node:child_process'

const { DAM_SERVER, DAM_AGENT_ID, DAM_TIMEOUT_SECONDS = '120' } = process.env
const prompt = process.argv.slice(2).join(' ').trim()

function fail(message) {
  console.error(message)
  process.exit(1)
}

if (!prompt) fail('Usage: npm run dam:ask -- "Your question"')
if (!URL.canParse(DAM_SERVER) || new URL(DAM_SERVER).protocol !== 'https:')
  fail('Set DAM_SERVER to the HTTPS address of your DAM deployment.')
const url = new URL(DAM_SERVER)
if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
  fail('Use a DAM server base URL without credentials, path, query or fragment.')
const agentId = DAM_AGENT_ID?.trim() ?? ''
if (!agentId || agentId.startsWith('-') || /\s|[\x00-\x1f]/.test(agentId))
  fail('Set DAM_AGENT_ID in .env using dam agent list.')
const timeoutSeconds = Number(DAM_TIMEOUT_SECONDS)
if (!/^[1-9]\d*$/.test(DAM_TIMEOUT_SECONDS) || !Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 3600)
  fail('DAM_TIMEOUT_SECONDS must be a whole number between 1 and 3600.')

const result = spawnSync(
  'dam',
  ['run', agentId, '--server', DAM_SERVER, '--timeout', String(timeoutSeconds), '--prompt-file', '-'],
  { input: prompt, stdio: ['pipe', 'inherit', 'inherit'], timeout: (timeoutSeconds + 15) * 1000 },
)
if (result.error) fail(result.error.message)
if (result.signal) {
  console.error(`DAM CLI terminated by signal ${result.signal}.`)
  process.exitCode = 1
} else {
  process.exitCode = result.status ?? 1
}
