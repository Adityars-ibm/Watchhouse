export type FormattedTimestamp = {
  label: string
  iso: string
  timeZoneLabel: string
  valid: boolean
}

export type FormatTimestampOptions = {
  /** 'UTC' (default), 'local', or an IANA timezone name (e.g. 'America/New_York'). */
  timeZone?: string
  /** Shown when value is null, undefined, empty, or invalid. Defaults to '—'. */
  fallback?: string
}

function toValidDate(
  value: string | number | Date | null | undefined,
): Date | null {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    const d = new Date(value)
    return Number.isFinite(d.getTime()) ? d : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const ms = Date.parse(trimmed)
    if (!Number.isFinite(ms)) return null
    return new Date(ms)
  }
  return null
}

function formatUtcOffset(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset()
  if (offsetMinutes === 0) return 'UTC'
  const sign = offsetMinutes > 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  return `UTC${sign}${hh}:${mm}`
}

export function formatTimestamp(
  value: string | number | Date | null | undefined,
  options: FormatTimestampOptions = {},
): FormattedTimestamp {
  const fallback = options.fallback ?? '—'
  const date = toValidDate(value)
  if (!date) {
    return {
      label: fallback,
      iso: '',
      timeZoneLabel: '',
      valid: false,
    }
  }

  const iso = date.toISOString()
  const requestedZone = options.timeZone ?? 'UTC'

  try {
    if (requestedZone === 'local') {
      const formatter = new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
      const timeZoneLabel = formatUtcOffset(date)
      return {
        label: `${formatter.format(date)} ${timeZoneLabel}`,
        iso,
        timeZoneLabel,
        valid: true,
      }
    }

    const isUtc =
      requestedZone.toUpperCase() === 'UTC' || requestedZone === 'Etc/UTC'
    const formatter = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: isUtc ? 'UTC' : requestedZone,
      ...(isUtc ? {} : { timeZoneName: 'short' }),
    })

    if (isUtc) {
      return {
        label: `${formatter.format(date)} UTC`,
        iso,
        timeZoneLabel: 'UTC',
        valid: true,
      }
    }

    const parts = formatter.formatToParts(date)
    const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value ?? ''
    const timeZoneLabel = tzPart || requestedZone
    const formatted = formatter.format(date)
    const label = tzPart ? formatted : `${formatted} ${timeZoneLabel}`

    return {
      label,
      iso,
      timeZoneLabel,
      valid: true,
    }
  } catch {
    const utcFormatter = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    })
    return {
      label: `${utcFormatter.format(date)} UTC`,
      iso,
      timeZoneLabel: 'UTC',
      valid: true,
    }
  }
}
