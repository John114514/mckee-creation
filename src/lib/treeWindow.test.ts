import { describe, expect, it } from 'vitest'
import { visibleRowWindow } from './treeWindow'

describe('visibleRowWindow', () => {
  const heights = Array.from({ length: 100 }, (_, index) =>
    index % 3 === 0 ? 42 : 27,
  )

  it('总是返回首屏行', () => {
    const window = visibleRowWindow(heights, {
      scrollTop: 0,
      viewportHeight: 500,
    })
    expect(window.start).toBe(0)
    expect(window.end).toBeGreaterThan(0)
    expect(window.totalHeight).toBe(
      heights.reduce((sum, height) => sum + height, 0),
    )
  })

  it('滚到中间时窗口前移且不含第 0 行', () => {
    const window = visibleRowWindow(heights, {
      scrollTop: 1200,
      viewportHeight: 400,
      overscan: 2,
    })
    expect(window.start).toBeGreaterThan(10)
    expect(window.offsets[window.start]).toBeLessThanOrEqual(1200)
    expect(window.offsets[window.end]).toBeGreaterThanOrEqual(1600)
  })

  it('接近底部时不越界并包含最后一行', () => {
    const window = visibleRowWindow(heights, {
      scrollTop: 100000,
      viewportHeight: 400,
    })
    expect(window.end).toBe(heights.length)
    expect(window.start).toBeLessThanOrEqual(heights.length - 1)
  })

  it('空列表返回空窗口', () => {
    const window = visibleRowWindow([], {
      scrollTop: 0,
      viewportHeight: 300,
    })
    expect(window).toMatchObject({ start: 0, end: 0, totalHeight: 0 })
  })

  it('视口为零时仍渲染 overscan 行，避免首帧空白', () => {
    const window = visibleRowWindow(heights, {
      scrollTop: 0,
      viewportHeight: 0,
      overscan: 6,
    })
    expect(window.end).toBe(6)
  })
})