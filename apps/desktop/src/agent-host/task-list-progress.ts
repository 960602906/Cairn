/**
 * 待办列表的内存镜像与自动进度（ADR-0038）。
 *
 * 镜像：工具成功后同步列表，使同一轮里的后续调用按最新状态校验；跨轮的正确性由主进程每次
 * `host.prompt` 发来的投影快照保证。
 *
 * 自动进度：弱模型常把进度攒到最后一次报 `done`，界面看起来从「未开始」直接跳到「已完成」。
 * 宿主在根运行开始一个工作类工具时，把当前列表的第一个未开始项标为进行中，并通过运行发出
 * 真实的 `tasklist.item.updated`（主进程落库、可回放）。模型显式报过进行中时不重复标记。
 */
import type {
  ActivePlan,
  ActiveTaskList,
  TaskItem,
  TaskItemUpdateStatus,
  UnsequencedEvent,
} from '@cairn/protocol'
import {
  ASK_USER_TOOL,
  FORGET_TOOL,
  isTaskListTool,
  PROPOSE_PLAN_TOOL,
  RECALL_TOOL,
  REMEMBER_TOOL,
  UPDATE_MEMORY_TOOL,
  type AgentRunHandle,
} from '@cairn/core'
import { EventTypes } from '@cairn/protocol'

/** 不触发自动进度的工具：列表 / 计划维护、提问与记忆，不算工作开始。 */
const NON_WORK_TOOLS: ReadonlySet<string> = new Set([
  ASK_USER_TOOL,
  REMEMBER_TOOL,
  FORGET_TOOL,
  UPDATE_MEMORY_TOOL,
  RECALL_TOOL,
  PROPOSE_PLAN_TOOL,
])

export interface TaskListProgress {
  /** 当前列表快照。 */
  all(): readonly ActiveTaskList[]
  /** 用主进程投影覆盖（引导或新的一轮）；计划轮传空数组。 */
  replace(lists: readonly ActiveTaskList[]): void
  /** 新建列表；同一 id 已存在时忽略。 */
  create(list: ActiveTaskList): void
  /** 整体修订条目，保留已有条目的状态与说明。 */
  revise(listId: string, items: readonly TaskItem[]): void
  /** 单个条目的状态；同一张列表最多一项进行中。 */
  update(
    listId: string,
    itemId: string,
    status: TaskItemUpdateStatus,
    note: string | undefined,
  ): void
  /** 转发 `host.event` 之前调用：开始工作类工具时自动推进进度。 */
  handleEvent(event: UnsequencedEvent): void
}

export function createTaskListProgress(options: {
  /** 当前根运行；没有运行时（初始化中或已退出）不自动推进。 */
  readonly run: () => Pick<AgentRunHandle, 'emitEvent'> | undefined
  /** 正在执行的已批准计划；执行中时优先推进计划关联列表。 */
  readonly activePlan: () => ActivePlan | undefined
}): TaskListProgress {
  let lists: ActiveTaskList[] = []
  /** 工具调用 id → 工具名：`tool.started` 不带名字。 */
  const requested = new Map<string, string>()

  const update = (
    listId: string,
    itemId: string,
    status: TaskItemUpdateStatus,
    note: string | undefined,
  ): void => {
    lists = lists.map((list) =>
      list.listId === listId
        ? {
            ...list,
            items: list.items.map((item) => {
              if (item.itemId === itemId) {
                return {
                  ...item,
                  status,
                  ...(note ? { note } : item.note ? { note: item.note } : {}),
                }
              }
              // 一张列表最多一项进行中：开始新项或完成另一项时，旧的进行中项退回未开始。
              if (
                (status === 'in_progress' || status === 'done' || status === 'skipped') &&
                item.status === 'in_progress'
              ) {
                return { ...item, status: 'pending' as const }
              }
              return item
            }),
          }
        : list,
    )
  }

  const unfinished = (list: ActiveTaskList): boolean =>
    list.items.some((item) => item.status === 'pending' || item.status === 'in_progress')

  /** 与界面的 `progressTaskList` 一致：执行中的计划列表优先，否则最近一份仍有未完成项的临时列表。 */
  const progressList = (): ActiveTaskList | undefined => {
    const plan = options.activePlan()
    if (plan) {
      const list = lists.find((entry) => entry.source === 'plan' && entry.planId === plan.planId)
      if (list && unfinished(list)) return list
    }
    for (let index = lists.length - 1; index >= 0; index -= 1) {
      const list = lists[index]!
      if (list.source === 'ad_hoc' && unfinished(list)) return list
    }
    return undefined
  }

  const autoStart = (toolName: string): void => {
    const run = options.run()
    if (!run || isTaskListTool(toolName) || NON_WORK_TOOLS.has(toolName)) return
    const list = progressList()
    if (!list || list.items.some((item) => item.status === 'in_progress')) return
    const next = list.items.find((item) => item.status === 'pending')
    if (!next) return
    update(list.listId, next.itemId, 'in_progress', undefined)
    run.emitEvent(EventTypes.TASKLIST_ITEM_UPDATED, {
      listId: list.listId,
      itemId: next.itemId,
      status: 'in_progress',
    })
  }

  return {
    all: () => lists,
    replace: (next) => {
      lists = [...next]
    },
    create: (list) => {
      if (!lists.some((entry) => entry.listId === list.listId)) lists = [...lists, list]
    },
    revise: (listId, items) => {
      lists = lists.map((list) => {
        if (list.listId !== listId) return list
        const previous = new Map(list.items.map((item) => [item.itemId, item]))
        return {
          ...list,
          items: items.map((item) => {
            const prior = previous.get(item.itemId)
            return {
              itemId: item.itemId,
              title: item.title,
              status: prior?.status ?? 'pending',
              ...(prior?.note ? { note: prior.note } : {}),
            }
          }),
        }
      })
    },
    update,
    handleEvent: (event) => {
      switch (event.type) {
        case EventTypes.TOOL_REQUESTED:
          requested.set(event.payload.toolCallId, event.payload.name)
          break
        case EventTypes.TOOL_STARTED: {
          const name = requested.get(event.payload.toolCallId)
          requested.delete(event.payload.toolCallId)
          if (name !== undefined) autoStart(name)
          break
        }
        case EventTypes.TOOL_COMPLETED:
        case EventTypes.TOOL_FAILED:
        case EventTypes.TOOL_CANCELLED:
          requested.delete(event.payload.toolCallId)
          break
        case EventTypes.TURN_COMPLETED:
        case EventTypes.TURN_ABORTED:
          requested.clear()
          break
        default:
          break
      }
    },
  }
}
