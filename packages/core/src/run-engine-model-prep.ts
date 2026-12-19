/** 模型调用前的历史整理与压缩（M11-06 从 run-engine.ts 拆出）。 */
import type { CanonicalMessage, EventPayload } from '@cairn/protocol'
import {
  isSessionBrief,
  placeSessionBrief,
  sessionBriefMessage,
  SESSION_BRIEF_PREFIX,
} from './brief.js'
import {
  SUMMARY_PREFIX,
  compactionEventPayload,
  compactConversation,
  estimateOverhead,
} from './compaction.js'
import type { RuntimeToolSpec } from './runtime.js'
import type { RunEngineRuntimeEmit } from './run-engine-runtime-events.js'
import { type RunEngineOptions } from './run-engine-support.js'
import { EventTypes } from '@cairn/protocol'

export type RunEngineModelPrepContext = {
  readonly options: RunEngineOptions
  systemPrompt: () => string
  tools: () => readonly RuntimeToolSpec[]
  now: () => number
  emit: RunEngineRuntimeEmit
  forceCompact: () => boolean
  setForceCompact: (value: boolean) => void
  lastCompaction: () => EventPayload<'context.compacted'> | undefined
  setLastCompaction: (value: EventPayload<'context.compacted'> | undefined) => void
  userTurnIds: () => string[]
  summary: () => Extract<CanonicalMessage, { role: 'summary' }> | undefined
  setSummary: (value: Extract<CanonicalMessage, { role: 'summary' }> | undefined) => void
  setUserTurnIds: (ids: string[]) => void
}

function budget(ctx: RunEngineModelPrepContext) {
  return {
    contextWindow: ctx.options.model.profile.contextWindow,
    maxOutputTokens: ctx.options.model.profile.maxOutputTokens,
    overheadTokens: estimateOverhead(ctx.systemPrompt(), ctx.tools()),
  }
}

/** 把轮次 id 补回运行时历史里的用户消息。没有改动时返回原数组。 */
export function attachTurns(ctx: RunEngineModelPrepContext, messages: readonly CanonicalMessage[]) {
  let userIndex = 0
  let changed = false
  const userTurnIds = ctx.userTurnIds()
  const next = messages.map((message) => {
    if (message.role === 'summary') {
      if (!isSessionBrief(message)) ctx.setSummary(message)
      return message
    }
    if (message.role !== 'user') return message
    const body = message.content.find((part) => part.type === 'text')?.text ?? ''
    if (
      message.content.length === 1 &&
      message.content[0]?.type === 'text' &&
      body.startsWith(SESSION_BRIEF_PREFIX)
    ) {
      changed = true
      return sessionBriefMessage(body.slice(SESSION_BRIEF_PREFIX.length), message.ts)
    }
    const summary = ctx.summary()
    if (
      summary &&
      message.content.length === 1 &&
      message.content[0]?.type === 'text' &&
      body.startsWith(SUMMARY_PREFIX)
    ) {
      changed = true
      return summary
    }
    const turnId = message.turnId ?? userTurnIds[userIndex]
    userIndex += 1
    if (!turnId || message.turnId === turnId) return message
    changed = true
    return { ...message, turnId }
  })
  return changed ? next : messages
}

export function remember(
  ctx: RunEngineModelPrepContext,
  messages: readonly CanonicalMessage[],
): void {
  const userTurnIds: string[] = []
  let summary: Extract<CanonicalMessage, { role: 'summary' }> | undefined
  let lastCompaction: EventPayload<'context.compacted'> | undefined
  for (const message of messages) {
    if (message.role === 'summary') {
      if (!isSessionBrief(message)) {
        summary = message
        lastCompaction = {
          summary: message.content,
          coversTurns: [message.coversTurns[0], message.coversTurns[1]],
        }
      }
    } else if (message.role === 'user' && message.turnId) userTurnIds.push(message.turnId)
  }
  ctx.setUserTurnIds(userTurnIds)
  ctx.setSummary(summary)
  ctx.setLastCompaction(lastCompaction)
}

async function withBrief(
  ctx: RunEngineModelPrepContext,
  messages: readonly CanonicalMessage[],
): Promise<readonly CanonicalMessage[]> {
  const load = ctx.options.sessionBrief
  if (!load) return messages
  try {
    const brief = await load()
    if (brief === undefined) return messages
    return placeSessionBrief(messages, brief, ctx.now())
  } catch {
    return messages
  }
}

function notifyModelCall(
  ctx: RunEngineModelPrepContext,
  snapshotCtx: {
    readonly systemPrompt: string
    readonly messages: readonly CanonicalMessage[]
  },
  turnId: string | undefined,
  stepId: string | undefined,
): void {
  const callback = ctx.options.onModelCall
  if (!callback) return
  const report = (error: unknown) => ctx.options.onModelCallError?.(error)
  const compaction = ctx.lastCompaction()
  try {
    const outcome = callback({
      runId: ctx.options.runId,
      ...(ctx.options.parentRunId ? { parentRunId: ctx.options.parentRunId } : {}),
      ...(turnId ? { turnId } : {}),
      ...(stepId ? { stepId } : {}),
      agent: ctx.options.agent,
      model: ctx.options.model,
      systemPrompt: snapshotCtx.systemPrompt,
      messages: snapshotCtx.messages,
      tools: ctx.tools(),
      ...(compaction ? { compaction } : {}),
    })
    if (outcome instanceof Promise) void outcome.catch(report)
  } catch (error) {
    report(error)
  }
}

export async function beforeModelCall(
  ctx: RunEngineModelPrepContext,
  callCtx: {
    readonly systemPrompt: string
    readonly messages: readonly CanonicalMessage[]
  },
  turnId: string | undefined,
  stepId: string | undefined,
): Promise<{ readonly systemPrompt: string; readonly messages: readonly CanonicalMessage[] }> {
  try {
    const attached = attachTurns(ctx, callCtx.messages)
    const messages = await withBrief(ctx, attached)
    const outcome = await compactConversation({
      messages,
      budget: budget(ctx),
      force: ctx.forceCompact(),
      ...(ctx.options.summarize ? { summarize: ctx.options.summarize } : {}),
      now: ctx.now(),
    })
    ctx.setForceCompact(false)
    if (outcome.kind === 'none') {
      const result =
        messages === callCtx.messages ? callCtx : { systemPrompt: callCtx.systemPrompt, messages }
      notifyModelCall(ctx, result, turnId, stepId)
      return result
    }
    remember(ctx, outcome.messages)
    const compaction = compactionEventPayload(outcome)
    ctx.setLastCompaction(compaction)
    ctx.emit(EventTypes.CONTEXT_COMPACTED, compaction)
    const result = { systemPrompt: callCtx.systemPrompt, messages: outcome.messages }
    notifyModelCall(ctx, result, turnId, stepId)
    return result
  } catch {
    ctx.setForceCompact(false)
    notifyModelCall(ctx, callCtx, turnId, stepId)
    return callCtx
  }
}

export async function prepareHistoryWithBrief(
  ctx: RunEngineModelPrepContext,
  history: readonly CanonicalMessage[],
): Promise<readonly CanonicalMessage[]> {
  return withBrief(ctx, history)
}

export { budget as modelCallBudget }
