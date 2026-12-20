import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BookData } from '../types'
import type { ProjectPosition } from '../lib/projectSessions'

const STORAGE_KEY = 'plotloom-v6'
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

function parsePersistedTitle(): string | undefined {
  const raw = localStore.get(STORAGE_KEY)
  if (!raw) return undefined
  return JSON.parse(raw).state.books[0]?.title
}

describe('SQLite 只读预览与 localStorage 隔离', () => {
  beforeEach(() => {
    installLocalStorage()
  })

  afterEach(() => {
    // 保留最后写入的本地状态供断言，仅清理全局桩。
    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  it('预览期间不覆盖本地草稿，退出后完整恢复', async () => {
    const { useStore } = await import('./useStore')
    const original = useStore.getState().books
    useStore.getState().updateBookMeta({ title: '本地草稿' })
    await Promise.resolve()
    expect(parsePersistedTitle()).toBe('本地草稿')

    const imported: BookData = {
      ...original[0],
      id: 'sqlite-book',
      title: 'SQLite 项目里的书',
      volumes: [],
      characters: [],
      locations: [],
      events: [],
      connections: [],
      organizations: [],
      memberships: [],
      characterRelations: [],
    }
    useStore.getState().enterSqlitePreview([imported], 'D:/项目.plotloom')
    expect(useStore.getState().source).toBe('sqlite-preview')
    expect(useStore.getState().books[0].title).toBe('SQLite 项目里的书')
    expect(useStore.getState().leftPanel).toBe('structure')

    useStore.getState().updateBookMeta({ title: '预览中的修改' })
    await Promise.resolve()
    expect(parsePersistedTitle()).toBe('本地草稿')

    useStore.getState().exitSqlitePreview()
    expect(useStore.getState().source).toBe('local')
    expect(useStore.getState().books[0].title).toBe('本地草稿')
    expect(useStore.getState().projectPath).toBeNull()
  })

  it('按 id 重命名非当前书，不切换当前书或视图', async () => {
    const { useStore } = await import('./useStore')
    const before = useStore.getState()
    const target = before.books[1]
    const activeBookId = before.activeBookId
    const activeVolumeId = before.activeVolumeId
    const view = before.view

    useStore.getState().renameBook(target.id, '  夜航改名  ')

    const after = useStore.getState()
    expect(after.books[1].title).toBe('夜航改名')
    expect(after.activeBookId).toBe(activeBookId)
    expect(after.activeVolumeId).toBe(activeVolumeId)
    expect(after.view).toBe(view)
  })

  it('新增支线生成四条支线幕，并可直接标记场景', async () => {
    const { useStore } = await import('./useStore')
    const volume = useStore.getState().books[0].volumes[0]
    const scene = volume.scenes[0]

    useStore.getState().addSubline(volume.id, '新增支线')

    const line = useStore
      .getState()
      .books[0].volumes[0].sublines.find((item) => item.name === '新增支线')
    expect(line).toBeDefined()
    expect(line?.acts.map((act) => act.kind)).toEqual([
      'qi',
      'cheng',
      'zhuan',
      'he',
    ])
    expect(line?.acts.every((act) => act.lineId === line.id)).toBe(true)

    const act = line!.acts[0]
    useStore.getState().toggleSceneSubAct(scene.id, act.id)
    const taggedScene = useStore
      .getState()
      .books[0].volumes[0].scenes.find((item) => item.id === scene.id)
    expect(taggedScene?.subActIds).toContain(act.id)
    expect(
      useStore
        .getState()
        .books[0].volumes[0].sublines.find((item) => item.id === line!.id)
        ?.acts[0].sceneIds,
    ).toContain(scene.id)
  })

  it('恢复上次章与场景文档，失效位置整份回退第一章', async () => {
    const { useStore } = await import('./useStore')
    const book: BookData = {
      ...structuredClone(useStore.getState().books[0]),
      id: 'restore-book',
      title: '恢复位置测试',
    }
    const volume = book.volumes[0]
    const chapter = volume.chapters[1] ?? volume.chapters[0]
    const scene = volume.scenes[0]

    const chapterPosition: ProjectPosition = {
      bookId: book.id,
      volumeId: volume.id,
      chapterId: chapter.id,
      sceneId: scene.id,
      activeDoc: { type: 'chapter', chapterId: chapter.id },
    }
    useStore
      .getState()
      .enterSqlitePreview([book], 'D:/restore.plotloom', chapterPosition)
    expect(useStore.getState().activeDoc).toEqual({
      type: 'chapter',
      chapterId: chapter.id,
    })
    expect(useStore.getState().selectedChapterId).toBe(chapter.id)
    expect(useStore.getState().selectedSceneId).toBe(scene.id)
    expect(useStore.getState().activeVolumeId).toBe(volume.id)
    expect(useStore.getState().leftPanel).toBe('chapters')
    useStore.getState().exitSqlitePreview()

    const scenePosition: ProjectPosition = {
      bookId: book.id,
      volumeId: volume.id,
      chapterId: chapter.id,
      sceneId: scene.id,
      activeDoc: { type: 'sceneDraft', sceneId: scene.id },
    }
    useStore
      .getState()
      .enterSqlitePreview([book], 'D:/restore.plotloom', scenePosition)
    expect(useStore.getState().activeDoc).toEqual({
      type: 'sceneDraft',
      sceneId: scene.id,
    })
    expect(useStore.getState().selectedSceneId).toBe(scene.id)
    expect(useStore.getState().selectedChapterId).toBe(chapter.id)
    expect(useStore.getState().leftPanel).toBe('structure')
    useStore.getState().exitSqlitePreview()

    const invalidPosition: ProjectPosition = {
      bookId: book.id,
      volumeId: volume.id,
      chapterId: 'deleted-chapter',
      sceneId: null,
      activeDoc: { type: 'chapter', chapterId: 'deleted-chapter' },
    }
    useStore
      .getState()
      .enterSqlitePreview([book], 'D:/restore.plotloom', invalidPosition)
    expect(useStore.getState().activeDoc).toEqual({
      type: 'chapter',
      chapterId: volume.chapters[0].id,
    })
    expect(useStore.getState().selectedChapterId).toBe(volume.chapters[0].id)
    expect(useStore.getState().leftPanel).toBe('chapters')
    useStore.getState().exitSqlitePreview()
  })

  it('场景可在同一卷的游离区与场段之间移动，并保留活动文档', async () => {
    const { useStore } = await import('./useStore')
    const books = structuredClone(useStore.getState().books)
    const book = books[0]
    const volume = book.volumes.find(
      (item) =>
        item.freeZone &&
        item.scenes.some((scene) => scene.container.type === 'free'),
    )
    expect(volume).toBeDefined()
    const freeScene = volume!.scenes.find(
      (scene) => scene.container.type === 'free',
    )!
    const targetSegment = volume!.acts[0].segments[0]
    const otherVolumeSegment = books[1].volumes[0].acts[0].segments[0]
    const maxTargetOrder = volume!.scenes
      .filter(
        (scene) =>
          scene.container.type === 'segment' &&
          scene.container.segmentId === targetSegment.id,
      )
      .reduce((max, scene) => Math.max(max, scene.order), 0)

    useStore.getState().enterSqlitePreview(books, 'D:/scene-move.plotloom')
    useStore.getState().openDocument({ type: 'sceneOutline', sceneId: freeScene.id })
    useStore.getState().selectScene(freeScene.id)
    const activeDoc = useStore.getState().activeDoc
    const selectedSceneId = useStore.getState().selectedSceneId

    useStore
      .getState()
      .moveSceneTo(freeScene.id, {
        type: 'segment',
        segmentId: targetSegment.id,
      })

    const moved = useStore.getState()
    const movedScene = moved.books[0].volumes
      .find((item) => item.id === volume!.id)!
      .scenes.find((scene) => scene.id === freeScene.id)!
    const movedVolume = moved.books[0].volumes.find(
      (item) => item.id === volume!.id,
    )!
    expect(movedScene.container).toEqual({
      type: 'segment',
      segmentId: targetSegment.id,
    })
    expect(movedScene.order).toBe(maxTargetOrder + 1)
    expect(movedVolume.freeZone).toBeDefined()
    expect(movedVolume.freeZone!.sceneIds).not.toContain(freeScene.id)
    expect(
      movedVolume.acts[0].segments[0].sceneIds,
    ).toContain(freeScene.id)
    expect(moved.selectedSceneId).toBe(selectedSceneId)
    expect(moved.activeDoc).toEqual(activeDoc)

    // 同容器与跨卷目标都是 no-op。
    useStore
      .getState()
      .moveSceneTo(freeScene.id, {
        type: 'segment',
        segmentId: targetSegment.id,
      })
    useStore
      .getState()
      .moveSceneTo(freeScene.id, {
        type: 'segment',
        segmentId: otherVolumeSegment.id,
      })
    expect(
      useStore.getState().books[0].volumes
        .find((item) => item.id === volume!.id)!
        .scenes.find((scene) => scene.id === freeScene.id)!.container,
    ).toEqual({ type: 'segment', segmentId: targetSegment.id })

    // 再移回游离区，源场段清理、游离区追加。
    useStore.getState().moveSceneTo(freeScene.id, {
      type: 'free',
      freeZoneId: volume!.freeZone!.id,
    })
    const backVolume = useStore.getState().books[0].volumes.find(
      (item) => item.id === volume!.id,
    )!
    expect(
      backVolume.scenes.find((scene) => scene.id === freeScene.id)!.container,
    ).toEqual({ type: 'free', freeZoneId: volume!.freeZone!.id })
    expect(backVolume.freeZone!.sceneIds).toContain(freeScene.id)
    expect(backVolume.acts[0].segments[0].sceneIds).not.toContain(
      freeScene.id,
    )

    useStore.getState().exitSqlitePreview()
  })

  it('空项目忽略位置，只读预览仍从第一章开始', async () => {
    const { useStore } = await import('./useStore')
    const position: ProjectPosition = {
      bookId: 'missing-book',
      volumeId: 'missing-volume',
      chapterId: 'missing-chapter',
      sceneId: null,
      activeDoc: { type: 'chapter', chapterId: 'missing-chapter' },
    }

    useStore
      .getState()
      .enterSqlitePreview([], 'D:/empty.plotloom', position)
    expect(useStore.getState().view).toBe('shelf')
    expect(useStore.getState().activeBookId).toBe('')
    expect(useStore.getState().activeDoc).toEqual({ type: 'bookOutline' })
    expect(useStore.getState().leftPanel).toBe('structure')
    useStore.getState().exitSqlitePreview()

    const book: BookData = {
      ...structuredClone(useStore.getState().books[0]),
      id: 'readonly-book',
    }
    useStore.getState().enterReadOnlyPreview([book], 'D:/readonly.plotloom')
    expect(useStore.getState().source).toBe('sqlite-readonly')
    expect(useStore.getState().activeDoc).toEqual({
      type: 'chapter',
      chapterId: book.volumes[0].chapters[0].id,
    })
    expect(useStore.getState().leftPanel).toBe('chapters')
    useStore.getState().exitSqlitePreview()
  })

  it('项目模式切书与新建书会按文档类型切换左栏', async () => {
    const { useStore, leftPanelForDoc } = await import('./useStore')
    expect(
      leftPanelForDoc({ type: 'chapter', chapterId: 'chapter-a' }),
    ).toBe('chapters')
    expect(leftPanelForDoc({ type: 'bookOutline' })).toBe('structure')
    expect(
      leftPanelForDoc({ type: 'volumeOutline', volumeId: 'volume-a' }),
    ).toBe('structure')
    expect(leftPanelForDoc({ type: 'sceneOutline', sceneId: 'scene-a' })).toBe(
      'structure',
    )
    expect(leftPanelForDoc({ type: 'sceneDraft', sceneId: 'scene-a' })).toBe(
      'structure',
    )

    const localPanel = useStore.getState().leftPanel
    const books = structuredClone(useStore.getState().books)
    const chapterBook = books[0]
    const secondBook = books[1]
    const outlineBook: BookData = {
      ...structuredClone(chapterBook),
      id: 'panel-outline-book',
      title: '无卷书',
      volumes: [],
    }
    useStore
      .getState()
      .enterSqlitePreview([chapterBook, secondBook, outlineBook], 'D:/panel.plotloom')
    expect(useStore.getState().leftPanel).toBe('chapters')

    useStore.getState().setLeftPanel('structure')
    useStore.getState().setActiveBook(secondBook.id)
    expect(useStore.getState().leftPanel).toBe('chapters')

    useStore.getState().setLeftPanel('chapters')
    useStore.getState().setActiveBook(outlineBook.id)
    expect(useStore.getState().activeDoc).toEqual({ type: 'bookOutline' })
    expect(useStore.getState().leftPanel).toBe('structure')

    useStore.getState().setLeftPanel('structure')
    useStore.getState().createBook('左栏测试书')
    expect(useStore.getState().activeDoc.type).toBe('chapter')
    expect(useStore.getState().leftPanel).toBe('chapters')

    useStore.getState().exitSqlitePreview()
    expect(useStore.getState().source).toBe('local')
    expect(useStore.getState().leftPanel).toBe(localPanel)
  })

  it('修改目标字数会更新全局默认值，新增章与新建书都使用它', async () => {
    const { useStore } = await import('./useStore')
    const volume = useStore.getState().books[0].volumes[0]
    const current = volume.chapters[0]
    useStore.getState().updateChapter(current.id, { targetWords: 4500 })
    useStore.getState().addChapter(volume.id)

    const chapters = useStore.getState().books[0].volumes[0].chapters
    const added = chapters[chapters.length - 1]
    expect(added.id).not.toBe(current.id)
    expect(added.targetWords).toBe(4500)

    useStore.getState().createBook('全局默认目标测试')
    const books = useStore.getState().books
    const created = books[books.length - 1]
    expect(created.volumes[0].chapters[0].targetWords).toBe(4500)
  })
})