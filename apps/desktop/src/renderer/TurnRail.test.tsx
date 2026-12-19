// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createI18n } from '@cairn/i18n'
import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import { MAX_RAIL_TICKS, TurnRail, railTurns } from './Checkpoints.js'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

afterEach(cleanup)

const ev = (seq: number, type: string, payload: object, turnId?: string): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

const text = (t: string) => [{ type: 'text' as const, text: t }]

function sessionWithTurns(count: number) {
  const events: EventEnvelope[] = []
  let seq = 1
  for (let i = 1; i <= count; i++) {
    const turnId = `t${i}`
    events.push(
      ev(seq++, 'message.user', { messageId: `u${i}`, content: text(`用户${i}`) }, turnId),
    )
    events.push(ev(seq++, 'turn.started', {}, turnId))
    events.push(
      ev(
        seq++,
        'message.assistant.completed',
        { messageId: `a${i}`, content: text(`回复${i}`), model: { providerId: 'p', modelId: 'm' } },
        turnId,
      ),
    )
    events.push(ev(seq++, 'turn.completed', { durationMs: 1 }, turnId))
  }
  return reduceSessionEvents(createSessionView('s1'), events)
}

function renderRail(view: ReturnType<typeof sessionWithTurns>, height = 560) {
  const shell = document.createElement('div')
  Object.defineProperty(shell, 'clientHeight', { value: height, configurable: true })
  shell.style.height = `${height}px`
  shell.style.position = 'relative'
  document.body.append(shell)
  const store = createStore<Record<string, unknown>>(() => ({
    changes: {},
  })) as unknown as SessionStore
  const result = render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <SessionStoreProvider store={store}>
        <TurnRail view={view} />
      </SessionStoreProvider>
    </I18nextProvider>,
    { container: shell },
  )
  return { ...result, shell }
}

describe('TurnRail', () => {
  it('does not render with fewer than two turns', () => {
    const view = sessionWithTurns(1)
    const { shell } = renderRail(view)
    expect(screen.queryByRole('navigation', { name: '对话导航' })).toBeNull()
    shell.remove()
  })

  it('packs many turns into a fixed track height and shows user-only preview', async () => {
    const view = sessionWithTurns(40)
    const { shell } = renderRail(view)
    const rail = screen.getByRole('navigation', { name: '对话导航' })
    const track = shell.querySelector('[role="presentation"]') as HTMLElement
    expect(track.className).not.toMatch(/bg-sunk/)
    fireEvent.mouseEnter(track)
    expect(track.className).not.toMatch(/bg-sunk/)
    const tick = shell.querySelector<HTMLElement>('[data-rail-turn="t20"]')!
    expect(tick.style.height).not.toBe('')
    const pitch = Number.parseFloat(tick.style.height)
    expect(pitch).toBeLessThanOrEqual(12)
    expect(pitch * 40).toBeLessThanOrEqual(560)

    const jump = within(rail).getByRole('button', { name: '跳到第 20 轮：用户20' })
    fireEvent.mouseEnter(jump)
    const preview = within(rail).getByRole('group', { name: '用户20' })
    // 卡片只放用户消息，宽度按内容自适应：只设上下限，不再固定为 18rem。
    expect(preview.className).toMatch(/\bw-max\b/)
    expect(preview.className).toMatch(/\bmax-w-72\b/)
    expect(preview.className).toContain('pointer-events-none')
    expect(preview.className.split(/\s+/)).not.toContain('w-72')
    expect(preview.textContent).toBe('用户20')
    expect(preview.textContent).not.toContain('回复20')

    shell.remove()
  })

  it('fisheye widens ticks on pointer move along the track', async () => {
    const view = sessionWithTurns(12)
    const { shell } = renderRail(view)
    const track = shell.querySelector('[role="presentation"]') as HTMLElement
    const rail = screen.getByRole('navigation', { name: '对话导航' })
    const bars = () =>
      [...rail.querySelectorAll<HTMLElement>('[data-rail-turn] span[aria-hidden]')].map((el) =>
        Number.parseFloat(el.style.width || '0'),
      )
    const rect = track.getBoundingClientRect()
    fireEvent.pointerMove(track, {
      clientY: rect.top + rect.height * 0.5,
      pointerType: 'mouse',
    })
    const widths = bars()
    expect(Math.max(...widths)).toBeGreaterThan(Math.min(...widths))

    shell.remove()
  })

  it('closes preview on non-zero wheel delta and keeps it on keyboard pin', async () => {
    const view = sessionWithTurns(3)
    const { shell } = renderRail(view)
    const rail = screen.getByRole('navigation', { name: '对话导航' })
    const track = shell.querySelector('[role="presentation"]') as HTMLElement
    const first = within(rail).getByRole('button', { name: '跳到第 1 轮：用户1' })
    fireEvent.focus(first)
    expect(within(rail).getByRole('group', { name: '用户1' })).toBeTruthy()
    fireEvent.wheel(track, { deltaY: 0 })
    expect(within(rail).getByRole('group', { name: '用户1' })).toBeTruthy()
    fireEvent.wheel(track, { deltaY: 2 })
    expect(within(rail).queryByRole('group')).toBeNull()

    shell.remove()
  })

  it('keeps only turns with a user message on the rail', () => {
    const model = { providerId: 'p', modelId: 'm' }
    const view = reduceSessionEvents(createSessionView('s1'), [
      ev(1, 'message.user', { messageId: 'u1', content: text('用户1') }, 't1'),
      ev(
        2,
        'message.assistant.completed',
        { messageId: 'a1', content: text('回复1'), model },
        't1',
      ),
      // 续跑/定时任务产生的轮次没有用户消息，不上导航条。
      ev(
        3,
        'message.assistant.completed',
        { messageId: 'a2', content: text('续跑回复'), model },
        't2',
      ),
      ev(4, 'message.user', { messageId: 'u3', content: text('用户3') }, 't3'),
      ev(
        5,
        'message.assistant.completed',
        { messageId: 'a3', content: text('回复3'), model },
        't3',
      ),
    ])
    expect(railTurns(view).map((t) => t.turnId)).toEqual(['t1', 't3'])
    const { shell } = renderRail(view)
    expect(shell.querySelector('[data-rail-turn="t2"]')).toBeNull()
    const rail = screen.getByRole('navigation', { name: '对话导航' })
    expect(within(rail).getByRole('button', { name: '跳到第 1 轮：用户1' })).toBeTruthy()
    expect(within(rail).getByRole('button', { name: '跳到第 3 轮：用户3' })).toBeTruthy()
    shell.remove()
  })

  it('does not show a preview for turns without user text', () => {
    const view = reduceSessionEvents(createSessionView('s1'), [
      ev(1, 'message.user', { messageId: 'u1', content: [] }, 't1'),
      ev(2, 'message.user', { messageId: 'u2', content: text('有字') }, 't2'),
    ])
    expect(railTurns(view).map((t) => t.user)).toEqual(['', '有字'])
    const { shell } = renderRail(view)
    const rail = screen.getByRole('navigation', { name: '对话导航' })
    fireEvent.focus(within(rail).getByRole('button', { name: /跳到第 1 轮/ }))
    // 没有可显示的文字就不出卡片，不留占位或轮次号。
    expect(within(rail).queryByRole('group')).toBeNull()

    fireEvent.focus(within(rail).getByRole('button', { name: '跳到第 2 轮：有字' }))
    expect(within(rail).getByRole('group', { name: '有字' }).textContent).toBe('有字')
    shell.remove()
  })

  it('closes hover preview on mouse leave and supports keyboard hops', () => {
    const view = sessionWithTurns(3)
    const { shell } = renderRail(view)
    const rail = screen.getByRole('navigation', { name: '对话导航' })
    const nav = rail
    const first = within(rail).getByRole('button', { name: '跳到第 1 轮：用户1' })
    const second = within(rail).getByRole('button', { name: '跳到第 2 轮：用户2' })
    fireEvent.mouseEnter(first)
    expect(within(rail).getByRole('group', { name: '用户1' })).toBeTruthy()
    fireEvent.mouseLeave(nav)
    expect(within(rail).queryByRole('group')).toBeNull()

    fireEvent.focus(first)
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(second)
    expect(within(rail).getByRole('group', { name: '用户2' })).toBeTruthy()
    fireEvent.keyDown(second, { key: 'Escape' })
    expect(within(rail).queryByRole('group')).toBeNull()

    shell.remove()
  })

  it('closes preview after a mouse click focuses a tick and the pointer leaves', () => {
    const view = sessionWithTurns(3)
    const { shell } = renderRail(view)
    const rail = screen.getByRole('navigation', { name: '对话导航' })
    const first = within(rail).getByRole('button', { name: '跳到第 1 轮：用户1' })
    // 鼠标点击会聚焦按钮，但焦点来自指针，预览不应被当成键盘预览固定住。
    fireEvent.pointerDown(first)
    fireEvent.focus(first)
    fireEvent.click(first)
    expect(within(rail).getByRole('group', { name: '用户1' })).toBeTruthy()
    fireEvent.mouseLeave(rail)
    expect(within(rail).queryByRole('group')).toBeNull()
    shell.remove()
  })

  it('closes preview when the pointer leaves the tick track vertically', () => {
    const view = sessionWithTurns(6)
    const { shell } = renderRail(view)
    const rail = screen.getByRole('navigation', { name: '对话导航' })
    const track = shell.querySelector('[role="presentation"]') as HTMLElement
    const rect = track.getBoundingClientRect()
    fireEvent.pointerMove(track, {
      clientY: rect.top + rect.height * 0.25,
      pointerType: 'mouse',
    })
    expect(within(rail).queryByRole('group')).not.toBeNull()
    // 指针纵向移出刻度轨道（仍可能停在导航列里）时收起预览。
    fireEvent.pointerLeave(track)
    expect(within(rail).queryByRole('group')).toBeNull()
    shell.remove()
  })

  it('ignores non-mouse pointer moves for fisheye sync', () => {
    const view = sessionWithTurns(6)
    const { shell } = renderRail(view)
    const track = shell.querySelector('[role="presentation"]') as HTMLElement
    const rail = screen.getByRole('navigation', { name: '对话导航' })
    const before = within(rail).queryByRole('group')
    const rect = track.getBoundingClientRect()
    fireEvent.pointerMove(track, {
      clientY: rect.top + rect.height * 0.25,
      pointerType: 'touch',
    })
    expect(within(rail).queryByRole('group')).toBe(before)
    shell.remove()
  })

  it('scrolls to a turn via virtual scroll handle when provided', () => {
    const view = sessionWithTurns(2)
    const scrollToTurn = vi.fn()
    const turnScroll = { current: { scrollToTurn } }
    const shell = document.createElement('div')
    Object.defineProperty(shell, 'clientHeight', { value: 400, configurable: true })
    document.body.append(shell)
    const store = createStore<Record<string, unknown>>(() => ({
      changes: {},
    })) as unknown as SessionStore
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <TurnRail view={view} turnScroll={turnScroll} />
        </SessionStoreProvider>
      </I18nextProvider>,
      { container: shell },
    )
    const rail = screen.getByRole('navigation', { name: '对话导航' })
    fireEvent.click(within(rail).getByRole('button', { name: '跳到第 2 轮：用户2' }))
    expect(scrollToTurn).toHaveBeenCalledWith('t2')
    shell.remove()
  })

  it('bounds rail DOM for very long sessions while keeping endpoints', () => {
    const view = sessionWithTurns(600)
    const { shell } = renderRail(view)
    const ticks = shell.querySelectorAll('[data-rail-turn]')
    expect(ticks.length).toBeLessThanOrEqual(MAX_RAIL_TICKS)
    expect(shell.querySelector('[data-rail-turn="t1"]')).toBeTruthy()
    expect(shell.querySelector('[data-rail-turn="t600"]')).toBeTruthy()
    shell.remove()
  })
})
