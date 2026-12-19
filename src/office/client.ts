import type { OfficeSnapshot } from '../../contracts/office-v1.ts'
import { isOfficeSnapshot } from './projection.ts'

export type Receipt = { snapshot: OfficeSnapshot; receivedAtMs: number }
export type OfficeState =
  | { status: 'loading' | 'denied'; receipt: null }
  | { status: 'connected'; receipt: Receipt }
  | {
      status: 'disconnected' | 'invalid'
      receipt: Receipt | null
      retryAt: number
    }

type Options = {
  onChange: (state: OfficeState) => void
  fetchImpl?: typeof fetch
  now?: () => number
  timers?: Pick<Window, 'setTimeout' | 'clearTimeout'>
}

export function createOfficeClient({
  onChange,
  fetchImpl = fetch,
  now = Date.now,
  timers = globalThis,
}: Options) {
  let active = false,
    visible = false,
    epoch = 0,
    backoff = 10_000
  let receipt: Receipt | null = null
  let timer: number | undefined
  let pending: AbortController | undefined

  function cancel() {
    epoch++
    timers.clearTimeout(timer)
    pending?.abort()
    pending = undefined
  }

  function retry(status: 'disconnected' | 'invalid') {
    cancel()
    const delay = backoff
    backoff = Math.min(60_000, delay * 2)
    timer = timers.setTimeout(poll, delay)
    onChange({ status, receipt, retryAt: now() + delay })
  }

  async function poll() {
    if (!active || !visible || pending) return
    const started = now()
    const id = ++epoch
    pending = new AbortController()
    // Advance the epoch even when the transport ignores abort or JSON is still decoding.
    timer = timers.setTimeout(() => retry('disconnected'), 8000)
    let response
    try {
      response = await fetchImpl('/api/v1/office', {
        method: 'GET',
        cache: 'no-store',
        signal: pending.signal,
      })
    } catch {
      if (id === epoch) retry('disconnected')
      return
    }
    if (id !== epoch) return
    if (response.status === 401 || response.status === 403) {
      stop()
      onChange({ status: 'denied', receipt: null })
      return
    }
    if (response.status !== 200) return retry('disconnected')
    let snapshot: unknown
    try {
      snapshot = await response.json()
    } catch {
      if (id === epoch) retry('invalid')
      return
    }
    if (id !== epoch) return
    if (!isOfficeSnapshot(snapshot, 'dam')) return retry('invalid')
    timers.clearTimeout(timer)
    pending = undefined
    backoff = 10_000
    receipt = { snapshot, receivedAtMs: now() }
    timer = timers.setTimeout(
      poll,
      Math.max(0, started + 10_000 - receipt.receivedAtMs),
    )
    onChange({ status: 'connected', receipt })
  }

  function stop() {
    active = false
    cancel()
    receipt = null
  }
  function start(isVisible = true) {
    stop()
    active = true
    visible = isVisible
    backoff = 10_000
    onChange({ status: 'loading', receipt: null })
    if (visible) void poll()
  }
  function setVisible(value: boolean) {
    if (!active || visible === value) return
    visible = value
    if (visible) void poll()
    else cancel()
  }
  return { start, stop, setVisible }
}
