/**
 * 会话要点（M3-04）。每一轮成功结束后，用会话的主模型增量更新要点。
 *
 * 只收录用户明确说过的目标、约束和偏好。用户编辑过的版本优先：模型的新文字只能追加在后面。
 * 与当前要点相同时不发 `session.brief.updated`。失败只交给 `onError`，不产生界面上的错误。
 * 用量记为 `usage.reported`（`auxiliary`），计入会话 token 统计，不计入上下文圆环。
 */
import type { CredentialProvider } from '@cairn/core'
import type {
  HostModelConfig,
  ModelRef,
  PersistedEvent,
  Settings,
  UnsequencedEvent,
} from '@cairn/protocol'
import { defaultComplete, resolveAuxiliaryModel, type CompleteFn } from './auxiliary-model.js'
import {
  BRIEF_SYSTEM_PROMPT,
  briefRequest,
  briefUpdateInput,
  latestBrief,
  mergeBrief,
  sameBrief,
  type SessionBriefSnapshot,
} from './brief.js'
import { mergeBySeq, persistedBatch, type SessionEventService } from './event-service.js'
import { EventTypes } from '@cairn/protocol'

export type { CompleteFn } from './auxiliary-model.js'

/** 要点是短文。留出余量给思考型模型的推理。 */
const BRIEF_MAX_OUTPUT_TOKENS = 1024

export interface BriefSettings {
  get(): Settings
  hostModelConfig(model: ModelRef): HostModelConfig | undefined
  credentialRef(model: ModelRef): string | undefined
}

export interface BriefServiceOptions {
  readonly events: Pick<SessionEventService, 'subscribe' | 'publish' | 'readTypes' | 'readTurn'>
  readonly settings: BriefSettings
  readonly credentials: Pick<CredentialProvider, 'resolve'>
  /** 测试用：替换一次性补全（默认按需加载 `runtime-pi` 的 `complete`）。 */
  readonly complete?: CompleteFn
  /** 跳过不需要生成要点的后台会话（如定时任务）。 */
  readonly shouldSkip?: (sessionId: string) => boolean
  readonly now?: () => number
  readonly onError?: (error: unknown) => void
}

export interface BriefService {
  /** 停止监听并中止进行中的补全。应用退出时调用。 */
  stop(): void
}

export function createBriefService(options: BriefServiceOptions): BriefService {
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

  const auto = () => options.settings.get().sessionBrief !== false

  async function generate(
    sessionId: string,
    completed: PersistedEvent,
    batch: readonly PersistedEvent[],
  ): Promise<void> {
    if (stopped || !auto() || options.shouldSkip?.(sessionId)) return
    // 会话级少量事件（当前要点、模型）+ 最近一轮正文，不再重放整场会话。
    const context = mergeBySeq(
      options.events.readTypes(sessionId, [
        EventTypes.SESSION_CREATED,
        EventTypes.SESSION_MODEL_CHANGED,
        EventTypes.SESSION_BRIEF_UPDATED,
      ]),
      options.events.readTurn(sessionId, completed.seq),
      batch,
    ).filter((event) => event.parentRunId === undefined)
    const input = briefUpdateInput(context)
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
        systemPrompt: BRIEF_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: briefRequest(input) }],
        maxOutputTokens: BRIEF_MAX_OUTPUT_TOKENS,
        signal: abort.signal,
      })
      if (stopped) return
      if (!result.ok) {
        fail(new Error(result.error.code))
        return
      }
      const header = { v: 1 as const, sessionId, runId: input.runId, ts: now() }
      const out: UnsequencedEvent[] = [
        {
          ...header,
          turnId: input.turnId,
          type: EventTypes.USAGE_REPORTED,
          payload: { model, usage: result.usage, auxiliary: true },
        },
      ]
      if (auto()) {
        const latest = latestBrief(
          options.events.readTypes(sessionId, [EventTypes.SESSION_BRIEF_UPDATED]),
        )
        const base: SessionBriefSnapshot | undefined =
          latest?.editedBy === 'user' ? latest : (latest ?? input.brief)
        const merged = mergeBrief(base, result.text)
        if (merged.trim() && !sameBrief(latest?.content ?? input.brief?.content, merged)) {
          out.unshift({
            ...header,
            type: EventTypes.SESSION_BRIEF_UPDATED,
            payload: {
              content: merged.trim(),
              editedBy: base?.editedBy === 'user' ? 'user' : 'agent',
            },
          })
        }
      }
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
