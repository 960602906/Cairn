// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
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

  it('handles non-image artifact, read rejection, artifact.changed refresh, and regular images', async () => {
    const listeners: Array<(event: { sessionId: string }) => void> = []
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        result: { content: { kind: 'text', text: 'not-img', size: 7, truncated: false } },
      })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({
        ok: true,
        result: {
          content: {
            kind: 'image',
            mimeType: 'image/png',
            dataUrl: 'data:image/png;base64,UPDATED',
            size: 100,
          },
        },
      })
    ;(window as unknown as { cairn: unknown }).cairn = {
      request,
      on: vi.fn((_ev: string, cb: (event: { sessionId: string }) => void) => {
        listeners.push(cb)
        return () => undefined
      }),
    }

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Markdown
          text={
            '![文本产物](@artifacts/not-img.txt)\n\n![缺失](@artifacts/missing.png)\n\n![普通图](https://example.com/a.png)'
          }
          sessionId="s-2"
        />
      </I18nextProvider>,
    )

    await waitFor(() => {
      expect(screen.getByText('文本产物')).toBeTruthy()
      expect(screen.getByText('缺失')).toBeTruthy()
    })
    expect((screen.getByRole('img', { name: '普通图' }) as HTMLImageElement).src).toBe(
      'https://example.com/a.png',
    )

    act(() => {
      for (const fn of listeners) fn({ sessionId: 's-2' })
    })
    await waitFor(() => {
      const refreshed = screen.getByRole('img', { name: '文本产物' }) as HTMLImageElement
      expect(refreshed.getAttribute('src')).toBe('data:image/png;base64,UPDATED')
    })
  })
})
