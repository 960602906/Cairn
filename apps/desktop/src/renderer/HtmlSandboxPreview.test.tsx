// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import {
  buildSandboxedHtml,
  HtmlSandboxPreview,
  isInteractivePreviewLang,
} from './HtmlSandboxPreview.js'
import { Markdown } from './Markdown.js'

describe('HtmlSandboxPreview', () => {
  afterEach(() => {
    delete (window as unknown as { cairn?: unknown }).cairn
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.style.removeProperty('--fg')
  })

  it('detects interactive preview languages', () => {
    expect(isInteractivePreviewLang('ui-widget')).toBe(true)
    expect(isInteractivePreviewLang('html-preview')).toBe(true)
    expect(isInteractivePreviewLang('preview-html')).toBe(true)
    expect(isInteractivePreviewLang('html')).toBe(false)
    expect(isInteractivePreviewLang(undefined)).toBe(false)
  })

  it('injects strict CSP, theme vars, and resize reporter into full or fragment HTML', () => {
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.style.setProperty('--fg', '#ffffff')
    const fragment = buildSandboxedHtml('<div>hello</div>', 'tok-1')
    expect(fragment).toContain("default-src 'none'")
    expect(fragment).toContain('color-scheme: dark')
    expect(fragment).toContain('--fg:#ffffff;')
    expect(fragment).toContain('cairn-sandbox-height')
    expect(fragment).toContain('<div>hello</div>')

    const fullDoc = buildSandboxedHtml(
      '<html><head><title>x</title></head><body><p>ok</p></body></html>',
      'tok-2',
    )
    expect(fullDoc).toContain('<title>x</title>')
    expect(fullDoc).toContain('cairn-sandbox-height')

    const headOnly = buildSandboxedHtml('<html><head></head><div>no-body</div></html>', 'tok-3')
    expect(headOnly).toContain('cairn-sandbox-height')
  })

  it('renders a sandboxed iframe without allow-same-origin and toggles source in Markdown', async () => {
    const md = [
      '这里是一份交互设计稿：',
      '',
      '```ui-widget',
      '<button id="tab-a">方案 A</button>',
      '```',
    ].join('\n')

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Markdown text={md} />
      </I18nextProvider>,
    )

    const iframe = screen.getByTitle('预览') as HTMLIFrameElement
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts')
    expect(iframe.getAttribute('srcdoc')).toContain('<button id="tab-a">方案 A</button>')

    await userEvent.click(screen.getByRole('radio', { name: '源码' }))
    expect(screen.queryByTitle('预览')).toBeNull()
    expect(screen.getByText(/tab-a/)).toBeTruthy()
  })

  it('uses cairn-sandbox protocol in Electron and resizes via postMessage', () => {
    ;(window as unknown as { cairn: unknown }).cairn = {
      request: vi.fn(),
      on: vi.fn(() => () => undefined),
    }

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <HtmlSandboxPreview
          html="<div>widget</div>"
          title="my-widget"
          minHeight={80}
          maxHeight={300}
        />
      </I18nextProvider>,
    )

    const iframe = screen.getByTitle('my-widget') as HTMLIFrameElement
    expect(iframe.getAttribute('src')).toBe('cairn-sandbox://widget')
    const postMessage = vi.fn()
    Object.defineProperty(iframe, 'contentWindow', {
      value: { postMessage },
      configurable: true,
    })

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { type: 'cairn-sandbox-ready' },
        }),
      )
    })
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'cairn-sandbox-render' }),
      '*',
    )

    const renderCall = postMessage.mock.calls[0]?.[0] as { html: string }
    const tokenMatch = /const token = ("[^"]+")/.exec(renderCall.html)
    const token = JSON.parse(tokenMatch![1]!) as string

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { type: 'cairn-sandbox-height', token, height: 220 },
        }),
      )
    })
    expect(iframe.style.height).toBe('220px')
  })

  it('shows shimmer placeholder while streaming', () => {
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <HtmlSandboxPreview html="<div>partial</div>" streaming />
      </I18nextProvider>,
    )
    expect(screen.queryByTitle('预览')).toBeNull()
    expect(screen.getByText('正在读取产物…')).toBeTruthy()
  })
})
