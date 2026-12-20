import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { useStore, useActiveBook } from '../store/useStore'
import type {
  BookData,
  CharacterRelation,
  Membership,
  Organization,
  OrganizationType,
  RelationDirection,
  RelationKind,
} from '../types'
import {
  activeMemberships,
  activeRelations,
  characterName,
  DIRECTION_LABELS,
  isActiveAt,
  networkChanges,
  ORG_TYPE_COLORS,
  ORG_TYPE_LABELS,
  organizationName,
  organizationSetRelations,
  RELATION_COLORS,
  RELATION_LABELS,
  volumeOrder,
} from '../lib/network'
import type { NetworkLayout } from '../lib/network'
import { useNetworkLayout } from '../lib/useNetworkLayout'
import { EmptyState } from './ui'
import { confirmDialog } from '../lib/dialog'

type Selected =
  | { type: 'character'; id: string }
  | { type: 'organization'; id: string }
  | { type: 'membership'; id: string }
  | { type: 'relation'; id: string }
  | null

type ViewBox = { x: number; y: number; w: number; h: number }

const MIN_ZOOM = 0.5
const MAX_ZOOM = 4
const VIEWBOX_PADDING = 30

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function estimateLabelWidth(name: string): number {
  return Math.max(20, name.length * 9.5 + 4)
}

function computeBaseViewBox(layout: NetworkLayout): ViewBox {
  const xs: number[] = []
  const ys: number[] = []
  for (const circle of layout.circles) {
    xs.push(circle.cx - circle.r, circle.cx + circle.r)
    ys.push(circle.cy - circle.r, circle.cy + circle.r)
  }
  for (const point of layout.points) {
    const halfWidth = estimateLabelWidth(point.character.name) + 16
    xs.push(point.x - halfWidth, point.x + halfWidth)
    ys.push(point.y - 28, point.y + 28)
  }
  if (xs.length === 0 || ys.length === 0) {
    return { x: 0, y: 0, w: 1000, h: 680 }
  }
  const left = Math.min(...xs)
  const right = Math.max(...xs)
  const top = Math.min(...ys)
  const bottom = Math.max(...ys)
  return {
    x: left - VIEWBOX_PADDING,
    y: top - VIEWBOX_PADDING,
    w: right - left + VIEWBOX_PADDING * 2,
    h: bottom - top + VIEWBOX_PADDING * 2,
  }
}

function boxKey(box: ViewBox): string {
  return [box.x, box.y, box.w, box.h]
    .map((value) => value.toFixed(2))
    .join('|')
}

function constrainView(view: ViewBox, base: ViewBox): ViewBox {
  let { x, y } = view
  if (view.w >= base.w) {
    x = base.x + (base.w - view.w) / 2
  } else {
    x = clampNumber(x, base.x, base.x + base.w - view.w)
  }
  if (view.h >= base.h) {
    y = base.y + (base.h - view.h) / 2
  } else {
    y = clampNumber(y, base.y, base.y + base.h - view.h)
  }
  return { ...view, x, y }
}

function zoomAtPoint(
  view: ViewBox,
  base: ViewBox,
  anchor: { x: number; y: number },
  factor: number,
): ViewBox {
  const nextW = clampNumber(
    view.w / factor,
    base.w / MAX_ZOOM,
    base.w / MIN_ZOOM,
  )
  const k = nextW / view.w
  const next: ViewBox = {
    x: anchor.x - (anchor.x - view.x) * k,
    y: anchor.y - (anchor.y - view.y) * k,
    w: nextW,
    h: view.h * k,
  }
  return constrainView(next, base)
}

function shortVolume(book: BookData, id: string): string {
  const order = volumeOrder(book, id)
  return order >= 0 ? `第${order + 1}卷` : '未知卷'
}

function rangeLabel(
  book: BookData,
  link: { fromVolumeId: string; toVolumeId?: string },
): string {
  return `${shortVolume(book, link.fromVolumeId)} → ${
    link.toVolumeId ? shortVolume(book, link.toVolumeId) : '持续'
  }`
}

function statusLabel(
  book: BookData,
  link: { fromVolumeId: string; toVolumeId?: string },
  volumeId: string,
): '有效' | '已结束' | '未开始' {
  const current = volumeOrder(book, volumeId)
  const from = volumeOrder(book, link.fromVolumeId)
  if (current < from) return '未开始'
  if (link.toVolumeId) {
    const to = volumeOrder(book, link.toVolumeId)
    if (current > to) return '已结束'
  }
  return '有效'
}

function VolumeSelect({
  book,
  name,
  defaultVolumeId,
  allowEmpty = false,
  label,
}: {
  book: BookData
  name: string
  defaultVolumeId: string
  allowEmpty?: boolean
  label: string
}) {
  return (
    <label className="net-field">
      <span>{label}</span>
      <select
        key={defaultVolumeId}
        className="input small-input"
        name={name}
        defaultValue={defaultVolumeId}
      >
        {allowEmpty && <option value="">持续</option>}
        {book.volumes.map((volume, index) => (
          <option key={volume.id} value={volume.id}>
            第{index + 1}卷 · {volume.title.replace(/^第.+?卷\s*·\s*/, '')}
          </option>
        ))}
      </select>
    </label>
  )
}

type NetworkGraphProps = {
  layout: NetworkLayout
  selected: Selected
  focusCharacters: string[]
  focusOrgs: string[]
  focusRelations: string[]
  resetKey: string
  onSelect: (selection: Selected) => void
}

function NetworkGraph(props: NetworkGraphProps) {
  if (props.layout.circles.length === 0 && props.layout.points.length === 0) {
    return (
      <div className="network-empty">
        当前时期还没有可显示的人物或组织。先添加组织，或在「人物」里新增角色。
      </div>
    )
  }
  return <NetworkGraphCanvas {...props} />
}

function NetworkGraphCanvas({
  layout,
  selected,
  focusCharacters,
  focusOrgs,
  focusRelations,
  resetKey,
  onSelect,
}: NetworkGraphProps) {
  const baseViewBox = useMemo(() => computeBaseViewBox(layout), [layout])
  const baseKey = useMemo(() => boxKey(baseViewBox), [baseViewBox])
  const zoomKey = `${resetKey}|${baseKey}`
  const [manualView, setManualView] = useState<{
    key: string
    box: ViewBox
  } | null>(null)

  const svgRef = useRef<SVGSVGElement | null>(null)
  const baseRef = useRef<ViewBox>(baseViewBox)
  const viewBox =
    manualView && manualView.key === zoomKey ? manualView.box : baseViewBox
  const viewRef = useRef<ViewBox>(viewBox)
  const keyRef = useRef(zoomKey)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    view: ViewBox
    scaleX: number
    scaleY: number
    moved: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)
  const [panning, setPanning] = useState(false)

  useLayoutEffect(() => {
    baseRef.current = baseViewBox
    keyRef.current = zoomKey
    viewRef.current = viewBox
  }, [baseViewBox, zoomKey, viewBox])

  useEffect(() => {
    if (manualView && manualView.key !== zoomKey) {
      setManualView(null)
    }
  }, [manualView, zoomKey])

  const commit = (next: ViewBox) => {
    viewRef.current = next
    setManualView({ key: keyRef.current, box: next })
  }

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return

    const handleWheel = (event: WheelEvent) => {
      if (!event.deltaY) return
      const ctm = svg.getScreenCTM()
      if (!ctm) return
      event.preventDefault()
      const point = svg.createSVGPoint()
      point.x = event.clientX
      point.y = event.clientY
      let anchor: DOMPoint
      try {
        anchor = point.matrixTransform(ctm.inverse())
      } catch {
        return
      }
      const deltaMultiplier =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1
      let factor = Math.exp(-event.deltaY * deltaMultiplier * 0.0012)
      factor = clampNumber(factor, 0.75, 1.33)
      commit(
        zoomAtPoint(
          viewRef.current,
          baseRef.current,
          { x: anchor.x, y: anchor.y },
          factor,
        ),
      )
    }

    svg.addEventListener('wheel', handleWheel, { passive: false })
    return () => svg.removeEventListener('wheel', handleWheel)
  }, [])

  const zoomPercent = Math.round((baseViewBox.w / viewBox.w) * 100)
  const canPan = viewBox.w < baseViewBox.w - 0.5

  const zoomBy = (factor: number) => {
    const current = viewRef.current
    commit(
      zoomAtPoint(
        current,
        baseRef.current,
        { x: current.x + current.w / 2, y: current.y + current.h / 2 },
        factor,
      ),
    )
  }

  const fit = () => {
    viewRef.current = baseRef.current
    setManualView(null)
  }

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType === 'touch' || event.button !== 0) return
    if (event.target !== event.currentTarget) return
    if (viewRef.current.w >= baseRef.current.w - 0.5) return
    const ctm = event.currentTarget.getScreenCTM()
    if (!ctm || !ctm.a || !ctm.d) return
    suppressClickRef.current = false
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      view: viewRef.current,
      scaleX: ctm.a,
      scaleY: ctm.d,
      moved: false,
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 4) return
      drag.moved = true
      setPanning(true)
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // 忽略不支持 pointer capture 的环境
      }
    }
    event.preventDefault()
    commit(
      constrainView(
        {
          ...drag.view,
          x: drag.view.x - dx / drag.scaleX,
          y: drag.view.y - dy / drag.scaleY,
        },
        baseRef.current,
      ),
    )
  }

  const endPan = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    if (drag.moved) {
      suppressClickRef.current = true
      window.setTimeout(() => {
        suppressClickRef.current = false
      }, 0)
    }
    dragRef.current = null
    setPanning(false)
  }

  const handleSvgClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    onSelect(null)
  }

  const hasFocus = Boolean(selected)
  const dimChar = (id: string) =>
    hasFocus && !focusCharacters.includes(id) ? 0.18 : 1
  const dimOrg = (id: string) =>
    hasFocus && !focusOrgs.includes(id) ? 0.18 : 1
  const dimRel = (id: string) =>
    hasFocus && !focusRelations.includes(id) ? 0.12 : 1

  const pairCount = new Map<string, number>()
  const edgeOffsets = new Map<string, number>()
  for (const edge of layout.relations) {
    const key = [edge.from.character.id, edge.to.character.id].sort().join('|')
    const count = pairCount.get(key) ?? 0
    edgeOffsets.set(edge.relation.id, count)
    pairCount.set(key, count + 1)
  }

  const labelFont = 9.5
  const labelBoxes: {
    x: number
    y: number
    w: number
    h: number
  }[] = []
  const labelPositions = new Map<string, { x: number; y: number }>()
  const angles = [-90, -65, -115, -40, -140, -15, -165, 0, 180, 35, 145]
  const labelCircles = [...layout.circles].sort((a, b) => b.r - a.r)
  for (const circle of labelCircles) {
    const width = Math.max(26, circle.organization.name.length * labelFont + 6)
    const height = labelFont + 6
    let best: { x: number; y: number; score: number } | null = null
    for (const angle of angles) {
      const radians = (angle * Math.PI) / 180
      const radius = Math.max(16, circle.r - 16)
      const x = circle.cx + Math.cos(radians) * radius
      const y = circle.cy + Math.sin(radians) * radius
      const box = {
        x: x - width / 2,
        y: y - height / 2,
        w: width,
        h: height,
      }
      let score = Math.abs(angle + 90) * 0.02
      for (const point of layout.points) {
        const inside =
          point.x >= box.x - 8 &&
          point.x <= box.x + box.w + 8 &&
          point.y >= box.y - 8 &&
          point.y <= box.y + box.h + 8
        if (inside) score += 120
      }
      for (const other of labelBoxes) {
        const overlapX = Math.max(
          0,
          Math.min(box.x + box.w, other.x + other.w) - Math.max(box.x, other.x),
        )
        const overlapY = Math.max(
          0,
          Math.min(box.y + box.h, other.y + other.h) - Math.max(box.y, other.y),
        )
        if (overlapX > 0 && overlapY > 0) {
          score += 200 + overlapX * overlapY * 0.2
        }
      }
      if (!best || score < best.score) {
        best = { x, y, score }
      }
    }
    if (best) {
      labelPositions.set(circle.organization.id, { x: best.x, y: best.y })
      labelBoxes.push({
        x: best.x - width / 2,
        y: best.y - height / 2,
        w: width,
        h: height,
      })
    }
  }

  const pointLabelPositions = new Map<
    string,
    { x: number; y: number; anchor: 'start' | 'middle' | 'end' }
  >()
  const pointLabelBoxes: {
    x: number
    y: number
    w: number
    h: number
  }[] = []
  const pointLabelOptions: {
    dx: number
    dy: number
    anchor: 'start' | 'middle' | 'end'
  }[] = [
    { dx: 12, dy: 0, anchor: 'start' },
    { dx: -12, dy: 0, anchor: 'end' },
    { dx: 0, dy: -15, anchor: 'middle' },
    { dx: 0, dy: 17, anchor: 'middle' },
    { dx: 12, dy: -14, anchor: 'start' },
    { dx: -12, dy: -14, anchor: 'end' },
    { dx: 12, dy: 14, anchor: 'start' },
    { dx: -12, dy: 14, anchor: 'end' },
  ]
  for (const point of layout.points) {
    const width = Math.max(20, point.character.name.length * labelFont + 4)
    const height = labelFont + 5
    let best: {
      x: number
      y: number
      anchor: 'start' | 'middle' | 'end'
      score: number
    } | null = null
    for (const [index, option] of pointLabelOptions.entries()) {
      const x = point.x + option.dx
      const y = point.y + option.dy
      const boxX =
        option.anchor === 'start'
          ? x - 3
          : option.anchor === 'end'
            ? x - width + 3
            : x - width / 2
      const box = { x: boxX, y: y - height / 2, w: width, h: height }
      let score = index * 1.5
      for (const other of pointLabelBoxes) {
        const overlapX = Math.max(
          0,
          Math.min(box.x + box.w, other.x + other.w) - Math.max(box.x, other.x),
        )
        const overlapY = Math.max(
          0,
          Math.min(box.y + box.h, other.y + other.h) - Math.max(box.y, other.y),
        )
        if (overlapX > 0 && overlapY > 0) {
          score += 260 + overlapX * overlapY * 0.3
        }
      }
      for (const orgBox of labelBoxes) {
        const overlapX = Math.max(
          0,
          Math.min(box.x + box.w, orgBox.x + orgBox.w) -
            Math.max(box.x, orgBox.x),
        )
        const overlapY = Math.max(
          0,
          Math.min(box.y + box.h, orgBox.y + orgBox.h) -
            Math.max(box.y, orgBox.y),
        )
        if (overlapX > 0 && overlapY > 0) {
          score += 160 + overlapX * overlapY * 0.2
        }
      }
      for (const other of layout.points) {
        if (other.character.id === point.character.id) continue
        const near =
          other.x >= box.x - 10 &&
          other.x <= box.x + box.w + 10 &&
          other.y >= box.y - 8 &&
          other.y <= box.y + box.h + 8
        if (near) score += 120
      }
      if (!best || score < best.score) {
        best = { x, y, anchor: option.anchor, score }
      }
    }
    if (best) {
      pointLabelPositions.set(point.character.id, {
        x: best.x,
        y: best.y,
        anchor: best.anchor,
      })
      const boxX =
        best.anchor === 'start'
          ? best.x - 3
          : best.anchor === 'end'
            ? best.x - width + 3
            : best.x - width / 2
      pointLabelBoxes.push({
        x: boxX,
        y: best.y - height / 2,
        w: width,
        h: height,
      })
    }
  }

  return (
    <div className="network-graph">
      <div
        className="network-zoom"
        role="group"
        aria-label="关系图缩放"
        title="滚轮缩放 · 拖动空白平移"
      >
        <button
          type="button"
          data-zoom-action="out"
          aria-label="缩小"
          disabled={zoomPercent <= MIN_ZOOM * 100 + 1}
          onClick={() => zoomBy(1 / 1.25)}
        >
          −
        </button>
        <span className="network-zoom-level" aria-live="polite">
          {zoomPercent}%
        </span>
        <button
          type="button"
          data-zoom-action="in"
          aria-label="放大"
          disabled={zoomPercent >= MAX_ZOOM * 100 - 1}
          onClick={() => zoomBy(1.25)}
        >
          ＋
        </button>
        <button
          type="button"
          data-zoom-action="fit"
          className="network-zoom-reset"
          aria-label="适应视图"
          onClick={fit}
        >
          适应
        </button>
      </div>
      <svg
        ref={svgRef}
        className={`network-svg${canPan ? ' can-pan' : ''}${
          panning ? ' is-panning' : ''
        }`}
        viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
        role="img"
        onClick={handleSvgClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
      >
      <defs>
        {Object.entries(RELATION_COLORS).map(([kind, color]) => (
          <marker
            key={`end-${kind}`}
            id={`net-end-${kind}`}
            markerWidth="6"
            markerHeight="6"
            markerUnits="userSpaceOnUse"
            refX="5.4"
            refY="3"
            orient="auto"
          >
            <path d="M0,0 L6,3 L0,6 Z" fill={color} />
          </marker>
        ))}
        {Object.entries(RELATION_COLORS).map(([kind, color]) => (
          <marker
            key={`start-${kind}`}
            id={`net-start-${kind}`}
            markerWidth="6"
            markerHeight="6"
            markerUnits="userSpaceOnUse"
            refX="0.6"
            refY="3"
            orient="auto-start-reverse"
          >
            <path d="M6,0 L0,3 L6,6 Z" fill={color} />
          </marker>
        ))}
      </defs>

      <g className="network-orgs">
        {layout.circles.map((circle) => {
          const isSelected =
            selected?.type === 'organization' &&
            selected.id === circle.organization.id
          return (
            <g
              key={circle.organization.id}
              data-org-id={circle.organization.id}
              data-member-ids={circle.memberIds.join(',')}
              className={`net-org ${isSelected ? 'selected' : ''}`}
              opacity={dimOrg(circle.organization.id)}
              onClick={(event) => {
                event.stopPropagation()
                onSelect({ type: 'organization', id: circle.organization.id })
              }}
            >
              <circle
                cx={circle.cx}
                cy={circle.cy}
                r={circle.r}
                fill="none"
                stroke={circle.color}
                strokeWidth={isSelected ? 2.6 : 1.4}
                strokeOpacity={isSelected ? 0.95 : 0.75}
              />
              <text
                x={labelPositions.get(circle.organization.id)?.x ?? circle.cx}
                y={
                  labelPositions.get(circle.organization.id)?.y ??
                  circle.cy - circle.r + 18
                }
                textAnchor="middle"
                dominantBaseline="middle"
                className="net-org-label"
                fill={circle.color}
              >
                {circle.organization.name}
              </text>
            </g>
          )
        })}
      </g>

      <g className="network-relations">
        {layout.relations.map((edge) => {
          const offset = 24 + (edgeOffsets.get(edge.relation.id) ?? 0) * 18
          const dx = edge.to.x - edge.from.x
          const dy = edge.to.y - edge.from.y
          const len = Math.hypot(dx, dy) || 1
          const mx = (edge.from.x + edge.to.x) / 2
          const my = (edge.from.y + edge.to.y) / 2
          const nx = -dy / len
          const ny = dx / len
          const cx = mx + nx * offset
          const cy = my + ny * offset
          const trim = Math.min(11, len * 0.25)
          const ux = dx / len
          const uy = dy / len
          const sx = edge.from.x + ux * trim
          const sy = edge.from.y + uy * trim
          const tx = edge.to.x - ux * trim
          const ty = edge.to.y - uy * trim
          const d = `M ${sx} ${sy} Q ${cx} ${cy} ${tx} ${ty}`
          const labelX = (sx + 2 * cx + tx) / 4
          const labelY = (sy + 2 * cy + ty) / 4
          const color = RELATION_COLORS[edge.relation.kind]
          const isSelected =
            selected?.type === 'relation' &&
            selected.id === edge.relation.id
          return (
            <g
              key={edge.relation.id}
              data-rel-id={edge.relation.id}
              opacity={dimRel(edge.relation.id)}
              className={`net-relation ${isSelected ? 'selected' : ''}`}
            >
              <path
                d={d}
                fill="none"
                stroke="transparent"
                strokeWidth={11}
                onClick={(event) => {
                  event.stopPropagation()
                  onSelect({ type: 'relation', id: edge.relation.id })
                }}
              />
              <path
                d={d}
                fill="none"
                stroke={color}
                strokeWidth={isSelected ? 1.8 : 1.15}
                markerEnd={`url(#net-end-${edge.relation.kind})`}
                markerStart={
                  edge.relation.direction === 'two-way'
                    ? `url(#net-start-${edge.relation.kind})`
                    : undefined
                }
                pointerEvents="none"
              />
              <text
                x={labelX}
                y={labelY}
                textAnchor="middle"
                className="net-relation-label"
                fill={color}
                pointerEvents="none"
              >
                {RELATION_LABELS[edge.relation.kind]}
              </text>
            </g>
          )
        })}
      </g>

      <g className="network-people">
        {layout.points.map((point) => {
          const isSelected =
            selected?.type === 'character' &&
            selected.id === point.character.id
          const label = pointLabelPositions.get(point.character.id)
          return (
            <g
              key={point.character.id}
              data-char-id={point.character.id}
              data-org-ids={point.orgIds.join(',')}
              className={`net-person ${isSelected ? 'selected' : ''}`}
              transform={`translate(${point.x} ${point.y})`}
              opacity={dimChar(point.character.id)}
              onClick={(event) => {
                event.stopPropagation()
                onSelect({ type: 'character', id: point.character.id })
              }}
            >
              <circle r={17} fill="transparent" />
              <circle
                r={isSelected ? 10 : 8}
                fill="#4a4034"
                stroke="#fffdf8"
                strokeWidth={isSelected ? 2.6 : 2.5}
              />
              {isSelected && (
                <circle
                  r={14}
                  fill="none"
                  stroke="#8a4f3d"
                  strokeWidth={1.2}
                  strokeDasharray="3 2"
                />
              )}
              <text
                x={label ? label.x - point.x : 10}
                y={label ? label.y - point.y : 4}
                textAnchor={label?.anchor ?? 'start'}
                dominantBaseline="middle"
                className="net-person-label"
              >
                {point.character.name}
              </text>
            </g>
          )
        })}
      </g>
      </svg>
    </div>
  )
}

export function RelationshipNetwork() {
  const book = useActiveBook()
  const activeVolumeId = useStore((state) => state.activeVolumeId)

  if (!book) {
    return <EmptyState title="还没有书" hint="先在书架新建一本书。" />
  }

  return (
    <RelationshipNetworkContent book={book} activeVolumeId={activeVolumeId} />
  )
}

function RelationshipNetworkContent({
  book,
  activeVolumeId,
}: {
  book: BookData
  activeVolumeId: string
}) {
  const addOrganization = useStore((state) => state.addOrganization)
  const updateOrganization = useStore((state) => state.updateOrganization)
  const removeOrganization = useStore((state) => state.removeOrganization)
  const addMembership = useStore((state) => state.addMembership)
  const updateMembership = useStore((state) => state.updateMembership)
  const removeMembership = useStore((state) => state.removeMembership)
  const bulkAddOrganizationMembers = useStore(
    (state) => state.bulkAddOrganizationMembers,
  )
  const addCharacterRelation = useStore(
    (state) => state.addCharacterRelation,
  )
  const updateCharacterRelation = useStore(
    (state) => state.updateCharacterRelation,
  )
  const removeCharacterRelation = useStore(
    (state) => state.removeCharacterRelation,
  )
  const [selected, setSelected] = useState<Selected>(null)
  const [periodId, setPeriodId] = useState(activeVolumeId)
  const [showAllChanges, setShowAllChanges] = useState(false)

  const period =
    book.volumes.find((volume) => volume.id === periodId) ?? book.volumes[0]
  const periodVolumeId = period?.id ?? ''

  const { layout, pending: layoutPending } = useNetworkLayout(
    book,
    periodVolumeId,
  )
  const changes = useMemo(
    () => networkChanges(book, periodVolumeId),
    [book, periodVolumeId],
  )
  const activeMems = useMemo(
    () => activeMemberships(book, periodVolumeId),
    [book, periodVolumeId],
  )
  const activeRels = useMemo(
    () => activeRelations(book, periodVolumeId),
    [book, periodVolumeId],
  )

  if (!period) {
    return <EmptyState title="还没有卷" hint="先在工作台新建一卷。" />
  }

  const selectedMembership =
    selected?.type === 'membership'
      ? book.memberships.find((membership) => membership.id === selected.id) ?? null
      : null
  const selectedRelation =
    selected?.type === 'relation'
      ? book.characterRelations.find((relation) => relation.id === selected.id) ?? null
      : null
  const selectedCharacter =
    selected?.type === 'character'
      ? book.characters.find((character) => character.id === selected.id) ?? null
      : null
  const selectedOrg =
    selected?.type === 'organization'
      ? book.organizations.find((organization) => organization.id === selected.id) ?? null
      : null

  const focusCharacters: string[] = []
  const focusOrgs: string[] = []
  const focusRelations: string[] = []

  if (selectedCharacter) {
    focusCharacters.push(selectedCharacter.id)
    for (const membership of activeMems) {
      if (membership.characterId === selectedCharacter.id) {
        focusOrgs.push(membership.organizationId)
      }
    }
    for (const relation of activeRels) {
      if (
        relation.fromCharacterId === selectedCharacter.id ||
        relation.toCharacterId === selectedCharacter.id
      ) {
        focusRelations.push(relation.id)
        focusCharacters.push(
          relation.fromCharacterId === selectedCharacter.id
            ? relation.toCharacterId
            : relation.fromCharacterId,
        )
      }
    }
  } else if (selectedOrg) {
    const hasCircle = layout.circles.some(
      (circle) => circle.organization.id === selectedOrg.id,
    )
    if (hasCircle) {
      focusOrgs.push(selectedOrg.id)
      for (const membership of activeMems) {
        if (membership.organizationId === selectedOrg.id) {
          focusCharacters.push(membership.characterId)
        }
      }
    }
  } else if (selectedMembership) {
    focusCharacters.push(selectedMembership.characterId)
    focusOrgs.push(selectedMembership.organizationId)
  } else if (selectedRelation) {
    focusCharacters.push(
      selectedRelation.fromCharacterId,
      selectedRelation.toCharacterId,
    )
    focusRelations.push(selectedRelation.id)
  }

  const orgSetInfo = selectedOrg
    ? organizationSetRelations(book, selectedOrg.id, period.id)
    : null

  const changeItems = [
    ...changes.addedMemberships.map((membership) => ({
      key: `am-${membership.id}`,
      kind: 'add' as const,
      label: `${characterName(book, membership.characterId)} → ${organizationName(
        book,
        membership.organizationId,
      )}`,
    })),
    ...changes.removedMemberships.map((membership) => ({
      key: `rm-${membership.id}`,
      kind: 'remove' as const,
      label: `${characterName(book, membership.characterId)} 离开 ${organizationName(
        book,
        membership.organizationId,
      )}`,
    })),
    ...changes.addedRelations.map((relation) => ({
      key: `ar-${relation.id}`,
      kind: 'add' as const,
      label: `${characterName(book, relation.fromCharacterId)} → ${characterName(
        book,
        relation.toCharacterId,
      )} · ${RELATION_LABELS[relation.kind]}`,
    })),
    ...changes.removedRelations.map((relation) => ({
      key: `rr-${relation.id}`,
      kind: 'remove' as const,
      label: `${characterName(book, relation.fromCharacterId)} ↔ ${characterName(
        book,
        relation.toCharacterId,
      )} 结束`,
    })),
  ]
  const previousExists =
    volumeOrder(book, period.id) > 0

  return (
    <div className="network-tab">
      <div className="network-toolbar">
        <div className="volume-switch inline">
          {book.volumes.map((volume) => (
            <button
              key={volume.id}
              type="button"
              className={volume.id === period.id ? 'active' : ''}
              onClick={() => setPeriodId(volume.id)}
            >
              {volume.title}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn small primary"
          onClick={() => {
            const id = addOrganization()
            setSelected({ type: 'organization', id })
          }}
        >
          + 组织
        </button>
      </div>

      <div className="network-change-strip">
        <span className="network-change-title">本卷变化</span>
        {!previousExists ? (
          <span className="muted">起始卷 · 当前有效归属 {activeMems.length} 条、关系 {activeRels.length} 条</span>
        ) : changeItems.length === 0 ? (
          <span className="muted">本卷没有新增或结束的归属/关系</span>
        ) : (
          <span className="network-change-items">
            {(showAllChanges ? changeItems : changeItems.slice(0, 6)).map(
              (item) => (
                <span
                  key={item.key}
                  className={`network-change ${item.kind}`}
                >
                  {item.kind === 'add' ? '＋' : '－'} {item.label}
                </span>
              ),
            )}
            {changeItems.length > 6 && (
              <button
                type="button"
                className="network-change-more"
                onClick={() => setShowAllChanges((value) => !value)}
              >
                {showAllChanges
                  ? '收起'
                  : `+${changeItems.length - 6} 展开`}
              </button>
            )}
          </span>
        )}
      </div>

      <div className="network-main">
        <section className="panel network-graph-panel">
          <div className="network-legend">
            <span><i className="legend-dot" /> 人物</span>
            <span><i className="legend-circle" /> 组织</span>
            <span><i className="legend-arrow" /> 关系</span>
            <span className="muted">圈内=归属 · 交集=兼属 · 圈中圈=包含</span>
            <span className="muted">滚轮缩放 · 拖动空白平移</span>
            {layoutPending && (
              <span className="network-pending" data-network-pending>
                重新布局…
              </span>
            )}
          </div>
          <div className="network-canvas-wrap">
            <NetworkGraph
              key={`${book.id}:${period.id}`}
              layout={layout}
              selected={selected}
              focusCharacters={focusCharacters}
              focusOrgs={focusOrgs}
              focusRelations={focusRelations}
              resetKey={`${book.id}:${period.id}`}
              onSelect={setSelected}
            />
          </div>
          {layout.warnings.length > 0 && (
            <div className="network-layout-warning">
              布局提示：{layout.warnings.slice(0, 2).join('；')}
            </div>
          )}
        </section>

        <aside className="panel network-inspector">
          {!selected && (
            <>
              <div className="network-inspector-title">关系网</div>
              <div className="muted-block">
                点图中的人物、组织圈或关系箭头查看详情；这里也可以直接选择组织。
              </div>
              <div className="network-org-list">
                {book.organizations.map((organization) => {
                  const count = activeMems.filter(
                    (membership) =>
                      membership.organizationId === organization.id,
                  ).length
                  return (
                    <button
                      key={organization.id}
                      type="button"
                      className="network-org-item"
                      onClick={() =>
                        setSelected({
                          type: 'organization',
                          id: organization.id,
                        })
                      }
                    >
                      <span
                        className="legend-dot"
                        style={{
                          background: ORG_TYPE_COLORS[organization.type],
                        }}
                      />
                      <span>{organization.name}</span>
                      <span className="muted">
                        {ORG_TYPE_LABELS[organization.type]} · {count} 人
                      </span>
                    </button>
                  )
                })}
              </div>
            </>
          )}

          {selectedCharacter && (
            <>
              <div className="network-inspector-title">
                {selectedCharacter.name}
              </div>
              <div className="network-inspector-sub">
                {selectedCharacter.role || '未写身份'} · {period.title}
              </div>
              <div className="network-inspector-section">
                <div className="network-inspector-label">组织归属</div>
                {book.memberships
                  .filter(
                    (membership) =>
                      membership.characterId === selectedCharacter.id,
                  )
                  .sort(
                    (a, b) =>
                      volumeOrder(book, a.fromVolumeId) -
                      volumeOrder(book, b.fromVolumeId),
                  )
                  .map((membership) => (
                    <button
                      key={membership.id}
                      type="button"
                      className="network-link-row"
                      onClick={() =>
                        setSelected({
                          type: 'membership',
                          id: membership.id,
                        })
                      }
                    >
                      <span>
                        {organizationName(book, membership.organizationId)}
                        {membership.role ? ` · ${membership.role}` : ''}
                      </span>
                      <span className={`network-status ${statusLabel(book, membership, period.id)}`}>
                        {statusLabel(book, membership, period.id)}
                      </span>
                      <span className="muted">
                        {rangeLabel(book, membership)}
                      </span>
                    </button>
                  ))}
              </div>
              <div className="network-inspector-section">
                <div className="network-inspector-label">人物关系</div>
                {book.characterRelations
                  .filter(
                    (relation) =>
                      relation.fromCharacterId === selectedCharacter.id ||
                      relation.toCharacterId === selectedCharacter.id,
                  )
                  .map((relation) => (
                    <button
                      key={relation.id}
                      type="button"
                      className="network-link-row"
                      onClick={() =>
                        setSelected({ type: 'relation', id: relation.id })
                      }
                    >
                      <span>
                        {characterName(
                          book,
                          relation.fromCharacterId === selectedCharacter.id
                            ? relation.toCharacterId
                            : relation.fromCharacterId,
                        )}
                        {' · '}
                        {RELATION_LABELS[relation.kind]}
                        {' · '}
                        {DIRECTION_LABELS[relation.direction]}
                      </span>
                      <span className={`network-status ${statusLabel(book, relation, period.id)}`}>
                        {statusLabel(book, relation, period.id)}
                      </span>
                    </button>
                  ))}
              </div>

              <form
                className="net-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  const data = new FormData(event.currentTarget)
                  addMembership({
                    characterId: selectedCharacter.id,
                    organizationId: String(data.get('organizationId') ?? ''),
                    role: String(data.get('role') ?? ''),
                    fromVolumeId: String(data.get('from') ?? period.id),
                    toVolumeId: data.get('to')
                      ? String(data.get('to'))
                      : undefined,
                    note: '',
                  })
                  event.currentTarget.reset()
                }}
              >
                <div className="network-inspector-label">加入组织</div>
                <div className="net-form-row">
                  <label className="net-field">
                    <span>组织</span>
                    <select className="input small-input" name="organizationId">
                      {book.organizations.map((organization) => (
                        <option key={organization.id} value={organization.id}>
                          {organization.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="net-field">
                    <span>角色</span>
                    <input className="input small-input" name="role" />
                  </label>
                </div>
                <div className="net-form-row">
                  <VolumeSelect
                    book={book}
                    name="from"
                    defaultVolumeId={period.id}
                    label="起始卷"
                  />
                  <VolumeSelect
                    book={book}
                    name="to"
                    defaultVolumeId=""
                    allowEmpty
                    label="结束卷"
                  />
                </div>
                <button type="submit" className="btn small">
                  加入组织
                </button>
              </form>

              <form
                className="net-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  const data = new FormData(event.currentTarget)
                  addCharacterRelation({
                    fromCharacterId: selectedCharacter.id,
                    toCharacterId: String(data.get('toCharacter') ?? ''),
                    kind: String(data.get('kind') ?? 'other') as RelationKind,
                    direction: String(
                      data.get('direction') ?? 'one-way',
                    ) as RelationDirection,
                    fromVolumeId: String(data.get('from') ?? period.id),
                    toVolumeId: data.get('to')
                      ? String(data.get('to'))
                      : undefined,
                    note: String(data.get('note') ?? ''),
                  })
                  event.currentTarget.reset()
                }}
              >
                <div className="network-inspector-label">添加关系</div>
                <div className="net-form-row">
                  <label className="net-field">
                    <span>对方</span>
                    <select className="input small-input" name="toCharacter">
                      {book.characters
                        .filter(
                          (character) =>
                            character.id !== selectedCharacter.id,
                        )
                        .map((character) => (
                          <option key={character.id} value={character.id}>
                            {character.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="net-field">
                    <span>类型</span>
                    <select className="input small-input" name="kind">
                      {Object.entries(RELATION_LABELS).map(
                        ([kind, label]) => (
                          <option key={kind} value={kind}>
                            {label}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                  <label className="net-field">
                    <span>方向</span>
                    <select className="input small-input" name="direction">
                      <option value="one-way">单向</option>
                      <option value="two-way">双向</option>
                    </select>
                  </label>
                </div>
                <div className="net-form-row">
                  <VolumeSelect
                    book={book}
                    name="from"
                    defaultVolumeId={period.id}
                    label="起始卷"
                  />
                  <VolumeSelect
                    book={book}
                    name="to"
                    defaultVolumeId=""
                    allowEmpty
                    label="结束卷"
                  />
                </div>
                <button type="submit" className="btn small">
                  添加关系
                </button>
              </form>
            </>
          )}

          {selectedOrg && (
            <>
              <div className="network-inspector-title">
                <input
                  className="net-title-input"
                  value={selectedOrg.name}
                  onChange={(event) =>
                    updateOrganization(selectedOrg.id, {
                      name: event.target.value,
                    })
                  }
                />
              </div>
              <div className="network-inspector-sub">
                {ORG_TYPE_LABELS[selectedOrg.type]} · {period.title}
              </div>
              <div className="net-form-row">
                <label className="net-field">
                  <span>类型</span>
                  <select
                    className="input small-input"
                    value={selectedOrg.type}
                    onChange={(event) =>
                      updateOrganization(selectedOrg.id, {
                        type: event.target.value as OrganizationType,
                      })
                    }
                  >
                    {Object.entries(ORG_TYPE_LABELS).map(([type, label]) => (
                      <option key={type} value={type}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="net-field">
                <span>描述</span>
                <textarea
                  className="input"
                  rows={2}
                  value={selectedOrg.description}
                  onChange={(event) =>
                    updateOrganization(selectedOrg.id, {
                      description: event.target.value,
                    })
                  }
                />
              </label>

              <div className="network-inspector-section">
                <div className="network-inspector-label">
                  成员（{activeMems.filter(
                    (membership) =>
                      membership.organizationId === selectedOrg.id,
                  ).length}）
                </div>
                {activeMems
                  .filter(
                    (membership) =>
                      membership.organizationId === selectedOrg.id,
                  )
                  .map((membership) => (
                    <button
                      key={membership.id}
                      type="button"
                      className="network-link-row"
                      onClick={() =>
                        setSelected({
                          type: 'membership',
                          id: membership.id,
                        })
                      }
                    >
                      <span>
                        {characterName(book, membership.characterId)}
                        {membership.role ? ` · ${membership.role}` : ''}
                      </span>
                      <span className="muted">
                        {rangeLabel(book, membership)}
                      </span>
                    </button>
                  ))}
              </div>

              {orgSetInfo && (
                <div className="network-inspector-section">
                  <div className="network-inspector-label">集合关系</div>
                  <div className="net-set-relations">
                    {orgSetInfo.contains.length > 0 && (
                      <div>
                        完全包含：{orgSetInfo.contains.map((o) => o.name).join('、')}
                      </div>
                    )}
                    {orgSetInfo.containedBy.length > 0 && (
                      <div>
                        被包含于：
                        {orgSetInfo.containedBy.map((o) => o.name).join('、')}
                      </div>
                    )}
                    {orgSetInfo.equal.length > 0 && (
                      <div>
                        成员集相同：
                        {orgSetInfo.equal.map((o) => o.name).join('、')}
                      </div>
                    )}
                    {orgSetInfo.overlaps.length > 0 && (
                      <div>
                        相交：
                        {orgSetInfo.overlaps
                          .map((item) => `${item.organization.name}（${item.shared} 人）`)
                          .join('、')}
                      </div>
                    )}
                  </div>
                </div>
              )}

              <form
                className="net-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  const data = new FormData(event.currentTarget)
                  addMembership({
                    characterId: String(data.get('characterId') ?? ''),
                    organizationId: selectedOrg.id,
                    role: String(data.get('role') ?? ''),
                    fromVolumeId: String(data.get('from') ?? period.id),
                    toVolumeId: data.get('to')
                      ? String(data.get('to'))
                      : undefined,
                    note: '',
                  })
                  event.currentTarget.reset()
                }}
              >
                <div className="network-inspector-label">添加成员</div>
                <div className="net-form-row">
                  <label className="net-field">
                    <span>人物</span>
                    <select className="input small-input" name="characterId">
                      {book.characters.map((character) => (
                        <option key={character.id} value={character.id}>
                          {character.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="net-field">
                    <span>角色</span>
                    <input className="input small-input" name="role" />
                  </label>
                </div>
                <div className="net-form-row">
                  <VolumeSelect
                    book={book}
                    name="from"
                    defaultVolumeId={period.id}
                    label="起始卷"
                  />
                  <VolumeSelect
                    book={book}
                    name="to"
                    defaultVolumeId=""
                    allowEmpty
                    label="结束卷"
                  />
                </div>
                <button type="submit" className="btn small">
                  添加成员
                </button>
              </form>

              <form
                className="net-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  const data = new FormData(event.currentTarget)
                  bulkAddOrganizationMembers(
                    selectedOrg.id,
                    String(data.get('targetOrg') ?? ''),
                    String(data.get('from') ?? period.id),
                    data.get('to') ? String(data.get('to')) : undefined,
                  )
                  event.currentTarget.reset()
                }}
              >
                <div className="network-inspector-label">成员批量加入</div>
                <div className="net-form-row">
                  <label className="net-field">
                    <span>目标组织</span>
                    <select className="input small-input" name="targetOrg">
                      {book.organizations
                        .filter((org) => org.id !== selectedOrg.id)
                        .map((organization) => (
                          <option key={organization.id} value={organization.id}>
                            {organization.name}
                          </option>
                        ))}
                    </select>
                  </label>
                </div>
                <div className="net-form-row">
                  <VolumeSelect
                    book={book}
                    name="from"
                    defaultVolumeId={period.id}
                    label="起始卷"
                  />
                  <VolumeSelect
                    book={book}
                    name="to"
                    defaultVolumeId=""
                    allowEmpty
                    label="结束卷"
                  />
                </div>
                <button type="submit" className="btn small">
                  把当前成员加入目标组织
                </button>
              </form>

              <button
                type="button"
                className="btn small danger"
                onClick={async () => {
                  const ok = await confirmDialog({
                    title: '删除组织',
                    message:
                      '删除这个组织及其全部归属记录？人物与关系不会删除。',
                    confirmText: '删除组织',
                    danger: true,
                  })
                  if (ok) {
                    removeOrganization(selectedOrg.id)
                    setSelected(null)
                  }
                }}
              >
                删除组织
              </button>
            </>
          )}

          {selectedMembership && (
            <>
              <div className="network-inspector-title">组织归属</div>
              <div className="network-inspector-sub">
                {characterName(book, selectedMembership.characterId)} →{' '}
                {organizationName(book, selectedMembership.organizationId)}
              </div>
              <label className="net-field">
                <span>角色</span>
                <input
                  className="input"
                  value={selectedMembership.role}
                  onChange={(event) =>
                    updateMembership(selectedMembership.id, {
                      role: event.target.value,
                    })
                  }
                />
              </label>
              <div className="net-form-row">
                <label className="net-field">
                  <span>起始卷</span>
                  <select
                    className="input small-input"
                    value={selectedMembership.fromVolumeId}
                    onChange={(event) =>
                      updateMembership(selectedMembership.id, {
                        fromVolumeId: event.target.value,
                      })
                    }
                  >
                    {book.volumes.map((volume, index) => (
                      <option key={volume.id} value={volume.id}>
                        第{index + 1}卷
                      </option>
                    ))}
                  </select>
                </label>
                <label className="net-field">
                  <span>结束卷</span>
                  <select
                    className="input small-input"
                    value={selectedMembership.toVolumeId ?? ''}
                    onChange={(event) =>
                      updateMembership(selectedMembership.id, {
                        toVolumeId: event.target.value || undefined,
                      })
                    }
                  >
                    <option value="">持续</option>
                    {book.volumes.map((volume, index) => (
                      <option key={volume.id} value={volume.id}>
                        第{index + 1}卷
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {isActiveAt(book, selectedMembership, period.id) && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() =>
                    updateMembership(selectedMembership.id, {
                      toVolumeId: period.id,
                    })
                  }
                >
                  结束于本卷
                </button>
              )}
              <button
                type="button"
                className="btn small danger"
                onClick={() => {
                  removeMembership(selectedMembership.id)
                  setSelected(null)
                }}
              >
                删除归属
              </button>
            </>
          )}

          {selectedRelation && (
            <>
              <div className="network-inspector-title">人物关系</div>
              <div className="network-inspector-sub">
                {characterName(book, selectedRelation.fromCharacterId)} →{' '}
                {characterName(book, selectedRelation.toCharacterId)}
              </div>
              <div className="net-form-row">
                <label className="net-field">
                  <span>类型</span>
                  <select
                    className="input small-input"
                    value={selectedRelation.kind}
                    onChange={(event) =>
                      updateCharacterRelation(selectedRelation.id, {
                        kind: event.target.value as RelationKind,
                      })
                    }
                  >
                    {Object.entries(RELATION_LABELS).map(([kind, label]) => (
                      <option key={kind} value={kind}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="net-field">
                  <span>方向</span>
                  <select
                    className="input small-input"
                    value={selectedRelation.direction}
                    onChange={(event) =>
                      updateCharacterRelation(selectedRelation.id, {
                        direction: event.target.value as RelationDirection,
                      })
                    }
                  >
                    <option value="one-way">单向</option>
                    <option value="two-way">双向</option>
                  </select>
                </label>
              </div>
              <div className="net-form-row">
                <label className="net-field">
                  <span>起始卷</span>
                  <select
                    className="input small-input"
                    value={selectedRelation.fromVolumeId}
                    onChange={(event) =>
                      updateCharacterRelation(selectedRelation.id, {
                        fromVolumeId: event.target.value,
                      })
                    }
                  >
                    {book.volumes.map((volume, index) => (
                      <option key={volume.id} value={volume.id}>
                        第{index + 1}卷
                      </option>
                    ))}
                  </select>
                </label>
                <label className="net-field">
                  <span>结束卷</span>
                  <select
                    className="input small-input"
                    value={selectedRelation.toVolumeId ?? ''}
                    onChange={(event) =>
                      updateCharacterRelation(selectedRelation.id, {
                        toVolumeId: event.target.value || undefined,
                      })
                    }
                  >
                    <option value="">持续</option>
                    {book.volumes.map((volume, index) => (
                      <option key={volume.id} value={volume.id}>
                        第{index + 1}卷
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="net-field">
                <span>备注</span>
                <textarea
                  className="input"
                  rows={2}
                  value={selectedRelation.note}
                  onChange={(event) =>
                    updateCharacterRelation(selectedRelation.id, {
                      note: event.target.value,
                    })
                  }
                />
              </label>
              {isActiveAt(book, selectedRelation, period.id) && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() =>
                    updateCharacterRelation(selectedRelation.id, {
                      toVolumeId: period.id,
                    })
                  }
                >
                  结束于本卷
                </button>
              )}
              <button
                type="button"
                className="btn small danger"
                onClick={() => {
                  removeCharacterRelation(selectedRelation.id)
                  setSelected(null)
                }}
              >
                删除关系
              </button>
            </>
          )}
        </aside>
      </div>
    </div>
  )
}