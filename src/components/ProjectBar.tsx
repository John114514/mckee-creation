import { useEffect, useState } from 'react'
import { isTauriRuntime } from '../data/gateway'
import {
  structureStatusText,
  useProjectStructureSnapshot,
} from '../lib/projectStructure'
import { BackupDialog } from './BackupDialog'
import { SearchDialog } from './SearchDialog'
import { TrashDialog } from './TrashDialog'
import { DiagnosticsDialog } from './DiagnosticsDialog'
import { ImportDiagnosticsDialog } from './ImportDiagnosticsDialog'
import type { WorkspaceDiagnostics } from '../data/gateway'
import {
  clearImportDiagnostics,
  clearProjectError,
  closeProject,
  createProject,
  exportProjectCopy,
  diagnoseWorkspaceImportFile,
  importWorkspace,
  openProject,
  openRecentProject,
  previewProjectReadOnly,
  projectFileName,
  useProjectSnapshot,
} from '../lib/project'
import { formatProjectError } from '../lib/errors'
import { useStore } from '../store/useStore'

const COLLAPSED_KEY = 'mckee-project-bar-collapsed'

function readCollapsedPreference(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * 桌面版专用项目条。
 *
 * M1 只提供 SQLite 临时预览：可以打开/导入并浏览，但所有修改仍留在内存，
 * 关闭项目即回到原来的 localStorage 草稿。写回项目在 M2 接入。
 */
export function ProjectBar() {
  const project = useProjectSnapshot()
  const structure = useProjectStructureSnapshot()
  const [backupsOpen, setBackupsOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  const [barNotice, setBarNotice] = useState<string | null>(null)
  const [barError, setBarError] = useState<string | null>(null)
  const [importDiagnostics, setImportDiagnostics] =
    useState<WorkspaceDiagnostics | null>(null)
  const [importFailure, setImportFailure] = useState<string | null>(null)
  const [manualCollapsed, setManualCollapsed] = useState(
    readCollapsedPreference,
  )

  useEffect(() => {
    if (!project.importDiagnostics) return
    setImportDiagnostics(project.importDiagnostics)
    setImportFailure(project.importFailure)
    clearImportDiagnostics()
  }, [project.importDiagnostics, project.importFailure])

  useEffect(() => {
    if (!barNotice) return
    const timer = setTimeout(() => setBarNotice(null), 3000)
    return () => clearTimeout(timer)
  }, [barNotice])

  const ready = project.phase === 'ready'
  const readOnly = useStore((state) => state.source === 'sqlite-readonly')
  const sceneDrawer = useStore((state) => state.sceneDrawer)
  // 场景卡抽屉打开时项目栏完全隐藏，避免遮住抽屉顶部；关闭后恢复用户偏好。
  const barState: 'expanded' | 'collapsed' | 'hidden' = sceneDrawer
    ? 'hidden'
    : manualCollapsed
      ? 'collapsed'
      : 'expanded'

  const updateCollapsed = (collapsed: boolean) => {
    setManualCollapsed(collapsed)
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0')
    } catch {
      // 偏好写入失败不影响当前会话。
    }
  }

  useEffect(() => {
    if (!ready || readOnly) return
    const handleKey = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'f'
      ) {
        event.preventDefault()
        setSearchOpen(true)
      }
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [ready, readOnly])

  if (!isTauriRuntime()) return null

  const busy = project.phase === 'working'
  const title = project.path ?? undefined

  const diagnoseImport = async () => {
    setBarError(null)
    try {
      const diagnostics = await diagnoseWorkspaceImportFile()
      if (diagnostics) {
        setImportFailure(null)
        setImportDiagnostics(diagnostics)
      }
    } catch (cause) {
      setBarError(formatProjectError(cause))
      setBarNotice('导入诊断失败')
    }
  }

  const exportCopy = async () => {
    setBarError(null)
    try {
      const report = await exportProjectCopy()
      if (report) {
        setBarNotice(
          `已导出 ${Math.max(1, Math.round(report.bytes / 1024))} KB`,
        )
      }
    } catch (cause) {
      setBarError(formatProjectError(cause))
      setBarNotice('导出失败')
    }
  }

  return (
    <>
    <div
      className={`project-bar project-bar-${project.phase} project-bar-${barState}`}
      data-project-phase={project.phase}
      data-project-bar-state={barState}
      data-project-path={project.path ?? ''}
    >
      <span className="project-badge">SQLite</span>

      {barState === 'collapsed' ? (
        <>
          <span className="project-collapsed-label">项目栏已收起</span>
          <span className="project-spacer" />
          <button
            type="button"
            className="btn small ghost project-bar-expand"
            data-project-action="expand-project-bar"
            onClick={() => updateCollapsed(false)}
          >
            展开项目栏
          </button>
        </>
      ) : ready && readOnly ? (
        <>
          <span className="project-file" title={title}>
            {projectFileName(project.path)}
          </span>
          <span className="project-meta">
            {project.summary?.bookCount ?? 0} 本书 · 格式 v
            {project.summary?.formatVersion ?? 1}
          </span>
          <span
            className="project-readonly-badge"
            data-project-readonly="true"
          >
            只读预览 · 不写回项目
          </span>
          {project.message && (
            <span className="project-message" title={project.message}>
              {project.message}
            </span>
          )}
          <span className="project-spacer" />
          <button
            type="button"
            className="btn small"
            data-project-action="close-preview"
            disabled={busy}
            onClick={() => void closeProject()}
          >
            关闭预览
          </button>
        </>
      ) : ready ? (
        <>
          <span className="project-file" title={title}>
            {projectFileName(project.path)}
          </span>
          <span className="project-meta">
            {project.summary?.bookCount ?? 0} 本书 · 格式 v
            {project.summary?.formatVersion ?? 1}
          </span>
          <span className="project-readonly">文档与结构自动保存</span>
          <span
            className={`project-structure-status project-structure-${structure.phase}`}
            data-project-structure-state={structure.phase}
            data-project-structure-mode={structure.lastMode ?? ''}
            title={
              structure.error ??
              (structure.warnings.length > 0
                ? structure.warnings.join('\n')
                : undefined)
            }
          >
            {structureStatusText(structure)}
            {structure.warnings.length > 0 ? ` · ${structure.warnings.length} 项警告` : ''}
          </span>
          {project.message && (
            <span className="project-message" title={project.message}>
              {project.message}
            </span>
          )}
          {barNotice && (
            <span className="project-message" title={barError ?? undefined}>
              {barNotice}
            </span>
          )}
          {project.summary?.uncleanShutdown && (
            <button
              type="button"
              className="project-recovery"
              data-project-action="recovery"
              title={[
                project.summary.previousSessionAt
                  ? `上次会话开始于 ${new Date(
                      project.summary.previousSessionAt * 1000,
                    ).toLocaleString('zh-CN')}`
                  : '上次会话没有正常关闭',
                '项目已按 SQLite 日志恢复。建议运行诊断或检查备份。',
              ].join('\n')}
              onClick={() => setDiagnosticsOpen(true)}
            >
              上次异常退出 · 诊断
            </button>
          )}
          <span className="project-spacer" />
          <button
            type="button"
            className="btn small ghost"
            data-project-action="search"
            disabled={busy}
            onClick={() => setSearchOpen(true)}
          >
            搜索
          </button>
          <button
            type="button"
            className="btn small ghost"
            data-project-action="backups"
            disabled={busy}
            onClick={() => setBackupsOpen(true)}
          >
            备份
          </button>
          <button
            type="button"
            className="btn small ghost"
            data-project-action="trash"
            disabled={busy}
            onClick={() => setTrashOpen(true)}
          >
            回收站
          </button>
          <button
            type="button"
            className="btn small ghost"
            data-project-action="diagnostics"
            disabled={busy}
            onClick={() => setDiagnosticsOpen(true)}
          >
            诊断
          </button>
          <button
            type="button"
            className="btn small ghost"
            data-project-action="export-copy"
            disabled={busy}
            title="把当前工作区导出为可重新导入的 JSON 副本"
            onClick={() => void exportCopy()}
          >
            导出
          </button>
          <button
            type="button"
            className="btn small ghost"
            data-project-action="import"
            disabled={busy}
            onClick={() => void importWorkspace()}
          >
            导入 JSON
          </button>
          <button
            type="button"
            className="btn small ghost"
            data-project-action="import-diagnostics"
            disabled={busy}
            title="只读检查工作区 JSON，不导入"
            onClick={() => void diagnoseImport()}
          >
            导入诊断
          </button>
          <button
            type="button"
            className="btn small ghost"
            data-project-action="create"
            disabled={busy}
            title="选择保存位置，创建新的空 .plotloom 项目"
            onClick={() => void createProject()}
          >
            新建项目
          </button>
          <button
            type="button"
            className="btn small"
            data-project-action="close"
            disabled={busy}
            onClick={() => void closeProject()}
          >
            关闭项目
          </button>
          <button
            type="button"
            className="btn small ghost project-bar-collapse"
            data-project-action="collapse-project-bar"
            disabled={busy}
            title="收起项目栏，给编辑区留出空间"
            onClick={() => updateCollapsed(true)}
          >
            收起
          </button>
        </>
      ) : (
        <>
          <span className="project-file">
            {busy
              ? project.message ?? '正在处理…'
              : project.phase === 'error'
                ? '项目操作失败'
                : '未打开 SQLite 项目'}
          </span>
          {!busy && project.recentPath && (
            <>
              <button
                type="button"
                className="project-recent"
                data-project-action="recent"
                title={project.recentPath}
                onClick={() => void openRecentProject()}
              >
                最近：{projectFileName(project.recentPath)}
              </button>
              <button
                type="button"
                className="btn small ghost"
                data-project-action="preview-recent"
                title="不获取写锁，生成临时快照后浏览"
                disabled={busy}
                onClick={() =>
                  void previewProjectReadOnly(project.recentPath ?? undefined)
                }
              >
                只读打开
              </button>
            </>
          )}
          {!busy && project.message && (
            <span className="project-message">{project.message}</span>
          )}
          <span className="project-spacer" />
          <button
            type="button"
            className="btn small primary"
            data-project-action="create"
            disabled={busy}
            title="选择保存位置，创建空 .plotloom 项目"
            onClick={() => void createProject()}
          >
            新建项目
          </button>
          <button
            type="button"
            className="btn small"
            data-project-action="open"
            disabled={busy}
            onClick={() => void openProject()}
          >
            打开项目
          </button>
          <button
            type="button"
            className="btn small ghost"
            data-project-action="preview"
            title="选择项目文件，只读浏览；不使用写锁"
            disabled={busy}
            onClick={() => void previewProjectReadOnly()}
          >
            只读预览
          </button>
          <button
            type="button"
            className="btn small ghost"
            data-project-action="import"
            disabled={busy}
            onClick={() => void importWorkspace()}
          >
            导入 JSON
          </button>
          <button
            type="button"
            className="btn small ghost"
            data-project-action="import-diagnostics"
            disabled={busy}
            title="只读检查工作区 JSON，不导入"
            onClick={() => void diagnoseImport()}
          >
            导入诊断
          </button>
          <button
            type="button"
            className="btn small ghost project-bar-collapse"
            data-project-action="collapse-project-bar"
            disabled={busy}
            title="收起项目栏，给编辑区留出空间"
            onClick={() => updateCollapsed(true)}
          >
            收起
          </button>
        </>
      )}

      {busy && <span className="project-busy" aria-hidden="true" />}
      {project.error && (
        <span className="project-error" role="alert" title={project.error}>
          {project.error}
          {project.error.includes('另一个麦基创作窗口') && (
            <span className="project-error-hint">
              关闭另一个窗口后点「最近」重试
            </span>
          )}
          <button
            type="button"
            className="project-error-dismiss"
            aria-label="关闭错误提示"
            onClick={clearProjectError}
          >
            ×
          </button>
        </span>
      )}
    </div>
    {backupsOpen && <BackupDialog onClose={() => setBackupsOpen(false)} />}
    {searchOpen && <SearchDialog onClose={() => setSearchOpen(false)} />}
    {trashOpen && <TrashDialog onClose={() => setTrashOpen(false)} />}
    {diagnosticsOpen && (
      <DiagnosticsDialog onClose={() => setDiagnosticsOpen(false)} />
    )}
    {importDiagnostics && (
      <ImportDiagnosticsDialog
        diagnostics={importDiagnostics}
        failureMessage={importFailure}
        onClose={() => {
          setImportDiagnostics(null)
          setImportFailure(null)
        }}
      />
    )}
    </>
  )
}