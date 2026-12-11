/**
 * 消息流的数据派生（M11-06 从 `MessageStream.tsx` 拆出）：消息过滤、分组、轮次编号与实时消息。
 *
 * 只根据 `SessionView` 与 scopedRunId 计算，不读取 store。
 */
import { useMemo } from 'react'
import type { LiveMessageView, MessageView, SessionView } from '@cairn/core'
import { isRootStreamRun, liveMessagesForStream } from './delegation-stream.js'
import { useEnteringIds } from './hooks.js'
import {
  groupMessages,
  isStreamMessage,
  NO_MESSAGES,
  normalizeAssistantThinkTags,
} from './model.js'

const NO_LIVE: readonly LiveMessageView[] = []

export function useStreamData(view: SessionView | undefined, scopedRunId: string | undefined) {
  const viewMessages = view?.messages
  const viewRuns = view?.runs
  const viewRunOrder = view?.runOrder
  const viewDelegations = view?.delegations
  const messages = useMemo<readonly MessageView[]>(
    () =>
      viewMessages
        ?.filter((message) => isStreamMessage(message, viewRuns, scopedRunId, viewDelegations))
        .map(normalizeAssistantThinkTags) ?? NO_MESSAGES,
    [viewMessages, viewRuns, scopedRunId, viewDelegations],
  )
  const groupedItems = useMemo(() => groupMessages(messages), [messages])
  const rootMessages = useMemo(
    () =>
      scopedRunId === undefined
        ? messages.filter((message) => isRootStreamRun(message.runId, viewRuns, viewDelegations))
        : messages,
    [messages, viewRuns, viewDelegations, scopedRunId],
  )
  const turns = useMemo(() => {
    const numbers = new Map<string, number>()
    for (const message of rootMessages) {
      if (message.turnId !== undefined && !numbers.has(message.turnId)) {
        numbers.set(message.turnId, numbers.size + 1)
      }
    }
    return numbers
  }, [rootMessages])
  const turnStarts = useMemo(() => {
    const seen = new Set<string>()
    const starts = new Set<string>()
    for (const message of rootMessages) {
      if (message.role !== 'user' || message.turnId === undefined) continue
      if (seen.has(message.turnId)) continue
      seen.add(message.turnId)
      starts.add(message.messageId)
    }
    return starts
  }, [rootMessages])
  const viewLive = view?.live
  const live = useMemo(() => {
    if (viewLive === undefined || Object.keys(viewLive).length === 0) return NO_LIVE
    const sorted = Object.values(viewLive).sort((a, b) => a.startedAt - b.startedAt)
    return liveMessagesForStream(sorted, scopedRunId, viewRuns, viewDelegations)
  }, [viewLive, scopedRunId, viewRuns, viewDelegations])
  const enteringIds = useEnteringIds(messages, live)
  return {
    viewMessages,
    viewRuns,
    viewRunOrder,
    messages,
    groupedItems,
    rootMessages,
    turns,
    turnStarts,
    live,
    enteringIds,
  }
}
