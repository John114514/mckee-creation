import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  PROJECT_POSITION_STORAGE_KEY,
  readProjectPosition,
  rememberProjectPosition,
  type ProjectPosition,
} from './projectSessions'

const localStore = new Map<string, string>()

function installLocalStorage(): void {
  localStore.clear()
  const storage = {
    get length() {
      return localStore.size
    },
    clear: () => localStore.clear(),
    getItem: (key: string) => localStore.get(key) ?? null,
    key: (index: number) => [...localStore.keys()][index] ?? null,
    removeItem: (key: string) => {
      localStore.delete(key)
    },
    setItem: (key: string, value: string) => {
      localStore.set(key, value)
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
  })
}

describe('项目上次文档位置', () => {
  beforeEach(() => {
    installLocalStorage()
  })

  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  it('按路径写入并读回章与场景文档位置', () => {
    const chapterPosition: ProjectPosition = {
      bookId: 'book-a',
      volumeId: 'volume-a',
      chapterId: 'chapter-a',
      sceneId: null,
      activeDoc: { type: 'chapter', chapterId: 'chapter-a' },
    }
    const scenePosition: ProjectPosition = {
      bookId: 'book-a',
      volumeId: 'volume-b',
      chapterId: null,
      sceneId: 'scene-b',
      activeDoc: { type: 'sceneDraft', sceneId: 'scene-b' },
    }

    rememberProjectPosition('D:/项目/a.plotloom', chapterPosition)
    rememberProjectPosition('D:/项目/b.plotloom', scenePosition)

    expect(readProjectPosition('D:/项目/a.plotloom')).toEqual(chapterPosition)
    expect(readProjectPosition('D:\\项目\\a.plotloom')).toEqual(chapterPosition)
    expect(readProjectPosition('D:/项目/b.plotloom')).toEqual(scenePosition)
    expect(readProjectPosition('D:/项目/不存在.plotloom')).toBeNull()
  })

  it('坏 JSON 或坏的 activeDoc 不会产生位置', () => {
    localStorage.setItem(PROJECT_POSITION_STORAGE_KEY, '{坏数据')
    expect(readProjectPosition('D:/项目/a.plotloom')).toBeNull()

    localStorage.setItem(
      PROJECT_POSITION_STORAGE_KEY,
      JSON.stringify({
        'D:/项目/a.plotloom': {
          bookId: 'book-a',
          volumeId: 'volume-a',
          chapterId: 'chapter-a',
          sceneId: null,
          activeDoc: { type: 'unknown' },
          updatedAt: 1,
        },
      }),
    )
    expect(readProjectPosition('D:/项目/a.plotloom')).toBeNull()
  })

  it('位置表最多保留 50 个项目', () => {
    for (let index = 0; index < 60; index += 1) {
      rememberProjectPosition(`D:/项目/${index}.plotloom`, {
        bookId: 'book-a',
        volumeId: 'volume-a',
        chapterId: 'chapter-a',
        sceneId: null,
        activeDoc: { type: 'chapter', chapterId: 'chapter-a' },
      })
    }

    const raw = JSON.parse(
      localStorage.getItem(PROJECT_POSITION_STORAGE_KEY) ?? '{}',
    ) as Record<string, unknown>
    expect(Object.keys(raw)).toHaveLength(50)
  })
})