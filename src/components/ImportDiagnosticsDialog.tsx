import { useEffect, useState } from 'react'
import type { WorkspaceDiagnostics } from '../data/gateway'
import { copyText } from '../lib/clipboard'

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1048576).toFixed(2)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${bytes} B`
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="diag-row">
      <span className="diag-label">{label}</span>
      <span className="diag-value" title={value}>
        {value}
      </span>
    </div>
  )
}

export function ImportDiagnosticsDialog({
  diagnostics,
  failureMessage,
  onClose,
}: {
  diagnostics: WorkspaceDiagnostics
  failureMessage?: string | null
  onClose: () => void
}) {
  const [notice, setNotice] = useState<string | null>(null)
  const writeFailed = diagnostics.ok && Boolean(failureMessage)
  const usable = diagnostics.ok && !failureMessage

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

  const copy = async () => {
    try {
      await copyText(JSON.stringify(diagnostics, null, 2))
      setNotice('导入诊断已复制到剪贴板。')
    } catch (cause) {
      setNotice(`复制失败：${String(cause)}`)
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
        className="history-panel import-diagnostics-panel"
        role="dialog"
        aria-modal="true"
        aria-label="导入诊断"
        data-import-diagnostic={usable ? 'ok' : 'fail'}
      >
        <div className="history-head">
          <div>
            <div className="history-title">导入诊断</div>
            <div className="history-sub" title={diagnostics.path}>
              {diagnostics.path}
            </div>
          </div>
          <div className="history-head-actions">
            <button
              type="button"
              className="btn small ghost"
              data-import-diagnostics-action="copy"
              onClick={() => void copy()}
            >
              复制诊断
            </button>
            <button
              type="button"
              className="search-close"
              aria-label="关闭导入诊断"
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </div>

        {notice && <div className="history-notice">{notice}</div>}

        <div className="diagnostics-body">
          <div className="diag-status">
            <span
              className={`diag-badge ${usable ? 'diag-ok' : 'diag-bad'}`}
            >
              {usable
                ? '工作区可导入'
                : writeFailed
                  ? '文件可解析，但导入写入失败'
                  : '工作区不可导入'}
            </span>
            {diagnostics.legacy && (
              <span className="diag-badge">旧格式 BookData[]</span>
            )}
            {!diagnostics.jsonValid && (
              <span className="diag-badge diag-bad">JSON 无效</span>
            )}
            {!diagnostics.booksIsArray && (
              <span className="diag-badge diag-bad">缺少 books</span>
            )}
          </div>

          {failureMessage && failureMessage !== diagnostics.error && (
            <div className="search-error" role="alert">
              导入失败：{failureMessage}
            </div>
          )}
          {diagnostics.error && (
            <div className="search-error" role="alert">
              {diagnostics.error}
            </div>
          )}
          {diagnostics.hint && (
            <div className="history-notice">{diagnostics.hint}</div>
          )}

          <div className="diag-grid">
            <section className="diag-section">
              <div className="diag-section-title">文件</div>
              <Row label="文件大小" value={formatBytes(diagnostics.bytes)} />
              <Row
                label="文件存在"
                value={diagnostics.exists ? '是' : '否'}
              />
              <Row
                label="JSON 有效"
                value={diagnostics.jsonValid ? '是' : '否'}
              />
              <Row
                label="格式"
                value={diagnostics.format ?? '旧 BookData[]'}
              />
              <Row
                label="格式版本"
                value={
                  diagnostics.formatVersion == null
                    ? '—'
                    : String(diagnostics.formatVersion)
                }
              />
            </section>

            <section className="diag-section">
              <div className="diag-section-title">dry-run 计数</div>
              <Row label="书" value={String(diagnostics.bookCount)} />
              <Row label="卷" value={String(diagnostics.volumeCount)} />
              <Row label="场景" value={String(diagnostics.sceneCount)} />
              <Row label="章" value={String(diagnostics.chapterCount)} />
              <Row label="文档" value={String(diagnostics.documentCount)} />
            </section>

            <section className="diag-section">
              <div className="diag-section-title">引用警告</div>
              {diagnostics.warnings.length === 0 ? (
                <div className="history-empty">没有引用警告。</div>
              ) : (
                diagnostics.warnings.map((warning) => (
                  <div className="diag-warning" key={warning}>
                    {warning}
                  </div>
                ))
              )}
            </section>
          </div>
        </div>

        <div className="history-foot">
          诊断只读取文件并做 dry-run，不会导入或修改任何项目。
        </div>
      </div>
    </div>
  )
}