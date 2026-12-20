export const DEFAULT_CHAPTER_TARGET_WORDS = 3000

/** 全局默认章节目标字数；独立于项目与书架状态持久化。 */
const STORAGE_KEY = 'mckee-default-chapter-target-words'

export function readDefaultChapterTargetWords(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const value = raw === null ? NaN : Number(raw)
    return Number.isFinite(value) && value >= 0
      ? Math.round(value)
      : DEFAULT_CHAPTER_TARGET_WORDS
  } catch {
    return DEFAULT_CHAPTER_TARGET_WORDS
  }
}

export function writeDefaultChapterTargetWords(value: number): void {
  if (!Number.isFinite(value) || value < 0) return
  try {
    localStorage.setItem(STORAGE_KEY, String(Math.round(value)))
  } catch {
    // 偏好写入失败不影响当前编辑。
  }
}