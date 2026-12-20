import type { EditorState } from '@codemirror/state'

/** 跨文档保留 CodeMirror 状态（撤销历史、选区、滚动位置）的 LRU。 */

export interface SessionBindings {
  onChange: (value: string) => void
  /** 外部 value 同步时的下一次 docChanged 不应回写 store。 */
  suppress: boolean
}

export interface DocumentSession {
  state: EditorState
  scrollTop: number
  /**
   * 状态被复用时，CodeMirror 里的 updateListener 仍引用旧组件闭包；
   * 使用共享 bindings 对象让新组件刷新回调，避免写到已卸载文档。
   */
  bindings: SessionBindings
}

const MAX_SESSIONS = 6
const sessions = new Map<string, DocumentSession>()

export function getDocumentSession(key: string): DocumentSession | undefined {
  const session = sessions.get(key)
  if (!session) return undefined
  // 刷新 LRU 位置。
  sessions.delete(key)
  sessions.set(key, session)
  return session
}

export function saveDocumentSession(
  key: string,
  state: EditorState,
  scrollTop: number,
  bindings: SessionBindings,
): void {
  sessions.delete(key)
  sessions.set(key, { state, scrollTop, bindings })
  while (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next().value
    if (oldest === undefined) break
    sessions.delete(oldest)
  }
}

export function clearDocumentSessions(): void {
  sessions.clear()
}

export function documentSessionCount(): number {
  return sessions.size
}