import { useSyncExternalStore } from 'react'
import type { DocumentKind } from '../types'

/** 跳转到文档后，让编辑器选中搜索结果的一次性请求。 */
export interface RevealRequest {
  id: number
  kind: DocumentKind
  ownerId: string
  /** 仅 scene_outline_version：命中的具体版本文档。 */
  versionId?: string
  offset: number
  length: number
  query: string
}

let current: RevealRequest | null = null
let nextId = 1
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

export function requestReveal(
  request: Omit<RevealRequest, 'id'>,
): number {
  current = { ...request, id: nextId++ }
  notify()
  return current.id
}

export function consumeReveal(id: number): void {
  if (current?.id !== id) return
  current = null
  notify()
}

export function getRevealRequest(): RevealRequest | null {
  return current
}

export function subscribeReveal(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useRevealRequest(): RevealRequest | null {
  return useSyncExternalStore(
    subscribeReveal,
    getRevealRequest,
    getRevealRequest,
  )
}