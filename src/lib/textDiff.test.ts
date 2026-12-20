import { describe, expect, it } from 'vitest'
import {
  applyHunks,
  buildHunks,
  diffGraphemeSpans,
  isReviewStale,
  nextPendingHunkId,
  splitGraphemes,
} from './textDiff'

describe('AI 校对差分', () => {
  it('按 grapheme 切分，并返回 UTF-16 偏移', () => {
    const text = '𠮷a👨‍👩‍👧'
    const graphemes = splitGraphemes(text)
    expect(graphemes.map((item) => item.text)).toEqual(['𠮷', 'a', '👨‍👩‍👧'])
    expect(graphemes[0]).toMatchObject({ start: 0, end: 2 })
    expect(graphemes[1]).toMatchObject({ start: 2, end: 3 })
    expect(graphemes[2].start).toBe(3)
    expect(graphemes[2].end).toBe(text.length)
  })

  it('标点与单字替换生成内联增删片段', () => {
    const spans = diffGraphemeSpans('既使', '即使')
    expect(spans.left.map((span) => span.kind)).toContain('del')
    expect(spans.right.map((span) => span.kind)).toContain('ins')
    expect(spans.left.map((span) => span.text).join('')).toBe('既使')
    expect(spans.right.map((span) => span.text).join('')).toBe('即使')
  })

  it('依据后端 UTF-16 位置构建 hunk，并丢弃 stale 偏移', () => {
    const text = '他既使来了，也没有说话。'
    const start = text.indexOf('既使')
    const result = buildHunks(text, [
      {
        original: '既使',
        replacement: '即使',
        category: '错别字',
        reason: '常见错字',
        startUtf16: start,
      },
      {
        original: '既使',
        replacement: '既然',
        startUtf16: start + 1,
      },
    ])
    expect(result.hunks).toHaveLength(1)
    expect(result.dropped).toBe(1)
    expect(result.hunks[0]).toMatchObject({
      start,
      end: start + 2,
      original: '既使',
      replacement: '即使',
    })
  })

  it('重复原文必须带 occurrence，否则丢弃', () => {
    const text = '既使这样，既使那样。'
    const ambiguous = buildHunks(text, [
      { original: '既使', replacement: '即使' },
    ])
    expect(ambiguous.hunks).toHaveLength(0)
    expect(ambiguous.dropped).toBe(1)

    const occurrence = buildHunks(text, [
      { original: '既使', replacement: '即使', occurrence: 2 },
    ])
    expect(occurrence.hunks[0].start).toBe(text.lastIndexOf('既使'))
  })

  it('采用后只前进到当前 hunk 之后的未采用项', () => {
    const text = '既使这样，做为结果，快速的跑。'
    const { hunks } = buildHunks(text, [
      { original: '既使', replacement: '即使' },
      { original: '做为', replacement: '作为' },
      { original: '快速的跑', replacement: '快速地跑' },
    ])
    expect(hunks).toHaveLength(3)

    expect(nextPendingHunkId(hunks, new Set(), hunks[1].id)).toBe(hunks[2].id)
    expect(
      nextPendingHunkId(hunks, new Set([hunks[1].id]), hunks[1].id),
    ).toBe(hunks[2].id)
    expect(
      nextPendingHunkId(hunks, new Set([hunks[1].id]), hunks[2].id),
    ).toBeNull()
    expect(
      nextPendingHunkId(hunks, new Set([hunks[0].id]), 'missing-hunk'),
    ).toBe(hunks[1].id)
  })

  it('乱序采用多个 hunk 时始终从原文重建，偏移不漂移', () => {
    const text = '既使这样，做为结果，快速的跑。'
    const issues = [
      { original: '既使', replacement: '即使' },
      { original: '做为', replacement: '作为' },
      { original: '快速的跑', replacement: '快速地跑' },
    ]
    const { hunks } = buildHunks(text, issues)
    expect(hunks).toHaveLength(3)

    const accepted = new Set<string>([hunks[1].id, hunks[0].id])
    const applied = applyHunks(text, hunks, accepted)
    expect(applied.text).toBe('即使这样，作为结果，快速的跑。')
    expect(applied.ranges).toHaveLength(2)

    const all = applyHunks(text, hunks, new Set(hunks.map((h) => h.id)))
    expect(all.text).toBe('即使这样，作为结果，快速地跑。')
    expect(all.ranges).toHaveLength(3)
    for (const range of all.ranges) {
      const hunk = hunks.find((item) => item.id === range.hunkId)!
      expect(all.text.slice(range.start, range.end)).toBe(hunk.replacement)
    }
  })

  it('检测原文变化导致的 stale，并支持反向采用校验', () => {
    const text = '既使这样。'
    const { hunks } = buildHunks(text, [
      { original: '既使', replacement: '即使' },
    ])
    const accepted = new Set<string>()
    expect(isReviewStale(text, hunks, accepted, text)).toBe(false)
    expect(isReviewStale(text, hunks, accepted, '被人改过的正文')).toBe(true)

    const next = applyHunks(text, hunks, new Set([hunks[0].id])).text
    expect(isReviewStale(text, hunks, new Set([hunks[0].id]), next)).toBe(false)
  })

  it('丢弃重叠修改，不让两条冲突修正互相覆盖', () => {
    const text = '既使这样。'
    const start = text.indexOf('既使')
    const { hunks, dropped } = buildHunks(text, [
      {
        original: '既使',
        replacement: '即使',
        startUtf16: start,
      },
      {
        original: '使这',
        replacement: '是如此',
        startUtf16: start + 1,
      },
    ])
    expect(hunks).toHaveLength(1)
    expect(dropped).toBe(1)
  })
})