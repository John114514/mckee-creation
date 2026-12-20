import { describe, expect, it } from 'vitest'
import { visibleColumnWindow } from './timelineWindow'

const options = {
  step: 170,
  pad: 10,
  viewportWidth: 1000,
  scrollLeft: 0,
  buffer: 4,
}

describe('剧情线可视列窗口', () => {
  it('从最左端开始包含缓冲区', () => {
    expect(visibleColumnWindow(400, options)).toEqual({ start: 0, end: 10 })
  })

  it('滚动后计算窗口并包含左右缓冲', () => {
    expect(
      visibleColumnWindow(400, { ...options, scrollLeft: 1700 }),
    ).toEqual({ start: 5, end: 20 })
  })

  it('在末尾收敛到列数', () => {
    expect(
      visibleColumnWindow(12, { ...options, scrollLeft: 5000 }),
    ).toEqual({ start: 12, end: 12 })
  })

  it('空卷返回空窗口', () => {
    expect(visibleColumnWindow(0, options)).toEqual({ start: 0, end: 0 })
  })
})