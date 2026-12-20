import { describe, expect, it } from 'vitest'
import {
  consumeReveal,
  getRevealRequest,
  requestReveal,
} from './reveal'

describe('搜索跳转请求', () => {
  it('创建请求后只由匹配 id 消费', () => {
    const id = requestReveal({
      kind: 'chapter_text',
      ownerId: 'v1-ch1',
      offset: 8,
      length: 4,
      query: '潮汐旅馆',
    })
    expect(getRevealRequest()?.id).toBe(id)
    expect(getRevealRequest()?.ownerId).toBe('v1-ch1')

    consumeReveal(id + 100)
    expect(getRevealRequest()?.id).toBe(id)

    consumeReveal(id)
    expect(getRevealRequest()).toBeNull()
  })

  it('场景大纲请求携带具体版本 id', () => {
    requestReveal({
      kind: 'scene_outline_version',
      ownerId: 'v1-qi-s1',
      versionId: 'v1-qi-s1-ov2',
      offset: 0,
      length: 2,
      query: '雾夜',
    })
    expect(getRevealRequest()?.versionId).toBe('v1-qi-s1-ov2')
    consumeReveal(getRevealRequest()!.id)
  })
})