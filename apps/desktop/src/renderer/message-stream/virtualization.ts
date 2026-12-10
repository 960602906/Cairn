/**
 * 消息列表虚拟滚动（M11-02）：以「轮次」为单位切分渲染条目，并提供轮次定位工具。
 *
 * 虚拟化的边界只依赖纯数据：`groupMessages` 产出的条目按 `turnId` 连续分组；没有 `turnId`
 * 的历史消息各自成组。DOM 侧用 `data-stream-turn` 标记每组，供查找与无障碍逻辑复用。
 */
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

function itemKey(item: RenderItem): string {
  return item.kind === 'message' ? `message:${item.message.messageId}` : `group:${item.key}`
}

/** 按轮次切分（保持原顺序）。同一轮非连续出现时也会拆成多个单元，避免打乱顺序。 */
export function groupItemsByTurn(items: readonly RenderItem[]): StreamItemsUnit[] {
  const units: StreamItemsUnit[] = []
  for (const item of items) {
    const turnId = item.kind === 'message' ? item.message.turnId : item.turnId
    let group = units.at(-1)
    if (turnId === undefined || group === undefined || group.turnId !== turnId) {
      group = {
        kind: 'items',
        key: `${turnId === undefined ? itemKey(item) : turnId}:${units.length}`,
        turnId,
        items: [],
      }
      units.push(group)
    }
    ;(group.items as RenderItem[]).push(item)
  }
  return units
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
  if (!container) return undefined
  for (const element of container.querySelectorAll<HTMLElement>('[data-stream-turn]')) {
    if (element.dataset['streamTurn'] === turnId) return element
  }
  return undefined
}

/** 由 MessageStream 注册给 TurnRail / FindBar 的轮次定位句柄。 */
export interface TurnScrollHandle {
  scrollToTurn(turnId: string, behavior?: ScrollBehavior): void
}
