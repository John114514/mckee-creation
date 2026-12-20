import { describe, expect, it } from 'vitest'
import {
  DEFAULT_AI_CONFIG,
  estimateChunks,
  isLocalAiBaseUrl,
  normalizeAiConfig,
} from './aiConfig'

describe('AI 配置', () => {
  it('清洗空值与越界参数', () => {
    expect(
      normalizeAiConfig({
        baseUrl: '  https://api.example.com/v1  ',
        model: '  model-x ',
        maxTokens: 999_999,
        temperature: -1,
        timeoutMs: 1,
        chunkChars: 99,
      }),
    ).toEqual({
      baseUrl: 'https://api.example.com/v1',
      model: 'model-x',
      maxTokens: 32_768,
      temperature: 0,
      timeoutMs: 5_000,
      chunkChars: 1_000,
      jsonMode: true,
    })
  })

  it('缺字段时回退默认值', () => {
    expect(normalizeAiConfig(null)).toEqual(DEFAULT_AI_CONFIG)
    expect(normalizeAiConfig({ baseUrl: 'x' })).toMatchObject({
      baseUrl: 'x',
      model: '',
      maxTokens: 4096,
      chunkChars: 3000,
      jsonMode: true,
    })
    expect(normalizeAiConfig({ jsonMode: false }).jsonMode).toBe(false)
  })

  it('识别本机地址', () => {
    expect(isLocalAiBaseUrl('http://127.0.0.1:11434/v1')).toBe(true)
    expect(isLocalAiBaseUrl('localhost:8080/v1')).toBe(true)
    expect(isLocalAiBaseUrl('https://api.deepseek.com/v1')).toBe(false)
    expect(isLocalAiBaseUrl('')).toBe(false)
  })

  it('估算长章节分段数', () => {
    expect(estimateChunks(3000, 6000)).toBe(1)
    expect(estimateChunks(6000, 6000)).toBe(1)
    expect(estimateChunks(12000, 6000)).toBe(3)
    expect(estimateChunks(0, 6000)).toBe(1)
  })
})