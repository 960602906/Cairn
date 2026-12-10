// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { MessageView } from '@cairn/core'
import type { RenderItem } from './model.js'
import {
  findTurnElement,
  groupItemsByTurn,
  shouldVirtualizeMessages,
  turnIndex,
  VIRTUALIZE_MIN_MESSAGES,
} from './virtualization.js'

const item = (id: string, turnId: string | undefined): RenderItem => ({
  kind: 'message',
  index: 0,
  message: { messageId: id, turnId } as MessageView,
})

const activity = (key: string, turnId: string | undefined): RenderItem => ({
  kind: 'activity_group',
  key,
  turnId,
  messages: [],
  indices: [],
  steps: [],
  afterProse: false,
})

describe('消息流虚拟化分组', () => {
  it('按轮次连续分组，消息与活动组放在同一单元', () => {
    const units = groupItemsByTurn([
      item('u1', 't1'),
      activity('a1', 't1'),
      item('u2', 't2'),
      item('a2', 't2'),
    ])
    expect(units.map((unit) => unit.turnId)).toEqual(['t1', 't2'])
    expect(units.map((unit) => unit.items.length)).toEqual([2, 2])
  })

  it('没有 turnId 的条目各自成组，key 不重复', () => {
    const units = groupItemsByTurn([
      item('u1', undefined),
      activity('a1', undefined),
      item('u2', undefined),
    ])
    expect(units).toHaveLength(3)
    expect(new Set(units.map((unit) => unit.key)).size).toBe(3)
    expect(units.map((unit) => unit.turnId)).toEqual([undefined, undefined, undefined])
  })

  it('同一轮非连续出现时拆开，不改变顺序', () => {
    const units = groupItemsByTurn([item('u1', 't1'), item('u2', 't2'), item('a1', 't1')])
    expect(units.map((unit) => unit.turnId)).toEqual(['t1', 't2', 't1'])
  })

  it('turnIndex 记录每一轮第一次出现的单元', () => {
    const units = groupItemsByTurn([item('u1', 't1'), item('u2', 't2'), item('a1', 't1')])
    expect([...turnIndex(units)]).toEqual([
      ['t1', 0],
      ['t2', 1],
    ])
  })

  it('超过阈值才启用虚拟滚动', () => {
    const messages = Array.from(
      { length: VIRTUALIZE_MIN_MESSAGES },
      (_, index) => ({ messageId: `m${index}` }) as MessageView,
    )
    expect(shouldVirtualizeMessages(messages)).toBe(false)
    expect(shouldVirtualizeMessages([...messages, { messageId: 'extra' } as MessageView])).toBe(
      true,
    )
  })

  it('findTurnElement 按 data-stream-turn 定位已渲染轮次', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<div data-stream-turn="t1"><span>一</span></div><div data-stream-turn="t2">二</div>'
    expect(findTurnElement(root, 't2')?.textContent).toBe('二')
    expect(findTurnElement(root, 't3')).toBeUndefined()
    expect(findTurnElement(null, 't1')).toBeUndefined()
  })
})
