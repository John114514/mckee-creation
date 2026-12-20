import { useSyncExternalStore } from 'react'

export type DialogKind = 'confirm' | 'prompt'

export interface DialogRequest {
  id: number
  kind: DialogKind
  title: string
  message: string
  confirmText: string
  cancelText: string
  danger: boolean
  defaultValue?: string
  placeholder?: string
}

export interface ConfirmOptions {
  title?: string
  message: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}

export interface PromptOptions {
  title?: string
  message: string
  defaultValue?: string
  placeholder?: string
  confirmText?: string
  cancelText?: string
}

type DialogResult = boolean | string | null
type PendingDialog = DialogRequest & { resolve: (result: DialogResult) => void }

let current: PendingDialog | null = null
let nextId = 1
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

function openDialog(
  request: Omit<DialogRequest, 'id' | 'confirmText' | 'cancelText' | 'danger'> &
    Partial<Pick<DialogRequest, 'confirmText' | 'cancelText' | 'danger'>>,
): Promise<DialogResult> {
  if (current) {
    current.resolve(current.kind === 'prompt' ? null : false)
    current = null
  }
  const id = nextId++
  return new Promise<DialogResult>((resolve) => {
    current = {
      id,
      kind: request.kind,
      title: request.title,
      message: request.message,
      confirmText:
        request.confirmText ?? (request.kind === 'prompt' ? '确定' : '确认'),
      cancelText: request.cancelText ?? '取消',
      danger: request.danger ?? false,
      defaultValue: request.defaultValue,
      placeholder: request.placeholder,
      resolve,
    }
    notify()
  })
}

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return openDialog({
    kind: 'confirm',
    title: options.title ?? '请确认',
    message: options.message,
    confirmText: options.confirmText,
    cancelText: options.cancelText,
    danger: options.danger,
  }).then((result) => result === true)
}

export function promptDialog(options: PromptOptions): Promise<string | null> {
  return openDialog({
    kind: 'prompt',
    title: options.title ?? '请输入',
    message: options.message,
    confirmText: options.confirmText,
    cancelText: options.cancelText,
    danger: false,
    defaultValue: options.defaultValue,
    placeholder: options.placeholder,
  }).then((result) => (typeof result === 'string' ? result : null))
}

export function resolveDialog(result: DialogResult): void {
  if (!current) return
  const pending = current
  current = null
  pending.resolve(result)
  notify()
}

export function getDialogRequest(): DialogRequest | null {
  return current
}

export function subscribeDialog(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useDialogRequest(): DialogRequest | null {
  return useSyncExternalStore(
    subscribeDialog,
    getDialogRequest,
    getDialogRequest,
  )
}