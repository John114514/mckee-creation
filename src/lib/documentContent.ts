import type { BookData, DocumentKind } from '../types'

export interface DocumentContent {
  content: string
  /** 场景大纲版本专用：文本语义 revision（每次修改 +1）。 */
  contentRevision?: number
}

/** 从当前前端 `BookData` 中取出某份文档的最新文本。 */
export function findDocumentContent(
  books: BookData[],
  kind: DocumentKind,
  ownerId: string,
): DocumentContent | null {
  for (const book of books) {
    if (kind === 'book_outline') {
      if (book.id === ownerId) return { content: book.bookOutline }
      continue
    }
    for (const volume of book.volumes) {
      if (kind === 'volume_outline') {
        if (volume.id === ownerId) return { content: volume.volumeOutline }
        continue
      }
      for (const chapter of volume.chapters) {
        if (kind === 'chapter_text' && chapter.id === ownerId) {
          return { content: chapter.text }
        }
      }
      for (const scene of volume.scenes) {
        if (kind === 'scene_draft' && scene.id === ownerId) {
          return { content: scene.draft }
        }
        if (kind === 'scene_outline_version') {
          const version = scene.outlineVersions.find(
            (item) => item.id === ownerId,
          )
          if (version) {
            return {
              content: version.text,
              contentRevision: version.revision,
            }
          }
        }
      }
    }
  }
  return null
}

/**
 * 结构指纹：剔除全部文档正文，以及随正文一起变化的版本 revision / 雏形依据。
 *
 * M2 只写文档；用它与载入时比较，关闭项目时可以准确提示“结构调整尚未写回”，
 * 而不会因为正文自动保存了还误报。
 */
export function structureFingerprint(books: BookData[]): string {
  return JSON.stringify(
    books.map((book) => ({
      ...book,
      bookOutline: '',
      volumes: book.volumes.map((volume) => ({
        ...volume,
        volumeOutline: '',
        scenes: volume.scenes.map((scene) => ({
          ...scene,
          draft: '',
          draftBasedOnOutlineVersionId: undefined,
          draftBasedOnRevision: undefined,
          outlineVersions: scene.outlineVersions.map((version) => ({
            ...version,
            text: '',
            revision: 0,
            updatedAt: 0,
          })),
        })),
        chapters: volume.chapters.map((chapter) => ({
          ...chapter,
          text: '',
        })),
      })),
    })),
  )
}