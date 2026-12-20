/** 输入框按键处理（M11-06 从 Composer.tsx 拆出）。 */
import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react'
import type { AvailableComposerCommand } from './composer-shared.js'
import { COMMAND_LIST_ID } from './ComposerCommandList.js'
import { MENTION_LIST_ID } from './ComposerMentions.js'
import { isPlanModeKey } from './layout/shortcuts.js'
import type { CommandNotice } from './composer-model.js'

export interface ComposerKeyDownOptions {
  readonly mention: {
    readonly open: boolean
    readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean
  }
  readonly commandPanelOpen: boolean
  readonly filteredCommands: readonly AvailableComposerCommand[]
  readonly activeCommandIndex: number
  readonly setCommandIndex: (update: (current: number) => number) => void
  readonly setText: (text: string) => void
  readonly setDismissedDraft: (text: string | null) => void
  readonly runCommand: (command: AvailableComposerCommand) => void | Promise<void>
  readonly send: (sendMode?: 'steer' | 'interrupt') => void | Promise<void>
  /** 当前显示在空输入框里的提示建议；没有时为 null。 */
  readonly suggestion: string | null
  readonly acceptSuggestion: () => void
  readonly textarea: RefObject<HTMLTextAreaElement | null>
  readonly text: string
  readonly promptHistory: RefObject<string[]>
  readonly historyIndex: RefObject<number>
  readonly draftBeforeHistory: RefObject<string>
}

/** 指令面板、@ 提及、历史记录与回车发送。 */
export function composerKeyDown({
  mention,
  commandPanelOpen,
  filteredCommands,
  activeCommandIndex,
  setCommandIndex,
  setText,
  setDismissedDraft,
  runCommand,
  send,
  suggestion,
  acceptSuggestion,
  textarea,
  text,
  promptHistory,
  historyIndex,
  draftBeforeHistory,
}: ComposerKeyDownOptions) {
  return (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (mention.onKeyDown(event)) return
    if (commandPanelOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (filteredCommands.length === 0) return
        event.preventDefault()
        setCommandIndex((current) => {
          const base = Math.min(current, filteredCommands.length - 1)
          const next = event.key === 'ArrowDown' ? base + 1 : base - 1
          return (next + filteredCommands.length) % filteredCommands.length
        })
        return
      }
      if (event.key === 'Tab' && !event.shiftKey) {
        const command = filteredCommands[activeCommandIndex]
        if (command === undefined) return
        event.preventDefault()
        setText(command.args === 'none' ? `/${command.name}` : `/${command.name} `)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissedDraft(text)
        return
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        const command = filteredCommands[activeCommandIndex]
        if (command !== undefined) {
          event.preventDefault()
          void runCommand(command)
          return
        }
      }
    }
    if (
      suggestion !== null &&
      text === '' &&
      !mention.open &&
      !commandPanelOpen &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      (event.key === 'Tab' || event.key === 'ArrowRight')
    ) {
      event.preventDefault()
      acceptSuggestion()
      return
    }
    if (!mention.open && !commandPanelOpen) {
      if (
        event.key === 'ArrowUp' &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey
      ) {
        const isAtStart =
          textarea.current?.selectionStart === 0 && textarea.current?.selectionEnd === 0
        if (isAtStart && promptHistory.current.length > 0) {
          if (historyIndex.current === -1) {
            draftBeforeHistory.current = text
          }
          const nextIndex = Math.min(historyIndex.current + 1, promptHistory.current.length - 1)
          const item = promptHistory.current[nextIndex]
          if (item !== undefined) {
            event.preventDefault()
            historyIndex.current = nextIndex
            setText(item)
            requestAnimationFrame(() => {
              textarea.current?.setSelectionRange(item.length, item.length)
            })
            return
          }
        }
      }
      if (
        event.key === 'ArrowDown' &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        historyIndex.current >= 0
      ) {
        event.preventDefault()
        const nextIndex = historyIndex.current - 1
        historyIndex.current = nextIndex
        if (nextIndex < 0) {
          setText(draftBeforeHistory.current)
        } else {
          const item = promptHistory.current[nextIndex]
          if (item !== undefined) {
            setText(item)
            requestAnimationFrame(() => {
              textarea.current?.setSelectionRange(item.length, item.length)
            })
          }
        }
        return
      }
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    void send(event.metaKey || event.ctrlKey ? 'interrupt' : undefined)
  }
}

export interface ComposerEffectsOptions {
  readonly canStop: boolean
  readonly stop: () => void | Promise<void>
  readonly setPlanMode: (update: (on: boolean) => boolean) => void
  readonly panelQuery: string | null
  readonly setCommandIndex: (index: number) => void
  readonly setDismissedDraft: (text: string | null) => void
  readonly commandPanelOpen: boolean
  readonly root: RefObject<HTMLDivElement | null>
  readonly text: string
  readonly commandNotice: { readonly id: number } | null
  readonly setCommandNotice: (notice: null) => void
}

/** 快捷键、指令面板复位、点击外部与提示自动消失。 */
export function useComposerEffects({
  canStop,
  stop,
  setPlanMode,
  panelQuery,
  setCommandIndex,
  setDismissedDraft,
  commandPanelOpen,
  root,
  text,
  commandNotice,
  setCommandNotice,
}: ComposerEffectsOptions) {
  const stopRef = useRef(stop)
  stopRef.current = stop
  useEffect(() => {
    if (!canStop) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"]:not([aria-hidden="true"]), [role="menu"]')) return
      event.preventDefault()
      void stopRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [canStop])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isPlanModeKey(event) || event.defaultPrevented) return
      if (
        document.querySelector(
          '[role="dialog"]:not([aria-hidden="true"]), [role="menu"], ' +
            `[role="listbox"]:not(#${COMMAND_LIST_ID}):not(#${MENTION_LIST_ID})`,
        )
      )
        return
      event.preventDefault()
      setPlanMode((on) => !on)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [setPlanMode])

  useEffect(() => {
    setCommandIndex(0)
    if (panelQuery === null) setDismissedDraft(null)
  }, [panelQuery, setCommandIndex, setDismissedDraft])

  useEffect(() => {
    if (!commandPanelOpen) return
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!(event.target instanceof Node)) return
      if (root.current?.contains(event.target) === true) return
      setDismissedDraft(text)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [commandPanelOpen, root, text, setDismissedDraft])

  useEffect(() => {
    if (commandNotice === null) return
    const timer = setTimeout(() => setCommandNotice(null), 3_500)
    return () => clearTimeout(timer)
  }, [commandNotice, setCommandNotice])
}

/** 指令提示：递增 id 以便同一条提示也能重新计时。 */
export function useComposerNotice(setCommandNotice: (notice: CommandNotice | null) => void) {
  const noticeId = useRef(0)
  return (
    key: string,
    tone: CommandNotice['tone'],
    command?: string,
    params?: Readonly<Record<string, string>>,
  ) => {
    noticeId.current += 1
    setCommandNotice({
      id: noticeId.current,
      key,
      tone,
      ...(command ? { command } : {}),
      ...(params ? { params } : {}),
    })
  }
}
