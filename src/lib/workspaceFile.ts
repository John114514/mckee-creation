import type { BookData } from '../types'

export const WORKSPACE_FORMAT = 'mckee-creation' as const
export const WORKSPACE_FORMAT_VERSION = 1
export const WORKSPACE_APP_VERSION = '0.2.0'

export interface WorkspaceEnvelope {
  format: typeof WORKSPACE_FORMAT
  formatVersion: number
  appVersion: string
  exportedAt: string
  books: BookData[]
}

export interface ParsedWorkspace {
  books: BookData[]
  legacy: boolean
  formatVersion: number
}

function isBookArray(value: unknown): value is BookData[] {
  return (
    Array.isArray(value) &&
    value.every(
      (book) =>
        typeof book === 'object' &&
        book !== null &&
        'id' in book &&
        'title' in book &&
        Array.isArray((book as { volumes?: unknown }).volumes),
    )
  )
}

export function createWorkspaceEnvelope(books: BookData[]): WorkspaceEnvelope {
  return {
    format: WORKSPACE_FORMAT,
    formatVersion: WORKSPACE_FORMAT_VERSION,
    appVersion: WORKSPACE_APP_VERSION,
    exportedAt: new Date().toISOString(),
    books,
  }
}

export function serializeWorkspace(books: BookData[]): string {
  return JSON.stringify(createWorkspaceEnvelope(books), null, 2)
}

/** Accepts both the new workspace envelope and the legacy raw BookData[]. */
export function parseWorkspacePayload(payload: unknown): ParsedWorkspace {
  if (isBookArray(payload)) {
    return {
      books: payload,
      legacy: true,
      formatVersion: 0,
    }
  }
  if (
    typeof payload === 'object' &&
    payload !== null &&
    (payload as { format?: unknown }).format === WORKSPACE_FORMAT &&
    typeof (payload as { formatVersion?: unknown }).formatVersion === 'number'
  ) {
    const envelope = payload as Partial<WorkspaceEnvelope>
    if (!isBookArray(envelope.books)) {
      throw new Error('工作区文件缺少有效的 books 数组')
    }
    if (envelope.formatVersion! > WORKSPACE_FORMAT_VERSION) {
      throw new Error(
        `工作区格式版本 ${envelope.formatVersion} 高于当前支持的 ${WORKSPACE_FORMAT_VERSION}`,
      )
    }
    return {
      books: envelope.books,
      legacy: false,
      formatVersion: envelope.formatVersion!,
    }
  }
  throw new Error('无法识别的工作区 JSON 格式')
}

export function parseWorkspaceJson(text: string): ParsedWorkspace {
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error('JSON 解析失败')
  }
  return parseWorkspacePayload(payload)
}