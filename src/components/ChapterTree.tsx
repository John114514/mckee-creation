import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useStore, useActiveBook } from '../store/useStore'
import type { Chapter, VolumeData } from '../types'
import { countWords, formatWords } from '../lib/words'
import { useTreeScrollWindow } from '../lib/useTreeScrollWindow'
import { visibleRowWindow } from '../lib/treeWindow'
import { TREE_VIRTUAL_THRESHOLD } from './WorkbenchTree'

const CHAPTER_ROW_HEIGHT = 42

function ChapterRow({
  depth,
  label,
  sublabel,
  expandable = false,
  expanded = false,
  onToggle,
  onClick,
  active = false,
  current = false,
  icon,
  right,
  nodeType,
  nodeId,
  height = CHAPTER_ROW_HEIGHT,
}: {
  depth: number
  label: ReactNode
  sublabel?: ReactNode
  expandable?: boolean
  expanded?: boolean
  onToggle?: () => void
  onClick?: () => void
  active?: boolean
  current?: boolean
  icon?: ReactNode
  right?: ReactNode
  nodeType?: string
  nodeId?: string
  height?: number
}) {
  return (
    <div
      className={`tree-row ${active ? 'active' : ''} ${current ? 'current' : ''}`}
      style={{ paddingLeft: 8 + depth * 15, height }}
      data-node-type={nodeType}
      data-node-id={nodeId}
      data-row-height={height}
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onClick?.()
      }}
    >
      <button
        type="button"
        className={`tree-chevron ${expandable ? '' : 'is-hidden'}`}
        onClick={(event) => {
          event.stopPropagation()
          onToggle?.()
        }}
        tabIndex={expandable ? 0 : -1}
        aria-label={expanded ? '收起' : '展开'}
      >
        {expanded ? '▾' : '▸'}
      </button>
      {icon && <span className="tree-icon">{icon}</span>}
      <span className="tree-label-wrap">
        <span className="tree-label">{label}</span>
        {sublabel && <span className="tree-sub">{sublabel}</span>}
      </span>
      {right && (
        <span
          className="tree-right"
          onClick={(event) => event.stopPropagation()}
        >
          {right}
        </span>
      )}
    </div>
  )
}

type ChapterListRow =
  | { kind: 'volume'; key: string; volume: VolumeData }
  | { kind: 'chapter'; key: string; chapter: Chapter }
  | { kind: 'empty'; key: string }

function buildChapterRows(
  volumes: VolumeData[],
  expanded: Set<string>,
): ChapterListRow[] {
  const rows: ChapterListRow[] = []
  for (const volume of volumes) {
    const volumeKey = `vol-${volume.id}`
    rows.push({ kind: 'volume', key: volumeKey, volume })
    if (!expanded.has(volumeKey)) continue
    if (volume.chapters.length === 0) {
      rows.push({ kind: 'empty', key: `${volumeKey}-empty` })
      continue
    }
    for (const chapter of [...volume.chapters].sort((a, b) => a.index - b.index)) {
      rows.push({ kind: 'chapter', key: `chapter-${chapter.id}`, chapter })
    }
  }
  return rows
}

function chapterRowHeight(row: ChapterListRow): number {
  return row.kind === 'empty' ? 24 : CHAPTER_ROW_HEIGHT
}

export function ChapterTree() {
  const book = useActiveBook()
  const activeVolumeId = useStore((state) => state.activeVolumeId)
  const selectedChapterId = useStore((state) => state.selectedChapterId)
  const activeDoc = useStore((state) => state.activeDoc)
  const setActiveVolume = useStore((state) => state.setActiveVolume)
  const selectChapter = useStore((state) => state.selectChapter)
  const addChapter = useStore((state) => state.addChapter)
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set([`vol-${activeVolumeId}`]),
  )
  const { ref: scrollRef, scrollTop, viewportHeight } = useTreeScrollWindow()

  const toggle = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  useEffect(() => {
    if (!book || activeDoc.type !== 'chapter') return
    const volume = book.volumes.find((v) =>
      v.chapters.some((c) => c.id === activeDoc.chapterId),
    )
    if (!volume) return
    setExpanded((prev) => {
      const id = `vol-${volume.id}`
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }, [activeDoc, book?.id])

  useEffect(() => {
    if (!activeVolumeId) return
    setExpanded((prev) => {
      const id = `vol-${activeVolumeId}`
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }, [activeVolumeId])

  const rows = useMemo(
    () => (book ? buildChapterRows(book.volumes, expanded) : []),
    [book, expanded],
  )
  const heights = useMemo(() => rows.map(chapterRowHeight), [rows])
  const virtual = rows.length > TREE_VIRTUAL_THRESHOLD
  const window = virtual
    ? visibleRowWindow(heights, {
        scrollTop,
        viewportHeight,
        overscan: 8,
      })
    : null

  const activeChapterKey =
    activeDoc.type === 'chapter' ? `chapter-${activeDoc.chapterId}` : null
  const lastScrolledKey = useRef<string | null>(null)

  useEffect(() => {
    if (!activeChapterKey || lastScrolledKey.current === activeChapterKey) {
      return
    }
    const index = rows.findIndex((row) => row.key === activeChapterKey)
    if (index < 0) return
    const element = scrollRef.current
    if (!element) return
    lastScrolledKey.current = activeChapterKey
    let top = 0
    for (let offset = 0; offset < index; offset += 1) {
      top += heights[offset]
    }
    const bottom = top + heights[index]
    if (
      top < element.scrollTop ||
      bottom > element.scrollTop + element.clientHeight
    ) {
      element.scrollTop = Math.max(
        0,
        top - Math.floor(element.clientHeight / 3),
      )
    }
  }, [activeChapterKey, rows, heights, scrollRef])

  if (!book) return null

  const renderRow = (row: ChapterListRow) => {
    switch (row.kind) {
      case 'volume': {
        const { volume } = row
        const vid = `vol-${volume.id}`
        return (
          <ChapterRow
            depth={0}
            icon="卷"
            label={volume.title}
            sublabel={`${volume.chapters.length} 章`}
            current={volume.id === activeVolumeId}
            nodeType="chapterVolume"
            nodeId={volume.id}
            expandable
            expanded={expanded.has(vid)}
            onToggle={() => toggle(vid)}
            onClick={() => {
              setActiveVolume(volume.id)
              toggle(vid)
            }}
            right={
              <button
                type="button"
                className="tree-mini-btn"
                onClick={() => addChapter(volume.id)}
              >
                + 章
              </button>
            }
          />
        )
      }
      case 'chapter': {
        const { chapter } = row
        return (
          <ChapterRow
            depth={1}
            icon={
              <span className="chapter-node-index">{chapter.index}</span>
            }
            label={chapter.title}
            sublabel={`${formatWords(countWords(chapter.text))} · ${chapter.mappings.length} 映射`}
            active={
              activeDoc.type === 'chapter' &&
              activeDoc.chapterId === chapter.id
            }
            current={chapter.id === selectedChapterId}
            nodeType="chapter"
            nodeId={chapter.id}
            onClick={() => selectChapter(chapter.id)}
          />
        )
      }
      case 'empty':
        return (
          <div className="tree-empty" style={{ paddingLeft: 38, height: 24 }}>
            本卷还没有章
          </div>
        )
    }
  }

  return (
    <div className="wb-tree chapter-tree">
      <div className="tree-toolbar">
        <span className="tree-toolbar-title">章 · 按卷</span>
        <span className="tree-toolbar-actions" />
      </div>

      <div
        className="tree-scroll"
        ref={scrollRef}
        data-virtualized={virtual ? 'true' : 'false'}
        data-virtual-start={window?.start}
        data-virtual-end={window?.end}
        data-tree-rows={rows.length}
      >
        {window ? (
          <div className="tree-canvas" style={{ height: window.totalHeight }}>
            {rows
              .slice(window.start, window.end)
              .map((row, index) => (
                <div
                  key={row.key}
                  className="tree-canvas-row"
                  style={{
                    transform: `translateY(${window.offsets[window.start + index]}px)`,
                  }}
                  data-tree-row={row.kind}
                >
                  {renderRow(row)}
                </div>
              ))}
          </div>
        ) : (
          rows.map((row) => (
            <Fragment key={row.key}>{renderRow(row)}</Fragment>
          ))
        )}
      </div>
    </div>
  )
}