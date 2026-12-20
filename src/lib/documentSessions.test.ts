import { EditorState } from '@codemirror/state'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearDocumentSessions,
  documentSessionCount,
  getDocumentSession,
  saveDocumentSession,
  type SessionBindings,
} from './documentSessions'

const bindings: SessionBindings = { onChange: () => undefined, suppress: false }

function stateFor(text: string) {
  return EditorState.create({
    doc: text,
    selection: { anchor: Math.min(2, text.length) },
  })
}

describe('文档编辑会话 LRU', () => {
  afterEach(() => clearDocumentSessions())

  it('复用状态并保留选区和滚动位置', () => {
    saveDocumentSession('chapter:a', stateFor('第一章'), 123, bindings)
    const session = getDocumentSession('chapter:a')
    expect(session?.state.doc.toString()).toBe('第一章')
    expect(session?.state.selection.main.head).toBe(2)
    expect(session?.scrollTop).toBe(123)
    expect(session?.bindings).toBe(bindings)
  })

  it('超过容量后淘汰最久未使用的会话', () => {
    for (let index = 0; index < 6; index++) {
      saveDocumentSession(`doc-${index}`, stateFor(String(index)), 0, bindings)
    }
    expect(documentSessionCount()).toBe(6)
    // 访问 0 会刷新它的 LRU 位置，随后写入 6 应淘汰 1。
    expect(getDocumentSession('doc-0')).toBeDefined()
    saveDocumentSession('doc-6', stateFor('6'), 0, bindings)
    expect(documentSessionCount()).toBe(6)
    expect(getDocumentSession('doc-1')).toBeUndefined()
    expect(getDocumentSession('doc-0')).toBeDefined()
    expect(getDocumentSession('doc-6')).toBeDefined()
  })

  it('clear 会释放全部会话', () => {
    saveDocumentSession('a', stateFor('a'), 0, bindings)
    saveDocumentSession('b', stateFor('b'), 0, bindings)
    clearDocumentSessions()
    expect(documentSessionCount()).toBe(0)
  })
})