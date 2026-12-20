import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import {
  leftPanelForDoc,
  useStore,
  useActiveBook,
  type WorkbenchDoc,
} from '../store/useStore'
import type { Chapter, Coverage, Scene, VolumeData } from '../types'
import { COVERAGE_LABELS } from '../lib/labels'
import { findChapter, mappingWords } from '../lib/selectors'
import { EmptyState, StatusDot } from './ui'
import { WorkbenchTree } from './WorkbenchTree'
import { ChapterTree } from './ChapterTree'
import { DocumentEditor } from './DocumentEditor'
import { ContextPanes } from './ContextPanes'
import { saveNow } from '../lib/libraryFile'
import { saveProjectFully } from '../lib/project'

function ChapterMappingPanel({
  chapter,
  volume,
  currentScene,
  newSceneId,
  setNewSceneId,
}: {
  chapter: Chapter
  volume: VolumeData
  currentScene: Scene | null
  newSceneId: string
  setNewSceneId: (value: string) => void
}) {
  const selectScene = useStore((state) => state.selectScene)
  const addMapping = useStore((state) => state.addMapping)
  const updateMapping = useStore((state) => state.updateMapping)
  const removeMapping = useStore((state) => state.removeMapping)
  const sceneMap = new Map(volume.scenes.map((scene) => [scene.id, scene]))
  const unmapped = volume.scenes.filter(
    (scene) => !chapter.mappings.some((mapping) => mapping.sceneId === scene.id),
  )

  return (
    <section className="wb-mappings">
      <div className="wb-ref-head">
        <div>
          <div className="wb-ref-title">本章映射</div>
        </div>
      </div>
      <div className="mapping-list compact">
        {chapter.mappings.map((mapping) => {
          const scene = sceneMap.get(mapping.sceneId)
          return (
            <div
              className={`mapping-row ${scene && currentScene?.id === scene.id ? 'active' : ''}`}
              key={mapping.id}
              onClick={() => scene && selectScene(scene.id)}
            >
              <div className="mapping-main">
                <div className="mapping-title">
                  {scene ? (
                    <>
                      <StatusDot status={scene.status} />
                      {scene.title}
                    </>
                  ) : (
                    '已删除场景'
                  )}
                </div>
                <div className="mapping-sub">
                  {COVERAGE_LABELS[mapping.coverage]} ·{' '}
                  {scene ? `≈${mappingWords(chapter, mapping)} 字` : '—'}
                </div>
              </div>
              <select
                className="input micro-input"
                value={mapping.coverage}
                onClick={(event) => event.stopPropagation()}
                onChange={(event) =>
                  updateMapping(chapter.id, mapping.id, {
                    coverage: event.target.value as Coverage,
                  })
                }
              >
                {Object.entries(COVERAGE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn small ghost"
                onClick={(event) => {
                  event.stopPropagation()
                  removeMapping(chapter.id, mapping.id)
                }}
              >
                ×
              </button>
            </div>
          )
        })}
      </div>
      <div className="mapping-add">
        <select
          className="input small-input"
          value={newSceneId}
          onChange={(event) => setNewSceneId(event.target.value)}
        >
          <option value="">选择场景…</option>
          {unmapped.map((scene) => (
            <option key={scene.id} value={scene.id}>
              {scene.title}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn small"
          disabled={!newSceneId}
          onClick={() => {
            if (!newSceneId) return
            addMapping(chapter.id, newSceneId)
            setNewSceneId('')
          }}
        >
          + 映射
        </button>
      </div>
    </section>
  )
}

export function Workbench() {
  const book = useActiveBook()
  const leftPanel = useStore((state) => state.leftPanel)
  const setLeftPanel = useStore((state) => state.setLeftPanel)
  const activeDoc = useStore((state) => state.activeDoc)
  const source = useStore((state) => state.source)
  const selectedSceneId = useStore((state) => state.selectedSceneId)
  const lastSyncedDoc = useRef<WorkbenchDoc | null>(null)
  const [newSceneId, setNewSceneId] = useState('')

  useEffect(() => {
    if (source !== 'sqlite-preview' && source !== 'sqlite-readonly') {
      lastSyncedDoc.current = null
      return
    }
    if (lastSyncedDoc.current === activeDoc) return
    lastSyncedDoc.current = activeDoc
    const wanted = leftPanelForDoc(activeDoc)
    if (useStore.getState().leftPanel !== wanted) {
      setLeftPanel(wanted)
    }
  }, [activeDoc, source, setLeftPanel])

  const chapterInfo =
    book && activeDoc.type === 'chapter'
      ? findChapter(book, activeDoc.chapterId)
      : null
  const chapter = chapterInfo?.chapter ?? null
  const chapterVolume = chapterInfo?.volume ?? null

  useEffect(() => {
    setNewSceneId('')
  }, [chapter?.id])

  if (!book) {
    return (
      <div className="view">
        <EmptyState title="还没有书" hint="先在书架新建一本书。" />
      </div>
    )
  }

  const sceneMap = chapterVolume
    ? new Map(chapterVolume.scenes.map((scene) => [scene.id, scene]))
    : new Map<string, Scene>()
  const currentScene =
    chapter && chapterVolume
      ? (selectedSceneId ? sceneMap.get(selectedSceneId) : undefined) ??
        (chapter.mappings[0]
          ? sceneMap.get(chapter.mappings[0].sceneId)
          : undefined) ??
        null
      : null

  const handleSaveShortcut = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      event.key.toLowerCase() === 's'
    ) {
      event.preventDefault()
      event.stopPropagation()
      if (useStore.getState().source === 'sqlite-preview') {
        void saveProjectFully()
      } else {
        void saveNow({ interactive: true })
      }
    }
  }

  return (
    <div className="workbench-layout" onKeyDownCapture={handleSaveShortcut}>
      <aside className="wb-left">
        <div className="wb-left-head">
          <div className="segmented compact">
            <button
              type="button"
              className={leftPanel === 'structure' ? 'active' : ''}
              onClick={() => setLeftPanel('structure')}
            >
              结构
            </button>
            <button
              type="button"
              className={leftPanel === 'chapters' ? 'active' : ''}
              onClick={() => setLeftPanel('chapters')}
            >
              章
            </button>
          </div>
        </div>
        {leftPanel === 'structure' ? <WorkbenchTree /> : <ChapterTree />}
      </aside>

      <main className="wb-center">
        <DocumentEditor />
      </main>

      <aside className="wb-right">
        {chapter && chapterVolume && (
          <ChapterMappingPanel
            chapter={chapter}
            volume={chapterVolume}
            currentScene={currentScene}
            newSceneId={newSceneId}
            setNewSceneId={setNewSceneId}
          />
        )}
        <ContextPanes contextScene={currentScene} />
      </aside>
    </div>
  )
}