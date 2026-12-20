import { useSyncExternalStore } from 'react'
import { open as openFileDialog, save as saveFileDialog } from '@tauri-apps/plugin-dialog'
import {
  currentGateway,
  isTauriRuntime,
  type BackupInfo,
  type DocumentMeta,
  type DrillComparison,
  type DrillReport,
  type ExportReport,
  type ProjectDiagnostics,
  type TextExportReport,
  type WorkspaceDiagnostics,
  type ImportReport,
  type LibrarySummary,
  type RestoreReport,
} from '../data/gateway'
import { useStore } from '../store/useStore'
import {
  readProjectPosition,
  rememberProjectPosition,
} from './projectSessions'
import { confirmDialog } from './dialog'
import { clearDocumentSessions } from './documentSessions'
import { formatProjectError } from './errors'
import {
  disposeProjectDocuments,
  flushProjectDocuments,
  getProjectSaveSnapshot,
  initializeProjectDocuments,
  saveProjectNow as saveProjectDocumentsNow,
  snapshotProjectOnClose,
} from './projectDocuments'
import {
  disposeProjectStructure,
  flushProjectStructure,
  getProjectStructureSnapshot,
  hasPendingStructureChanges,
  initializeProjectStructure,
} from './projectStructure'
import { flushTrashArchive } from './projectTrash'
import {
  buildDrillReport,
  drillReportFileName,
  type DrillReportFile,
} from './drillReport'
import { serializeWorkspace } from './workspaceFile'
import type { BookData } from '../types'

export { formatProjectError }

export type ProjectPhase = 'idle' | 'working' | 'ready' | 'error'

export interface ProjectSnapshot {
  phase: ProjectPhase
  /** 启动时自动打开最近项目尚未结束；App 显示启动页而不是本地草稿。 */
  bootPending: boolean
  path: string | null
  summary: LibrarySummary | null
  recentPath: string | null
  message: string | null
  error: string | null
  /** 导入失败时自动生成的诊断；ProjectBar 打开对话框后清空。 */
  importDiagnostics: WorkspaceDiagnostics | null
  importFailure: string | null
}

const RECENT_KEY = 'mckee-recent-project'

const listeners = new Set<() => void>()
let snapshot: ProjectSnapshot = {
  phase: 'idle',
  bootPending: false,
  path: null,
  summary: null,
  recentPath: readRecentPath(),
  message: null,
  error: null,
  importDiagnostics: null,
  importFailure: null,
}
let initialized = false
let autoOpenAttempted = false
let positionTrackingStarted = false

function readRecentPath(): string | null {
  try {
    return localStorage.getItem(RECENT_KEY)
  } catch {
    return null
  }
}

function rememberRecent(path: string): void {
  try {
    localStorage.setItem(RECENT_KEY, path)
  } catch {
    // 最近项目只是便利信息，写入失败不影响项目本身。
  }
}

function emit(patch: Partial<ProjectSnapshot>): void {
  snapshot = { ...snapshot, ...patch }
  for (const listener of listeners) listener()
}

export function subscribeProject(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getProjectSnapshot(): ProjectSnapshot {
  return snapshot
}

export function useProjectSnapshot(): ProjectSnapshot {
  return useSyncExternalStore(
    subscribeProject,
    getProjectSnapshot,
    getProjectSnapshot,
  )
}

function startProjectPositionTracking(): void {
  if (positionTrackingStarted) return
  positionTrackingStarted = true
  let lastKey = ''
  useStore.subscribe((state) => {
    if (
      state.source !== 'sqlite-preview' ||
      !state.projectPath ||
      !state.activeBookId
    ) {
      lastKey = ''
      return
    }
    const doc = state.activeDoc
    const docKey =
      doc.type === 'chapter'
        ? `chapter:${doc.chapterId}`
        : doc.type === 'volumeOutline'
          ? `volume:${doc.volumeId}`
          : doc.type === 'sceneOutline' || doc.type === 'sceneDraft'
            ? `${doc.type}:${doc.sceneId}`
            : 'book'
    const key = [
      state.projectPath,
      state.activeBookId,
      state.activeVolumeId,
      state.selectedChapterId ?? '',
      state.selectedSceneId ?? '',
      docKey,
    ].join('\u0000')
    if (key === lastKey) return
    lastKey = key
    rememberProjectPosition(state.projectPath, {
      bookId: state.activeBookId,
      volumeId: state.activeVolumeId,
      chapterId: state.selectedChapterId,
      sceneId: state.selectedSceneId,
      activeDoc: doc,
    })
  })
}

export function initProject(): void {
  if (initialized) return
  initialized = true
  startProjectPositionTracking()
  const recentPath = readRecentPath()
  emit({ recentPath })
  if (!isTauriRuntime() || !recentPath) return
  emit({ bootPending: true })
  void autoOpenLastProject(recentPath)
}

/**
 * 桌面启动时自动打开上次项目；冒烟与基准可通过环境变量
 * `MCKEE_DISABLE_AUTO_OPEN=1` 关闭，以保持从 idle 状态开始。
 */
async function autoOpenLastProject(path: string): Promise<void> {
  if (autoOpenAttempted) {
    if (snapshot.bootPending) emit({ bootPending: false })
    return
  }
  autoOpenAttempted = true
  try {
    const info = await currentGateway().appInfo()
    if (!info.autoOpenLastProject) return
    if (snapshot.phase !== 'idle' || snapshot.recentPath !== path) return
    if (!(await currentGateway().projectFileExists(path))) {
      emit({ message: '上次项目文件不存在，已回到本地草稿' })
      return
    }
    await openRecentProject()
  } catch {
    // 自动打开失败时保留本地草稿；具体错误由打开流程自行提示。
  } finally {
    if (snapshot.bootPending) emit({ bootPending: false })
  }
}

export function projectFileName(path: string | null): string {
  if (!path) return ''
  return path.replace(/^.*[\\/]/, '')
}

export function ensureProjectExtension(path: string): string {
  return /\.plotloom$/i.test(path) ? path : `${path}.plotloom`
}

function defaultImportProjectPath(jsonPath: string): string {
  const fileName = projectFileName(jsonPath)
  const base = fileName.replace(/\.json$/i, '') || '麦基创作项目'
  return `${base}.plotloom`
}

function importSummaryMessage(report: ImportReport): string {
  const lines = [
    report.legacy ? '来源：旧版裸 JSON 数组' : '来源：麦基创作工作区',
    '',
    `书 ${report.bookCount} · 卷 ${report.volumeCount} · 场景 ${report.sceneCount} · 章 ${report.chapterCount}`,
    `文档 ${report.documentCount} · 人物 ${report.characterCount} · 地点 ${report.locationCount}`,
    `事件 ${report.eventCount} · 组织 ${report.organizationCount}`,
    `归属 ${report.membershipCount} · 人物关系 ${report.relationCount} · 交汇 ${report.connectionCount}`,
  ]
  if (report.warnings.length > 0) {
    lines.push('', `以下 ${report.warnings.length} 项引用会被跳过或修正：`)
    lines.push(...report.warnings.slice(0, 12))
    if (report.warnings.length > 12) {
      lines.push(`……另有 ${report.warnings.length - 12} 项`)
    }
  }
  lines.push('', '继续后会创建一个新的 .plotloom 项目文件。')
  return lines.join('\n')
}

async function chooseJsonFile(): Promise<string | null> {
  const selected = await openFileDialog({
    multiple: false,
    directory: false,
    title: '选择要导入的工作区 JSON',
    filters: [{ name: 'JSON 工作区', extensions: ['json'] }],
  })
  return typeof selected === 'string' ? selected : null
}

async function chooseProjectFile(): Promise<string | null> {
  const selected = await openFileDialog({
    multiple: false,
    directory: false,
    title: '打开麦基创作项目',
    filters: [{ name: '麦基创作项目', extensions: ['plotloom'] }],
  })
  return typeof selected === 'string' ? selected : null
}

async function chooseNewProjectPath(
  defaultPath: string,
): Promise<string | null> {
  const selected = await saveFileDialog({
    defaultPath,
    title: '保存麦基创作项目',
    filters: [{ name: '麦基创作项目', extensions: ['plotloom'] }],
  })
  return selected ? ensureProjectExtension(selected) : null
}

function restingPhase(): ProjectPhase {
  return useStore.getState().source === 'sqlite-preview' && snapshot.path
    ? 'ready'
    : 'idle'
}

async function detachCurrentProject(): Promise<boolean> {
  const source = useStore.getState().source
  if (
    snapshot.phase !== 'ready' &&
    source !== 'sqlite-preview' &&
    source !== 'sqlite-readonly'
  ) {
    return true
  }

  if (useStore.getState().source === 'sqlite-preview') {
    // 删除快照独立于结构同步，关闭项目前等它落盘。
    await flushTrashArchive()
    const docsSaved = await flushProjectDocuments()
    const structureSaved = await flushProjectStructure()
    const finalDocsSaved = await flushProjectDocuments()
    const pendingStructure = hasPendingStructureChanges()

    if (!docsSaved || !structureSaved || !finalDocsSaved || pendingStructure) {
      const reasons = [
        !docsSaved || !finalDocsSaved
          ? getProjectSaveSnapshot().error ?? '文档保存失败或存在 revision 冲突'
          : null,
        !structureSaved
          ? '结构同步失败'
          : pendingStructure
            ? '结构仍有未同步的修改'
            : null,
      ].filter(Boolean)
      const proceed = await confirmDialog({
        title: '内容尚未完全保存',
        message: [
          '关闭或切换项目前仍有内容未写入 SQLite：',
          '',
          ...reasons.map((reason) => `· ${reason}`),
          '',
          '继续会丢失这些未保存的修改。',
        ].join('\n'),
        confirmText: '仍然关闭',
        cancelText: '返回处理',
        danger: true,
      })
      if (!proceed) return false
    } else {
      await snapshotProjectOnClose()
    }
  }

  await currentGateway().closeLibrary()
  useStore.getState().exitSqlitePreview()
  clearDocumentSessions()
  disposeProjectDocuments()
  disposeProjectStructure()
  emit({
    phase: 'idle',
    path: null,
    summary: null,
    message: null,
    error: null,
  })
  return true
}

async function diagnoseImportFailure(
  path: string | null,
): Promise<WorkspaceDiagnostics | null> {
  if (!path) return null
  try {
    return await currentGateway().diagnoseWorkspaceImport(path)
  } catch {
    return null
  }
}

function enterProject(
  books: BookData[],
  documents: DocumentMeta[],
  summary: LibrarySummary,
): void {
  clearDocumentSessions()
  useStore
    .getState()
    .enterSqlitePreview(books, summary.path, readProjectPosition(summary.path))
  if (books.length === 0) useStore.getState().setView('shelf')
  initializeProjectDocuments(documents)
  initializeProjectStructure()
  rememberRecent(summary.path)
  emit({
    phase: 'ready',
    path: summary.path,
    summary,
    recentPath: summary.path,
    message: null,
    error: null,
    importDiagnostics: null,
    importFailure: null,
  })
}

async function loadProjectAt(
  path: string,
  workingMessage: string,
): Promise<void> {
  emit({ phase: 'working', error: null, message: workingMessage })
  try {
    if (!(await detachCurrentProject())) {
      emit({ phase: restingPhase(), message: null })
      return
    }
    const gateway = currentGateway()
    const summary = await gateway.openLibrary(path)
    let books: BookData[]
    let documents: DocumentMeta[]
    try {
      ;[books, documents] = await Promise.all([
        gateway.loadLibraryBooks(),
        gateway.loadDocumentIndex(),
      ])
    } catch (error) {
      await gateway.closeLibrary()
      throw error
    }
    enterProject(books, documents, summary)
    emit({
      phase: 'ready',
      message: summary.createdNewFile
        ? books.length === 0
          ? '已创建空项目 · 请在书架新建一本书'
          : `已创建项目 · 已写入 ${books.length} 本书`
        : `已读取 ${books.length} 本书 · ${
            summary.formatVersion
          } 版项目格式${books.length === 0 ? '（空书库）' : ''}`,
    })
  } catch (error) {
    emit({
      phase: 'error',
      error: formatProjectError(error),
      message: null,
    })
  }
}

/** 打开已有项目，或在文件选择框中定位新项目（由“导入 JSON”创建）。 */
export async function openProject(): Promise<void> {
  if (!isTauriRuntime() || snapshot.phase === 'working') return
  let path: string | null
  try {
    path = await chooseProjectFile()
  } catch (error) {
    emit({ phase: 'error', error: formatProjectError(error) })
    return
  }
  if (!path) return
  await loadProjectAt(path, '正在读取项目…')
}

/** 选择新项目路径并创建空 `.plotloom`；创建后需在书架新建一本书。 */
export async function createProject(): Promise<void> {
  if (!isTauriRuntime() || snapshot.phase === 'working') return
  let path: string | null
  try {
    path = await chooseNewProjectPath('未命名项目.plotloom')
  } catch (error) {
    emit({ phase: 'error', error: formatProjectError(error) })
    return
  }
  if (!path) return
  await loadProjectAt(path, '正在创建项目…')
}

/** 从旧 JSON 工作区创建全新的 SQLite 项目并载入临时预览。 */
export async function importWorkspace(): Promise<void> {
  if (!isTauriRuntime() || snapshot.phase === 'working') return
  let jsonPath: string | null = null
  let projectPath: string | null
  let report: ImportReport
  try {
    jsonPath = await chooseJsonFile()
    if (!jsonPath) return
    emit({ phase: 'working', error: null, message: '正在检查 JSON 工作区…' })
    const gateway = currentGateway()
    report = await gateway.previewWorkspaceImport(jsonPath)
    const confirmed = await confirmDialog({
      title: '导入工作区到新项目',
      message: importSummaryMessage(report),
      confirmText: '选择项目位置',
      cancelText: '取消',
    })
    if (!confirmed) {
      emit({ phase: restingPhase(), message: null })
      return
    }
    projectPath = await chooseNewProjectPath(defaultImportProjectPath(jsonPath))
    if (!projectPath) {
      emit({ phase: restingPhase(), message: null })
      return
    }
  } catch (error) {
    const failure = formatProjectError(error)
    const diagnostics = await diagnoseImportFailure(jsonPath)
    emit({
      phase: 'error',
      error: failure,
      message: null,
      importDiagnostics: diagnostics,
      importFailure: failure,
    })
    return
  }

  emit({ phase: 'working', message: '正在写入 SQLite 项目…' })
  try {
    if (!(await detachCurrentProject())) {
      emit({ phase: restingPhase(), message: null })
      return
    }
    const gateway = currentGateway()
    const summary = await gateway.openLibrary(projectPath)
    const createdNewFile = summary.createdNewFile
    let imported: ImportReport
    let books: BookData[]
    let documents: DocumentMeta[]
    try {
      imported = await gateway.importWorkspace(jsonPath)
      ;[books, documents] = await Promise.all([
        gateway.loadLibraryBooks(),
        gateway.loadDocumentIndex(),
      ])
    } catch (error) {
      try {
        await gateway.closeLibrary()
      } finally {
        if (createdNewFile) {
          // 只清理本次新建且仍为空的导入目标；失败时保留文件并继续报错。
          try {
            await gateway.discardEmptyProject(projectPath)
          } catch {
            // 清理失败不影响原始导入错误。
          }
        }
      }
      throw error
    }
    enterProject(books, documents, summary)
    emit({
      phase: 'ready',
      message: `已导入 ${imported.bookCount} 本书、${imported.sceneCount} 个场景、${imported.documentCount} 份文档${
        imported.warnings.length > 0
          ? `；${imported.warnings.length} 项引用已跳过`
          : ''
      }`,
    })
  } catch (error) {
    const failure = formatProjectError(error)
    const diagnostics = await diagnoseImportFailure(jsonPath)
    emit({
      phase: 'error',
      error: failure,
      message: null,
      importDiagnostics: diagnostics,
      importFailure: failure,
    })
  }
}

export async function closeProject(): Promise<void> {
  if (snapshot.phase === 'working') return
  if (
    snapshot.phase !== 'ready' &&
    useStore.getState().source !== 'sqlite-preview'
  ) {
    return
  }
  emit({ phase: 'working', error: null, message: '正在保存并关闭项目…' })
  try {
    if (!(await detachCurrentProject())) {
      emit({ phase: restingPhase(), message: null })
      return
    }
    emit({
      phase: 'idle',
      path: null,
      summary: null,
      message: '已关闭项目，恢复本地草稿',
      error: null,
      importDiagnostics: null,
      importFailure: null,
    })
  } catch (error) {
    emit({
      phase: 'error',
      error: formatProjectError(error),
      message: null,
    })
  }
}

/** Ctrl/Cmd+S 或保存按钮：结构同步 + 文档落盘 + 手动历史快照。 */
export async function saveProjectFully(): Promise<boolean> {
  if (snapshot.phase !== 'ready') return false
  const structureOk = await flushProjectStructure()
  const docsOk = await saveProjectDocumentsNow()
  return structureOk && docsOk
}

export async function listProjectBackups(): Promise<BackupInfo[]> {
  if (snapshot.phase !== 'ready') return []
  return currentGateway().listBackups()
}

function safeFileName(value: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 40)
  return cleaned || '麦基创作'
}

/**
 * 把当前工作区（含尚未落盘的正文与结构修改）导出为可重新导入的 JSON 副本。
 * 取消保存对话框时返回 null。
 */
export async function exportProjectCopy(): Promise<ExportReport | null> {
  if (snapshot.phase !== 'ready') {
    throw new Error('请先打开一个项目')
  }
  const state = useStore.getState()
  if (state.source !== 'sqlite-preview') {
    throw new Error('工作区副本导出只在桌面项目模式可用')
  }
  const stamp = new Date()
    .toISOString()
    .slice(0, 16)
    .replace(/[:T]/g, '-')
  const selected = await saveFileDialog({
    defaultPath: `${safeFileName(state.books[0]?.title ?? '麦基创作')}-副本-${stamp}.json`,
    title: '导出工作区副本',
    filters: [{ name: '麦基创作工作区 JSON', extensions: ['json'] }],
  })
  if (!selected) return null
  return currentGateway().exportWorkspaceFile(
    selected,
    serializeWorkspace(state.books),
  )
}

/** 选择并诊断一个工作区 JSON；取消对话框返回 null。不会导入或写库。 */
export async function diagnoseWorkspaceImportFile(): Promise<WorkspaceDiagnostics | null> {
  if (!isTauriRuntime() || snapshot.phase === 'working') return null
  const path = await chooseJsonFile()
  if (!path) return null
  return currentGateway().diagnoseWorkspaceImport(path)
}

/** 只读演练一份备份：完整性与读模型，不改动备份或当前项目。 */
export async function drillProjectBackup(
  backupPath: string,
): Promise<DrillReport> {
  if (snapshot.phase !== 'ready') {
    throw new Error('请先打开一个项目')
  }
  const report = await currentGateway().drillBackup(backupPath)
  if (!report.ok) return report
  return {
    ...report,
    comparison: await currentBackupComparison(backupPath),
  }
}

async function currentProjectDiagnostics(): Promise<ProjectDiagnostics | null> {
  try {
    return await currentGateway().projectDiagnostics()
  } catch {
    return null
  }
}

/** 逐文档对比备份与当前项目；备份无效或项目不可读时返回 null。 */
async function currentBackupComparison(
  backupPath: string,
): Promise<DrillComparison | null> {
  try {
    return await currentGateway().compareBackupContent(backupPath)
  } catch {
    return null
  }
}

/** 生成演练报告；若当前项目可诊断，附带当前项目状态与对比字段。 */
export async function createDrillReport(
  backup: BackupInfo,
  report: DrillReport,
): Promise<DrillReportFile> {
  const current = snapshot.phase === 'ready'
    ? await currentProjectDiagnostics()
    : null
  const comparison = current
    ? (await currentBackupComparison(backup.path)) ?? report.comparison ?? null
    : null
  return buildDrillReport(
    backup,
    { ...report, comparison },
    current,
  )
}

/** 把恢复演练报告导出为 JSON 文件；取消对话框返回 null。 */
export async function exportDrillReport(
  backup: BackupInfo,
  report: DrillReport,
): Promise<TextExportReport | null> {
  if (snapshot.phase !== 'ready') {
    throw new Error('请先打开一个项目')
  }
  const reportFile = await createDrillReport(backup, report)
  const selected = await saveFileDialog({
    defaultPath: drillReportFileName(backup),
    title: '导出恢复演练报告',
    filters: [{ name: '恢复演练报告 JSON', extensions: ['json'] }],
  })
  if (!selected) return null
  return currentGateway().exportTextFile(
    selected,
    JSON.stringify(reportFile, null, 2),
  )
}

export async function createProjectBackup(): Promise<BackupInfo> {
  if (snapshot.phase !== 'ready') {
    throw new Error('请先打开一个项目')
  }
  const structureSaved = await flushProjectStructure()
  if (!structureSaved) {
    throw new Error(
      getProjectStructureSnapshot().error ?? '结构尚未保存，无法创建备份',
    )
  }
  const flushed = await flushProjectDocuments()
  if (!flushed) {
    throw new Error(
      getProjectSaveSnapshot().error ?? '文档尚未保存，无法创建备份',
    )
  }
  const backup = await currentGateway().createBackup('manual')
  emit({
    message: `已创建手动备份 ${backup.fileName}`,
    error: null,
  })
  return backup
}

export async function restoreProjectBackup(
  backupPath: string,
): Promise<RestoreReport> {
  if (snapshot.phase !== 'ready') {
    throw new Error('请先打开一个项目')
  }
  const gateway = currentGateway()
  const structureSaved = await flushProjectStructure()
  if (!structureSaved) {
    throw new Error(
      getProjectStructureSnapshot().error ?? '结构尚未保存，无法恢复备份',
    )
  }
  const flushed = await flushProjectDocuments()
  if (!flushed) {
    throw new Error(
      getProjectSaveSnapshot().error ?? '文档尚未保存，无法恢复备份',
    )
  }

  const report = await gateway.restoreBackup(backupPath)
  let books: BookData[]
  let documents: DocumentMeta[]
  try {
    ;[books, documents] = await Promise.all([
      gateway.loadLibraryBooks(),
      gateway.loadDocumentIndex(),
    ])
  } catch (error) {
    emit({
      phase: 'error',
      error: formatProjectError(error),
      message: null,
    })
    throw error
  }

  clearDocumentSessions()
  useStore
    .getState()
    .enterSqlitePreview(
      books,
      report.summary.path,
      readProjectPosition(report.summary.path),
    )
  initializeProjectDocuments(documents)
  initializeProjectStructure()
  rememberRecent(report.summary.path)
  emit({
    phase: 'ready',
    path: report.summary.path,
    summary: report.summary,
    recentPath: report.summary.path,
    message: `已从 ${report.restored.fileName} 恢复；恢复前项目已备份为 ${report.preRestoreBackup.fileName}`,
    error: null,
  })
  return report
}

async function choosePreviewFile(): Promise<string | null> {
  const selected = await openFileDialog({
    multiple: false,
    directory: false,
    title: '只读预览项目',
    filters: [{ name: '麦基创作项目', extensions: ['plotloom'] }],
  })
  return typeof selected === 'string' ? selected : null
}

/**
 * 只读预览：生成临时 SQLite 快照并读取书籍，不获取项目锁、不写回原文件。
 * 可与另一个正在编辑的窗口并存；预览中的修改不会持久化。
 */
export async function previewProjectReadOnly(path?: string): Promise<void> {
  if (!isTauriRuntime() || snapshot.phase === 'working') return
  let target = path ?? null
  if (!target) {
    try {
      target = await choosePreviewFile()
    } catch (error) {
      emit({ phase: 'error', error: formatProjectError(error), message: null })
      return
    }
  }
  if (!target) return

  emit({ phase: 'working', error: null, message: '正在生成只读快照…' })
  try {
    if (!(await detachCurrentProject())) {
      emit({ phase: restingPhase(), message: null })
      return
    }
    const preview = await currentGateway().openLibraryPreview(target)
    clearDocumentSessions()
    useStore.getState().enterReadOnlyPreview(preview.books, preview.path)
    rememberRecent(preview.path)
    emit({
      phase: 'ready',
      path: preview.path,
      summary: {
        path: preview.path,
        bookCount: preview.bookCount,
        formatVersion: preview.formatVersion,
        uncleanShutdown: false,
        previousSessionAt: null,
        createdNewFile: false,
      },
      recentPath: preview.path,
      message: '只读预览：修改只留在内存，不会写回项目',
      error: null,
      importDiagnostics: null,
      importFailure: null,
    })
  } catch (error) {
    emit({
      phase: 'error',
      error: formatProjectError(error),
      message: null,
    })
  }
}

export async function openRecentProject(): Promise<void> {
  const path = snapshot.recentPath
  if (!path || snapshot.phase === 'working') return
  emit({ phase: 'working', error: null, message: '正在读取最近项目…' })
  try {
    if (!(await detachCurrentProject())) {
      emit({ phase: restingPhase(), message: null })
      return
    }
    const gateway = currentGateway()
    const summary = await gateway.openLibrary(path)
    let books: BookData[]
    let documents: DocumentMeta[]
    try {
      ;[books, documents] = await Promise.all([
        gateway.loadLibraryBooks(),
        gateway.loadDocumentIndex(),
      ])
    } catch (error) {
      await gateway.closeLibrary()
      throw error
    }
    enterProject(books, documents, summary)
    emit({
      phase: 'ready',
      message: `已读取 ${books.length} 本书 · ${summary.formatVersion} 版项目格式`,
    })
  } catch (error) {
    emit({
      phase: 'error',
      error: formatProjectError(error),
      message: null,
    })
  }
}

/** 关闭导入诊断对话框后清空自动诊断。 */
export function clearImportDiagnostics(): void {
  emit({ importDiagnostics: null, importFailure: null })
}

export function clearProjectError(): void {
  if (snapshot.phase !== 'error') return
  emit({ phase: restingPhase(), error: null })
}