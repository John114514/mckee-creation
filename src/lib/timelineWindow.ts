export interface ColumnWindow {
  start: number
  /** exclusive */
  end: number
}

export interface ColumnWindowOptions {
  step: number
  pad: number
  viewportWidth: number
  scrollLeft: number
  buffer?: number
}

/**
 * 计算剧情线需要渲染的可见列范围。列宽固定，因此可直接由 scrollLeft 推算，
 * 不依赖每张卡片的实际高度。
 */
export function visibleColumnWindow(
  columnCount: number,
  options: ColumnWindowOptions,
): ColumnWindow {
  const { step, pad, viewportWidth, scrollLeft, buffer = 4 } = options
  if (columnCount <= 0 || step <= 0) {
    return { start: 0, end: Math.max(0, columnCount) }
  }
  const start = Math.max(
    0,
    Math.min(
      columnCount,
      Math.floor((scrollLeft - pad) / step) - buffer,
    ),
  )
  const end = Math.max(
    start,
    Math.min(
      columnCount,
      Math.ceil((scrollLeft + viewportWidth - pad) / step) + buffer,
    ),
  )
  return { start, end }
}