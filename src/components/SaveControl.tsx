import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store/useStore'
import { ProjectSaveControl } from './ProjectSaveControl'
import {
  chooseSaveFile,
  disconnectSaveFile,
  downloadJson,
  requestSavePermission,
  saveNow,
  useFileSaveSnapshot,
  type FileSaveSnapshot,
} from '../lib/libraryFile'

function statusText(snapshot: FileSaveSnapshot): string {
  switch (snapshot.status) {
    case 'unsupported':
      return '仅下载'
    case 'unbound':
      return '未绑定'
    case 'ready':
      return '已连接'
    case 'dirty':
      return '待保存'
    case 'saving':
      return '保存中…'
    case 'saved':
      return snapshot.lastSavedAt
        ? `已保存 ${new Date(snapshot.lastSavedAt).toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
          })}`
        : '已保存'
    case 'needs-permission':
      return '需授权'
    case 'error':
      return '保存失败'
  }
}

export function SaveControl() {
  const snapshot = useFileSaveSnapshot()
  const source = useStore((state) => state.source)
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  if (source === 'sqlite-preview') {
    return <ProjectSaveControl />
  }

  if (source === 'sqlite-readonly') {
    return (
      <span
        className="save-status save-status-readonly"
        data-source="sqlite-readonly"
        title="只读预览：修改不会写回项目，关闭后丢弃"
      >
        只读预览
      </span>
    )
  }

  const primaryLabel = !snapshot.supported
    ? '下载 JSON'
    : snapshot.fileName
      ? '保存'
      : '保存位置'

  const primary = () => {
    setOpen(false)
    if (!snapshot.supported) {
      downloadJson()
      return
    }
    if (!snapshot.fileName) {
      void chooseSaveFile()
      return
    }
    void saveNow({ interactive: true })
  }

  return (
    <div className="save-control" ref={rootRef}>
      <button
        type="button"
        className="btn small save-location-btn"
        title={
          snapshot.fileName
            ? `保存到 ${snapshot.fileName}（浏览器不显示完整路径）`
            : snapshot.supported
              ? '选择本地 JSON 保存文件'
              : '当前浏览器不支持直接写文件，改为下载 JSON'
        }
        data-save-action="primary"
        onClick={primary}
      >
        {primaryLabel}
      </button>
      <button
        type="button"
        className="btn small ghost save-menu-btn"
        aria-label="保存选项"
        aria-haspopup="menu"
        aria-expanded={open}
        data-save-action="menu"
        onClick={() => setOpen((value) => !value)}
      >
        ▾
      </button>
      <span
        className={`save-status save-status-${snapshot.status}`}
        data-save-state={snapshot.status}
        role="status"
        aria-live="polite"
        title={snapshot.error ?? snapshot.fileName ?? undefined}
      >
        {statusText(snapshot)}
      </span>

      {open && (
        <div className="save-menu" role="menu">
          <div className="save-menu-head">
            {!snapshot.supported ? (
              <>
                <strong>当前浏览器不支持写本地文件</strong>
                <span>可下载 JSON 副本；localStorage 仍会自动保存</span>
              </>
            ) : snapshot.fileName ? (
              <>
                <strong>{snapshot.fileName}</strong>
                <span>浏览器只显示文件名，不显示完整路径</span>
              </>
            ) : (
              <>
                <strong>未绑定本地文件</strong>
                <span>选择一个 JSON 文件，之后会自动覆盖保存</span>
              </>
            )}
          </div>

          {snapshot.supported && (
            <button
              type="button"
              role="menuitem"
              data-save-action="change-location"
              onClick={() => {
                setOpen(false)
                void chooseSaveFile()
              }}
            >
              {snapshot.fileName ? '更换保存文件…' : '选择保存文件…'}
            </button>
          )}
          {snapshot.supported && snapshot.fileName && (
            <button
              type="button"
              role="menuitem"
              data-save-action="save-now"
              disabled={snapshot.status === 'saving'}
              onClick={() => {
                setOpen(false)
                void saveNow({ interactive: true })
              }}
            >
              立即保存
            </button>
          )}
          {snapshot.supported && snapshot.status === 'needs-permission' && (
            <button
              type="button"
              role="menuitem"
              data-save-action="reauthorize"
              onClick={() => {
                setOpen(false)
                void requestSavePermission()
              }}
            >
              重新授权
            </button>
          )}
          {snapshot.supported && snapshot.fileName && (
            <button
              type="button"
              role="menuitem"
              data-save-action="disconnect"
              onClick={() => {
                setOpen(false)
                void disconnectSaveFile()
              }}
            >
              断开保存文件
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            data-save-action="download"
            onClick={() => {
              setOpen(false)
              downloadJson()
            }}
          >
            下载 JSON 副本
          </button>
          <div className="save-menu-hint">
            {snapshot.supported
              ? '每 10 分钟自动保存；工作台内 Ctrl/Cmd+S 立即保存'
              : '本地文件路径仅支持 Chrome/Edge 等 Chromium 浏览器'}
          </div>
        </div>
      )}
    </div>
  )
}