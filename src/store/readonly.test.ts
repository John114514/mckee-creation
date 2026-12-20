import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const localStore = new Map<string, string>()

function installLocalStorage(): void {
  localStore.clear()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => localStore.get(key) ?? null,
      setItem: (key: string, value: string) => localStore.set(key, value),
      removeItem: (key: string) => localStore.delete(key),
    },
  })
}

describe('只读预览模式', () => {
  beforeEach(() => {
    installLocalStorage()
  })

  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  it('阻止修改数据，但保留浏览与切换视图', async () => {
    const { useStore } = await import('./useStore')
    const before = useStore.getState()
    const localTitle = before.books[0].title
    const secondBookId = before.books[1].id
    const secondBookTitle = before.books[1].title
    const localChapterText = before.books[0].volumes[0].chapters[0].text

    useStore
      .getState()
      .enterReadOnlyPreview(before.books, 'D:/preview.plotloom')
    expect(useStore.getState().source).toBe('sqlite-readonly')

    const chapterId = useStore.getState().books[0].volumes[0].chapters[0].id
    const sceneId = useStore.getState().books[0].volumes[0].scenes[0].id
    const volumeId = useStore.getState().books[0].volumes[0].id
    const initialSublines = useStore.getState().books[0].volumes[0].sublines.length

    useStore.getState().updateChapter(chapterId, { text: '只读修改不应生效' })
    useStore
      .getState()
      .updateScene(sceneId, { title: '只读场景标题不应生效' })
    useStore.getState().addVolume()
    useStore.getState().addSubline(volumeId, '只读新增支线不应生效')
    useStore.getState().renameBook(secondBookId, '只读重命名不应生效')
    useStore.getState().resetDemo()

    const after = useStore.getState()
    expect(after.books[0].title).toBe(localTitle)
    expect(after.books[1].title).toBe(secondBookTitle)
    expect(after.books[0].volumes[0].sublines.length).toBe(initialSublines)
    expect(after.books[0].volumes[0].chapters[0].text).toBe(localChapterText)
    expect(after.books[0].volumes[0].scenes[0].title).not.toBe(
      '只读场景标题不应生效',
    )
    expect(after.books[0].volumes.length).toBe(before.books[0].volumes.length)

    // 浏览状态仍可变化。
    useStore.getState().setView('timeline')
    useStore.getState().setActiveVolume(after.books[0].volumes[1].id)
    useStore.getState().selectScene(sceneId)
    expect(useStore.getState().view).toBe('timeline')
    expect(useStore.getState().activeVolumeId).toBe(
      after.books[0].volumes[1].id,
    )
    expect(useStore.getState().selectedSceneId).toBe(sceneId)

    useStore.getState().exitSqlitePreview()
    expect(useStore.getState().source).toBe('local')
    expect(useStore.getState().books[0].title).toBe(localTitle)
  })
})