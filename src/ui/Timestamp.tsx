import { formatTimestamp, type FormatTimestampOptions } from './time.ts'

export { formatTimestamp, type FormattedTimestamp, type FormatTimestampOptions } from './time.ts'

export type TimestampProps = FormatTimestampOptions & {
  value: string | number | Date | null | undefined
  className?: string
}

export function Timestamp({
  value,
  timeZone = 'UTC',
  fallback = '—',
  className,
}: TimestampProps) {
  const formatted = formatTimestamp(value, { timeZone, fallback })
  const cls = className ? `wh-timestamp ${className}` : 'wh-timestamp'

  if (!formatted.valid) {
    return <span className={cls}>{formatted.label}</span>
  }

  return (
    <time dateTime={formatted.iso} title={formatted.iso} className={cls}>
      {formatted.label}
    </time>
  )
}
