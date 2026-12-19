/**
 * 输入框光标处插入 `@` 引用（M13-02 从 Composer / NewSession 拆出，两个页面共用）。
 */
import type { RefObject } from 'react'
import { insertMention } from '../composer-shared.js'

export function insertMentionFiles(
  textarea: RefObject<HTMLTextAreaElement | null>,
  text: string,
  setText: (next: string) => void,
  files: readonly { readonly path: string; readonly kind: 'file' | 'dir' }[],
): void {
  if (files.length === 0) return
  const element = textarea.current
  let current = text
  let start = element?.selectionStart ?? current.length
  let end = element?.selectionEnd ?? start
  for (const file of files) {
    const next = insertMention(current, start, end, file.path, file.kind)
    current = next.text
    start = next.caret
    end = next.caret
  }
  setText(current)
  requestAnimationFrame(() => {
    element?.focus()
    element?.setSelectionRange(start, start)
  })
}
