import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { AiSettingsDialog } from './AiSettingsDialog'
import { closeAiSettings, openAiSettings } from '../lib/aiSettings'

describe('AI 设置对话框', () => {
  it('渲染必填字段、密码框与隐私提示，且不回填密码', () => {
    openAiSettings()
    const html = renderToStaticMarkup(<AiSettingsDialog />)
    closeAiSettings()

    expect(html).toContain('data-ai-settings')
    expect(html).toContain('data-ai-settings-field="base-url"')
    expect(html).toContain('data-ai-settings-field="model"')
    expect(html).toContain('data-ai-settings-field="api-key"')
    expect(html).toContain('data-ai-settings-field="json-mode"')
    expect(html).toContain('type="password"')
    expect(html).not.toContain('type="password" value="')
    expect(html).toContain('请勿在不可信的第三方服务上校对未公开作品')
  })
})