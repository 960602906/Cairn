/**
 * 根运行的每轮上下文准备（项目说明、记忆、技能、计划 / 目标 / 任务列表提示词）。
 *
 * 从 `host.ts` 拆出；共享状态由 `TurnPreparerContext` 注入，不在这里保存。
 */
import {
  buildRunSnapshot,
  buildSystemPrompt,
  formatInboxContext,
  type ModelCallSnapshot,
  type ToolRegistry,
} from '@cairn/core'
import {
  type ActiveGoal,
  type ActivePlan,
  type AgentDefinition,
  type HostForMain,
  type MainForHost,
  RpcError,
  type RpcEndpoint,
  type RunAgentRef,
  type RunSnapshotMemory,
  type RunSnapshotRules,
  type SkillCatalogEntry,
} from '@cairn/protocol'
import {
  createScopedRulesTracker,
  wrapToolRegistryWithScopedRules,
  type ScopedRulesTracker,
} from './host-scoped-rules.js'
import type { createTaskListProgress } from './task-list-progress.js'

type HostEndpoint = RpcEndpoint<typeof HostForMain, typeof MainForHost>
type PromptBase = Parameters<typeof buildSystemPrompt>[0]
type TaskLists = ReturnType<typeof createTaskListProgress>
type ToolSpec = ReturnType<ToolRegistry['specs']>[number]

export interface TurnPreparerContext {
  readonly endpoint: HostEndpoint
  readonly onError: (error: unknown) => void
  readonly agent: RunAgentRef
  readonly getAgentDefinition: () => AgentDefinition | undefined
  readonly getPlanTurn: () => boolean
  readonly getActivePlan: () => ActivePlan | undefined
  readonly getActiveGoal: () => ActiveGoal | undefined
  readonly turnQueries: readonly string[]
  readonly setTurnMemory: (memory: RunSnapshotMemory | undefined) => void
  readonly scopedRulesTracker?: ScopedRulesTracker
  readonly taskLists: TaskLists
  readonly skillCatalog: SkillCatalogEntry[]
  readonly readOnlyRoots: string[]
  readonly refreshMessageTargets: () => Promise<void>
  readonly promptBase: PromptBase
  readonly visibleSpecs: (mode: 'normal' | 'plan', executing: boolean) => ToolSpec[]
  readonly pinnedSkillBody: (body: string) => string
  readonly localDate: (ms: number) => string
  readonly now: () => number
}

export function createTurnPreparer(ctx: TurnPreparerContext) {
  const {
    endpoint,
    onError,
    agent,
    getAgentDefinition,
    getPlanTurn,
    getActivePlan,
    getActiveGoal,
    turnQueries,
    setTurnMemory,
    taskLists,
    skillCatalog,
    readOnlyRoots,
    refreshMessageTargets,
    promptBase,
    visibleSpecs,
    pinnedSkillBody,
    localDate,
    now,
  } = ctx

  const tracker = ctx.scopedRulesTracker ?? createScopedRulesTracker({ endpoint, onError })
  let turnRules: RunSnapshotRules | undefined

  async function prepareTurn() {
    setTurnMemory(undefined)
    turnRules = undefined
    let text: string | undefined
    let scopedRules: string | undefined
    let context:
      { agentsMd: { sha256: string; bytes: number; truncated: boolean; lines: number } } | undefined
    if (getAgentDefinition()?.context.includeProjectInstructions !== false) {
      try {
        const loaded = await endpoint.request('host.agentsMd', {})
        text = loaded.text
        context = loaded.context
      } catch (error) {
        // 测试里的主进程没有这个接口。其他错误只记日志，这一轮不带项目说明。
        if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
      }
      const resolved = await tracker.resolveForTurn(turnQueries[0])
      scopedRules = resolved.text
      turnRules = resolved.snapshot
    }
    // 记忆（M7-02，M10-03）：每轮重新取，确认或删除后下一轮就生效；本轮用户消息用于按需召回。
    let memory: string | undefined
    try {
      const query = turnQueries[0]
      const loaded = await endpoint.request('host.memory', {
        agent,
        ...(query === undefined ? {} : { query }),
      })
      memory = loaded.text
      if (loaded.memoryIds !== undefined) {
        setTurnMemory({
          ids: [...loaded.memoryIds],
          entries: loaded.entries ?? loaded.memoryIds.length,
          dropped: loaded.dropped ?? 0,
          truncated: loaded.truncated ?? false,
          ...(loaded.memoryItems === undefined ? {} : { items: [...loaded.memoryItems] }),
        })
      }
    } catch (error) {
      // 测试里的主进程没有这个接口。其他错误只记日志，这一轮不带记忆。
      if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
    }
    // 跨会话消息（ADR-0067）：每轮读取未读消息注入上下文，进入轮次后立即标记已读。
    // 同时刷新目标会话列表，让新建/归档的会话在 send_message 说明里及时生效。
    await refreshMessageTargets()
    let inbox: string | undefined
    try {
      const loaded = await endpoint.request('host.messages.inbox', {})
      inbox = formatInboxContext(loaded.messages, loaded.hasMore)
      if (loaded.messages.length > 0) {
        await endpoint.request('host.messages.read', {
          messageIds: loaded.messages.map((message) => message.messageId),
        })
      }
    } catch (error) {
      // 测试里的主进程没有这个接口。其他错误只记日志，这一轮不带跨会话消息。
      if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
    }
    try {
      const loaded = await endpoint.request('host.skills', {})
      skillCatalog.splice(0, skillCatalog.length, ...loaded.skills)
      readOnlyRoots.splice(0, readOnlyRoots.length, ...loaded.skills.map((skill) => skill.root))
    } catch (error) {
      skillCatalog.splice(0, skillCatalog.length)
      readOnlyRoots.splice(0, readOnlyRoots.length)
      // 测试里的主进程没有这个接口。其他错误只记日志，这一轮不带技能。
      if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
    }
    const skills = skillCatalog.map((skill) => ({
      name: skill.name,
      description: skill.description,
      ...(skill.pinned ? { body: pinnedSkillBody(skill.body) } : {}),
    }))
    const mode = getPlanTurn() ? 'plan' : 'normal'
    const executing = mode === 'normal' ? getActivePlan() : undefined
    /** 计划关联的执行列表；旧会话没有时回退到计划步骤。 */
    const lists = taskLists.all()
    const planList =
      executing === undefined
        ? undefined
        : lists.find((list) => list.source === 'plan' && list.planId === executing.planId)
    return {
      systemPrompt: buildSystemPrompt({
        ...promptBase,
        tools: promptBase.tools || mode === 'plan' || executing !== undefined,
        environment: { ...promptBase.environment, date: localDate(now()) },
        ...(text ? { projectInstructions: text } : {}),
        ...(memory ? { memory } : {}),
        ...(scopedRules ? { scopedRules } : {}),
        ...(inbox ? { inbox } : {}),
        ...(skills.length > 0 ? { skills } : {}),
        ...(mode === 'plan'
          ? { plan: { kind: 'propose' as const } }
          : executing
            ? {
                plan: {
                  kind: 'execute' as const,
                  goal: executing.goal,
                  ...(planList ? { listId: planList.listId } : {}),
                  steps: (
                    planList?.items ??
                    executing.steps.map((step) => ({ itemId: step.id, title: step.title }))
                  ).map((item) => ({ id: item.itemId, title: item.title })),
                },
              }
            : {}),
        ...(mode === 'normal' && lists.length > 0 ? { taskLists: lists } : {}),
        ...(mode === 'normal' && getActiveGoal()
          ? {
              goal: {
                condition: getActiveGoal()!.condition,
                turn: getActiveGoal()!.turn,
              },
            }
          : {}),
      }),
      tools: visibleSpecs(mode, executing !== undefined),
      ...(context ? { context } : {}),
    }
  }

  return {
    prepareTurn,
    getTurnRules: () => turnRules,
    scopedRulesTracker: tracker,
    wrapRegistry: (registry: ToolRegistry) =>
      wrapToolRegistryWithScopedRules(
        registry,
        tracker,
        () => getAgentDefinition()?.context.includeProjectInstructions !== false,
      ),
    sessionBrief: async () => {
      try {
        const result = await endpoint.request('host.sessionBrief', {})
        return result.text ?? ''
      } catch (error) {
        // 测试里的主进程没有这个接口；其他错误只记日志，这一轮不改要点。
        if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
        return undefined
      }
    },
    summarize: async (transcript: string) => {
      try {
        const result = await endpoint.request(
          'host.summarize',
          { transcript },
          { timeoutMs: 120_000 },
        )
        return result.text
      } catch (error) {
        // 测试里的主进程没有这个接口；其他错误只记日志，这一次不写摘要。
        if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
        return undefined
      }
    },
  }
}

/** 把一次模型调用的上下文交给主进程存成检查器快照（M4-04）。 */
export function createModelCallReporter(endpoint: HostEndpoint, onError: (error: unknown) => void) {
  return (
    call: ModelCallSnapshot,
    skills: readonly { name: string; description: string; pinned: boolean }[],
    memory?: RunSnapshotMemory,
    rules?: RunSnapshotRules,
  ): void => {
    const snapshot = buildRunSnapshot({
      runId: call.runId,
      ...(call.parentRunId ? { parentRunId: call.parentRunId } : {}),
      agent: call.agent,
      model: call.model.ref,
      ...(call.turnId ? { turnId: call.turnId } : {}),
      ...(call.stepId ? { stepId: call.stepId } : {}),
      systemPrompt: call.systemPrompt,
      tools: call.tools,
      skills,
      ...(memory === undefined ? {} : { memory }),
      ...(rules === undefined ? {} : { rules }),
      history: call.messages,
      ...(call.compaction
        ? {
            compaction: {
              summary: call.compaction.summary,
              coversTurns: call.compaction.coversTurns,
              ...(call.compaction.tokensBefore === undefined
                ? {}
                : { tokensBefore: call.compaction.tokensBefore }),
              ...(call.compaction.tokensAfter === undefined
                ? {}
                : { tokensAfter: call.compaction.tokensAfter }),
            },
          }
        : {}),
    })
    void endpoint.request('host.snapshot', snapshot).catch((error: unknown) => {
      // 测试或旧主进程没有这个接口；其他错误只记日志。
      if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
    })
  }
}
