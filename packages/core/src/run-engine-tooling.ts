/** 工具调用与审批等待（M11-06 从 run-engine.ts 拆出）。 */
import type { ErrorInfo, EventPayload, EventType, RunState } from '@cairn/protocol'
import type { ToolCallObserver, ToolOutcome } from './tool-pipeline.js'
import type { AbortSignalLike, RuntimeToolCall, RuntimeToolResult } from './runtime.js'
import {
  countToolResult,
  type RunEngineRuntimeEmit,
  type RunEngineRuntimeContext,
} from './run-engine-runtime-events.js'
import {
  noTools,
  toOutcome,
  type RunEngineOptions,
  type TurnContext,
} from './run-engine-support.js'
import { EventTypes, RunStates } from '@cairn/protocol'

export type RunEngineToolingContext = RunEngineRuntimeContext & {
  readonly options: RunEngineOptions
  state: () => RunState
  turn: () => TurnContext | undefined
  now: () => number
  emit: RunEngineRuntimeEmit
  transition: (to: RunState) => void
}

export type ToolingApprovalState = { approvalsPending: number }

export async function beforeToolCall(
  ctx: RunEngineToolingContext,
  call: RuntimeToolCall,
): Promise<{ readonly action: 'allow' }> {
  if (ctx.state() === 'thinking') ctx.transition('tooling')
  ctx.emit(EventTypes.TOOL_REQUESTED, { toolCallId: call.id, name: call.name, input: call.input })
  return { action: 'allow' }
}

export async function executeToolCall(
  ctx: RunEngineToolingContext,
  approval: ToolingApprovalState,
  call: RuntimeToolCall,
  signal: AbortSignalLike,
  awaitingApproval: (waiting: boolean) => void,
): Promise<RuntimeToolResult> {
  let startedAt: number | undefined
  const pipeline = ctx.options.toolPipeline
  let started = false
  const start = (sandbox?: Parameters<ToolCallObserver['started']>[0]) => {
    if (started) return
    started = true
    startedAt = ctx.now()
    ctx.emit(EventTypes.TOOL_STARTED, { toolCallId: call.id, ...(sandbox ? { sandbox } : {}) })
  }
  let outcome: ToolOutcome
  if (pipeline) {
    const observer: ToolCallObserver = {
      started: start,
      output: (text, stream) =>
        ctx.emit(EventTypes.TOOL_OUTPUT_DELTA, { toolCallId: call.id, stream, text }),
      awaitingApproval,
      ...(ctx.turn() ? { turnId: ctx.turn()!.turnId } : {}),
      emit: (type, payload) => ctx.emit(type as EventType, payload as EventPayload<EventType>),
    }
    outcome = await pipeline.run(call, signal, observer)
  } else {
    start()
    outcome = toOutcome(
      await (ctx.options.executeTool ?? noTools)(call, signal),
      !!ctx.options.executeTool,
    )
  }
  const toolCallId = call.id
  const turn = ctx.turn()
  switch (outcome.status) {
    case 'ok':
      ctx.emit(EventTypes.TOOL_COMPLETED, {
        toolCallId,
        // 落库事件只保留 blobRef（ADR-0052）；base64 data 仅留在内存态结果里交给模型。
        output: outcome.content.map((part) =>
          part.type === 'image' && part.data !== undefined
            ? { type: 'image', blobRef: part.blobRef, mimeType: part.mimeType }
            : part,
        ),
        ...(outcome.truncated ? { truncated: true } : {}),
        durationMs: Math.max(0, ctx.now() - (startedAt ?? ctx.now())),
        ...(outcome.display ? { display: outcome.display } : {}),
        ...(outcome.loadedSkill ? { skill: outcome.loadedSkill } : {}),
      })
      if (outcome.effects) {
        for (const effect of outcome.effects) ctx.emit(effect.type, effect.payload)
      }
      break
    case 'cancelled':
      ctx.emit(EventTypes.TOOL_CANCELLED, {
        toolCallId,
        reason: turn?.abortReason === 'shutdown' ? 'shutdown' : 'user',
      })
      break
    default:
      ctx.emit(EventTypes.TOOL_FAILED, { toolCallId, error: outcome.error })
  }
  if (turn) countToolResult(turn, outcome.status)
  return {
    status: outcome.status,
    content: outcome.content,
    ...(outcome.status === 'ok' && outcome.stopLoop ? { stopLoop: true } : {}),
  }
}

export function toolCallRejected(
  ctx: RunEngineToolingContext,
  turn: TurnContext,
  call: RuntimeToolCall,
  error: ErrorInfo,
): void {
  if (turn.ended) return
  if (ctx.state() === 'thinking') ctx.transition('tooling')
  ctx.emit(EventTypes.TOOL_REQUESTED, { toolCallId: call.id, name: call.name, input: call.input })
  ctx.emit(EventTypes.TOOL_FAILED, { toolCallId: call.id, error })
  countToolResult(turn, 'error')
}

export function createAwaitingApproval(
  ctx: RunEngineToolingContext,
  approval: ToolingApprovalState,
): (waiting: boolean) => void {
  return (waiting: boolean) => {
    approval.approvalsPending += waiting ? 1 : -1
    const turn = ctx.turn()
    if (turn && waiting && approval.approvalsPending === 1) turn.approvalSince = ctx.now()
    if (turn && !waiting && approval.approvalsPending === 0 && turn.approvalSince !== undefined) {
      turn.approvalMs += ctx.now() - turn.approvalSince
      turn.approvalSince = undefined
    }
    if (waiting && approval.approvalsPending === 1 && ctx.state() === 'tooling') {
      ctx.transition(RunStates.AWAITING_APPROVAL)
    } else if (
      !waiting &&
      approval.approvalsPending === 0 &&
      ctx.state() === RunStates.AWAITING_APPROVAL
    ) {
      ctx.transition('tooling')
    }
  }
}
