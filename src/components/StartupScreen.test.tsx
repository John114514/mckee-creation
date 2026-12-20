import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { StartupScreen } from './StartupScreen'

describe('启动页', () => {
  it('显示项目名与打开状态，不含工作台内容', () => {
    const html = renderToStaticMarkup(
      <StartupScreen fileName="雾港纪事.plotloom" />,
    )

    expect(html).toContain('data-startup="opening"')
    expect(html).toContain('role="status"')
    expect(html).toContain('正在打开项目')
    expect(html).toContain('雾港纪事.plotloom')
    expect(html).not.toContain('class="app"')
  })
})