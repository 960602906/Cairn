/**
 * 界面状态层（M0-15a，架构 §19、§22）：Zustand store 保存会话列表与各会话的事件投影。
 *
 * - **投影**：直接复用 `core` 的 `reduceSession`；持久化事件与实时增量都经它归约，seq 不大于
 *   `lastSeq` 的事件被忽略，因此补发与实时重叠时消息不重复。
 * - **订阅与恢复**：选中会话时 `session.subscribe(afterSeq)`，`afterSeq` 取已有投影的 `lastSeq`
 *   （首次或窗口刷新后为 0，从数据库补发）；订阅响应返回之前到达的实时事件先缓存，补发归约后再
 *   归约，避免补发的事件因 seq 较小被丢弃。同一时间只订阅当前会话，切走时取消订阅；投影保留，
 *   切回时只补发之后的事件。
 * - **等待开始**：输入已发送、但这一轮还没开始时，`awaitingTurn` 记下这段时间；收到
 *   `turn.started`（或该轮结束、会话崩溃）、发送失败或停止成功时清除。
 *
 * 不依赖 React 与 DOM，便于在 Node 中测试；组件通过 `useStore(store, selector)` 读取。
 */
import type { EventEnvelope, ProjectSummary } from '@cairn/protocol'
import { createStore } from 'zustand/vanilla'
import type { MainApi } from './api.js'
import { createCatalogSlice } from './session-store/catalog-slice.js'
import {
  createInitialSessionState,
  displayStatus,
  inspectionKey,
  readRecentAgents,
  reduceInto,
  toError,
  withStatus,
  withoutKey,
} from './session-store/helpers.js'
import { createSessionsSlice } from './session-store/sessions-slice.js'
import { createSettingsSlice } from './session-store/settings-slice.js'
import { createScheduleSlice } from './session-store/schedule-slice.js'
import { createMessagesSlice } from './session-store/messages-slice.js'
import type {
  SessionActions,
  SessionState,
  SessionStore,
  SliceContext,
} from './session-store/types.js'
import { createWorkspaceSlice } from './session-store/workspace-slice.js'
import { EventTypes } from '@cairn/protocol/runtime'

export { inspectionKey, readRecentAgents }
/** 合并密集的 `activity.changed` 推送，避免主线程与 IPC 被活动角标和会话列表刷新占满。 */
export const ACTIVITY_REFRESH_COALESCE_MS = 500

export type {
  CredentialStatus,
  GoalActionOutcome,
  InspectionState,
  Outcome,
  ProviderModelsResult,
  ProviderTestResult,
  SessionActions,
  SessionState,
  SessionStore,
} from './session-store/types.js'

export function createSessionStore(api: MainApi): SessionStore {
  const receive = (state: SessionState, sessionId: string, events: readonly EventEnvelope[]) =>
    reduceInto(state, sessionId, events)

  let workspaceSlice: ReturnType<typeof createWorkspaceSlice>
  let sessionsSlice: ReturnType<typeof createSessionsSlice>

  const store = createStore<SessionState & SessionActions>()((set, get) => {
    const run = async <T>(action: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await action()
      } catch (error) {
        set({ error: toError(error) })
        return undefined
      }
    }

    const setAwaiting = (sessionId: string, awaiting: boolean) =>
      set((state) => {
        const awaitingTurn = awaiting
          ? { ...state.awaitingTurn, [sessionId]: true as const }
          : withoutKey(state.awaitingTurn, sessionId)
        if (awaitingTurn === state.awaitingTurn) return {}
        const view = state.views[sessionId]
        return {
          awaitingTurn,
          sessions: view
            ? withStatus(state.sessions, sessionId, displayStatus({ awaitingTurn }, view))
            : state.sessions,
        }
      })

    const ctx: SliceContext = { api, set, get, run, setAwaiting }
    workspaceSlice = createWorkspaceSlice(ctx)
    sessionsSlice = createSessionsSlice(ctx, workspaceSlice.loaders)
    const catalogActions = createCatalogSlice(ctx)
    const settingsActions = createSettingsSlice(ctx)
    const scheduleActions = createScheduleSlice(ctx)
    const messagesActions = createMessagesSlice(ctx)

    return {
      ...createInitialSessionState(),
      ...sessionsSlice.actions,
      ...workspaceSlice.actions,
      ...catalogActions,
      ...settingsActions,
      ...scheduleActions,
      ...messagesActions,

      clearError: () => set({ error: undefined }),

      dispose() {
        clearTimeout(activityRefreshTimer)
        offEvents()
        offApprovals()
        offQuestions()
        offActivity()
        offSchedule()
        offAgents()
        offProjects()
        offUpdate()
        offCommands()
        offCommandOutput()
        sessionsSlice.subscription.clear()
        workspaceSlice.clearTracking()
      },
    }
  })

  const offEvents = api.on('session.events', ({ sessionId, events }) => {
    const buffer = sessionsSlice.subscription.getPending(sessionId)
    if (buffer) {
      buffer.push(...events)
      return
    }
    if (!sessionsSlice.subscription.isSubscribed(sessionId)) return
    store.setState((state) => receive(state, sessionId, events))
    // 恢复检查点会把之后的改动标记为已撤销（M2-07），同样要重新读取
    if (
      events.some(
        (e) => e.type === EventTypes.FILE_CHANGED || e.type === EventTypes.CHECKPOINT_RESTORED,
      )
    ) {
      void workspaceSlice.loaders.loadChanges(sessionId)
    }
    const changeSetEvents = events.filter((event) => event.type.startsWith('changeset.'))
    if (changeSetEvents.length > 0) {
      void workspaceSlice.loaders.loadChangeSets(sessionId)
      const ids = new Set<string>()
      for (const event of changeSetEvents) {
        if ('changeSetId' in event.payload && typeof event.payload.changeSetId === 'string') {
          ids.add(event.payload.changeSetId)
        }
      }
      for (const changeSetId of ids) {
        if (store.getState().changeSetDetails[changeSetId] !== undefined) {
          void workspaceSlice.loaders.loadChangeSet(sessionId, changeSetId)
        }
      }
    }
    // 跨会话消息（ADR-0067）：收到或发出消息、标记已读后重新读取本会话的信箱。
    if (events.some((event) => event.type.startsWith('session.message.'))) {
      void store.getState().listMessages(sessionId)
    }
  })
  const offApprovals = api.on('approval.changed', ({ sessionId }) => {
    if (sessionsSlice.subscription.isSubscribed(sessionId)) {
      void workspaceSlice.loaders.loadApprovals(sessionId)
    }
  })
  const offQuestions = api.on('question.changed', ({ sessionId }) => {
    if (sessionsSlice.subscription.isSubscribed(sessionId)) {
      void workspaceSlice.loaders.loadQuestions(sessionId)
    }
  })
  let activityRefreshTimer: ReturnType<typeof setTimeout> | undefined
  const scheduleActivityRefresh = () => {
    clearTimeout(activityRefreshTimer)
    activityRefreshTimer = setTimeout(() => {
      activityRefreshTimer = undefined
      void store.getState().refreshActivity()
      // 主进程的活动服务已全局观察所有会话；列表只需按快照刷新运行状态，
      // 不必把未选中会话的完整事件流订阅到界面。
      void store.getState().refreshSessions()
    }, ACTIVITY_REFRESH_COALESCE_MS)
  }
  const offActivity = api.on('activity.changed', () => {
    scheduleActivityRefresh()
  })
  const offSchedule = api.on('schedule.changed', () => {
    void store.getState().refreshSchedule()
  })
  const offAgents = api.on('agents.changed', () => {
    void store.getState().refreshAgents({ includeArchived: true })
  })
  const offProjects = api.on('projects.changed', ({ project }) => {
    store.setState((state) => {
      const index = state.projects.findIndex((item) => item.projectId === project.projectId)
      const projects: ProjectSummary[] =
        index === -1 ? [project, ...state.projects] : state.projects.with(index, project)
      return { projects }
    })
  })
  const offUpdate = api.on('update.status', (status) => {
    store.setState({ updateStatus: status })
  })
  const offCommands = api.on('command.changed', () => {
    void store.getState().refreshCommands()
  })
  const offCommandOutput = api.on('command.output', (event) => {
    store.getState().applyCommandOutput(event)
  })

  return store
}
