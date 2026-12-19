// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import {
  activeRailTurnId,
  clampPreviewTop,
  formatTime,
  keepRailItemVisible,
  railTurns,
  restoresByMessage,
  turnCheckpoints,
  turnNumbers,
} from './Checkpoints.js'

const ev = (seq: number, type: string, payload: object, turnId?: string): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope
const user = (seq: number, messageId: string, turnId: string) =>
  ev(seq, 'message.user', { messageId, content: [] }, turnId)
const checkpoint = (seq: number, id: string, turnId?: string) =>
  ev(seq, 'checkpoint.created', { checkpointId: id.repeat(40), reason: 'turn_start' }, turnId)

describe('checkpoint helpers', () => {
  const view = reduceSessionEvents(createSessionView('s1'), [
    ev(1, 'checkpoint.restored', { checkpointId: 'a'.repeat(40), truncateConversation: false }),
    user(2, 'm1', 't1'),
    checkpoint(3, 'a', 't1'),
    checkpoint(4, 'b', 't1'),
    checkpoint(5, 'c'),
    user(6, 'm2', 't2'),
    ev(7, 'checkpoint.restored', { checkpointId: 'a'.repeat(40), truncateConversation: false }),
  ])

  it('numbers turns and keeps the first turn checkpoint of each turn', () => {
    expect([...turnNumbers(view)]).toEqual([
      ['t1', 1],
      ['t2', 2],
    ])
    expect([...turnCheckpoints(view)].map(([turn, c]) => [turn, c.seq])).toEqual([['t1', 3]])
  })

  it('builds rail turns from user and assistant snippets', () => {
    const rails = railTurns(view)
    expect(rails).toHaveLength(2)
    expect(rails.map((r) => r.turn)).toEqual([1, 2])
    expect(rails.every((r) => r.user === '')).toBe(true)
  })

  it('places a restore after the last message before it; earlier ones are dropped', () => {
    expect([...restoresByMessage(view)].map(([id, list]) => [id, list.map((r) => r.seq)])).toEqual([
      ['m2', [7]],
    ])
  })

  it('formats today as time only and other days with a date', () => {
    const now = new Date(2026, 10, 7, 12, 0).getTime()
    expect(formatTime(new Date(2026, 10, 7, 9, 5).getTime(), 'en-US', now)).toBe('09:05 AM')
    expect(formatTime(new Date(2026, 10, 6, 9, 5).getTime(), 'en-US', now)).toBe('11/6, 09:05 AM')
  })

  it('tracks the active turn across top, middle, and bottom scroll positions', () => {
    const container = document.createElement('div')
    expect(activeRailTurnId(container, [])).toBeUndefined()

    const turnEl = (id: string, top: number) => {
      const el = document.createElement('div')
      el.dataset['turn'] = id
      el.getBoundingClientRect = () => ({ top }) as DOMRect
      container.append(el)
    }
    container.getBoundingClientRect = () => ({ top: 100 }) as DOMRect
    Object.defineProperties(container, {
      clientHeight: { value: 400, configurable: true },
      scrollHeight: { value: 1200, configurable: true },
      scrollTop: { value: 0, writable: true, configurable: true },
    })

    turnEl('t1', 400)
    turnEl('t2', 650)
    turnEl('t3', 950)

    // 所有轮次尚未越过阈值（140px）时，回退到第一轮
    expect(activeRailTurnId(container, ['t1', 't2', 't3'])).toBe('t1')

    // 滚动到中部：t2 进入阅读区（220 - 100 = 120 <= 140），t3 仍在下方
    ;(container.children[0] as HTMLElement).getBoundingClientRect = () => ({ top: -50 }) as DOMRect
    ;(container.children[1] as HTMLElement).getBoundingClientRect = () => ({ top: 220 }) as DOMRect
    expect(activeRailTurnId(container, ['t1', 't2', 't3'])).toBe('t2')

    // 滚到底部（400 + 800 >= 1200 - 8）：直接激活最后一轮
    container.scrollTop = 800
    expect(activeRailTurnId(container, ['t1', 't2', 't3'])).toBe('t3')
  })

  it('clamps the rail preview center within the viewport margins', () => {
    expect(clampPreviewTop(50, 0, 200, 800)).toBe(50)
    expect(clampPreviewTop(50, 120, 200, 0)).toBe(50)
    // 居中时无需裁剪
    expect(clampPreviewTop(100, 120, 300, 800)).toBe(100)
    // 靠近窗口顶部：中心最低落到 12 + 60 = 72 => 相对 navTop(100) 为 -28
    expect(clampPreviewTop(-80, 120, 100, 800)).toBe(-28)
    // 靠近窗口底部：中心最高落到 800 - 12 - 60 = 728 => 相对 navTop(600) 为 128
    expect(clampPreviewTop(220, 120, 600, 800)).toBe(128)
  })

  it('keeps the active rail tick inside the rail list scroll window', () => {
    const list = document.createElement('ol')
    const item = document.createElement('li')
    Object.defineProperties(list, {
      clientHeight: { value: 0, writable: true, configurable: true },
      scrollTop: { value: 50, writable: true, configurable: true },
    })
    Object.defineProperties(item, {
      offsetTop: { value: 10, writable: true, configurable: true },
      offsetHeight: { value: 12, configurable: true },
    })
    // clientHeight 为 0 时（如未布局）不改动 scrollTop
    keepRailItemVisible(list, item)
    expect(list.scrollTop).toBe(50)

    Object.defineProperty(list, 'clientHeight', { value: 100, configurable: true })
    // 条目在当前可视区上方：滚到条目顶部
    keepRailItemVisible(list, item)
    expect(list.scrollTop).toBe(10)

    // 条目在当前可视区下方：滚到条目底部对齐
    Object.defineProperty(item, 'offsetTop', { value: 140, configurable: true })
    keepRailItemVisible(list, item)
    expect(list.scrollTop).toBe(52)

    // 条目已在可视区内：保持不动
    keepRailItemVisible(list, item)
    expect(list.scrollTop).toBe(52)
  })

  it('measures a rail tick relative to the list when the list is not the offset parent', () => {
    const list = document.createElement('ol')
    const item = document.createElement('li')
    Object.defineProperties(list, {
      clientHeight: { value: 100, configurable: true },
      scrollTop: { value: 0, writable: true, configurable: true },
      offsetTop: { value: 30, configurable: true },
    })
    Object.defineProperties(item, {
      offsetTop: { value: 140, configurable: true },
      offsetHeight: { value: 12, configurable: true },
    })

    // 共同 offsetParent 下：内容坐标 140 - 30 = 110，底部 122，滚到 22 可见
    keepRailItemVisible(list, item)
    expect(list.scrollTop).toBe(22)

    // 列表自身成为 offsetParent：offsetTop 已是列表坐标，不再减去列表偏移
    Object.defineProperty(item, 'offsetParent', { value: list, configurable: true })
    list.scrollTop = 0
    keepRailItemVisible(list, item)
    expect(list.scrollTop).toBe(52)
  })
})
