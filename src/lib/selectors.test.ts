import { describe, expect, it } from 'vitest'
import { makeSeed } from '../data/seed'
import {
  allScenes,
  plotSequence,
  sceneCount,
  sublineThreads,
  volumeSequence,
  volumeWords,
  writtenSceneCount,
} from './selectors'

const books = makeSeed()
const mist = books.find((book) => book.id === 'book-mist')!
const v1 = mist.volumes.find((volume) => volume.id === 'v1')!
const v2 = mist.volumes.find((volume) => volume.id === 'v2')!
const v3 = mist.volumes.find((volume) => volume.id === 'v3')!

describe('volumeSequence', () => {
  it('keeps one copy of every mainline scene in reading order', () => {
    expect(volumeSequence(v1)).toHaveLength(20)
    expect(plotSequence(v1)).toHaveLength(20)
    expect(new Set(volumeSequence(v1).map((scene) => scene.id)).size).toBe(20)
  })

  it('includes free-zone scenes in the full sequence but not the plot sequence', () => {
    expect(volumeSequence(v2)).toHaveLength(23)
    expect(plotSequence(v2)).toHaveLength(20)
    expect(volumeSequence(v2).some((scene) => scene.id.startsWith('v2-free'))).toBe(true)
    expect(plotSequence(v2).some((scene) => scene.id.startsWith('v2-free'))).toBe(false)
  })

  it('keeps the third volume at 20 scenes', () => {
    expect(volumeSequence(v3)).toHaveLength(20)
  })
})

describe('sublineThreads', () => {
  it('creates one continuous thread for each v1 subline', () => {
    const threads = sublineThreads(v1)
    expect(threads).toHaveLength(3)
    expect(threads.every((thread) => thread.markers.length > 0)).toBe(true)
  })

  it('aligns the pre-main thread start with the main start', () => {
    const lin = sublineThreads(v1).find((thread) => thread.line.id === 'v1-lin')!
    expect(lin.preMain).toBe(true)
    expect(lin.startCol).toBe(0)
    expect(lin.endAfterMainEnd).toBe(false)
    expect(lin.recallScene?.id).toBe('v1-qi-s3')
  })

  it('does not use free-zone scenes as thread markers', () => {
    for (const thread of sublineThreads(v2)) {
      for (const marker of thread.markers) {
        expect(marker.scene.container.type).toBe('segment')
      }
    }
  })
})

describe('statistics and fixture shape', () => {
  it('counts scenes without duplicating tagged scenes', () => {
    expect(sceneCount(mist)).toBe(allScenes(mist).length)
    expect(sceneCount(mist)).toBe(63)
    expect(writtenSceneCount(mist)).toBeGreaterThan(0)
  })

  it('has a positive word count for the first volume', () => {
    expect(volumeWords(v1)).toBeGreaterThan(0)
  })
})