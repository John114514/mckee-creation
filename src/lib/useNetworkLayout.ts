import { useEffect, useMemo, useRef, useState } from 'react'
import type { BookData } from '../types'
import {
  buildNetworkLayout,
  networkLayoutBook,
  type NetworkLayout,
} from './network'
import type {
  NetworkLayoutRequest,
  NetworkLayoutResponse,
} from './networkLayoutMessages'

const CACHE_LIMIT = 8
const layoutCache = new Map<string, NetworkLayout>()

function getCachedLayout(signature: string): NetworkLayout | undefined {
  const cached = layoutCache.get(signature)
  if (!cached) return undefined
  layoutCache.delete(signature)
  layoutCache.set(signature, cached)
  return cached
}

function cacheLayout(signature: string, layout: NetworkLayout): void {
  layoutCache.delete(signature)
  layoutCache.set(signature, layout)
  while (layoutCache.size > CACHE_LIMIT) {
    const oldest = layoutCache.keys().next().value
    if (oldest === undefined) break
    layoutCache.delete(oldest)
  }
}

/**
 * 关系网布局在 Web Worker 中计算；主线程仅保留最近 8 个布局缓存。
 * 首次渲染同步计算一次，避免空白闪烁；后续切卷/编辑走 Worker。
 */
export function useNetworkLayout(
  book: BookData,
  volumeId: string,
): { layout: NetworkLayout; pending: boolean } {
  const input = useMemo(() => networkLayoutBook(book), [book])
  const signature = useMemo(
    () => `${volumeId}|${JSON.stringify(input)}`,
    [input, volumeId],
  )

  const [layout, setLayout] = useState<NetworkLayout>(
    () => getCachedLayout(signature) ?? buildNetworkLayout(input, volumeId),
  )
  const [pending, setPending] = useState(false)

  const workerRef = useRef<Worker | null>(null)
  const inputRef = useRef(input)
  const volumeRef = useRef(volumeId)
  const requestRef = useRef(0)
  const workerFailedRef = useRef(false)
  const initializedRef = useRef(false)
  inputRef.current = input
  volumeRef.current = volumeId

  const fallback = (requestId?: number) => {
    const currentLayout = buildNetworkLayout(
      inputRef.current,
      volumeRef.current,
    )
    const currentSignature = `${volumeRef.current}|${JSON.stringify(
      inputRef.current,
    )}`
    cacheLayout(currentSignature, currentLayout)
    if (requestId === undefined || requestId === requestRef.current) {
      setLayout(currentLayout)
      setPending(false)
    }
  }

  useEffect(() => {
    if (typeof Worker === 'undefined') {
      workerFailedRef.current = true
      return
    }
    let worker: Worker
    try {
      worker = new Worker(
        new URL('../workers/networkLayout.worker.ts', import.meta.url),
        { type: 'module' },
      )
    } catch {
      workerFailedRef.current = true
      return
    }
    worker.onmessage = (event: MessageEvent<NetworkLayoutResponse>) => {
      const data = event.data
      if (data.error || !data.layout) {
        if (data.requestId === requestRef.current) fallback(data.requestId)
        return
      }
      cacheLayout(data.signature, data.layout)
      if (data.requestId === requestRef.current) {
        setLayout(data.layout)
        setPending(false)
      }
    }
    worker.onerror = () => {
      workerFailedRef.current = true
      fallback()
    }
    workerRef.current = worker
    return () => {
      worker.terminate()
      workerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const cached = getCachedLayout(signature)
    if (cached) {
      setLayout(cached)
      setPending(false)
      return
    }
    if (!initializedRef.current) {
      initializedRef.current = true
      cacheLayout(signature, layout)
      return
    }

    const requestId = ++requestRef.current
    if (workerFailedRef.current || !workerRef.current) {
      fallback(requestId)
      return
    }

    setPending(true)
    const request: NetworkLayoutRequest = {
      requestId,
      signature,
      book: input,
      volumeId,
    }
    try {
      workerRef.current.postMessage(request)
    } catch {
      workerFailedRef.current = true
      fallback(requestId)
    }
    // layout 仅用于首次缓存；后续变化只依赖 signature。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])

  return { layout, pending }
}