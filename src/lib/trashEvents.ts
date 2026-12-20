import type { Chapter, Scene, Segment, VolumeData } from '../types'
import type {
  ArchivedConnection,
  ArchivedEventRef,
  ArchivedMapping,
} from './trash'

/**
 * 结构删除事件。
 *
 * store 删除卷/场段/场景/章时发出完整实体快照；项目协调器负责把快照写入
 * SQLite 回收站。浏览器原型没有项目，监听者会直接忽略。
 */
export type TrashArchivedEntity =
  | {
      kind: 'volume'
      bookId: string
      volumeId: string
      title: string
      payload: {
        volume: VolumeData
        mappings?: ArchivedMapping[]
        connections?: ArchivedConnection[]
        eventRefs?: ArchivedEventRef[]
      }
    }
  | {
      kind: 'segment'
      bookId: string
      volumeId: string
      title: string
      payload: {
        segment: Segment
        scenes: Scene[]
        mappings?: ArchivedMapping[]
        connections?: ArchivedConnection[]
        eventRefs?: ArchivedEventRef[]
      }
    }
  | {
      kind: 'scene'
      bookId: string
      volumeId: string
      title: string
      payload: {
        scene: Scene
        mappings?: ArchivedMapping[]
        connections?: ArchivedConnection[]
        eventRefs?: ArchivedEventRef[]
      }
    }
  | {
      kind: 'chapter'
      bookId: string
      volumeId: string
      title: string
      payload: { chapter: Chapter }
    }

type Listener = (entity: TrashArchivedEntity) => void

const listeners = new Set<Listener>()

export function subscribeTrashArchived(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyTrashArchived(entity: TrashArchivedEntity): void {
  for (const listener of listeners) listener(entity)
}