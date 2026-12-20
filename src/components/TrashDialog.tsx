import { useEffect, useMemo, useState } from 'react'
import {
  currentGateway,
  type DeletedEntityMeta,
  type TrashKind,
} from '../data/gateway'
import { confirmDialog } from '../lib/dialog'
import { formatProjectError } from '../lib/errors'
import { getTrashArchiveError } from '../lib/projectTrash'
import { flushProjectStructure } from '../lib/projectStructure'
import { useStore } from '../store/useStore'

const KIND_LABELS: Record<TrashKind, string> = {
  volume: '卷',
  segment: '场段',
  scene: '场景',
  chapter: '章',
}

function formatTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function TrashDialog({ onClose }: { onClose: () => void }) {
  const books = useStore((state) => state.books)
  const bookTitles = useMemo(
    () => new Map(books.map((book) => [book.id, book.title])),
    [books],
  )
  const [entries, setEntries] = useState<DeletedEntityMeta[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key === 'Escape' && busyId === null) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [busyId, onClose])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const list = await currentGateway().listDeletedEntities(200)
        if (!cancelled) setEntries(list)
      } catch (cause) {
        if (!cancelled) setError(formatProjectError(cause))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [reloadKey])

  useEffect(() => {
    const archiveError = getTrashArchiveError()
    if (archiveError) setError(`最近一次删除未能写入回收站：${archiveError}`)
  }, [])

  const restore = async (entry: DeletedEntityMeta) => {
    const label = `${KIND_LABELS[entry.kind]}「${entry.title}」`
    const ok = await confirmDialog({
      title: '恢复回收站条目',
      message: [
        `把${label}恢复到《${bookTitles.get(entry.bookId) ?? entry.bookId}》？`,
        '',
        '恢复会重新创建结构与文档；删除时一并清理的章映射、交汇连接、事件关联不会自动恢复。',
      ].join('\n'),
      confirmText: '恢复',
    })
    if (!ok) return

    setBusyId(entry.id)
    setError(null)
    setNotice(null)
    try {
      const loaded = await currentGateway().loadDeletedEntity(entry.id)
      let payload: unknown
      try {
        payload = JSON.parse(loaded.payload)
      } catch (cause) {
        throw new Error(`回收站快照损坏：${String(cause)}`)
      }
      const restoreError = useStore
        .getState()
        .restoreTrashedEntity(loaded.meta.bookId, loaded.meta.kind, payload)
      if (restoreError) {
        setError(restoreError)
        return
      }
      await currentGateway().deleteDeletedEntity(entry.id)
      const synced = await flushProjectStructure()
      setNotice(
        synced
          ? `已恢复${label}。`
          : `${label} 已恢复到本地，但结构写回失败；请查看项目条的状态。`,
      )
      setReloadKey((value) => value + 1)
    } catch (cause) {
      setError(formatProjectError(cause))
    } finally {
      setBusyId(null)
    }
  }

  const removeForever = async (entry: DeletedEntityMeta) => {
    const label = `${KIND_LABELS[entry.kind]}「${entry.title}」`
    const ok = await confirmDialog({
      title: '永久删除',
      message: `永久删除回收站里的${label}？此操作不可撤销。`,
      confirmText: '永久删除',
      danger: true,
    })
    if (!ok) return
    setBusyId(entry.id)
    setError(null)
    setNotice(null)
    try {
      await currentGateway().deleteDeletedEntity(entry.id)
      setNotice(`已永久删除${label}。`)
      setReloadKey((value) => value + 1)
    } catch (cause) {
      setError(formatProjectError(cause))
    } finally {
      setBusyId(null)
    }
  }

  const busy = busyId !== null

  return (
    <div
      className="history-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div
        className="history-panel trash-panel"
        role="dialog"
        aria-modal="true"
        aria-label="回收站"
      >
        <div className="history-head">
          <div>
            <div className="history-title">回收站</div>
            <div className="history-sub">
              {loading ? '读取中…' : `${entries.length} 个已删除实体`}
            </div>
          </div>
          <div className="history-head-actions">
            <button
              type="button"
              className="search-close"
              aria-label="关闭回收站"
              disabled={busy}
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </div>

        {notice && <div className="history-notice">{notice}</div>}
        {error && (
          <div className="search-error" role="alert">
            {error}
          </div>
        )}

        <div className="trash-list">
          {!loading && entries.length === 0 && !error && (
            <div className="history-empty">回收站是空的。</div>
          )}
          {entries.map((entry) => (
            <div
              className="trash-item"
              key={entry.id}
              data-trash-id={entry.id}
              data-trash-kind={entry.kind}
            >
              <span className={`trash-kind trash-kind-${entry.kind}`}>
                {KIND_LABELS[entry.kind]}
              </span>
              <div className="trash-main">
                <div className="trash-title">{entry.title}</div>
                <div className="trash-sub">
                  《{bookTitles.get(entry.bookId) ?? entry.bookId}》 ·{' '}
                  {formatTime(entry.deletedAt)}
                </div>
              </div>
              <div className="trash-actions">
                <button
                  type="button"
                  className="btn small"
                  data-trash-action="restore"
                  disabled={busy}
                  onClick={() => void restore(entry)}
                >
                  {busyId === entry.id ? '处理中…' : '恢复'}
                </button>
                <button
                  type="button"
                  className="btn small ghost danger-text"
                  data-trash-action="delete"
                  disabled={busy}
                  onClick={() => void removeForever(entry)}
                >
                  永久删除
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="history-foot">
          每本书保留最近 100 个删除实体。恢复只重建结构与文档；删除时清理的映射、连接与事件关联不会回滚。
        </div>
      </div>
    </div>
  )
}