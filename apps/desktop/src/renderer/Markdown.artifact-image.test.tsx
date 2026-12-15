// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { Markdown } from './Markdown.js'

describe('Markdown @artifacts images', () => {
  afterEach(() => {
    cleanup()
    delete (window as unknown as { cairn?: unknown }).cairn
  })

  it('loads @artifacts image via artifact.read and renders its dataUrl', async () => {
    const request = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        content: {
          kind: 'image',
          mimeType: 'image/png',
          dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          size: 100,
        },
      },
    })
    ;(window as unknown as { cairn: unknown }).cairn = {
      request,
      on: vi.fn(() => () => undefined),
    }

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Markdown text="![运行中截图](@artifacts/thinking-running.png)" sessionId="s-1" />
      </I18nextProvider>,
    )

    await waitFor(() => {
      const img = screen.getByRole('img', { name: '运行中截图' }) as HTMLImageElement
      expect(img.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
    })
    expect(request).toHaveBeenCalledWith(
      'artifact.read',
      {
        sessionId: 's-1',
        path: 'thinking-running.png',
      },
      undefined,
    )
  })

  it('falls back to alt text instead of broken img when sessionId or API is unavailable', () => {
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Markdown text="![运行中截图](@artifacts/no-api.png)" />
      </I18nextProvider>,
    )

    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('运行中截图')).toBeTruthy()
  })
})
