/**
 * 自动记忆提取（M10-02，ADR-0062 §5.2）：每个成功的交互根轮次结束后，用会话模型提取 durable
 * 事实，过滤后走与 `remember` 相同的 propose / auto 闸门。
 *
 * - 默认开启（设置 `generateFromChat` 不是 `false`）；关闭后仍可显式 `remember`。
 * - 只处理根运行、`interactive` 模式的 `turn.completed`；定时任务等后台会话由 `shouldSkip` 跳过。
 * - 每轮最多 3 条；密钥一律丢弃，敏感个人属性默认丢弃（`allowSensitiveMemory` 关闭）。
 * - 用量记为 `usage.reported`（`auxiliary`），失败只交给 `onError`，不产生界面错误。
 */
import type { CredentialProvider } from '@cairn/core'
import type {
  AgentDefinition,
  HostModelConfig,
  ModelRef,
  PersistedEvent,
  RunAgentRef,
  Settings,
} from '@cairn/protocol'
import { memoryExtractRequest, memoryExtractSystemPrompt, parseMemoryExtract } from '@cairn/core'
import type { Storage } from '@cairn/storage'
import { defaultComplete, resolveAuxiliaryModel, type CompleteFn } from './auxiliary-model.js'
import { memoryExtractTurnInput } from './memory-extract.js'
import { mergeBySeq, persistedBatch, type SessionEventService } from './event-service.js'
import type { MemoryService } from './memory-service.js'

function extractTurnIsPlan(batch: readonly PersistedEvent[]): boolean {
  return batch.some(
    (event) => event.type === 'tool.requested' && event.payload.name === 'propose_plan',
  )
}

/** 提取结果是几条短句。留出余量给思考型模型的推理。 */
const EXTRACT_MAX_OUTPUT_TOKENS = 1024

/** 单次提取的墙钟上限；超时按失败处理，不产生提议。 */
export const MEMORY_EXTRACT_TIMEOUT_MS = 60_000

export interface MemoryExtractSettings {
  get(): Settings
  hostModelConfig(model: ModelRef): HostModelConfig | undefined
  credentialRef(model: ModelRef): string | undefined
}

export interface MemoryExtractServiceOptions {
  readonly events: Pick<SessionEventService, 'subscribe' | 'publish' | 'readTypes' | 'readTurn'>
  readonly storage: Pick<Storage, 'sessions' | 'memories'>
  readonly settings: MemoryExtractSettings
  readonly credentials: Pick<CredentialProvider, 'resolve'>
  /** 主进程的记忆服务：最终仍按 Agent 策略与 auto 双开关落库。 */
  readonly memories: Pick<MemoryService, 'remember'>
  /** 按最新 Agent 定义取可写范围；未配置或 `never` 时跳过。 */
  readonly definition: (agent: RunAgentRef) => AgentDefinition | undefined
  /** 测试用：替换一次性补全（默认按需加载 `runtime-pi` 的 `complete`）。 */
  readonly complete?: CompleteFn
  /** 跳过不需要提取的后台会话（如 `scheduled`）。 */
  readonly shouldSkip?: (sessionId: string) => boolean
  /** 本进程已知的真实密钥原文，用于额外过滤。 */
  readonly secrets?: () => readonly string[]
  readonly now?: () => number
  readonly onError?: (error: unknown) => void
}

export interface MemoryExtractService {
  /** 停止监听并中止进行中的补全。应用退出时调用。 */
  stop(): void
}

export function createMemoryExtractService(
  options: MemoryExtractServiceOptions,
): MemoryExtractService {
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
  const enabled = () => options.settings.get().generateFromChat !== false
  const allowSensitive = () => options.settings.get().allowSensitiveMemory === true

  async function generate(
    sessionId: string,
    completed: PersistedEvent,
    batch: readonly PersistedEvent[],
  ): Promise<void> {
    if (stopped || !enabled() || options.shouldSkip?.(sessionId)) return
    const input = memoryExtractTurnInput(
      mergeBySeq(
        // run.created 只在运行开始时发一次，早于上一轮 turn.completed；必须和本轮一起合并，
        // 否则同一 run 的第二轮起取不到 agent/model/mode，会静默跳过提取。
        options.events.readTypes(sessionId, ['run.created']),
        options.events.readTurn(sessionId, completed.seq),
        batch,
      ),
    )
    // 子运行、无人值守与计划轮不提取；根轮次结束后才有用户可确认的提议。
    if (!input || input.mode !== 'interactive' || extractTurnIsPlan(batch)) return
    const session = options.storage.sessions.get(sessionId)
    if (!session) return
    const policy = options.definition(input.agent)?.memory
    if (!policy || policy.write === 'never' || policy.scopes.length === 0) return

    try {
      const resolved = await resolveAuxiliaryModel(
        options.settings,
        options.credentials,
        input.model,
      )
      if (stopped) return
      if (!resolved) {
        // 会话模型没有提供方配置（开发用的 FakeRuntime）时安静跳过。
        return
      }
      const existing = options.storage.memories
        .list({ sessionId, projectId: session.projectId })
        .filter((entry) => policy.scopes.includes(entry.scope))
        .map((entry) => ({
          scope: entry.scope,
          content: entry.content,
          memoryId: entry.memoryId,
        }))
      const result = await complete({
        model: resolved,
        systemPrompt: memoryExtractSystemPrompt(allowSensitive()),
        messages: [
          {
            role: 'user',
            content: memoryExtractRequest({
              userText: input.userText,
              assistantText: input.assistantText,
              existing,
            }),
          },
        ],
        maxOutputTokens: EXTRACT_MAX_OUTPUT_TOKENS,
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(MEMORY_EXTRACT_TIMEOUT_MS)]),
      })
      if (stopped) return
      if (!result.ok) {
        fail(new Error(result.error.code))
        return
      }
      options.events.publish([
        {
          v: 1,
          sessionId,
          runId: input.runId,
          turnId: input.turnId,
          ts: now(),
          type: 'usage.reported',
          payload: { model: input.model, usage: result.usage, auxiliary: true },
        },
      ])
      const candidates = parseMemoryExtract(result.text, {
        allowSensitive: allowSensitive(),
        scopes: policy.scopes,
        existing,
        ...(options.secrets === undefined ? {} : { knownSecrets: options.secrets() }),
      })
      for (const candidate of candidates) {
        try {
          options.memories.remember({
            sessionId,
            runId: input.runId,
            agent: input.agent,
            scope: candidate.scope,
            content: candidate.content,
            mode: input.mode,
            source: 'extract',
            ...(candidate.correctsMemoryId === undefined
              ? {}
              : { correctsMemoryId: candidate.correctsMemoryId, proposalKind: 'correct' as const }),
          })
        } catch (error) {
          // 单条被策略拒绝（例如 Agent 定义在轮次后变化）不影响其余条目。
          fail(error)
        }
      }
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
      (event) => event.type === 'turn.completed' && event.parentRunId === undefined,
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
