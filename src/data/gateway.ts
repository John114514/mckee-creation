import { invoke } from '@tauri-apps/api/core'
import type {
  Act,
  ActKind,
  BookData,
  Chapter,
  Character,
  CharacterRelation,
  Connection,
  DocumentKind,
  FreeZone,
  LineData,
  LocationData,
  Membership,
  Organization,
  Scene,
  Segment,
  StoryEvent,
  VolumeData,
} from '../types'

/**
 * 麦基创作的持久化边界。
 *
 * 正式版由 Tauri/Rust/SQLite 实现；Web 原型仍由现有 Zustand/localStorage
 * 适配器实现。UI 只依赖这些 DTO，不直接接触 SQL 或文件句柄。
 */

export interface LibrarySummary {
  path: string
  bookCount: number
  formatVersion: number
  uncleanShutdown: boolean
  previousSessionAt: number | null
  createdNewFile: boolean
}

export interface AppInfo {
  name: string
  version: string
  schemaVersion: number
  /** 桌面启动时是否自动打开最近项目；冒烟/基准可关闭。 */
  autoOpenLastProject: boolean
}

export interface ExportReport {
  path: string
  bytes: number
  bookCount: number
}

export interface TextExportReport {
  path: string
  bytes: number
}

export interface PreviewProject {
  path: string
  bookCount: number
  formatVersion: number
  books: BookData[]
  documents: DocumentMeta[]
}

export interface WorkspaceDiagnostics {
  ok: boolean
  path: string
  exists: boolean
  bytes: number
  jsonValid: boolean
  format: string | null
  formatVersion: number | null
  legacy: boolean
  booksIsArray: boolean
  bookCount: number
  volumeCount: number
  sceneCount: number
  chapterCount: number
  documentCount: number
  warnings: string[]
  error: string | null
  hint: string | null
}

export interface ImportReport {
  legacy: boolean
  bookCount: number
  volumeCount: number
  sceneCount: number
  chapterCount: number
  documentCount: number
  characterCount: number
  locationCount: number
  eventCount: number
  organizationCount: number
  membershipCount: number
  relationCount: number
  connectionCount: number
  warnings: string[]
}

export interface DocumentMeta {
  id: string
  kind: DocumentKind
  ownerId: string
  revision: number
  wordCount: number
  updatedAt: number
}

export interface DocumentWrite {
  documentId: string
  baseRevision: number
  content: string
  contentRevision?: number
}

export interface SnapshotReport {
  inserted: number
}

export type HistoryCause = 'autosave' | 'manual' | 'pre_migrate' | 'pre_restore'

export interface DocumentHistoryEntry {
  id: number
  documentId: string
  revision: number
  wordCount: number
  cause: HistoryCause
  /** Unix 秒 */
  createdAt: number
}

export interface DocumentHistoryContent {
  entry: DocumentHistoryEntry
  content: string
}

export interface DocumentHistoryRestore {
  meta: DocumentMeta
  content: string
}

export interface PruneHistoryReport {
  deleted: number
}

export type TrashKind = 'volume' | 'segment' | 'scene' | 'chapter'

export interface DeletedEntityMeta {
  id: number
  bookId: string
  volumeId: string | null
  kind: TrashKind
  title: string
  /** Unix 秒 */
  deletedAt: number
}

export interface DeletedEntityPayload {
  meta: DeletedEntityMeta
  payload: string
}

export interface ArchiveDeletedEntity {
  bookId: string
  volumeId?: string | null
  kind: TrashKind
  title: string
  payload: string
}

export interface CountComparison {
  backup: number
  current: number
  delta: number
}

export interface HistoryComparison {
  entries: CountComparison
  bytes: CountComparison
}

export type DocumentChangeKind = 'changed' | 'onlyBackup' | 'onlyCurrent'

export interface DocumentDiffSample {
  documentId: string
  kind: string
  ownerId: string
  title: string
  change: DocumentChangeKind
  backupChars: number
  currentChars: number
  backupRevision: number
  currentRevision: number
}

export interface DocumentComparison {
  backup: number
  current: number
  delta: number
  unchanged: number
  changed: number
  onlyBackup: number
  onlyCurrent: number
  backupChars: number
  currentChars: number
  charDelta: number
  backupWords: number
  currentWords: number
  wordDelta: number
  samples: DocumentDiffSample[]
  samplesTruncated: boolean
}

export interface DrillComparison {
  documents: DocumentComparison
  history: HistoryComparison
  trash: CountComparison
}

export interface DrillReport {
  ok: boolean
  durationMs: number
  schemaVersion: number
  quickCheck: string
  bookCount: number
  volumeCount: number
  sceneCount: number
  chapterCount: number
  documentCount: number
  /** 正文与大纲合计字符数（不含历史快照）。 */
  documentChars: number
  wordCount: number
  historyEntries: number
  historyBytes: number
  trashEntries: number
  /** 与当前打开项目逐文档对比；演练阶段尚未比较时为 null。 */
  comparison: DrillComparison | null
  error: string | null
}

export interface WriteProbeReport {
  ok: boolean
  durationMs: number
  error: string | null
}

export interface ProjectDiagnostics {
  path: string
  appVersion: string
  formatVersion: number
  schemaVersion: number
  journalMode: string
  pageSize: number
  pageCount: number
  fileBytes: number
  walBytes: number
  shmBytes: number
  fileMissing: boolean
  readOnly: boolean
  quickCheck: string
  bookCount: number
  volumeCount: number
  sceneCount: number
  chapterCount: number
  documentCount: number
  historyEntries: number
  historyBytes: number
  trashEntries: number
  backupCount: number
  lastBackup: BackupInfo | null
  warnings: string[]
}

export type SnapshotCause = 'autosave' | 'manual'

export type BackupKind =
  | 'daily'
  | 'weekly'
  | 'manual'
  | 'pre-restore'
  | 'pre-import'
  | 'pre-migrate'

export interface BackupInfo {
  fileName: string
  path: string
  /** Unix 毫秒 */
  createdAt: number
  sizeBytes: number
  kind: BackupKind
  schemaVersion: number
  valid: boolean
}

export interface RestoreReport {
  summary: LibrarySummary
  preRestoreBackup: BackupInfo
  restored: BackupInfo
}

export interface StructureSyncReport {
  createdDocuments: number
  deletedDocuments: number
  /** 本次新建的文档 id，供保存队列标记待补写。 */
  createdDocumentIds: string[]
  /** 仅新建文档的元数据；不再回传整库文档索引。 */
  createdDocumentMetas: DocumentMeta[]
  /** 本次删除的文档 id；前端从本地索引中移除。 */
  deletedDocumentIds: string[]
  warnings: string[]
}

/** 起承转合批量调整，用于同类唯一索引下的互换。 */
export interface ActKindAssignment {
  actId: string
  kind: ActKind
}

/**
 * 细粒度结构命令：场景增删改与章映射各自独立提交。
 *
 * 前端只在能证明“结构差异全部落在这三类实体”时使用；其余结构变化仍走
 * `syncStructure` 整库快照。
 */
export type StructureEdit =
  | { kind: 'saveScene'; bookId: string; volumeId: string; scene: Scene }
  | { kind: 'deleteScene'; bookId: string; sceneId: string }
  | { kind: 'saveChapter'; bookId: string; volumeId: string; chapter: Chapter }
  | { kind: 'deleteChapter'; bookId: string; chapterId: string }
  | { kind: 'saveVolume'; bookId: string; volume: VolumeData }
  | { kind: 'deleteVolume'; bookId: string; volumeId: string }
  | { kind: 'saveAct'; bookId: string; volumeId: string; act: Act }
  | { kind: 'deleteAct'; bookId: string; actId: string }
  | { kind: 'saveProtagonist'; bookId: string; protagonistId?: string }
  | { kind: 'saveSubline'; bookId: string; volumeId: string; line: LineData }
  | { kind: 'deleteSubline'; bookId: string; lineId: string }
  | {
      kind: 'saveSublineAct'
      bookId: string
      volumeId: string
      lineId: string
      act: Act
    }
  | { kind: 'deleteSublineAct'; bookId: string; actId: string }
  | {
      kind: 'saveBookMeta'
      bookId: string
      title: string
      subtitle: string
      genre: string
      targetWords: number
    }
  | {
      kind: 'saveActKinds'
      bookId: string
      volumeId: string
      assignments: ActKindAssignment[]
    }
  | {
      kind: 'saveSublineActKinds'
      bookId: string
      lineId: string
      assignments: ActKindAssignment[]
    }
  | { kind: 'saveFreeZone'; bookId: string; volumeId: string; freeZone: FreeZone }
  | {
      kind: 'saveSegment'
      bookId: string
      volumeId: string
      actId: string
      segment: Segment
    }
  | { kind: 'deleteSegment'; bookId: string; segmentId: string }
  | { kind: 'saveCharacter'; bookId: string; character: Character }
  | { kind: 'deleteCharacter'; bookId: string; characterId: string }
  | { kind: 'saveLocation'; bookId: string; location: LocationData }
  | { kind: 'deleteLocation'; bookId: string; locationId: string }
  | { kind: 'saveEvent'; bookId: string; event: StoryEvent }
  | { kind: 'deleteEvent'; bookId: string; eventId: string }
  | { kind: 'saveConnection'; bookId: string; connection: Connection }
  | { kind: 'deleteConnection'; bookId: string; connectionId: string }
  | { kind: 'saveOrganization'; bookId: string; organization: Organization }
  | { kind: 'deleteOrganization'; bookId: string; organizationId: string }
  | { kind: 'saveMembership'; bookId: string; membership: Membership }
  | { kind: 'deleteMembership'; bookId: string; membershipId: string }
  | {
      kind: 'saveCharacterRelation'
      bookId: string
      relation: CharacterRelation
    }
  | { kind: 'deleteCharacterRelation'; bookId: string; relationId: string }

/** 实体命令落盘后回填 `entities_hash` 所需的书籍级快照。 */
export interface BookEntitiesData {
  bookId: string
  protagonistId?: string
  characters: Character[]
  locations: LocationData[]
  events: StoryEvent[]
  organizations: Organization[]
  memberships: Membership[]
  characterRelations: CharacterRelation[]
  connections: Connection[]
}

export interface SearchHit {
  documentId: string
  kind: DocumentKind
  ownerId: string
  bookId: string
  bookTitle: string
  ownerTitle: string
  snippet: string
  wordCount: number
  matchStart: number | null
}

export interface LibraryGateway {
  readonly kind: 'tauri' | 'web-prototype'
  projectFileExists(path: string): Promise<boolean>
  appInfo(): Promise<AppInfo>
  openLibrary(path: string): Promise<LibrarySummary>
  openLibraryPreview(path: string): Promise<PreviewProject>
  discardEmptyProject(path: string): Promise<boolean>
  closeLibrary(): Promise<void>
  libraryStatus(): Promise<LibrarySummary | null>
  loadLibraryBooks(): Promise<BookData[]>
  loadDocumentIndex(): Promise<DocumentMeta[]>
  saveDocuments(documents: DocumentWrite[]): Promise<DocumentMeta[]>
  syncStructure(books: BookData[]): Promise<StructureSyncReport>
  applyStructureEdits(
    edits: StructureEdit[],
    bookEntities: BookEntitiesData[],
  ): Promise<StructureSyncReport>
  searchDocuments(query: string, limit?: number): Promise<SearchHit[]>
  snapshotDocuments(cause: SnapshotCause): Promise<SnapshotReport>
  listDocumentHistory(
    documentId: string,
    limit?: number,
  ): Promise<DocumentHistoryEntry[]>
  loadDocumentHistory(historyId: number): Promise<DocumentHistoryContent>
  restoreDocumentHistory(
    historyId: number,
    baseRevision: number,
  ): Promise<DocumentHistoryRestore>
  pruneDocumentHistory(documentId: string): Promise<PruneHistoryReport>
  archiveDeletedEntity(entity: ArchiveDeletedEntity): Promise<DeletedEntityMeta>
  listDeletedEntities(limit?: number): Promise<DeletedEntityMeta[]>
  loadDeletedEntity(id: number): Promise<DeletedEntityPayload>
  deleteDeletedEntity(id: number): Promise<void>
  projectDiagnostics(): Promise<ProjectDiagnostics>
  probeProjectWrite(): Promise<WriteProbeReport>
  drillBackup(backupPath: string): Promise<DrillReport>
  compareBackupContent(backupPath: string): Promise<DrillComparison>
  listBackups(): Promise<BackupInfo[]>
  createBackup(kind: 'manual'): Promise<BackupInfo>
  restoreBackup(backupPath: string): Promise<RestoreReport>
  previewWorkspaceImport(path: string): Promise<ImportReport>
  diagnoseWorkspaceImport(path: string): Promise<WorkspaceDiagnostics>
  importWorkspace(path: string): Promise<ImportReport>
  exportWorkspaceFile(path: string, contents: string): Promise<ExportReport>
  exportTextFile(path: string, contents: string): Promise<TextExportReport>
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as Window & { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__ === 'object'
  )
}

export const tauriLibraryGateway: LibraryGateway = {
  kind: 'tauri',
  projectFileExists: (path) =>
    invoke<boolean>('project_file_exists', { path }),
  appInfo: () => invoke<AppInfo>('app_info'),
  openLibrary: (path) => invoke<LibrarySummary>('open_library', { path }),
  openLibraryPreview: (path) =>
    invoke<PreviewProject>('preview_library', { path }),
  discardEmptyProject: (path) =>
    invoke<boolean>('discard_empty_project', { path }),
  closeLibrary: () => invoke<void>('close_library'),
  libraryStatus: () => invoke<LibrarySummary | null>('library_status'),
  loadLibraryBooks: () => invoke<BookData[]>('load_library_books'),
  loadDocumentIndex: () => invoke<DocumentMeta[]>('load_document_index'),
  saveDocuments: (documents) =>
    invoke<DocumentMeta[]>('save_documents', { documents }),
  syncStructure: (books) =>
    invoke<StructureSyncReport>('sync_structure', { books }),
  applyStructureEdits: (edits, bookEntities) =>
    invoke<StructureSyncReport>('apply_structure_edits', {
      edits,
      bookEntities,
    }),
  searchDocuments: (query, limit = 30) =>
    invoke<SearchHit[]>('search_documents', { query, limit }),
  snapshotDocuments: (cause) =>
    invoke<SnapshotReport>('snapshot_documents', { cause }),
  listDocumentHistory: (documentId, limit = 100) =>
    invoke<DocumentHistoryEntry[]>('list_document_history', {
      documentId,
      limit,
    }),
  loadDocumentHistory: (historyId) =>
    invoke<DocumentHistoryContent>('load_document_history', { historyId }),
  restoreDocumentHistory: (historyId, baseRevision) =>
    invoke<DocumentHistoryRestore>('restore_document_history', {
      historyId,
      baseRevision,
    }),
  pruneDocumentHistory: (documentId) =>
    invoke<PruneHistoryReport>('prune_document_history', { documentId }),
  archiveDeletedEntity: (entity) =>
    invoke<DeletedEntityMeta>('archive_deleted_entity', {
      bookId: entity.bookId,
      volumeId: entity.volumeId ?? null,
      kind: entity.kind,
      title: entity.title,
      payload: entity.payload,
    }),
  listDeletedEntities: (limit = 200) =>
    invoke<DeletedEntityMeta[]>('list_deleted_entities', { limit }),
  loadDeletedEntity: (id) =>
    invoke<DeletedEntityPayload>('load_deleted_entity', { id }),
  deleteDeletedEntity: (id) =>
    invoke<void>('delete_deleted_entity', { id }),
  projectDiagnostics: () =>
    invoke<ProjectDiagnostics>('project_diagnostics'),
  probeProjectWrite: () =>
    invoke<WriteProbeReport>('probe_project_write'),
  drillBackup: (backupPath) =>
    invoke<DrillReport>('drill_backup', { backupPath }),
  compareBackupContent: (backupPath) =>
    invoke<DrillComparison>('compare_backup_content', { backupPath }),
  listBackups: () => invoke<BackupInfo[]>('list_backups'),
  createBackup: (kind) => invoke<BackupInfo>('create_backup', { kind }),
  restoreBackup: (backupPath) =>
    invoke<RestoreReport>('restore_backup', { backupPath }),
  previewWorkspaceImport: (path) =>
    invoke<ImportReport>('preview_workspace_import', { path }),
  diagnoseWorkspaceImport: (path) =>
    invoke<WorkspaceDiagnostics>('diagnose_workspace_import', { path }),
  importWorkspace: (path) => invoke<ImportReport>('import_workspace', { path }),
  exportWorkspaceFile: (path, contents) =>
    invoke<ExportReport>('export_workspace_file', { path, contents }),
  exportTextFile: (path, contents) =>
    invoke<TextExportReport>('export_text_file', { path, contents }),
}

/**
 * Web 原型适配器只暴露“未迁移”状态；现有 localStorage 逻辑仍由
 * useStore 持有，待 M3 才替换为真实 Repository。
 */
export const webPrototypeGateway: LibraryGateway = {
  kind: 'web-prototype',
  projectFileExists: async () => false,
  appInfo: async () => ({
    name: '麦基创作（浏览器原型）',
    version: '0.2.0-web',
    schemaVersion: 0,
    autoOpenLastProject: false,
  }),
  openLibrary: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  openLibraryPreview: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  discardEmptyProject: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  closeLibrary: async () => undefined,
  libraryStatus: async () => null,
  loadLibraryBooks: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  loadDocumentIndex: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  saveDocuments: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  syncStructure: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  applyStructureEdits: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  searchDocuments: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  snapshotDocuments: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  listDocumentHistory: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  loadDocumentHistory: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  restoreDocumentHistory: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  pruneDocumentHistory: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  archiveDeletedEntity: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  listDeletedEntities: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  loadDeletedEntity: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  deleteDeletedEntity: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  projectDiagnostics: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  probeProjectWrite: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  drillBackup: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  compareBackupContent: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  listBackups: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  createBackup: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  restoreBackup: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  previewWorkspaceImport: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  diagnoseWorkspaceImport: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  importWorkspace: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  exportWorkspaceFile: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
  exportTextFile: async () => {
    throw new Error('浏览器原型尚未接入 SQLite 项目文件')
  },
}

export function currentGateway(): LibraryGateway {
  return isTauriRuntime() ? tauriLibraryGateway : webPrototypeGateway
}