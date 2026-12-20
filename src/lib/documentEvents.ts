import type { DocumentKind } from '../types'

/**
 * 文档内容变更事件。
 *
 * store 只负责发出“哪份文档变了”，SQLite 保存协调器订阅它。这样 store 不必
 * 依赖 Gateway/项目控制器，避免循环引用。
 */

export interface DocumentChange {
  kind: DocumentKind
  ownerId: string
}

type Listener = (change: DocumentChange) => void

const listeners = new Set<Listener>()

export function subscribeDocumentChanges(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyDocumentChanged(kind: DocumentKind, ownerId: string): void {
  for (const listener of listeners) listener({ kind, ownerId })
}