const ACRONYMS: Readonly<Record<string, string>> = {
  ui: 'UI',
  qa: 'QA',
  api: 'API',
  cli: 'CLI',
  pr: 'PR',
  prs: 'PRs',
  db: 'DB',
  mcp: 'MCP',
  id: 'ID',
  ci: 'CI',
  url: 'URL',
}

/**
 * Truncate text cleanly at a word boundary without mid-word cuts.
 */
export function truncateWordBoundary(
  value: string,
  maxLength: number,
): { text: string; truncated: boolean } {
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (!normalized || maxLength <= 0 || normalized.length <= maxLength) {
    return { text: normalized, truncated: false }
  }
  const slice = normalized.slice(0, maxLength)
  const lastSpace = slice.lastIndexOf(' ')
  const cut = lastSpace >= Math.floor(maxLength * 0.45) ? lastSpace : maxLength
  const cleaned = normalized
    .slice(0, cut)
    .replace(/[\s,;:–—-]+$/g, '')
  return { text: `${cleaned}…`, truncated: true }
}

/**
 * Format a USD amount sensibly for operator UI ($0.10 or $0.0042 instead of $0.099092).
 */
export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount === 0) return '$0.00'
  const abs = Math.abs(amount)
  const maxDigits = abs < 0.01 ? 4 : 2
  const formatted = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDigits,
  }).format(amount)
  return formatted === '-$0.00' ? '$0.00' : formatted
}

/**
 * Capitalize status, role, or severity badges consistently (e.g. "concern" -> "Concern", "ui" -> "UI").
 */
export function humanizeLabel(value: string): string {
  const normalized = value
    .trim()
    .replace(/[_:]+/g, ' ')
    .replace(/\s+/g, ' ')
  if (!normalized) return ''
  return normalized
    .split(' ')
    .map((word, index) => {
      const lower = word.toLowerCase()
      if (ACRONYMS[lower]) return ACRONYMS[lower]
      if (index === 0) return word[0].toUpperCase() + word.slice(1)
      return lower
    })
    .join(' ')
}

/**
 * Detect raw UUIDs, 40-char git commit SHAs, or machine-prefixed keys such as "pending:manager".
 */
export function isRawIdentifier(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  if (/^[0-9a-f]{40}$/i.test(trimmed)) return true
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
    return true
  }
  if (/^(?:project|profile|binding|room|goal|dec|run|intent)-[a-z0-9-]{8,}$/i.test(trimmed)) {
    return true
  }
  if (/^[a-z0-9_-]+:[a-z0-9_-]+$/i.test(trimmed)) return true
  return false
}

/**
 * Clean awkward double punctuation such as ".?" -> "?".
 */
export function cleanDoublePunctuation(text: string): string {
  return text
    .replace(/([^.])\.\?/g, '$1?')
    .replace(/\?\./g, '?')
    .replace(/!\./g, '!')
}

/**
 * Replace raw `binding-...` IDs inside human-readable text using a name lookup map.
 */
export function replaceBindingIds(
  text: string,
  names: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): string {
  if (!text) return text
  const isMap =
    names instanceof Map ||
    (typeof names === 'object' && names !== null && typeof (names as { get?: unknown }).get === 'function' && !Object.prototype.hasOwnProperty.call(names, 'get'))
  const lookup = (id: string): string | undefined =>
    isMap
      ? (names as ReadonlyMap<string, string>).get(id)
      : (names as Readonly<Record<string, string>>)[id]
  return text.replace(/\bbinding-[a-zA-Z0-9-]+\b/g, (match) => lookup(match) ?? match)
}

function humanizeKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
  return humanizeLabel(spaced)
}

function summarizeParsedObject(obj: Record<string, unknown>, maxLength: number): string {
  const parts: string[] = []
  if (typeof obj.stance === 'string' && obj.stance.trim()) {
    parts.push(`Stance: ${humanizeLabel(obj.stance)}`)
  }
  if (typeof obj.status === 'string' && obj.status.trim()) {
    parts.push(`Status: ${humanizeLabel(obj.status)}`)
  }
  if (typeof obj.summary === 'string' && obj.summary.trim()) {
    parts.push(obj.summary.trim())
  } else if (typeof obj.message === 'string' && obj.message.trim()) {
    parts.push(obj.message.trim())
  } else if (typeof obj.error === 'string' && obj.error.trim()) {
    parts.push(`Error: ${obj.error.trim()}`)
  } else if (typeof obj.reason === 'string' && obj.reason.trim()) {
    parts.push(obj.reason.trim())
  }
  if (Array.isArray(obj.files) && obj.files.length > 0) {
    const names = obj.files
      .map((item) => {
        if (typeof item === 'string') return item
        if (item && typeof item === 'object' && 'path' in item && typeof item.path === 'string') {
          return item.path
        }
        return null
      })
      .filter((x): x is string => Boolean(x))
    if (names.length > 0) {
      const shown = names.slice(0, 3).join(', ')
      const extra = names.length > 3 ? ` (+${names.length - 3} more)` : ''
      parts.push(`${obj.files.length} ${obj.files.length === 1 ? 'file' : 'files'}: ${shown}${extra}`)
    } else {
      parts.push(`${obj.files.length} ${obj.files.length === 1 ? 'file' : 'files'}`)
    }
  }
  if (parts.length > 0) {
    return truncateWordBoundary(parts.join(' · '), maxLength).text
  }

  const entries = Object.entries(obj).filter(([, v]) => v !== undefined && v !== null)
  if (entries.length === 0) return 'Empty object'
  const flat = entries.slice(0, 4).map(([k, v]) => {
    if (typeof v === 'string') return `${humanizeKey(k)}: ${truncateWordBoundary(v, 60).text}`
    if (typeof v === 'number' || typeof v === 'boolean') return `${humanizeKey(k)}: ${String(v)}`
    if (Array.isArray(v)) return `${humanizeKey(k)}: ${v.length} ${v.length === 1 ? 'item' : 'items'}`
    return `${humanizeKey(k)}: object`
  })
  const extra = entries.length > 4 ? ` (+${entries.length - 4} more)` : ''
  return truncateWordBoundary(`${flat.join(' · ')}${extra}`, maxLength).text
}

function summarizeTruncatedJson(raw: string, maxLength: number): string | null {
  const parts: string[] = []
  const stanceMatch = /"stance"\s*:\s*"([^"]+)"/.exec(raw)
  if (stanceMatch?.[1]) {
    parts.push(`Stance: ${humanizeLabel(stanceMatch[1])}`)
  }
  const summaryMatch = /"summary"\s*:\s*"([^"]*)/.exec(raw)
  if (summaryMatch?.[1]?.trim()) {
    parts.push(summaryMatch[1].replace(/\\n/g, ' ').replace(/\\"/g, '"').trim())
  }
  const messageMatch = /"message"\s*:\s*"([^"]*)/.exec(raw)
  if (!summaryMatch && messageMatch?.[1]?.trim()) {
    parts.push(messageMatch[1].replace(/\\n/g, ' ').replace(/\\"/g, '"').trim())
  }
  if (/"files"\s*:\s*\[/.test(raw)) {
    const filePaths: string[] = []
    const pathRe = /"path"\s*:\s*"([^"]+)"/g
    let m: RegExpExecArray | null
    while ((m = pathRe.exec(raw)) !== null && filePaths.length < 4) {
      filePaths.push(m[1])
    }
    if (filePaths.length > 0) {
      const shown = filePaths.slice(0, 3).join(', ')
      parts.push(`Files: ${shown}${filePaths.length > 3 ? '…' : ''}`)
    } else {
      parts.push('File list (truncated)')
    }
  }
  if (parts.length === 0) return null
  return truncateWordBoundary(parts.join(' · '), maxLength).text
}

/**
 * Safely inspect a string that may contain raw or truncated JSON (optionally fenced).
 * Returns a human-readable summary plus pretty-printed JSON when valid.
 */
export function summarizeStructuredJson(
  raw: string,
  maxLength = 220,
): { isJson: boolean; summary: string; pretty: string | null } {
  const trimmed = raw.trim()
  if (!trimmed) return { isJson: false, summary: '', pretty: null }

  let candidate = trimmed
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  if (fenced) {
    candidate = fenced[1].trim()
  }

  const looksLikeJson = candidate.startsWith('{') || candidate.startsWith('[')
  if (!looksLikeJson) {
    return { isJson: false, summary: raw, pretty: null }
  }

  try {
    const parsed: unknown = JSON.parse(candidate)
    const pretty = JSON.stringify(parsed, null, 2)
    if (Array.isArray(parsed)) {
      const preview = parsed
        .slice(0, 3)
        .map((item) =>
          typeof item === 'string'
            ? item
            : item && typeof item === 'object' && 'path' in item && typeof item.path === 'string'
              ? item.path
              : JSON.stringify(item),
        )
        .join(', ')
      const extra = parsed.length > 3 ? ` (+${parsed.length - 3} more)` : ''
      const summary =
        parsed.length === 0
          ? 'Empty list'
          : truncateWordBoundary(`${parsed.length} ${parsed.length === 1 ? 'item' : 'items'}: ${preview}${extra}`, maxLength).text
      return { isJson: true, summary, pretty }
    }
    if (parsed && typeof parsed === 'object') {
      return {
        isJson: true,
        summary: summarizeParsedObject(parsed as Record<string, unknown>, maxLength),
        pretty,
      }
    }
    return { isJson: true, summary: String(parsed), pretty }
  } catch {
    const partial = summarizeTruncatedJson(candidate, maxLength)
    if (partial) {
      return { isJson: true, summary: partial, pretty: null }
    }
    return {
      isJson: true,
      summary: 'Structured output (truncated)',
      pretty: null,
    }
  }
}

/**
 * Convert simple structural HTML tags inside note text to safe Markdown syntax
 * and strip all remaining HTML tags so notes render cleanly with MarkdownBlock
 * as pure React elements.
 */
export function sanitizeNoteHtmlToMarkdown(input: string): string {
  if (!input) return ''
  // Fast path: avoid regex work when there are no angle brackets.
  if (!input.includes('<')) return input

  let text = input
  // Drop script/style elements and their contents.
  text = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  // Convert common heading tags into Markdown headings.
  text = text.replace(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl: string, inner: string) => {
    const hashes = '#'.repeat(Number(lvl))
    return `\n\n${hashes} ${inner.trim()}\n\n`
  })
  // Convert simple bold / list / break / paragraph tags to Markdown.
  text = text.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**')
  text = text.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
  text = text.replace(/<br\s*\/?>/gi, '\n')
  text = text.replace(/<li\b[^>]*>/gi, '\n- ')
  text = text.replace(/<\/(?:li|p|div|ul|ol)>/gi, '\n')
  // Strip any remaining HTML tags while leaving plain text like "< 5" intact.
  text = text.replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/g, '')
  // Collapse excessive blank lines.
  text = text.replace(/\n{3,}/g, '\n\n').trim()
  return text
}
