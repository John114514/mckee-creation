import type { ReactNode } from 'react'
import type { SceneStatus } from '../types'
import { STATUS_LABELS } from '../lib/labels'

export function StatusDot({
  status,
  title,
}: {
  status: SceneStatus
  title?: string
}) {
  return (
    <span
      className={`status-dot status-${status}`}
      title={title ?? STATUS_LABELS[status]}
    />
  )
}

export function StatusPill({ status }: { status: SceneStatus }) {
  return (
    <span className={`status-pill status-pill-${status}`}>
      <StatusDot status={status} />
      {STATUS_LABELS[status]}
    </span>
  )
}

export function Tag({
  children,
  color,
  active = false,
  onClick,
  title,
}: {
  children: ReactNode
  color?: string
  active?: boolean
  onClick?: () => void
  title?: string
}) {
  const style = color
    ? {
        borderColor: active ? color : `${color}55`,
        background: active ? `${color}18` : 'transparent',
        color: active ? color : 'var(--muted)',
      }
    : undefined
  if (onClick) {
    return (
      <button
        type="button"
        className={`tag ${active ? 'tag-active' : ''}`}
        style={style}
        onClick={onClick}
        title={title}
      >
        {children}
      </button>
    )
  }
  return (
    <span className="tag" style={style} title={title}>
      {children}
    </span>
  )
}

export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string
  hint?: string
  action?: ReactNode
}) {
  return (
    <div className="empty-state">
      <div className="empty-title">{title}</div>
      {hint && <div className="empty-hint">{hint}</div>}
      {action}
    </div>
  )
}

export function ProgressBar({
  value,
  color = 'var(--accent)',
}: {
  value: number
  color?: string
}) {
  return (
    <div className="progress">
      <div
        className="progress-fill"
        style={{ width: `${Math.max(0, Math.min(100, value))}%`, background: color }}
      />
    </div>
  )
}