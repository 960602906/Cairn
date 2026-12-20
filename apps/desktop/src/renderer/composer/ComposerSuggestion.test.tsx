// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ComposerSuggestion } from './ComposerSuggestion.js'

afterEach(cleanup)

describe('ComposerSuggestion', () => {
  it('renders the suggestion with a fainter inline Tab hint hidden from assistive tech', () => {
    const { container } = render(<ComposerSuggestion suggestion="继续修复登录" hint="Tab" />)
    const layer = container.querySelector<HTMLElement>('[data-composer-suggestion]')
    expect(layer?.textContent).toBe('继续修复登录Tab')
    expect(container.querySelector('[data-composer-suggestion-text]')?.textContent).toBe(
      '继续修复登录',
    )
    const wrapper = layer?.parentElement
    expect(wrapper?.getAttribute('aria-hidden')).toBe('true')
    expect(wrapper?.className).toContain('pointer-events-none')
    expect(wrapper?.className).toContain('absolute')
    expect(layer?.className).toContain('whitespace-pre-wrap')
    expect(layer?.className).toContain('break-words')
    expect(layer?.className).toContain('text-faint')

    const hint = container.querySelector<HTMLElement>('[data-composer-suggestion-hint]')
    expect(hint?.textContent).toBe('Tab')
    expect(hint?.className).toContain('ml-1.5')
    expect(hint?.className).toContain('text-faint')
    expect(hint?.className).toContain('opacity-60')
    expect(hint?.className).not.toContain('border')
    expect(hint?.className).not.toContain('absolute')
    expect(hint?.className).not.toContain('ml-auto')
  })

  it('renders nothing when there is no suggestion', () => {
    const { container } = render(<ComposerSuggestion suggestion={null} hint="Tab" />)
    expect(container.innerHTML).toBe('')
  })

  it('keeps a long suggestion and the Tab hint in one wrapping, non-layout text flow', () => {
    const long = '请继续把刚才没有处理完的登录流程和相关测试全部补齐，并确认所有检查都通过'
    const { container } = render(<ComposerSuggestion suggestion={long} hint="Tab" />)
    const layer = container.querySelector<HTMLElement>('[data-composer-suggestion]')
    const wrapper = layer?.parentElement
    const hint = container.querySelector<HTMLElement>('[data-composer-suggestion-hint]')
    expect(layer?.textContent).toBe(`${long}Tab`)
    expect(layer?.className).toContain('whitespace-pre-wrap')
    expect(layer?.className).toContain('break-words')
    expect(wrapper?.className).toContain('absolute')
    expect(wrapper?.className).toContain('inset-0')
    expect(wrapper?.className).not.toContain('min-h-')
    expect(hint?.className).not.toContain('absolute')
    expect(hint?.className).not.toContain('right-')
  })
})
