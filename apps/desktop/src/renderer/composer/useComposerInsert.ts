/**
 * 输入框插入引用与外部文件（M11-06 从 Composer.tsx 拆出）：
 * 工作空间内的文件插入 `@` 引用，工作空间外的文件自动转成附件。
 */
import type { RefObject } from 'react'
import { mentionText } from '../composer-tokens.js'
import { partitionExternalFiles, type ExternalFile } from '../file-drag.js'

export interface ComposerInsertOptions {
  readonly text: string
  readonly setText: (text: string) => void
  readonly textarea: RefObject<HTMLTextAreaElement | null>
  readonly projectPath: string | undefined
  readonly showNotice: (key: string, tone: 'ok' | 'muted') => void
  readonly addAttachments: (files: readonly File[]) => void | Promise<void>
}

export function useComposerInsert({
  text,
  setText,
  textarea,
  projectPath,
  showNotice,
  addAttachments,
}: ComposerInsertOptions) {
  const insertReference = (path: string, kind: 'file' | 'dir') => {
    const element = textarea.current
    const start = element?.selectionStart ?? text.length
    const end = element?.selectionEnd ?? start
    const inserted = mentionText(path, kind)
    setText(text.slice(0, start) + inserted + text.slice(end))
    requestAnimationFrame(() => {
      const caret = start + inserted.length
      element?.focus()
      element?.setSelectionRange(caret, caret)
    })
  }

  const insertMentions = (files: readonly { path: string; kind: 'file' | 'dir' }[]) => {
    const element = textarea.current
    const start = element?.selectionStart ?? text.length
    const end = element?.selectionEnd ?? start
    const inserted = files.map((file) => mentionText(file.path, file.kind)).join('')
    setText(text.slice(0, start) + inserted + text.slice(end))
    requestAnimationFrame(() => {
      const caret = start + inserted.length
      element?.focus()
      element?.setSelectionRange(caret, caret)
    })
  }

  /** 拖入 / 粘贴：工作空间内的文件插入 `@` 引用；工作空间外的文件自动转成附件，都不能处理时提示。 */
  const insertExternalFiles = (
    files: readonly ExternalFile[],
    fileObjects: readonly File[] = [],
  ) => {
    const rootDir = projectPath
    if (rootDir === undefined || rootDir === '') {
      showNotice('input.needWorkspace', 'muted')
      return
    }
    const partition = partitionExternalFiles(
      files,
      fileObjects,
      rootDir,
      window.cairn?.windowControls?.platform,
      window.cairn?.filePaths?.fromFile,
    )
    if (partition.references.length > 0) insertMentions(partition.references)
    if (partition.attachments.length > 0) void addAttachments(partition.attachments)
    if (partition.skipped > 0) showNotice('input.outsideWorkspace', 'muted')
  }

  return { insertReference, insertExternalFiles }
}
