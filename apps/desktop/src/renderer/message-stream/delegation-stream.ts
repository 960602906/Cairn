/**
 * 子 Agent（委派）面板的消息流契约：只展示该 child run 自己的对话，不泄漏主会话的卡片与状态。
 */
import type { LiveMessageView, SessionView } from '@cairn/core'
import type { AutoFixStatus } from '@cairn/protocol'
import { sessionAutoFixHandoffs, type SessionAutoFixHandoff } from '../auto-fix-handoff.js'
import { NONE } from './model.js'

export function isDelegationStream(scopedRunId: string | undefined): scopedRunId is string {
  return scopedRunId !== undefined
}

/** 主会话的自动修复交接卡不能出现在子 Agent 面板。 */
export function streamAutoFixHandoffs(
  view: SessionView | undefined,
  autofix: AutoFixStatus | undefined,
  scopedRunId: string | undefined,
): readonly SessionAutoFixHandoff[] {
  if (isDelegationStream(scopedRunId) || view === undefined) return NONE
  return sessionAutoFixHandoffs(view, autofix)
}

/** 主会话的待审批只高亮子运行自己的工具调用。 */
export function approvalsAwaitingForStream(
  approvals: readonly { readonly toolCallId: string }[] | undefined,
  view: SessionView | undefined,
  scopedRunId: string | undefined,
): ReadonlySet<string> {
  if (approvals === undefined || approvals.length === 0) return new Set()
  if (!isDelegationStream(scopedRunId)) {
    return new Set(approvals.map((item) => item.toolCallId))
  }
  const scoped = new Set<string>()
  for (const item of approvals) {
    if (view?.tools[item.toolCallId]?.runId === scopedRunId) scoped.add(item.toolCallId)
  }
  return scoped
}

/** 流式增量只属于当前面板监视的那条子运行。 */
export function liveMessagesForStream(
  live: readonly LiveMessageView[],
  scopedRunId: string | undefined,
): readonly LiveMessageView[] {
  if (!isDelegationStream(scopedRunId)) return live
  return live.filter((message) => message.runId === scopedRunId)
}

/** 主会话级分隔（压缩、省略、目标卡片、结果条、根运行指示）不进入子 Agent 面板。 */
export function showMainSessionStreamChrome(scopedRunId: string | undefined): boolean {
  return !isDelegationStream(scopedRunId)
}
