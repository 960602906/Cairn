/**
 * 会话的宿主调度（M0-13d）：名额、排队、启动宿主与把一轮输入交给宿主。
 *
 * 从这里拆出，避免会话管理器继续膨胀；共享状态与回调由调用方通过 `SessionRunsContext` 注入。
 */
import {
  activeExecutionPlan,
  activeTaskLists,
  openGoal,
  type SessionView,
} from '@cairn/core'
import type {
  ActiveGoal,
  ActivePlan,
  ActiveTaskList,
  CanonicalMessage,
  ContentPart,
  ModelRef,
  PromptMode,
  RunAgentRef,
  RunLimits,
} from '@cairn/protocol'
import type { HostHandle, HostSupervisor } from './host-supervisor.js'
import type { ContentHydration, ReadBlob } from './session-manager-hydrate.js'
import type { PendingPrompt, SessionManagerOptions, Slot } from './session-manager-types.js'

export interface SessionRunsContext {
  readonly options: SessionManagerOptions
  readonly slots: Map<string, Slot>
  readonly waiting: Map<string, PendingPrompt>
  readonly maxConcurrent: number
  isClosed(): boolean
  readonly supervisor: HostSupervisor
  readonly getView: (sessionId: string) => SessionView
  readonly onError: (error: unknown) => void
  readonly updateIdle: (sessionId: string, slot: Slot) => void
  readonly hydration: ContentHydration
  readonly readBlob: ReadBlob | undefined
}

export function createSessionRuns(ctx: SessionRunsContext) {
  const {
    options,
    slots,
    waiting,
    maxConcurrent,
    isClosed,
    supervisor,
    getView,
    onError,
    updateIdle,
    hydration,
    readBlob,
  } = ctx
  const { needsImageData, hydrateContent, hydrateHistory } = hydration

  /** 正在执行的计划。计划模式的新一轮不带上旧计划。 */
  function executionPlan(sessionId: string, mode: PromptMode): ActivePlan | undefined {
    if (mode === 'plan') return undefined
    const plan = activeExecutionPlan(getView(sessionId))
    if (!plan) return undefined
    return {
      planId: plan.planId,
      goal: plan.content.goal,
      steps: plan.steps.map((step) => ({ id: step.id, title: step.title })),
    }
  }

  /**
   * 本会话未关闭的待办列表（ADR-0038）。计划轮是只读调查，不带列表。
   * 每次 prompt 都从投影重建，因此恢复会话、宿主重启后仍然准确。
   */
  function executionTaskLists(sessionId: string, mode: PromptMode): ActiveTaskList[] | undefined {
    if (mode === 'plan') return undefined
    const lists = activeTaskLists(getView(sessionId))
    if (lists.length === 0) return undefined
    return lists.map((list) => ({
      listId: list.listId,
      title: list.title,
      source: list.source,
      ...(list.planId ? { planId: list.planId } : {}),
      items: list.items.map((item) => ({
        itemId: item.itemId,
        title: item.title,
        status: item.status,
        ...(item.note ? { note: item.note } : {}),
      })),
    }))
  }

  /**
   * 目标活动时的当前目标（ADR-0047）。计划轮与暂停 / 结束的目标不传；`turn` 从 1 起，
   * 由目标已经开始的根轮次推出。
   */
  function executionGoal(sessionId: string, mode: PromptMode): ActiveGoal | undefined {
    if (mode === 'plan') return undefined
    const goal = openGoal(getView(sessionId))
    if (!goal || goal.status !== 'active') return undefined
    return {
      goalId: goal.goalId,
      condition: goal.condition,
      turn: goal.turnIds.length + 1,
    }
  }

  /**
   * Agent 定义决定运行用的模型与限额（M3-11）：`mode: 'fixed'` 时忽略会话模型；限额在
   * `runDefaults.limits` 之上覆盖。没有固定模型时用会话模型，再回退到已配置的默认模型；
   * 没有注入 `resolveAgent`（或未发布）时用默认配置。
   */
  function runConfig(
    agent: RunAgentRef,
    sessionModel: ModelRef | undefined,
  ): { model: ModelRef | undefined; limits: RunLimits } {
    const definition = options.resolveAgent?.(agent)
    if (!definition) return { model: sessionModel, limits: options.runDefaults.limits }
    const fixed = definition.model.mode === 'fixed' ? definition.model.primary : undefined
    return {
      model: fixed ?? sessionModel ?? options.models?.defaultModel(),
      limits: { ...options.runDefaults.limits, ...definition.limits },
    }
  }

  function send(
    sessionId: string,
    slot: Slot,
    handle: HostHandle,
    pending: Pick<PendingPrompt, 'messageId' | 'content' | 'mode'>,
    /** 默认排队新一轮；`interrupt` 先中止当前轮（含等待审批）再发。 */
    sendMode: 'queue' | 'interrupt' = 'queue',
  ) {
    slot.awaitingTurn = true
    updateIdle(sessionId, slot)
    const plan = executionPlan(sessionId, pending.mode)
    const taskLists = executionTaskLists(sessionId, pending.mode)
    const goal = executionGoal(sessionId, pending.mode)
    const prompt = (content: readonly ContentPart[]) =>
      handle.prompt({
        messageId: pending.messageId,
        content: [...content],
        ...(pending.mode === 'plan' ? { mode: 'plan' as const } : {}),
        ...(sendMode === 'interrupt' ? { send: 'interrupt' as const } : {}),
        ...(plan ? { plan } : {}),
        ...(taskLists ? { taskLists } : {}),
        ...(goal ? { goal } : {}),
      })
    if (!needsImageData(pending.content)) {
      prompt(pending.content).catch((error: unknown) => {
        onError(error)
        slot.awaitingTurn = false
        updateIdle(sessionId, slot)
      })
      return
    }
    void hydrateContent(pending.content)
      .then(prompt)
      .catch((error: unknown) => {
        onError(error)
        slot.awaitingTurn = false
        updateIdle(sessionId, slot)
      })
  }

  function start(sessionId: string, pending: PendingPrompt) {
    let resolveGone!: () => void
    const slot: Slot = {
      handle: undefined,
      model: pending.run.model,
      mode: pending.run.mode,
      awaitingTurn: false,
      cancelled: false,
      idleTimer: undefined,
      gone: new Promise<void>((resolve) => (resolveGone = resolve)),
    }
    slots.set(sessionId, slot)
    const release = () => {
      if (slot.idleTimer !== undefined) clearTimeout(slot.idleTimer)
      if (slots.get(sessionId) === slot) slots.delete(sessionId)
      resolveGone()
      pump()
    }
    // 历史里的图片只有 blob 引用：启动宿主前填入内容（ADR-0052）；没有图片时保持同步启动。
    const teamPattern = getView(sessionId).info?.team?.pattern
    const boot = (history: readonly CanonicalMessage[]) =>
      supervisor.startHost({
        sessionId,
        runId: pending.runId,
        workspacePath: pending.workspacePath,
        ...pending.run,
        // 团队模板决定编排工具：普通会话只有 delegate，审查循环 / 流水线随模板注册（M11-07）。
        ...(teamPattern !== undefined ? { teamPattern } : {}),
        history: [...history],
        ...(pending.resume ? { resume: pending.resume } : {}),
      })
    // 只有恢复（resume）时宿主才使用 init.history；新建运行时不需要把历史图片全量转 Base64。
    const starting =
      pending.resume !== undefined &&
      pending.history.some(
        (message) =>
          message.role !== 'summary' &&
          message.content.some((part) => part.type === 'image' && part.data === undefined) &&
          readBlob !== undefined,
      )
    void (starting ? hydrateHistory(pending.history).then(boot) : boot(pending.history)).then(
      (handle) => {
        slot.handle = handle
        void handle.exited.then(release)
        if (isClosed()) {
          void handle.stop()
          return
        }
        if (slot.cancelled) updateIdle(sessionId, slot)
        else send(sessionId, slot, handle, pending)
      },
      (error: unknown) => {
        // 启动失败已由监督器记录为 session.crashed
        onError(error)
        release()
      },
    )
  }

  /** 在名额内按顺序启动排队的会话；名额已满时回收一个空闲的宿主。 */
  function pump() {
    if (isClosed()) return
    for (const [sessionId, pending] of waiting) {
      if (slots.size >= maxConcurrent) break
      // 上一个宿主仍在退出，等它释放后再启动
      if (slots.has(sessionId)) continue
      waiting.delete(sessionId)
      start(sessionId, pending)
    }
    if (waiting.size === 0) return
    for (const slot of slots.values()) {
      if (slot.idleTimer !== undefined && slot.handle?.state() === 'running') {
        clearTimeout(slot.idleTimer)
        slot.idleTimer = undefined
        void slot.handle.stop()
        return
      }
    }
  }


  return {
    executionPlan,
    executionTaskLists,
    executionGoal,
    runConfig,
    send,
    start,
    pump,
  }
}
