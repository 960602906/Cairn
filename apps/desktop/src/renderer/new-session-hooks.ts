/** 新对话页的拖入 / 粘贴处理（M11-06 从 NewSession.tsx 拆出）。 */
import type { ClipboardEvent, DragEvent, KeyboardEvent } from 'react'
import type { AvailableComposerCommand } from './composer-shared.js'
import {
  FILE_DRAG_TYPE,
  draggedFile,
  externalDroppedFiles,
  pastedFilePaths,
  type ExternalFile,
} from './file-drag.js'
import { pastedAttachmentFiles } from './composer-attachments.js'

export interface NewSessionDropOptions {
  readonly busy: boolean
  readonly setDragging: (dragging: boolean) => void
  readonly insertReference: (path: string, kind: 'file' | 'dir') => void
  readonly insertExternalFiles: (
    files: readonly ExternalFile[],
    fileObjects?: readonly File[],
  ) => void
  readonly addAttachments: (files: readonly File[]) => void | Promise<void>
}

/** 输入区的拖入 / 粘贴：工作空间内条目插入成 `@` 引用，其它文件存成附件。 */
export function newSessionDropHandlers({
  busy,
  setDragging,
  insertReference,
  insertExternalFiles,
  addAttachments,
}: NewSessionDropOptions) {
  return {
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      if (
        busy ||
        (!event.dataTransfer.types.includes(FILE_DRAG_TYPE) &&
          !event.dataTransfer.types.includes('Files'))
      ) {
        return
      }
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      setDragging(true)
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      setDragging(false)
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      setDragging(false)
      if (busy) return
      const internal = draggedFile(event)
      if (internal !== undefined) {
        event.preventDefault()
        insertReference(internal.path, internal.kind)
        return
      }
      // 其它拖入（如选中的文字）保持浏览器默认行为。
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      const paths = externalDroppedFiles(event, window.cairn?.filePaths?.fromFile)
      if (paths.length > 0) {
        insertExternalFiles(paths, Array.from(event.dataTransfer.files ?? []))
        return
      }
      // 没有磁盘路径的文件（浏览器拖来的图片、文档）作为附件保存。
      void addAttachments(droppedFiles(event))
    },
    onPaste: (event: ClipboardEvent<HTMLDivElement>) => {
      const files = pastedFilePaths(event, window.cairn?.filePaths?.fromFile)
      if (files.length > 0) {
        event.preventDefault()
        insertExternalFiles(files, Array.from(event.clipboardData.files ?? []))
        return
      }
      const attached = pastedAttachmentFiles(event, window.cairn?.filePaths?.fromFile)
      if (attached.length === 0) return
      event.preventDefault()
      void addAttachments(attached)
    },
  }
}

function droppedFiles(event: DragEvent<HTMLDivElement>): File[] {
  return Array.from(event.dataTransfer.files ?? [])
}

export interface NewSessionKeyDownOptions {
  readonly mention: { readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean }
  readonly commandPanelOpen: boolean
  readonly filteredCommands: readonly AvailableComposerCommand[]
  readonly activeCommandIndex: number
  readonly setCommandIndex: (update: (current: number) => number) => void
  readonly setText: (text: string) => void
  readonly text: string
  readonly setDismissedDraft: (text: string) => void
  readonly runCommand: (command: AvailableComposerCommand) => void
  readonly send: () => void
}

/** 输入框按键：输入法、@ 提及、指令面板与发送。 */
export function newSessionKeyDown({
  mention,
  commandPanelOpen,
  filteredCommands,
  activeCommandIndex,
  setCommandIndex,
  setText,
  text,
  setDismissedDraft,
  runCommand,
  send,
}: NewSessionKeyDownOptions) {
  return (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法组字时的按键（Enter、方向键等）属于候选词操作，不执行命令、也不发送。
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
          runCommand(command)
          return
        }
        // 没有匹配时按普通消息发送。
      }
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    send()
  }
}
