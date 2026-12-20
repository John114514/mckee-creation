export interface RowWindow {
  /** 第一个需要渲染的行（含 overscan） */
  start: number
  /** 最后一个需要渲染的行（不含） */
  end: number
  /** 全部行的总高度 */
  totalHeight: number
  /** 每行顶部偏移，长度为 rowHeights.length + 1 */
  offsets: number[]
}

export interface RowWindowOptions {
  scrollTop: number
  viewportHeight: number
  /** 视口上下各多渲染几行，默认 6 */
  overscan?: number
}

/**
 * 计算垂直虚拟列表需要渲染的行窗口。树行高度固定为一到两档，
 * 因此用前缀和即可精确定位，不需要逐行测量。
 */
export function visibleRowWindow(
  rowHeights: readonly number[],
  options: RowWindowOptions,
): RowWindow {
  const { scrollTop, viewportHeight, overscan = 6 } = options
  const count = rowHeights.length
  const offsets = new Array<number>(count + 1)
  offsets[0] = 0
  for (let index = 0; index < count; index += 1) {
    offsets[index + 1] = offsets[index] + Math.max(1, rowHeights[index])
  }
  const totalHeight = offsets[count]
  if (count === 0) {
    return { start: 0, end: 0, totalHeight, offsets }
  }

  const top = Math.max(0, Math.min(totalHeight, scrollTop))
  const bottom = Math.max(top, Math.min(totalHeight, scrollTop + viewportHeight))

  // 第一个底部超过 top 的行
  let low = 0
  let high = count
  while (low < high) {
    const middle = (low + high) >> 1
    if (offsets[middle + 1] <= top) low = middle + 1
    else high = middle
  }
  let end = low
  while (end < count && offsets[end] < bottom) end += 1

  return {
    start: Math.max(0, low - overscan),
    end: Math.min(count, end + overscan),
    totalHeight,
    offsets,
  }
}