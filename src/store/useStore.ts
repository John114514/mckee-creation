import { create } from 'zustand'
import { persist, type PersistStorage } from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'
import type {
  Act,
  BookData,
  Character,
  CharacterRelation,
  Chapter,
  Connection,
  Coverage,
  LineData,
  LocationData,
  Mapping,
  Membership,
  Organization,
  Scene,
  SceneOutlineVersion,
  SceneStatus,
  Segment,
  StoryEvent,
  VolumeData,
} from '../types'
import { makeSeed } from '../data/seed'
import { uid } from '../lib/id'
import { ACT_ORDER } from '../lib/labels'
import {
  readDefaultChapterTargetWords,
  writeDefaultChapterTargetWords,
} from '../lib/chapterDefaults'
import type { ProjectPosition } from '../lib/projectSessions'
import { notifyDocumentChanged } from '../lib/documentEvents'
import {
  notifyTrashArchived,
  type TrashArchivedEntity,
} from '../lib/trashEvents'
import {
  collectRemovedReferences,
  restoreTrashEntity,
} from '../lib/trash'
import type { TrashKind } from '../data/gateway'
import {
  findAct as findActInBook,
  findScene as findSceneInBook,
  findSegment as findSegmentInBook,
} from '../lib/selectors'

export type ViewKey = 'shelf' | 'timeline' | 'workbench' | 'settings'

/**
 * local：浏览器/localStorage 原型数据，可编辑并写回 JSON。
 * sqlite-preview：从 SQLite 项目读出的临时预览；M2 接入保存前不写回项目。
 */
export type DataSource = 'local' | 'sqlite-preview' | 'sqlite-readonly'

export type WorkbenchDoc =
  | { type: 'bookOutline' }
  | { type: 'volumeOutline'; volumeId: string }
  | { type: 'sceneOutline'; sceneId: string }
  | { type: 'sceneDraft'; sceneId: string }
  | { type: 'chapter'; chapterId: string }

export type LeftPanel = 'structure' | 'chapters'

interface StoreState {
  books: BookData[]
  source: DataSource
  projectPath: string | null
  activeBookId: string
  activeVolumeId: string
  view: ViewKey
  selectedSceneId: string | null
  selectedChapterId: string | null
  sceneDrawer: boolean
  leftPanel: LeftPanel
  activeDoc: WorkbenchDoc
  showSegments: boolean
  showChapterTicks: boolean
}

interface StoreActions {
  enterSqlitePreview: (
    books: BookData[],
    projectPath: string,
    position?: ProjectPosition | null,
  ) => void
  enterReadOnlyPreview: (books: BookData[], projectPath: string) => void
  exitSqlitePreview: () => void
  setView: (view: ViewKey) => void
  setActiveBook: (bookId: string) => void
  setActiveVolume: (volumeId: string) => void
  setLeftPanel: (panel: LeftPanel) => void
  openDocument: (doc: WorkbenchDoc) => void
  selectScene: (sceneId: string | null) => void
  selectChapter: (chapterId: string | null) => void
  openSceneDrawer: () => void
  closeSceneDrawer: () => void
  toggleSegments: () => void
  toggleChapterTicks: () => void
  setProtagonist: (characterId: string) => void
  updateBookMeta: (
    patch: Partial<Pick<BookData, 'title' | 'subtitle' | 'genre' | 'targetWords'>>,
  ) => void
  updateBookOutline: (text: string) => void
  updateVolumeOutline: (volumeId: string, text: string) => void
  updateOutlineVersion: (
    sceneId: string,
    versionId: string,
    text: string,
  ) => void
  setActiveOutlineVersion: (sceneId: string, versionId: string) => void
  addOutlineVersion: (sceneId: string, copyActive?: boolean) => void
  renameOutlineVersion: (
    sceneId: string,
    versionId: string,
    name: string,
  ) => void
  removeOutlineVersion: (sceneId: string, versionId: string) => void
  markDraftReconciled: (sceneId: string) => void
  updateScene: (sceneId: string, patch: Partial<Scene>) => void
  setSceneStatus: (sceneId: string, status: SceneStatus) => void
  addScene: (segmentId: string) => void
  addFreeScene: (volumeId?: string) => void
  removeScene: (sceneId: string) => void
  addSegment: (actId: string) => string | null
  removeSegment: (segmentId: string) => void
  moveScene: (sceneId: string, direction: -1 | 1) => void
  moveSceneTo: (sceneId: string, container: Scene['container']) => void
  toggleSceneSubAct: (sceneId: string, actId: string) => void
  addSubline: (volumeId: string, name: string) => void
  updateChapter: (chapterId: string, patch: Partial<Chapter>) => void
  addChapter: (volumeId?: string) => void
  removeChapter: (chapterId: string) => void
  addMapping: (
    chapterId: string,
    sceneId: string,
    coverage?: Coverage,
  ) => void
  updateMapping: (
    chapterId: string,
    mappingId: string,
    patch: Partial<Mapping>,
  ) => void
  removeMapping: (chapterId: string, mappingId: string) => void
  addConnection: (connection: Omit<Connection, 'id'>) => void
  updateConnection: (connectionId: string, patch: Partial<Connection>) => void
  removeConnection: (connectionId: string) => void
  addVolume: () => void
  removeVolume: (volumeId: string) => void
  restoreTrashedEntity: (
    bookId: string,
    kind: TrashKind,
    payload: unknown,
  ) => string | null
  createBook: (title: string) => void
  renameBook: (bookId: string, title: string) => void
  addCharacter: () => void
  updateCharacter: (id: string, patch: Partial<Character>) => void
  removeCharacter: (id: string) => void
  addLocation: () => void
  updateLocation: (id: string, patch: Partial<LocationData>) => void
  removeLocation: (id: string) => void
  addEvent: () => void
  updateEvent: (id: string, patch: Partial<StoryEvent>) => void
  removeEvent: (id: string) => void
  addOrganization: () => string
  updateOrganization: (id: string, patch: Partial<Organization>) => void
  removeOrganization: (id: string) => void
  addMembership: (membership: Omit<Membership, 'id'>) => void
  updateMembership: (id: string, patch: Partial<Membership>) => void
  removeMembership: (id: string) => void
  bulkAddOrganizationMembers: (
    sourceOrgId: string,
    targetOrgId: string,
    fromVolumeId: string,
    toVolumeId?: string,
  ) => void
  addCharacterRelation: (relation: Omit<CharacterRelation, 'id'>) => void
  updateCharacterRelation: (
    id: string,
    patch: Partial<CharacterRelation>,
  ) => void
  removeCharacterRelation: (id: string) => void
  resetDemo: () => void
}

export type Store = StoreState & StoreActions

function activeBook(state: { books: BookData[]; activeBookId: string }) {
  return state.books.find((b) => b.id === state.activeBookId)
}

function activeVolume(state: {
  books: BookData[]
  activeBookId: string
  activeVolumeId: string
}) {
  return activeBook(state)?.volumes.find((v) => v.id === state.activeVolumeId)
}

function volumeOrderIn(book: BookData, volumeId: string): number {
  return book.volumes.findIndex((volume) => volume.id === volumeId)
}

function intervalValid(
  book: BookData,
  fromVolumeId: string,
  toVolumeId?: string,
): boolean {
  const from = volumeOrderIn(book, fromVolumeId)
  if (from < 0) return false
  if (!toVolumeId) return true
  const to = volumeOrderIn(book, toVolumeId)
  return to >= from
}

function linkActiveAt(
  book: BookData,
  link: { fromVolumeId: string; toVolumeId?: string },
  volumeId: string,
): boolean {
  const current = volumeOrderIn(book, volumeId)
  const from = volumeOrderIn(book, link.fromVolumeId)
  if (current < 0 || from < 0 || from > current) return false
  if (!link.toVolumeId) return true
  const to = volumeOrderIn(book, link.toVolumeId)
  return to < 0 ? true : current <= to
}

function volumeOfChapter(
  book: BookData,
  chapterId: string,
): VolumeData | undefined {
  return book.volumes.find((v) => v.chapters.some((c) => c.id === chapterId))
}

function volumeOfScene(
  book: BookData,
  sceneId: string,
): VolumeData | undefined {
  return book.volumes.find((v) => v.scenes.some((s) => s.id === sceneId))
}

/** 从整本书清除场景 id 的所有引用；调用方负责先/后处理卷级容器。 */
function purgeSceneReferences(book: BookData, sceneIds: Set<string>): void {
  if (sceneIds.size === 0) return

  for (const volume of book.volumes) {
    volume.scenes = volume.scenes.filter((scene) => !sceneIds.has(scene.id))
    for (const act of volume.acts) {
      for (const segment of act.segments) {
        segment.sceneIds = segment.sceneIds.filter((id) => !sceneIds.has(id))
      }
      act.sceneIds = act.sceneIds.filter((id) => !sceneIds.has(id))
    }
    for (const line of volume.sublines) {
      for (const act of line.acts) {
        act.sceneIds = act.sceneIds.filter((id) => !sceneIds.has(id))
      }
      if (line.recallSceneId && sceneIds.has(line.recallSceneId)) {
        line.recallSceneId = undefined
      }
    }
    if (volume.freeZone) {
      const hadScenes = volume.freeZone.sceneIds.length > 0
      volume.freeZone.sceneIds = volume.freeZone.sceneIds.filter(
        (id) => !sceneIds.has(id),
      )
      if (hadScenes && volume.freeZone.sceneIds.length === 0) {
        volume.freeZone = undefined
      }
    }
    for (const chapter of volume.chapters) {
      chapter.mappings = chapter.mappings.filter(
        (mapping) => !sceneIds.has(mapping.sceneId),
      )
    }
  }

  book.connections = book.connections.filter(
    (connection) =>
      !(connection.fromType === 'scene' && sceneIds.has(connection.fromId)) &&
      !(connection.toType === 'scene' && sceneIds.has(connection.toId)),
  )

  for (const event of book.events) {
    if (event.sceneId && sceneIds.has(event.sceneId)) {
      event.sceneId = undefined
    }
  }
}

function snapshotEntity<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function reindexSegments(act: Act): void {
  act.segments.sort((a, b) => a.index - b.index)
  act.segments.forEach((segment, index) => {
    segment.index = index + 1
    if (/^场段 \d+$/.test(segment.title)) {
      segment.title = `场段 ${index + 1}`
    }
  })
}

function fallbackDocForVolume(volume: VolumeData): WorkbenchDoc {
  const chapter = volume.chapters[0]
  return chapter
    ? { type: 'chapter', chapterId: chapter.id }
    : { type: 'volumeOutline', volumeId: volume.id }
}

function repairVolumeIntervals<
  T extends { fromVolumeId: string; toVolumeId?: string },
>(
  book: BookData,
  items: T[],
  deletedVolumeId: string,
  prevVolumeId?: string,
  nextVolumeId?: string,
): T[] {
  return items.filter((item) => {
    const fromDeleted = item.fromVolumeId === deletedVolumeId
    const toDeleted = item.toVolumeId === deletedVolumeId
    if (fromDeleted && toDeleted) return false
    if (fromDeleted) {
      if (!nextVolumeId) return false
      item.fromVolumeId = nextVolumeId
    } else if (toDeleted) {
      if (!prevVolumeId) return false
      item.toVolumeId = prevVolumeId
    }
    const from = volumeOrderIn(book, item.fromVolumeId)
    if (from < 0) return false
    if (item.toVolumeId) {
      const to = volumeOrderIn(book, item.toVolumeId)
      if (to < from) return false
    }
    return true
  })
}

function collectVolumeReferences(volume: VolumeData): {
  sceneIds: Set<string>
  actIds: Set<string>
  segmentIds: Set<string>
} {
  return {
    sceneIds: new Set(volume.scenes.map((scene) => scene.id)),
    actIds: new Set([
      ...volume.acts.map((act) => act.id),
      ...volume.sublines.flatMap((line) => line.acts.map((act) => act.id)),
    ]),
    segmentIds: new Set(
      volume.acts.flatMap((act) => act.segments.map((segment) => segment.id)),
    ),
  }
}

function makeVolumeShell(
  bookId: string,
  title: string,
  order: number,
): VolumeData {
  const vid = uid('vol')
  const acts: Act[] = ACT_ORDER.map((kind) => {
    const actId = `${vid}-main-${kind}`
    const count = kind === 'he' ? 2 : 6
    const segments: Segment[] = Array.from({ length: count }, (_, i) => ({
      id: `${actId}-seg-${i + 1}`,
      actId,
      index: i + 1,
      title: `场段 ${i + 1}`,
      beat: '',
      pace: 'normal',
      sceneIds: [],
    }))
    return {
      id: actId,
      kind,
      summary: '',
      entry: '',
      exit: '',
      turningPoint: '',
      targetWords: kind === 'he' ? 30000 : 60000,
      segments,
      sceneIds: [],
    }
  })
  return {
    id: vid,
    bookId,
    title,
    order,
    mainConflict: '',
    volumeOutline: '卷总大纲：写本卷的剧情走向。',
    acts,
    sublines: [],
    scenes: [],
    chapters: [],
  }
}

const SUBLINE_COLORS = [
  '#7a4f8a',
  '#2f6f8f',
  '#9a6426',
  '#4f6b45',
  '#8a4f3d',
]

function makeSublineShell(volume: VolumeData, name: string): LineData {
  const lineId = uid('line')
  const used = new Set(volume.sublines.map((line) => line.color))
  const color =
    SUBLINE_COLORS.find((candidate) => !used.has(candidate)) ??
    SUBLINE_COLORS[volume.sublines.length % SUBLINE_COLORS.length]
  return {
    id: lineId,
    name: name.trim() || `支线 ${volume.sublines.length + 1}`,
    kind: 'sub',
    color,
    theme: '',
    startBeforeMain: false,
    startNote: '',
    acts: ACT_ORDER.map((kind) => ({
      id: `${lineId}-${kind}`,
      lineId,
      kind,
      summary: '',
      entry: '',
      exit: '',
      turningPoint: '',
      targetWords: 20000,
      segments: [],
      sceneIds: [],
    })),
  }
}

function makeChapterShell(
  volumeId: string,
  index: number,
  targetWords = 3000,
): Chapter {
  return {
    id: uid('ch'),
    volumeId,
    index,
    title: `第 ${index} 章`,
    text: '',
    targetWords: Number.isFinite(targetWords) ? targetWords : 3000,
    status: 'draft',
    mappings: [],
  }
}

interface LocalWorkspaceSnapshot {
  books: BookData[]
  activeBookId: string
  activeVolumeId: string
  view: ViewKey
  selectedSceneId: string | null
  selectedChapterId: string | null
  sceneDrawer: boolean
  leftPanel: LeftPanel
  activeDoc: WorkbenchDoc
  showSegments: boolean
  showChapterTicks: boolean
}

let localWorkspace: LocalWorkspaceSnapshot | null = null
/**
 * SQLite 预览期间暂停写入 localStorage，避免把只读项目覆盖掉用户原来的
 * 浏览器草稿。退出预览时恢复原快照，本地存档保持不变。
 */
let persistLocalWorkspace = true

const workspaceStorage: PersistStorage<Store> = {
  getItem: (name) => {
    try {
      const raw = localStorage.getItem(name)
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  },
  setItem: (name, value) => {
    if (!persistLocalWorkspace) return
    try {
      localStorage.setItem(name, JSON.stringify(value))
    } catch {
      // localStorage 写满时不能影响编辑器；文件保存仍可作为出口。
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name)
    } catch {
      // 忽略不可用的 localStorage。
    }
  },
}

function initialDocument(book: BookData | undefined): WorkbenchDoc {
  const volume = book?.volumes[0]
  const chapter = volume?.chapters[0]
  if (chapter) return { type: 'chapter', chapterId: chapter.id }
  if (volume) return { type: 'volumeOutline', volumeId: volume.id }
  return { type: 'bookOutline' }
}

export function leftPanelForDoc(doc: WorkbenchDoc): LeftPanel {
  return doc.type === 'chapter' ? 'chapters' : 'structure'
}

interface PreviewSelection {
  book: BookData | undefined
  volume: VolumeData | undefined
  activeDoc: WorkbenchDoc
  selectedChapterId: string | null
  selectedSceneId: string | null
}

function validChapterInVolume(
  volume: VolumeData,
  chapterId: string | null | undefined,
): string | null {
  if (!chapterId) return null
  return volume.chapters.some((chapter) => chapter.id === chapterId)
    ? chapterId
    : null
}

function validSceneInVolume(
  volume: VolumeData,
  sceneId: string | null | undefined,
): string | null {
  if (!sceneId) return null
  return volume.scenes.some((scene) => scene.id === sceneId) ? sceneId : null
}

/** 恢复上次文档；目标实体已不存在时整份回退到第一章。 */
function resolvePreviewSelection(
  books: BookData[],
  position?: ProjectPosition | null,
): PreviewSelection {
  const book =
    books.find((candidate) => candidate.id === position?.bookId) ?? books[0]
  if (!book) {
    return {
      book: undefined,
      volume: undefined,
      activeDoc: { type: 'bookOutline' },
      selectedChapterId: null,
      selectedSceneId: null,
    }
  }

  const doc = position?.activeDoc
  if (doc?.type === 'chapter') {
    const volume = volumeOfChapter(book, doc.chapterId)
    if (volume) {
      return {
        book,
        volume,
        activeDoc: doc,
        selectedChapterId: doc.chapterId,
        selectedSceneId: validSceneInVolume(volume, position?.sceneId),
      }
    }
  }
  if (doc?.type === 'sceneOutline' || doc?.type === 'sceneDraft') {
    const volume = volumeOfScene(book, doc.sceneId)
    if (volume) {
      return {
        book,
        volume,
        activeDoc: doc,
        selectedChapterId: validChapterInVolume(
          volume,
          position?.chapterId,
        ),
        selectedSceneId: doc.sceneId,
      }
    }
  }
  if (doc?.type === 'volumeOutline') {
    const volume = book.volumes.find((candidate) => candidate.id === doc.volumeId)
    if (volume) {
      return {
        book,
        volume,
        activeDoc: doc,
        selectedChapterId: validChapterInVolume(
          volume,
          position?.chapterId,
        ),
        selectedSceneId: validSceneInVolume(volume, position?.sceneId),
      }
    }
  }
  if (doc?.type === 'bookOutline') {
    const volume =
      book.volumes.find((candidate) => candidate.id === position?.volumeId) ??
      book.volumes[0]
    return {
      book,
      volume,
      activeDoc: doc,
      selectedChapterId: volume
        ? validChapterInVolume(volume, position?.chapterId)
        : null,
      selectedSceneId: volume
        ? validSceneInVolume(volume, position?.sceneId)
        : null,
    }
  }

  const volume = book.volumes[0]
  const activeDoc = initialDocument(book)
  return {
    book,
    volume,
    activeDoc,
    selectedChapterId:
      activeDoc.type === 'chapter' ? activeDoc.chapterId : null,
    selectedSceneId: null,
  }
}

const useStoreBase = create<Store>()(
  persist(
    immer((set, get) => ({
      books: makeSeed(),
      source: 'local',
      projectPath: null,
      activeBookId: 'book-mist',
      activeVolumeId: 'v1',
      view: 'workbench',
      selectedSceneId: 'v1-qi-s2',
      selectedChapterId: 'v1-ch1',
      sceneDrawer: false,
      leftPanel: 'structure',
      activeDoc: { type: 'chapter', chapterId: 'v1-ch1' },
      showSegments: true,
      showChapterTicks: true,

      enterSqlitePreview: (books, projectPath, position) => {
        const current = get()
        if (current.source === 'local') {
          localWorkspace = {
            books: current.books,
            activeBookId: current.activeBookId,
            activeVolumeId: current.activeVolumeId,
            view: current.view,
            selectedSceneId: current.selectedSceneId,
            selectedChapterId: current.selectedChapterId,
            sceneDrawer: current.sceneDrawer,
            leftPanel: current.leftPanel,
            activeDoc: current.activeDoc,
            showSegments: current.showSegments,
            showChapterTicks: current.showChapterTicks,
          }
        }
        persistLocalWorkspace = false
        set((state) => {
          const selection = resolvePreviewSelection(books, position)
          state.source = 'sqlite-preview'
          state.projectPath = projectPath
          state.books = books
          state.activeBookId = selection.book?.id ?? ''
          state.activeVolumeId = selection.volume?.id ?? ''
          state.selectedSceneId = selection.selectedSceneId
          state.selectedChapterId = selection.selectedChapterId
          state.sceneDrawer = false
          state.activeDoc = selection.activeDoc
          state.leftPanel = leftPanelForDoc(selection.activeDoc)
          state.view = selection.book ? 'workbench' : 'shelf'
        })
      },

      enterReadOnlyPreview: (books, projectPath) => {
        const current = get()
        if (current.source === 'local') {
          localWorkspace = {
            books: current.books,
            activeBookId: current.activeBookId,
            activeVolumeId: current.activeVolumeId,
            view: current.view,
            selectedSceneId: current.selectedSceneId,
            selectedChapterId: current.selectedChapterId,
            sceneDrawer: current.sceneDrawer,
            leftPanel: current.leftPanel,
            activeDoc: current.activeDoc,
            showSegments: current.showSegments,
            showChapterTicks: current.showChapterTicks,
          }
        }
        persistLocalWorkspace = false
        set((state) => {
          const book = books[0]
          const volume = book?.volumes[0]
          const chapter = volume?.chapters[0]
          state.source = 'sqlite-readonly'
          state.projectPath = projectPath
          state.books = books
          state.activeBookId = book?.id ?? ''
          state.activeVolumeId = volume?.id ?? ''
          state.selectedSceneId = null
          state.selectedChapterId = chapter?.id ?? null
          state.sceneDrawer = false
          const activeDoc = initialDocument(book)
          state.activeDoc = activeDoc
          state.leftPanel = leftPanelForDoc(activeDoc)
          state.view = book ? 'workbench' : 'shelf'
        })
      },

      exitSqlitePreview: () => {
        const snapshot = localWorkspace
        set((state) => {
          state.source = 'local'
          state.projectPath = null
          if (snapshot) {
            state.books = snapshot.books
            state.activeBookId = snapshot.activeBookId
            state.activeVolumeId = snapshot.activeVolumeId
            state.view = snapshot.view
            state.selectedSceneId = snapshot.selectedSceneId
            state.selectedChapterId = snapshot.selectedChapterId
            state.sceneDrawer = snapshot.sceneDrawer
            state.leftPanel = snapshot.leftPanel
            state.activeDoc = snapshot.activeDoc
            state.showSegments = snapshot.showSegments
            state.showChapterTicks = snapshot.showChapterTicks
          }
        })
        localWorkspace = null
        persistLocalWorkspace = true
      },

      setView: (view) => set((state) => {
        state.view = view
        if (view === 'workbench') state.sceneDrawer = false
      }),

      setActiveBook: (bookId) => set((state) => {
        const book = state.books.find((b) => b.id === bookId)
        if (!book) return
        const firstVolume = book.volumes[0]
        const firstChapter = firstVolume?.chapters[0]
        state.activeBookId = bookId
        state.activeVolumeId = firstVolume?.id ?? ''
        state.selectedSceneId = null
        state.selectedChapterId = firstChapter?.id ?? null
        const activeDoc: WorkbenchDoc = firstChapter
          ? { type: 'chapter', chapterId: firstChapter.id }
          : firstVolume
            ? { type: 'volumeOutline', volumeId: firstVolume.id }
            : { type: 'bookOutline' }
        state.activeDoc = activeDoc
        if (state.source !== 'local') {
          state.leftPanel = leftPanelForDoc(activeDoc)
        }
        state.sceneDrawer = false
      }),

      setActiveVolume: (volumeId) => set((state) => {
        state.activeVolumeId = volumeId
      }),

      setLeftPanel: (panel) => set((state) => {
        state.leftPanel = panel
      }),

      openDocument: (doc) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        if (doc.type === 'chapter') {
          const volume = volumeOfChapter(book, doc.chapterId)
          if (!volume) return
          state.activeVolumeId = volume.id
          state.selectedChapterId = doc.chapterId
        } else if (doc.type === 'volumeOutline') {
          if (!book.volumes.some((v) => v.id === doc.volumeId)) return
          state.activeVolumeId = doc.volumeId
        } else if (doc.type === 'sceneOutline' || doc.type === 'sceneDraft') {
          const volume = volumeOfScene(book, doc.sceneId)
          if (!volume) return
          state.activeVolumeId = volume.id
          state.selectedSceneId = doc.sceneId
        }
        state.activeDoc = doc
        if (state.source !== 'local') {
          state.leftPanel = leftPanelForDoc(doc)
        }
        state.sceneDrawer = false
      }),

      selectScene: (sceneId) => set((state) => {
        state.selectedSceneId = sceneId
        state.sceneDrawer = Boolean(sceneId) && state.view !== 'workbench'
      }),

      selectChapter: (chapterId) => set((state) => {
        const book = activeBook(state)
        if (!book || !chapterId) return
        const volume = volumeOfChapter(book, chapterId)
        if (!volume) return
        state.activeVolumeId = volume.id
        state.selectedChapterId = chapterId
        state.activeDoc = { type: 'chapter', chapterId }
        if (state.source !== 'local') {
          state.leftPanel = 'chapters'
        }
        state.sceneDrawer = false
      }),

      openSceneDrawer: () => set((state) => {
        if (state.selectedSceneId) state.sceneDrawer = true
      }),

      closeSceneDrawer: () => set((state) => {
        state.sceneDrawer = false
      }),

      toggleSegments: () => set((state) => {
        state.showSegments = !state.showSegments
      }),

      toggleChapterTicks: () => set((state) => {
        state.showChapterTicks = !state.showChapterTicks
      }),

      setProtagonist: (characterId) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        book.protagonistId = characterId || undefined
      }),

      updateBookMeta: (patch) => set((state) => {
        const book = activeBook(state)
        if (book) Object.assign(book, patch)
      }),

      updateBookOutline: (text) => set((state) => {
        const book = activeBook(state)
        if (!book || book.bookOutline === text) return
        book.bookOutline = text
        notifyDocumentChanged('book_outline', book.id)
      }),

      updateVolumeOutline: (volumeId, text) => set((state) => {
        const book = activeBook(state)
        const volume = book?.volumes.find((v) => v.id === volumeId)
        if (!volume || volume.volumeOutline === text) return
        volume.volumeOutline = text
        notifyDocumentChanged('volume_outline', volume.id)
      }),

      updateOutlineVersion: (sceneId, versionId, text) =>
        set((state) => {
          const book = activeBook(state)
          if (!book) return
          for (const volume of book.volumes) {
            const scene = volume.scenes.find((s) => s.id === sceneId)
            if (!scene) continue
            const version = scene.outlineVersions.find(
              (item) => item.id === versionId,
            )
            if (!version || version.text === text) return
            version.text = text
            version.revision += 1
            version.updatedAt = Date.now()
            notifyDocumentChanged('scene_outline_version', version.id)
            return
          }
        }),

      setActiveOutlineVersion: (sceneId, versionId) =>
        set((state) => {
          const book = activeBook(state)
          if (!book) return
          for (const volume of book.volumes) {
            const scene = volume.scenes.find((s) => s.id === sceneId)
            if (!scene) continue
            if (scene.outlineVersions.some((v) => v.id === versionId)) {
              scene.activeOutlineVersionId = versionId
            }
            return
          }
        }),

      addOutlineVersion: (sceneId, copyActive = false) =>
        set((state) => {
          const book = activeBook(state)
          if (!book) return
          for (const volume of book.volumes) {
            const scene = volume.scenes.find((s) => s.id === sceneId)
            if (!scene) continue
            const active =
              scene.outlineVersions.find(
                (v) => v.id === scene.activeOutlineVersionId,
              ) ?? scene.outlineVersions[0]
            let index = scene.outlineVersions.length + 1
            while (
              scene.outlineVersions.some((v) => v.name === `V${index}`)
            ) {
              index += 1
            }
            const id = uid('ov')
            const now = Date.now()
            const version: SceneOutlineVersion = {
              id,
              name: `V${index}`,
              text: copyActive && active ? active.text : '',
              revision: 1,
              createdAt: now,
              updatedAt: now,
            }
            const keepDraftBasis = Boolean(
              copyActive &&
                active &&
                scene.draft &&
                scene.draftBasedOnOutlineVersionId === active.id &&
                scene.draftBasedOnRevision === active.revision,
            )
            scene.outlineVersions.push(version)
            scene.activeOutlineVersionId = version.id
            if (keepDraftBasis) {
              scene.draftBasedOnOutlineVersionId = version.id
              scene.draftBasedOnRevision = version.revision
            }
            return
          }
        }),

      renameOutlineVersion: (sceneId, versionId, name) =>
        set((state) => {
          const trimmed = name.trim()
          if (!trimmed) return
          const book = activeBook(state)
          if (!book) return
          for (const volume of book.volumes) {
            const scene = volume.scenes.find((s) => s.id === sceneId)
            if (!scene) continue
            const version = scene.outlineVersions.find(
              (v) => v.id === versionId,
            )
            if (version) {
              version.name = trimmed
              version.updatedAt = Date.now()
            }
            return
          }
        }),

      removeOutlineVersion: (sceneId, versionId) =>
        set((state) => {
          const book = activeBook(state)
          if (!book) return
          for (const volume of book.volumes) {
            const scene = volume.scenes.find((s) => s.id === sceneId)
            if (!scene) continue
            if (scene.outlineVersions.length <= 1) return
            const index = scene.outlineVersions.findIndex(
              (v) => v.id === versionId,
            )
            if (index < 0) return
            const wasActive = scene.activeOutlineVersionId === versionId
            scene.outlineVersions.splice(index, 1)
            if (wasActive) {
              const next =
                scene.outlineVersions[
                  Math.min(index, scene.outlineVersions.length - 1)
                ] ?? scene.outlineVersions[0]
              if (next) scene.activeOutlineVersionId = next.id
            }
            return
          }
        }),

      markDraftReconciled: (sceneId) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        for (const volume of book.volumes) {
          const scene = volume.scenes.find((s) => s.id === sceneId)
          if (!scene) continue
          const active =
            scene.outlineVersions.find(
              (v) => v.id === scene.activeOutlineVersionId,
            ) ?? scene.outlineVersions[0]
          if (active) {
            scene.draftBasedOnOutlineVersionId = active.id
            scene.draftBasedOnRevision = active.revision
          }
          scene.staleBody = false
          return
        }
      }),

      updateScene: (sceneId, patch) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        for (const volume of book.volumes) {
          const scene = volume.scenes.find((s) => s.id === sceneId)
          if (!scene) continue
          const previousDraft = scene.draft
          Object.assign(scene, patch)
          if (patch.draft !== undefined && scene.draft !== previousDraft) {
            notifyDocumentChanged('scene_draft', scene.id)
          }
          if (patch.draft !== undefined) {
            const active =
              scene.outlineVersions.find(
                (v) => v.id === scene.activeOutlineVersionId,
              ) ?? scene.outlineVersions[0]
            if (active) {
              scene.draftBasedOnOutlineVersionId = active.id
              scene.draftBasedOnRevision = active.revision
            }
          }
          return
        }
      }),

      setSceneStatus: (sceneId, status) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        for (const volume of book.volumes) {
          const scene = volume.scenes.find((s) => s.id === sceneId)
          if (scene) {
            scene.status = status
            return
          }
        }
      }),

      addScene: (segmentId) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        const found = findSegmentInBook(book, segmentId)
        if (!found) return
        const { segment, volume } = found
        const outlineVersionId = uid('ov')
        const now = Date.now()
        const scene: Scene = {
          id: uid('scene'),
          volumeId: volume.id,
          container: { type: 'segment', segmentId },
          order: segment.sceneIds.length + 1,
          title: `新场景 ${segment.sceneIds.length + 1}`,
          storyTime: '',
          characterIds: [],
          outlineVersions: [
            {
              id: outlineVersionId,
              name: 'V1',
              text: '',
              revision: 1,
              createdAt: now,
              updatedAt: now,
            },
          ],
          activeOutlineVersionId: outlineVersionId,
          draft: '',
          status: 'empty',
          subActIds: [],
          notes: '',
          staleBody: false,
        }
        segment.sceneIds.push(scene.id)
        volume.scenes.push(scene)
        state.activeVolumeId = volume.id
        state.selectedSceneId = scene.id
        state.activeDoc = { type: 'sceneOutline', sceneId: scene.id }
        state.sceneDrawer = false
      }),

      addFreeScene: (volumeId) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        const volume = volumeId
          ? book.volumes.find((v) => v.id === volumeId)
          : activeVolume(state)
        if (!volume) return
        if (!volume.freeZone) {
          volume.freeZone = {
            id: uid('free-zone'),
            title: '游离区',
            note: '四幕之外的侧写与间章；仍跟随主角。',
            position: 999,
            sceneIds: [],
          }
        }
        const zone = volume.freeZone
        if (!zone) return
        const outlineVersionId = uid('ov')
        const now = Date.now()
        const scene: Scene = {
          id: uid('scene'),
          volumeId: volume.id,
          container: { type: 'free', freeZoneId: zone.id },
          order: zone.sceneIds.length + 1,
          title: `游离场景 ${zone.sceneIds.length + 1}`,
          storyTime: '',
          characterIds: [],
          outlineVersions: [
            {
              id: outlineVersionId,
              name: 'V1',
              text: '',
              revision: 1,
              createdAt: now,
              updatedAt: now,
            },
          ],
          activeOutlineVersionId: outlineVersionId,
          draft: '',
          status: 'empty',
          subActIds: [],
          notes: '',
          staleBody: false,
        }
        zone.sceneIds.push(scene.id)
        volume.scenes.push(scene)
        state.activeVolumeId = volume.id
        state.selectedSceneId = scene.id
        state.activeDoc = { type: 'sceneOutline', sceneId: scene.id }
        state.sceneDrawer = false
      }),

      removeScene: (sceneId) => {
        let archived: TrashArchivedEntity | null = null
        set((state) => {
          const book = activeBook(state)
          if (!book) return
          const volume = volumeOfScene(book, sceneId)
          if (!volume) return
          const scene = volume.scenes.find((item) => item.id === sceneId)
          if (scene && state.source === 'sqlite-preview') {
            const refs = collectRemovedReferences(
              book,
              new Set([sceneId]),
              new Set(),
              new Set(),
            )
            archived = {
              kind: 'scene',
              bookId: book.id,
              volumeId: volume.id,
              title: scene.title,
              payload: {
                scene: snapshotEntity(scene),
                ...refs,
              },
            }
          }
          const sceneIds = new Set([sceneId])
          purgeSceneReferences(book, sceneIds)
          if (
            (state.activeDoc.type === 'sceneOutline' ||
              state.activeDoc.type === 'sceneDraft') &&
            state.activeDoc.sceneId === sceneId
          ) {
            state.activeDoc = { type: 'volumeOutline', volumeId: volume.id }
            state.activeVolumeId = volume.id
          }
          if (state.selectedSceneId === sceneId) {
            state.selectedSceneId = null
            state.sceneDrawer = false
          }
        })
        if (archived) notifyTrashArchived(archived)
      },

      addSegment: (actId) => {
        const id = uid('seg')
        let added = false
        set((state) => {
          const book = activeBook(state)
          if (!book) return
          const found = findActInBook(book, actId)
          if (!found || found.line) return
          const { act, volume } = found
          const index =
            act.segments.reduce((max, segment) => Math.max(max, segment.index), 0) +
            1
          act.segments.push({
            id,
            actId,
            index,
            title: `场段 ${index}`,
            beat: '',
            pace: 'normal',
            sceneIds: [],
          })
          reindexSegments(act)
          state.activeVolumeId = volume.id
          added = true
        })
        return added ? id : null
      },

      removeSegment: (segmentId) => {
        let archived: TrashArchivedEntity | null = null
        set((state) => {
          const book = activeBook(state)
          if (!book) return
          const found = findSegmentInBook(book, segmentId)
          if (!found) return
          const { act, volume, segment } = found
          const sceneIds = new Set(segment.sceneIds)
          if (state.source === 'sqlite-preview') {
            const scenes = segment.sceneIds
              .map((id) => volume.scenes.find((scene) => scene.id === id))
              .filter((scene): scene is NonNullable<typeof scene> =>
                Boolean(scene),
              )
            const refs = collectRemovedReferences(
              book,
              sceneIds,
              new Set([segmentId]),
              new Set(),
            )
            archived = {
              kind: 'segment',
              bookId: book.id,
              volumeId: volume.id,
              title: segment.title,
              payload: {
                segment: snapshotEntity(segment),
                scenes: snapshotEntity(scenes),
                ...refs,
              },
            }
          }
          purgeSceneReferences(book, sceneIds)
          act.segments = act.segments.filter((item) => item.id !== segmentId)
          reindexSegments(act)
          book.connections = book.connections.filter(
            (connection) =>
              !(
                connection.fromType === 'segment' &&
                connection.fromId === segmentId
              ) &&
              !(
                connection.toType === 'segment' &&
                connection.toId === segmentId
              ),
          )
          if (
            (state.activeDoc.type === 'sceneOutline' ||
              state.activeDoc.type === 'sceneDraft') &&
            sceneIds.has(state.activeDoc.sceneId)
          ) {
            state.activeDoc = { type: 'volumeOutline', volumeId: volume.id }
            state.activeVolumeId = volume.id
          }
          if (state.selectedSceneId && sceneIds.has(state.selectedSceneId)) {
            state.selectedSceneId = null
            state.sceneDrawer = false
          }
        })
        if (archived) notifyTrashArchived(archived)
      },

      moveScene: (sceneId, direction) => set((state) => {
        const volume = activeVolume(state)
        if (!volume) return
        const normalize = (ids: string[]) => {
          ids.forEach((id, i) => {
            const scene = volume.scenes.find((s) => s.id === id)
            if (scene) scene.order = i + 1
          })
        }
        for (const act of volume.acts) {
          for (const segment of act.segments) {
            const index = segment.sceneIds.indexOf(sceneId)
            if (index === -1) continue
            const swap = index + direction
            if (swap < 0 || swap >= segment.sceneIds.length) return
            ;[segment.sceneIds[index], segment.sceneIds[swap]] = [
              segment.sceneIds[swap],
              segment.sceneIds[index],
            ]
            normalize(segment.sceneIds)
            return
          }
        }
        if (volume.freeZone) {
          const ids = volume.freeZone.sceneIds
          const index = ids.indexOf(sceneId)
          if (index === -1) return
          const swap = index + direction
          if (swap < 0 || swap >= ids.length) return
          ;[ids[index], ids[swap]] = [ids[swap], ids[index]]
          normalize(ids)
        }
      }),

      moveSceneTo: (sceneId, container) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        const found = findSceneInBook(book, sceneId)
        if (!found) return
        const { scene, volume } = found
        if (scene.volumeId !== volume.id) return

        let targetSegment: Segment | undefined
        if (container.type === 'segment') {
          const target = findSegmentInBook(book, container.segmentId)
          if (!target || target.volume.id !== volume.id) return
          targetSegment = target.segment
          if (
            scene.container.type === 'segment' &&
            scene.container.segmentId === targetSegment.id
          ) {
            return
          }
        } else {
          if (!volume.freeZone || volume.freeZone.id !== container.freeZoneId) {
            return
          }
          if (
            scene.container.type === 'free' &&
            scene.container.freeZoneId === volume.freeZone.id
          ) {
            return
          }
        }

        // 先从所有主线场段/游离区移除，避免旧数据重复引用。
        for (const act of volume.acts) {
          for (const segment of act.segments) {
            segment.sceneIds = segment.sceneIds.filter((id) => id !== sceneId)
          }
        }
        if (volume.freeZone) {
          volume.freeZone.sceneIds = volume.freeZone.sceneIds.filter(
            (id) => id !== sceneId,
          )
        }

        const targetIds = targetSegment
          ? targetSegment.sceneIds
          : volume.freeZone!.sceneIds
        const targetScenes = volume.scenes.filter((item) => {
          if (targetSegment) {
            return (
              item.container.type === 'segment' &&
              item.container.segmentId === targetSegment.id
            )
          }
          return (
            item.container.type === 'free' &&
            item.container.freeZoneId === volume.freeZone!.id
          )
        })
        const maxOrder = targetScenes.reduce(
          (max, item) => (Number.isFinite(item.order) ? Math.max(max, item.order) : max),
          0,
        )
        scene.volumeId = volume.id
        scene.container = container
        scene.order = maxOrder + 1
        if (!targetIds.includes(sceneId)) targetIds.push(sceneId)
        state.activeVolumeId = volume.id
      }),

      toggleSceneSubAct: (sceneId, actId) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        const found = findActInBook(book, actId)
        if (!found?.line) return
        for (const volume of book.volumes) {
          const scene = volume.scenes.find((s) => s.id === sceneId)
          if (!scene) continue
          const index = scene.subActIds.indexOf(actId)
          if (index >= 0) {
            scene.subActIds.splice(index, 1)
            found.act.sceneIds = found.act.sceneIds.filter((id) => id !== sceneId)
          } else {
            scene.subActIds.push(actId)
            if (!found.act.sceneIds.includes(sceneId)) {
              found.act.sceneIds.push(sceneId)
            }
          }
          return
        }
      }),

      addSubline: (volumeId, name) => set((state) => {
        const book = activeBook(state)
        const volume = book?.volumes.find((item) => item.id === volumeId)
        if (!volume) return
        volume.sublines.push(makeSublineShell(volume, name))
      }),

      updateChapter: (chapterId, patch) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        for (const volume of book.volumes) {
          const chapter = volume.chapters.find((c) => c.id === chapterId)
          if (chapter) {
            const previousText = chapter.text
            Object.assign(chapter, patch)
            if (patch.targetWords !== undefined) {
              writeDefaultChapterTargetWords(patch.targetWords)
            }
            if (chapter.text !== previousText) {
              notifyDocumentChanged('chapter_text', chapter.id)
            }
            return
          }
        }
      }),

      addChapter: (volumeId) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        const volume = volumeId
          ? book.volumes.find((v) => v.id === volumeId)
          : activeVolume(state)
        if (!volume) return
        const index =
          volume.chapters.reduce((max, c) => Math.max(max, c.index), 0) + 1
        const chapter = makeChapterShell(
          volume.id,
          index,
          readDefaultChapterTargetWords(),
        )
        volume.chapters.push(chapter)
        state.activeVolumeId = volume.id
        state.selectedChapterId = chapter.id
        state.activeDoc = { type: 'chapter', chapterId: chapter.id }
        state.sceneDrawer = false
      }),

      removeChapter: (chapterId) => {
        let archived: TrashArchivedEntity | null = null
        set((state) => {
          const book = activeBook(state)
          if (!book) return
          for (const volume of book.volumes) {
            const chapter = volume.chapters.find((c) => c.id === chapterId)
            if (!chapter) continue
            if (state.source === 'sqlite-preview') {
              archived = {
                kind: 'chapter',
                bookId: book.id,
                volumeId: volume.id,
                title: chapter.title,
                payload: { chapter: snapshotEntity(chapter) },
              }
            }
            volume.chapters = volume.chapters.filter((c) => c.id !== chapterId)
            const next = volume.chapters[0]
            if (state.selectedChapterId === chapterId) {
              state.selectedChapterId = next?.id ?? null
            }
            if (
              state.activeDoc.type === 'chapter' &&
              state.activeDoc.chapterId === chapterId
            ) {
              state.activeDoc = next
                ? { type: 'chapter', chapterId: next.id }
                : { type: 'volumeOutline', volumeId: volume.id }
            }
            return
          }
        })
        if (archived) notifyTrashArchived(archived)
      },

      addMapping: (chapterId, sceneId, coverage = 'full') => set((state) => {
        const book = activeBook(state)
        if (!book) return
        for (const volume of book.volumes) {
          const chapter = volume.chapters.find((c) => c.id === chapterId)
          if (!chapter) continue
          if (chapter.mappings.some((m) => m.sceneId === sceneId)) return
          chapter.mappings.push({
            id: uid('map'),
            sceneId,
            coverage,
            note: '',
          })
          return
        }
      }),

      updateMapping: (chapterId, mappingId, patch) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        for (const volume of book.volumes) {
          const chapter = volume.chapters.find((c) => c.id === chapterId)
          const mapping = chapter?.mappings.find((m) => m.id === mappingId)
          if (mapping) {
            Object.assign(mapping, patch)
            return
          }
        }
      }),

      removeMapping: (chapterId, mappingId) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        for (const volume of book.volumes) {
          const chapter = volume.chapters.find((c) => c.id === chapterId)
          if (!chapter) continue
          chapter.mappings = chapter.mappings.filter((m) => m.id !== mappingId)
          return
        }
      }),

      addConnection: (connection) => set((state) => {
        const book = activeBook(state)
        if (book) book.connections.push({ ...connection, id: uid('conn') })
      }),

      updateConnection: (connectionId, patch) => set((state) => {
        const book = activeBook(state)
        const connection = book?.connections.find((c) => c.id === connectionId)
        if (connection) Object.assign(connection, patch)
      }),

      removeConnection: (connectionId) => set((state) => {
        const book = activeBook(state)
        if (book) {
          book.connections = book.connections.filter((c) => c.id !== connectionId)
        }
      }),

      addVolume: () => set((state) => {
        const book = activeBook(state)
        if (!book) return
        const nextOrder =
          book.volumes.reduce((max, volume) => Math.max(max, volume.order), 0) + 1
        const volume = makeVolumeShell(
          book.id,
          `第 ${nextOrder} 卷`,
          nextOrder,
        )
        volume.mainConflict = '本卷主角面对的主要矛盾'
        book.volumes.push(volume)
        state.activeVolumeId = volume.id
        state.selectedSceneId = null
        state.selectedChapterId = null
        state.activeDoc = { type: 'volumeOutline', volumeId: volume.id }
        state.sceneDrawer = false
      }),

      removeVolume: (volumeId) => {
        let archived: TrashArchivedEntity | null = null
        set((state) => {
        const book = activeBook(state)
        if (!book || book.volumes.length <= 1) return
        const index = book.volumes.findIndex((v) => v.id === volumeId)
        if (index < 0) return
        const removed = book.volumes[index]
        const prev = book.volumes[index - 1]
        const next = book.volumes[index + 1]
        const references = collectVolumeReferences(removed)
        const removedChapterIds = new Set(removed.chapters.map((c) => c.id))
        const removedSceneIds = references.sceneIds
        if (state.source === 'sqlite-preview') {
          const refs = collectRemovedReferences(
            book,
            references.sceneIds,
            references.segmentIds,
            references.actIds,
          )
          archived = {
            kind: 'volume',
            bookId: book.id,
            volumeId: removed.id,
            title: removed.title,
            payload: { volume: snapshotEntity(removed), ...refs },
          }
        }

        book.volumes.splice(index, 1)
        purgeSceneReferences(book, removedSceneIds)

        book.connections = book.connections.filter(
          (connection) =>
            !(
              (connection.fromType === 'act' &&
                references.actIds.has(connection.fromId)) ||
              (connection.fromType === 'segment' &&
                references.segmentIds.has(connection.fromId)) ||
              (connection.fromType === 'scene' &&
                references.sceneIds.has(connection.fromId)) ||
              (connection.toType === 'act' &&
                references.actIds.has(connection.toId)) ||
              (connection.toType === 'segment' &&
                references.segmentIds.has(connection.toId)) ||
              (connection.toType === 'scene' &&
                references.sceneIds.has(connection.toId))
            ),
        )

        for (const volume of book.volumes) {
          for (const scene of volume.scenes) {
            scene.subActIds = scene.subActIds.filter(
              (id) => !references.actIds.has(id),
            )
          }
        }

        book.memberships = repairVolumeIntervals(
          book,
          book.memberships,
          volumeId,
          prev?.id,
          next?.id,
        )
        book.characterRelations = repairVolumeIntervals(
          book,
          book.characterRelations,
          volumeId,
          prev?.id,
          next?.id,
        )

        const fallback = next ?? prev ?? book.volumes[0]
        const fallbackDoc = fallback
          ? fallbackDocForVolume(fallback)
          : { type: 'bookOutline' as const }

        if (state.activeVolumeId === volumeId) {
          state.activeVolumeId = fallback?.id ?? ''
        }

        const activeDocRemoved =
          (state.activeDoc.type === 'volumeOutline' &&
            state.activeDoc.volumeId === volumeId) ||
          (state.activeDoc.type === 'chapter' &&
            removedChapterIds.has(state.activeDoc.chapterId)) ||
          ((state.activeDoc.type === 'sceneOutline' ||
            state.activeDoc.type === 'sceneDraft') &&
            removedSceneIds.has(state.activeDoc.sceneId))
        if (activeDocRemoved) {
          state.activeDoc = fallbackDoc
          if (fallbackDoc.type === 'chapter') {
            state.selectedChapterId = fallbackDoc.chapterId
          }
          if (fallback) state.activeVolumeId = fallback.id
        }

        if (
          state.selectedChapterId &&
          removedChapterIds.has(state.selectedChapterId)
        ) {
          state.selectedChapterId = fallback?.chapters[0]?.id ?? null
        }
        if (
          state.selectedSceneId &&
          removedSceneIds.has(state.selectedSceneId)
        ) {
          state.selectedSceneId = null
          state.sceneDrawer = false
        }
        })
        if (archived) notifyTrashArchived(archived)
      },

      restoreTrashedEntity: (bookId, kind, payload) => {
        const current = get()
        if (current.source !== 'sqlite-preview') {
          return '回收站只在桌面项目模式可用'
        }
        const books = structuredClone(current.books)
        const book = books.find((item) => item.id === bookId)
        if (!book) return '找不到原书，无法恢复'
        const result = restoreTrashEntity(book, kind, payload)
        if ('error' in result) return result.error
        set((state) => {
          state.books = books
          state.activeBookId = bookId
          state.activeVolumeId = result.volumeId
          state.activeDoc = result.document
          state.view = 'workbench'
          if (result.document.type === 'chapter') {
            state.selectedChapterId = result.document.chapterId
          } else if (result.document.type === 'sceneOutline') {
            state.selectedSceneId = result.document.sceneId
          }
        })
        return null
      },

      createBook: (title) => set((state) => {
        const bookId = uid('book')
        const volume = makeVolumeShell(bookId, '第一卷', 1)
        volume.mainConflict = '本卷主角面对的主要矛盾'
        const chapter = makeChapterShell(
          volume.id,
          1,
          readDefaultChapterTargetWords(),
        )
        volume.chapters.push(chapter)
        const protagonistId = uid('c')
        const protagonist: Character = {
          id: protagonistId,
          name: '主角',
          role: '主角',
          description: '',
          arc: '',
        }
        const book: BookData = {
          id: bookId,
          title: title.trim() || '未命名书',
          subtitle: '',
          genre: '',
          targetWords: 200000,
          protagonistId,
          bookOutline: '书总大纲：写整本书的剧情走向。',
          volumes: [volume],
          characters: [protagonist],
          locations: [],
          events: [],
          connections: [],
          organizations: [],
          memberships: [],
          characterRelations: [],
        }
        state.books.push(book)
        state.activeBookId = book.id
        state.activeVolumeId = volume.id
        state.selectedSceneId = null
        state.selectedChapterId = chapter.id
        state.activeDoc = { type: 'chapter', chapterId: chapter.id }
        if (state.source !== 'local') {
          state.leftPanel = 'chapters'
        }
        state.sceneDrawer = false
        state.view = 'workbench'
      }),

      renameBook: (bookId, title) => set((state) => {
        const book = state.books.find((item) => item.id === bookId)
        const next = title.trim()
        if (book && next && book.title !== next) book.title = next
      }),

      addCharacter: () => set((state) => {
        const book = activeBook(state)
        if (!book) return
        const id = uid('c')
        book.characters.push({
          id,
          name: '新人物',
          role: '',
          description: '',
          arc: '',
        })
        if (!book.protagonistId) book.protagonistId = id
      }),

      updateCharacter: (id, patch) => set((state) => {
        const book = activeBook(state)
        const character = book?.characters.find((c) => c.id === id)
        if (character) Object.assign(character, patch)
      }),

      removeCharacter: (id) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        book.characters = book.characters.filter((c) => c.id !== id)
        if (book.protagonistId === id) book.protagonistId = undefined
        book.memberships = book.memberships.filter(
          (membership) => membership.characterId !== id,
        )
        book.characterRelations = book.characterRelations.filter(
          (relation) =>
            relation.fromCharacterId !== id &&
            relation.toCharacterId !== id,
        )
        for (const scene of book.volumes.flatMap((v) => v.scenes)) {
          scene.characterIds = scene.characterIds.filter((cid) => cid !== id)
        }
        for (const event of book.events) {
          event.characterIds = event.characterIds.filter((cid) => cid !== id)
        }
      }),

      addLocation: () => set((state) => {
        const book = activeBook(state)
        if (!book) return
        book.locations.push({
          id: uid('loc'),
          name: '新地点',
          type: '地点',
          description: '',
        })
      }),

      updateLocation: (id, patch) => set((state) => {
        const book = activeBook(state)
        const location = book?.locations.find((l) => l.id === id)
        if (location) Object.assign(location, patch)
      }),

      removeLocation: (id) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        book.locations = book.locations.filter((l) => l.id !== id)
        for (const scene of book.volumes.flatMap((v) => v.scenes)) {
          if (scene.locationId === id) scene.locationId = undefined
        }
        for (const event of book.events) {
          if (event.locationId === id) event.locationId = undefined
        }
      }),

      addEvent: () => set((state) => {
        const book = activeBook(state)
        if (!book) return
        book.events.push({
          id: uid('ev'),
          title: '新事件',
          time: '',
          characterIds: [],
          note: '',
        })
      }),

      updateEvent: (id, patch) => set((state) => {
        const book = activeBook(state)
        const event = book?.events.find((e) => e.id === id)
        if (event) Object.assign(event, patch)
      }),

      removeEvent: (id) => set((state) => {
        const book = activeBook(state)
        if (book) book.events = book.events.filter((e) => e.id !== id)
      }),

      addOrganization: () => {
        const id = uid('org')
        set((state) => {
          const book = activeBook(state)
          if (!book) return
          book.organizations.push({
            id,
            name: '新组织',
            type: 'other',
            description: '',
          })
        })
        return id
      },

      updateOrganization: (id, patch) => set((state) => {
        const book = activeBook(state)
        const organization = book?.organizations.find((o) => o.id === id)
        if (organization) Object.assign(organization, patch)
      }),

      removeOrganization: (id) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        book.organizations = book.organizations.filter((o) => o.id !== id)
        book.memberships = book.memberships.filter(
          (membership) => membership.organizationId !== id,
        )
      }),

      addMembership: (membership) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        if (
          !book.characters.some((c) => c.id === membership.characterId) ||
          !book.organizations.some((o) => o.id === membership.organizationId)
        ) {
          return
        }
        if (
          !intervalValid(
            book,
            membership.fromVolumeId,
            membership.toVolumeId,
          )
        ) {
          return
        }
        if (
          book.memberships.some(
            (item) =>
              item.characterId === membership.characterId &&
              item.organizationId === membership.organizationId &&
              item.fromVolumeId === membership.fromVolumeId &&
              item.toVolumeId === membership.toVolumeId,
          )
        ) {
          return
        }
        book.memberships.push({ ...membership, id: uid('mem') })
      }),

      updateMembership: (id, patch) => set((state) => {
        const book = activeBook(state)
        const membership = book?.memberships.find((m) => m.id === id)
        if (!book || !membership) return
        const merged = { ...membership, ...patch }
        if (
          !intervalValid(book, merged.fromVolumeId, merged.toVolumeId)
        ) {
          return
        }
        Object.assign(membership, patch)
      }),

      removeMembership: (id) => set((state) => {
        const book = activeBook(state)
        if (book) {
          book.memberships = book.memberships.filter((m) => m.id !== id)
        }
      }),

      bulkAddOrganizationMembers: (
        sourceOrgId,
        targetOrgId,
        fromVolumeId,
        toVolumeId,
      ) => set((state) => {
        const book = activeBook(state)
        if (!book || sourceOrgId === targetOrgId) return
        const source = book.organizations.find((o) => o.id === sourceOrgId)
        const target = book.organizations.find((o) => o.id === targetOrgId)
        if (!source || !target) return
        if (!intervalValid(book, fromVolumeId, toVolumeId)) return
        const active = book.memberships.filter(
          (membership) =>
            membership.organizationId === sourceOrgId &&
            linkActiveAt(book, membership, fromVolumeId),
        )
        const seen = new Set<string>()
        for (const membership of active) {
          if (seen.has(membership.characterId)) continue
          seen.add(membership.characterId)
          if (
            book.memberships.some(
              (item) =>
                item.characterId === membership.characterId &&
                item.organizationId === targetOrgId &&
                item.fromVolumeId === fromVolumeId &&
                item.toVolumeId === toVolumeId,
            )
          ) {
            continue
          }
          book.memberships.push({
            id: uid('mem'),
            characterId: membership.characterId,
            organizationId: targetOrgId,
            role: membership.role,
            fromVolumeId,
            toVolumeId,
            note: `从${source.name}批量加入${target.name}`,
          })
        }
      }),

      addCharacterRelation: (relation) => set((state) => {
        const book = activeBook(state)
        if (!book) return
        if (
          relation.fromCharacterId === relation.toCharacterId ||
          !book.characters.some((c) => c.id === relation.fromCharacterId) ||
          !book.characters.some((c) => c.id === relation.toCharacterId)
        ) {
          return
        }
        if (
          !intervalValid(
            book,
            relation.fromVolumeId,
            relation.toVolumeId,
          )
        ) {
          return
        }
        if (
          book.characterRelations.some(
            (item) =>
              item.fromCharacterId === relation.fromCharacterId &&
              item.toCharacterId === relation.toCharacterId &&
              item.kind === relation.kind &&
              item.fromVolumeId === relation.fromVolumeId &&
              item.toVolumeId === relation.toVolumeId,
          )
        ) {
          return
        }
        book.characterRelations.push({ ...relation, id: uid('rel') })
      }),

      updateCharacterRelation: (id, patch) => set((state) => {
        const book = activeBook(state)
        const relation = book?.characterRelations.find((r) => r.id === id)
        if (!book || !relation) return
        const merged = { ...relation, ...patch }
        if (
          merged.fromCharacterId === merged.toCharacterId ||
          !intervalValid(book, merged.fromVolumeId, merged.toVolumeId)
        ) {
          return
        }
        Object.assign(relation, patch)
      }),

      removeCharacterRelation: (id) => set((state) => {
        const book = activeBook(state)
        if (book) {
          book.characterRelations = book.characterRelations.filter(
            (r) => r.id !== id,
          )
        }
      }),

      resetDemo: () => set((state) => {
        state.books = makeSeed()
        state.activeBookId = 'book-mist'
        state.activeVolumeId = 'v1'
        state.view = 'workbench'
        state.selectedSceneId = 'v1-qi-s2'
        state.selectedChapterId = 'v1-ch1'
        state.sceneDrawer = false
        state.leftPanel = 'structure'
        state.activeDoc = { type: 'chapter', chapterId: 'v1-ch1' }
      }),
    })),
    {
      name: 'plotloom-v6',
      version: 6,
      storage: workspaceStorage,
    },
  ),
)

/** 只读预览中禁止修改书籍数据的动作；视图切换与打开文档仍允许。 */
const READONLY_BLOCKED_ACTIONS = [
  'setProtagonist',
  'updateBookMeta',
  'updateBookOutline',
  'updateVolumeOutline',
  'updateOutlineVersion',
  'addOutlineVersion',
  'renameOutlineVersion',
  'removeOutlineVersion',
  'markDraftReconciled',
  'updateScene',
  'setSceneStatus',
  'addScene',
  'addFreeScene',
  'removeScene',
  'addSegment',
  'removeSegment',
  'moveScene',
  'moveSceneTo',
  'toggleSceneSubAct',
  'addSubline',
  'updateChapter',
  'addChapter',
  'removeChapter',
  'addMapping',
  'updateMapping',
  'removeMapping',
  'addConnection',
  'updateConnection',
  'removeConnection',
  'addVolume',
  'removeVolume',
  'restoreTrashedEntity',
  'createBook',
  'renameBook',
  'addCharacter',
  'updateCharacter',
  'removeCharacter',
  'addLocation',
  'updateLocation',
  'removeLocation',
  'addEvent',
  'updateEvent',
  'removeEvent',
  'addOrganization',
  'updateOrganization',
  'removeOrganization',
  'addMembership',
  'updateMembership',
  'removeMembership',
  'bulkAddOrganizationMembers',
  'addCharacterRelation',
  'updateCharacterRelation',
  'removeCharacterRelation',
  'resetDemo',
] as const

{
  const state = useStoreBase.getState()
  const mutable = state as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >
  const originals = new Map(
    READONLY_BLOCKED_ACTIONS.map((name) => [name, mutable[name]]),
  )
  for (const name of READONLY_BLOCKED_ACTIONS) {
    const original = originals.get(name)!
    mutable[name] = (...args: unknown[]) => {
      if (useStoreBase.getState().source === 'sqlite-readonly') return undefined
      return original(...args)
    }
  }
}

export const useStore = useStoreBase

export function useActiveBook(): BookData | undefined {
  return useStore((state) => activeBook(state))
}

export function useActiveVolume(): VolumeData | undefined {
  return useStore((state) => activeVolume(state))
}