import { useMemo, type MouseEvent } from 'react'
import { renderMarkdown } from '../lib/markdown'

export function MarkdownPreview({
  text,
  emptyText = '还没有内容。',
  className = '',
}: {
  text: string
  emptyText?: string
  className?: string
}) {
  const html = useMemo(() => renderMarkdown(text), [text])

  if (!html) {
    return <div className={`markdown-preview markdown-preview-empty ${className}`}>{emptyText}</div>
  }

  const blockLinkNavigation = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('a')) {
      // 参考窗不允许把主 WebView 导航到外部地址。
      event.preventDefault()
    }
  }

  return (
    <div
      className={`markdown-preview ${className}`.trim()}
      onClick={blockLinkNavigation}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}