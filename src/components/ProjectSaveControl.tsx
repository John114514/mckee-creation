import { useEffect, useState } from 'react'
import {
  collectUnsavedDocuments,
  projectSaveStatusText,
  useProjectSaveSnapshot,
} from '../lib/projectDocuments'
import { copyText } from '../lib/clipboard'
import { formatProjectError } from '../lib/errors'
import { exportProjectCopy, saveProjectFully } from '../lib/project'

export function ProjectSaveControl() {
  const state = useProjectSaveSnapshot()
  const busy = state.phase === 'saving'
  const [copyNotice, setCopyNotice] = useState<string | null>(null)
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)

  useEffect(() => {
    if (!copyNotice) return
    const timer = setTimeout(() => setCopyNotice(null), 2500)
    return () => clearTimeout(timer)
  }, [copyNotice])

  useEffect(() => {
    if (!exportNotice) return
    const timer = setTimeout(() => setExportNotice(null), 3000)
    return () => clearTimeout(timer)
  }, [exportNotice])

  const exportCopy = async () => {
    setExportError(null)
    try {
      const report = await exportProjectCopy()
      if (report) {
        setExportNotice(`已导出 ${Math.max(1, Math.round(report.bytes / 1024))} KB`)
      }
    } catch (cause) {
      setExportError(formatProjectError(cause))
      setExportNotice('导出失败')
    }
  }

  const copyUnsaved = async () => {
    const documents = collectUnsavedDocuments()
    if (documents.length === 0) return
    const text = documents
      .map(
        (document) =>
          `=== ${document.kind} · ${document.ownerId} ===\n${document.content}`,
      )
      .join('\n\n')
    try {
      await copyText(text)
      setCopyNotice(`已复制 ${documents.length} 份`)
    } catch {
      setCopyNotice('复制失败')
    }
  }
  const title = [
    state.error,
    state.historyError ? `历史快照: ${state.historyError}` : null,
    state.phase === 'conflict'
      ? '项目里的文档 revision 已变化。请关闭并重新打开项目，避免覆盖。'
      : null,
    state.phase === 'error'
      ? '修改仍保留在内存中；修复磁盘或权限问题后点「重试」保存。'
      : null,
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <div className="save-control project-save-control">
      <button
        type="button"
        className="btn small"
        data-project-save-action="save"
        disabled={busy}
        title={title || '立即写入结构与文档；Ctrl/Cmd+S 同时写历史快照'}
        onClick={() => void saveProjectFully()}
      >
        {busy ? '保存中…' : state.phase === 'error' || state.phase === 'conflict' ? '重试' : '保存'}
      </button>
      {(state.phase === 'error' || state.phase === 'conflict') &&
        state.dirtyCount > 0 && (
          <button
            type="button"
            className="btn small ghost"
            data-project-save-action="copy-unsaved"
            title="把尚未写入 SQLite 的文档正文复制到剪贴板"
            onClick={() => void copyUnsaved()}
          >
            {copyNotice ?? '复制未保存'}
          </button>
        )}
      {(state.phase === 'error' || state.phase === 'conflict') && (
        <button
          type="button"
          className="btn small ghost"
          data-project-save-action="export-copy"
          title={
            exportError ??
            '把当前工作区（含未保存修改）导出为可重新导入的 JSON 副本'
          }
          onClick={() => void exportCopy()}
        >
          {exportNotice ?? '导出副本'}
        </button>
      )}
      <span
        className={`save-status save-status-${state.phase}`}
        data-project-save-state={state.phase}
        role="status"
        aria-live="polite"
        title={title || undefined}
      >
        {projectSaveStatusText(state)}
        {state.dirtyCount > 0 && state.phase !== 'saving'
          ? ` · ${state.dirtyCount} 份`
          : ''}
      </span>
    </div>
  )
}