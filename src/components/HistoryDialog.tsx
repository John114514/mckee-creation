import { useEffect, useState } from 'react'
import {
  currentGateway,
  type DocumentHistoryContent,
  type DocumentHistoryEntry,
  type HistoryCause,
} from '../data/gateway'
import { confirmDialog } from '../lib/dialog'
import { formatProjectError } from '../lib/errors'
import {
  applyRestoredDocument,
  flushProjectDocuments,
  getDocumentMeta,
} from '../lib/projectDocuments'
import { useStore } from '../store/useStore'
import { MarkdownPreview } from './MarkdownPreview'

const CAUSE_LABELS: Record<HistoryCause, string> = {
  autosave: '自动',
  manual: '手动',
  pre_migrate: '迁移前',
  pre_restore: '恢复前',
}

function formatTime(seconds: number): string {
  const date = new Date(seconds * 1000)
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function DocumentHistoryButton({
  documentId,
  title,
  onRestored,
}: {
  documentId: string
  title: string
  onRestored: (content: string) => void
}) {
  const projectMode = useStore((state) => state.source === 'sqlite-preview')
  const [open, setOpen] = useState(false)

  if (!projectMode) return null

  return (
    <>
      <button
        type="button"
        className="btn small ghost"
        data-history-action="open"
        title="查看这个文档的历史快照"
        onClick={() => setOpen(true)}
      >
        历史
      </button>
      {open && (
        <HistoryPanel
          documentId={documentId}
          title={title}
          onRestored={(content) => {
            onRestored(content)
            setOpen(false)
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function HistoryPanel({
  documentId,
  title,
  onRestored,
  onClose,
}: {
  documentId: string
  title: string
  onRestored: (content: string) => void
  onClose: () => void
}) {
  const [entries, setEntries] = useState<DocumentHistoryEntry[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [preview, setPreview] = useState<DocumentHistoryContent | null>(null)
  const [loadingList, setLoadingList] = useState(true)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pruning, setPruning] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [onClose])

  useEffect(() => {
    let cancelled = false
    setLoadingList(true)
    setEntries([])
    setPreview(null)
    setSelectedId(null)
    setError(null)
    void (async () => {
      // 先把 debounce 中的修改落盘，历史列表才能覆盖刚写的内容。
      const flushed = await flushProjectDocuments().catch(() => false)
      if (cancelled) return
      if (!flushed) {
        setError('当前文档可能还有未保存的修改；历史列表可能不包含最新内容。')
      }
      try {
        const list = await currentGateway().listDocumentHistory(documentId, 100)
        if (cancelled) return
        setEntries(list)
        if (list[0]) setSelectedId(list[0].id)
      } catch (cause) {
        if (!cancelled) setError(formatProjectError(cause))
      } finally {
        if (!cancelled) setLoadingList(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [documentId, reloadKey])

  useEffect(() => {
    if (selectedId == null) {
      setPreview(null)
      return
    }
    let cancelled = false
    setLoadingPreview(true)
    void (async () => {
      try {
        const content = await currentGateway().loadDocumentHistory(selectedId)
        if (!cancelled) {
          setPreview(content)
          setActionError(null)
        }
      } catch (cause) {
        if (!cancelled) setActionError(formatProjectError(cause))
      } finally {
        if (!cancelled) setLoadingPreview(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [selectedId])

  const restore = async () => {
    if (selectedId == null) return
    const entry = entries.find((item) => item.id === selectedId)
    if (!entry) return
    const ok = await confirmDialog({
      title: '恢复历史版本',
      message: [
        `把「${title}」恢复到 ${formatTime(entry.createdAt)} 的版本？`,
        '',
        '当前内容会先保存成一份「恢复前」历史快照，之后仍可在历史里找回。',
      ].join('\n'),
      confirmText: '恢复这一版',
    })
    if (!ok) return

    const meta = getDocumentMeta(documentId)
    if (!meta) {
      setActionError('找不到当前文档的版本信息，请重新打开项目后再试。')
      return
    }
    setBusy(true)
    setActionError(null)
    try {
      const result = await currentGateway().restoreDocumentHistory(
        entry.id,
        meta.revision,
      )
      applyRestoredDocument(result.meta)
      onRestored(result.content)
    } catch (cause) {
      setActionError(formatProjectError(cause))
    } finally {
      setBusy(false)
    }
  }

  const prune = async () => {
    const ok = await confirmDialog({
      title: '清理旧历史快照',
      message: [
        '每个文档保留：',
        '· 最近 30 份自动快照',
        '· 最近 100 份手动快照',
        '· 最近 20 份恢复前快照',
        '· 全部迁移前快照',
        '',
        '清理后不可撤销，当前正文与结构不受影响。',
      ].join('\n'),
      confirmText: '清理旧快照',
    })
    if (!ok) return
    setPruning(true)
    setActionError(null)
    setNotice(null)
    try {
      const report = await currentGateway().pruneDocumentHistory(documentId)
      setNotice(
        report.deleted > 0
          ? `已清理 ${report.deleted} 份旧快照。`
          : '没有可清理的旧快照。',
      )
      setReloadKey((value) => value + 1)
    } catch (cause) {
      setActionError(formatProjectError(cause))
    } finally {
      setPruning(false)
    }
  }

  return (
    <div
      className="history-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="history-panel"
        role="dialog"
        aria-modal="true"
        aria-label={`${title} 历史版本`}
      >
        <div className="history-head">
          <div>
            <div className="history-title">历史版本 · {title}</div>
            <div className="history-sub">
              {loadingList
                ? '读取中…'
                : `${entries.length} 份快照；Ctrl/Cmd+S 会立即写一份`}
            </div>
          </div>
          <div className="history-head-actions">
            <button
              type="button"
              className="btn small ghost"
              data-history-action="prune"
              disabled={loadingList || pruning || busy}
              onClick={() => void prune()}
            >
              {pruning ? '清理中…' : '清理旧快照'}
            </button>
            <button
              type="button"
              className="search-close"
              aria-label="关闭历史版本"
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
        {actionError && (
          <div className="search-error" role="alert">
            {actionError}
          </div>
        )}

        <div className="history-body">
          <div className="history-list">
            {!loadingList && entries.length === 0 && !error && (
              <div className="history-empty">
                还没有历史快照。打开项目后每 10 分钟或 Ctrl/Cmd+S 会写入。
              </div>
            )}
            {entries.map((entry) => (
              <button
                type="button"
                key={entry.id}
                className={`history-item${entry.id === selectedId ? ' active' : ''}`}
                data-history-id={entry.id}
                onClick={() => setSelectedId(entry.id)}
              >
                <span className="history-item-time">
                  {formatTime(entry.createdAt)}
                </span>
                <span className="history-item-meta">
                  <span className={`history-cause cause-${entry.cause}`}>
                    {CAUSE_LABELS[entry.cause]}
                  </span>
                  <span>rev {entry.revision}</span>
                  <span>{entry.wordCount} 字</span>
                </span>
              </button>
            ))}
          </div>

          <div className="history-preview">
            {loadingPreview && (
              <div className="history-empty">读取快照内容…</div>
            )}
            {!loadingPreview && preview && (
              <>
                <div className="history-preview-head">
                  <span>
                    {formatTime(preview.entry.createdAt)} · rev{' '}
                    {preview.entry.revision} · {preview.entry.wordCount} 字
                  </span>
                  <button
                    type="button"
                    className="btn small"
                    data-history-action="restore"
                    disabled={busy}
                    onClick={() => void restore()}
                  >
                    {busy ? '恢复中…' : '恢复这一版'}
                  </button>
                </div>
                <div className="history-preview-scroll">
                  <MarkdownPreview
                    text={preview.content}
                    emptyText="这一版没有内容。"
                  />
                </div>
              </>
            )}
            {!loadingPreview && !preview && entries.length > 0 && (
              <div className="history-empty">选择一份快照查看内容。</div>
            )}
          </div>
        </div>

        <div className="history-foot">
          自动快照最多保留 30 份，手动 100 份，恢复前 20 份；迁移前快照全部保留。恢复只改当前文档正文，结构、映射与关系网不会回滚。
        </div>
      </div>
    </div>
  )
}