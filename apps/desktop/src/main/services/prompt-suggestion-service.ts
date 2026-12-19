/**
 * 输入框提示建议服务：复用 `auxiliary-model.ts` 的辅助模型调用，用会话当前模型预测用户
 * 下一条可能输入的话。
 *
 * 只在界面请求时生成，不写入对话记录；成功调用后按辅助补全记 `usage.reported`
 * （`auxiliary: true`，计入会话 token 统计，不改上下文圆环）。失败、超时、被取消或输出
 * 不合格都返回 `{ suggestion: null }`，只把异常交给 `onError`（主进程写日志），不产生界面错误。
 */
import type { CredentialProvider } from '@cairn/core'
import { EventTypes, type HostModelConfig, type ModelRef, type Settings } from '@cairn/protocol'
import type { UnsequencedEvent } from '@cairn/protocol'
import { defaultComplete, resolveAuxiliaryModel, type CompleteFn } from './auxiliary-model.js'
import type { SessionEventService } from './event-service.js'
import {
  normalizeSuggestion,
  PROMPT_SUGGESTION_MAX_OUTPUT_TOKENS,
  PROMPT_SUGGESTION_SYSTEM_PROMPT,
  SUGGESTION_EVENT_TYPES,
  suggestionInput,
  suggestionRequest,
} from './prompt-suggestion.js'

export type { CompleteFn } from './auxiliary-model.js'

const DEFAULT_TIMEOUT_MS = 8_000

export interface PromptSuggestionSettings {
  get(): Settings
  hostModelConfig(model: ModelRef): HostModelConfig | undefined
  credentialRef(model: ModelRef): string | undefined
}

export interface PromptSuggestionServiceOptions {
  readonly events: Pick<SessionEventService, 'readTypes' | 'publish'>
  readonly settings: PromptSuggestionSettings
  readonly credentials: Pick<CredentialProvider, 'resolve'>
  /** 测试用：替换一次性补全（默认按需加载 `runtime-pi` 的 `complete`）。 */
  readonly complete?: CompleteFn
  /** 单次建议的主进程超时；默认 8 秒。 */
  readonly timeoutMs?: number
  readonly now?: () => number
  readonly onError?: (error: unknown) => void
}

export interface PromptSuggestionRequest {
  readonly sessionId: string
  readonly requestId: string
  readonly turnId: string
}

export interface PromptSuggestionService {
  suggest(params: PromptSuggestionRequest): Promise<{ readonly suggestion: string | null }>
  cancel(params: { readonly requestId: string }): void
  /** 取消全部进行中的请求，并拒绝之后的新请求。应用退出（网关关闭）时调用。 */
  stop(): void
}

export function createPromptSuggestionService(
  options: PromptSuggestionServiceOptions,
): PromptSuggestionService {
  const complete = options.complete ?? defaultComplete
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const now = options.now ?? Date.now
  const inFlight = new Map<
    string,
    {
      readonly sessionId: string
      readonly controller: AbortController
      readonly timer: ReturnType<typeof setTimeout>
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

  const suggest = async ({
    sessionId,
    requestId,
    turnId,
  }: PromptSuggestionRequest): Promise<{ readonly suggestion: string | null }> => {
    if (stopped) return { suggestion: null }
    // 同一会话的新请求替换旧请求；旧请求的结果作废。
    const previous = bySession.get(sessionId)
    if (previous !== undefined) cancel(previous)
    if (options.settings.get().promptSuggestions === false) return { suggestion: null }
    const input = suggestionInput(options.events.readTypes(sessionId, SUGGESTION_EVENT_TYPES))
    if (input === undefined || input.turnId !== turnId) return { suggestion: null }
    const model = input.model
    if (model === undefined) return { suggestion: null }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    inFlight.set(requestId, { sessionId, controller, timer })
    bySession.set(sessionId, requestId)
    const current = () => inFlight.get(requestId)?.controller === controller

    try {
      const resolved = await resolveAuxiliaryModel(options.settings, options.credentials, model)
      if (stopped || controller.signal.aborted || !current()) return { suggestion: null }
      if (resolved === undefined) return { suggestion: null }
      const result = await complete({
        model: resolved,
        systemPrompt: PROMPT_SUGGESTION_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: suggestionRequest(input) }],
        maxOutputTokens: PROMPT_SUGGESTION_MAX_OUTPUT_TOKENS,
        signal: controller.signal,
      })
      if (stopped || controller.signal.aborted || !current()) return { suggestion: null }
      if (!result.ok) {
        options.onError?.(new Error(result.error.code))
        return { suggestion: null }
      }
      // 与自动标题 / 会话要点一致：只记录辅助用量；不写消息，不更新上下文圆环。
      const usage: UnsequencedEvent = {
        v: 1,
        sessionId,
        runId: input.runId,
        turnId: input.turnId,
        ts: now(),
        type: EventTypes.USAGE_REPORTED,
        payload: { model, usage: result.usage, auxiliary: true },
      }
      options.events.publish([usage])
      if (options.settings.get().promptSuggestions === false) return { suggestion: null }
      return { suggestion: normalizeSuggestion(result.text) ?? null }
    } catch (error) {
      if (!stopped && !controller.signal.aborted) options.onError?.(error)
      return { suggestion: null }
    } finally {
      clearTimeout(timer)
      if (current()) {
        inFlight.delete(requestId)
        if (bySession.get(sessionId) === requestId) bySession.delete(sessionId)
      }
    }
  }

  return {
    suggest,
    cancel({ requestId }) {
      cancel(requestId)
    },
    stop() {
      stopped = true
      for (const requestId of [...inFlight.keys()]) cancel(requestId)
    },
  }
}
