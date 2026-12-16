/**
 * 对话页的键盘快捷键（从 `ChatPanel.tsx` 抽出，行为不变）：
 * `⌘F` 唤起对话内查找、`⌘J` 收起或展开工作台；窄屏工作台以浮层打开时 `Esc` 收起它。
 *
 * 菜单、命令面板或其它对话框打开时，按键让给它们；工作台自己的对话框不算阻塞
 * （`data-side-panel-dialog`），这样两处守卫不会再各写一套选择器。
 */
import { useEffect, type Dispatch, type SetStateAction } from 'react'
import { isFindKey, isToggleWorkbenchKey } from '../layout/shortcuts.js'

/** 是否有正在拦截键盘的浮层（不含工作台自己的对话框）。 */
export function hasBlockingOverlay(): boolean {
  return (
    document.querySelector(
      '[role="menu"], [role="listbox"], [role="dialog"]:not([data-side-panel-dialog]):not([aria-hidden="true"])',
    ) !== null
  )
}

/** 窄屏工作台以对话框浮出时，对话列是 inert 的，查找条不能在里面打开。 */
function hasWorkbenchOverlay(): boolean {
  return (
    document.querySelector('[role="dialog"][data-side-panel-dialog]:not([aria-hidden="true"])') !==
    null
  )
}

export interface ChatShortcutsOptions {
  /** 窄屏工作台是否以浮层形式打开（此时 `Esc` 收起它）。 */
  readonly overlayOpen: boolean
  /** 宽屏工作台是否常驻；用户还没手动选过时，`⌘J` 以它作为初始状态。 */
  readonly docked: boolean
  readonly setPanelPreference: Dispatch<SetStateAction<boolean | undefined>>
  readonly setFindOpen: Dispatch<SetStateAction<boolean>>
  /** 递增后查找条会把焦点放回输入框。 */
  readonly setFindToken: Dispatch<SetStateAction<number>>
}

export function useChatShortcuts({
  overlayOpen,
  docked,
  setPanelPreference,
  setFindOpen,
  setFindToken,
}: ChatShortcutsOptions): void {
  useEffect(() => {
    if (!overlayOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (hasBlockingOverlay()) return
      event.preventDefault()
      setPanelPreference(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [overlayOpen, setPanelPreference])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (hasBlockingOverlay()) return
      if (isFindKey(event)) {
        // 工作台浮层里对话列是 inert 的：此时不能打开查找条（⌘J / Esc 仍可收起浮层）。
        if (hasWorkbenchOverlay()) return
        event.preventDefault()
        setFindOpen(true)
        setFindToken((token) => token + 1)
        return
      }
      if (!isToggleWorkbenchKey(event)) return
      event.preventDefault()
      setPanelPreference((current) => !(current ?? docked))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [docked, setFindOpen, setFindToken, setPanelPreference])
}
