import { useSyncExternalStore } from 'react'
import { currentGateway } from '../data/gateway'
import { useStore } from '../store/useStore'
import { structureFingerprint } from './documentContent'
import { formatProjectError } from './errors'
import {
  buildStructurePayload,
  flushProjectDocuments,
  markDocumentsForResave,
  refreshProjectDocuments,
} from './projectDocuments'
import {
  planStructureEdits,
  snapshotStructure,
  type StructureSnapshot,
} from './structureEdits'

export const STRUCTURE_DEBOUNCE_MS = 700

export type StructurePhase =
  | 'idle'
  | 'synced'
  | 'dirty'
  | 'saving'
  | 'saved'
  | 'error'

export interface ProjectStructureSnapshot {
  phase: StructurePhase
  lastSavedAt: number | null
  error: string | null
  warnings: string[]
  /** 最近一次成功落盘走的是细粒度命令还是整库快照。 */
  lastMode: 'command' | 'snapshot' | null
}

const listeners = new Set<() => void>()
let snapshot: ProjectStructureSnapshot = {
  phase: 'idle',
  lastSavedAt: null,
  error: null,
  warnings: [],
  lastMode: null,
}
let active = false
let baseline: string | null = null
/** 上次成功落盘的结构快照（剔除正文），用于规划细粒度命令。 */
let baselineStructure: StructureSnapshot | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let syncChain: Promise<void> = Promise.resolve()

function emit(patch: Partial<ProjectStructureSnapshot>): void {
  snapshot = { ...snapshot, ...patch }
  for (const listener of listeners) listener()
}

export function subscribeProjectStructure(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getProjectStructureSnapshot(): ProjectStructureSnapshot {
  return snapshot
}

export function useProjectStructureSnapshot(): ProjectStructureSnapshot {
  return useSyncExternalStore(
    subscribeProjectStructure,
    getProjectStructureSnapshot,
    getProjectStructureSnapshot,
  )
}

function clearTimer(): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
}

function scheduleCheck(): void {
  if (!active) return
  clearTimer()
  timer = setTimeout(() => {
    timer = null
    void syncStructureIfNeeded()
  }, STRUCTURE_DEBOUNCE_MS)
}

useStore.subscribe((state, previous) => {
  if (!active) return
  if (state.source !== 'sqlite-preview') return
  if (state.books === previous.books) return
  scheduleCheck()
})

function currentFingerprint(): string {
  return structureFingerprint(useStore.getState().books)
}

export function hasPendingStructureChanges(): boolean {
  return active && baseline !== null && currentFingerprint() !== baseline
}

async function performSync(): Promise<boolean> {
  if (!active) return true
  const state = useStore.getState()
  if (state.source !== 'sqlite-preview') return true

  const initial = currentFingerprint()
  if (initial === baseline) {
    if (snapshot.phase === 'dirty') emit({ phase: 'synced' })
    return true
  }

  emit({ phase: 'saving', error: null })
  const flushed = await flushProjectDocuments()
  if (!flushed) {
    emit({
      phase: 'error',
      error: '文档保存失败，结构尚未同步',
      warnings: [],
    })
    return false
  }

  // flush 是 await 点；重新抓取，确保发出去的结构与基准一致。
  const sentFingerprint = currentFingerprint()
  const sentBooks = useStore.getState().books

  // 只有差异全部落在场景增删改或章映射时才走细粒度命令；其他结构变化
  // 仍发送整库快照。命令失败会回滚，随后在同一次同步里回退整库快照。
  const plan = baselineStructure
    ? planStructureEdits(baselineStructure, sentBooks)
    : null
  if (plan && plan.edits.length > 0) {
    try {
      const report = await currentGateway().applyStructureEdits(
        plan.edits,
        plan.bookEntities,
      )
      refreshProjectDocuments({
        created: report.createdDocumentMetas,
        deletedIds: report.deletedDocumentIds,
      })
      markDocumentsForResave(report.createdDocumentIds)
      baseline = sentFingerprint
      baselineStructure = snapshotStructure(sentBooks)

      const pending = currentFingerprint() !== baseline
      emit({
        phase: pending ? 'dirty' : 'saved',
        lastSavedAt: Date.now(),
        error: null,
        warnings: report.warnings.slice(0, 12),
        lastMode: 'command',
      })
      if (pending) scheduleCheck()
      return true
    } catch {
      // 场景排序冲突等无法用细粒度命令表达的情况：事务已回滚，改用快照。
    }
  }

  const payload = buildStructurePayload(sentBooks)
  try {
    const report = await currentGateway().syncStructure(payload)
    refreshProjectDocuments({
      created: report.createdDocumentMetas,
      deletedIds: report.deletedDocumentIds,
    })
    markDocumentsForResave(report.createdDocumentIds)
    baseline = sentFingerprint
    baselineStructure = snapshotStructure(sentBooks)

    const pending = currentFingerprint() !== baseline
    emit({
      phase: pending ? 'dirty' : 'saved',
      lastSavedAt: Date.now(),
      error: null,
      warnings: report.warnings.slice(0, 12),
      lastMode: 'snapshot',
    })
    if (pending) scheduleCheck()
    return true
  } catch (error) {
    emit({
      phase: 'error',
      error: formatProjectError(error),
      warnings: [],
    })
    return false
  }
}

/**
 * 把当前结构同步到 SQLite。多次调用会排队；返回结构是否已经与本地一致。
 */
export function syncStructureIfNeeded(): Promise<boolean> {
  if (!active) return Promise.resolve(true)
  if (useStore.getState().source !== 'sqlite-preview') {
    return Promise.resolve(true)
  }
  clearTimer()

  let resolveTask: (value: boolean) => void = () => undefined
  const task = new Promise<boolean>((resolve) => {
    resolveTask = resolve
  })
  syncChain = syncChain
    .then(async () => {
      const ok = await performSync()
      resolveTask(ok && baseline === currentFingerprint())
    })
    .catch((error) => {
      emit({ phase: 'error', error: formatProjectError(error) })
      resolveTask(false)
    })
  return task
}

/** 关闭项目或创建备份前调用：反复同步直到本地结构落盘。 */
export async function flushProjectStructure(): Promise<boolean> {
  if (!active) return true
  clearTimer()
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!(await syncStructureIfNeeded())) return false
    if (!hasPendingStructureChanges()) return true
  }
  return !hasPendingStructureChanges()
}

export function initializeProjectStructure(): void {
  clearTimer()
  active = true
  baseline = structureFingerprint(useStore.getState().books)
  baselineStructure = snapshotStructure(useStore.getState().books)
  syncChain = Promise.resolve()
  snapshot = {
    phase: 'synced',
    lastSavedAt: null,
    error: null,
    warnings: [],
    lastMode: null,
  }
  for (const listener of listeners) listener()
}

export function disposeProjectStructure(): void {
  clearTimer()
  active = false
  baseline = null
  baselineStructure = null
  syncChain = Promise.resolve()
  snapshot = {
    phase: 'idle',
    lastSavedAt: null,
    error: null,
    warnings: [],
    lastMode: null,
  }
  for (const listener of listeners) listener()
}

export function structureStatusText(state: ProjectStructureSnapshot): string {
  switch (state.phase) {
    case 'idle':
      return ''
    case 'synced':
      return '结构已连接'
    case 'dirty':
      return '结构待保存…'
    case 'saving':
      return '结构保存中…'
    case 'saved':
      return state.lastSavedAt
        ? `结构已保存 ${new Date(state.lastSavedAt).toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })}`
        : '结构已保存'
    case 'error':
      return '结构保存失败'
  }
}