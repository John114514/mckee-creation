import { useEffect, useState, type ReactNode } from 'react'
import {
  currentGateway,
  type ProjectDiagnostics,
} from '../data/gateway'
import { copyText } from '../lib/clipboard'
import { formatProjectError } from '../lib/errors'

const BACKUP_KIND_LABELS: Record<string, string> = {
  daily: '每日',
  weekly: '每周',
  manual: '手动',
  'pre-restore': '恢复前',
  'pre-import': '导入前',
  'pre-migrate': '迁移前',
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1048576).toFixed(2)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${bytes} B`
}

function formatMillis(millis: number): string {
  return new Date(millis).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}


function DiagnosticRow({
  label,
  value,
  title,
}: {
  label: string
  value: ReactNode
  title?: string
}) {
  return (
    <div className="diag-row">
      <span className="diag-label">{label}</span>
      <span className="diag-value" title={title}>
        {value}
      </span>
    </div>
  )
}

export function DiagnosticsDialog({ onClose }: { onClose: () => void }) {
  const [diagnostics, setDiagnostics] = useState<ProjectDiagnostics | null>(
    null,
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [probing, setProbing] = useState(false)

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
    setLoading(true)
    setError(null)
    void (async () => {
      try {
        const result = await currentGateway().projectDiagnostics()
        if (!cancelled) setDiagnostics(result)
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

  const probeWrite = async () => {
    setProbing(true)
    setNotice(null)
    setError(null)
    try {
      const report = await currentGateway().probeProjectWrite()
      if (report.ok) {
        setNotice(`写入检查通过 · ${report.durationMs} ms`)
      } else {
        setError(`写入检查失败：${report.error ?? '未知错误'}`)
      }
    } catch (cause) {
      setError(formatProjectError(cause))
    } finally {
      setProbing(false)
    }
  }

  const copy = async () => {
    if (!diagnostics) return
    try {
      await copyText(JSON.stringify(diagnostics, null, 2))
      setNotice('诊断信息已复制到剪贴板。')
    } catch (cause) {
      setNotice(`复制失败：${String(cause)}`)
    }
  }

  const healthy =
    diagnostics &&
    diagnostics.quickCheck === 'ok' &&
    !diagnostics.fileMissing &&
    !diagnostics.readOnly

  return (
    <div
      className="history-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="history-panel diagnostics-panel"
        role="dialog"
        aria-modal="true"
        aria-label="项目诊断"
      >
        <div className="history-head">
          <div>
            <div className="history-title">项目诊断</div>
            <div className="history-sub">
              {loading
                ? '读取中…'
                : diagnostics
                  ? `${diagnostics.path} · v${diagnostics.appVersion}`
                  : '无法读取诊断信息'}
            </div>
          </div>
          <div className="history-head-actions">
            <button
              type="button"
              className="btn small ghost"
              data-diagnostics-action="refresh"
              disabled={loading}
              onClick={() => setReloadKey((value) => value + 1)}
            >
              刷新
            </button>
            <button
              type="button"
              className="btn small ghost"
              data-diagnostics-action="probe-write"
              disabled={loading || probing}
              onClick={() => void probeWrite()}
            >
              {probing ? '检查写入…' : '写入检查'}
            </button>
            <button
              type="button"
              className="btn small ghost"
              data-diagnostics-action="copy"
              disabled={!diagnostics}
              onClick={() => void copy()}
            >
              复制诊断信息
            </button>
            <button
              type="button"
              className="search-close"
              aria-label="关闭项目诊断"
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

        {diagnostics && (
          <div className="diagnostics-body">
            <div className="diag-status">
              <span
                className={`diag-badge ${diagnostics.quickCheck === 'ok' ? 'diag-ok' : 'diag-bad'}`}
                data-diagnostics-quick-check={diagnostics.quickCheck}
              >
                完整性 {diagnostics.quickCheck === 'ok' ? '正常' : '异常'}
              </span>
              <span
                className={`diag-badge ${diagnostics.journalMode.toLowerCase() === 'wal' ? 'diag-ok' : 'diag-bad'}`}
              >
                journal {diagnostics.journalMode}
              </span>
              {diagnostics.readOnly && (
                <span className="diag-badge diag-bad">只读文件</span>
              )}
              {diagnostics.fileMissing && (
                <span className="diag-badge diag-bad">文件缺失</span>
              )}
              {healthy && <span className="diag-badge diag-ok">状态正常</span>}
            </div>

            {diagnostics.warnings.length > 0 && (
              <div className="diag-warnings" role="alert">
                {diagnostics.warnings.map((warning) => (
                  <div className="diag-warning" key={warning}>
                    {warning}
                  </div>
                ))}
              </div>
            )}

            <div className="diag-grid">
              <section className="diag-section">
                <div className="diag-section-title">文件与格式</div>
                <DiagnosticRow
                  label="项目文件"
                  value={diagnostics.path}
                  title={diagnostics.path}
                />
                <DiagnosticRow
                  label="格式 / schema"
                  value={`v${diagnostics.formatVersion} / v${diagnostics.schemaVersion}`}
                />
                <DiagnosticRow
                  label="主文件"
                  value={formatBytes(diagnostics.fileBytes)}
                />
                <DiagnosticRow
                  label="WAL / SHM"
                  value={`${formatBytes(diagnostics.walBytes)} / ${formatBytes(diagnostics.shmBytes)}`}
                />
                <DiagnosticRow
                  label="页大小 / 页数"
                  value={`${diagnostics.pageSize} B / ${diagnostics.pageCount}`}
                />
              </section>

              <section className="diag-section">
                <div className="diag-section-title">内容计数</div>
                <DiagnosticRow
                  label="书 / 卷"
                  value={`${diagnostics.bookCount} / ${diagnostics.volumeCount}`}
                />
                <DiagnosticRow
                  label="场景 / 章"
                  value={`${diagnostics.sceneCount} / ${diagnostics.chapterCount}`}
                />
                <DiagnosticRow
                  label="文档"
                  value={String(diagnostics.documentCount)}
                />
                <DiagnosticRow
                  label="历史条目 / 占用"
                  value={`${diagnostics.historyEntries} / ${formatBytes(diagnostics.historyBytes)}`}
                />
                <DiagnosticRow
                  label="回收站"
                  value={`${diagnostics.trashEntries} 条`}
                />
              </section>

              <section className="diag-section">
                <div className="diag-section-title">备份</div>
                <DiagnosticRow
                  label="备份数量"
                  value={String(diagnostics.backupCount)}
                />
                {diagnostics.lastBackup ? (
                  <>
                    <DiagnosticRow
                      label="最近备份"
                      value={formatMillis(diagnostics.lastBackup.createdAt)}
                    />
                    <DiagnosticRow
                      label="类型 / 大小"
                      value={`${BACKUP_KIND_LABELS[diagnostics.lastBackup.kind] ?? diagnostics.lastBackup.kind} / ${formatBytes(diagnostics.lastBackup.sizeBytes)}`}
                    />
                    <DiagnosticRow
                      label="备份校验"
                      value={diagnostics.lastBackup.valid ? '有效' : '无效'}
                    />
                  </>
                ) : (
                  <DiagnosticRow label="最近备份" value="还没有备份" />
                )}
              </section>
            </div>
          </div>
        )}

        <div className="history-foot">
          诊断只读检查，不修改项目。文件缺失、只读、完整性异常与 WAL 偏大时会给出提示。
        </div>
      </div>
    </div>
  )
}