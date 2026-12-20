import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useStore, useActiveBook } from '../store/useStore'
import type { WorkbenchDoc } from '../store/useStore'
import type { Act, BookData, Scene, Segment, VolumeData } from '../types'
import { ACT_LABELS, ACT_ORDER } from '../lib/labels'
import {
  activeOutlineVersion,
  findScene,
  findSegment,
  freeScenesInVolume,
  isDraftStale,
  sceneSublineTags,
} from '../lib/selectors'
import { StatusDot } from './ui'
import { confirmDialog, promptDialog } from '../lib/dialog'
import { useTreeScrollWindow } from '../lib/useTreeScrollWindow'
import { visibleRowWindow } from '../lib/treeWindow'

/** 超过这个行数才启用垂直虚拟化，小树保持普通流式渲染。 */
export const TREE_VIRTUAL_THRESHOLD = 200
const TALL_ROW_HEIGHT = 42
const SHORT_ROW_HEIGHT = 27

function shortLineName(name: string): string {
  return name.replace(/^支线\s*·\s*/, '')
}

function SceneTags({ book, scene }: { book: BookData; scene: Scene }) {
  const tags = sceneSublineTags(book, scene)
  if (tags.length === 0) return null
  return (
    <span className="tree-tags">
      {tags.slice(0, 2).map((tag) => (
        <span
          key={tag.act.id}
          className="tree-tag"
          style={{
            borderColor: `${tag.line.color}77`,
            color: tag.line.color,
            background: `${tag.line.color}12`,
          }}
          title={`${tag.line.name} · ${ACT_LABELS[tag.act.kind]}`}
        >
          {shortLineName(tag.line.name)}·{ACT_LABELS[tag.act.kind]}
        </span>
      ))}
      {tags.length > 2 && (
        <span className="tree-tag tree-tag-more">+{tags.length - 2}</span>
      )}
    </span>
  )
}

function TreeRow({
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
  height = TALL_ROW_HEIGHT,
  doc = false,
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
  doc?: boolean
}) {
  return (
    <div
      className={`tree-row ${active ? 'active' : ''} ${current ? 'current' : ''} ${doc ? 'tree-row-doc' : ''}`}
      style={{ paddingLeft: 8 + depth * 15, height }}
      data-node-type={nodeType}
      data-node-id={nodeId}
      data-row-height={height}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={(event) => {
        if (onClick && event.key === 'Enter') onClick()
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

type StructureRow =
  | { kind: 'book'; key: string }
  | { kind: 'bookOutline'; key: string }
  | { kind: 'volume'; key: string; volume: VolumeData }
  | { kind: 'volumeOutline'; key: string; volume: VolumeData }
  | { kind: 'act'; key: string; volume: VolumeData; act: Act }
  | { kind: 'segment'; key: string; volume: VolumeData; segment: Segment }
  | {
      kind: 'scene'
      key: string
      volume: VolumeData
      scene: Scene
      depth: number
      rowId: string
    }
  | {
      kind: 'sceneOutline' | 'sceneDraft'
      key: string
      scene: Scene
      depth: number
    }
  | { kind: 'freeZone'; key: string; volume: VolumeData }

function structureRowHeight(row: StructureRow): number {
  switch (row.kind) {
    case 'bookOutline':
    case 'volumeOutline':
    case 'sceneOutline':
    case 'sceneDraft':
      return SHORT_ROW_HEIGHT
    default:
      return TALL_ROW_HEIGHT
  }
}

function buildStructureRows(
  book: BookData,
  expanded: Set<string>,
): StructureRow[] {
  const rows: StructureRow[] = [{ kind: 'book', key: 'book' }]
  if (!expanded.has('book')) return rows

  rows.push({ kind: 'bookOutline', key: 'book-outline' })

  for (const volume of book.volumes) {
    const volumeKey = `vol-${volume.id}`
    rows.push({ kind: 'volume', key: volumeKey, volume })
    if (!expanded.has(volumeKey)) continue

    rows.push({ kind: 'volumeOutline', key: `${volumeKey}-outline`, volume })
    const sceneMap = new Map(volume.scenes.map((scene) => [scene.id, scene]))
    const pushScene = (scene: Scene, depth: number) => {
      const rowId = `scene-${scene.id}`
      rows.push({
        kind: 'scene',
        key: rowId,
        volume,
        scene,
        depth,
        rowId,
      })
      if (!expanded.has(rowId)) return
      rows.push({
        kind: 'sceneOutline',
        key: `${rowId}-outline`,
        scene,
        depth: depth + 1,
      })
      rows.push({
        kind: 'sceneDraft',
        key: `${rowId}-draft`,
        scene,
        depth: depth + 1,
      })
    }

    for (const kind of ACT_ORDER) {
      const act = volume.acts.find((item) => item.kind === kind)
      if (!act) continue
      const actKey = `act-${act.id}`
      rows.push({ kind: 'act', key: actKey, volume, act })
      if (!expanded.has(actKey)) continue
      for (const segment of [...act.segments].sort((a, b) => a.index - b.index)) {
        const segmentKey = `seg-${segment.id}`
        rows.push({
          kind: 'segment',
          key: segmentKey,
          volume,
          segment,
        })
        if (!expanded.has(segmentKey)) continue
        for (const sceneId of segment.sceneIds) {
          const scene = sceneMap.get(sceneId)
          if (scene) pushScene(scene, 4)
        }
      }
    }

    if (volume.freeZone) {
      const freeKey = `free-${volume.id}`
      rows.push({ kind: 'freeZone', key: freeKey, volume })
      if (expanded.has(freeKey)) {
        for (const scene of freeScenesInVolume(volume)) pushScene(scene, 3)
      }
    }
  }

  return rows
}

export function WorkbenchTree() {
  const book = useActiveBook()
  const activeVolumeId = useStore((state) => state.activeVolumeId)
  const activeDoc = useStore((state) => state.activeDoc)
  const setActiveVolume = useStore((state) => state.setActiveVolume)
  const openDocument = useStore((state) => state.openDocument)
  const selectScene = useStore((state) => state.selectScene)
  const openSceneDrawer = useStore((state) => state.openSceneDrawer)
  const addScene = useStore((state) => state.addScene)
  const addFreeScene = useStore((state) => state.addFreeScene)
  const addVolume = useStore((state) => state.addVolume)
  const renameBook = useStore((state) => state.renameBook)
  const addSegment = useStore((state) => state.addSegment)
  const removeSegment = useStore((state) => state.removeSegment)
  const removeVolume = useStore((state) => state.removeVolume)
  const removeScene = useStore((state) => state.removeScene)
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(['book', `vol-${activeVolumeId}`]),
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
    if (!book) return
    const ids = ['book']
    if (activeDoc.type === 'chapter') {
      const volume = book.volumes.find((v) =>
        v.chapters.some((c) => c.id === activeDoc.chapterId),
      )
      if (volume) ids.push(`vol-${volume.id}`)
    } else if (activeDoc.type === 'volumeOutline') {
      ids.push(`vol-${activeDoc.volumeId}`)
    } else if (
      activeDoc.type === 'sceneOutline' ||
      activeDoc.type === 'sceneDraft'
    ) {
      const found = findScene(book, activeDoc.sceneId)
      if (found) {
        ids.push(`vol-${found.volume.id}`, `scene-${found.scene.id}`)
        if (found.scene.container.type === 'segment') {
          const segment = findSegment(book, found.scene.container.segmentId)
          if (segment) {
            ids.push(`act-${segment.act.id}`, `seg-${segment.segment.id}`)
          }
        } else {
          ids.push(`free-${found.volume.id}`)
        }
      }
    }
    setExpanded((prev) => {
      let changed = false
      const next = new Set(prev)
      for (const id of ids) {
        if (!next.has(id)) {
          next.add(id)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [activeDoc, book?.id])

  useEffect(() => {
    if (!activeVolumeId) return
    setExpanded((prev) => {
      const id = `vol-${activeVolumeId}`
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add('book')
      next.add(id)
      return next
    })
  }, [activeVolumeId])

  const rows = useMemo(
    () => (book ? buildStructureRows(book, expanded) : []),
    [book, expanded],
  )
  const heights = useMemo(() => rows.map(structureRowHeight), [rows])
  const virtual = rows.length > TREE_VIRTUAL_THRESHOLD
  const window = virtual
    ? visibleRowWindow(heights, {
        scrollTop,
        viewportHeight,
        overscan: 8,
      })
    : null

  const activeRowKey = useMemo(() => {
    switch (activeDoc.type) {
      case 'bookOutline':
        return 'book-outline'
      case 'volumeOutline':
        return `vol-${activeDoc.volumeId}-outline`
      case 'sceneOutline':
        return `scene-${activeDoc.sceneId}-outline`
      case 'sceneDraft':
        return `scene-${activeDoc.sceneId}-draft`
      case 'chapter': {
        const volume =
          book?.volumes.find((candidate) =>
            candidate.chapters.some(
              (chapter) => chapter.id === activeDoc.chapterId,
            ),
          ) ??
          book?.volumes.find((candidate) => candidate.id === activeVolumeId)
        return volume ? `vol-${volume.id}` : null
      }
      default:
        return null
    }
  }, [activeDoc, activeVolumeId, book])
  const lastScrolledKey = useRef<string | null>(null)

  // 虚拟化后目标行可能不在窗口内：文档切换时把对应行滚到可视区。
  useEffect(() => {
    if (!activeRowKey || lastScrolledKey.current === activeRowKey) return
    const index = rows.findIndex((row) => row.key === activeRowKey)
    if (index < 0) return
    const element = scrollRef.current
    if (!element) return
    lastScrolledKey.current = activeRowKey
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
  }, [activeRowKey, rows, heights, scrollRef])

  if (!book) return null

  const renderRow = (row: StructureRow) => {
    switch (row.kind) {
      case 'book':
        return (
          <TreeRow
            depth={0}
            icon="书"
            label={book.title}
            sublabel={`${book.volumes.length} 卷`}
            expandable
            expanded={expanded.has('book')}
            onToggle={() => toggle('book')}
            onClick={() => toggle('book')}
            nodeType="book"
            nodeId={book.id}
            right={
              <span className="tree-row-actions">
                <button
                  type="button"
                  className="tree-action-btn"
                  title="重命名书"
                  aria-label="重命名书"
                  data-action="rename-book"
                  onClick={async () => {
                    const title = await promptDialog({
                      title: '重命名书',
                      message: '输入新的书名。',
                      defaultValue: book.title,
                      confirmText: '重命名',
                    })
                    if (title?.trim()) renameBook(book.id, title.trim())
                  }}
                >
                  重命名
                </button>
              </span>
            }
          />
        )
      case 'bookOutline':
        return (
          <TreeRow
            depth={1}
            height={SHORT_ROW_HEIGHT}
            icon="文"
            label="书总大纲"
            active={activeDoc.type === 'bookOutline'}
            nodeType="bookOutline"
            onClick={() => openDocument({ type: 'bookOutline' })}
          />
        )
      case 'volume': {
        const { volume } = row
        const volumeId = `vol-${volume.id}`
        return (
          <TreeRow
            depth={1}
            icon="卷"
            label={volume.title}
            sublabel={`${volume.acts.length} 幕`}
            current={volume.id === activeVolumeId}
            nodeType="volume"
            nodeId={volume.id}
            expandable
            expanded={expanded.has(volumeId)}
            onToggle={() => toggle(volumeId)}
            onClick={() => {
              setActiveVolume(volume.id)
              toggle(volumeId)
            }}
            right={
              <span className="tree-row-actions">
                <span className="tree-count">
                  {volume.scenes.length} 场景
                </span>
                <button
                  type="button"
                  className="tree-action-btn tree-action-danger"
                  title={
                    book.volumes.length <= 1 ? '至少保留一卷' : '删除卷'
                  }
                  aria-label="删除卷"
                  data-action="remove-volume"
                  disabled={book.volumes.length <= 1}
                  onClick={async () => {
                    if (book.volumes.length <= 1) return
                    const ok = await confirmDialog({
                      title: '删除卷',
                      message: `删除「${volume.title}」？本卷 ${volume.scenes.length} 个场景、${volume.chapters.length} 章及场段/支线会一并删除；相关章节映射、交汇连接、事件关联与人物关系区间会清理。此操作不可撤销。`,
                      confirmText: '删除卷',
                      danger: true,
                    })
                    if (ok) removeVolume(volume.id)
                  }}
                >
                  删
                </button>
              </span>
            }
          />
        )
      }
      case 'volumeOutline':
        return (
          <TreeRow
            depth={2}
            height={SHORT_ROW_HEIGHT}
            icon="文"
            label="卷总大纲"
            active={
              activeDoc.type === 'volumeOutline' &&
              activeDoc.volumeId === row.volume.id
            }
            nodeType="volumeOutline"
            nodeId={row.volume.id}
            onClick={() =>
              openDocument({
                type: 'volumeOutline',
                volumeId: row.volume.id,
              })
            }
          />
        )
      case 'act': {
        const { act } = row
        const actId = `act-${act.id}`
        return (
          <TreeRow
            depth={2}
            icon={
              <span className={`tree-act-mark act-${act.kind}`}>
                {ACT_LABELS[act.kind]}
              </span>
            }
            label={ACT_LABELS[act.kind]}
            sublabel={`${act.segments.length} 场段`}
            expandable
            expanded={expanded.has(actId)}
            onToggle={() => toggle(actId)}
            onClick={() => toggle(actId)}
            nodeType="act"
            nodeId={act.id}
            right={
              <button
                type="button"
                className="tree-action-btn"
                title="新增场段"
                aria-label="新增场段"
                data-action="add-segment"
                onClick={() => {
                  if (addSegment(act.id)) {
                    setExpanded((prev) => {
                      const next = new Set(prev)
                      next.add(actId)
                      return next
                    })
                  }
                }}
              >
                + 场段
              </button>
            }
          />
        )
      }
      case 'segment': {
        const { segment } = row
        const segId = `seg-${segment.id}`
        return (
          <TreeRow
            depth={3}
            icon="段"
            label={`场段 ${segment.index}`}
            sublabel={`${segment.sceneIds.length} 场景`}
            expandable
            expanded={expanded.has(segId)}
            onToggle={() => toggle(segId)}
            onClick={() => toggle(segId)}
            nodeType="segment"
            nodeId={segment.id}
            right={
              <span className="tree-row-actions">
                <button
                  type="button"
                  className="tree-mini-btn"
                  data-action="add-scene"
                  onClick={() => addScene(segment.id)}
                >
                  + 场景
                </button>
                <button
                  type="button"
                  className="tree-action-btn tree-action-danger"
                  title="删除场段"
                  aria-label="删除场段"
                  data-action="remove-segment"
                  onClick={async () => {
                    const ok = await confirmDialog({
                      title: '删除场段',
                      message: `删除「场段 ${segment.index}」？其中 ${segment.sceneIds.length} 个场景会一并删除，相关章节映射、支线标记、交汇连接与事件关联会清理。此操作不可撤销。`,
                      confirmText: '删除场段',
                      danger: true,
                    })
                    if (ok) removeSegment(segment.id)
                  }}
                >
                  删
                </button>
              </span>
            }
          />
        )
      }
      case 'scene': {
        const { scene } = row
        const outlineActive =
          activeDoc.type === 'sceneOutline' && activeDoc.sceneId === scene.id
        const draftActive =
          activeDoc.type === 'sceneDraft' && activeDoc.sceneId === scene.id
        return (
          <TreeRow
            depth={row.depth}
            icon={<StatusDot status={scene.status} />}
            label={<span className="tree-scene-title">{scene.title}</span>}
            sublabel={
              <span className="tree-scene-sub">
                <span>{scene.storyTime || '时间未定'}</span>
                <SceneTags book={book} scene={scene} />
              </span>
            }
            expandable
            expanded={expanded.has(row.rowId)}
            onToggle={() => toggle(row.rowId)}
            onClick={() => toggle(row.rowId)}
            active={outlineActive || draftActive}
            nodeType="scene"
            nodeId={scene.id}
            right={
              <span className="tree-row-actions">
                <button
                  type="button"
                  className="tree-mini-btn"
                  title="打开场景卡"
                  data-action="open-scene-card"
                  onClick={() => {
                    selectScene(scene.id)
                    openSceneDrawer()
                  }}
                >
                  卡
                </button>
                <button
                  type="button"
                  className="tree-action-btn tree-action-danger"
                  title="删除场景"
                  aria-label="删除场景"
                  data-action="remove-scene"
                  onClick={async () => {
                    const ok = await confirmDialog({
                      title: '删除场景',
                      message:
                        '删除这个场景？相关章映射、支线标记、交汇连接会一并移除，正文不会自动删除。',
                      confirmText: '删除场景',
                      danger: true,
                    })
                    if (ok) removeScene(scene.id)
                  }}
                >
                  删
                </button>
              </span>
            }
          />
        )
      }
      case 'sceneOutline': {
        const { scene } = row
        const activeVersion = activeOutlineVersion(scene)
        return (
          <TreeRow
            depth={row.depth}
            height={SHORT_ROW_HEIGHT}
            icon="纲"
            label="场景大纲"
            active={
              activeDoc.type === 'sceneOutline' &&
              activeDoc.sceneId === scene.id
            }
            nodeType="sceneOutline"
            nodeId={scene.id}
            doc
            right={
              <span className="tree-count">
                {activeVersion?.name ?? 'V1'}
                {scene.outlineVersions.length > 1
                  ? ` · ${scene.outlineVersions.length}版`
                  : ''}
              </span>
            }
            onClick={() =>
              openDocument({ type: 'sceneOutline', sceneId: scene.id })
            }
          />
        )
      }
      case 'sceneDraft': {
        const { scene } = row
        return (
          <TreeRow
            depth={row.depth}
            height={SHORT_ROW_HEIGHT}
            icon="稿"
            label="场景雏形"
            active={
              activeDoc.type === 'sceneDraft' && activeDoc.sceneId === scene.id
            }
            nodeType="sceneDraft"
            nodeId={scene.id}
            doc
            right={
              isDraftStale(scene) ? (
                <span className="mini-tag warn">待复核</span>
              ) : undefined
            }
            onClick={() =>
              openDocument({ type: 'sceneDraft', sceneId: scene.id })
            }
          />
        )
      }
      case 'freeZone': {
        const { volume } = row
        const freeKey = `free-${volume.id}`
        return (
          <TreeRow
            depth={2}
            icon="游"
            label={volume.freeZone?.title ?? '游离区'}
            sublabel={volume.freeZone?.note}
            expandable
            expanded={expanded.has(freeKey)}
            onToggle={() => toggle(freeKey)}
            onClick={() => toggle(freeKey)}
            nodeType="freeZone"
            nodeId={volume.id}
            right={
              <button
                type="button"
                className="tree-mini-btn"
                data-action="add-free-scene"
                onClick={() => addFreeScene(volume.id)}
              >
                + 游离
              </button>
            }
          />
        )
      }
    }
  }

  return (
    <div className="wb-tree">
      <div className="tree-toolbar">
        <span className="tree-toolbar-title">结构</span>
        <span className="tree-toolbar-actions">
          <button type="button" className="btn small ghost" onClick={addVolume}>
            + 卷
          </button>
          <button
            type="button"
            className="btn small ghost"
            onClick={() => addFreeScene()}
          >
            + 游离
          </button>
        </span>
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