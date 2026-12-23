export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'code'; value: string }

export type MarkdownBlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'ul'; items: InlineNode[][] }
  | { type: 'ol'; items: InlineNode[][] }
  | { type: 'code'; language: string; value: string }

const HEADING_RE = /^(#{1,4})\s+(.+?)\s*$/
const BULLET_RE = /^\s*[-*+]\s+(.+)$/
const ORDERED_RE = /^\s*\d+\.\s+(.+)$/
const FENCE_OPEN_RE = /^```([A-Za-z0-9_+-]*)\s*$/
const FENCE_CLOSE_RE = /^```\s*$/

/**
 * Pure, safe inline Markdown tokenizer.
 * Recognizes inline `code` and **bold** spans without ever producing HTML.
 */
export function parseInlineMarkdown(input: string): InlineNode[] {
  if (!input) return []
  const nodes: InlineNode[] = []
  let i = 0
  let textStart = 0

  const flushText = (end: number) => {
    if (end > textStart) {
      nodes.push({ type: 'text', value: input.slice(textStart, end) })
    }
  }

  while (i < input.length) {
    const ch = input[i]

    if (ch === '`') {
      const close = input.indexOf('`', i + 1)
      if (close !== -1) {
        flushText(i)
        nodes.push({ type: 'code', value: input.slice(i + 1, close) })
        i = close + 1
        textStart = i
        continue
      }
    }

    if (ch === '*' && input[i + 1] === '*') {
      const close = input.indexOf('**', i + 2)
      if (close > i + 2) {
        flushText(i)
        nodes.push({ type: 'bold', value: input.slice(i + 2, close) })
        i = close + 2
        textStart = i
        continue
      }
    }

    i += 1
  }

  flushText(input.length)
  return nodes
}

/**
 * Pure, safe block-level Markdown parser.
 * Supports headings (# to ####), bullet lists, ordered lists, fenced code blocks,
 * paragraphs, inline `code`, and **bold**. Produces structured data only (no HTML).
 */
export function parseMarkdownBlocks(input: string): MarkdownBlockNode[] {
  if (!input) return []
  const lines = input.replace(/\r\n?/g, '\n').split('\n')
  const blocks: MarkdownBlockNode[] = []

  let i = 0
  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) {
      i += 1
      continue
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line.trimStart())
    if (fenceMatch) {
      const language = fenceMatch[1] ?? ''
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !FENCE_CLOSE_RE.test(lines[i].trim())) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push({ type: 'code', language, value: codeLines.join('\n') })
      continue
    }

    const headingMatch = HEADING_RE.exec(line)
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4
      blocks.push({
        type: 'heading',
        level,
        children: parseInlineMarkdown(headingMatch[2]),
      })
      i += 1
      continue
    }

    if (BULLET_RE.test(line)) {
      const items: InlineNode[][] = []
      while (i < lines.length) {
        const m = BULLET_RE.exec(lines[i])
        if (!m) break
        items.push(parseInlineMarkdown(m[1]))
        i += 1
      }
      blocks.push({ type: 'ul', items })
      continue
    }

    if (ORDERED_RE.test(line)) {
      const items: InlineNode[][] = []
      while (i < lines.length) {
        const m = ORDERED_RE.exec(lines[i])
        if (!m) break
        items.push(parseInlineMarkdown(m[1]))
        i += 1
      }
      blocks.push({ type: 'ol', items })
      continue
    }

    const paraLines: string[] = [line.trim()]
    i += 1
    while (i < lines.length) {
      const next = lines[i]
      if (
        !next.trim() ||
        FENCE_OPEN_RE.test(next.trimStart()) ||
        HEADING_RE.test(next) ||
        BULLET_RE.test(next) ||
        ORDERED_RE.test(next)
      ) {
        break
      }
      paraLines.push(next.trim())
      i += 1
    }
    blocks.push({
      type: 'paragraph',
      children: parseInlineMarkdown(paraLines.join(' ')),
    })
  }

  return blocks
}

