import { describe, expect, it } from 'vitest'
import { makeSeed } from '../data/seed'
import { sceneMoveTargets } from './sceneMove'

describe('场景移动目标', () => {
  it('游离场景可移动到本卷场段，排除当前游离区', () => {
    const book = makeSeed()[0]
    const volume = book.volumes.find((item) =>
      item.scenes.some((scene) => scene.container.type === 'free'),
    )
    expect(volume).toBeDefined()
    const scene = volume!.scenes.find(
      (item) => item.container.type === 'free',
    )!
    const targets = sceneMoveTargets(book, scene)

    expect(volume!.freeZone).toBeDefined()
    expect(targets.some((target) => target.value.startsWith('free:'))).toBe(
      false,
    )
    expect(targets.some((target) => target.value.startsWith('segment:'))).toBe(
      true,
    )
    expect(
      targets.every(
        (target) =>
          target.container.type === 'segment' ||
          target.container.freeZoneId === volume!.freeZone!.id,
      ),
    ).toBe(true)
    expect(targets.every((target) => target.label.length > 0)).toBe(true)
  })

  it('场段场景可移动到其他场段或游离区，排除当前场段', () => {
    const book = makeSeed()[0]
    const volume = book.volumes[0]
    const segment = volume.acts[0].segments[0]
    const scene = volume.scenes.find(
      (item) =>
        item.container.type === 'segment' &&
        item.container.segmentId === segment.id,
    )!
    const targets = sceneMoveTargets(book, scene)

    expect(targets.some((target) => target.value === `segment:${segment.id}`)).toBe(
      false,
    )
    expect(
      targets.some((target) => target.container.type === 'free'),
    ).toBe(volume.freeZone !== undefined)
  })

  it('不包含其他卷的场景结构', () => {
    const books = makeSeed()
    const book = books[0]
    const volume = book.volumes[0]
    const scene = volume.scenes[0]
    const otherVolume = books[1].volumes[0]
    const otherSegmentIds = new Set(
      otherVolume.acts.flatMap((act) =>
        act.segments.map((segment) => segment.id),
      ),
    )
    const targets = sceneMoveTargets(book, scene)

    expect(
      targets.some(
        (target) =>
          target.container.type === 'segment' &&
          otherSegmentIds.has(target.container.segmentId),
      ),
    ).toBe(false)
  })
})