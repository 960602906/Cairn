import { describe, expect, it, vi } from 'vitest'
import type { KeyboardEvent } from 'react'
import type { AvailableComposerCommand } from './composer-shared.js'
import { composerKeyDown, type ComposerKeyDownOptions } from './composer-hooks.js'

const modelCommand: AvailableComposerCommand = {
  id: 'model',
  name: 'model',
  description: '切换模型',
  args: 'none',
  kind: 'command',
}

function options(overrides: Partial<ComposerKeyDownOptions> = {}): ComposerKeyDownOptions {
  return {
    mention: { open: false, onKeyDown: vi.fn(() => false) },
    commandPanelOpen: false,
    filteredCommands: [],
    activeCommandIndex: 0,
    setCommandIndex: vi.fn(),
    setText: vi.fn(),
    setDismissedDraft: vi.fn(),
    runCommand: vi.fn(),
    send: vi.fn(),
    suggestion: '继续修复登录',
    acceptSuggestion: vi.fn(),
    textarea: { current: null },
    text: '',
    promptHistory: { current: [] },
    historyIndex: { current: -1 },
    draftBeforeHistory: { current: '' },
    ...overrides,
  }
}

function key(
  keyName: string,
  modifiers: {
    readonly composing?: boolean
    readonly shiftKey?: boolean
    readonly altKey?: boolean
    readonly metaKey?: boolean
    readonly ctrlKey?: boolean
  } = {},
): KeyboardEvent<HTMLTextAreaElement> {
  return {
    key: keyName,
    nativeEvent: { isComposing: modifiers.composing === true },
    shiftKey: modifiers.shiftKey === true,
    altKey: modifiers.altKey === true,
    metaKey: modifiers.metaKey === true,
    ctrlKey: modifiers.ctrlKey === true,
    preventDefault: vi.fn(),
  } as unknown as KeyboardEvent<HTMLTextAreaElement>
}

describe('composerKeyDown prompt suggestions', () => {
  it('accepts the suggestion on Tab or ArrowRight when the input is empty', () => {
    for (const keyName of ['Tab', 'ArrowRight']) {
      const opts = options()
      const event = key(keyName)
      composerKeyDown(opts)(event)
      expect(opts.acceptSuggestion, keyName).toHaveBeenCalledOnce()
      expect(event.preventDefault, keyName).toHaveBeenCalled()
      expect(opts.send, keyName).not.toHaveBeenCalled()
    }
  })

  it('keeps Shift+Tab and modified arrow keys for normal editing and focus navigation', () => {
    const shiftTab = key('Tab', { shiftKey: true })
    const shiftRight = key('ArrowRight', { shiftKey: true })
    const altRight = key('ArrowRight', { altKey: true })
    const ctrlRight = key('ArrowRight', { ctrlKey: true })
    for (const event of [shiftTab, shiftRight, altRight, ctrlRight]) {
      const opts = options()
      composerKeyDown(opts)(event)
      expect(opts.acceptSuggestion).not.toHaveBeenCalled()
      expect(event.preventDefault).not.toHaveBeenCalled()
    }
  })

  it('lets the slash command panel handle Tab before the suggestion', () => {
    const opts = options({
      commandPanelOpen: true,
      filteredCommands: [modelCommand],
      activeCommandIndex: 0,
      text: '/mo',
    })
    const event = key('Tab')
    composerKeyDown(opts)(event)
    expect(opts.setText).toHaveBeenCalledWith('/model')
    expect(opts.acceptSuggestion).not.toHaveBeenCalled()
    expect(event.preventDefault).toHaveBeenCalled()
  })

  it('lets the mention menu handle keys before the suggestion', () => {
    const mentionKeyDown = vi.fn(() => true)
    const handled = options({
      mention: { open: true, onKeyDown: mentionKeyDown },
      text: '@',
    })
    composerKeyDown(handled)(key('Tab'))
    expect(mentionKeyDown).toHaveBeenCalledOnce()
    expect(handled.acceptSuggestion).not.toHaveBeenCalled()

    const notHandled = options({
      mention: { open: true, onKeyDown: vi.fn(() => false) },
      text: '@',
    })
    composerKeyDown(notHandled)(key('ArrowRight'))
    expect(notHandled.acceptSuggestion).not.toHaveBeenCalled()
  })

  it('ignores Tab, ArrowRight and Enter while the IME is composing', () => {
    for (const keyName of ['Tab', 'ArrowRight', 'Enter']) {
      const opts = options()
      const event = key(keyName, { composing: true })
      composerKeyDown(opts)(event)
      expect(opts.acceptSuggestion, keyName).not.toHaveBeenCalled()
      expect(opts.send, keyName).not.toHaveBeenCalled()
      expect(event.preventDefault, keyName).not.toHaveBeenCalled()
    }
  })

  it('does not fill the suggestion on Enter and does not accept when text exists', () => {
    const enter = options()
    composerKeyDown(enter)(key('Enter'))
    expect(enter.acceptSuggestion).not.toHaveBeenCalled()
    expect(enter.send).toHaveBeenCalledOnce()

    const typed = options({ text: '已有内容' })
    composerKeyDown(typed)(key('Tab'))
    expect(typed.acceptSuggestion).not.toHaveBeenCalled()
    expect(typed.setText).not.toHaveBeenCalled()
  })

  it('leaves Tab alone when there is no suggestion', () => {
    const opts = options({ suggestion: null })
    const event = key('Tab')
    composerKeyDown(opts)(event)
    expect(opts.acceptSuggestion).not.toHaveBeenCalled()
    expect(event.preventDefault).not.toHaveBeenCalled()
  })

  it('sends with interrupt on Cmd+Enter or Ctrl+Enter and keeps plain Enter as steer', () => {
    for (const modifiers of [{ metaKey: true }, { ctrlKey: true }]) {
      const opts = options()
      const event = key('Enter', modifiers)
      composerKeyDown(opts)(event)
      expect(event.preventDefault).toHaveBeenCalled()
      expect(opts.send).toHaveBeenCalledWith('interrupt')
    }
    const plain = options()
    composerKeyDown(plain)(key('Enter'))
    expect(plain.send).toHaveBeenCalledWith(undefined)
  })
})
