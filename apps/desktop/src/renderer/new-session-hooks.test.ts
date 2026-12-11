// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { DragEvent, KeyboardEvent } from 'react'
import { newSessionDropHandlers, newSessionKeyDown } from './new-session-hooks.js'

vi.mock('./file-drag.js', () => ({
  FILE_DRAG_TYPE: 'application/x-cairn-file',
  draggedFile: vi.fn(),
  externalDroppedFiles: vi.fn(),
  pastedFilePaths: vi.fn(),
}))
vi.mock('./composer-attachments.js', () => ({
  pastedAttachmentFiles: vi.fn(),
}))

const { draggedFile, externalDroppedFiles, pastedFilePaths } = await import('./file-drag.js')
const { pastedAttachmentFiles } = await import('./composer-attachments.js')

const dragEvent = (types: readonly string[], over: Record<string, unknown> = {}) =>
  ({
    dataTransfer: { types, dropEffect: '', files: [] },
    preventDefault: vi.fn(),
    ...over,
  }) as unknown as DragEvent<HTMLDivElement>

const dropOptions = () => ({
  busy: false,
  setDragging: vi.fn(),
  insertReference: vi.fn(),
  insertExternalFiles: vi.fn(),
  addAttachments: vi.fn(),
})

describe('new session drop handlers', () => {
  it('ignores drags while busy or without files', () => {
    const busy = newSessionDropHandlers({ ...dropOptions(), busy: true })
    const event = dragEvent(['Files'])
    busy.onDragOver(event)
    expect(event.preventDefault).not.toHaveBeenCalled()

    const handlers = newSessionDropHandlers(dropOptions())
    const other = dragEvent(['text/plain'])
    handlers.onDragOver(other)
    expect(other.preventDefault).not.toHaveBeenCalled()
    const files = dragEvent(['Files'])
    handlers.onDragOver(files)
    expect(files.preventDefault).toHaveBeenCalled()
  })

  it('tracks drag leave only outside the box', () => {
    const options = dropOptions()
    const handlers = newSessionDropHandlers(options)
    handlers.onDragLeave({
      currentTarget: { contains: () => true },
      relatedTarget: null,
    } as unknown as DragEvent<HTMLDivElement>)
    expect(options.setDragging).not.toHaveBeenCalled()
    handlers.onDragLeave({
      currentTarget: { contains: () => false },
      relatedTarget: null,
    } as unknown as DragEvent<HTMLDivElement>)
    expect(options.setDragging).toHaveBeenCalledWith(false)
  })

  it('inserts internal references, external paths or attachments', () => {
    const options = dropOptions()
    const handlers = newSessionDropHandlers(options)
    vi.mocked(draggedFile).mockReturnValueOnce({ path: '/p/a.ts', kind: 'file' } as never)
    const internal = dragEvent(['Files'])
    handlers.onDrop(internal)
    expect(options.insertReference).toHaveBeenCalledWith('/p/a.ts', 'file')

    vi.mocked(draggedFile).mockReturnValueOnce(undefined)
    const plain = dragEvent(['text/plain'])
    handlers.onDrop(plain)
    expect(plain.preventDefault).not.toHaveBeenCalled()

    vi.mocked(draggedFile).mockReturnValueOnce(undefined)
    vi.mocked(externalDroppedFiles).mockReturnValueOnce([{ path: '/x' }] as never)
    const external = dragEvent(['Files'])
    handlers.onDrop(external)
    expect(options.insertExternalFiles).toHaveBeenCalled()

    vi.mocked(draggedFile).mockReturnValueOnce(undefined)
    vi.mocked(externalDroppedFiles).mockReturnValueOnce([])
    const attachment = dragEvent(['Files'])
    handlers.onDrop(attachment)
    expect(options.addAttachments).toHaveBeenCalled()
  })

  it('handles pasted paths and attachments', () => {
    const options = dropOptions()
    const handlers = newSessionDropHandlers(options)
    vi.mocked(pastedFilePaths).mockReturnValueOnce([{ path: '/x' }] as never)
    const paths = { clipboardData: { files: [] }, preventDefault: vi.fn() }
    handlers.onPaste(paths as unknown as never)
    expect(options.insertExternalFiles).toHaveBeenCalled()
    expect(paths.preventDefault).toHaveBeenCalled()

    vi.mocked(pastedFilePaths).mockReturnValueOnce([])
    vi.mocked(pastedAttachmentFiles).mockReturnValueOnce([])
    const none = { clipboardData: { files: [] }, preventDefault: vi.fn() }
    handlers.onPaste(none as unknown as never)
    expect(none.preventDefault).not.toHaveBeenCalled()

    vi.mocked(pastedFilePaths).mockReturnValueOnce([])
    vi.mocked(pastedAttachmentFiles).mockReturnValueOnce([new File(['x'], 'a.txt')] as never)
    const attached = { clipboardData: { files: [] }, preventDefault: vi.fn() }
    handlers.onPaste(attached as unknown as never)
    expect(options.addAttachments).toHaveBeenCalled()
  })
})

const keyEvent = (key: string, over: Record<string, unknown> = {}) =>
  ({
    key,
    shiftKey: false,
    nativeEvent: { isComposing: false },
    preventDefault: vi.fn(),
    ...over,
  }) as unknown as KeyboardEvent<HTMLTextAreaElement>

const command = {
  name: 'plan',
  description: '',
  args: 'none',
  source: 'builtin',
} as unknown as Parameters<typeof newSessionKeyDown>[0]['filteredCommands'][number]

const keyOptions = (over: Record<string, unknown> = {}) => ({
  mention: { onKeyDown: vi.fn(() => false) },
  commandPanelOpen: false,
  filteredCommands: [],
  activeCommandIndex: 0,
  setCommandIndex: vi.fn(),
  setText: vi.fn(),
  text: 'hello',
  setDismissedDraft: vi.fn(),
  runCommand: vi.fn(),
  send: vi.fn(),
  ...over,
})

describe('new session key down', () => {
  it('ignores composition, handled mentions and missing commands', () => {
    newSessionKeyDown(keyOptions())(keyEvent('Enter', { nativeEvent: { isComposing: true } }))
    const options = keyOptions({ mention: { onKeyDown: vi.fn(() => true) } })
    newSessionKeyDown(options)(keyEvent('Enter'))
    expect(options.send).not.toHaveBeenCalled()

    const empty = keyOptions({ commandPanelOpen: true })
    newSessionKeyDown(empty)(keyEvent('ArrowDown'))
    expect(empty.setCommandIndex).not.toHaveBeenCalled()

    const tab = keyOptions({ commandPanelOpen: true, filteredCommands: [] })
    newSessionKeyDown(tab)(keyEvent('Tab'))
    expect(tab.setText).not.toHaveBeenCalled()
  })

  it('moves the command highlight and completes with tab', () => {
    const options = keyOptions({ commandPanelOpen: true, filteredCommands: [command] })
    const handler = newSessionKeyDown(options)
    handler(keyEvent('ArrowDown'))
    expect(options.setCommandIndex).toHaveBeenCalled()
    handler(keyEvent('Tab'))
    expect(options.setText).toHaveBeenCalledWith('/plan')
    handler(keyEvent('Escape'))
    expect(options.setDismissedDraft).toHaveBeenCalledWith('hello')
    handler(keyEvent('Enter'))
    expect(options.runCommand).toHaveBeenCalledWith(command)
  })

  it('sends on plain enter and ignores shift-enter', () => {
    const options = keyOptions()
    const handler = newSessionKeyDown(options)
    handler(keyEvent('Enter', { shiftKey: true }))
    expect(options.send).not.toHaveBeenCalled()
    handler(keyEvent('a'))
    expect(options.send).not.toHaveBeenCalled()
    handler(keyEvent('Enter'))
    expect(options.send).toHaveBeenCalled()
  })
})
