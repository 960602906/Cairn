/**
 * 上下文压缩的摘要（M3-03）。宿主在调用模型前把更早的对话发来，这里用会话的主模型
 * 写成一段摘要。
 *
 * 和自动标题一样：失败只写日志，用量记为 `usage.reported`（`auxiliary`），不更新上下文圆环。
 * 会话模型没有提供方配置时（开发用的 FakeRuntime）不调用、不记日志。
 */
import { COMPACTION_SYSTEM_PROMPT, type CredentialProvider } from '@cairn/core'
import type { HostModelConfig, ModelRef, PersistedEvent, Settings } from '@cairn/protocol'
import { defaultComplete, resolveAuxiliaryModel, type CompleteFn } from './auxiliary-model.js'
import type { SessionEventService } from './event-service.js'
import { EventTypes } from '@cairn/protocol'

export type { CompleteFn } from './auxiliary-model.js'

const SUMMARY_MAX_OUTPUT_TOKENS = 1024

export interface CompactSettings {
  get(): Settings
  hostModelConfig(model: ModelRef): HostModelConfig | undefined
  credentialRef(model: ModelRef): string | undefined
}

export interface CompactServiceOptions {
  readonly events: Pick<SessionEventService, 'publish' | 'readAfter'>
  readonly settings: CompactSettings
  readonly credentials: Pick<CredentialProvider, 'resolve'>
  readonly complete?: CompleteFn
  readonly now?: () => number
  readonly onError?: (error: unknown) => void
}

export interface CompactService {
  /** 摘要这段转录。没有可用模型或模型没写出内容时返回 undefined。 */
  summarize(sessionId: string, transcript: string): Promise<string | undefined>
  stop(): void
}

function sessionModel(events: readonly PersistedEvent[]): ModelRef | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (
      event?.type === EventTypes.SESSION_MODEL_CHANGED ||
      event?.type === EventTypes.SESSION_CREATED
    ) {
      return event.payload.model
    }
  }
  return undefined
}

export function createCompactService(options: CompactServiceOptions): CompactService {
  const now = options.now ?? Date.now
  const complete = options.complete ?? defaultComplete
  const abort = new AbortController()
  let stopped = false

  const fail = (error: unknown) => {
    if (!stopped) options.onError?.(error)
  }

  return {
    async summarize(sessionId, transcript) {
      if (stopped || transcript.trim() === '') return undefined
      const recorded = options.events.readAfter(sessionId, 0)
      const model = sessionModel(recorded)
      if (!model) return undefined
      try {
        const resolved = await resolveAuxiliaryModel(options.settings, options.credentials, model)
        if (stopped) return undefined
        if (!resolved) return undefined
        const result = await complete({
          model: resolved,
          systemPrompt: COMPACTION_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: transcript }],
          maxOutputTokens: SUMMARY_MAX_OUTPUT_TOKENS,
          signal: abort.signal,
        })
        if (stopped) return undefined
        if (!result.ok) {
          fail(new Error(result.error.code))
          return undefined
        }
        let runId = sessionId
        for (let i = recorded.length - 1; i >= 0; i -= 1) {
          const id = recorded[i]?.runId
          if (id) {
            runId = id
            break
          }
        }
        options.events.publish([
          {
            v: 1,
            sessionId,
            runId,
            ts: now(),
            type: EventTypes.USAGE_REPORTED,
            payload: { model, usage: result.usage, auxiliary: true },
          },
        ])
        const text = result.text.trim()
        return text === '' ? undefined : text
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    stop() {
      stopped = true
      abort.abort()
    },
  }
}
