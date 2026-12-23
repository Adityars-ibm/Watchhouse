import { ChevronRight } from 'lucide-react'
import { Fragment, type ReactNode } from 'react'
import {
  parseInlineMarkdown,
  parseMarkdownBlocks,
  type InlineNode,
} from './markdown.ts'

export {
  parseInlineMarkdown,
  parseMarkdownBlocks,
  type InlineNode,
  type MarkdownBlockNode,
} from './markdown.ts'

function renderInline(nodes: InlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`
    if (node.type === 'bold') {
      return <strong key={key}>{node.value}</strong>
    }
    if (node.type === 'code') {
      return <code key={key}>{node.value}</code>
    }
    return <Fragment key={key}>{node.value}</Fragment>
  })
}

export type MarkdownBlockProps = {
  content: string
  className?: string
}

export function MarkdownBlock({ content, className }: MarkdownBlockProps) {
  const blocks = parseMarkdownBlocks(content)
  if (blocks.length === 0) return null
  const cls = className ? `wh-markdown ${className}` : 'wh-markdown'

  return (
    <div className={cls}>
      {blocks.map((block, index) => {
        const key = `md-${index}`
        switch (block.type) {
          case 'heading': {
            const inner = renderInline(block.children, key)
            if (block.level === 1) return <h1 key={key}>{inner}</h1>
            if (block.level === 2) return <h2 key={key}>{inner}</h2>
            if (block.level === 3) return <h3 key={key}>{inner}</h3>
            return <h4 key={key}>{inner}</h4>
          }
          case 'ul':
            return (
              <ul key={key}>
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-li-${itemIdx}`}>
                    {renderInline(item, `${key}-li-${itemIdx}`)}
                  </li>
                ))}
              </ul>
            )
          case 'ol':
            return (
              <ol key={key}>
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-li-${itemIdx}`}>
                    {renderInline(item, `${key}-li-${itemIdx}`)}
                  </li>
                ))}
              </ol>
            )
          case 'code':
            return (
              <pre key={key}>
                <code
                  data-language={block.language || undefined}
                >
                  {block.value}
                </code>
              </pre>
            )
          case 'paragraph':
            return <p key={key}>{renderInline(block.children, key)}</p>
        }
      })}
    </div>
  )
}

export type TechDetailsProps = {
  label?: string
  defaultOpen?: boolean
  className?: string
  children: ReactNode
}

export function TechDetails({
  label = 'Technical details',
  defaultOpen = false,
  className,
  children,
}: TechDetailsProps) {
  const cls = className ? `wh-tech-details ${className}` : 'wh-tech-details'
  return (
    <details className={cls} open={defaultOpen || undefined}>
      <summary>
        <ChevronRight aria-hidden="true" />
        <span>{label}</span>
      </summary>
      <div className="wh-tech-details-body">{children}</div>
    </details>
  )
}
