import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
let open = false

function emit(): void {
  for (const listener of listeners) listener()
}

export function openAiSettings(): void {
  if (open) return
  open = true
  emit()
}

export function closeAiSettings(): void {
  if (!open) return
  open = false
  emit()
}

export function useAiSettingsOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => open,
    () => open,
  )
}