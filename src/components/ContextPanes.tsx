import { useStore, useActiveBook } from '../store/useStore'
import type { Scene } from '../types'
import {
  activeOutlineVersion,
  findScene,
  findVolume,
} from '../lib/selectors'
import { MarkdownPreview } from './MarkdownPreview'

interface Pane {
  key: string
  title: string
  subtitle: string
  text: string
  onOpen?: () => void
}

export function ContextPanes({
  contextScene,
}: {
  contextScene: Scene | null
}) {
  const book = useActiveBook()
  const activeDoc = useStore((state) => state.activeDoc)
  const openDocument = useStore((state) => state.openDocument)

  if (!book) return null

  let panes: Pane[] = []
  let emptyNote = ''

  if (activeDoc.type === 'bookOutline') {
    emptyNote = '书总大纲是顶层文本，没有上级参考。'
  } else if (activeDoc.type === 'volumeOutline') {
    const volume = findVolume(book, activeDoc.volumeId)
    panes = [
      {
        key: 'book-outline',
        title: '书总大纲',
        subtitle: book.title,
        text: book.bookOutline,
        onOpen: () => openDocument({ type: 'bookOutline' }),
      },
    ]
    emptyNote = volume ? '' : '卷不存在。'
  } else if (
    activeDoc.type === 'sceneOutline' ||
    activeDoc.type === 'sceneDraft'
  ) {
    const found = findScene(book, activeDoc.sceneId)
    if (found) {
      const { scene, volume } = found
      panes = [
        {
          key: 'volume-outline',
          title: '卷总大纲',
          subtitle: volume.title,
          text: volume.volumeOutline,
          onOpen: () =>
            openDocument({ type: 'volumeOutline', volumeId: volume.id }),
        },
      ]
      if (activeDoc.type === 'sceneOutline') {
        panes.push({
          key: 'book-outline',
          title: '书总大纲',
          subtitle: book.title,
          text: book.bookOutline,
          onOpen: () => openDocument({ type: 'bookOutline' }),
        })
      } else {
        const version = activeOutlineVersion(scene)
        panes.push({
          key: 'scene-outline',
          title: '场景大纲',
          subtitle: version
            ? `${scene.title} · ${version.name}`
            : scene.title,
          text: version?.text ?? '',
          onOpen: () =>
            openDocument({ type: 'sceneOutline', sceneId: scene.id }),
        })
      }
    } else {
      emptyNote = '场景不存在。'
    }
  } else {
    if (contextScene) {
      panes = [
        {
          key: 'scene-draft',
          title: '场景雏形',
          subtitle: contextScene.title,
          text: contextScene.draft,
          onOpen: () =>
            openDocument({ type: 'sceneDraft', sceneId: contextScene.id }),
        },
        (() => {
          const version = activeOutlineVersion(contextScene)
          return {
            key: 'scene-outline',
            title: '场景大纲',
            subtitle: version
              ? `${contextScene.title} · ${version.name}`
              : contextScene.title,
            text: version?.text ?? '',
            onOpen: () =>
              openDocument({
                type: 'sceneOutline',
                sceneId: contextScene.id,
              }),
          }
        })(),
      ]
    } else {
      emptyNote = '给本章加一条场景映射，才能显示雏形与大纲。'
    }
  }

  return (
    <div className="context-panes">
      {panes.map((pane) => (
        <section className="context-pane" key={pane.key}>
          <div className="context-pane-head">
            <div>
              <div className="context-pane-title">{pane.title}</div>
              <div className="context-pane-sub">{pane.subtitle}</div>
            </div>
            {pane.onOpen && (
              <button
                type="button"
                className="btn small ghost"
                onClick={pane.onOpen}
              >
                打开
              </button>
            )}
          </div>
          <div className="context-pane-body">
            <MarkdownPreview text={pane.text} className="context-text" />
          </div>
        </section>
      ))}
      {panes.length === 0 && emptyNote && (
        <div className="context-empty">{emptyNote}</div>
      )}
    </div>
  )
}