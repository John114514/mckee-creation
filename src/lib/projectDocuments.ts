import { useSyncExternalStore } from 'react'
import {
  currentGateway,
  type DocumentMeta,
  type DocumentWrite,
  type SnapshotCause,
} from '../data/gateway'
import { useStore } from '../store/useStore'
import { findDocumentContent } from './documentContent'
import { subscribeDocumentChanges } from './documentEvents'
import { formatProjectError, isConflictError } from './errors'
import type { BookData, DocumentKind } from '../types'

export const DOCUMENT_DEBOUNCE_MS = 900
export const DOCUMENT_MAX_WAIT_MS = 4_000
export const HISTORY_INTERVAL_MS = 10 * 60 * 1000
/** 写入失败后的自动重试间隔；次数用尽后等待手动重试。 */
export const SAVE_RETRY_DELAYS_MS = [3_000, 10_000, 30_000]

export type ProjectSavePhase =
  | 'idle'
  | 'ready'
  | 'dirty'
  | 'saving'
  | 'saved'
  | 'error'
  | 'conflict'

export interface ProjectSaveSnapshot {
  phase: ProjectSavePhase
  dirtyCount: number
  savedAt: number | null
  snapshotAt: number | null
  error: string | null
  historyError: string | null
  /** 下一次自动重试的时间；没有排队重试时为 null。 */
  retryAt: number | null
  retryAttempt: number
}

interface DirtyDocument {
  documentId: string
  kind: DocumentKind
  ownerId: string
  baseRevision: number
  lastDirtyAt: number
}

const listeners = new Set<() => void>()
let snapshot: ProjectSaveSnapshot = {
  phase: 'idle',
  dirtyCount: 0,
  savedAt: null,
  snapshotAt: null,
  error: null,
  historyError: null,
  retryAt: null,
  retryAttempt: 0,
}
/** 文档元数据按 documentId 索引。 */
let metadata = new Map<string, DocumentMeta>()
/**
 * 变更事件使用的键索引。
 *
 * 场景大纲版本的变更事件带的是 versionId（同时也是 documentId），而 SQLite
 * 里的 owner_id 是 sceneId；其余文档两者一致。两种键分开索引，避免大纲版本
 * 修改找不到元数据而没有进入保存队列。
 */
let metadataByOwner = new Map<string, DocumentMeta>()
let dirty = new Map<string, DirtyDocument>()
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let maxWaitTimer: ReturnType<typeof setTimeout> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retryAttempt = 0
let historyTimer: ReturnType<typeof setInterval> | null = null
let projectActive = false
let flushChain: Promise<void> = Promise.resolve()

function documentKey(kind: DocumentKind, ownerId: string): string {
  return `${kind}:${ownerId}`
}

/** 变更事件键：大纲版本使用 versionId，其余使用 ownerId。 */
function documentOwnerKey(meta: DocumentMeta): string {
  return documentKey(
    meta.kind,
    meta.kind === 'scene_outline_version' ? meta.id : meta.ownerId,
  )
}

function indexMetadata(documents: DocumentMeta[]): void {
  metadata = new Map(documents.map((document) => [document.id, document]))
  metadataByOwner = new Map(
    documents.map((document) => [documentOwnerKey(document), document]),
  )
}

function emit(patch: Partial<ProjectSaveSnapshot>): void {
  snapshot = { ...snapshot, ...patch }
  for (const listener of listeners) listener()
}

function publish(patch: Partial<ProjectSaveSnapshot> = {}): void {
  emit({ ...patch, dirtyCount: dirty.size })
}

export function subscribeProjectSave(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getProjectSaveSnapshot(): ProjectSaveSnapshot {
  return snapshot
}

export function useProjectSaveSnapshot(): ProjectSaveSnapshot {
  return useSyncExternalStore(
    subscribeProjectSave,
    getProjectSaveSnapshot,
    getProjectSaveSnapshot,
  )
}

function clearScheduled(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (maxWaitTimer) {
    clearTimeout(maxWaitTimer)
    maxWaitTimer = null
  }
}

function clearRetry(): void {
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
}

function resetRetry(): void {
  clearRetry()
  retryAttempt = 0
}

/**
 * 为下一次失败安排自动重试；返回重试时间，次数用尽返回 null。
 * 冲突不重试，由 UI 提示重新打开项目。
 */
function planRetry(): number | null {
  if (!projectActive) return null
  const delay = SAVE_RETRY_DELAYS_MS[retryAttempt]
  if (delay === undefined) return null
  retryAttempt += 1
  clearRetry()
  const retryAt = Date.now() + delay
  retryTimer = setTimeout(() => {
    retryTimer = null
    void flushProjectDocuments()
  }, delay)
  return retryAt
}

function scheduleFlush(): void {
  if (!projectActive) return
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    clearScheduled()
    void flushProjectDocuments()
  }, DOCUMENT_DEBOUNCE_MS)
  if (!maxWaitTimer) {
    maxWaitTimer = setTimeout(() => {
      maxWaitTimer = null
      clearScheduled()
      void flushProjectDocuments()
    }, DOCUMENT_MAX_WAIT_MS)
  }
}

function markDocumentDirty(kind: DocumentKind, ownerId: string): void {
  if (!projectActive) return
  if (useStore.getState().source !== 'sqlite-preview') return
  const key = documentKey(kind, ownerId)
  const meta = metadataByOwner.get(key)
  if (!meta) return

  const now = Date.now()
  const existing = dirty.get(key)
  if (existing) {
    existing.lastDirtyAt = now
  } else {
    dirty.set(key, {
      documentId: meta.id,
      kind,
      ownerId,
      baseRevision: meta.revision,
      lastDirtyAt: now,
    })
  }

  if (snapshot.phase !== 'saving' && snapshot.phase !== 'conflict') {
    publish({ phase: 'dirty', error: null })
  } else {
    publish()
  }
  if (snapshot.phase !== 'conflict') scheduleFlush()
}

subscribeDocumentChanges((change) =>
  markDocumentDirty(change.kind, change.ownerId),
)

function restingSavePhase(): ProjectSavePhase {
  return snapshot.savedAt ? 'saved' : 'ready'
}

async function performFlush(): Promise<boolean> {
  if (dirty.size === 0) {
    resetRetry()
    publish({
      phase: restingSavePhase(),
      error: null,
      retryAt: null,
      retryAttempt: 0,
    })
    return true
  }

  const startedAt = Date.now()
  const keys: string[] = []
  const writes: DocumentWrite[] = []
  const books = useStore.getState().books

  for (const [key, entry] of dirty) {
    const found = findDocumentContent(books, entry.kind, entry.ownerId)
    if (!found) {
      // 结构被删除或该文档尚不存在于 SQLite；M2 不支持结构新建。
      dirty.delete(key)
      continue
    }
    const write: DocumentWrite = {
      documentId: entry.documentId,
      baseRevision: entry.baseRevision,
      content: found.content,
    }
    if (
      entry.kind === 'scene_outline_version' &&
      found.contentRevision !== undefined
    ) {
      write.contentRevision = found.contentRevision
    }
    writes.push(write)
    keys.push(key)
  }

  if (writes.length === 0) {
    publish({ phase: restingSavePhase() })
    return true
  }

  publish({ phase: 'saving', error: null })
  try {
    const metas = await currentGateway().saveDocuments(writes)
    const byKey = new Map<string, DocumentMeta>()
    for (const meta of metas) {
      const key = documentOwnerKey(meta)
      metadata.set(meta.id, meta)
      metadataByOwner.set(key, meta)
      byKey.set(key, meta)
    }

    for (const key of keys) {
      const meta = byKey.get(key)
      const current = dirty.get(key)
      if (!meta || !current) continue
      if (current.lastDirtyAt <= startedAt) {
        dirty.delete(key)
      } else {
        // 请求期间又改过：保留脏标记，以最新 revision 作为下一次基准。
        current.baseRevision = meta.revision
      }
    }

    const savedAt = Date.now()
    resetRetry()
    publish({
      phase: dirty.size > 0 ? 'dirty' : 'saved',
      savedAt,
      error: null,
      retryAt: null,
      retryAttempt: 0,
    })
    return true
  } catch (error) {
    const conflict = isConflictError(error)
    if (conflict) resetRetry()
    const retryAt = conflict ? null : planRetry()
    publish({
      phase: conflict ? 'conflict' : 'error',
      error: formatProjectError(error),
      retryAt,
      retryAttempt,
    })
    return false
  }
}

/**
 * 立即把当前脏文档写入 SQLite。多次调用会排队，避免同文档并发写。
 * 返回是否全部文档都已落盘。
 */
export function flushProjectDocuments(): Promise<boolean> {
  if (!projectActive) return Promise.resolve(true)
  if (useStore.getState().source !== 'sqlite-preview') {
    return Promise.resolve(true)
  }
  clearScheduled()

  let resolveTask: (value: boolean) => void = () => undefined
  const task = new Promise<boolean>((resolve) => {
    resolveTask = resolve
  })
  flushChain = flushChain
    .then(async () => {
      let ok = true
      for (let attempt = 0; attempt < 4 && dirty.size > 0; attempt++) {
        ok = await performFlush()
        if (!ok) break
      }
      const clean = ok && dirty.size === 0
      if (ok && !clean) scheduleFlush()
      resolveTask(clean)
    })
    .catch((error) => {
      publish({ phase: 'error', error: formatProjectError(error) })
      resolveTask(false)
    })
  return task
}

async function takeHistorySnapshot(
  cause: SnapshotCause,
  options: { silent?: boolean } = {},
): Promise<boolean> {
  if (!projectActive) return false
  try {
    await currentGateway().snapshotDocuments(cause)
    publish({ snapshotAt: Date.now(), historyError: null })
    return true
  } catch (error) {
    if (!options.silent) {
      publish({ historyError: formatProjectError(error) })
    }
    return false
  }
}

/** Ctrl/Cmd+S：先 flush 文档，再写一份手动历史快照。 */
export async function saveProjectNow(): Promise<boolean> {
  if (!projectActive) return false
  const flushed = await flushProjectDocuments()
  if (!flushed) return false
  await takeHistorySnapshot('manual')
  return true
}

/** 结构同步只携带“尚无 SQLite 文档”的正文；已有文档由 documents 服务负责。 */
export function buildStructurePayload(books: BookData[]): BookData[] {
  const has = (kind: DocumentKind, ownerId: string) =>
    metadataByOwner.has(documentKey(kind, ownerId))
  return books.map((book) => ({
    ...book,
    bookOutline: has('book_outline', book.id) ? '' : book.bookOutline,
    volumes: book.volumes.map((volume) => ({
      ...volume,
      volumeOutline: has('volume_outline', volume.id)
        ? ''
        : volume.volumeOutline,
      scenes: volume.scenes.map((scene) => ({
        ...scene,
        draft: has('scene_draft', scene.id) ? '' : scene.draft,
        outlineVersions: scene.outlineVersions.map((version) => ({
          ...version,
          text: has('scene_outline_version', version.id)
            ? ''
            : version.text,
        })),
      })),
      chapters: volume.chapters.map((chapter) => ({
        ...chapter,
        text: has('chapter_text', chapter.id) ? '' : chapter.text,
      })),
    })),
  }))
}

export interface DocumentIndexChanges {
  created: DocumentMeta[]
  deletedIds: string[]
}

/**
 * 结构同步后只合并文档索引增量：移除删除的文档、插入新建文档，保留已有
 * 文档的 revision 与本地脏标记；被删除文档的脏标记一并清理。
 */
export function refreshProjectDocuments(changes: DocumentIndexChanges): void {
  for (const id of changes.deletedIds) {
    const document = metadata.get(id)
    if (!document) continue
    metadata.delete(id)
    const key = documentOwnerKey(document)
    if (metadataByOwner.get(key)?.id === id) metadataByOwner.delete(key)
  }
  for (const document of changes.created) {
    metadata.set(document.id, document)
    metadataByOwner.set(documentOwnerKey(document), document)
  }
  for (const key of [...dirty.keys()]) {
    if (!metadataByOwner.has(key)) dirty.delete(key)
  }
  publish({ phase: dirty.size > 0 ? 'dirty' : restingSavePhase() })
}

/**
 * 结构同步可能新建了场景/版本/章等文档；把它们标脏一次，让保存队列把
 * 同步期间继续输入的最新正文补上。内容未变的保存会由 Rust 跳过快照。
 */
export function getDocumentMeta(documentId: string): DocumentMeta | null {
  return metadata.get(documentId) ?? null
}

export interface UnsavedDocument {
  documentId: string
  kind: DocumentKind
  ownerId: string
  content: string
}

/** 读取当前尚未落盘的文档内容，用于保存失败时人工复制/导出。 */
export function collectUnsavedDocuments(): UnsavedDocument[] {
  const books = useStore.getState().books
  const result: UnsavedDocument[] = []
  for (const entry of dirty.values()) {
    const found = findDocumentContent(books, entry.kind, entry.ownerId)
    if (!found) continue
    result.push({
      documentId: entry.documentId,
      kind: entry.kind,
      ownerId: entry.ownerId,
      content: found.content,
    })
  }
  return result
}

/**
 * 历史恢复已经把内容写回 SQLite：同步本地 revision，丢弃该文档的待保存标记，
 * 避免下一次自动保存用旧 baseRevision 覆盖。
 */
export function applyRestoredDocument(meta: DocumentMeta): void {
  metadata.set(meta.id, meta)
  const key = documentOwnerKey(meta)
  metadataByOwner.set(key, meta)
  dirty.delete(key)
  publish({
    phase: dirty.size > 0 ? 'dirty' : 'saved',
    savedAt: Date.now(),
    error: null,
  })
}

export function markDocumentsForResave(documentIds: string[]): void {
  if (documentIds.length === 0) return
  const byId = new Map(
    [...metadata.values()].map((document) => [document.id, document]),
  )
  for (const id of documentIds) {
    const document = byId.get(id)
    if (document) markDocumentDirty(document.kind, document.ownerId)
  }
}

export function initializeProjectDocuments(documents: DocumentMeta[]): void {
  disposeProjectDocuments()
  projectActive = true
  indexMetadata(documents)
  dirty = new Map()
  snapshot = {
    phase: 'ready',
    dirtyCount: 0,
    savedAt: null,
    snapshotAt: null,
    error: null,
    historyError: null,
    retryAt: null,
    retryAttempt: 0,
  }
  for (const listener of listeners) listener()

  if (typeof window !== 'undefined') {
    historyTimer = window.setInterval(() => {
      void takeHistorySnapshot('autosave', { silent: true })
    }, HISTORY_INTERVAL_MS)
  }
}

export function disposeProjectDocuments(): void {
  projectActive = false
  clearScheduled()
  resetRetry()
  if (historyTimer) {
    clearInterval(historyTimer)
    historyTimer = null
  }
  metadata = new Map()
  metadataByOwner = new Map()
  dirty = new Map()
  flushChain = Promise.resolve()
  snapshot = {
    phase: 'idle',
    dirtyCount: 0,
    savedAt: null,
    snapshotAt: null,
    error: null,
    historyError: null,
    retryAt: null,
    retryAttempt: 0,
  }
  for (const listener of listeners) listener()
}

/** 关闭项目前抓一份最终历史；失败不阻止关闭。 */
export async function snapshotProjectOnClose(): Promise<void> {
  if (!projectActive) return
  await takeHistorySnapshot('autosave', { silent: true })
}

export function projectSaveStatusText(state: ProjectSaveSnapshot): string {
  switch (state.phase) {
    case 'idle':
      return '项目未连接'
    case 'ready':
      return '文档已连接'
    case 'dirty':
      return '待保存…'
    case 'saving':
      return '保存中…'
    case 'saved':
      return state.savedAt
        ? `已保存 ${new Date(state.savedAt).toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })}`
        : '已保存'
    case 'error':
      return state.retryAt ? '保存失败 · 自动重试中' : '保存失败'
    case 'conflict':
      return '版本冲突'
  }
}