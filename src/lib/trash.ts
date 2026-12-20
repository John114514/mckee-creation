import type {
  Act,
  BookData,
  Chapter,
  Connection,
  Mapping,
  Scene,
  Segment,
  VolumeData,
} from '../types'
import type { WorkbenchDoc } from '../store/useStore'
import type { TrashKind } from '../data/gateway'

/**
 * 回收站实体合并。
 *
 * 删除时保存完整 JSON 快照；恢复时先把实体合并回前端 `BookData`，
 * 结构同步会重新创建结构行与文档。函数允许在报错前已部分修改传入对象，
 * 调用方应在副本上执行，失败时丢弃副本。
 */

export interface TrashRestoreSuccess {
  volumeId: string
  document: WorkbenchDoc
  label: string
}

export interface TrashRestoreFailure {
  error: string
}

export type TrashRestoreResult = TrashRestoreSuccess | TrashRestoreFailure

export interface ArchivedMapping {
  chapterId: string
  mapping: Mapping
}

export type ArchivedConnection = Connection

export interface ArchivedEventRef {
  eventId: string
  sceneId: string
}

export interface RemovedReferences {
  mappings: ArchivedMapping[]
  connections: ArchivedConnection[]
  eventRefs: ArchivedEventRef[]
}

interface StoredReferences {
  mappings: ArchivedMapping[]
  connections: ArchivedConnection[]
  eventRefs: ArchivedEventRef[]
}

function readReferences(raw: unknown): StoredReferences {
  const record = isRecord(raw) ? raw : {}
  return {
    mappings: Array.isArray(record.mappings)
      ? (record.mappings as ArchivedMapping[])
      : [],
    connections: Array.isArray(record.connections)
      ? (record.connections as ArchivedConnection[])
      : [],
    eventRefs: Array.isArray(record.eventRefs)
      ? (record.eventRefs as ArchivedEventRef[])
      : [],
  }
}

/**
 * 删除前收集会被清理的章映射、交汇连接与事件关联。
 * 快照随回收站实体保存，恢复时在引用两端都还存在的情况下补回。
 */
export function collectRemovedReferences(
  book: BookData,
  sceneIds: Set<string>,
  segmentIds: Set<string>,
  actIds: Set<string>,
): RemovedReferences {
  const mappings: ArchivedMapping[] = []
  for (const volume of book.volumes) {
    for (const chapter of volume.chapters) {
      for (const mapping of chapter.mappings) {
        if (sceneIds.has(mapping.sceneId)) {
          mappings.push({
            chapterId: chapter.id,
            mapping: JSON.parse(JSON.stringify(mapping)) as Mapping,
          })
        }
      }
    }
  }

  const removed = (type: string, id: string) =>
    (type === 'scene' && sceneIds.has(id)) ||
    (type === 'segment' && segmentIds.has(id)) ||
    (type === 'act' && actIds.has(id))

  const connections = book.connections
    .filter(
      (connection) =>
        removed(connection.fromType, connection.fromId) ||
        removed(connection.toType, connection.toId),
    )
    .map(
      (connection) =>
        JSON.parse(JSON.stringify(connection)) as ArchivedConnection,
    )

  const eventRefs: ArchivedEventRef[] = []
  for (const event of book.events) {
    if (event.sceneId && sceneIds.has(event.sceneId)) {
      eventRefs.push({ eventId: event.id, sceneId: event.sceneId })
    }
  }

  return { mappings, connections, eventRefs }
}

function sceneExists(book: BookData, sceneId: string): boolean {
  return book.volumes.some((volume) =>
    volume.scenes.some((scene) => scene.id === sceneId),
  )
}

function endpointExists(book: BookData, type: string, id: string): boolean {
  if (type === 'scene') return sceneExists(book, id)
  if (type === 'segment') {
    return book.volumes.some((volume) =>
      volume.acts.some((act) =>
        act.segments.some((segment) => segment.id === id),
      ),
    )
  }
  if (type === 'act') {
    return book.volumes.some(
      (volume) =>
        volume.acts.some((act) => act.id === id) ||
        volume.sublines.some((line) =>
          line.acts.some((act) => act.id === id),
        ),
    )
  }
  return false
}

function restoreReferences(book: BookData, rawPayload: unknown): void {
  const refs = readReferences(rawPayload)

  for (const { chapterId, mapping } of refs.mappings) {
    if (!sceneExists(book, mapping.sceneId)) continue
    for (const volume of book.volumes) {
      const chapter = volume.chapters.find((item) => item.id === chapterId)
      if (!chapter) continue
      if (
        chapter.mappings.some(
          (item) =>
            item.id === mapping.id || item.sceneId === mapping.sceneId,
        )
      ) {
        continue
      }
      chapter.mappings.push(JSON.parse(JSON.stringify(mapping)) as Mapping)
      break
    }
  }

  for (const connection of refs.connections) {
    if (book.connections.some((item) => item.id === connection.id)) continue
    if (
      !endpointExists(book, connection.fromType, connection.fromId) ||
      !endpointExists(book, connection.toType, connection.toId)
    ) {
      continue
    }
    book.connections.push(
      JSON.parse(JSON.stringify(connection)) as ArchivedConnection,
    )
  }

  for (const { eventId, sceneId } of refs.eventRefs) {
    const event = book.events.find((item) => item.id === eventId)
    if (!event || event.sceneId) continue
    if (!sceneExists(book, sceneId)) continue
    event.sceneId = sceneId
  }
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pickRecord(value: unknown, key: string): JsonRecord | null {
  if (!isRecord(value)) return null
  const nested = value[key]
  return isRecord(nested) ? nested : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function fail(message: string): TrashRestoreFailure {
  return { error: message }
}

function collectIds(book: BookData): Set<string> {
  const ids = new Set<string>()
  ids.add(book.id)
  for (const volume of book.volumes) {
    ids.add(volume.id)
    for (const act of volume.acts) {
      ids.add(act.id)
      for (const segment of act.segments) ids.add(segment.id)
    }
    for (const line of volume.sublines) {
      ids.add(line.id)
      for (const act of line.acts) ids.add(act.id)
    }
    for (const scene of volume.scenes) {
      ids.add(scene.id)
      for (const version of scene.outlineVersions) ids.add(version.id)
    }
    for (const chapter of volume.chapters) {
      ids.add(chapter.id)
      for (const mapping of chapter.mappings) ids.add(mapping.id)
    }
  }
  return ids
}

function conflict(ids: Set<string>, value: string): boolean {
  return ids.has(value)
}

function nextOrder(values: number[]): number {
  return values.reduce((max, value) => Math.max(max, value), 0) + 1
}

function filterSceneTags(volume: VolumeData, scene: Scene): void {
  const valid = new Set<string>()
  for (const act of volume.acts) valid.add(act.id)
  for (const line of volume.sublines) {
    for (const act of line.acts) valid.add(act.id)
  }
  scene.subActIds = scene.subActIds.filter((id) => valid.has(id))
}

function volumeOf(book: BookData, volumeId: string): VolumeData | null {
  return book.volumes.find((volume) => volume.id === volumeId) ?? null
}

function documentForScene(
  scene: Scene,
): { type: 'sceneOutline'; sceneId: string } {
  return { type: 'sceneOutline', sceneId: scene.id }
}

export function restoreTrashEntity(
  book: BookData,
  kind: TrashKind,
  rawPayload: unknown,
): TrashRestoreResult {
  const ids = collectIds(book)

  if (kind === 'volume') {
    const volume = pickRecord(rawPayload, 'volume') as unknown as VolumeData | null
    if (!volume || !asString(volume.id) || !asString(volume.title)) {
      return fail('卷快照格式不正确')
    }
    if (conflict(ids, volume.id)) {
      return fail(`卷 ${volume.id} 已存在，无法重复恢复`)
    }
    for (const act of volume.acts ?? []) {
      if (conflict(ids, act.id)) return fail(`幕 ${act.id} 已存在`)
      for (const segment of act.segments ?? []) {
        if (conflict(ids, segment.id)) return fail(`场段 ${segment.id} 已存在`)
      }
    }
    for (const scene of volume.scenes ?? []) {
      if (conflict(ids, scene.id)) return fail(`场景 ${scene.id} 已存在`)
      for (const version of scene.outlineVersions ?? []) {
        if (conflict(ids, version.id)) return fail(`大纲版本 ${version.id} 已存在`)
      }
    }
    for (const chapter of volume.chapters ?? []) {
      if (conflict(ids, chapter.id)) return fail(`章 ${chapter.id} 已存在`)
    }
    volume.bookId = book.id
    volume.order = nextOrder(book.volumes.map((item) => item.order))
    book.volumes.push(volume)
    restoreReferences(book, rawPayload)
    return {
      volumeId: volume.id,
      document: { type: 'volumeOutline', volumeId: volume.id },
      label: `卷「${volume.title}」`,
    }
  }

  if (kind === 'segment') {
    const segment = pickRecord(rawPayload, 'segment') as unknown as Segment | null
    if (!segment || !asString(segment.id) || !asString(segment.actId)) {
      return fail('场段快照格式不正确')
    }
    const sceneRecords = Array.isArray(
      (rawPayload as JsonRecord).scenes,
    )
      ? ((rawPayload as JsonRecord).scenes as unknown[])
      : []
    const scenes = sceneRecords as Scene[]
    if (conflict(ids, segment.id)) {
      return fail(`场段 ${segment.id} 已存在，无法重复恢复`)
    }
    let volume: VolumeData | null = null
    let act: Act | null = null
    for (const candidate of book.volumes) {
      const found = candidate.acts.find((item) => item.id === segment.actId)
      if (found) {
        volume = candidate
        act = found
        break
      }
    }
    if (!volume || !act) {
      return fail('所属幕已删除，无法单独恢复场段')
    }
    for (const scene of scenes) {
      if (conflict(ids, scene.id)) return fail(`场景 ${scene.id} 已存在`)
      for (const version of scene.outlineVersions ?? []) {
        if (conflict(ids, version.id)) return fail(`大纲版本 ${version.id} 已存在`)
      }
      if (
        scene.container.type !== 'segment' ||
        scene.container.segmentId !== segment.id
      ) {
        return fail(`场景 ${scene.id} 不属于这个场段`)
      }
    }

    segment.index = nextOrder(act.segments.map((item) => item.index))
    if (/^场段 \d+$/.test(segment.title)) {
      segment.title = `场段 ${segment.index}`
    }
    segment.sceneIds = []
    act.segments.push(segment)
    for (const [index, scene] of scenes.entries()) {
      scene.volumeId = volume.id
      scene.order = index + 1
      filterSceneTags(volume, scene)
      segment.sceneIds.push(scene.id)
      volume.scenes.push(scene)
    }
    restoreReferences(book, rawPayload)
    return {
      volumeId: volume.id,
      document: { type: 'volumeOutline', volumeId: volume.id },
      label: `场段「${segment.title}」`,
    }
  }

  if (kind === 'scene') {
    const scene = pickRecord(rawPayload, 'scene') as unknown as Scene | null
    if (!scene || !asString(scene.id) || !asString(scene.volumeId)) {
      return fail('场景快照格式不正确')
    }
    const volume = volumeOf(book, scene.volumeId)
    if (!volume) return fail('所属卷已删除，无法单独恢复场景')
    if (conflict(ids, scene.id)) {
      return fail(`场景 ${scene.id} 已存在，无法重复恢复`)
    }
    for (const version of scene.outlineVersions ?? []) {
      if (conflict(ids, version.id)) return fail(`大纲版本 ${version.id} 已存在`)
    }

    let orderSource: number[] = []
    if (scene.container.type === 'segment') {
      const segmentId = scene.container.segmentId
      const segment = volume.acts
        .flatMap((act) => act.segments)
        .find((item) => item.id === segmentId)
      if (!segment) {
        return fail('所属场段已删除，请先恢复场段')
      }
      orderSource = volume.scenes
        .filter(
          (item) =>
            item.container.type === 'segment' &&
            item.container.segmentId === segment.id,
        )
        .map((item) => item.order)
      scene.order = nextOrder(orderSource)
      segment.sceneIds.push(scene.id)
    } else {
      const zoneId = scene.container.freeZoneId
      let zone = volume.freeZone
      if (!zone) {
        zone = {
          id: zoneId,
          title: '游离区',
          note: '从回收站恢复的游离场景',
          position: 1,
          sceneIds: [],
        }
        volume.freeZone = zone
      } else if (zone.id !== zoneId) {
        return fail('场景指向的游离区已变更，无法恢复')
      }
      orderSource = volume.scenes
        .filter((item) => item.container.type === 'free')
        .map((item) => item.order)
      scene.order = nextOrder(orderSource)
      zone.sceneIds.push(scene.id)
    }

    if (scene.outlineVersions.length === 0) {
      return fail('场景没有任何大纲版本，无法恢复')
    }
    if (
      !scene.outlineVersions.some(
        (version) => version.id === scene.activeOutlineVersionId,
      )
    ) {
      scene.activeOutlineVersionId = scene.outlineVersions[0].id
    }
    filterSceneTags(volume, scene)
    volume.scenes.push(scene)
    restoreReferences(book, rawPayload)
    return {
      volumeId: volume.id,
      document: documentForScene(scene),
      label: `场景「${scene.title}」`,
    }
  }

  const chapter = pickRecord(rawPayload, 'chapter') as unknown as Chapter | null
  if (!chapter || !asString(chapter.id) || !asString(chapter.volumeId)) {
    return fail('章快照格式不正确')
  }
  const volume = volumeOf(book, chapter.volumeId)
  if (!volume) return fail('所属卷已删除，无法恢复章')
  if (conflict(ids, chapter.id)) {
    return fail(`章 ${chapter.id} 已存在，无法重复恢复`)
  }
  const sceneIds = new Set(volume.scenes.map((scene) => scene.id))
  chapter.index = nextOrder(volume.chapters.map((item) => item.index))
  chapter.mappings = (chapter.mappings ?? []).filter((mapping) =>
    sceneIds.has(mapping.sceneId),
  )
  volume.chapters.push(chapter)
  return {
    volumeId: volume.id,
    document: { type: 'chapter', chapterId: chapter.id },
    label: `章「${chapter.title}」`,
  }
}