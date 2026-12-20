import { useSyncExternalStore } from 'react'
import { useStore } from '../store/useStore'
import type { BookData } from '../types'
import { serializeWorkspace } from './workspaceFile'

export const AUTO_SAVE_INTERVAL_MS = 10 * 60 * 1000
export const DEFAULT_SAVE_FILE_NAME = 'mckee-data.json'

export type SaveStatus =
  | 'unsupported'
  | 'unbound'
  | 'ready'
  | 'dirty'
  | 'saving'
  | 'saved'
  | 'needs-permission'
  | 'error'

export interface FileSaveSnapshot {
  supported: boolean
  status: SaveStatus
  fileName: string | null
  lastSavedAt?: number
  error?: string
}

type PermissionState = 'granted' | 'denied' | 'prompt'

interface WritableLike {
  write: (data: string | Blob | BufferSource) => Promise<void>
  close: () => Promise<void>
}

interface FileHandleLike {
  name: string
  queryPermission?: (descriptor: {
    mode: 'readwrite'
  }) => Promise<PermissionState>
  requestPermission?: (descriptor: {
    mode: 'readwrite'
  }) => Promise<PermissionState>
  createWritable: (options?: {
    keepExistingData?: boolean
  }) => Promise<WritableLike>
}

interface SavePickerOptions {
  suggestedName?: string
  types?: {
    description: string
    accept: Record<string, string[]>
  }[]
}

type PickerWindow = Window & {
  showSaveFilePicker?: (
    options?: SavePickerOptions,
  ) => Promise<FileHandleLike>
}

const listeners = new Set<() => void>()
const initialSupport = isFileSaveSupported()
let snapshot: FileSaveSnapshot = {
  supported: initialSupport,
  status: initialSupport ? 'unbound' : 'unsupported',
  fileName: null,
}
let supported = initialSupport
let handle: FileHandleLike | null = null
let permission: PermissionState = 'prompt'
let dirty = false
let lastSavedAt: number | undefined
let booksVersion = 0
let lastSavedVersion = 0
let activeSave: Promise<boolean> | null = null
let queuedInteractive = false
let initialized = false
let autoSaveTimer: ReturnType<typeof setInterval> | null = null

function isLocalWorkspace(): boolean {
  return useStore.getState().source === 'local'
}

function emit(patch: Partial<FileSaveSnapshot>): void {
  snapshot = { ...snapshot, ...patch }
  for (const listener of listeners) listener()
}

export function subscribeFileSave(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getFileSaveSnapshot(): FileSaveSnapshot {
  return snapshot
}

export function useFileSaveSnapshot(): FileSaveSnapshot {
  return useSyncExternalStore(
    subscribeFileSave,
    getFileSaveSnapshot,
    getFileSaveSnapshot,
  )
}

export function downloadJson(
  books: BookData[] = useStore.getState().books,
  fileName = DEFAULT_SAVE_FILE_NAME,
): void {
  const blob = new Blob([serializeWorkspace(books)], {
    type: 'application/json',
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  URL.revokeObjectURL(url)
}

export function isFileSaveSupported(): boolean {
  if (typeof window === 'undefined') return false
  return Boolean(
    window.isSecureContext &&
      typeof (window as PickerWindow).showSaveFilePicker === 'function',
  )
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: string }).name === 'AbortError'
  )
}

function errorMessage(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: string }).name === 'NotFoundError'
  ) {
    return '保存文件已不存在，请重新选择保存位置'
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    ((error as { name?: string }).name === 'NotAllowedError' ||
      (error as { name?: string }).name === 'SecurityError')
  ) {
    return '文件权限已失效，请重新授权或选择保存位置'
  }
  return error instanceof Error ? error.message : '写入文件失败'
}

function statusForCurrentState(): SaveStatus {
  if (!supported) return 'unsupported'
  if (!handle) return 'unbound'
  if (activeSave) return 'saving'
  if (permission !== 'granted') return 'needs-permission'
  if (dirty || booksVersion !== lastSavedVersion) return 'dirty'
  return lastSavedAt ? 'saved' : 'ready'
}

function refresh(): void {
  emit({
    supported,
    status: statusForCurrentState(),
    fileName: handle?.name ?? null,
    lastSavedAt,
    error: undefined,
  })
}

async function queryPermissionOf(current: FileHandleLike): Promise<PermissionState> {
  if (!current.queryPermission) return 'granted'
  try {
    return await current.queryPermission({ mode: 'readwrite' })
  } catch {
    return 'prompt'
  }
}

async function requestPermissionOf(
  current: FileHandleLike,
): Promise<PermissionState> {
  if (!current.requestPermission) return 'granted'
  try {
    return await current.requestPermission({ mode: 'readwrite' })
  } catch {
    return 'denied'
  }
}

// ---------- IndexedDB handle persistence ----------

const DB_NAME = 'mckee-fs'
const DB_VERSION = 1
const HANDLE_STORE = 'handles'
const HANDLE_KEY = 'save-target'

function openHandleDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(HANDLE_STORE)) {
          db.createObjectStore(HANDLE_STORE)
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function getStoredHandle(): Promise<FileHandleLike | null> {
  const db = await openHandleDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(HANDLE_STORE, 'readonly')
      const request = tx.objectStore(HANDLE_STORE).get(HANDLE_KEY)
      request.onsuccess = () => {
        const value = request.result
        resolve(
          value && typeof value === 'object' && 'createWritable' in value
            ? (value as FileHandleLike)
            : null,
        )
      }
      request.onerror = () => resolve(null)
      tx.oncomplete = () => db.close()
    } catch {
      db.close()
      resolve(null)
    }
  })
}

async function storeHandle(value: FileHandleLike): Promise<void> {
  const db = await openHandleDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(HANDLE_STORE, 'readwrite')
      tx.objectStore(HANDLE_STORE).put(value, HANDLE_KEY)
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        db.close()
        resolve()
      }
    } catch {
      db.close()
      resolve()
    }
  })
}

async function clearStoredHandle(): Promise<void> {
  const db = await openHandleDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(HANDLE_STORE, 'readwrite')
      tx.objectStore(HANDLE_STORE).delete(HANDLE_KEY)
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => {
        db.close()
        resolve()
      }
    } catch {
      db.close()
      resolve()
    }
  })
}

// ---------- saving ----------

async function performWrite(): Promise<boolean> {
  if (!isLocalWorkspace()) return false
  if (activeSave) return activeSave
  if (!handle) {
    emit({ status: 'unbound' })
    return false
  }

  const currentHandle = handle
  const version = booksVersion
  const text = serializeWorkspace(useStore.getState().books)
  emit({ status: 'saving', fileName: currentHandle.name, error: undefined })

  activeSave = (async () => {
    try {
      const writable = await currentHandle.createWritable()
      await writable.write(text)
      await writable.close()
      lastSavedVersion = Math.max(lastSavedVersion, version)
      dirty = booksVersion !== lastSavedVersion
      lastSavedAt = Date.now()
      emit({
        status: dirty ? 'dirty' : 'saved',
        fileName: currentHandle.name,
        lastSavedAt,
        error: undefined,
      })
      return true
    } catch (error) {
      const needsPermission =
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        ((error as { name?: string }).name === 'NotAllowedError' ||
          (error as { name?: string }).name === 'SecurityError')
      if (needsPermission) permission = 'prompt'
      emit({
        status: needsPermission ? 'needs-permission' : 'error',
        fileName: currentHandle.name,
        lastSavedAt,
        error: errorMessage(error),
      })
      return false
    } finally {
      activeSave = null
      const shouldSaveAgain = queuedInteractive && dirty
      queuedInteractive = false
      if (shouldSaveAgain) {
        window.setTimeout(() => {
          void saveNow({ interactive: true })
        }, 0)
      }
    }
  })()

  return activeSave
}

async function pickAndSave(): Promise<boolean> {
  const picker = (window as PickerWindow).showSaveFilePicker
  if (!picker) {
    supported = false
    refresh()
    return false
  }
  try {
    const selected = await picker({
      suggestedName: DEFAULT_SAVE_FILE_NAME,
      types: [
        {
          description: 'McKee JSON',
          accept: { 'application/json': ['.json'] },
        },
      ],
    })
    handle = selected
    permission = 'granted'
    await storeHandle(selected)
    return performWrite()
  } catch (error) {
    if (isAbortError(error)) return false
    emit({
      status: 'error',
      fileName: handle?.name ?? null,
      error: errorMessage(error),
    })
    return false
  }
}

export async function chooseSaveFile(): Promise<boolean> {
  if (!isLocalWorkspace()) return false
  if (!supported) {
    downloadJson()
    return false
  }
  return pickAndSave()
}

export async function saveNow(
  options: { interactive?: boolean } = {},
): Promise<boolean> {
  const interactive = options.interactive ?? true
  if (!isLocalWorkspace()) return false
  if (!supported) {
    downloadJson()
    return false
  }

  if (!handle) {
    if (!interactive) return false
    return pickAndSave()
  }

  if (interactive) {
    if (permission !== 'granted') {
      permission = await requestPermissionOf(handle)
      if (permission !== 'granted') {
        emit({
          status: 'needs-permission',
          fileName: handle.name,
          lastSavedAt,
          error: '需要重新授权才能写入保存文件',
        })
        return false
      }
    }
  } else {
    permission = await queryPermissionOf(handle)
    if (permission !== 'granted') {
      emit({
        status: 'needs-permission',
        fileName: handle.name,
        lastSavedAt,
        error: '需要重新授权才能写入保存文件',
      })
      return false
    }
    if (!dirty && booksVersion === lastSavedVersion) return true
  }

  if (activeSave) {
    if (interactive) queuedInteractive = true
    return activeSave
  }
  return performWrite()
}

async function autoSave(): Promise<void> {
  if (!isLocalWorkspace()) return
  if (!supported || !handle || !dirty || activeSave) return
  permission = await queryPermissionOf(handle)
  if (permission !== 'granted') {
    emit({
      status: 'needs-permission',
      fileName: handle.name,
      lastSavedAt,
      error: '自动保存需要文件写入权限',
    })
    return
  }
  await performWrite()
}

export async function requestSavePermission(): Promise<boolean> {
  if (!handle) return false
  permission = await requestPermissionOf(handle)
  if (permission !== 'granted') {
    emit({
      status: 'needs-permission',
      fileName: handle.name,
      lastSavedAt,
      error: '仍需文件写入权限',
    })
    return false
  }
  if (dirty) return performWrite()
  refresh()
  return true
}

export async function disconnectSaveFile(): Promise<void> {
  handle = null
  permission = 'prompt'
  lastSavedAt = undefined
  await clearStoredHandle()
  refresh()
}

export async function initFileSave(): Promise<void> {
  if (initialized) return
  initialized = true
  supported = isFileSaveSupported()
  refresh()

  useStore.subscribe((state, previous) => {
    if (state.source !== 'local') return
    if (state.books !== previous.books) {
      booksVersion += 1
      dirty = booksVersion !== lastSavedVersion
      refresh()
    }
  })

  if (!supported) return

  autoSaveTimer = setInterval(() => {
    void autoSave()
  }, AUTO_SAVE_INTERVAL_MS)

  const stored = await getStoredHandle()
  if (!stored || handle) return
  handle = stored
  permission = await queryPermissionOf(stored)
  refresh()
}

export function stopAutoSaveTimer(): void {
  if (autoSaveTimer !== null) {
    clearInterval(autoSaveTimer)
    autoSaveTimer = null
  }
}