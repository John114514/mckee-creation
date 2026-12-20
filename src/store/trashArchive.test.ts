import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TrashArchivedEntity } from '../lib/trashEvents'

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

describe('删除动作产生回收站快照', () => {
  beforeEach(() => {
    installLocalStorage()
  })

  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  it('卷、场段、场景、章都会发出完整快照', async () => {
    const { useStore } = await import('./useStore')
    const { subscribeTrashArchived } = await import('../lib/trashEvents')
    const events: TrashArchivedEntity[] = []
    const unsubscribe = subscribeTrashArchived((entity) => events.push(entity))

    const before = useStore.getState()
    const book = before.books[0]
    const volume = book.volumes[0]
    const chapter = book.volumes[1].chapters[0]
    const act = volume.acts.find((item) => !item.lineId)!
    const mappedChapter = volume.chapters.find(
      (item) => item.mappings.length > 0,
    )!
    const sceneId = mappedChapter.mappings[0].sceneId
    const segment = act.segments.find((item) =>
      item.sceneIds.includes(sceneId),
    )!
    const otherSceneId = volume.scenes.find(
      (scene) => scene.id !== sceneId,
    )!.id

    useStore
      .getState()
      .enterSqlitePreview(before.books, 'D:/trash-test.plotloom')
    useStore.getState().addConnection({
      fromType: 'scene',
      fromId: sceneId,
      toType: 'scene',
      toId: otherSceneId,
      kind: 'causal',
      note: '回收站关联测试',
      fulfilled: false,
    })
    const event = useStore.getState().books[0].events[0]
    if (event) {
      useStore.getState().updateEvent(event.id, { sceneId })
    }

    useStore.getState().removeScene(sceneId)
    useStore.getState().removeChapter(chapter.id)
    useStore.getState().removeSegment(segment.id)
    useStore.getState().removeVolume(book.volumes[1].id)

    expect(events.map((event) => event.kind)).toEqual([
      'scene',
      'chapter',
      'segment',
      'volume',
    ])
    const sceneEvent = events[0]
    expect(sceneEvent.kind).toBe('scene')
    if (sceneEvent.kind === 'scene') {
      expect(sceneEvent.payload.scene.id).toBe(sceneId)
      expect(sceneEvent.bookId).toBe(book.id)
      expect(
        sceneEvent.payload.mappings?.some(
          (item) => item.chapterId === mappedChapter.id,
        ),
      ).toBe(true)
      expect(
        sceneEvent.payload.connections?.some(
          (connection) =>
            connection.fromId === sceneId || connection.toId === sceneId,
        ),
      ).toBe(true)
      if (event) {
        expect(
          sceneEvent.payload.eventRefs?.some(
            (ref) => ref.eventId === event.id && ref.sceneId === sceneId,
          ),
        ).toBe(true)
      }
    }
    const chapterEvent = events[1]
    if (chapterEvent.kind === 'chapter') {
      expect(chapterEvent.payload.chapter.id).toBe(chapter.id)
      expect(chapterEvent.payload.chapter.text.length).toBeGreaterThan(0)
    }
    const segmentEvent = events[2]
    if (segmentEvent.kind === 'segment') {
      expect(segmentEvent.payload.segment.id).toBe(segment.id)
      expect(Array.isArray(segmentEvent.payload.scenes)).toBe(true)
    }
    const volumeEvent = events[3]
    if (volumeEvent.kind === 'volume') {
      expect(volumeEvent.payload.volume.id).toBe(book.volumes[1].id)
      expect(volumeEvent.payload.volume.scenes.length).toBeGreaterThan(0)
    }

    unsubscribe()
    useStore.getState().exitSqlitePreview()
  })
})