/** 运行时事件与轮次收尾（M11-06 从 run-engine.ts 拆出）。 */
import type { ErrorInfo, EventPayload, EventType, RunLimits, RunState } from '@cairn/protocol'
import { extractThinkContent } from './think-tags.js'
import { billedTokens, estimateCost } from './usage.js'
import type { RuntimeEvent, RuntimeSession, RuntimeToolResult } from './runtime.js'
import {
  isRepetitionLoopInText,
  REPETITION_LOOP_CODE,
  sanitizeRepetitionLoopContent,
  textFromContentParts,
} from './repetition-loop.js'
import {
  CONTEXT_OVERFLOW_CODE,
  DEFAULT_RETRY_POLICY,
  RunEngineErrorCode,
  type RunEngineOptions,
  type TurnContext,
} from './run-engine-support.js'
import { EventTypes } from '@cairn/protocol'

export type RunEngineRuntimeEmit = <T extends EventType>(type: T, payload: EventPayload<T>) => void

export type RunEngineRuntimeContext = {
  readonly options: RunEngineOptions
  readonly limits: RunLimits
  state: () => RunState
  turn: () => TurnContext | undefined
  session: () => RuntimeSession | undefined
  now: () => number
  createId: () => string
  emit: RunEngineRuntimeEmit
  transition: (to: RunState) => void
  abortSession: (reason: 'limit') => void
}

export function shouldRetry(
  ctx: RunEngineRuntimeContext,
  turn: TurnContext,
  event: Extract<RuntimeEvent, { type: 'loop.ended' }>,
): boolean {
  const policy = ctx.options.retry ?? DEFAULT_RETRY_POLICY
  return (
    event.outcome === 'failed' &&
    event.retryable === true &&
    event.error?.code !== REPETITION_LOOP_CODE &&
    !turn.repetitionLoop &&
    ctx.session()?.retry !== undefined &&
    !turn.abortReason &&
    !turn.limitHit &&
    turn.retries < policy.maxRetries
  )
}

export function shouldRetryOverflow(
  ctx: RunEngineRuntimeContext,
  turn: TurnContext,
  event: Extract<RuntimeEvent, { type: 'loop.ended' }>,
): boolean {
  return (
    event.outcome === 'failed' &&
    event.error?.code === CONTEXT_OVERFLOW_CODE &&
    turn.overflowRetries === 0 &&
    ctx.session()?.retry !== undefined &&
    !turn.abortReason &&
    !turn.limitHit
  )
}

export function exceededLimit(
  ctx: RunEngineRuntimeContext,
  turn: TurnContext,
): keyof RunLimits | undefined {
  const limits = ctx.limits
  if (limits.maxStepsPerTurn !== undefined && turn.steps >= limits.maxStepsPerTurn) {
    return 'maxStepsPerTurn'
  }
  if (
    limits.maxConsecutiveToolErrors !== undefined &&
    turn.toolErrors >= limits.maxConsecutiveToolErrors
  ) {
    return 'maxConsecutiveToolErrors'
  }
  if (limits.maxTurnDurationMs !== undefined && activeMs(ctx, turn) >= limits.maxTurnDurationMs) {
    return 'maxTurnDurationMs'
  }
  if (limits.maxTokensPerTurn !== undefined && turn.tokens >= limits.maxTokensPerTurn) {
    return 'maxTokensPerTurn'
  }
  if (
    limits.maxCostPerTurn !== undefined &&
    ctx.options.model.profile.pricing &&
    turn.cost >= limits.maxCostPerTurn
  ) {
    return 'maxCostPerTurn'
  }
  return undefined
}

export function activeMs(ctx: RunEngineRuntimeContext, turn: TurnContext): number {
  const now = ctx.now()
  const waiting = turn.approvalSince === undefined ? 0 : now - turn.approvalSince
  return Math.max(0, now - turn.startedAt - turn.approvalMs - waiting)
}

export function countToolResult(turn: TurnContext, status: RuntimeToolResult['status']): void {
  if (status === 'ok') turn.toolErrors = 0
  else if (status === 'error') turn.toolErrors += 1
}

export function savePartial(ctx: RunEngineRuntimeContext, turn: TurnContext): void {
  const step = turn.step
  if (!step || step.completed || turn.messageId === undefined || turn.repetitionLoop) return
  const parsed = extractThinkContent(step.text)
  if (isRepetitionLoopInText(parsed.text)) {
    step.completed = true
    return
  }
  step.completed = true
  const reasoningText = [step.reasoning, parsed.reasoning]
    .filter((s) => s.trim() !== '')
    .join('\n\n')
  const content = parsed.text === '' ? [] : [{ type: 'text' as const, text: parsed.text }]
  ctx.emit(EventTypes.MESSAGE_ASSISTANT_COMPLETED, {
    messageId: turn.messageId,
    content,
    ...(reasoningText === ''
      ? {}
      : { reasoning: { text: reasoningText, providerId: step.model.providerId } }),
    model: step.model,
    incomplete: true,
  })
}

export function failTurn(ctx: RunEngineRuntimeContext, error: ErrorInfo, retryable: boolean): void {
  ctx.transition('failed')
  ctx.emit(EventTypes.TURN_FAILED, { error, retryable })
}

export function endTurn(
  ctx: RunEngineRuntimeContext,
  turn: TurnContext,
  event: Extract<RuntimeEvent, { type: 'loop.ended' }>,
  fallbackCode: string = RunEngineErrorCode.ModelUnknown,
): void {
  if (turn.ended) return
  turn.ended = true
  if (!turn.repetitionLoop) savePartial(ctx, turn)
  turn.step = undefined
  const durationMs = Math.max(0, ctx.now() - turn.startedAt)
  if (turn.repetitionLoop) {
    failTurn(ctx, event.error ?? { code: REPETITION_LOOP_CODE }, false)
    return
  }
  if (turn.abortReason || (event.outcome === 'aborted' && !turn.limitHit)) {
    if (ctx.state() !== 'aborting') ctx.transition('aborting')
    ctx.transition('idle')
    ctx.emit(EventTypes.TURN_ABORTED, { reason: turn.abortReason ?? 'shutdown' })
    return
  }
  if (turn.limitHit) {
    const limit = turn.limitHit
    ctx.emit(EventTypes.TURN_LIMIT_REACHED, { limit, value: ctx.limits[limit] ?? 0 })
    failTurn(ctx, { code: RunEngineErrorCode.LimitReached, params: { limit } }, true)
    return
  }
  if (event.outcome === 'failed') {
    failTurn(ctx, event.error ?? { code: fallbackCode }, event.retryable ?? false)
    return
  }
  if (ctx.state() === 'tooling') ctx.transition('thinking')
  ctx.transition('completed')
  turn.completedOk = true
  ctx.emit(EventTypes.TURN_COMPLETED, { durationMs })
}

export function onRuntimeEvent(ctx: RunEngineRuntimeContext, event: RuntimeEvent): void {
  const turn = ctx.turn()
  if (!turn || turn.ended) return
  switch (event.type) {
    case EventTypes.STEP_STARTED: {
      if (turn.limitHit) return
      const limit = exceededLimit(ctx, turn)
      if (limit) {
        turn.limitHit = limit
        ctx.abortSession('limit')
        return
      }
      turn.steps += 1
      turn.step = {
        stepId: ctx.createId(),
        startedAt: ctx.now(),
        model: event.model,
        text: '',
        reasoning: '',
        completed: false,
      }
      turn.messageId = undefined
      if (ctx.state() === 'tooling') ctx.transition('thinking')
      ctx.emit(EventTypes.STEP_STARTED, { model: event.model })
      return
    }
    case 'text.delta':
    case 'reasoning.delta': {
      if (!turn.step) return
      turn.messageId ??= ctx.createId()
      if (event.type === 'text.delta') turn.step.text += event.text
      else turn.step.reasoning += event.text
      const type =
        event.type === 'text.delta'
          ? EventTypes.MESSAGE_ASSISTANT_DELTA
          : EventTypes.MESSAGE_REASONING_DELTA
      ctx.emit(type, { messageId: turn.messageId, text: event.text })
      return
    }
    case 'message.completed': {
      if (!turn.step) return
      const { reasoning, toolCalls, model } = event.message
      let content = [...event.message.content]
      const body = textFromContentParts(content)
      if (isRepetitionLoopInText(body)) {
        if (toolCalls && toolCalls.length > 0) {
          content = sanitizeRepetitionLoopContent(content)
        } else {
          turn.repetitionLoop = true
          turn.step.completed = true
          return
        }
      }
      turn.step.completed = true
      turn.messageId ??= ctx.createId()
      ctx.emit(EventTypes.MESSAGE_ASSISTANT_COMPLETED, {
        messageId: turn.messageId,
        content,
        ...(reasoning ? { reasoning } : {}),
        ...(toolCalls ? { toolCalls } : {}),
        model,
      })
      return
    }
    case EventTypes.STEP_COMPLETED: {
      const step = turn.step
      if (!step) return
      savePartial(ctx, turn)
      ctx.emit(EventTypes.STEP_COMPLETED, {
        model: step.model,
        finishReason: event.finishReason,
        durationMs: Math.max(0, ctx.now() - step.startedAt),
        ...(event.usage ? { usage: event.usage } : {}),
      })
      if (event.usage) {
        ctx.emit(EventTypes.USAGE_REPORTED, { model: step.model, usage: event.usage })
        turn.tokens += billedTokens(event.usage)
        const pricing = ctx.options.model.profile.pricing
        if (pricing) turn.cost += estimateCost(event.usage, pricing)
      }
      turn.step = undefined
      turn.messageId = undefined
      return
    }
    case 'loop.ended': {
      if (event.error?.code === REPETITION_LOOP_CODE) turn.repetitionLoop = true
      const overflow = shouldRetryOverflow(ctx, turn, event)
      const retryable = !overflow && shouldRetry(ctx, turn, event)
      if (retryable || overflow) {
        savePartial(ctx, turn)
        turn.step = undefined
        if (overflow) {
          turn.overflowRetries += 1
          turn.overflowPending = true
        }
        turn.retryPending = event
        return
      }
      if (
        event.outcome === 'completed' &&
        !turn.abortReason &&
        !turn.limitHit &&
        ctx.options.beforeStop !== undefined
      ) {
        turn.stopPending = event
        return
      }
      endTurn(ctx, turn, event)
      return
    }
  }
}
