// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it } from 'vitest'
import { createI18n } from '@cairn/i18n'
import {
  COLLAPSED_CHARS,
  COLLAPSED_LINES,
  CollapsibleText,
  isLongText,
} from './collapsible-text.js'

afterEach(cleanup)

const i18n = createI18n('zh-CN')

function renderText(text: string) {
  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <CollapsibleText text={text} />
    </I18nextProvider>,
  )
  const content = container.querySelector<HTMLElement>('[data-collapsible-content]')
  expect(content).not.toBeNull()
  return { content: content! }
}

describe('isLongText', () => {
  it('按字符数判断阈值：刚好 300 字不折叠，超过才折叠', () => {
    expect(isLongText('短')).toBe(false)
    expect(isLongText('a'.repeat(COLLAPSED_CHARS))).toBe(false)
    expect(isLongText('a'.repeat(COLLAPSED_CHARS + 1))).toBe(true)
  })

  it('按换行数判断阈值：8 行不折叠，9 行折叠', () => {
    const lines = (count: number) => Array.from({ length: count }, () => 'a').join('\n')
    expect(isLongText(lines(COLLAPSED_LINES))).toBe(false)
    expect(isLongText(lines(COLLAPSED_LINES + 1))).toBe(true)
  })
})

describe('CollapsibleText', () => {
  it('短文本不出现按钮，也不裁切', () => {
    const { content } = renderText('短消息')
    expect(content.getAttribute('data-collapsed')).toBe('false')
    expect(content.className).not.toContain('line-clamp')
    expect(screen.queryByRole('button', { name: '展开' })).toBeNull()
  })

  it('长文本默认折叠为 8 行，可展开和收起', async () => {
    const { content } = renderText('这是一段很长的用户消息，'.repeat(30))
    const expand = screen.getByRole('button', { name: '展开' })
    expect(expand.getAttribute('aria-expanded')).toBe('false')
    expect(content.getAttribute('data-collapsed')).toBe('true')
    expect(content.className).toContain('line-clamp-[8]')

    await userEvent.click(expand)
    expect(content.getAttribute('data-collapsed')).toBe('false')
    expect(content.className).not.toContain('line-clamp-[8]')
    const collapse = screen.getByRole('button', { name: '收起' })
    expect(collapse.getAttribute('aria-expanded')).toBe('true')

    await userEvent.click(collapse)
    expect(content.getAttribute('data-collapsed')).toBe('true')
    expect(screen.getByRole('button', { name: '展开' })).toBeTruthy()
  })

  it('自定义内容仍按纯文本长度判断', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <CollapsibleText text={'a'.repeat(COLLAPSED_CHARS + 1)}>
          <p>自定义内容</p>
        </CollapsibleText>
      </I18nextProvider>,
    )
    expect(screen.getByText('自定义内容')).toBeTruthy()
    expect(screen.getByRole('button', { name: '展开' })).toBeTruthy()
  })
})
