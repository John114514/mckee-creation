import type {
  Act,
  BookData,
  Chapter,
  Character,
  Connection,
  LineData,
  Mapping,
  Scene,
  SceneOutlineVersion,
  Segment,
  VolumeData,
} from '../types'
import { ACT_LABELS, ACT_ORDER } from './labels'
import { countWords } from './words'

export interface StoreSnapshot {
  books: BookData[]
  activeBookId: string
  activeVolumeId: string
}

export function getActiveBook(state: StoreSnapshot): BookData | undefined {
  return state.books.find((b) => b.id === state.activeBookId)
}

export function getActiveVolume(state: StoreSnapshot): VolumeData | undefined {
  const book = getActiveBook(state)
  return book?.volumes.find((v) => v.id === state.activeVolumeId)
}

export function protagonistOf(book: BookData): Character | null {
  return book.characters.find((c) => c.id === book.protagonistId) ?? null
}

export function activeOutlineVersion(
  scene: Scene,
): SceneOutlineVersion | null {
  return (
    scene.outlineVersions.find(
      (version) => version.id === scene.activeOutlineVersionId,
    ) ??
    scene.outlineVersions[0] ??
    null
  )
}

export function isDraftStale(scene: Scene): boolean {
  if (!scene.draft) return false
  if (!scene.draftBasedOnOutlineVersionId) return true
  if (scene.draftBasedOnOutlineVersionId !== scene.activeOutlineVersionId) {
    return true
  }
  const based = scene.outlineVersions.find(
    (version) => version.id === scene.draftBasedOnOutlineVersionId,
  )
  if (!based) return true
  return based.revision !== scene.draftBasedOnRevision
}

export function outlineVersionLabel(
  scene: Scene,
  versionId?: string,
): string {
  const id = versionId ?? scene.draftBasedOnOutlineVersionId
  if (!id) return '未标记版本'
  return (
    scene.outlineVersions.find((version) => version.id === id)?.name ??
    '已删除版本'
  )
}

export function sublineCount(book: BookData): number {
  return book.volumes.reduce((sum, volume) => sum + volume.sublines.length, 0)
}

export function allLines(book: BookData): LineData[] {
  return book.volumes.flatMap((volume) => volume.sublines)
}

export function allActs(book: BookData): Act[] {
  return book.volumes.flatMap((volume) => [
    ...volume.acts,
    ...volume.sublines.flatMap((line) => line.acts),
  ])
}

export function findScene(
  book: BookData,
  sceneId: string,
): { scene: Scene; volume: VolumeData } | null {
  for (const volume of book.volumes) {
    const scene = volume.scenes.find((s) => s.id === sceneId)
    if (scene) return { scene, volume }
  }
  return null
}

export function findChapter(
  book: BookData,
  chapterId: string,
): { chapter: Chapter; volume: VolumeData } | null {
  for (const volume of book.volumes) {
    const chapter = volume.chapters.find((c) => c.id === chapterId)
    if (chapter) return { chapter, volume }
  }
  return null
}

export function findVolume(book: BookData, volumeId: string): VolumeData | null {
  return book.volumes.find((v) => v.id === volumeId) ?? null
}

export function findLine(book: BookData, lineId: string): LineData | null {
  return allLines(book).find((l) => l.id === lineId) ?? null
}

export function findAct(
  book: BookData,
  actId: string,
): { act: Act; line?: LineData; volume: VolumeData } | null {
  for (const volume of book.volumes) {
    const act = volume.acts.find((a) => a.id === actId)
    if (act) return { act, volume }
    for (const line of volume.sublines) {
      const subAct = line.acts.find((a) => a.id === actId)
      if (subAct) return { act: subAct, line, volume }
    }
  }
  return null
}

export function findSegment(
  book: BookData,
  segmentId: string,
): { segment: Segment; act: Act; volume: VolumeData } | null {
  for (const volume of book.volumes) {
    for (const act of volume.acts) {
      const segment = act.segments.find((s) => s.id === segmentId)
      if (segment) return { segment, act, volume }
    }
  }
  return null
}

/** 卷内场景真序：本卷四幕 → 场段 → 场景，游离区按 position 插入 */
export function volumeSequence(volume: VolumeData): Scene[] {
  const byId = new Map(volume.scenes.map((s) => [s.id, s]))
  const out: Scene[] = []
  for (const kind of ACT_ORDER) {
    const act = volume.acts.find((a) => a.kind === kind)
    if (!act) continue
    for (const segment of [...act.segments].sort((a, b) => a.index - b.index)) {
      for (const id of segment.sceneIds) {
        const scene = byId.get(id)
        if (scene) out.push(scene)
      }
    }
  }
  if (volume.freeZone) {
    const free = volume.freeZone.sceneIds
      .map((id) => byId.get(id))
      .filter((s): s is Scene => Boolean(s))
    const position = Math.max(0, Math.min(volume.freeZone.position, out.length))
    out.splice(position, 0, ...free)
  }
  return out
}

export function scenesOfActInVolume(volume: VolumeData, act: Act): Scene[] {
  const byId = new Map(volume.scenes.map((s) => [s.id, s]))
  const ids =
    act.segments.length > 0
      ? act.segments
          .slice()
          .sort((a, b) => a.index - b.index)
          .flatMap((s) => s.sceneIds)
      : act.sceneIds
  return ids.map((id) => byId.get(id)).filter((s): s is Scene => Boolean(s))
}

export function actSceneIds(act: Act): string[] {
  return act.segments.length > 0
    ? act.segments.flatMap((segment) => segment.sceneIds)
    : act.sceneIds
}

export function actsActiveInVolume(line: LineData, volume: VolumeData): Act[] {
  const ids = new Set(volume.scenes.map((scene) => scene.id))
  return line.acts.filter((act) =>
    actSceneIds(act).some((id) => ids.has(id)),
  )
}

export function lineScenesInVolume(volume: VolumeData, line: LineData): Scene[] {
  const actIds = new Set(line.acts.map((a) => a.id))
  return volumeSequence(volume).filter((scene) =>
    scene.subActIds.some((id) => actIds.has(id)),
  )
}

export function freeScenesInVolume(volume: VolumeData): Scene[] {
  return volumeSequence(volume).filter(
    (scene) => scene.container.type === 'free',
  )
}

/** 剧情线只画四幕内的场景，不插入游离区 */
export function plotSequence(volume: VolumeData): Scene[] {
  return volumeSequence(volume).filter(
    (scene) => scene.container.type !== 'free',
  )
}

export interface SublineThreadAct {
  act: Act
  scenes: Scene[]
  startCol: number
  endCol: number
}

export interface SublineThreadMarker {
  scene: Scene
  col: number
  act: Act
}

export interface SublineThread {
  line: LineData
  acts: SublineThreadAct[]
  markers: SublineThreadMarker[]
  startCol: number
  endCol: number
  recallCol?: number
  recallScene?: Scene
  preMain: boolean
  endAfterMainEnd: boolean
  markerCount: number
}

/** 支线线程：从起点到合落点；游离区场景不参与 */
export function sublineThreads(volume: VolumeData): SublineThread[] {
  const sequence = plotSequence(volume)
  const colById = new Map(sequence.map((scene, index) => [scene.id, index]))
  const lastCol = sequence.length - 1
  const threads: SublineThread[] = []

  for (const line of volume.sublines) {
    const markerByScene = new Map<string, SublineThreadMarker>()
    for (const kind of ACT_ORDER) {
      const act = line.acts.find((a) => a.kind === kind)
      if (!act) continue
      for (const sceneId of act.sceneIds) {
        const col = colById.get(sceneId)
        if (col == null) continue
        if (markerByScene.has(sceneId)) continue
        markerByScene.set(sceneId, {
          scene: sequence[col],
          col,
          act,
        })
      }
    }

    const markers = [...markerByScene.values()].sort((a, b) => a.col - b.col)
    const recallCol = line.recallSceneId
      ? colById.get(line.recallSceneId)
      : undefined
    const recallScene = recallCol != null ? sequence[recallCol] : undefined
    const preMain = Boolean(line.startBeforeMain)
    if (markers.length === 0 && !preMain) continue

    const acts: SublineThreadAct[] = []
    const firstMarkerCol = markers[0]?.col ?? 0
    for (const kind of ACT_ORDER) {
      const act = line.acts.find((a) => a.kind === kind)
      if (!act) continue
      const scenes: Scene[] = []
      const cols: number[] = []
      for (const sceneId of act.sceneIds) {
        const col = colById.get(sceneId)
        if (col == null) continue
        scenes.push(sequence[col])
        cols.push(col)
      }
      if (scenes.length > 0) {
        acts.push({
          act,
          scenes,
          startCol: Math.min(...cols),
          endCol: Math.max(...cols),
        })
      } else if (preMain && kind === 'qi') {
        acts.push({
          act,
          scenes: [],
          startCol: 0,
          endCol: recallCol ?? firstMarkerCol,
        })
      }
    }

    if (acts.length === 0 && markers.length === 0) continue
    const startCol = preMain ? 0 : firstMarkerCol
    const heAct = acts.find((a) => a.act.kind === 'he')
    const endCol = heAct?.endCol ?? (markers[markers.length - 1]?.col ?? 0)

    threads.push({
      line,
      acts,
      markers,
      startCol,
      endCol,
      recallCol,
      recallScene,
      preMain,
      endAfterMainEnd: lastCol >= 0 && endCol >= lastCol,
      markerCount: markers.length,
    })
  }

  threads.sort(
    (a, b) =>
      a.startCol - b.startCol || a.line.name.localeCompare(b.line.name),
  )
  return threads
}

export interface SceneSublineTag {
  line: LineData
  act: Act
}

/** 场景上的支线标签：支线名 + 幕，用于树/剧情线/卡片 */
export function sceneSublineTags(
  book: BookData,
  scene: Scene,
): SceneSublineTag[] {
  const tags: SceneSublineTag[] = []
  for (const id of scene.subActIds) {
    const found = findAct(book, id)
    if (found?.line) tags.push({ line: found.line, act: found.act })
  }
  return tags
}

export function chapterWords(chapter: Chapter): number {
  return countWords(chapter.text)
}

export function volumeWords(volume: VolumeData): number {
  return volume.chapters.reduce((sum, c) => sum + chapterWords(c), 0)
}

export function bookTotalWords(book: BookData): number {
  return book.volumes.reduce((sum, v) => sum + volumeWords(v), 0)
}

export function mappingWords(chapter: Chapter, mapping: Mapping): number {
  if (typeof mapping.words === 'number') return mapping.words
  const words = chapterWords(chapter)
  return chapter.mappings.length > 0
    ? Math.round(words / chapter.mappings.length)
    : 0
}

/** 场景字数估算：按映射章的字数均摊；标了 words 的映射以 words 为准 */
export function sceneEstimatedWords(volume: VolumeData, sceneId: string): number {
  let total = 0
  for (const chapter of volume.chapters) {
    const mappings = chapter.mappings.filter((m) => m.sceneId === sceneId)
    if (mappings.length === 0) continue
    for (const mapping of mappings) {
      total += mappingWords(chapter, mapping)
    }
  }
  return total
}

export function sceneCount(book: BookData): number {
  return book.volumes.reduce((sum, v) => sum + v.scenes.length, 0)
}

export function writtenSceneCount(book: BookData): number {
  return book.volumes.reduce(
    (sum, v) => sum + v.scenes.filter((s) => s.status === 'written').length,
    0,
  )
}

export function containerLabel(volume: VolumeData, scene: Scene): string {
  const container = scene.container
  if (container.type === 'free') {
    return volume.freeZone?.title ?? '游离区'
  }
  for (const act of volume.acts) {
    const segment = act.segments.find((s) => s.id === container.segmentId)
    if (segment) return `${ACT_LABELS[act.kind]} · ${segment.title}`
  }
  return '未归档'
}

export function targetLabel(book: BookData, id: string): string {
  const scene = findScene(book, id)
  if (scene) return scene.scene.title
  const chapter = findChapter(book, id)
  if (chapter) return chapter.chapter.title
  const act = findAct(book, id)
  if (act) {
    return act.line
      ? `${act.line.name} · ${ACT_LABELS[act.act.kind]}`
      : `${act.volume.title} · ${ACT_LABELS[act.act.kind]}`
  }
  const segment = findSegment(book, id)
  if (segment) return segment.segment.title
  const volume = book.volumes.find((v) => v.id === id)
  if (volume) return volume.title
  const line = allLines(book).find((l) => l.id === id)
  if (line) return line.name
  return id
}

export interface SubActGroup {
  line: LineData
  acts: Act[]
}

export function subActGroups(volume: VolumeData): SubActGroup[] {
  return volume.sublines.map((line) => ({ line, acts: line.acts }))
}

export function sceneChapterRefs(
  volume: VolumeData,
  sceneId: string,
): { chapter: Chapter; coverage: string; words: number }[] {
  const refs: { chapter: Chapter; coverage: string; words: number }[] = []
  for (const chapter of volume.chapters) {
    for (const m of chapter.mappings) {
      if (m.sceneId === sceneId) {
        refs.push({
          chapter,
          coverage: m.coverage,
          words: mappingWords(chapter, m),
        })
      }
    }
  }
  return refs
}

export function connectionsForScene(book: BookData, sceneId: string): Connection[] {
  return book.connections.filter(
    (c) =>
      (c.fromType === 'scene' && c.fromId === sceneId) ||
      (c.toType === 'scene' && c.toId === sceneId),
  )
}

export function allScenes(book: BookData): Scene[] {
  return book.volumes.flatMap((v) => v.scenes)
}

export function allChapters(book: BookData): Chapter[] {
  return book.volumes.flatMap((v) => v.chapters)
}

export function sceneOrderIndex(sequence: Scene[], sceneId: string): number {
  return sequence.findIndex((s) => s.id === sceneId)
}