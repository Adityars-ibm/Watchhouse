import { sanitizeSummary } from './runs/validation.ts'

export type LogLevel = 'info' | 'warn' | 'error'

export type LogFields = Record<string, string | number | boolean | null | undefined>

export function formatLogError(err: unknown, maxLen = 280): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'unknown error')
  return sanitizeSummary(raw || 'unknown error', maxLen).replace(
    /\bwh-[0-9a-f]{16,}\b/gi,
    '[redacted]',
  )
}

function emitLog(
  level: LogLevel,
  event: string,
  fields?: LogFields,
  clock: () => number = Date.now,
): void {
  const payload: Record<string, unknown> = {
    ts: new Date(clock()).toISOString(),
    level,
    event,
  }
  if (fields) {
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) {
        payload[key] = typeof value === 'string' ? sanitizeSummary(value, 400) : value
      }
    }
  }
  const line = JSON.stringify(payload)
  if (level === 'error') {
    console.error(line)
  } else if (level === 'warn') {
    console.warn(line)
  } else {
    console.log(line)
  }
}

export function logInfo(
  event: string,
  fields?: LogFields,
  clock?: () => number,
): void {
  emitLog('info', event, fields, clock)
}

export function logWarn(
  event: string,
  fields?: LogFields,
  clock?: () => number,
): void {
  emitLog('warn', event, fields, clock)
}

export function logError(
  event: string,
  fields?: LogFields,
  clock?: () => number,
): void {
  emitLog('error', event, fields, clock)
}
