import { useEffect, useRef, useState } from 'react'
import {
  currentGateway,
  type SearchHit,
} from '../data/gateway'
import { formatProjectError } from '../lib/errors'
import { flushProjectDocuments } from '../lib/projectDocuments'
import { requestReveal } from '../lib/reveal'
import { useStore } from '../store/useStore'
import type { DocumentKind } from '../types'

const KIND_LABELS: Record<DocumentKind, string> = {
  book_outline: '书总大纲',
  volume_outline: '卷总大纲',
  scene_outline_version: '场景大纲',
  scene_draft: '场景雏形',
  chapter_text: '章正文',
}

function HighlightedSnippet({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>
  const lowerText = text.toLowerCase()
  const lowerQuery = query.toLowerCase()
  const parts: React.ReactNode[] = []
  let cursor = 0
  let index = lowerText.indexOf(lowerQuery)
  let key = 0
  while (index >= 0) {
    if (index > cursor) parts.push(text.slice(cursor, index))
    parts.push(
      <mark key={key++}>{text.slice(index, index + query.length)}</mark>,
    )
    cursor = index + query.length
    index = lowerText.indexOf(lowerQuery, cursor)
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return <>{parts}</>
}

function openHit(hit: SearchHit, query: string, onClose: () => void): void {
  const store = useStore.getState()
  if (!store.books.some((book) => book.id === hit.bookId)) return
  store.setActiveBook(hit.bookId)
  if (hit.kind === 'book_outline') {
    store.openDocument({ type: 'bookOutline' })
  } else if (hit.kind === 'volume_outline') {
    store.openDocument({ type: 'volumeOutline', volumeId: hit.ownerId })
  } else if (hit.kind === 'chapter_text') {
    store.openDocument({ type: 'chapter', chapterId: hit.ownerId })
  } else {
    if (hit.kind === 'scene_outline_version') {
      store.setActiveOutlineVersion(hit.ownerId, hit.documentId)
    }
    store.openDocument({
      type: hit.kind === 'scene_draft' ? 'sceneDraft' : 'sceneOutline',
      sceneId: hit.ownerId,
    })
  }
  store.setView('workbench')
  if (hit.matchStart !== null && query.trim()) {
    requestReveal({
      kind: hit.kind,
      ownerId: hit.ownerId,
      versionId:
        hit.kind === 'scene_outline_version' ? hit.documentId : undefined,
      offset: hit.matchStart,
      length: query.trim().length,
      query: query.trim(),
    })
  }
  onClose()
}

export function SearchDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [onClose])

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) {
      setHits([])
      setError(null)
      setLoading(false)
      return
    }

    let cancelled = false
    setLoading(true)
    const timer = setTimeout(() => {
      void (async () => {
        // 搜索前把 debounce 中的文档落盘，避免刚写完的句子查不到。
        await flushProjectDocuments().catch(() => false)
        try {
          const result = await currentGateway().searchDocuments(trimmed, 30)
          if (cancelled) return
          setHits(result)
          setError(null)
        } catch (cause) {
          if (cancelled) return
          setHits([])
          setError(formatProjectError(cause))
        } finally {
          if (!cancelled) setLoading(false)
        }
      })()
    }, 220)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query])

  return (
    <div
      className="search-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="search-panel" role="dialog" aria-modal="true">
        <div className="search-head">
          <input
            ref={inputRef}
            className="search-input"
            data-search-input
            value={query}
            placeholder="搜索全书正文、大纲、雏形…"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && hits[0]) {
                event.preventDefault()
                openHit(hits[0], query, onClose)
              }
            }}
          />
          <span className="search-shortcut">Ctrl/⌘ ⇧ F</span>
          <button
            type="button"
            className="search-close"
            aria-label="关闭搜索"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="search-meta">
          {loading
            ? '搜索中…'
            : query.trim()
              ? `${hits.length} 条结果`
              : '输入至少 1 个字；1–2 字走 LIKE 回退，3 字以上走 trigram 索引'}
        </div>

        {error && (
          <div className="search-error" role="alert">
            {error}
          </div>
        )}

        <div className="search-results">
          {!loading && query.trim() && hits.length === 0 && !error && (
            <div className="search-empty">没有找到匹配内容。</div>
          )}
          {hits.map((hit) => (
            <button
              type="button"
              className="search-hit"
              key={hit.documentId}
              data-search-hit={hit.documentId}
              data-search-kind={hit.kind}
              onClick={() => openHit(hit, query, onClose)}
            >
              <div className="search-hit-head">
                <span className="search-kind">{KIND_LABELS[hit.kind]}</span>
                <span className="search-owner">{hit.ownerTitle}</span>
                <span className="search-book">{hit.bookTitle}</span>
              </div>
              <div className="search-snippet">
                <HighlightedSnippet text={hit.snippet} query={query.trim()} />
              </div>
            </button>
          ))}
        </div>

        <div className="search-foot">
          点击结果打开对应文档；这里只搜索已写入 SQLite 的内容。
        </div>
      </div>
    </div>
  )
}