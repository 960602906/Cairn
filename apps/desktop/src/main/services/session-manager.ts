/**
 * 会话管理器：调度（M0-13d，ADR-0003，架构 §4、§8、§21）。实现 IPC 网关的 `SessionCommands`。
 *
 * - **创建与列表**：按项目路径找到或创建项目，创建会话并写入 `session.created`；列表状态由
 *   轻量头部（定向事件读取，`sessionHeadStatus`）得出，排队或启动中的会话显示为 `running`。
 * - **重命名与归档**（M2-02）：写入 `session.renamed` / `session.archived`；运行中的会话不能归档。
 * - **更换模型**（M2-04）：写入 `session.model.changed`，下一轮起生效。宿主的模型在启动时确定，
 *   因此下一次输入时如果宿主的模型与会话的不同，先停掉空闲的宿主，再用新模型启动（继续同一个运行，历史重建）。
 * - **输入**：`session.prompt` 先把 `message.user` 落库，再交给会话的宿主；会话没有宿主时排队，
 *   由调度启动。同一会话正在运行一轮（或已有排队的输入）时报 `run.busy`。
 * - **并发上限与排队**：同时存在的宿主（启动中 + 运行中）不超过上限（默认 3），超出的按先后排队；
 *   宿主退出后启动下一个。排队时如果有空闲的宿主，立即回收一个腾出名额。
 * - **空闲回收**：宿主空闲（没有进行中的一轮）超过时限（默认 5 分钟）后正常停止。
 * - **退出清理**：`shutdown()` 清空队列并停止所有宿主，等它们全部退出。
 * - **标记中断**：`recoverInterrupted()` 在启动时把仍处于运行中的运行标记为 `interrupted`（进行中的
 *   轮次记为 `turn.aborted`，原因 `shutdown`）；宿主崩溃后再次输入时同样处理。
 *
 * 会话级事件在还没有运行时以 `sessionId` 作为 `runId`。不依赖 Electron。
 */
import { randomUUID } from 'node:crypto'
import {
  acceptsInput,
  createSessionView,
  isActiveRunState,
  openGoal,
  proposedPlan,
  rebuildHistory,
  reduceSessionEvents,
  rootRun,
  transcriptMarkdown,
  userTurnContent,
  type RunView,
  type SessionView,
} from '@cairn/core'
import {
  RpcError,
  type ContentPart,
  type ModelRef,
  type RunAgentRef,
  type RunMode,
  type UnsequencedEvent,
  EventTypes,
} from '@cairn/protocol'
import type { SessionRecord } from '@cairn/storage'
import { createSessionCommands } from './session-manager-commands.js'
import { createSessionRuns } from './session-manager-runs.js'
import { createSessionGoals } from './session-manager-goals.js'
import { createContentHydration } from './session-manager-hydrate.js'
import { publishPendingTaskItemsAfterRootInterrupt } from './session-manager-task-list-pause.js'
import { createSessionViewSnapshotCache } from './session-view-snapshot-cache.js'
import { autoTitleBlocked, provisionalAutoTitle, shouldSyncAutoTitleOnRewind } from './title.js'

import {
  SessionErrorCode,
  type PendingPrompt,
  type PromptParams,
  type RunDefaults,
  type SessionManager,
  type SessionManagerOptions,
  type SessionTeamResolution,
  type Slot,
} from './session-manager-types.js'
export { SessionErrorCode }
export type {
  PendingPrompt,
  RunDefaults,
  SessionManager,
  SessionManagerOptions,
  SessionTeamResolution,
  Slot,
}

/** 可被标记为中断的运行状态。 */
const interruptible = (run: RunView) => isActiveRunState(run.state) || run.state === 'aborting'

/**
 * 旧版 `scheduled` 会话（已由迁移转为普通会话）仍按无人值守处理，避免历史数据被意外
 * 以交互模式恢复；新会话一律是普通会话，定时任务的首轮通过显式标志使用无人值守。
 */
const runModeOf = (record: Pick<SessionRecord, 'kind'>, fallback: RunMode): RunMode =>
  record.kind === 'scheduled' ? 'unattended' : fallback

export function createSessionManager(options: SessionManagerOptions): SessionManager {
  const { storage, events, supervisor } = options
  const maxConcurrent = options.maxConcurrent ?? 3
  const idleTimeoutMs = options.idleTimeoutMs ?? 5 * 60_000
  const createId = options.createId ?? randomUUID
  const now = options.now ?? Date.now
  const onError = (error: unknown) => options.onError?.(error)
  const readBlob = options.readBlob

  const hydration = createContentHydration(readBlob)
  const { needsImageData, hydrateContent, persistableContent } = hydration

  const views = new Map<string, SessionView>()
  /** 视图缓存上限（P1-4）：超出时淘汰最久未用的视图，避免长开应用后内存单调增长。 */
  const VIEW_CACHE_MAX = 64
  const slots = new Map<string, Slot>()
  /** 等待宿主的输入；Map 保持插入顺序，即排队顺序。 */
  const waiting = new Map<string, PendingPrompt>()
  let closed = false
  /** 恢复只做一次：窗口创建后调用，重复调用不应再次重放全部历史。 */
  let recovered = false

  /**
   * 投影快照（ADR-0064）：根轮结束后防抖生成，只在会话空闲且新增 ≥ 200 条持久化事件时写入。
   */
  const viewSnapshots = createSessionViewSnapshotCache({
    storage,
    views,
    isBusy: (sessionId) => sessionBusy(sessionId) || waiting.has(sessionId),
    onError: options.onError,
  })

  const publishingTaskListPause = {
    current: false,
    setCurrent(value: boolean) {
      publishingTaskListPause.current = value
    },
  }
  const unsubscribe = events.subscribe((sessionId, batch) => {
    const view = views.get(sessionId)
    if (view) views.set(sessionId, reduceSessionEvents(view, batch))
    if (batch.some((e) => e.type === EventTypes.CONVERSATION_REWOUND))
      viewSnapshots.invalidate(sessionId)
    const completed = batch.find((e) => e.type === EventTypes.TURN_COMPLETED)
    if (completed !== undefined) {
      const current = views.get(sessionId)
      const run = current?.runs[completed.runId]
      if (run === undefined || run.parentRunId === undefined) viewSnapshots.schedule(sessionId)
    }
    const slot = slots.get(sessionId)
    if (!slot) return
    if (batch.some((e) => e.type === EventTypes.TURN_STARTED)) slot.awaitingTurn = false
    updateIdle(sessionId, slot)
    publishPendingTaskItemsAfterRootInterrupt(
      events,
      (id) => views.get(id),
      header,
      publishingTaskListPause,
      sessionId,
      batch,
    )
  })

  function getView(sessionId: string): SessionView {
    let view = views.get(sessionId)
    if (!view) {
      const snapshot = viewSnapshots.load(sessionId)
      view = reduceSessionEvents(
        snapshot ?? createSessionView(sessionId),
        events.readAfter(sessionId, snapshot?.lastSeq ?? 0),
      )
      views.set(sessionId, view)
      // Map 按插入序迭代：优先淘汰最久未访问且没有活动运行/排队输入的视图。
      // 活动会话的视图不能淘汰：实时增量事件不落库，重建视图会丢掉它们。
      if (views.size > VIEW_CACHE_MAX) {
        for (const id of views.keys()) {
          if (id === sessionId || slots.has(id) || waiting.has(id)) continue
          views.delete(id)
          break
        }
      }
    } else {
      // 刷新 LRU 位置
      views.delete(sessionId)
      views.set(sessionId, view)
    }
    return view
  }

  const header = (sessionId: string, runId: string) => ({
    v: 1 as const,
    sessionId,
    runId,
    ts: now(),
  })

  /** 把会话中仍处于运行中的运行标记为中断，返回标记的运行数。 */
  function markInterrupted(sessionId: string, reason: string): number {
    const out: UnsequencedEvent[] = []
    for (const runId of getView(sessionId).runOrder) {
      const run = getView(sessionId).runs[runId]
      if (!run || !interruptible(run)) continue
      const base = {
        ...header(sessionId, runId),
        ...(run.parentRunId ? { parentRunId: run.parentRunId } : {}),
      }
      if (run.turn?.status === 'running') {
        out.push({
          ...base,
          turnId: run.turn.turnId,
          type: EventTypes.TURN_ABORTED,
          payload: { reason: 'shutdown' },
        })
      }
      out.push({
        ...base,
        type: EventTypes.RUN_STATE_CHANGED,
        payload: { from: run.state, to: 'interrupted', reason },
      })
    }
    if (out.length > 0) events.publish(out)
    return out.filter((e) => e.type === EventTypes.RUN_STATE_CHANGED).length
  }

  /** 会话是否正在运行一轮（宿主在运行，且已发送输入或运行处于运行中状态）。 */
  function isBusy(sessionId: string, slot: Slot): boolean {
    if (slot.awaitingTurn) return true
    const run = rootRun(getView(sessionId))
    return run !== undefined && interruptible(run)
  }

  /** 排队中、宿主启动中，或宿主正在执行。 */
  function sessionBusy(sessionId: string): boolean {
    const slot = slots.get(sessionId)
    if (waiting.has(sessionId)) return true
    if (!slot) return false
    if (!slot.handle) return true
    return slot.handle.state() === 'running' && isBusy(sessionId, slot)
  }

  const goalLocks = new Map<string, Promise<unknown>>()

  /**
   * 每会话一条 promise 链（ADR-0047）。目标命令、`GoalService` 的事件处理、启动扫描与判定结果
   * 落库共用；锁只覆盖同步的读取、校验与写入，判定模型调用在锁外进行。
   */
  /**
   * 每会话一条 promise 链（ADR-0047）。目标命令、`GoalService` 的事件处理、启动扫描与判定结果
   * 落库共用；锁只覆盖同步的读取、校验与写入，判定模型调用在锁外进行。
   */
  function withGoalLock<T>(sessionId: string, fn: () => T | Promise<T>): Promise<T> {
    const previous = goalLocks.get(sessionId) ?? Promise.resolve()
    const next = previous.then(fn, fn)
    const tail = next.then(
      () => undefined,
      () => undefined,
    )
    goalLocks.set(sessionId, tail)
    void tail.then(() => {
      if (goalLocks.get(sessionId) === tail) goalLocks.delete(sessionId)
    })
    return next
  }

  function updateIdle(sessionId: string, slot: Slot) {
    if (!slot.handle || slot.handle.state() !== 'running') return
    if (isBusy(sessionId, slot)) {
      if (slot.idleTimer !== undefined) clearTimeout(slot.idleTimer)
      slot.idleTimer = undefined
      return
    }
    if (slot.stale) {
      slot.stale = false
      if (slot.idleTimer !== undefined) clearTimeout(slot.idleTimer)
      slot.idleTimer = undefined
      void slot.handle.stop()
      return
    }
    if (slot.idleTimer !== undefined) return
    slot.idleTimer = setTimeout(() => void slot.handle?.stop(), idleTimeoutMs)
    // 有会话在排队时，空闲的宿主立即让出名额
    if (waiting.size > 0) pump()
  }

  const { executionPlan, executionTaskLists, runConfig, send, pump } = createSessionRuns({
    options,
    slots,
    waiting,
    maxConcurrent,
    isClosed: () => closed,
    supervisor,
    getView,
    onError,
    updateIdle,
    hydration,
    readBlob,
  })

  function requireSession(sessionId: string) {
    const record = storage.sessions.get(sessionId)
    if (!record) throw new RpcError(SessionErrorCode.NotFound, { sessionId })
    return record
  }

  /** 会话导出的 Markdown：只含已完成的消息，标题与项目路径来自会话记录。 */
  function transcriptFor(sessionId: string): string {
    const session = requireSession(sessionId)
    return transcriptMarkdown(getView(sessionId).messages, {
      title: session.title,
      projectPath: session.projectPath,
      locale: options.transcriptLocale?.() ?? 'zh-CN',
    })
  }

  /**
   * 会话当前的 Agent：普通会话用最近的根运行；旧试运行会话仍可读记录的草稿引用。
   * 输入框的 `@Agent` 候选与发送时展开按同一份定义取委派名单。
   */
  function currentAgent(sessionId: string): RunAgentRef {
    const record = requireSession(sessionId)
    if (record.kind === 'trial') {
      return record.trialAgentId !== undefined && record.trialDraftHash !== undefined
        ? { id: record.trialAgentId, draftHash: record.trialDraftHash }
        : options.runDefaults.agent
    }
    return rootRun(getView(sessionId))?.agent ?? options.runDefaults.agent
  }

  /** 用户未锁定标题时，把自动标题改成当前第一条用户消息的裁剪版（或空）。 */
  function syncProvisionalAutoTitle(sessionId: string) {
    const recorded = events.readAfter(sessionId, 0)
    if (autoTitleBlocked(recorded)) return
    const title = provisionalAutoTitle(recorded)
    if (storage.sessions.get(sessionId)?.title === title) return
    storage.sessions.rename(sessionId, title)
    events.publish([
      {
        ...header(sessionId, sessionId),
        type: EventTypes.SESSION_RENAMED,
        payload: { title, source: 'auto' },
      },
    ])
  }

  /** 回退对话后重新开始时，必须先让宿主丢掉内存里的旧历史，下一次输入重建（见 runPrompt）。 */
  function publishRewind(
    sessionId: string,
    runId: string,
    fromSeq: number,
    reason: 'edit' | 'regenerate' | 'delete',
  ) {
    events.publish([
      {
        ...header(sessionId, runId),
        type: EventTypes.CONVERSATION_REWOUND,
        payload: { fromSeq, reason },
      },
    ])
    const recorded = events.readAfter(sessionId, 0)
    if (shouldSyncAutoTitleOnRewind(recorded, fromSeq)) syncProvisionalAutoTitle(sessionId)
  }

  /** 一条用户消息是不是它所在轮次的第一条（编辑只允许从轮次开头回退）。 */
  function isTurnStart(view: SessionView, messageId: string): boolean {
    const target = view.messages.find((message) => message.messageId === messageId)
    if (target === undefined || target.role !== 'user') return false
    const run = view.runs[target.runId]
    if (run !== undefined && run.parentRunId !== undefined) return false
    const turn = target.turnId
    if (turn === undefined) {
      // 还没有 turnId 的消息只能是最新一条（宿主还没开始这一轮）。
      return !view.messages.some((message) => message.role === 'user' && message.seq > target.seq)
    }
    return !view.messages.some(
      (message) => message.turnId === turn && message.role === 'user' && message.seq < target.seq,
    )
  }

  /**
   * 会话空闲时才能回退：正在进行的一轮、排队中的输入或撤销锁定都不允许。
   * 返回根运行的 runId 供回退事件使用。
   */
  function requireRewindable(sessionId: string): SessionView {
    if (closed) throw new RpcError(SessionErrorCode.Closed)
    requireSession(sessionId)
    if (options.isLocked?.(sessionId) || sessionBusy(sessionId)) {
      throw new RpcError(SessionErrorCode.Busy, { sessionId })
    }
    return getView(sessionId)
  }

  /**
   * 发送一轮输入（原 `session.prompt`）。`rewind` 时即使宿主还空闲在跑，也先停掉它：
   * 宿主持有内存里的历史，回退后必须按事件日志重建，否则模型会看到被丢弃的轮次。
   */
  function runPrompt(
    params: PromptParams,
    flags?: {
      readonly rewind?: 'edit' | 'regenerate'
      /** 仅内部入口使用：允许在旧版 `scheduled` 会话上发起 Prompt。 */
      readonly allowScheduled?: boolean
      /** 仅内部入口使用：这一轮按无人值守方式运行（定时任务首轮）。 */
      readonly unattended?: boolean
      /** 仅内部入口使用：这一轮使用的 Agent（定时任务保存的 Agent）。 */
      readonly agent?: RunAgentRef
      /** 计划批准后的执行轮：内容给模型，界面不显示用户气泡。 */
      readonly planKickoff?: boolean
    },
  ): { messageId: string }
  function runPrompt(
    params: PromptParams,
    flags: {
      readonly goalId: string
      readonly rewind?: 'edit' | 'regenerate'
      readonly allowScheduled?: boolean
      readonly unattended?: boolean
      readonly agent?: RunAgentRef
      readonly planKickoff?: boolean
    },
  ): { messageId: string } | undefined
  function runPrompt(
    params: PromptParams,
    flags: {
      readonly rewind?: 'edit' | 'regenerate'
      readonly goalId?: string
      readonly allowScheduled?: boolean
      readonly unattended?: boolean
      readonly agent?: RunAgentRef
      readonly planKickoff?: boolean
    } = {},
  ): { messageId: string } | undefined {
    const {
      sessionId,
      content: raw,
      mode = 'normal',
      send: requestedSend,
      mentions,
      skills,
      agents,
      sessions,
      context,
    } = params
    // 图片内容不落库：事件里只保留 blob 引用（ADR-0052）。
    const typed = persistableContent(raw)
    if (closed) throw new RpcError(SessionErrorCode.Closed)
    const record = requireSession(sessionId)
    // 旧的定时任务会话与试运行会话没有交互式输入入口：定时任务由主进程内部入口触发。
    if (record.kind === 'trial' || (record.kind === 'scheduled' && flags.allowScheduled !== true)) {
      throw new RpcError('run.unsupported', { sessionId, kind: record.kind })
    }
    if (options.isLocked?.(sessionId)) {
      throw new RpcError(SessionErrorCode.Busy, { sessionId })
    }
    const slot = slots.get(sessionId)
    const running = slot?.handle?.state() === 'running'
    // 运行中（有进行中的轮次）：把输入作为引导注入当前轮，不打断、不另起一轮（Runtime §9）。
    // 宿主仍在运行时下面不会写中断标记，这里直接读当前状态。
    const activeRun = running ? rootRun(getView(sessionId)) : undefined
    const activeTurn = activeRun !== undefined && isActiveRunState(activeRun.state)
    if (!activeTurn && sessionBusy(sessionId)) {
      throw new RpcError(SessionErrorCode.Busy, { sessionId })
    }
    // 自动续轮只排队，绝不 steer 正在运行的一轮（ADR-0047）。
    if (flags.goalId !== undefined && (activeTurn || sessionBusy(sessionId))) return undefined
    // 没有宿主时仍处于运行中的运行，是上一个宿主崩溃留下的
    if (!running) markInterrupted(sessionId, 'host_lost')
    const view = getView(sessionId)
    const root = rootRun(view)
    const agent: RunAgentRef = flags.agent ?? root?.agent ?? options.runDefaults.agent
    const next = runConfig(agent, record.model)
    // 定时任务首轮显式无人值守；用户之后在同一会话里追问时回到交互模式。
    const desiredMode: RunMode =
      flags.unattended === true ? 'unattended' : runModeOf(record, options.runDefaults.mode)
    // 会话换了模型：停掉空闲的宿主，用新模型重新启动（等旧宿主退出后由调度启动）。
    // 引导注入当前轮时不换模型，下一轮才换。
    const modelChanged =
      !activeTurn && running && next.model !== undefined && !sameModel(next.model, slot!.model)
    // 定时任务轮结束后宿主仍以无人值守模式空闲；用户接管时重启成交互模式。
    // 宿主模式固定在进程生命周期内，只刷新权限不足以改变审批门与提问工具。
    const modeChanged = !activeTurn && running && slot!.mode !== desiredMode
    // 回退后旧宿主的历史已失效，同样停掉；新宿主启动时从事件日志重建。
    // 独立工作区被回收后也必须重启宿主，由启动流程先从快照恢复工作区。
    const workspaceReclaimed = record.workspaceReclaimed === true && !activeTurn
    const restart = modelChanged || modeChanged || flags.rewind !== undefined || workspaceReclaimed
    if (restart) void slot?.handle?.stop()
    const hostReady = running && !restart
    // 运行模式不同的旧运行（例如定时任务轮）不复用，用户接管时开一条交互运行。
    const resume =
      root !== undefined &&
      root.state !== 'disposed' &&
      acceptsInput(root.state) &&
      root.mode === desiredMode
    // 引导沿用当前运行的 runId；其余情况按能否直接继续决定。
    const runId = activeTurn ? root!.runId : resume ? root.runId : createId()
    const history = hostReady ? [] : rebuildHistory(events.readAfter(sessionId, 0), { runId })

    const messageId = createId()
    const batch: UnsequencedEvent[] = []
    // 目标与只读计划轮互斥（ADR-0047）：开始计划轮前先暂停，保证计划轮不计入目标轮次。
    // 运行中 / 等待审批时同样先暂停：随后 interrupt 产生的 turn.aborted(user) 看到已暂停就不会改成 user。
    if (mode === 'plan') {
      const goal = openGoal(view)
      if (goal?.status === 'active') {
        batch.push({
          ...header(sessionId, sessionId),
          type: EventTypes.GOAL_PAUSED,
          payload: { goalId: goal.goalId, reason: 'plan_mode' },
        })
      }
    }
    // 回退会在同一同步段暂停仍然活动的目标；重发轮不计入目标预算，也不注入目标。
    if (flags.rewind !== undefined) {
      const goal = openGoal(view)
      if (goal?.status === 'active') {
        batch.push({
          ...header(sessionId, sessionId),
          type: EventTypes.GOAL_PAUSED,
          payload: { goalId: goal.goalId, reason: 'rewind', detail: flags.rewind },
        })
      }
    }
    // 计划模式里中途再发一轮时，先把仍在待审的旧计划标为重规划，避免事件日志里叠两份 proposed。
    if (mode === 'plan' && flags.planKickoff !== true) {
      const pending = proposedPlan(view)
      if (pending) {
        const feedback = promptPlainText(typed).trim()
        batch.push({
          ...header(sessionId, root?.runId ?? sessionId),
          type: EventTypes.PLAN_REJECTED,
          payload: {
            planId: pending.planId,
            ...(feedback.length > 0 ? { feedback } : {}),
          },
        })
      }
    }
    batch.push({
      ...header(sessionId, runId),
      type: EventTypes.MESSAGE_USER,
      payload: {
        messageId,
        content: typed,
        ...(flags.goalId !== undefined ? { origin: 'goal' as const, goalId: flags.goalId } : {}),
        ...(flags.planKickoff === true ? { origin: 'plan' as const } : {}),
        ...(mentions && mentions.length > 0 ? { mentions } : {}),
        ...(skills && skills.length > 0 ? { skills } : {}),
        ...(agents && agents.length > 0 ? { agents } : {}),
        ...(sessions && sessions.length > 0 ? { sessions } : {}),
        ...(context !== undefined ? { context } : {}),
      },
    })
    events.publish(batch)
    if (flags.rewind !== undefined) syncProvisionalAutoTitle(sessionId)
    // 模型看到的是输入加上展开的引用；界面只显示输入本身。
    const content = userTurnContent({ content: typed, context })

    if (activeTurn && slot?.handle && (mode === 'plan' || requestedSend === 'interrupt')) {
      // 计划轮不能 steer 进正在跑 / 等待审批的一轮；显式 interrupt 先中止当前轮再开新一轮。
      send(sessionId, slot, slot.handle, { messageId, content, mode }, 'interrupt')
    } else if (activeTurn && slot?.handle) {
      // 引导：注入当前轮，在下一次模型调用前生效。不置 awaitingTurn（不会产生新的 turn.started）。
      // 活跃计划可能在这轮里刚修订，传递最新步骤供宿主校验后续工具调用。
      const plan = executionPlan(sessionId, 'normal')
      const taskLists = executionTaskLists(sessionId, 'normal')
      const handle = slot.handle
      const prompt = (hydrated: readonly ContentPart[]) =>
        handle.prompt({
          messageId,
          content: [...hydrated],
          send: 'steer',
          ...(plan ? { plan } : {}),
          ...(taskLists ? { taskLists } : {}),
        })
      if (!needsImageData(content)) {
        void prompt(content).catch((error) => onError(error))
      } else {
        void hydrateContent(content)
          .then(prompt)
          .catch((error) => onError(error))
      }
    } else if (slot?.handle && hostReady) {
      send(sessionId, slot, slot.handle, { messageId, content, mode })
    } else {
      waiting.set(sessionId, {
        runId,
        messageId,
        content,
        mode,
        history,
        run: resume
          ? {
              agent,
              model: next.model ?? root.model,
              mode: root.mode,
              limits: root.limits,
            }
          : {
              agent,
              model: next.model ?? record.model ?? options.runDefaults.model,
              mode: desiredMode,
              limits: next.limits,
            },
        resume: resume ? { state: root.state } : undefined,
        workspacePath: record.workspacePath,
      })
      pump()
    }
    return { messageId }
  }

  const goals = createSessionGoals({
    storage,
    events,
    ...(options.isLocked ? { isLocked: options.isLocked } : {}),
    isClosed: () => closed,
    now,
    createId,
    onError,
    requireSession,
    getView,
    sessionBusy,
    header,
    withGoalLock,
    runPrompt,
  })
  const { pauseActiveGoal } = goals

  /** 停止一个会话：取消排队输入，或中止正在跑的一轮；目标随之暂停（IPC `session.abort`）。 */
  async function abortSession(sessionId: string): Promise<Record<string, never>> {
    requireSession(sessionId)
    // 排队中的输入直接取消（用户消息保留在历史中）；这一轮不会产生 turn.aborted，
    // 因此要在目标锁内暂停活动目标，避免目标停在“active 但没有轮次”（ADR-0047）。
    if (waiting.delete(sessionId)) {
      await withGoalLock(sessionId, () => pauseActiveGoal(sessionId, 'user'))
      return {}
    }
    const slot = slots.get(sessionId)
    if (slot && !slot.handle) slot.cancelled = true
    if (slot?.handle?.state() === 'running') {
      const root = rootRun(getView(sessionId))
      const activeTurn = root !== undefined && isActiveRunState(root.state)
      await slot.handle.abort('user')
      // 运行中的轮次由 GoalService 监听 turn.aborted(user) 后统一暂停，避免两条暂停事件；
      // 宿主空闲或正在判定时不会产生轮次事件，这里直接暂停。
      if (!activeTurn) {
        await withGoalLock(sessionId, () => pauseActiveGoal(sessionId, 'user'))
      }
      return {}
    }
    // 宿主还没启动或已经退出：没有轮次事件，直接暂停。
    await withGoalLock(sessionId, () => pauseActiveGoal(sessionId, 'user'))
    return {}
  }

  /**
   * 项目被移除（`project.remove`）：项目随即从侧栏消失，目标不该继续在后台自动续轮。
   * 先以 `project_removed` 暂停仍未结束的目标，再停止忙着的会话——顺序不能反，
   * 否则中止产生的 `turn.aborted(user)` 会先把它记成“用户暂停”。空闲会话不重启宿主。
   */
  async function stopProjectSessions(projectId: string): Promise<void> {
    const records = storage.sessions.list({
      projectId,
      includeArchived: true,
      includeTrial: true,
      includeAutoFix: true,
    })
    for (const record of records) {
      const { sessionId } = record
      try {
        await withGoalLock(sessionId, () => {
          const goal = openGoal(getView(sessionId))
          if (goal?.status !== 'active') return
          events.publish([
            {
              ...header(sessionId, sessionId),
              type: EventTypes.GOAL_PAUSED,
              payload: { goalId: goal.goalId, reason: 'project_removed' },
            },
          ])
        })
        if (sessionBusy(sessionId)) await abortSession(sessionId)
      } catch (error) {
        onError(error)
      }
    }
  }

  const manager: SessionManager = createSessionCommands({
    options,
    storage,
    events,
    state: { views, slots, waiting, viewSnapshots },
    runPrompt,
    requireSession,
    transcriptFor,
    onError,
    currentAgent,
    createId,
    runConfig,
    runModeOf,
    header,
    getView,
    sessionBusy,
    requireRewindable,
    isTurnStart,
    publishRewind,
    updateIdle,
    markInterrupted,
    abortSession,
    stopProjectSessions,
    unsubscribe,
    now,
    isClosed: () => closed,
    setClosed: () => {
      closed = true
    },
    isRecovered: () => recovered,
    setRecovered: () => {
      recovered = true
    },
    goals,
  })

  function promptPlainText(content: readonly ContentPart[]): string {
    return content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
  }

  return manager
}

const sameModel = (a: ModelRef, b: ModelRef): boolean =>
  a.providerId === b.providerId && a.modelId === b.modelId
