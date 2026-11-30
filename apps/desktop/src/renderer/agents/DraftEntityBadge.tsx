/** Agent 与团队模板共用的状态胶囊和编辑器键盘快捷键（保存 / Esc 返回）。 */
import { useEffect, useRef } from 'react'
import { Badge, type BadgeTone } from '../ui/index.js'
import type { DraftEntityStatus } from './model.js'

const STATUS_TONE: Record<DraftEntityStatus, BadgeTone> = {
  published: 'ok',
  draft: 'warn',
  dirty: 'accent',
  archived: 'neutral',
}

export function DraftStatusBadge({
  status,
  label,
}: {
  readonly status: DraftEntityStatus
  readonly label: string
}) {
  return (
    <Badge tone={STATUS_TONE[status]} shape="pill" size="md">
      {label}
    </Badge>
  )
}

/** 编辑器共用的 Cmd/Ctrl+S 保存与 Esc 返回（Esc 走捕获阶段，打开弹窗/菜单时不拦截）。 */
export function useDraftEditorShortcuts({
  onSave,
  onBack,
}: {
  readonly onSave: () => void | Promise<unknown>
  readonly onBack: () => void
}) {
  const actions = useRef({ onSave, onBack })
  actions.current = { onSave, onBack }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      void actions.current.onSave()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (
        document.querySelector(
          '[role="dialog"]:not([aria-hidden="true"]), [role="menu"], [role="listbox"]',
        )
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      actions.current.onBack()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
}
