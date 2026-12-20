import { useEffect, useState } from 'react'
import type { BackupInfo, DrillReport } from '../data/gateway'
import {
  backupKindLabel,
  formatBackupSize,
  formatBackupTime,
} from '../lib/backupMeta'
import { copyText } from '../lib/clipboard'
import { confirmDialog } from '../lib/dialog'
import { formatProjectError } from '../lib/errors'
import {
  createDrillReport,
  createProjectBackup,
  drillProjectBackup,
  exportDrillReport,
  listProjectBackups,
  restoreProjectBackup,
} from '../lib/project'

function signedDelta(value: number): string {
  return value > 0 ? `+${value}` : `${value}`
}

/** 演练状态行里的差异摘要：正文按变化/新增/缺失文档合计。 */
function drillComparisonSummary(report: DrillReport): string {
  const comparison = report.comparison
  if (!comparison) return ''
  const { documents, history, trash } = comparison
  const textChanges =
    documents.changed + documents.onlyBackup + documents.onlyCurrent
  const parts = [`正文差异 ${textChanges}`]
  if (history.entries.delta !== 0) {
    parts.push(`历史 ${signedDelta(history.entries.delta)} 条`)
  }
  if (trash.delta !== 0) {
    parts.push(`回收站 ${signedDelta(trash.delta)} 条`)
  }
  return ` · ${parts.join(' · ')}`
}

export function BackupDialog({ onClose }: { onClose: () => void }) {
  const [backups, setBackups] = useState<BackupInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [drills, setDrills] = useState<Record<string, DrillReport>>({})
  const [drillingPath, setDrillingPath] = useState<string | null>(null)

  const refresh = async () => {
    setLoading(true)
    setError(null)
    try {
      setBackups(await listProjectBackups())
    } catch (cause) {
      setError(formatProjectError(cause))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
    // 只在打开面板时读取一次；忙碌状态变化不应触发重新请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [busy, onClose])

  const makeBackup = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const backup = await createProjectBackup()
      setNotice(`已创建备份 ${backup.fileName}`)
      await refresh()
    } catch (cause) {
      setError(formatProjectError(cause))
    } finally {
      setBusy(false)
    }
  }

  const drill = async (backup: BackupInfo) => {
    setDrillingPath(backup.path)
    setError(null)
    setNotice(null)
    try {
      const report = await drillProjectBackup(backup.path)
      setDrills((previous) => ({ ...previous, [backup.path]: report }))
    } catch (cause) {
      setError(formatProjectError(cause))
    } finally {
      setDrillingPath(null)
    }
  }

  const copyDrill = async (backup: BackupInfo) => {
    const report = drills[backup.path]
    if (!report) return
    setError(null)
    try {
      const reportFile = await createDrillReport(backup, report)
      await copyText(JSON.stringify(reportFile, null, 2))
      setNotice(`已复制 ${backup.fileName} 的演练报告（含当前项目对比）。`)
    } catch (cause) {
      setError(formatProjectError(cause))
    }
  }

  const exportDrill = async (backup: BackupInfo) => {
    const report = drills[backup.path]
    if (!report) return
    setError(null)
    setNotice(null)
    try {
      const exported = await exportDrillReport(backup, report)
      if (exported) {
        setNotice(
          `已导出演练报告 ${Math.max(1, Math.round(exported.bytes / 1024))} KB。`,
        )
      }
    } catch (cause) {
      setError(formatProjectError(cause))
    }
  }

  const restore = async (backup: BackupInfo) => {
    const confirmed = await confirmDialog({
      title: '恢复备份',
      message: [
        `用「${backupKindLabel(backup.kind)} · ${formatBackupTime(
          backup.createdAt,
        )}」替换当前项目？`,
        '',
        '当前项目会先自动创建一份「恢复前」备份。',
        '恢复后未写回的结构调整会丢失，已保存文档以备份时刻为准。',
      ].join('\n'),
      confirmText: '恢复',
      cancelText: '取消',
      danger: true,
    })
    if (!confirmed) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const report = await restoreProjectBackup(backup.path)
      setNotice(
        `已恢复 ${report.restored.fileName}；恢复前项目已备份为 ${report.preRestoreBackup.fileName}`,
      )
      await refresh()
    } catch (cause) {
      setError(formatProjectError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="backup-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div className="backup-panel" role="dialog" aria-modal="true">
        <div className="backup-head">
          <div>
            <div className="backup-title">项目备份</div>
            <div className="backup-sub">
              每日自动保留 7 份、每周 4 份；恢复前会先备份当前项目。
            </div>
          </div>
          <button
            type="button"
            className="backup-close"
            aria-label="关闭备份面板"
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="backup-actions">
          <button
            type="button"
            className="btn small primary"
            data-backup-action="create"
            disabled={busy}
            onClick={() => void makeBackup()}
          >
            立即备份
          </button>
          <button
            type="button"
            className="btn small ghost"
            disabled={busy || loading}
            onClick={() => void refresh()}
          >
            刷新
          </button>
          <span className="backup-count">
            {loading ? '读取中…' : `${backups.length} 份备份`}
          </span>
        </div>

        {notice && <div className="backup-notice">{notice}</div>}
        {error && (
          <div className="backup-error" role="alert">
            {error}
          </div>
        )}

        <div className="backup-list">
          {!loading && backups.length === 0 && (
            <div className="backup-empty">
              还没有备份。首次打开有内容的项目时会自动创建每日备份。
            </div>
          )}
          {backups.map((backup) => (
            <div
              className={`backup-row${backup.valid ? '' : ' backup-row-invalid'}`}
              key={backup.path}
              data-backup-file={backup.fileName}
            >
              <div className="backup-row-main">
                <div className="backup-row-title">
                  <span className={`backup-kind backup-kind-${backup.kind}`}>
                    {backupKindLabel(backup.kind)}
                  </span>
                  <span>{formatBackupTime(backup.createdAt)}</span>
                  {!backup.valid && (
                    <span className="backup-invalid">文件无效</span>
                  )}
                </div>
                <div className="backup-row-meta">
                  {formatBackupSize(backup.sizeBytes)} · schema v
                  {backup.schemaVersion || '?'} · {backup.fileName}
                </div>
                {drills[backup.path] && (
                  <div
                    className={`backup-drill ${
                      drills[backup.path].ok
                        ? 'backup-drill-ok'
                        : 'backup-drill-fail'
                    }`}
                    data-backup-drill={
                      drills[backup.path].ok ? 'ok' : 'fail'
                    }
                  >
                    <span>
                      {drills[backup.path].ok
                        ? `演练通过 · ${drills[backup.path].bookCount} 本书 / ${drills[backup.path].sceneCount} 场景 / ${drills[backup.path].documentCount} 文档${drillComparisonSummary(drills[backup.path])} · ${drills[backup.path].durationMs} ms`
                        : `演练失败：${drills[backup.path].error ?? '未知错误'}`}
                    </span>
                    <span className="backup-drill-actions">
                      <button
                        type="button"
                        className="backup-mini-btn"
                        data-backup-action="copy-drill"
                        disabled={busy}
                        onClick={() => void copyDrill(backup)}
                      >
                        复制
                      </button>
                      <button
                        type="button"
                        className="backup-mini-btn"
                        data-backup-action="export-drill"
                        disabled={busy}
                        onClick={() => void exportDrill(backup)}
                      >
                        导出
                      </button>
                    </span>
                  </div>
                )}
              </div>
              <span className="backup-row-actions">
                <button
                  type="button"
                  className="btn small ghost"
                  data-backup-action="drill"
                  disabled={busy || drillingPath !== null || !backup.valid}
                  onClick={() => void drill(backup)}
                >
                  {drillingPath === backup.path ? '演练中…' : '演练'}
                </button>
                <button
                  type="button"
                  className="btn small"
                  data-backup-action="restore"
                  disabled={
                    busy || drillingPath !== null || !backup.valid
                  }
                  onClick={() => void restore(backup)}
                >
                  恢复
                </button>
              </span>
            </div>
          ))}
        </div>

        <div className="backup-foot">
          备份存放在项目文件旁的 `.plotloom.backups` 目录；该目录不可写时会回退到
          `%LOCALAPPDATA%\McKeeCreation\backups`。
        </div>
      </div>
    </div>
  )
}