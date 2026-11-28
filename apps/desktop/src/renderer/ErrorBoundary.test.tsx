// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import { ErrorBoundary } from './ErrorBoundary.js'

afterEach(cleanup)

const Bomb = ({ onRender }: { onRender?: () => void }) => {
  onRender?.()
  throw new Error('boom')
}

describe('ErrorBoundary (P1-11)', () => {
  it('子内容渲染抛错时显示降级界面，而不是白屏', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <ErrorBoundary variant="area">
          <Bomb />
        </ErrorBoundary>
      </I18nextProvider>,
    )
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.getByText('Retry')).toBeTruthy()
    expect(screen.getByText('Reload')).toBeTruthy()
    consoleError.mockRestore()
  })

  it('重试清掉错误并重新渲染子内容；确定性错误再次被接住', async () => {
    const user = userEvent.setup()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    let renders = 0
    render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <ErrorBoundary variant="area">
          <Bomb onRender={() => (renders += 1)} />
        </ErrorBoundary>
      </I18nextProvider>,
    )
    const before = renders
    expect(before).toBeGreaterThan(0)
    await user.click(screen.getByText('Retry'))
    // 重试后子内容再次渲染；确定性错误再次被接住，降级界面仍在。
    expect(renders).toBeGreaterThan(before)
    expect(screen.getByRole('alert')).toBeTruthy()
    consoleError.mockRestore()
  })

  it('screen 变体显示整窗文案，Reload 按钮触发页面重载', async () => {
    const user = userEvent.setup()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reload = vi.fn()
    const original = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, reload },
    })
    try {
      render(
        <I18nextProvider i18n={createI18n('en-US')}>
          <ErrorBoundary variant="screen">
            <Bomb />
          </ErrorBoundary>
        </I18nextProvider>,
      )
      expect(screen.getByText('Something went wrong while showing the interface.')).toBeTruthy()
      await user.click(screen.getByText('Reload'))
      expect(reload).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
      consoleError.mockRestore()
    }
  })

  it('resetKey 没变时重新渲染不会清掉错误', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ui = (key: string) => (
      <I18nextProvider i18n={createI18n('en-US')}>
        <ErrorBoundary variant="area" resetKey={key}>
          <Bomb />
        </ErrorBoundary>
      </I18nextProvider>
    )
    const { rerender } = render(ui('s1'))
    expect(screen.getByRole('alert')).toBeTruthy()
    rerender(ui('s1'))
    expect(screen.getByRole('alert')).toBeTruthy()
    consoleError.mockRestore()
  })

  it('resetKey 变化时自动清掉错误', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    let crashed = true
    const Maybe = () => {
      if (crashed) throw new Error('boom')
      return <p>recovered</p>
    }
    const { rerender } = render(
      <I18nextProvider i18n={createI18n('en-US')}>
        <ErrorBoundary variant="area" resetKey="s1">
          <Maybe />
        </ErrorBoundary>
      </I18nextProvider>,
    )
    expect(screen.getByRole('alert')).toBeTruthy()
    crashed = false
    rerender(
      <I18nextProvider i18n={createI18n('en-US')}>
        <ErrorBoundary variant="area" resetKey="s2">
          <Maybe />
        </ErrorBoundary>
      </I18nextProvider>,
    )
    expect(screen.getByText('recovered')).toBeTruthy()
    consoleError.mockRestore()
  })
})
