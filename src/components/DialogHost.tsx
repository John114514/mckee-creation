import { useEffect, useRef, useState } from 'react'
import {
  resolveDialog,
  useDialogRequest,
  type DialogRequest,
} from '../lib/dialog'

function DialogPanel({ request }: { request: DialogRequest }) {
  const [value, setValue] = useState(request.defaultValue ?? '')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const confirmRef = useRef<HTMLButtonElement | null>(null)
  const isPrompt = request.kind === 'prompt'
  const confirmDisabled = isPrompt && value.trim().length === 0

  useEffect(() => {
    setValue(request.defaultValue ?? '')
    if (isPrompt) inputRef.current?.focus()
    else confirmRef.current?.focus()
  }, [request.id, request.defaultValue, isPrompt])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        resolveDialog(isPrompt ? null : false)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        if (isPrompt) {
          if (value.trim()) resolveDialog(value)
        } else {
          resolveDialog(true)
        }
      }
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [isPrompt, value])

  const confirm = () => {
    if (isPrompt) {
      if (value.trim()) resolveDialog(value)
    } else {
      resolveDialog(true)
    }
  }

  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          resolveDialog(isPrompt ? null : false)
        }
      }}
    >
      <div
        className={`dialog-panel${request.danger ? ' dialog-danger' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`dialog-title-${request.id}`}
        aria-describedby={`dialog-message-${request.id}`}
      >
        <div className="dialog-title" id={`dialog-title-${request.id}`}>
          {request.title}
        </div>
        <div className="dialog-message" id={`dialog-message-${request.id}`}>
          {request.message}
        </div>
        {isPrompt && (
          <input
            ref={inputRef}
            className="input dialog-input"
            data-dialog-input
            value={value}
            placeholder={request.placeholder}
            onChange={(event) => setValue(event.target.value)}
          />
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="btn small ghost"
            data-dialog-action="cancel"
            onClick={() => resolveDialog(isPrompt ? null : false)}
          >
            {request.cancelText}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={`btn small${request.danger ? ' danger' : ' primary'}`}
            data-dialog-action="confirm"
            disabled={confirmDisabled}
            onClick={confirm}
          >
            {request.confirmText}
          </button>
        </div>
      </div>
    </div>
  )
}

export function DialogHost() {
  const request = useDialogRequest()
  if (!request) return null
  return <DialogPanel key={request.id} request={request} />
}