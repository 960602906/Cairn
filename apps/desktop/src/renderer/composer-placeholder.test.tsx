// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { createI18n, type Locale } from '@cairn/i18n'
import { composerInterruptShortcut, useComposerPlaceholder } from './composer-placeholder.js'
import { isMacPlatform } from './layout/shortcuts.js'

function renderPlaceholder(state: Parameters<typeof useComposerPlaceholder>[0], locale: Locale) {
  return renderHook(() => useComposerPlaceholder(state), {
    wrapper: ({ children }) => (
      <I18nextProvider i18n={createI18n(locale)}>{children}</I18nextProvider>
    ),
  }).result.current
}

describe('composer placeholder', () => {
  it('uses the platform shortcut in the hint', () => {
    expect(composerInterruptShortcut('MacIntel')).toBe('⌘Enter')
    expect(composerInterruptShortcut('Win32')).toBe('Ctrl+Enter')
    expect(composerInterruptShortcut()).toBe(isMacPlatform() ? '⌘Enter' : 'Ctrl+Enter')
  })

  it('shows the interrupt hint only while running', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      expect(renderPlaceholder('running', locale)).toMatch(
        isMacPlatform() ? /⌘Enter/ : /Ctrl\+Enter/,
      )
      expect(renderPlaceholder('normal', locale)).not.toMatch(/Enter 中断|Enter to stop/)
      expect(renderPlaceholder('plan', locale)).not.toMatch(/Enter 中断|Enter to stop/)
      expect(renderPlaceholder('goal', locale)).not.toMatch(/Enter 中断|Enter to stop/)
    }
  })
})
