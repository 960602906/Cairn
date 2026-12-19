// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MessageView } from '@cairn/core'
import type { RenderItem } from './model.js'
import {
  findTurnElement,
  findTurnElements,
  findTurnStartElement,
  groupItemsByTurn,
  mergeIndexes,
  scrollTurnInStream,
  shouldVirtualizeItems,
  shouldVirtualizeMessages,
  splitItems,
  turnIndex,
  turnUnitIndexes,
  unitHasCollapsedActivity,
  VIRTUALIZE_MIN_MESSAGES,
} from './virtualization.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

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
    const items = Array.from({ length: VIRTUALIZE_MIN_MESSAGES }, (_, index) =>
      item(`i${index}`, `t${index}`),
    )
    expect(shouldVirtualizeItems(items)).toBe(false)
    expect(shouldVirtualizeItems([...items, item('extra', 'tx')])).toBe(true)
  })

  it('findTurnElement 按 data-stream-turn 定位已渲染轮次', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<div data-stream-turn="t1"><span>一</span></div><div data-stream-turn="t2">二</div>'
    expect(findTurnElement(root, 't2')?.textContent).toBe('二')
    expect(findTurnElement(root, 't3')).toBeUndefined()
    expect(findTurnElement(null, 't1')).toBeUndefined()
  })

  it('虚拟滚动按条目拆分，标出每轮第一个单元', () => {
    const units = splitItems([
      item('u1', 't1'),
      activity('a1', 't1'),
      item('m1', 't1'),
      item('u2', 't2'),
      item('x', undefined),
    ])
    expect(units.map((unit) => unit.items.length)).toEqual([1, 1, 1, 1, 1])
    expect(units.map((unit) => unit.turnStart)).toEqual([true, false, false, true, false])
    expect(new Set(units.map((unit) => unit.key)).size).toBe(5)
    expect([...turnUnitIndexes(units)]).toEqual([
      ['t1', [0, 1, 2]],
      ['t2', [3]],
    ])
    expect(
      groupItemsByTurn([item('u1', 't1'), item('u2', 't2'), item('a1', 't1')]).map(
        (unit) => unit.turnStart,
      ),
    ).toEqual([true, true, false])
  })

  it('mergeIndexes 把强制渲染下标并入可见范围', () => {
    expect(mergeIndexes([3, 4, 5], [])).toEqual([3, 4, 5])
    expect(mergeIndexes([3, 4, 5], [1, 4, 9])).toEqual([1, 3, 4, 5, 9])
  })

  it('按轮次取全部单元与轮次起点', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<div data-stream-turn="t1">a</div>' +
      '<div data-stream-turn="t2" data-turn-start>b</div>' +
      '<div data-stream-turn="t2">c</div>'
    expect(findTurnElements(root, 't2').map((el) => el.textContent)).toEqual(['b', 'c'])
    expect(findTurnStartElement(root, 't2')?.textContent).toBe('b')
    expect(findTurnStartElement(root, 't1')).toBeUndefined()
    expect(findTurnElements(null, 't1')).toEqual([])
    const [withActivity, plain] = splitItems([activity('a1', 't1'), item('u1', 't1')])
    expect(unitHasCollapsedActivity(withActivity!)).toBe(true)
    expect(unitHasCollapsedActivity(plain!)).toBe(false)
  })

  it('scrollTurnInStream 只滚动已渲染轮次所在的容器', () => {
    const container = document.createElement('div')
    container.innerHTML = '<div data-stream-turn="t1">one</div>'
    const scrollTo = vi.fn()
    container.scrollTo = scrollTo as unknown as typeof container.scrollTo
    const scrollToIndex = vi.fn()
    scrollTurnInStream(
      {
        scroller: { current: container },
        indexByTurn: new Map([['t1', 0]]),
        virtualized: false,
        virtualizer: { scrollToIndex },
      },
      't1',
      'auto',
    )
    expect(scrollTo).toHaveBeenCalledWith({ top: expect.any(Number), behavior: 'auto' })
    expect(scrollToIndex).not.toHaveBeenCalled()
  })

  it('scrollTurnInStream 对未渲染的虚拟轮次先估位再校正', () => {
    const container = document.createElement('div')
    const scrollTo = vi.fn()
    container.scrollTo = scrollTo as unknown as typeof container.scrollTo
    const scrollToIndex = vi.fn(() => {
      container.innerHTML = '<div data-stream-turn="t1" data-turn-start></div>'
    })
    let step: (() => void) | undefined
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      step = () => cb(0)
      return 0
    })
    scrollTurnInStream(
      {
        scroller: { current: container },
        indexByTurn: new Map([['t1', 3]]),
        virtualized: true,
        virtualizer: { scrollToIndex },
      },
      't1',
    )
    expect(scrollToIndex).toHaveBeenCalledWith(3, { align: 'start', behavior: 'auto' })
    step!()
    step!()
    expect(scrollTo).toHaveBeenCalledWith({ top: expect.any(Number), behavior: 'auto' })
  })

  it('scrollTurnInStream 没有渲染目标也没有索引时不滚动', () => {
    const container = document.createElement('div')
    const scrollTo = vi.fn()
    container.scrollTo = scrollTo as unknown as typeof container.scrollTo
    const scrollToIndex = vi.fn()
    scrollTurnInStream(
      {
        scroller: { current: container },
        indexByTurn: new Map(),
        virtualized: true,
        virtualizer: { scrollToIndex },
      },
      'missing',
    )
    expect(scrollTo).not.toHaveBeenCalled()
    expect(scrollToIndex).not.toHaveBeenCalled()
  })

  it('scrollTurnInStream 对没有滚动容器的非虚拟轮次直接返回', () => {
    const scrollToIndex = vi.fn()
    scrollTurnInStream(
      {
        scroller: { current: null },
        indexByTurn: new Map(),
        virtualized: false,
        virtualizer: { scrollToIndex },
      },
      'missing',
    )
    expect(scrollToIndex).not.toHaveBeenCalled()
  })

  it('scrollTurnInStream 校正时目标仍未渲染就不滚动', () => {
    const container = document.createElement('div')
    const scrollTo = vi.fn()
    container.scrollTo = scrollTo as unknown as typeof container.scrollTo
    const scrollToIndex = vi.fn()
    let step: (() => void) | undefined
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      step = () => cb(0)
      return 0
    })
    scrollTurnInStream(
      {
        scroller: { current: container },
        indexByTurn: new Map([['t1', 2]]),
        virtualized: true,
        virtualizer: { scrollToIndex },
      },
      't1',
    )
    step!()
    step!()
    expect(scrollTo).not.toHaveBeenCalled()
  })
})
