/**
 * 自动标题（M3-01）。会话第一轮成功结束后，如果标题仍为空且用户没有改过，用会话的主模型
 * 根据第一条用户消息和回复生成不超过 30 个字符的标题。
 *
 * 失败只交给 `onError`（主进程写日志），不产生界面上的错误。用量记为 `usage.reported`
 * （`auxiliary`），计入会话 token 统计，不计入上下文圆环。
 */
import type { CredentialProvider } from '@cairn/core'
import type {
  HostModelConfig,
  ModelRef,
  PersistedEvent,
  Settings,
  UnsequencedEvent,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import { defaultComplete, resolveAuxiliaryModel, type CompleteFn } from './auxiliary-model.js'
import { mergeBySeq, persistedBatch, type SessionEventService } from './event-service.js'
import {
  autoTitleBlocked,
  autoTitleInput,
  clipText,
  normalizeTitle,
  TITLE_SYSTEM_PROMPT,
} from './title.js'
import { EventTypes } from '@cairn/protocol'

export type { CompleteFn } from './auxiliary-model.js'

/** 标题很短；留出余量给思考型模型的推理，正文仍会被截到 30 个字符。 */
const TITLE_MAX_OUTPUT_TOKENS = 128

export interface TitleSettings {
  get(): Settings
  hostModelConfig(model: ModelRef): HostModelConfig | undefined
  credentialRef(model: ModelRef): string | undefined
}

export interface TitleServiceOptions {
  readonly events: Pick<SessionEventService, 'subscribe' | 'publish' | 'readTypes' | 'readTurn'>
  readonly storage: { readonly sessions: Pick<Storage['sessions'], 'rename'> }
  readonly settings: TitleSettings
  readonly credentials: Pick<CredentialProvider, 'resolve'>
  /** 测试用：替换一次性补全（默认按需加载 `runtime-pi` 的 `complete`）。 */
  readonly complete?: CompleteFn
  readonly now?: () => number
  readonly onError?: (error: unknown) => void
}

export interface TitleService {
  /** 停止监听并中止进行中的补全。应用退出时调用。 */
  stop(): void
}

export function createTitleService(options: TitleServiceOptions): TitleService {
  const now = options.now ?? Date.now
  const complete = options.complete ?? defaultComplete
  /** 生成中完成的轮次按顺序排队，不会丢失。 */
  type Job = { readonly completed: PersistedEvent; readonly batch: readonly PersistedEvent[] }
  const pending = new Map<string, Job[]>()
  const running = new Set<string>()
  const abort = new AbortController()
  let stopped = false

  const fail = (error: unknown) => {
    if (!stopped) options.onError?.(error)
  }

  async function generate(
    sessionId: string,
    completed: PersistedEvent,
    batch: readonly PersistedEvent[],
  ): Promise<void> {
    if (stopped) return
    // 只取标题所需的小集合：会话级事件、每轮的终止事件，以及最近一轮的正文。
    // 第 2 轮以后 autoTitleInput 会因 completed.length !== 1 直接返回，不再需要整场历史。
    const completedTurns = options.events
      .readTypes(sessionId, [EventTypes.TURN_COMPLETED])
      .filter((event) => event.parentRunId === undefined)
    const lastCompleted = completedTurns.at(-1) ?? completed
    const context = mergeBySeq(
      options.events.readTypes(sessionId, [
        EventTypes.SESSION_CREATED,
        EventTypes.SESSION_RENAMED,
        EventTypes.SESSION_MODEL_CHANGED,
        EventTypes.TURN_STARTED,
        EventTypes.TURN_FAILED,
        EventTypes.TURN_ABORTED,
        EventTypes.CONVERSATION_REWOUND,
      ]),
      completedTurns,
      options.events.readTurn(sessionId, lastCompleted.seq),
      batch,
    ).filter((event) => event.parentRunId === undefined)
    const input = autoTitleInput(context)
    if (!input) return
    const model = input.model
    if (!model) return
    try {
      const resolved = await resolveAuxiliaryModel(options.settings, options.credentials, model)
      if (stopped) return
      if (!resolved) {
        // 会话模型没有提供方配置（开发用的 FakeRuntime）时安静跳过。
        return
      }
      const result = await complete({
        model: resolved,
        systemPrompt: TITLE_SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: `User:\n${clipText(input.userText)}\n\nAssistant:\n${clipText(input.assistantText)}`,
          },
        ],
        maxOutputTokens: TITLE_MAX_OUTPUT_TOKENS,
        signal: abort.signal,
      })
      if (stopped) return
      if (!result.ok) {
        fail(new Error(result.error.code))
        return
      }
      const header = { v: 1 as const, sessionId, runId: input.runId, ts: now() }
      const out: UnsequencedEvent[] = []
      // 模型运行期间用户可能改名；只重读会话级事件判断是否仍可自动命名。
      if (
        !autoTitleBlocked(
          options.events.readTypes(sessionId, [
            EventTypes.SESSION_CREATED,
            EventTypes.SESSION_RENAMED,
          ]),
        )
      ) {
        const title = normalizeTitle(result.text)
        if (title) {
          options.storage.sessions.rename(sessionId, title)
          out.push({
            ...header,
            type: EventTypes.SESSION_RENAMED,
            payload: { title, source: 'auto' },
          })
        }
      }
      out.push({
        ...header,
        turnId: input.turnId,
        type: EventTypes.USAGE_REPORTED,
        payload: { model, usage: result.usage, auxiliary: true },
      })
      if (!stopped) options.events.publish(out)
    } catch (error) {
      fail(error)
    }
  }

  async function drain(sessionId: string): Promise<void> {
    try {
      while (!stopped) {
        const list = pending.get(sessionId)
        if (!list) return
        const job = list.shift()
        if (!job) {
          pending.delete(sessionId)
          return
        }
        if (list.length === 0) pending.delete(sessionId)
        try {
          await generate(sessionId, job.completed, job.batch)
        } catch (error) {
          fail(error)
        }
      }
    } finally {
      running.delete(sessionId)
    }
  }

  function schedule(
    sessionId: string,
    completed: PersistedEvent,
    batch: readonly PersistedEvent[],
  ): void {
    if (stopped) return
    const list = pending.get(sessionId)
    if (list) list.push({ completed, batch })
    else pending.set(sessionId, [{ completed, batch }])
    if (running.has(sessionId)) return
    running.add(sessionId)
    void drain(sessionId)
  }

  const unsubscribe = options.events.subscribe((sessionId, rawBatch) => {
    const batch = persistedBatch(rawBatch)
    const completed = batch.find(
      (event) => event.type === EventTypes.TURN_COMPLETED && event.parentRunId === undefined,
    )
    if (!completed) return
    schedule(sessionId, completed, batch)
  })

  return {
    stop() {
      stopped = true
      pending.clear()
      abort.abort()
      unsubscribe()
    },
  }
}
