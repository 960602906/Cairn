// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import type { Settings, SettingsPatch } from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { createSessionStore } from '../session-store.js'
import { SessionStoreProvider } from '../store-context.js'
import { ThemeSection } from './ThemeSection.js'

afterEach(cleanup)

function setup(initialTheme: Settings['theme'] = 'system') {
  let settings: Settings = { locale: 'zh-CN', providers: [], theme: initialTheme }
  const updates: SettingsPatch[] = []
  const request = vi.fn(async (method: string, params: unknown) => {
    if (method === 'settings.get') return settings
    if (method === 'settings.update') {
      const patch = params as SettingsPatch
      updates.push(patch)
      settings = { ...settings, ...patch } as Settings
      return settings
    }
    return {}
  })
  const store = createSessionStore({
    ready: async () => undefined,
    request: request as MainApi['request'],
    on: () => () => undefined,
  })
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={store}>
        <ThemeSection />
      </SessionStoreProvider>
    </I18nextProvider>,
  )
  return { store, updates }
}

describe('ThemeSection', () => {
  it('switches between system, base and Prism themes', async () => {
    const { updates } = setup('system')
    expect(screen.getAllByRole('radio')).toHaveLength(9)
    for (const [label, theme] of [
      ['跟随系统', 'system'],
      ['浅色', 'light'],
      ['深色', 'dark'],
      ['Prism 冷调自适应', 'prism-crystal-obsidian'],
      ['Prism 暖调自适应', 'prism-alabaster-charcoal'],
      ['冷黑曜石', 'prism-obsidian-dark'],
      ['暖炭黑', 'prism-warm-charcoal'],
      ['冷雾白', 'prism-daylight-crystal'],
      ['暖宣纸', 'prism-warm-alabaster'],
    ] as const) {
      fireEvent.click(screen.getByRole('radio', { name: new RegExp(`^${label}`) }))
      await waitFor(() => expect(updates.at(-1)).toEqual({ theme }))
    }
  })

  it('marks the current built-in theme', async () => {
    setup('prism-warm-alabaster')
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /^暖宣纸/ }).getAttribute('aria-checked')).toBe(
        'true',
      ),
    )
    expect(screen.getByRole('radio', { name: /^浅色/ }).getAttribute('aria-checked')).toBe('false')
  })
})
