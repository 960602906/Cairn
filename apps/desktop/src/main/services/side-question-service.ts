/**
 * 无污染旁路提问服务（M15-01 `/btw`）：
 * 复用 `auxiliary-model.ts` 执行无工具单轮问答，基于当前会话只读快照回答用户随口一问。
 *
 * - 不写入 `message.user` / `message.assistant.*`，不污染主会话历史，也不改变上下文圆环。
 * - 成功调用后按辅助补全记录 `usage.reported`（`auxiliary: true`）。
 * - 同一会话发起新提问会自动取消该会话尚未完成的旧提问；支持显式 `cancel(requestId)` 与网关关闭 `stop()`。
 */
import type { CredentialProvider } from '@cairn/core'
import {
  EventTypes,
  type HostModelConfig,
  type ModelRef,
  type UnsequencedEvent,
} from '@cairn/protocol'
import { defaultComplete, resolveAuxiliaryModel, type CompleteFn } from './auxiliary-model.js'
import type { SessionEventService } from './event-service.js'
import {
  buildSideQuestionPrompt,
  buildSideQuestionSnapshot,
  SIDE_QUESTION_EVENT_TYPES,
  SIDE_QUESTION_MAX_OUTPUT_TOKENS,
  SIDE_QUESTION_SYSTEM_PROMPT,
} from './side-question.js'

const DEFAULT_TIMEOUT_MS = 30_000

export interface SideQuestionSettings {
  hostModelConfig(model: ModelRef): HostModelConfig | undefined
  credentialRef(model: ModelRef): string | undefined
}

export interface SideQuestionServiceOptions {
  readonly events: Pick<SessionEventService, 'readTypes' | 'publish'>
  readonly settings: SideQuestionSettings
  readonly credentials: Pick<CredentialProvider, 'resolve'>
  /** 可选兜底：当新会话尚未写入事件时从会话记录读取当前模型。 */
  readonly sessionModel?: (sessionId: string) => ModelRef | undefined
  readonly complete?: CompleteFn
  readonly timeoutMs?: number
  readonly now?: () => number
  readonly onError?: (error: unknown) => void
}

export interface SideQuestionRequest {
  readonly sessionId: string
  readonly requestId: string
  readonly question: string
}

export type SideQuestionResult =
  | { readonly status: 'ok'; readonly answer: string }
  | { readonly status: 'cancelled' }
  | {
      readonly status: 'error'
      readonly code: 'no_model' | 'failed'
      readonly detail?: string
    }

export interface SideQuestionService {
  ask(params: SideQuestionRequest): Promise<SideQuestionResult>
  cancel(params: { readonly requestId: string }): void
  stop(): void
}

export function createSideQuestionService(
  options: SideQuestionServiceOptions,
): SideQuestionService {
  const complete = options.complete ?? defaultComplete
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const now = options.now ?? Date.now
  const inFlight = new Map<
    string,
    {
      readonly sessionId: string
      readonly controller: AbortController
      readonly timer: ReturnType<typeof setTimeout>
      timedOut: boolean
    }
  >()
  const bySession = new Map<string, string>()
  let stopped = false

  const cancel = (requestId: string): void => {
    const entry = inFlight.get(requestId)
    if (entry === undefined) return
    inFlight.delete(requestId)
    if (bySession.get(entry.sessionId) === requestId) bySession.delete(entry.sessionId)
    clearTimeout(entry.timer)
    entry.controller.abort()
  }

  const ask = async ({
    sessionId,
    requestId,
    question,
  }: SideQuestionRequest): Promise<SideQuestionResult> => {
    if (stopped) return { status: 'cancelled' }
    const trimmed = question.trim()
    const previous = bySession.get(sessionId)
    if (previous !== undefined) cancel(previous)

    const recorded = options.events.readTypes(sessionId, SIDE_QUESTION_EVENT_TYPES)
    const snapshot = buildSideQuestionSnapshot(
      sessionId,
      recorded,
      options.sessionModel?.(sessionId),
    )
    const model = snapshot.model
    if (model === undefined) return { status: 'error', code: 'no_model' }

    const controller = new AbortController()
    const state = {
      sessionId,
      controller,
      timedOut: false,
      timer: setTimeout(() => {
        state.timedOut = true
        controller.abort()
      }, timeoutMs),
    }
    state.timer.unref?.()
    inFlight.set(requestId, state)
    bySession.set(sessionId, requestId)
    const isCurrent = () => inFlight.get(requestId)?.controller === controller
    const abortedOutcome = (): SideQuestionResult =>
      state.timedOut
        ? { status: 'error', code: 'failed', detail: 'timeout' }
        : { status: 'cancelled' }
    const isAborted = () => stopped || controller.signal.aborted || !isCurrent()

    try {
      const resolved = await resolveAuxiliaryModel(options.settings, options.credentials, model)
      if (isAborted()) return abortedOutcome()
      if (resolved === undefined) return { status: 'error', code: 'no_model' }

      const result = await complete({
        model: resolved,
        systemPrompt: SIDE_QUESTION_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: buildSideQuestionPrompt(snapshot, trimmed) }],
        maxOutputTokens: SIDE_QUESTION_MAX_OUTPUT_TOKENS,
        signal: controller.signal,
      })

      if (isAborted()) return abortedOutcome()
      if (!result.ok) {
        options.onError?.(new Error(result.error.code))
        return { status: 'error', code: 'failed', detail: result.error.code }
      }

      const usageEvent: UnsequencedEvent = {
        v: 1,
        sessionId,
        runId: snapshot.runId,
        ts: now(),
        type: EventTypes.USAGE_REPORTED,
        payload: { model, usage: result.usage, auxiliary: true },
      }
      options.events.publish([usageEvent])
      return { status: 'ok', answer: result.text.trim() }
    } catch (error) {
      if (isAborted()) return abortedOutcome()
      options.onError?.(error)
      return { status: 'error', code: 'failed' }
    } finally {
      clearTimeout(state.timer)
      if (isCurrent()) {
        inFlight.delete(requestId)
        if (bySession.get(sessionId) === requestId) bySession.delete(sessionId)
      }
    }
  }

  return {
    ask,
    cancel({ requestId }) {
      cancel(requestId)
    },
    stop() {
      stopped = true
      for (const requestId of [...inFlight.keys()]) cancel(requestId)
    },
  }
}
