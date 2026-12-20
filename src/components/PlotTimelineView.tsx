import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useStore, useActiveBook, useActiveVolume } from '../store/useStore'
import type { BookData, EndpointType, Scene, VolumeData } from '../types'
import { ACT_LABELS, CONNECTION_COLORS, CONNECTION_LABELS } from '../lib/labels'
import type { SublineThread } from '../lib/selectors'
import {
  findAct,
  findSegment,
  plotSequence,
  sceneSublineTags,
  scenesOfActInVolume,
  sublineThreads,
  targetLabel,
} from '../lib/selectors'
import type { LineData } from '../types'
import { visibleColumnWindow } from '../lib/timelineWindow'
import { EmptyState, StatusDot } from './ui'

const VIRTUAL_THRESHOLD = 180
const VIRTUAL_BUFFER = 4

const CELL_W = 160
const CELL_GAP = 10
const STEP = CELL_W + CELL_GAP
const ROW_H = 88
const ARC_H = 78
const CHAPTER_H = 42
const PAD = 10

interface Point {
  x: number
  y: number
}

function shortLineName(name: string): string {
  return name.replace(/^支线\s*·\s*/, '')
}

function sceneHasLine(scene: Scene, line: LineData): boolean {
  const actIds = new Set(line.acts.map((act) => act.id))
  return scene.subActIds.some((id) => actIds.has(id))
}

function colLeft(col: number): number {
  return PAD + col * STEP
}

function colCenter(col: number): number {
  return colLeft(col) + CELL_W / 2
}

function rowTop(row: number): number {
  return ARC_H + row * ROW_H
}

function rowCenter(row: number): number {
  return rowTop(row) + ROW_H / 2
}

function endpointPoint(
  book: BookData,
  volume: VolumeData,
  threads: SublineThread[],
  colById: Map<string, number>,
  type: EndpointType,
  id: string,
): Point | null {
  if (type === 'scene') {
    const col = colById.get(id)
    if (col == null) return null
    return { x: colCenter(col), y: rowCenter(0) }
  }

  if (type === 'segment') {
    const found = findSegment(book, id)
    if (!found) return null
    const cols = found.segment.sceneIds
      .map((sceneId) => colById.get(sceneId))
      .filter((value): value is number => value != null)
    if (cols.length === 0) return null
    const min = Math.min(...cols)
    const max = Math.max(...cols)
    return {
      x: colLeft(min) + ((max - min + 1) * STEP - CELL_GAP) / 2,
      y: rowCenter(0),
    }
  }

  const found = findAct(book, id)
  if (!found) return null
  if (found.line) {
    const index = threads.findIndex(
      (thread) => thread.line.id === found.line!.id,
    )
    if (index < 0) return null
    const thread = threads[index]
    const actInfo = thread.acts.find(
      (item) => item.act.id === found.act.id,
    )
    if (!actInfo) return null
    return {
      x:
        colLeft(actInfo.startCol) +
        ((actInfo.endCol - actInfo.startCol + 1) * STEP - CELL_GAP) / 2,
      y: rowCenter(index + 1),
    }
  }
  const scenes = scenesOfActInVolume(volume, found.act)
  const cols = scenes
    .map((scene) => colById.get(scene.id))
    .filter((value): value is number => value != null)
  if (cols.length === 0) return null
  const min = Math.min(...cols)
  const max = Math.max(...cols)
  return {
    x: colLeft(min) + ((max - min + 1) * STEP - CELL_GAP) / 2,
    y: rowCenter(0),
  }
}

export function PlotTimelineView() {
  const book = useActiveBook()
  const volume = useActiveVolume()
  const setActiveVolume = useStore((s) => s.setActiveVolume)
  const selectedSceneId = useStore((s) => s.selectedSceneId)
  const selectScene = useStore((s) => s.selectScene)
  const showSegments = useStore((s) => s.showSegments)
  const toggleSegments = useStore((s) => s.toggleSegments)
  const showChapterTicks = useStore((s) => s.showChapterTicks)
  const toggleChapterTicks = useStore((s) => s.toggleChapterTicks)
  const [showConnections, setShowConnections] = useState(true)
  const [highlightLineId, setHighlightLineId] = useState<string | null>(null)

  const sequence = useMemo(
    () => (volume ? plotSequence(volume) : []),
    [volume],
  )
  const colById = useMemo(
    () => new Map(sequence.map((scene, index) => [scene.id, index])),
    [sequence],
  )
  const threads = useMemo(
    () => (volume ? sublineThreads(volume) : []),
    [volume],
  )

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const frameRef = useRef<number | null>(null)
  const [scrollView, setScrollView] = useState({ left: 0, width: 1200 })
  const virtualize = sequence.length > VIRTUAL_THRESHOLD

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const update = () => {
      setScrollView({
        left: element.scrollLeft,
        width: element.clientWidth,
      })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [volume?.id, sequence.length])

  const handleScroll = useCallback(() => {
    if (frameRef.current !== null) return
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null
      const element = scrollRef.current
      if (!element) return
      setScrollView({
        left: element.scrollLeft,
        width: element.clientWidth,
      })
    })
  }, [])

  useEffect(() => {
    return () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
    }
  }, [])

  if (!book || !volume) {
    return (
      <div className="view">
        <EmptyState title="还没有书或卷" hint="先在书架新建一本书。" />
      </div>
    )
  }

  const rowsCount = 1 + threads.length
  const canvasWidth = Math.max(sequence.length, 1) * STEP + PAD * 2
  const canvasHeight = ARC_H + rowsCount * ROW_H + CHAPTER_H
  const columnWindow = virtualize
    ? visibleColumnWindow(sequence.length, {
        step: STEP,
        pad: PAD,
        viewportWidth: scrollView.width,
        scrollLeft: scrollView.left,
        buffer: VIRTUAL_BUFFER,
      })
    : { start: 0, end: sequence.length }
  const visibleScenes = sequence
    .slice(columnWindow.start, columnWindow.end)
    .map((scene, offset) => ({
      scene,
      index: columnWindow.start + offset,
    }))
  const columnVisible = (col: number) =>
    col >= columnWindow.start && col < columnWindow.end
  const highlightLine =
    highlightLineId != null
      ? threads.find((thread) => thread.line.id === highlightLineId)?.line ??
        null
      : null
  const freeSceneIds = new Set(
    book.volumes.flatMap(
      (item) => item.freeZone?.sceneIds ?? [],
    ),
  )
  const visibleConnections = book.connections.filter((connection) => {
    const fromFree =
      connection.fromType === 'scene' && freeSceneIds.has(connection.fromId)
    const toFree =
      connection.toType === 'scene' && freeSceneIds.has(connection.toId)
    return !fromFree && !toFree
  })
  // 交汇线按可视列裁剪：虚拟化时只计算并渲染与窗口相交的连接。
  const viewLeftX = colLeft(columnWindow.start) - STEP
  const viewRightX = colLeft(columnWindow.end) + STEP
  const connectionPoints = showConnections
    ? visibleConnections.flatMap((connection) => {
        const from = endpointPoint(
          book,
          volume,
          threads,
          colById,
          connection.fromType,
          connection.fromId,
        )
        const to = endpointPoint(
          book,
          volume,
          threads,
          colById,
          connection.toType,
          connection.toId,
        )
        if (!from || !to) return []
        const left = Math.min(from.x, to.x)
        const right = Math.max(from.x, to.x)
        if (right < viewLeftX || left > viewRightX) return []
        return [{ connection, from, to }]
      })
    : []

  return (
    <div className="view lanes-view">
      <div className="page-head">
        <div>
          <h1>剧情线</h1>
        </div>
        <div className="head-actions">
          <span className="soft-badge">
            主角 ·{' '}
            {book.characters.find((c) => c.id === book.protagonistId)?.name ??
              '未设'}
          </span>
        </div>
      </div>

      <div className="lanes-toolbar">
        <div className="volume-switch inline">
          {book.volumes.map((item) => (
            <button
              key={item.id}
              type="button"
              className={item.id === volume.id ? 'active' : ''}
              onClick={() => setActiveVolume(item.id)}
            >
              {item.title}
            </button>
          ))}
        </div>
        <label className="toggle">
          <input
            type="checkbox"
            checked={showSegments}
            onChange={toggleSegments}
          />
          场段
        </label>
        <label className="toggle">
          <input
            type="checkbox"
            checked={showChapterTicks}
            onChange={toggleChapterTicks}
          />
          章刻度
        </label>
        <label className="toggle">
          <input
            type="checkbox"
            checked={showConnections}
            onChange={() => setShowConnections((value) => !value)}
          />
          交汇线
        </label>
        {highlightLineId && (
          <button
            type="button"
            className="btn small ghost"
            onClick={() => setHighlightLineId(null)}
          >
            清除高亮
          </button>
        )}
      </div>

      <div className="timeline-shell">
        <div className="timeline-labels" style={{ height: canvasHeight }}>
          <div style={{ height: ARC_H }} />
          <div className="timeline-label-row main" style={{ height: ROW_H }}>
            <span className="timeline-label-title">本卷剧情</span>
            <span className="timeline-label-sub">
              {sequence.length} 场景
            </span>
          </div>
          {threads.map((thread) => {
            const active = highlightLineId === thread.line.id
            return (
              <button
                key={thread.line.id}
                type="button"
                className={`timeline-label-row thread ${active ? 'active' : ''}`}
                style={{
                  height: ROW_H,
                  borderLeftColor: active ? thread.line.color : 'transparent',
                }}
                data-thread-id={thread.line.id}
                data-thread-start={thread.startCol}
                data-thread-end={thread.endCol}
                data-pre-main={thread.preMain ? 'true' : 'false'}
                data-end-after={thread.endAfterMainEnd ? 'true' : 'false'}
                onClick={() =>
                  setHighlightLineId(active ? null : thread.line.id)
                }
                title={thread.line.startNote ?? thread.line.theme}
              >
                <span className="timeline-label-head">
                  <span
                    className="timeline-label-dot"
                    style={{ background: thread.line.color }}
                  />
                  <span className="timeline-label-title">
                    {shortLineName(thread.line.name)}
                  </span>
                </span>
                <span className="timeline-label-sub">
                  {thread.preMain ? '前史起 · ' : ''}
                  {thread.markerCount} 场 · {thread.acts.length} 幕
                  {thread.endAfterMainEnd ? ' · 结束晚于主线' : ''}
                </span>
              </button>
            )
          })}
          <div style={{ height: CHAPTER_H }} />
        </div>

        <div
          className="timeline-scroll"
          ref={scrollRef}
          onScroll={handleScroll}
          data-virtualized={virtualize ? 'true' : 'false'}
          data-virtual-start={columnWindow.start}
          data-virtual-end={columnWindow.end}
        >
          <div
            className="timeline-canvas"
            style={{ width: canvasWidth, height: canvasHeight }}
          >
            {volume.acts.map((act) => {
              const scenes = scenesOfActInVolume(volume, act)
              const cols = scenes
                .map((scene) => colById.get(scene.id))
                .filter((value): value is number => value != null)
              if (cols.length === 0) return null
              const min = Math.min(...cols)
              const max = Math.max(...cols)
              return (
                <div
                  key={`top-${act.id}`}
                  className={`timeline-act-top act-${act.kind}`}
                  style={{
                    left: colLeft(min),
                    top: 2,
                    width: (max - min + 1) * STEP - CELL_GAP,
                  }}
                >
                  {ACT_LABELS[act.kind]}
                </div>
              )
            })}

            {volume.acts.map((act) => {
              const scenes = scenesOfActInVolume(volume, act)
              const cols = scenes
                .map((scene) => colById.get(scene.id))
                .filter((value): value is number => value != null)
              if (cols.length === 0) return null
              const min = Math.min(...cols)
              const max = Math.max(...cols)
              return (
                <div
                  key={act.id}
                  className={`timeline-act act-${act.kind}`}
                  style={{
                    left: colLeft(min),
                    top: rowTop(0) + 3,
                    width: (max - min + 1) * STEP - CELL_GAP,
                    height: ROW_H - 6,
                  }}
                />
              )
            })}

            {showSegments &&
              volume.acts.flatMap((act) =>
                act.segments.map((segment) => {
                  const cols = segment.sceneIds
                    .map((sceneId) => colById.get(sceneId))
                    .filter((value): value is number => value != null)
                  if (cols.length === 0) return null
                  const min = Math.min(...cols)
                  const max = Math.max(...cols)
                  if (
                    max < columnWindow.start ||
                    min >= columnWindow.end
                  ) {
                    return null
                  }
                  return (
                    <div
                      key={segment.id}
                      className="timeline-segment"
                      style={{
                        left: colLeft(min),
                        top: rowTop(0),
                        height: ROW_H,
                      }}
                    >
                      <span className="timeline-segment-label">
                        段{segment.index}
                      </span>
                    </div>
                  )
                }),
              )}

            {visibleScenes.map(({ scene, index }) => {
              const tags = sceneSublineTags(book, scene)
              const location = book.locations.find(
                (item) => item.id === scene.locationId,
              )
              const dimmed =
                highlightLine != null && !sceneHasLine(scene, highlightLine)
              return (
                <button
                  key={scene.id}
                  type="button"
                  className={`timeline-scene ${selectedSceneId === scene.id ? 'selected' : ''} ${dimmed ? 'dimmed' : ''}`}
                  data-scene-id={scene.id}
                  style={{
                    left: colLeft(index),
                    top: rowTop(0) + 8,
                    width: CELL_W,
                    height: ROW_H - 16,
                  }}
                  onClick={() => selectScene(scene.id)}
                >
                  <span className="timeline-scene-top">
                    <StatusDot status={scene.status} />
                    <span className="timeline-scene-title">{scene.title}</span>
                  </span>
                  <span className="timeline-scene-meta">
                    {location?.name ?? '地点未定'}
                  </span>
                  {tags.length > 0 && (
                    <span className="timeline-tags">
                      {tags.slice(0, 2).map((tag) => (
                        <span
                          key={tag.act.id}
                          className="timeline-tag"
                          style={{
                            borderColor: `${tag.line.color}66`,
                            color: tag.line.color,
                            background: `${tag.line.color}12`,
                          }}
                          title={`${tag.line.name} · ${ACT_LABELS[tag.act.kind]}`}
                        >
                          {shortLineName(tag.line.name)}·{ACT_LABELS[tag.act.kind]}
                        </span>
                      ))}
                      {tags.length > 2 && (
                        <span className="timeline-tag">+{tags.length - 2}</span>
                      )}
                    </span>
                  )}
                </button>
              )
            })}

            {threads.map((thread, threadIndex) => {
              const row = threadIndex + 1
              const top = rowTop(row)
              const centerY = rowCenter(row)
              const dimmed =
                highlightLine != null && highlightLine.id !== thread.line.id
              const lineStartX = thread.preMain
                ? PAD
                : colCenter(thread.startCol)
              const lineEndX = colCenter(thread.endCol)
              const preMainEndCol =
                thread.recallCol ??
                thread.markers[0]?.col ??
                thread.startCol
              const preMainEndX = colCenter(preMainEndCol)
              const opacity = dimmed ? 0.3 : 1
              return (
                <div key={thread.line.id}>
                  <div
                    className="timeline-thread-row"
                    data-thread-id={thread.line.id}
                    style={{
                      top,
                      height: ROW_H,
                      width: canvasWidth,
                      background: `${thread.line.color}0c`,
                      opacity,
                    }}
                  />
                  {thread.preMain ? (
                    <>
                      <div
                        className="timeline-thread-line dashed"
                        style={{
                          left: lineStartX,
                          top: centerY,
                          width: Math.max(0, preMainEndX - lineStartX),
                          borderTopColor: thread.line.color,
                          opacity,
                        }}
                      />
                      <div
                        className="timeline-thread-line"
                        style={{
                          left: preMainEndX,
                          top: centerY,
                          width: Math.max(0, lineEndX - preMainEndX),
                          borderTopColor: thread.line.color,
                          opacity,
                        }}
                      />
                    </>
                  ) : (
                    <div
                      className="timeline-thread-line"
                      style={{
                        left: lineStartX,
                        top: centerY,
                        width: Math.max(0, lineEndX - lineStartX),
                        borderTopColor: thread.line.color,
                        opacity,
                      }}
                    />
                  )}

                  {thread.acts.map((actInfo) => {
                    const startX =
                      thread.preMain && actInfo.act.kind === 'qi'
                        ? PAD
                        : colLeft(actInfo.startCol)
                    const endX = colLeft(actInfo.endCol) + CELL_W
                    return (
                      <div
                        key={actInfo.act.id}
                        className="timeline-thread-act"
                        style={{
                          left: startX,
                          top: centerY - 10,
                          width: Math.max(CELL_W, endX - startX),
                          background: `${thread.line.color}30`,
                          borderColor: `${thread.line.color}66`,
                          color: thread.line.color,
                          opacity,
                        }}
                        title={actInfo.act.summary}
                      >
                        {ACT_LABELS[actInfo.act.kind]}
                      </div>
                    )
                  })}

                  {thread.markers
                    .filter((marker) => columnVisible(marker.col))
                    .map((marker) => (
                    <button
                      key={marker.scene.id}
                      type="button"
                      className="timeline-thread-marker"
                      data-thread-id={thread.line.id}
                      data-marker-scene={marker.scene.id}
                      style={{
                        left: colCenter(marker.col),
                        top: centerY,
                        background: thread.line.color,
                        opacity,
                      }}
                      title={`${marker.scene.title} · ${ACT_LABELS[marker.act.kind]}`}
                      onClick={() => selectScene(marker.scene.id)}
                    />
                  ))}

                  {thread.recallCol != null &&
                    thread.recallScene &&
                    columnVisible(thread.recallCol) && (
                    <button
                      type="button"
                      className="timeline-recall-marker"
                      data-thread-id={thread.line.id}
                      data-recall-scene={thread.recallScene.id}
                      style={{
                        left: colCenter(thread.recallCol),
                        top: centerY,
                        borderColor: thread.line.color,
                        color: thread.line.color,
                        opacity,
                      }}
                      title={`前史回顾 · ${thread.recallScene.title}`}
                      onClick={() => selectScene(thread.recallScene!.id)}
                    >
                      回
                    </button>
                  )}
                </div>
              )
            })}

            {showChapterTicks &&
              volume.chapters.map((chapter) => {
                const cols = chapter.mappings
                  .map((mapping) => colById.get(mapping.sceneId))
                  .filter((value): value is number => value != null)
                if (cols.length === 0) return null
                const min = Math.min(...cols)
                if (!columnVisible(min)) return null
                return (
                  <div key={chapter.id}>
                    <div
                      className="timeline-tick"
                      style={{
                        left: colLeft(min),
                        top: ARC_H,
                        height: rowsCount * ROW_H,
                      }}
                    />
                    <div
                      className="timeline-tick-label"
                      style={{
                        left: colLeft(min),
                        top: ARC_H + rowsCount * ROW_H + 8,
                      }}
                    >
                      {chapter.title}
                    </div>
                  </div>
                )
              })}

            {showConnections && (
              <svg
                className="timeline-conn-svg"
                width={canvasWidth}
                height={canvasHeight}
              >
                <defs>
                  {Object.entries(CONNECTION_COLORS).map(([kind, color]) => (
                    <marker
                      key={kind}
                      id={`timeline-arrow-${kind}`}
                      markerWidth="8"
                      markerHeight="8"
                      refX="7"
                      refY="4"
                      orient="auto"
                    >
                      <path d="M0,0 L8,4 L0,8 Z" fill={color} />
                    </marker>
                  ))}
                </defs>
                {connectionPoints.map(({ connection, from, to }) => {
                  if (!from || !to) return null
                  const controlY = Math.max(
                    6,
                    Math.min(from.y, to.y) - 50,
                  )
                  const path = `M ${from.x} ${from.y} C ${from.x} ${controlY}, ${to.x} ${controlY}, ${to.x} ${to.y}`
                  const color = CONNECTION_COLORS[connection.kind]
                  return (
                    <g
                      key={connection.id}
                      data-connection-id={connection.id}
                    >
                      <path
                        d={path}
                        fill="none"
                        stroke={color}
                        strokeWidth={1.7}
                        strokeDasharray={connection.fulfilled ? undefined : '5 4'}
                        markerEnd={`url(#timeline-arrow-${connection.kind})`}
                      />
                      <circle cx={from.x} cy={from.y} r={3} fill={color} />
                      <circle
                        cx={to.x}
                        cy={to.y}
                        r={3}
                        fill="none"
                        stroke={color}
                        strokeWidth={1.5}
                      />
                    </g>
                  )
                })}
              </svg>
            )}
          </div>
        </div>
      </div>

      <section className="panel conn-list">
        <div className="panel-head">
          <div>
            <div className="panel-title">交汇连接</div>
          </div>
          <div className="conn-legend">
            {Object.entries(CONNECTION_LABELS).map(([kind, label]) => (
              <span className="conn-legend-item" key={kind}>
                <span
                  className="conn-legend-dot"
                  style={{
                    background:
                      CONNECTION_COLORS[kind as keyof typeof CONNECTION_COLORS],
                  }}
                />
                {label}
              </span>
            ))}
          </div>
        </div>
        <div className="conn-rows">
          {visibleConnections.map((connection) => {
            const from = endpointPoint(
              book,
              volume,
              threads,
              colById,
              connection.fromType,
              connection.fromId,
            )
            const to = endpointPoint(
              book,
              volume,
              threads,
              colById,
              connection.toType,
              connection.toId,
            )
            const cross = !from || !to
            return (
              <div className="conn-row" key={connection.id}>
                <span
                  className="conn-kind"
                  style={{ color: CONNECTION_COLORS[connection.kind] }}
                >
                  {CONNECTION_LABELS[connection.kind]}
                </span>
                <span className="conn-endpoint">
                  {targetLabel(book, connection.fromId)}
                </span>
                <span className="conn-arrow">→</span>
                <span className="conn-endpoint">
                  {targetLabel(book, connection.toId)}
                </span>
                {cross && <span className="mini-tag">跨卷/跨层</span>}
                <span
                  className={`mini-tag ${connection.fulfilled ? 'ok' : 'warn'}`}
                >
                  {connection.fulfilled ? '已兑现' : '未兑现'}
                </span>
                <span className="conn-note">{connection.note}</span>
              </div>
            )
          })}
          {visibleConnections.length === 0 && (
            <EmptyState
              title="还没有交汇连接"
              hint="在场景卡里新建一条带类型的边。"
            />
          )}
        </div>
      </section>
    </div>
  )
}