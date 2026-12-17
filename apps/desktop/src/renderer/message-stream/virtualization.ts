/**
 * 消息列表虚拟滚动（M11-02）：切分渲染单元，并提供轮次定位工具。
 *
 * 整列渲染按「轮次」分组（`groupItemsByTurn`）；虚拟滚动则以「条目」为单位（`splitItems`）：
 * 真实 Agent 会话一轮里常有上百条消息与工具活动，按轮次虚拟化时单元动辄上万像素，
 * 滚到新一轮就要同步挂载整轮内容、并按估算高度大幅校正滚动位置，滚动会一卡一卡。
 * DOM 侧用 `data-stream-turn` 标记每个单元所属轮次，`data-turn-start` 标记该轮第一个单元，
 * `data-turn-partial` 表示该轮只渲染了一部分（查找需要先请求整轮渲染）。
 */
import type { RefObject } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import type { MessageView } from '@cairn/core'
import type { RenderItem } from './model.js'

/** 超过这个条数的根消息才启用虚拟滚动；短会话保持原来的整列渲染，避免改变常见路径。 */
export const VIRTUALIZE_MIN_MESSAGES = 200

/** 没有 `turnId` 的条目无法合并，最多单独成组。 */
export interface StreamItemsUnit {
  readonly kind: 'items'
  readonly key: string
  readonly turnId: string | undefined
  readonly items: readonly RenderItem[]
  /** 是否是该轮第一次出现的单元（轮次定位的落点）。 */
  readonly turnStart: boolean
}

/** 列表末尾的实时消息与未锚定卡片（计划、审查、流水线等）。 */
export interface StreamTailUnit {
  readonly kind: 'tail'
  readonly key: '__tail__'
  readonly turnId: string | undefined
}

export type StreamUnit = StreamItemsUnit | StreamTailUnit

export function shouldVirtualizeMessages(messages: readonly MessageView[]): boolean {
  return messages.length > VIRTUALIZE_MIN_MESSAGES
}

/**
 * 按归组后的实际渲染条目数决定是否启用虚拟滚动：
 * Agent 编码会话一轮常有上百条工具消息，折叠态的活动组不再挂载内部 DOM，
 * 几十轮会话只有几十个轻量条目，保持原生文档流即可交由浏览器合成线程满帧滚动；
 * 真正上百轮、超过阈值的超长会话再启用条目级虚拟滚动。
 */
export function shouldVirtualizeItems(items: readonly RenderItem[]): boolean {
  return items.length > VIRTUALIZE_MIN_MESSAGES
}

/** 单元里是否包含默认折叠的活动组或前置思考（未强制挂载时 DOM 里不含其隐藏文本）。 */
export function unitHasCollapsedActivity(unit: StreamItemsUnit): boolean {
  return unit.items.some(
    (item) =>
      item.kind === 'activity_group' ||
      (item.kind === 'message' &&
        item.leadingReasoning !== undefined &&
        item.leadingReasoning.trim() !== ''),
  )
}

function itemKey(item: RenderItem): string {
  return item.kind === 'message' ? `message:${item.message.messageId}` : `group:${item.key}`
}

/** 按轮次切分（保持原顺序）。同一轮非连续出现时也会拆成多个单元，避免打乱顺序。 */
export function groupItemsByTurn(items: readonly RenderItem[]): StreamItemsUnit[] {
  const units: StreamItemsUnit[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const turnId = item.kind === 'message' ? item.message.turnId : item.turnId
    let group = units.at(-1)
    if (turnId === undefined || group === undefined || group.turnId !== turnId) {
      group = {
        kind: 'items',
        key: `${turnId === undefined ? itemKey(item) : turnId}:${units.length}`,
        turnId,
        items: [],
        turnStart: turnId !== undefined && !seen.has(turnId),
      }
      if (turnId !== undefined) seen.add(turnId)
      units.push(group)
    }
    ;(group.items as RenderItem[]).push(item)
  }
  return units
}

/** 开发期把渲染路径打到控制台（测试态关闭），便于定位长会话卡顿。 */
export function logStreamMode(virtualized: boolean, count: number): void {
  if (!import.meta.env.DEV || import.meta.env.MODE === 'test') return
  console.debug(`[cairn] message stream: ${virtualized ? 'virtualized' : 'plain'} (${count} items)`)
}

/** 虚拟滚动用：每个条目（消息或活动组）单独成为一个单元，保持原顺序。 */
export function splitItems(items: readonly RenderItem[]): StreamItemsUnit[] {
  const seen = new Set<string>()
  return items.map((item) => {
    const turnId = item.kind === 'message' ? item.message.turnId : item.turnId
    const turnStart = turnId !== undefined && !seen.has(turnId)
    if (turnId !== undefined) seen.add(turnId)
    return { kind: 'items', key: itemKey(item), turnId, items: [item], turnStart }
  })
}

/** `turnId → 该轮全部单元下标（升序）`；用于判断某轮是否完整渲染、以及强制渲染整轮。 */
export function turnUnitIndexes(
  units: readonly StreamUnit[],
): ReadonlyMap<string, readonly number[]> {
  const map = new Map<string, number[]>()
  units.forEach((unit, index) => {
    if (unit.turnId === undefined) return
    const list = map.get(unit.turnId)
    if (list === undefined) map.set(unit.turnId, [index])
    else list.push(index)
  })
  return map
}

/** 把强制渲染的下标并入虚拟列表的可见范围（两者都升序，结果升序去重）。 */
export function mergeIndexes(base: readonly number[], extra: readonly number[]): number[] {
  if (extra.length === 0) return [...base]
  const merged: number[] = []
  let i = 0
  let j = 0
  while (i < base.length || j < extra.length) {
    const next =
      j >= extra.length || (i < base.length && base[i]! <= extra[j]!) ? base[i++]! : extra[j++]!
    if (merged.at(-1) !== next) merged.push(next)
  }
  return merged
}

/** `turnId → 第一次出现的单元下标`；用于 TurnRail 跳转到未渲染轮次。 */
export function turnIndex(units: readonly StreamUnit[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>()
  units.forEach((unit, index) => {
    if (unit.turnId === undefined || map.has(unit.turnId)) return
    map.set(unit.turnId, index)
  })
  return map
}

/** 在滚动容器里找某一轮的单元元素；找不到说明该轮当前没有渲染。 */
export function findTurnElement(
  container: ParentNode | null | undefined,
  turnId: string,
): HTMLElement | undefined {
  return findTurnElements(container, turnId)[0]
}

/** 某一轮当前已渲染的全部单元元素（文档顺序）。 */
export function findTurnElements(
  container: ParentNode | null | undefined,
  turnId: string,
): HTMLElement[] {
  if (!container) return []
  const found: HTMLElement[] = []
  for (const element of container.querySelectorAll<HTMLElement>('[data-stream-turn]')) {
    if (element.dataset['streamTurn'] === turnId) found.push(element)
  }
  return found
}

/** 某一轮的第一个单元（虚拟滚动时带 `data-turn-start`）；未渲染时返回 undefined。 */
export function findTurnStartElement(
  container: ParentNode | null | undefined,
  turnId: string,
): HTMLElement | undefined {
  if (!container) return undefined
  for (const element of container.querySelectorAll<HTMLElement>('[data-turn-start]')) {
    if (element.dataset['streamTurn'] === turnId) return element
  }
  return undefined
}

/** 视口外多渲染几个条目，快速滚动时不会空白。 */
export const UNIT_OVERSCAN = 6

/**
 * 未测量单元的估算高度；真实高度由 measureElement 在渲染后回填。
 * 估得越接近，向上滚动时测量引起的滚动校正就越小。
 */
export function estimateUnitHeight(unit: StreamUnit | undefined): number {
  if (unit === undefined || unit.kind === 'tail') return 120
  const item = unit.items[0]
  if (unit.items.length > 1 || item === undefined) return 240
  if (item.kind === 'activity_group') return 72
  return item.message.role === 'user' ? 96 : 160
}

interface StreamNavigationState {
  readonly scroller: RefObject<HTMLElement | null> | undefined
  readonly indexByTurn: ReadonlyMap<string, number>
  readonly virtualized: boolean
  readonly virtualizer: Pick<Virtualizer<HTMLElement, Element>, 'scrollToIndex'>
}

/** 只滚动对话列自身：`scrollIntoView` 会顺带滚动所有可滚动祖先，可能把整页一起带上去。 */
function scrollTurnIntoContainer(
  container: HTMLElement,
  target: HTMLElement,
  behavior: ScrollBehavior,
): void {
  const top =
    container.scrollTop +
    target.getBoundingClientRect().top -
    container.getBoundingClientRect().top
  container.scrollTo({ top, behavior })
}

/** 跳到某一轮：已渲染时直接滚动；未渲染时先按估算位置跳转，再校正到真实位置。 */
export function scrollTurnInStream(
  state: StreamNavigationState,
  turnId: string,
  behavior: ScrollBehavior = 'smooth',
): void {
  const container = state.scroller?.current
  const target = state.virtualized
    ? findTurnStartElement(container, turnId)
    : findTurnElement(container, turnId)
  if (target !== undefined && container != null) {
    scrollTurnIntoContainer(container, target, behavior)
    return
  }
  if (!state.virtualized) return
  const index = state.indexByTurn.get(turnId)
  if (index === undefined) return
  state.virtualizer.scrollToIndex(index, { align: 'start', behavior: 'auto' })
  const correct = () => {
    const nextContainer = state.scroller?.current
    const element = findTurnStartElement(nextContainer, turnId)
    if (nextContainer != null && element !== undefined) {
      scrollTurnIntoContainer(nextContainer, element, 'auto')
    }
  }
  requestAnimationFrame(() => requestAnimationFrame(correct))
}

/** 由 MessageStream 注册给 TurnRail / FindBar 的轮次定位句柄。 */
export interface TurnScrollHandle {
  scrollToTurn(turnId: string, behavior?: ScrollBehavior): void
  /** 查找用：要求整轮渲染（虚拟滚动时），必要时先滚到该轮。 */
  revealTurn?(turnId: string): void
  /** 查找结束：取消整轮强制渲染。 */
  releaseTurn?(): void
}
