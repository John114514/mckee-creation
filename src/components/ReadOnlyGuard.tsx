import { useEffect } from 'react'
import { READONLY_DISABLED_SELECTOR } from '../lib/readonly'
import { useStore } from '../store/useStore'

interface PreviousState {
  disabled: boolean
  ariaDisabled: string | null
}

/**
 * 只读预览的 DOM 防线：为数据修改控件补上原生 disabled 与 aria-disabled。
 * 记录原状态，退出预览时恢复，避免误开启应用本来禁用的按钮。
 */
export function ReadOnlyGuard() {
  const source = useStore((state) => state.source)

  useEffect(() => {
    if (source !== 'sqlite-readonly') return
    const tracked = new Map<HTMLElement, PreviousState>()

    const apply = () => {
      const elements = document.querySelectorAll<HTMLElement>(
        READONLY_DISABLED_SELECTOR,
      )
      for (const element of elements) {
        if (tracked.has(element)) continue
        const control = element as HTMLElement & { disabled?: boolean }
        tracked.set(element, {
          disabled: Boolean(control.disabled),
          ariaDisabled: element.getAttribute('aria-disabled'),
        })
        if ('disabled' in element) {
          ;(element as HTMLButtonElement).disabled = true
        }
        element.setAttribute('aria-disabled', 'true')
        element.setAttribute('data-readonly-disabled', 'true')
      }
    }

    apply()
    const observer = new MutationObserver(apply)
    observer.observe(document.body, { childList: true, subtree: true })

    return () => {
      observer.disconnect()
      for (const [element, previous] of tracked) {
        if ('disabled' in element) {
          ;(element as HTMLButtonElement).disabled = previous.disabled
        }
        if (previous.ariaDisabled === null) {
          element.removeAttribute('aria-disabled')
        } else {
          element.setAttribute('aria-disabled', previous.ariaDisabled)
        }
        element.removeAttribute('data-readonly-disabled')
      }
    }
  }, [source])

  return null
}