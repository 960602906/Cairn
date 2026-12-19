/**
 * 子 Agent（委派）面板的消息流契约：只展示该 child run 自己的对话，不泄漏主会话的卡片与状态。
 */
import type { DelegationView, LiveMessageView, SessionView } from '@cairn/core'

const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

export function isDelegationStream(scopedRunId: string | undefined): scopedRunId is string {
  return scopedRunId !== undefined
}

/** 该 `runId` 是否属于委派子运行（有 `parentRunId` 或已登记在 `delegations`）。 */
export function isDelegatedChildRun(
  runId: string,
  runs: SessionView['runs'] | undefined,
  delegations?: readonly DelegationView[],
): boolean {
  const run = runs?.[runId]
  if (run?.parentRunId !== undefined) return true
  return delegations?.some((item) => item.childRunId === runId) ?? false
}

/** 主会话消息流只展示根运行；子 Agent 面板单独 scoped。 */
export function isRootStreamRun(
  runId: string,
  runs: SessionView['runs'] | undefined,
  delegations?: readonly DelegationView[],
): boolean {
  return !isDelegatedChildRun(runId, runs, delegations)
}

/** 主会话的待审批只高亮子运行自己的工具调用。 */
export function approvalsAwaitingForStream(
  approvals: readonly { readonly toolCallId: string }[] | undefined,
  view: SessionView | undefined,
  scopedRunId: string | undefined,
): ReadonlySet<string> {
  if (approvals === undefined || approvals.length === 0) return EMPTY_STRING_SET
  if (!isDelegationStream(scopedRunId)) {
    return new Set(approvals.map((item) => item.toolCallId))
  }
  const scoped = new Set<string>()
  for (const item of approvals) {
    if (view?.tools[item.toolCallId]?.runId === scopedRunId) scoped.add(item.toolCallId)
  }
  return scoped
}

/** 流式增量：子面板只看 scoped 子运行；主会话排除委派子运行的实时正文。 */
export function liveMessagesForStream(
  live: readonly LiveMessageView[],
  scopedRunId: string | undefined,
  runs?: SessionView['runs'],
  delegations?: readonly DelegationView[],
): readonly LiveMessageView[] {
  if (isDelegationStream(scopedRunId)) {
    return live.filter((message) => message.runId === scopedRunId)
  }
  if (runs === undefined && delegations === undefined) return live
  return live.filter((message) => isRootStreamRun(message.runId, runs, delegations))
}

/** 主会话级分隔（压缩、省略、目标卡片、结果条、根运行指示）不进入子 Agent 面板。 */
export function showMainSessionStreamChrome(scopedRunId: string | undefined): boolean {
  return !isDelegationStream(scopedRunId)
}
