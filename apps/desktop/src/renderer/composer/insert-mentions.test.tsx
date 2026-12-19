// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RefObject } from 'react'
import { insertMention } from '../composer-shared.js'
import { insertMentionFiles } from './insert-mentions.js'

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 1
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('insertMentionFiles', () => {
  it('inserts at the current selection and restores the caret after the inserted text', () => {
    const element = document.createElement('textarea')
    element.value = 'hello world'
    element.setSelectionRange(11, 11)
    element.focus = vi.fn()
    element.setSelectionRange = vi.fn()
    const ref = { current: element } as RefObject<HTMLTextAreaElement | null>
    const setText = vi.fn()
    insertMentionFiles(ref, 'hello world', setText, [{ path: 'src/a.ts', kind: 'file' }])
    expect(setText).toHaveBeenCalledWith('hello world@src/a.ts ')
    expect(element.focus).toHaveBeenCalled()
    expect(element.setSelectionRange).toHaveBeenCalledWith(21, 21)
  })

  it('inserts multiple quoted references in sequence', () => {
    const element = document.createElement('textarea')
    element.value = 'see '
    element.setSelectionRange(4, 4)
    element.focus = vi.fn()
    element.setSelectionRange = vi.fn()
    const ref = { current: element } as RefObject<HTMLTextAreaElement | null>
    const setText = vi.fn()
    const files = [
      { path: 'a b.ts', kind: 'file' as const },
      { path: 'src', kind: 'dir' as const },
    ]
    insertMentionFiles(ref, 'see ', setText, files)
    let expected = 'see '
    let caret = 4
    for (const file of files) {
      const next = insertMention(expected, caret, caret, file.path, file.kind)
      expected = next.text
      caret = next.caret
    }
    expect(setText).toHaveBeenCalledWith(expected)
    expect(element.setSelectionRange).toHaveBeenCalledWith(caret, caret)
  })

  it('appends at the end when the textarea is missing and ignores empty lists', () => {
    const setText = vi.fn()
    insertMentionFiles(
      { current: null } as RefObject<HTMLTextAreaElement | null>,
      'text',
      setText,
      [{ path: 'a.ts', kind: 'file' }],
    )
    expect(setText).toHaveBeenCalledWith('text@a.ts ')
    setText.mockClear()
    insertMentionFiles(
      { current: null } as RefObject<HTMLTextAreaElement | null>,
      'text',
      setText,
      [],
    )
    expect(setText).not.toHaveBeenCalled()
  })
})
