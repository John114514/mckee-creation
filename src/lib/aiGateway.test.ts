import { describe, expect, it } from 'vitest'
import { aiErrorTitle, parseAiFailure } from './aiGateway'

describe('AI 错误映射', () => {
  it('解析 Rust 二元组错误', () => {
    expect(parseAiFailure(['ai-key-missing', '缺少 Key'])).toEqual({
      code: 'ai-key-missing',
      message: '缺少 Key',
    })
  })

  it('解析对象与普通异常', () => {
    expect(
      parseAiFailure({ code: 'ai-timeout', message: '超时' }),
    ).toEqual({ code: 'ai-timeout', message: '超时' })
    expect(parseAiFailure(new Error('网络断开')).code).toBe('ai-network')
  })

  it('为常见错误码提供标题', () => {
    expect(aiErrorTitle('ai-unauthorized')).toContain('API Key')
    expect(aiErrorTitle('ai-unknown')).toContain('失败')
  })
})