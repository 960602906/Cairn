/**
 * 模态容器的焦点管理（浮层工作台与窄屏侧栏抽屉共用）：打开时把焦点收进容器，Tab 在容器内循环，
 * 关闭后还给原控件；Esc 由调用方提供关闭回调。内层已有菜单 / 列表 / 对话框时让给它们处理。
 */
import { useEffect, useRef, type RefObject } from 'react'

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const INNER_OVERLAY_SELECTOR =
  '[role="menu"], [role="listbox"], [role="dialog"]:not([data-modal-focus-root]):not([aria-hidden="true"])'

/** 容器内可聚焦的元素（跳过 tabIndex < 0 与 aria-hidden 的节点）。 */
export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (element) => element.tabIndex >= 0 && element.getAttribute('aria-hidden') !== 'true',
  )
}

export interface ModalFocusOptions {
  /** 打开后聚焦到哪里：`first` 第一个可聚焦元素（默认），`container` 容器本身（需 tabIndex=-1）。 */
  readonly initialFocus?: 'first' | 'container'
  /** 按下 Esc 时调用；正在输入框里或内层浮层打开时不触发。 */
  readonly onEscape?: (() => void) | undefined
}

/**
 * 模态焦点循环：只在 `active` 为真且容器存在时生效。窗口级监听让「焦点意外落到弹窗外」时
 * 也能用 Tab 拉回容器内，并让 `fireEvent.keyDown(window)` 这类派发同样生效。
 */
export function useModalFocus(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
  options: ModalFocusOptions = {},
): void {
  const escapeRef = useRef(options.onEscape)
  escapeRef.current = options.onEscape
  const initialFocus = options.initialFocus ?? 'first'

  useEffect(() => {
    if (!active) return
    const panel = containerRef.current
    if (!panel) return
    const previous =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    if (initialFocus === 'container') {
      panel.focus()
    } else {
      const [first] = focusableWithin(panel)
      ;(first ?? panel).focus()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        const onEscape = escapeRef.current
        if (onEscape === undefined || event.defaultPrevented) return
        const target = event.target
        if (
          target instanceof HTMLElement &&
          target.closest('input, textarea, select, [contenteditable="true"]') !== null
        )
          return
        if (document.querySelector(INNER_OVERLAY_SELECTOR) !== null) return
        event.preventDefault()
        onEscape()
        return
      }
      if (event.key !== 'Tab') return
      if (document.querySelector(INNER_OVERLAY_SELECTOR) !== null) return
      const items = focusableWithin(panel)
      if (items.length === 0) {
        event.preventDefault()
        return
      }
      const index = items.indexOf(document.activeElement as HTMLElement)
      const next = event.shiftKey
        ? index <= 0
          ? items.length - 1
          : index - 1
        : index === items.length - 1
          ? 0
          : index + 1
      event.preventDefault()
      items[next]?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (previous?.isConnected) previous.focus()
    }
  }, [active, containerRef, initialFocus])
}
