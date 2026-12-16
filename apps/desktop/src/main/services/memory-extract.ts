/**
 * 自动提取的纯输入逻辑（M10-02）：从会话事件里取「最近一个成功的交互根轮次」。
 *
 * 只处理根运行（没有 `parentRunId`）且模式为 `interactive` 的 `turn.completed`：委派子运行、
 * 无人值守与计划轮不进入自动提取。模型与 Agent 以该运行的 `run.created` 为准。
 */
import { memoryContentFingerprint } from '@cairn/core'
import {
  EventTypes,
  MemoryScopes,
  MemorySources,
  type ContentPart,
  type MemoryScope,
  type MemorySource,
  type ModelRef,
  type PersistedEvent,
  type RunAgentRef,
} from '@cairn/protocol'

export function memoryRejectionKey(
  scope: MemoryScope,
  content: string,
  sessionId?: string,
  projectId?: string,
) {
  return {
    scope,
    contentHash: memoryContentFingerprint(content),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(projectId === undefined ? {} : { projectId }),
  }
}

export function isBackgroundExtractSource(source: MemorySource | undefined): boolean {
  return source === MemorySources.EXTRACT || source === MemorySources.COMPACTION_EXTRACT
}

/** 后台自动提取：project 新增事实低风险直接生效；global/session/更正记忆进记忆面板待审批。 */
export function shouldAutoConfirmExtract(
  source: MemorySource | undefined,
  scope: MemoryScope,
  correctsMemoryId: string | undefined,
): boolean {
  return (
    isBackgroundExtractSource(source) &&
    scope === MemoryScopes.PROJECT &&
    correctsMemoryId === undefined
  )
}

export interface MemoryExtractTurnInput {
  readonly runId: string
  readonly turnId: string
  readonly agent: RunAgentRef
  readonly model: ModelRef
  readonly mode: 'interactive' | 'unattended'
  readonly userText: string
  readonly assistantText: string
}

interface RunInfo {
  readonly agent: RunAgentRef
  readonly model: ModelRef
  readonly mode: 'interactive' | 'unattended'
}

function textOf(content: readonly ContentPart[]): string {
  return content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
}

/**
 * 最近一个成功的交互根轮次；没有用户文字、没有根运行记录或这一轮没有完成时返回 undefined。
 * 同一会话的委派子运行事件带 `parentRunId`，不会覆盖父轮次的材料。
 */
export function memoryExtractTurnInput(
  events: readonly PersistedEvent[],
): MemoryExtractTurnInput | undefined {
  const runs = new Map<string, RunInfo>()
  const assistants = new Map<string, string[]>()
  const users = new Map<string, string>()
  let last: MemoryExtractTurnInput | undefined
  for (const event of events) {
    switch (event.type) {
      case EventTypes.RUN_CREATED: {
        if (event.parentRunId === undefined) {
          runs.set(event.runId, {
            agent: event.payload.agent,
            model: event.payload.model,
            mode: event.payload.mode,
          })
        }
        break
      }
      case EventTypes.MESSAGE_USER: {
        if (event.parentRunId === undefined) users.set(event.runId, textOf(event.payload.content))
        break
      }
      case EventTypes.MESSAGE_ASSISTANT_COMPLETED: {
        if (event.parentRunId !== undefined || event.payload.incomplete || !event.turnId) break
        const list = assistants.get(event.turnId) ?? []
        list.push(textOf(event.payload.content))
        assistants.set(event.turnId, list)
        break
      }
      case EventTypes.TURN_COMPLETED: {
        if (event.parentRunId !== undefined || !event.turnId) break
        const run = runs.get(event.runId)
        if (!run) break
        const userText = (users.get(event.runId) ?? '').trim()
        users.delete(event.runId)
        if (!userText) break
        last = {
          runId: event.runId,
          turnId: event.turnId,
          agent: run.agent,
          model: run.model,
          mode: run.mode,
          userText,
          assistantText: (assistants.get(event.turnId) ?? [])
            .filter((text) => text.trim() !== '')
            .join('\n'),
        }
        break
      }
      default:
        break
    }
  }
  return last
}
