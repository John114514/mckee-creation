import type {
  BackupInfo,
  CountComparison,
  DocumentComparison,
  DrillReport,
  HistoryComparison,
  ProjectDiagnostics,
} from '../data/gateway'

export interface DrillCurrentProject {
  path: string
  schemaVersion: number
  bookCount: number
  volumeCount: number
  sceneCount: number
  chapterCount: number
  documentCount: number
  fileBytes: number
  walBytes: number
  quickCheck: string
  historyEntries: number
  historyBytes: number
  trashEntries: number
}

export interface DrillComparison {
  schemaMatches: boolean
  backupSchemaVersion: number
  currentSchemaVersion: number
  backupBytes: number
  currentFileBytes: number
  books: { backup: number; current: number; delta: number }
  volumes: { backup: number; current: number; delta: number }
  scenes: { backup: number; current: number; delta: number }
  chapters: { backup: number; current: number; delta: number }
  documents: { backup: number; current: number; delta: number }
  /** 逐文档正文差异；备份未与当前项目比较时为 null。 */
  content: DocumentComparison | null
  history: HistoryComparison | null
  trash: CountComparison | null
}

export interface DrillReportFile {
  generatedAt: string
  backup: {
    fileName: string
    path: string
    kind: string
    createdAt: number
    sizeBytes: number
    schemaVersion: number
    valid: boolean
  }
  report: DrillReport
  /** 生成报告时的当前项目状态；项目诊断不可用时为 null。 */
  currentProject: DrillCurrentProject | null
  comparison: DrillComparison | null
}

function diff(backup: number, current: number) {
  return { backup, current, delta: current - backup }
}

function currentSnapshot(
  diagnostics: ProjectDiagnostics,
): DrillCurrentProject {
  return {
    path: diagnostics.path,
    schemaVersion: diagnostics.schemaVersion,
    bookCount: diagnostics.bookCount,
    volumeCount: diagnostics.volumeCount,
    sceneCount: diagnostics.sceneCount,
    chapterCount: diagnostics.chapterCount,
    documentCount: diagnostics.documentCount,
    fileBytes: diagnostics.fileBytes,
    walBytes: diagnostics.walBytes,
    quickCheck: diagnostics.quickCheck,
    historyEntries: diagnostics.historyEntries,
    historyBytes: diagnostics.historyBytes,
    trashEntries: diagnostics.trashEntries,
  }
}

function comparison(
  backup: BackupInfo,
  report: DrillReport,
  current: ProjectDiagnostics,
): DrillComparison {
  return {
    schemaMatches: current.schemaVersion === report.schemaVersion,
    backupSchemaVersion: report.schemaVersion,
    currentSchemaVersion: current.schemaVersion,
    backupBytes: backup.sizeBytes,
    currentFileBytes: current.fileBytes,
    books: diff(report.bookCount, current.bookCount),
    volumes: diff(report.volumeCount, current.volumeCount),
    scenes: diff(report.sceneCount, current.sceneCount),
    chapters: diff(report.chapterCount, current.chapterCount),
    documents: diff(report.documentCount, current.documentCount),
    content: report.comparison?.documents ?? null,
    history: report.comparison?.history ?? null,
    trash: report.comparison?.trash ?? null,
  }
}

export function buildDrillReport(
  backup: BackupInfo,
  report: DrillReport,
  current?: ProjectDiagnostics | null,
): DrillReportFile {
  return {
    generatedAt: new Date().toISOString(),
    backup: {
      fileName: backup.fileName,
      path: backup.path,
      kind: backup.kind,
      createdAt: backup.createdAt,
      sizeBytes: backup.sizeBytes,
      schemaVersion: backup.schemaVersion,
      valid: backup.valid,
    },
    report,
    currentProject: current ? currentSnapshot(current) : null,
    comparison: current ? comparison(backup, report, current) : null,
  }
}

export function serializeDrillReport(
  backup: BackupInfo,
  report: DrillReport,
  current?: ProjectDiagnostics | null,
): string {
  return JSON.stringify(buildDrillReport(backup, report, current), null, 2)
}

export function drillReportFileName(backup: BackupInfo): string {
  const base = backup.fileName.replace(/[\\/:*?"<>|]/g, '_')
  return `${base}.drill.json`
}