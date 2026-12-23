/**
 * 会话管理器实现 IPC `SessionCommands` 的那部分（列表、元数据、Agent / 团队、计划、压缩等）。
 *
 * 从这里拆出，避免会话管理器继续膨胀；调度状态与内部入口由调用方通过 `SessionCommandsContext`
 * 注入，模块本身不持有状态。
 */
import { writeFileSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import {
  isActiveRunState,
  resolveDelegationPolicy,
  rootRun,
  sessionHeadStatus,
  transcriptFileName,
  type SessionView,
} from '@cairn/core'
import {
  RpcError,
  SessionStatuses,
  isAgentDraftRef,
  type ModelRef,
  type RunAgentRef,
  type RunLimits,
  type RunMode,
  type SessionAttention,
  type UnsequencedEvent,
  EventTypes,
} from '@cairn/protocol'
import type { SessionRecord } from '@cairn/storage'
import { createSessionPlanCommands } from './session-manager-plans.js'
import { isPickedPath } from './trusted-paths.js'
import { workspaceErrorToRpcError } from './session-worktree.js'
import { readSessionListHeads, readSessionRunStates } from './session-manager-list-head.js'
import type { SessionGoals } from './session-manager-goals.js'
import {
  SessionErrorCode,
  type PendingPrompt,
  type RunPrompt,
  type SessionManager,
  type SessionManagerOptions,
  type Slot,
} from './session-manager-types.js'
import type { createSessionViewSnapshotCache } from './session-view-snapshot-cache.js'

type EventHeader = Omit<UnsequencedEvent, 'type' | 'payload'>

export interface SessionCommandsContext {
  readonly options: SessionManagerOptions
  readonly storage: SessionManagerOptions['storage']
  readonly events: SessionManagerOptions['events']
  readonly state: {
    readonly views: Map<string, SessionView>
    readonly slots: Map<string, Slot>
    readonly waiting: Map<string, PendingPrompt>
    readonly viewSnapshots: ReturnType<typeof createSessionViewSnapshotCache>
  }
  readonly runPrompt: RunPrompt
  readonly requireSession: (sessionId: string) => SessionRecord
  readonly transcriptFor: (sessionId: string) => string
  readonly onError: (error: unknown) => void
  readonly currentAgent: (sessionId: string) => RunAgentRef
  readonly createId: () => string
  readonly runConfig: (
    agent: RunAgentRef,
    sessionModel: ModelRef | undefined,
  ) => { model: ModelRef | undefined; limits: RunLimits }
  readonly runModeOf: (record: Pick<SessionRecord, 'kind'>, fallback: RunMode) => RunMode
  readonly header: (sessionId: string, runId: string) => EventHeader
  readonly getView: (sessionId: string) => SessionView
  readonly sessionBusy: (sessionId: string) => boolean
  readonly requireRewindable: (sessionId: string) => SessionView
  readonly isTurnStart: (view: SessionView, messageId: string) => boolean
  readonly publishRewind: (
    sessionId: string,
    runId: string,
    seq: number,
    reason: 'edit' | 'regenerate',
  ) => void
  readonly updateIdle: (sessionId: string, slot: Slot) => void
  readonly markInterrupted: (sessionId: string, reason: string) => number
  readonly abortSession: (sessionId: string) => Promise<Record<string, never>>
  readonly stopProjectSessions: (projectId: string) => Promise<void>
  readonly unsubscribe: () => void
  readonly now: () => number
  readonly isClosed: () => boolean
  readonly setClosed: () => void
  readonly isRecovered: () => boolean
  readonly setRecovered: () => void
  readonly goals: SessionGoals
}

export function createSessionCommands(ctx: SessionCommandsContext): SessionManager {
  const {
    options,
    storage,
    events,
    state,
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
    isClosed,
    setClosed,
    isRecovered,
    setRecovered,
    goals,
  } = ctx
  const { views, slots, waiting, viewSnapshots } = state
  const {
    setGoal,
    pauseGoal,
    resumeGoal,
    clearGoal,
    updateGoalCondition,
    promptGoal,
    canAutoContinue,
    goalView,
    goalTokenUsage,
    withGoalLock,
  } = goals

  function prepareSessionInput(input: {
    readonly projectPath: string
    readonly model?: ModelRef | undefined
  }) {
    const { projectPath, model: requested } = input
    if (isClosed()) throw new RpcError(SessionErrorCode.Closed)
    if (!isAbsolute(projectPath))
      throw new RpcError(SessionErrorCode.InvalidParams, { projectPath })
    // P1-2：渲染层不可信，只接受已登记项目或主进程对话框确认过的路径作为工作区。
    if (storage.projects.getByPath(projectPath) === undefined && !isPickedPath(projectPath)) {
      throw new RpcError(SessionErrorCode.UntrustedPath, { projectPath })
    }
    if (requested && options.models && !options.models.has(requested)) {
      throw new RpcError(SessionErrorCode.UnknownModel, { ...requested })
    }
    const model = requested ?? options.models?.defaultModel()
    const project =
      storage.projects.getByPath(projectPath) ??
      storage.projects.create({
        projectId: createId(),
        name: basename(projectPath),
        path: projectPath,
      })
    return { project, model }
  }

  /**
   * 建会话的唯一实现：定时任务也建普通会话，用户可以直接继续追问；无人值守只作用于
   * 首轮 Prompt（`promptScheduled`），不再通过会话种类区分。路径信任与模型校验一致。
   */
  function createSession(input: {
    readonly projectPath: string
    readonly title?: string | undefined
    readonly model?: ModelRef | undefined
    readonly sessionId?: string | undefined
    readonly workspacePath?: string | undefined
  }): { sessionId: string } {
    const { projectPath, title, model: requested } = input
    const { project, model } = prepareSessionInput({ projectPath, model: requested })
    const sessionId = input.sessionId ?? createId()
    const session = storage.sessions.create({
      sessionId,
      projectId: project.projectId,
      workspacePath: input.workspacePath ?? project.path,
      title: title ?? '',
      ...(model ? { model } : {}),
    })
    events.publish([
      {
        ...header(sessionId, sessionId),
        type: EventTypes.SESSION_CREATED,
        payload: {
          projectId: project.projectId,
          projectPath: project.path,
          workspacePath: session.workspacePath,
          title: session.title,
          ...(model ? { model } : {}),
        },
      },
    ])
    return { sessionId }
  }

  const manager: SessionManager = {
    create({ projectPath, title, model }) {
      return createSession({
        projectPath,
        ...(title === undefined ? {} : { title }),
        ...(model === undefined ? {} : { model }),
      })
    },

    async createIsolated({ projectPath, title, model, worktree }) {
      if (!worktree) {
        return createSession({
          projectPath,
          ...(title === undefined ? {} : { title }),
          ...(model === undefined ? {} : { model }),
        })
      }
      if (!options.createIsolatedWorkspace) {
        throw new RpcError('run.unsupported')
      }
      const { project, model: resolvedModel } = prepareSessionInput({ projectPath, model })
      const sessionId = createId()
      let workspacePath: string
      try {
        workspacePath = (
          await options.createIsolatedWorkspace({
            sessionId,
            projectId: project.projectId,
            projectPath: project.path,
          })
        ).workspacePath
      } catch (error) {
        throw workspaceErrorToRpcError(error)
      }
      try {
        return createSession({
          projectPath,
          sessionId,
          workspacePath,
          ...(title === undefined ? {} : { title }),
          ...(resolvedModel === undefined ? {} : { model: resolvedModel }),
        })
      } catch (error) {
        options.onSessionDeleted?.(sessionId)
        throw error
      }
    },

    promptScheduled(sessionId, text, agent) {
      const result: { messageId: string } | undefined = runPrompt(
        { sessionId, content: [{ type: 'text', text }] },
        {
          allowScheduled: true,
          unattended: true,
          ...(agent === undefined ? {} : { agent }),
        },
      )
      if (result === undefined) throw new RpcError(SessionErrorCode.Busy, { sessionId })
      return result
    },

    list({ includeArchived }) {
      // P1-4：列表用轻量头部（标题/时间来自会话记录，状态来自定向事件读取），
      // 不构建完整 `SessionView`，避免启动与首屏重放全部历史。
      const records = storage.sessions.list(includeArchived ? { includeArchived } : {})
      const heads = readSessionListHeads(
        events,
        records.map((session) => ({
          sessionId: session.sessionId,
          archived: session.archived,
        })),
      )
      const titleById = new Map(records.map((r) => [r.sessionId, r.title]))
      const approvalSessions = new Set(options.pendingApprovals?.() ?? [])
      const questionSessions = new Set(options.pendingQuestions?.() ?? [])
      const sessions = records.map((s) => {
        const head = heads.get(s.sessionId)!
        const status =
          waiting.has(s.sessionId) || (slots.has(s.sessionId) && !slots.get(s.sessionId)?.handle)
            ? ('running' as const)
            : sessionHeadStatus(head)
        const attention: SessionAttention | undefined = s.archived
          ? undefined
          : approvalSessions.has(s.sessionId) || status === SessionStatuses.WAITING_APPROVAL
            ? 'approval'
            : questionSessions.has(s.sessionId)
              ? 'question'
              : head.planPending
                ? 'plan'
                : undefined
        const parentTitle =
          s.forkedFromSessionId === undefined
            ? undefined
            : (titleById.get(s.forkedFromSessionId) ??
              storage.sessions.get(s.forkedFromSessionId)?.title)
        const forkedFrom =
          s.forkedFromSeq === undefined
            ? undefined
            : {
                ...(s.forkedFromSessionId === undefined
                  ? {}
                  : { sessionId: s.forkedFromSessionId }),
                ...(parentTitle === undefined ? {} : { title: parentTitle }),
                seq: s.forkedFromSeq,
                ...(s.forkedFromTurnId === undefined ? {} : { turnId: s.forkedFromTurnId }),
              }
        return {
          sessionId: s.sessionId,
          title: s.title,
          projectPath: s.projectPath,
          status,
          ...(attention === undefined ? {} : { attention }),
          kind: s.kind,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
          ...(s.model ? { model: s.model } : {}),
          ...(s.pinned ? { pinned: true } : {}),
          ...(s.autoHandleInbox ? { autoHandleInbox: true } : {}),
          ...(head.team ? { team: head.team } : {}),
          ...(s.workspacePath !== s.projectPath ? { worktree: true } : {}),
          ...(forkedFrom ? { forkedFrom } : {}),
        }
      })
      return { sessions }
    },

    setPinned({ sessionId, pinned }) {
      requireSession(sessionId)
      storage.sessions.setPinned(sessionId, pinned)
      return {}
    },

    setAutoHandleInbox({ sessionId, enabled }) {
      requireSession(sessionId)
      storage.sessions.setAutoHandleInbox(sessionId, enabled)
      return {}
    },

    transcript({ sessionId }) {
      return { markdown: transcriptFor(sessionId) }
    },

    searchText({ query, includeArchived }) {
      return {
        hits: storage.sessions.searchText(query.trim(), {
          limit: 100,
          ...(includeArchived === true ? { includeArchived: true } : {}),
        }),
      }
    },

    async exportTranscript({ sessionId }) {
      const session = requireSession(sessionId)
      const markdown = transcriptFor(sessionId)
      const target = await options.showSaveDialog?.(transcriptFileName(session.title))
      if (target === undefined) return { cancelled: true }
      try {
        ;(options.writeFile ?? writeFileSync)(target, markdown)
      } catch (error) {
        onError(error)
        throw new RpcError('fs.failed')
      }
      return { cancelled: false, path: target }
    },

    rename({ sessionId, title }) {
      requireSession(sessionId)
      const next = title.trim()
      storage.sessions.rename(sessionId, next)
      events.publish([
        {
          ...header(sessionId, sessionId),
          type: EventTypes.SESSION_RENAMED,
          payload: { title: next, source: 'user' },
        },
      ])
      return {}
    },

    archive({ sessionId }) {
      requireSession(sessionId)
      if (sessionBusy(sessionId) || options.isLocked?.(sessionId)) {
        throw new RpcError(SessionErrorCode.Busy, { sessionId })
      }
      storage.sessions.archive(sessionId)
      events.publish([
        { ...header(sessionId, sessionId), type: EventTypes.SESSION_ARCHIVED, payload: {} },
      ])
      return {}
    },

    unarchive({ sessionId }) {
      requireSession(sessionId)
      storage.sessions.unarchive(sessionId)
      events.publish([
        { ...header(sessionId, sessionId), type: EventTypes.SESSION_UNARCHIVED, payload: {} },
      ])
      return {}
    },

    convertScheduled({ sessionId }) {
      const record = requireSession(sessionId)
      if (record.kind !== 'scheduled') {
        throw new RpcError(SessionErrorCode.NotScheduled, { sessionId })
      }
      if (sessionBusy(sessionId) || options.isLocked?.(sessionId)) {
        throw new RpcError(SessionErrorCode.Busy, { sessionId })
      }
      storage.sessions.setKind(sessionId, 'normal')
      return {}
    },

    setModel({ sessionId, model }) {
      requireSession(sessionId)
      if (options.models && !options.models.has(model)) {
        throw new RpcError(SessionErrorCode.UnknownModel, { ...model })
      }
      storage.sessions.setModel(sessionId, model)
      events.publish([
        {
          ...header(sessionId, sessionId),
          type: EventTypes.SESSION_MODEL_CHANGED,
          payload: { model },
        },
      ])
      return {}
    },

    /**
     * 彻底删除会话：连同事件一起删掉，不可恢复。只对已归档的会话用。
     * 运行中的会话不能删（归档的会话本来就不在跑）。
     */
    delete({ sessionId }) {
      const record = requireSession(sessionId)
      if (sessionBusy(sessionId) || options.isLocked?.(sessionId)) {
        throw new RpcError(SessionErrorCode.Busy, { sessionId })
      }
      if (!record.archived) throw new RpcError(SessionErrorCode.NotArchived, { sessionId })
      storage.sessions.remove(sessionId)
      viewSnapshots.invalidate(sessionId)
      // P1-4：删除后释放内存缓存，避免长时间使用后单调增长。
      views.delete(sessionId)
      waiting.delete(sessionId)
      slots.delete(sessionId)
      options.onSessionDeleted?.(sessionId)
      return {}
    },

    /**
     * 设定本会话的思考强度：写库并广播事件，下一轮（下次启动宿主）生效。
     * 模型不支持推理时宿主会忽略这个设置。
     */
    setThinkingLevel({ sessionId, thinkingLevel }) {
      requireSession(sessionId)
      storage.sessions.setThinkingLevel(sessionId, thinkingLevel)
      events.publish([
        {
          ...header(sessionId, sessionId),
          type: EventTypes.SESSION_THINKING_LEVEL_CHANGED,
          payload: { thinkingLevel },
        },
      ])
      return {}
    },

    /**
     * 切换 Agent（M3-11）：新建一个运行，`run.created` 引用 `id@version`，之前的对话作为历史
     * （下一次输入时重建）。运行中不能切换；空闲的宿主先停止，新宿主带新 Agent 的指令与工具。
     */
    /** 当前 Agent 的委派范围（M4-02）：`@Agent` 候选与展开都只认这份名单。 */
    delegationTargets({ sessionId, agent, teamId }) {
      // 已经有会话时以会话当前 Agent 为准；新对话页按调用方传入的团队 / Agent 计算。
      const ref =
        sessionId === undefined ? (agent ?? options.runDefaults.agent) : currentAgent(sessionId)
      const definition =
        sessionId !== undefined
          ? (options.resolveSessionAgent?.(sessionId, ref) ?? options.resolveAgent?.(ref))
          : teamId !== undefined
            ? options.resolveTeamAgent?.(teamId)
            : options.resolveAgent?.(ref)
      const policy = resolveDelegationPolicy(definition?.delegation)
      return { enabled: policy.enabled, agentIds: [...policy.allowedAgents] }
    },

    async setAgent({ sessionId, agent }) {
      if (isClosed()) throw new RpcError(SessionErrorCode.Closed)
      const record = requireSession(sessionId)
      if (sessionBusy(sessionId) || options.isLocked?.(sessionId)) {
        throw new RpcError(SessionErrorCode.Busy, { sessionId })
      }
      if (!options.resolveAgent?.(agent)) {
        throw new RpcError(SessionErrorCode.AgentNotFound, { ...agent })
      }
      const slot = slots.get(sessionId)
      if (slot?.handle && slot.handle.state() === 'running') await slot.handle.stop()
      const next = runConfig(agent, record.model)
      const model = next.model ?? record.model ?? options.runDefaults.model
      if (!model) throw new RpcError(SessionErrorCode.UnknownModel)
      const runId = createId()
      const batch: UnsequencedEvent[] = [
        {
          ...header(sessionId, runId),
          type: EventTypes.RUN_CREATED,
          payload: {
            agent,
            model,
            mode: runModeOf(record, options.runDefaults.mode),
            limits: next.limits,
          },
        },
      ]
      // 换回普通 Agent 就离开团队：协作说明不再并入之后的每一轮。
      if (getView(sessionId).info?.team !== undefined) {
        batch.push({
          ...header(sessionId, runId),
          type: EventTypes.SESSION_TEAM_CHANGED,
          payload: {},
        })
      }
      events.publish(batch)
      return {}
    },

    /**
     * 选用团队模板（M7-09）：以主控 Agent 为根新建运行，并记下模板；之后每一轮并入
     * 最新已发布版本的委派覆盖与协作说明。`null` 取消绑定，当前 Agent 保持不变
     * （要换回某个 Agent 用 `setAgent`，它会一并离开团队）。
     */
    async setTeam({ sessionId, teamId }) {
      if (isClosed()) throw new RpcError(SessionErrorCode.Closed)
      const record = requireSession(sessionId)
      if (record.kind !== 'normal') {
        throw new RpcError(SessionErrorCode.TeamUnavailable, { sessionId })
      }
      if (sessionBusy(sessionId) || options.isLocked?.(sessionId)) {
        throw new RpcError(SessionErrorCode.Busy, { sessionId })
      }
      const view = getView(sessionId)
      const current = view.info?.team
      const slot = slots.get(sessionId)
      const stopIdleHost = async () => {
        if (slot?.handle && slot.handle.state() === 'running') await slot.handle.stop()
      }
      if (teamId === null) {
        if (current === undefined) return {}
        // 宿主空闲时仍带着团队说明：停掉它，下一次输入按普通 Agent 重新启动。
        await stopIdleHost()
        events.publish([
          { ...header(sessionId, sessionId), type: EventTypes.SESSION_TEAM_CHANGED, payload: {} },
        ])
        return {}
      }
      const resolved = options.resolveTeam?.(teamId)
      if (!resolved) throw new RpcError(SessionErrorCode.TeamUnavailable, { teamId })
      // 同一个模板的同一个版本已经在用：不打断宿主，也不制造重复的运行分隔。
      if (current?.teamId === teamId && current.version === resolved.team.version) return {}
      await stopIdleHost()
      // 根 Agent 没变（例如只更新了模板版本）时保留原来的运行，下一轮照常重建宿主；
      // 还没有运行、或换到了另一个主控时才新建运行。
      const root = rootRun(view)
      const restart =
        root === undefined ||
        isAgentDraftRef(root.agent) ||
        root.agent.id !== resolved.coordinator.id ||
        root.agent.version !== resolved.coordinator.version
      const runId = restart ? createId() : sessionId
      const batch: UnsequencedEvent[] = [
        {
          ...header(sessionId, runId),
          type: EventTypes.SESSION_TEAM_CHANGED,
          payload: { team: resolved.team },
        },
      ]
      if (restart) {
        const next = runConfig(resolved.coordinator, record.model)
        const model = next.model ?? record.model ?? options.runDefaults.model
        if (!model) throw new RpcError(SessionErrorCode.UnknownModel)
        batch.push({
          ...header(sessionId, runId),
          type: EventTypes.RUN_CREATED,
          payload: {
            agent: resolved.coordinator,
            model,
            mode: runModeOf(record, options.runDefaults.mode),
            limits: next.limits,
          },
        })
      }
      events.publish(batch)
      return {}
    },

    prompt: (params) => runPrompt(params),

    setGoal,
    pauseGoal,
    resumeGoal,
    clearGoal,
    updateGoalCondition,
    promptGoal,
    canAutoContinue,
    goalView,
    goalUsage: goalTokenUsage,
    withGoalLock,

    ...createSessionPlanCommands({
      options,
      events,
      slots,
      waiting,
      now,
      isClosed,
      onError,
      getView,
      requireSession,
      sessionBusy,
      requireRewindable,
      isTurnStart,
      publishRewind,
      header,
      runPrompt,
    }),

    abort: ({ sessionId }) => abortSession(sessionId),

    stopProjectSessions,

    isBusy: sessionBusy,

    recoverInterrupted() {
      if (isRecovered()) return 0
      setRecovered()
      let count = 0
      for (const session of storage.sessions.list({
        includeArchived: true,
        includeTrial: true,
        includeAutoFix: true,
      })) {
        if (slots.has(session.sessionId)) continue
        try {
          // P1-4：先用定向读取判断有没有未完成的运行；大多数会话（空闲/已结束/无运行）
          // 不需要重放完整历史。归档会话也要检查：崩溃后归档的会话仍可能有未完成运行。
          const unfinished = readSessionRunStates(events, session.sessionId).some(
            (run) => isActiveRunState(run.state) || run.state === 'aborting',
          )
          if (unfinished) count += markInterrupted(session.sessionId, 'app_restart')
        } catch (error) {
          onError(error)
        }
      }
      return count
    },

    activeSessions: () => [...slots.keys()],
    queuedSessions: () => [...waiting.keys()],

    refreshPermissions(sessionIds) {
      for (const [sessionId, slot] of slots) {
        if (sessionIds && !sessionIds.includes(sessionId)) continue
        slot.handle?.refreshPermissions().catch(onError)
      }
    },

    refreshHooks(sessionIds) {
      for (const [sessionId, slot] of slots) {
        if (sessionIds && !sessionIds.includes(sessionId)) continue
        slot.handle?.refreshHooks().catch(onError)
      }
    },

    refreshTools() {
      for (const [sessionId, slot] of slots) {
        slot.stale = true
        updateIdle(sessionId, slot)
      }
    },

    refreshTeam(teamId) {
      for (const [sessionId, slot] of slots) {
        if (getView(sessionId).info?.team?.teamId !== teamId) continue
        slot.stale = true
        updateIdle(sessionId, slot)
      }
    },

    async shutdown() {
      setClosed()
      waiting.clear()
      viewSnapshots.shutdown()
      unsubscribe()
      const all = [...slots.values()]
      for (const slot of all) {
        if (slot.idleTimer !== undefined) clearTimeout(slot.idleTimer)
        slot.idleTimer = undefined
        if (slot.handle) void slot.handle.stop()
      }
      await Promise.all(all.map((slot) => slot.gone))
    },
  }

  return manager
}
