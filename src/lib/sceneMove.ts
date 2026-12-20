import type { BookData, Scene } from '../types'
import { ACT_LABELS, ACT_ORDER } from './labels'

export interface SceneMoveTarget {
  value: string
  label: string
  container: Scene['container']
}

/** 同一卷内可移动到的场段/游离区；不包含当前容器。 */
export function sceneMoveTargets(
  book: BookData,
  scene: Scene,
): SceneMoveTarget[] {
  const volume = book.volumes.find((item) => item.id === scene.volumeId)
  if (!volume) return []

  const targets: SceneMoveTarget[] = []
  for (const kind of ACT_ORDER) {
    const act = volume.acts.find((item) => item.kind === kind)
    if (!act) continue
    for (const segment of [...act.segments].sort(
      (left, right) => left.index - right.index,
    )) {
      if (
        scene.container.type === 'segment' &&
        scene.container.segmentId === segment.id
      ) {
        continue
      }
      targets.push({
        value: `segment:${segment.id}`,
        label: `${ACT_LABELS[kind]} · ${segment.title}（${segment.sceneIds.length} 场）`,
        container: { type: 'segment', segmentId: segment.id },
      })
    }
  }

  if (
    volume.freeZone &&
    !(
      scene.container.type === 'free' &&
      scene.container.freeZoneId === volume.freeZone.id
    )
  ) {
    targets.push({
      value: `free:${volume.freeZone.id}`,
      label: `${volume.freeZone.title}（${volume.freeZone.sceneIds.length} 场）`,
      container: { type: 'free', freeZoneId: volume.freeZone.id },
    })
  }

  return targets
}