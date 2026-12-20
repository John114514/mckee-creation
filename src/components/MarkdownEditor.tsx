import { useEffect, useRef } from 'react'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { searchKeymap } from '@codemirror/search'
import { Compartment, EditorSelection, EditorState } from '@codemirror/state'
import {
  EditorView,
  keymap,
  placeholder as placeholderExtension,
} from '@codemirror/view'
import { tags } from '@lezer/highlight'
import {
  getDocumentSession,
  saveDocumentSession,
  type SessionBindings,
} from '../lib/documentSessions'
import { consumeReveal } from '../lib/reveal'
import { useStore } from '../store/useStore'

const proseHighlight = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: '600', fontSize: '1.18em' },
  { tag: tags.heading2, fontWeight: '600', fontSize: '1.1em' },
  { tag: tags.heading3, fontWeight: '600' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.link, color: '#2f5d62', textDecoration: 'underline' },
  { tag: tags.url, color: '#8a7f70' },
  { tag: tags.monospace, color: '#7a4e35' },
  { tag: tags.quote, color: '#7d7264' },
  { tag: tags.list, color: '#8a5a2e' },
  { tag: tags.processingInstruction, color: '#a89b87' },
])

export interface MarkdownEditorProps {
  /** 稳定文档标识，用于 LRU 复用撤销历史与滚动位置。 */
  sessionKey: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  ariaLabel?: string
  className?: string
  /** 搜索结果跳转：选中并滚动到命中位置。 */
  reveal?: { id: number; offset: number; length: number }
}

/**
 * 正文/大纲编辑器。
 *
 * 内容仍然是 string；CodeMirror 负责撤销、选区、查找替换、IME 与 Markdown
 * 高亮。组件在文档切换时由父级用 key 重建，从而保留每个编辑会话的历史。
 */
export function MarkdownEditor({
  sessionKey,
  value,
  onChange,
  placeholder,
  ariaLabel,
  className,
  reveal,
}: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const bindingsRef = useRef<SessionBindings | null>(null)
  const scrollTopRef = useRef(0)
  const readOnly = useStore((state) => state.source === 'sqlite-readonly')
  const readonlyCompartment = useRef(new Compartment()).current
  if (bindingsRef.current) bindingsRef.current.onChange = onChange

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const cached = getDocumentSession(sessionKey)
    const reusable = Boolean(cached && cached.state.doc.toString() === value)
    const bindings: SessionBindings = reusable && cached
      ? cached.bindings
      : { onChange, suppress: false }
    bindings.onChange = onChange
    bindings.suppress = false
    bindingsRef.current = bindings

    const state = reusable && cached
      ? cached.state
      : EditorState.create({
          doc: value,
          extensions: [
            markdown(),
            syntaxHighlighting(proseHighlight),
            readonlyCompartment.of([
              EditorState.readOnly.of(readOnly),
              EditorView.editable.of(!readOnly),
            ]),
            history(),
            keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
            EditorView.lineWrapping,
            placeholderExtension(placeholder ?? ''),
            EditorView.contentAttributes.of({
              'aria-label': ariaLabel ?? '文档编辑器',
              spellcheck: 'true',
            }),
            EditorView.updateListener.of((update) => {
              if (!update.docChanged) return
              if (bindings.suppress) {
                bindings.suppress = false
                return
              }
              bindings.onChange(update.state.doc.toString())
            }),
          ],
        })
    const view = new EditorView({ state, parent: host })
    viewRef.current = view
    scrollTopRef.current = reusable && cached ? cached.scrollTop : 0
    const handleScroll = () => {
      scrollTopRef.current = view.scrollDOM.scrollTop
    }
    view.scrollDOM.addEventListener('scroll', handleScroll, { passive: true })

    if (reusable && cached && cached.scrollTop > 0) {
      const scrollTop = cached.scrollTop
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (viewRef.current === view) {
            view.scrollDOM.scrollTop = scrollTop
            scrollTopRef.current = view.scrollDOM.scrollTop
          }
        })
      })
    }

    return () => {
      view.scrollDOM.removeEventListener('scroll', handleScroll)
      saveDocumentSession(sessionKey, view.state, scrollTopRef.current, bindings)
      view.destroy()
      viewRef.current = null
      bindingsRef.current = null
    }
    // value 仅在挂载时作为初始内容；外部更新由单独 effect 处理。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: readonlyCompartment.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    })
  }, [readOnly, readonlyCompartment])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current === value) return
    if (bindingsRef.current) bindingsRef.current.suppress = true
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      selection: { anchor: Math.min(value.length, view.state.selection.main.head) },
    })
  }, [value])

  useEffect(() => {
    const view = viewRef.current
    if (!view || !reveal) return
    const docLength = view.state.doc.length
    const from = Math.max(0, Math.min(reveal.offset, docLength))
    const to = Math.min(from + Math.max(1, reveal.length), docLength)
    if (from === to) {
      consumeReveal(reveal.id)
      return
    }
    view.dispatch({
      selection: EditorSelection.range(from, to),
      effects: EditorView.scrollIntoView(from, { y: 'center' }),
    })
    view.focus()
    consumeReveal(reveal.id)
    // 同一个 id 只应在一次跳转中消费。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.id])

  return (
    <div
      ref={hostRef}
      className={`markdown-editor${className ? ` ${className}` : ''}`}
      data-markdown-editor
    />
  )
}