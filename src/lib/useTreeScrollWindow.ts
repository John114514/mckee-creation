import { useEffect, useRef, useState } from 'react'

export interface TreeScrollState {
  scrollTop: number
  viewportHeight: number
}

/**
 * 跟踪树的滚动位置与可视高度。滚动事件按帧合并，避免每次滚动都重渲染。
 */
export function useTreeScrollWindow() {
  const ref = useRef<HTMLDivElement | null>(null)
  const [scroll, setScroll] = useState<TreeScrollState>({
    scrollTop: 0,
    viewportHeight: 0,
  })

  useEffect(() => {
    const element = ref.current
    if (!element) return
    let frame = 0
    const update = () => {
      frame = 0
      setScroll((previous) => {
        const next = {
          scrollTop: element.scrollTop,
          viewportHeight: element.clientHeight,
        }
        return previous.scrollTop === next.scrollTop &&
          previous.viewportHeight === next.viewportHeight
          ? previous
          : next
      })
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    element.addEventListener('scroll', schedule, { passive: true })
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(schedule)
    observer?.observe(element)
    return () => {
      element.removeEventListener('scroll', schedule)
      observer?.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])

  return { ref, ...scroll }
}