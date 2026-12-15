// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { describe, expect, it } from 'vitest'
import { createI18n } from '@cairn/i18n'
import {
  buildSandboxedHtml,
  HtmlSandboxPreview,
  isInteractivePreviewLang,
} from './HtmlSandboxPreview.js'
import { Markdown } from './Markdown.js'

describe('HtmlSandboxPreview', () => {
  it('detects interactive preview languages', () => {
    expect(isInteractivePreviewLang('ui-widget')).toBe(true)
    expect(isInteractivePreviewLang('html-preview')).toBe(true)
    expect(isInteractivePreviewLang('preview-html')).toBe(true)
    expect(isInteractivePreviewLang('html')).toBe(false)
    expect(isInteractivePreviewLang(undefined)).toBe(false)
  })

  it('injects strict CSP and resize reporter into srcDoc', () => {
    const doc = buildSandboxedHtml('<div>hello</div>', 'tok-1')
    expect(doc).toContain("default-src 'none'")
    expect(doc).toContain('cairn-sandbox-height')
    expect(doc).toContain('<div>hello</div>')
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
