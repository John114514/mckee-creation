import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './markdown'

describe('参考窗 Markdown 渲染', () => {
  it('渲染段落、粗体、列表与标题', () => {
    const html = renderMarkdown('# 标题\n\n这是 **粗体**。\n\n- 一\n- 二')
    expect(html).toContain('<h1>标题</h1>')
    expect(html).toContain('<strong>粗体</strong>')
    expect(html).toContain('<li>一</li>')
  })

  it('转义原始 HTML，不执行标签', () => {
    const html = renderMarkdown('<script>alert(1)</script>')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('拒绝 javascript: 链接并支持换行', () => {
    const html = renderMarkdown('[危险](javascript:alert(1))\n下一行')
    expect(html).not.toContain('href="javascript:')
    expect(html).toContain('<br>')
  })

  it('空白正文返回空字符串', () => {
    expect(renderMarkdown('   \n ')).toBe('')
  })
})