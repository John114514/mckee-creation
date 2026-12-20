import { describe, expect, it } from 'vitest'
import { makeSeed } from '../data/seed'
import { collectRemovedReferences, restoreTrashEntity } from './trash'

function seedBook() {
  return makeSeed()[0]
}

function expectSuccess(
  result: ReturnType<typeof restoreTrashEntity>,
): asserts result is Exclude<ReturnType<typeof restoreTrashEntity>, { error: string }> {
  if ('error' in result) throw new Error(result.error)
}

describe('回收站合并', () => {
  it('恢复卷时追加到末尾并保留嵌套结构', () => {
    const book = seedBook()
    const volume = structuredClone(book.volumes[1])
    const maxOrder = Math.max(...book.volumes.map((item) => item.order))
    book.volumes.splice(1, 1)

    const result = restoreTrashEntity(book, 'volume', { volume })
    expectSuccess(result)
    const restored = book.volumes.at(-1)!
    expect(restored.id).toBe(volume.id)
    expect(restored.order).toBe(maxOrder + 1)
    expect(restored.scenes).toHaveLength(volume.scenes.length)
    expect(result.document).toEqual({
      type: 'volumeOutline',
      volumeId: volume.id,
    })
  })

  it('恢复场段时重新编号并带回场景', () => {
    const book = seedBook()
    const volume = book.volumes[0]
    const act = volume.acts.find((item) => !item.lineId)!
    const segment = structuredClone(act.segments[0])
    const scenes = structuredClone(
      volume.scenes.filter((scene) =>
        segment.sceneIds.includes(scene.id),
      ),
    )
    act.segments = act.segments.filter((item) => item.id !== segment.id)
    volume.scenes = volume.scenes.filter(
      (scene) => !segment.sceneIds.includes(scene.id),
    )

    const result = restoreTrashEntity(book, 'segment', { segment, scenes })
    expectSuccess(result)
    const restored = act.segments.at(-1)!
    expect(restored.id).toBe(segment.id)
    expect(restored.index).toBe(
      Math.max(...act.segments.slice(0, -1).map((item) => item.index), 0) + 1,
    )
    expect(restored.sceneIds).toEqual(scenes.map((scene) => scene.id))
    for (const scene of scenes) {
      expect(
        volume.scenes.some((item) => item.id === scene.id),
      ).toBe(true)
    }
  })

  it('恢复场景时按场段重新排序，并可重复恢复检测', () => {
    const book = seedBook()
    const volume = book.volumes[0]
    const scene = structuredClone(volume.scenes[0])
    const segment = volume.acts
      .find((act) => !act.lineId)!
      .segments.find((item) => item.sceneIds.includes(scene.id))!
    volume.scenes = volume.scenes.filter((item) => item.id !== scene.id)
    segment.sceneIds = segment.sceneIds.filter((id) => id !== scene.id)

    const result = restoreTrashEntity(book, 'scene', { scene })
    expectSuccess(result)
    expect(segment.sceneIds).toContain(scene.id)
    expect(result.document).toEqual({
      type: 'sceneOutline',
      sceneId: scene.id,
    })

    const duplicate = restoreTrashEntity(book, 'scene', { scene })
    expect('error' in duplicate && duplicate.error).toContain('已存在')
  })

  it('所属场段已删除时拒绝单独恢复场景', () => {
    const book = seedBook()
    const volume = book.volumes[0]
    const scene = structuredClone(volume.scenes[0])
    const act = volume.acts.find((item) => !item.lineId)!
    act.segments = act.segments.filter(
      (segment) => !segment.sceneIds.includes(scene.id),
    )
    volume.scenes = volume.scenes.filter((item) => item.id !== scene.id)

    const result = restoreTrashEntity(book, 'scene', { scene })
    expect('error' in result && result.error).toContain('所属场段')
  })

  it('恢复场景时补回章映射、交汇连接与事件关联', () => {
    const book = seedBook()
    const volume = book.volumes[0]
    const chapter = volume.chapters.find((item) => item.mappings.length > 0)!
    const sceneId = chapter.mappings[0].sceneId
    const scene = structuredClone(
      volume.scenes.find((item) => item.id === sceneId)!,
    )
    const segment = volume.acts
      .find((act) => !act.lineId)!
      .segments.find((item) => item.sceneIds.includes(sceneId))!
    const otherSceneId = volume.scenes.find((item) => item.id !== sceneId)!.id
    book.connections.push({
      id: 'trash-test-connection',
      fromType: 'scene',
      fromId: sceneId,
      toType: 'scene',
      toId: otherSceneId,
      kind: 'causal',
      note: '',
      fulfilled: false,
    })
    const event = book.events[0]
    if (event) event.sceneId = sceneId

    const refs = collectRemovedReferences(
      book,
      new Set([sceneId]),
      new Set(),
      new Set(),
    )
    const removedMapping = chapter.mappings[0]
    chapter.mappings = chapter.mappings.filter(
      (mapping) => mapping.sceneId !== sceneId,
    )
    book.connections = book.connections.filter(
      (connection) =>
        connection.fromId !== sceneId && connection.toId !== sceneId,
    )
    if (event) event.sceneId = undefined
    volume.scenes = volume.scenes.filter((item) => item.id !== sceneId)
    segment.sceneIds = segment.sceneIds.filter((id) => id !== sceneId)

    const result = restoreTrashEntity(book, 'scene', { scene, ...refs })
    expectSuccess(result)
    expect(
      chapter.mappings.some(
        (mapping) =>
          mapping.id === removedMapping.id &&
          mapping.sceneId === sceneId,
      ),
    ).toBe(true)
    expect(
      book.connections.some(
        (connection) =>
          connection.id === 'trash-test-connection' &&
          connection.fromId === sceneId,
      ),
    ).toBe(true)
    if (event) expect(event.sceneId).toBe(sceneId)
  })

  it('恢复章时重新编号并过滤失效映射', () => {
    const book = seedBook()
    const volume = book.volumes[0]
    const chapter = structuredClone(volume.chapters[0])
    const originalIndex = chapter.index
    const mappedScene = chapter.mappings[0]?.sceneId
    expect(mappedScene).toBeTruthy()
    volume.chapters = volume.chapters.filter(
      (item) => item.id !== chapter.id,
    )
    volume.scenes = volume.scenes.filter(
      (scene) => scene.id !== mappedScene,
    )

    const result = restoreTrashEntity(book, 'chapter', { chapter })
    expectSuccess(result)
    const restored = volume.chapters.at(-1)!
    expect(restored.id).toBe(chapter.id)
    expect(restored.index).toBeGreaterThan(originalIndex)
    expect(
      restored.mappings.some((mapping) => mapping.sceneId === mappedScene),
    ).toBe(false)
    expect(result.document).toEqual({
      type: 'chapter',
      chapterId: chapter.id,
    })
  })
})