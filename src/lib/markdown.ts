import MarkdownIt from 'markdown-it'

/**
 * 参考窗 Markdown 渲染。
 *
 * - html:false：源文档里的 HTML 按文本转义，不注入 DOM
 * - markdown-it 默认也会过滤 javascript: 等危险链接协议
 * - 参考窗允许换行，以贴近大纲/雏形的书写习惯
 */
const renderer = new MarkdownIt({
  html: false,
  linkify: false,
  breaks: true,
  typographer: false,
})

export function renderMarkdown(text: string): string {
  if (!text.trim()) return ''
  return renderer.render(text)
}