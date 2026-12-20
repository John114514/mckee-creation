import type { WorkbenchDoc } from '../store/useStore'

/** SQLite 项目里上次停留的文档位置，按项目路径独立保存。 */
export interface ProjectPosition {
  bookId: string
  volumeId: string
  chapterId: string | null
  sceneId: string | null
  activeDoc: WorkbenchDoc
}

interface StoredProjectPosition extends ProjectPosition {
  updatedAt: number
}

export const PROJECT_POSITION_STORAGE_KEY = 'mckee-project-positions'
const MAX_PROJECT_POSITIONS = 50

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseWorkbenchDoc(value: unknown): WorkbenchDoc | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null
  switch (value.type) {
    case 'bookOutline':
      return { type: 'bookOutline' }
    case 'volumeOutline':
      return typeof value.volumeId === 'string'
        ? { type: 'volumeOutline', volumeId: value.volumeId }
        : null
    case 'chapter':
      return typeof value.chapterId === 'string'
        ? { type: 'chapter', chapterId: value.chapterId }
        : null
    case 'sceneOutline':
      return typeof value.sceneId === 'string'
        ? { type: 'sceneOutline', sceneId: value.sceneId }
        : null
    case 'sceneDraft':
      return typeof value.sceneId === 'string'
        ? { type: 'sceneDraft', sceneId: value.sceneId }
        : null
    default:
      return null
  }
}

function parsePosition(value: unknown): ProjectPosition | null {
  if (!isRecord(value)) return null
  if (typeof value.bookId !== 'string') return null
  if (typeof value.volumeId !== 'string') return null
  if (value.chapterId !== null && typeof value.chapterId !== 'string') {
    return null
  }
  if (value.sceneId !== null && typeof value.sceneId !== 'string') return null
  const activeDoc = parseWorkbenchDoc(value.activeDoc)
  if (!activeDoc) return null
  return {
    bookId: value.bookId,
    volumeId: value.volumeId,
    chapterId: value.chapterId,
    sceneId: value.sceneId,
    activeDoc,
  }
}

function parseStoredPosition(value: unknown): StoredProjectPosition | null {
  const position = parsePosition(value)
  if (!position || !isRecord(value)) return null
  const updatedAt =
    typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt)
      ? value.updatedAt
      : 0
  return { ...position, updatedAt }
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function normalizeProjectPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '')
}

function readRawMap(storage: Storage): Record<string, unknown> {
  try {
    const raw = storage.getItem(PROJECT_POSITION_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function readMap(storage: Storage): Record<string, unknown> {
  const map: Record<string, unknown> = {}
  for (const [path, value] of Object.entries(readRawMap(storage))) {
    map[normalizeProjectPath(path)] = value
  }
  return map
}

export function readProjectPosition(path: string): ProjectPosition | null {
  const storage = getStorage()
  if (!storage) return null
  return parsePosition(readMap(storage)[normalizeProjectPath(path)])
}

export function rememberProjectPosition(
  path: string,
  position: ProjectPosition,
): void {
  const storage = getStorage()
  if (!storage) return
  try {
    const next = {
      ...readMap(storage),
      [normalizeProjectPath(path)]: { ...position, updatedAt: Date.now() },
    }
    const kept = Object.entries(next)
      .map(([key, value]) => [key, parseStoredPosition(value)] as const)
      .filter(
        (entry): entry is readonly [string, StoredProjectPosition] =>
          entry[1] !== null,
      )
      .sort((left, right) => right[1].updatedAt - left[1].updatedAt)
      .slice(0, MAX_PROJECT_POSITIONS)
    storage.setItem(
      PROJECT_POSITION_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(kept)),
    )
  } catch {
    // 位置只是启动便利信息，写入失败不影响项目本身。
  }
}