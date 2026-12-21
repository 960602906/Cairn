import type {
  BackgroundCommandOutput,
  ChangeSetInfo,
  CommandOutputChunk,
  CommandOutputPush,
  ProjectSummary,
} from '@cairn/protocol'
import { inspectionKey, questionResolution, toError, withoutKey } from './helpers.js'
import type { SessionActions, SliceContext } from './types.js'

export interface WorkspaceLoaders {
  readonly loadApprovals: (sessionId: string) => Promise<void>
  readonly loadQuestions: (sessionId: string) => Promise<void>
  readonly loadChanges: (sessionId: string) => Promise<void>
  readonly loadChangeSets: (sessionId: string) => Promise<void>
  readonly loadChangeSet: (
    sessionId: string,
    changeSetId: string,
  ) => Promise<ChangeSetInfo | undefined>
}

export type WorkspaceActionKeys =
  | 'resolveApproval'
  | 'resolveQuestion'
  | 'previewRestore'
  | 'restoreCheckpoint'
  | 'loadChanges'
  | 'changeContent'
  | 'revertChanges'
  | 'revertHunk'
  | 'loadChangeSets'
  | 'loadChangeSet'
  | 'ensureChangeSetLoaded'
  | 'createChangeSet'
  | 'applyChangeSet'
  | 'rejectChangeSet'
  | 'resolveChangeSetConflict'
  | 'searchFiles'
  | 'pathsExist'
  | 'inspectRun'
  | 'refreshProjects'
  | 'openProject'
  | 'updateProject'
  | 'removeProject'
  | 'addProjectFolder'
  | 'removeProjectFolder'
  | 'refreshActivity'
  | 'refreshCommands'
  | 'loadCommandOutput'
  | 'subscribeCommandOutput'
  | 'unsubscribeCommandOutput'
  | 'applyCommandOutput'
  | 'stopCommand'
  | 'resolveActivity'
  | 'onActivityOpen'

export function createWorkspaceSlice({ api, set, get, run }: SliceContext): {
  readonly actions: Pick<SessionActions, WorkspaceActionKeys>
  readonly loaders: WorkspaceLoaders
  readonly clearTracking: () => void
} {
  /** 各会话最近一次读取改动记录的序号：较早的请求晚返回时丢弃。 */
  const changeRequests = new Map<string, number>()
  /** 各会话最近一次读取未决审批的序号：较早的请求晚返回时丢弃（P1-12）。 */
  const approvalRequests = new Map<string, number>()
  /** 各会话最近一次读取未回答提问的序号：同上（P1-12）。 */
  const questionRequests = new Map<string, number>()
  /** 各会话最近一次读取改动集汇总的序号。 */
  const changeSetListRequests = new Map<string, number>()
  /** 各改动集最近一次读取详情的序号。 */
  const changeSetRequests = new Map<string, number>()
  /** 按需读取改动集的进行中请求：同一改动集只请求一次。 */
  const changeSetLoads = new Map<string, Promise<ChangeSetInfo | undefined>>()
  /** 首屏多处同时读取的全局数据：进行中请求复用，避免重复 IPC。 */
  let projectsLoad: Promise<readonly ProjectSummary[] | undefined> | undefined
  /** 项目列表变更代次：`updateProject` 完成后递增，避免较慢的 `project.list` 覆盖较新的信任状态。 */
  let projectsEpoch = 0
  /** 活动列表：进行中请求复用，期间的再次请求合并为完成后的一次刷新。 */
  let activityLoad: Promise<void> | undefined
  let activityRefreshQueued = false
  /** 检查器请求序号：切换标签后较早的响应不应覆盖新结果。 */
  const inspectionRequests = new Map<string, number>()
  /** 命令输出订阅引用计数：多个展开处共享一次 IPC 订阅。 */
  const commandOutputRefs = new Map<string, number>()
  /** 命令输出已接收到的绝对字符 offset，用于判断推送是否连续。 */
  const commandOutputOffsets = new Map<string, number>()
  const COMMAND_OUTPUT_LIMIT = 100_000

  const outputChars = (output: BackgroundCommandOutput): number =>
    output.chunks.reduce((total, chunk) => total + chunk.text.length, 0) + output.omittedChars

  const appendCommandChunks = (
    current: BackgroundCommandOutput,
    chunks: readonly CommandOutputChunk[],
  ): BackgroundCommandOutput | undefined => {
    const added = chunks.reduce((total, chunk) => total + chunk.text.length, 0)
    if (outputChars(current) + added > COMMAND_OUTPUT_LIMIT) return undefined
    const merged = [...current.chunks]
    for (const chunk of chunks) {
      const last = merged.at(-1)
      if (last?.stream === chunk.stream) {
        merged[merged.length - 1] = { stream: last.stream, text: last.text + chunk.text }
      } else {
        merged.push({ ...chunk })
      }
    }
    return { ...current, chunks: merged }
  }

  /** 重新读取会话的未决审批；失败时保留之前的结果，较早的请求晚返回时丢弃（P1-12）。 */
  const loadApprovals = async (sessionId: string) => {
    const request = (approvalRequests.get(sessionId) ?? 0) + 1
    approvalRequests.set(sessionId, request)
    const result = await run(() => api.request('approval.pending', { sessionId }))
    if (result && approvalRequests.get(sessionId) === request) {
      set((state) => ({ approvals: { ...state.approvals, [sessionId]: result.approvals } }))
    }
  }

  /** 重新读取会话的未回答提问；失败时保留之前的结果，较早的请求晚返回时丢弃（P1-12）。 */
  const loadQuestions = async (sessionId: string) => {
    const request = (questionRequests.get(sessionId) ?? 0) + 1
    questionRequests.set(sessionId, request)
    const result = await run(() => api.request('question.pending', { sessionId }))
    if (result && questionRequests.get(sessionId) === request) {
      set((state) => ({ questions: { ...state.questions, [sessionId]: result.questions } }))
    }
  }

  const loadChanges = async (sessionId: string) => {
    const request = (changeRequests.get(sessionId) ?? 0) + 1
    changeRequests.set(sessionId, request)
    const result = await run(() => api.request('changes.list', { sessionId }))
    if (result && changeRequests.get(sessionId) === request) {
      // 测试替身可能不返回列表
      set((state) => ({ changes: { ...state.changes, [sessionId]: result.changes ?? [] } }))
    }
  }

  const loadChangeSets = async (sessionId: string) => {
    const request = (changeSetListRequests.get(sessionId) ?? 0) + 1
    changeSetListRequests.set(sessionId, request)
    set((state) => ({
      changeSetsLoading: { ...state.changeSetsLoading, [sessionId]: true },
    }))
    try {
      const result = await api.request('changeset.list', { sessionId })
      if (changeSetListRequests.get(sessionId) !== request) return
      set((state) => ({
        changeSets: { ...state.changeSets, [sessionId]: result.changeSets ?? [] },
        changeSetsLoading: { ...state.changeSetsLoading, [sessionId]: false },
      }))
    } catch (error) {
      if (changeSetListRequests.get(sessionId) !== request) return
      set((state) => ({
        changeSetsLoading: { ...state.changeSetsLoading, [sessionId]: false },
        error: toError(error),
      }))
    }
  }

  const loadChangeSet = async (sessionId: string, changeSetId: string) => {
    const request = (changeSetRequests.get(changeSetId) ?? 0) + 1
    changeSetRequests.set(changeSetId, request)
    set((state) => ({
      changeSetLoading: { ...state.changeSetLoading, [changeSetId]: true },
      changeSetErrors: withoutKey(state.changeSetErrors, changeSetId),
    }))
    try {
      const result = await api.request('changeset.get', { sessionId, changeSetId })
      if (changeSetRequests.get(changeSetId) !== request) return undefined
      set((state) => ({
        changeSetDetails: { ...state.changeSetDetails, [changeSetId]: result.changeSet },
        changeSetLoading: { ...state.changeSetLoading, [changeSetId]: false },
      }))
      return result.changeSet
    } catch (error) {
      if (changeSetRequests.get(changeSetId) !== request) return undefined
      set((state) => ({
        changeSetLoading: { ...state.changeSetLoading, [changeSetId]: false },
        changeSetErrors: { ...state.changeSetErrors, [changeSetId]: toError(error) },
      }))
      return undefined
    }
  }

  /** 按需读取改动集详情：已缓存直接返回，正在读取就复用同一个请求。 */
  const ensureChangeSetLoaded = async (
    sessionId: string,
    changeSetId: string,
  ): Promise<ChangeSetInfo | undefined> => {
    const cached = get().changeSetDetails[changeSetId]
    if (cached !== undefined) return cached
    const inflight = changeSetLoads.get(changeSetId)
    if (inflight !== undefined) return inflight
    const request = loadChangeSet(sessionId, changeSetId).finally(() => {
      changeSetLoads.delete(changeSetId)
    })
    changeSetLoads.set(changeSetId, request)
    return request
  }

  const mutateChangeSet = async (
    sessionId: string,
    changeSetId: string,
    action: () => Promise<{ changeSet: ChangeSetInfo }>,
  ) => {
    set((state) => ({
      changeSetLoading: { ...state.changeSetLoading, [changeSetId]: true },
      changeSetErrors: withoutKey(state.changeSetErrors, changeSetId),
    }))
    try {
      const result = await action()
      set((state) => ({
        changeSetDetails: { ...state.changeSetDetails, [changeSetId]: result.changeSet },
        changeSetLoading: { ...state.changeSetLoading, [changeSetId]: false },
      }))
      await Promise.all([loadChangeSets(sessionId), loadChanges(sessionId)])
      return result.changeSet
    } catch (error) {
      set((state) => ({
        changeSetLoading: { ...state.changeSetLoading, [changeSetId]: false },
        changeSetErrors: { ...state.changeSetErrors, [changeSetId]: toError(error) },
      }))
      return undefined
    }
  }

  const actions: Pick<SessionActions, WorkspaceActionKeys> = {
    async searchFiles(scope, query, limit) {
      try {
        return await api.request('fs.search', {
          ...scope,
          query,
          ...(limit !== undefined ? { limit } : {}),
        })
      } catch {
        return { entries: [], truncated: false }
      }
    },

    async pathsExist(projectId, paths) {
      if (paths.length === 0) return new Map()
      try {
        const result = await api.request('fs.exists', { projectId, paths: [...paths] })
        return new Map(Object.entries(result.resolved))
      } catch {
        return new Map()
      }
    },

    async resolveApproval(approvalId, decision, feedback) {
      const sessionId = get().activeSessionId
      if (sessionId === undefined) return false
      const trimmed = feedback?.trim()
      const resolved = await run(() =>
        api.request('approval.resolve', {
          sessionId,
          approvalId,
          decision,
          ...(decision === 'deny' && trimmed ? { feedback: trimmed } : {}),
        }),
      )
      await loadApprovals(sessionId)
      return resolved !== undefined
    },

    async resolveQuestion(questionId, resolution) {
      const sessionId = get().activeSessionId
      if (sessionId === undefined) return false
      const resolved = await run(() =>
        api.request('question.resolve', {
          sessionId,
          questionId,
          ...questionResolution(resolution),
        }),
      )
      await loadQuestions(sessionId)
      return resolved !== undefined
    },

    async refreshProjects() {
      // 首屏 WorkspaceList 与 NewSession 会同时读取；列表为空时复用进行中的请求。
      if (get().projects.length === 0 && projectsLoad !== undefined) return projectsLoad
      const epochAtStart = projectsEpoch
      const request = (async () => {
        const result = await run(() => api.request('project.list', {}))
        // 旧版主进程或测试替身可能不返回列表
        if (!result) return undefined
        if (epochAtStart !== projectsEpoch) return get().projects
        set({ projects: result.projects ?? [] })
        return result.projects ?? []
      })().finally(() => {
        projectsLoad = undefined
      })
      projectsLoad = request
      return request
    },

    async openProject() {
      // 系统文件夹对话框可能超过默认 RPC 超时；不限时等待，避免误报 rpc.timeout。
      try {
        const result = await api.request('project.open', {}, { timeoutMs: 0 })
        const project = result?.project
        if (!project) return undefined
        set((state) => ({
          projects: [project, ...state.projects.filter((p) => p.projectId !== project.projectId)],
          // 若先前有超时残留，打开成功后清掉。
          error: undefined,
        }))
        return project
      } catch (error) {
        set({ error: toError(error) })
        // 对话框可能已登记成功：刷新一次，成功则不当作失败。
        const projects = await get().refreshProjects()
        if (projects !== undefined && get().error?.code === 'rpc.timeout') {
          set({ error: undefined })
        }
        return undefined
      }
    },

    async updateProject(projectId, patch) {
      projectsEpoch += 1
      const project = await run(() => api.request('project.update', { projectId, ...patch }))
      if (!project) return undefined
      projectsEpoch += 1
      set((state) => ({
        projects: state.projects.map((item) => (item.projectId === projectId ? project : item)),
      }))
      return project
    },

    async addProjectFolder(projectId, path) {
      const project = await run(() => api.request('project.addFolder', { projectId, path }))
      if (!project) return undefined
      set((state) => ({
        projects: state.projects.map((item) => (item.projectId === projectId ? project : item)),
      }))
      return project
    },

    async removeProjectFolder(projectId, path) {
      const project = await run(() => api.request('project.removeFolder', { projectId, path }))
      if (!project) return undefined
      set((state) => ({
        projects: state.projects.map((item) => (item.projectId === projectId ? project : item)),
      }))
      return project
    },

    async removeProject(projectId) {
      const removed = await run(() => api.request('project.remove', { projectId }))
      if (removed === undefined) return false
      set((state) => ({
        projects: state.projects.filter((item) => item.projectId !== projectId),
      }))
      // 移除最后一个项目时主进程会补种默认项目，重新读取才能立刻显示。
      await get().refreshProjects()
      return true
    },

    async inspectRun(sessionId, runId) {
      const key = inspectionKey(sessionId, runId)
      const request = (inspectionRequests.get(key) ?? 0) + 1
      inspectionRequests.set(key, request)
      set((state) => ({
        inspections: {
          ...state.inspections,
          [key]: { loading: true, result: state.inspections[key]?.result, error: undefined },
        },
      }))
      try {
        const result = await api.request(
          'run.inspect',
          runId === undefined ? { sessionId } : { sessionId, runId },
        )
        if (inspectionRequests.get(key) === request) {
          set((state) => ({
            inspections: {
              ...state.inspections,
              [key]: { loading: false, result, error: undefined },
            },
          }))
        }
        return result
      } catch (error) {
        if (inspectionRequests.get(key) === request) {
          set((state) => ({
            inspections: {
              ...state.inspections,
              [key]: {
                loading: false,
                result: state.inspections[key]?.result,
                error: toError(error),
              },
            },
          }))
        }
        return undefined
      }
    },

    async refreshActivity(options) {
      // 活动事件可能密集到达：进行中只记一次“再刷新”，避免请求风暴。
      if (activityLoad !== undefined) {
        activityRefreshQueued = true
        return activityLoad
      }
      const showLoading = options?.showLoading === true || get().activity === undefined
      activityLoad = (async () => {
        if (showLoading) {
          set({ activityLoading: true, activityError: undefined })
        }
        try {
          const result = await api.request('activity.list', {})
          set({ activity: result, activityLoading: false })
        } catch (error) {
          set({ activityLoading: false, activityError: toError(error) })
        }
      })().finally(() => {
        activityLoad = undefined
      })
      const current = activityLoad
      await current
      if (activityRefreshQueued) {
        activityRefreshQueued = false
        void get().refreshActivity()
      }
    },

    async refreshCommands() {
      set({ commandsLoading: true })
      const result = await run(() => api.request('command.list', {}))
      set({ commandsLoading: false })
      if (result?.commands) set({ commands: result.commands })
    },

    async loadCommandOutput(commandId) {
      const result = await run(() => api.request('command.output', { commandId }))
      if (result) {
        commandOutputOffsets.set(commandId, outputChars(result))
        set((state) => ({
          commandOutputs: { ...state.commandOutputs, [commandId]: result },
        }))
      }
      return result
    },

    async subscribeCommandOutput(commandId) {
      const refs = commandOutputRefs.get(commandId) ?? 0
      commandOutputRefs.set(commandId, refs + 1)
      if (refs > 0) return
      const result = await run(() => api.request('command.subscribeOutput', { commandId }))
      if (result?.output !== undefined) {
        commandOutputOffsets.set(commandId, result.offset)
        set((state) => ({
          commandOutputs: { ...state.commandOutputs, [commandId]: result.output },
        }))
        return
      }
      // 旧版主进程没有订阅接口时退回快照。
      await get().loadCommandOutput(commandId)
    },

    unsubscribeCommandOutput(commandId) {
      const refs = commandOutputRefs.get(commandId) ?? 0
      if (refs > 1) {
        commandOutputRefs.set(commandId, refs - 1)
        return
      }
      commandOutputRefs.delete(commandId)
      void run(() => api.request('command.unsubscribeOutput', { commandId }))
    },

    applyCommandOutput(event: CommandOutputPush) {
      const current = get().commandOutputs[event.commandId]
      const expected = commandOutputOffsets.get(event.commandId)
      if (current === undefined || expected === undefined) {
        void get().loadCommandOutput(event.commandId)
        return
      }
      if (event.offset < expected) return
      if (event.offset > expected) {
        void get().loadCommandOutput(event.commandId)
        return
      }
      const next = appendCommandChunks(current, event.chunks)
      if (next === undefined) {
        // 超过渲染层保留上限：回到主进程的头尾快照。
        void get().loadCommandOutput(event.commandId)
        return
      }
      const received = event.chunks.reduce((total, chunk) => total + chunk.text.length, 0)
      commandOutputOffsets.set(event.commandId, expected + received)
      set((state) => ({
        commandOutputs: { ...state.commandOutputs, [event.commandId]: next },
      }))
      if (event.done) void get().refreshCommands()
    },

    async stopCommand(commandId) {
      const stopped = await run(() => api.request('command.stop', { commandId }))
      if (!stopped) return false
      await get().refreshCommands()
      await get().loadCommandOutput(commandId)
      return true
    },

    async resolveActivity(approvalId, decision, feedback) {
      const done = await run(() =>
        api.request(
          'activity.resolve',
          feedback === undefined || feedback.trim() === ''
            ? { approvalId, decision }
            : { approvalId, decision, feedback: feedback.trim() },
        ),
      )
      if (done === undefined) return false
      await get().refreshActivity()
      return true
    },

    onActivityOpen: (listener) => api.on('activity.open', listener),

    previewRestore: (sessionId, checkpointId) =>
      run(() => api.request('checkpoint.preview', { sessionId, checkpointId })),

    restoreCheckpoint: (sessionId, checkpointId) =>
      // 恢复大工作区的检查点可能要重放很多文件，可能超过默认 30 秒 RPC 超时（P1-5）。
      run(() => api.request('checkpoint.restore', { sessionId, checkpointId }, { timeoutMs: 0 })),

    loadChanges,

    loadChangeSets,

    loadChangeSet,

    ensureChangeSetLoaded,

    async createChangeSet(sessionId) {
      const created = await run(() => api.request('changeset.create', { sessionId }))
      if (!created) return undefined
      await loadChangeSets(sessionId)
      return created.changeSetId
    },

    applyChangeSet: (sessionId, changeSetId, paths) =>
      mutateChangeSet(sessionId, changeSetId, () =>
        api.request(
          'changeset.apply',
          paths === undefined
            ? { sessionId, changeSetId }
            : { sessionId, changeSetId, paths: [...paths] },
        ),
      ),

    rejectChangeSet: (sessionId, changeSetId, paths) =>
      mutateChangeSet(sessionId, changeSetId, () =>
        api.request(
          'changeset.reject',
          paths === undefined
            ? { sessionId, changeSetId }
            : { sessionId, changeSetId, paths: [...paths] },
        ),
      ),

    resolveChangeSetConflict: (sessionId, changeSetId, path, resolution) =>
      mutateChangeSet(sessionId, changeSetId, () =>
        api.request('changeset.resolveConflict', {
          sessionId,
          changeSetId,
          path,
          resolution,
        }),
      ),

    changeContent: (sessionId, changeId) =>
      run(() => api.request('changes.content', { sessionId, changeId })),

    async revertChanges(sessionId, changeIds) {
      const done = await run(() =>
        api.request('changes.revert', { sessionId, changeIds: [...changeIds] }),
      )
      await loadChanges(sessionId)
      return done !== undefined
    },

    async revertHunk(sessionId, changeId, hunkIndex) {
      const done = await run(() =>
        api.request('changes.revertHunk', { sessionId, changeId, hunkIndex }),
      )
      await loadChanges(sessionId)
      return done !== undefined
    },
  }

  return {
    actions,
    loaders: {
      loadApprovals,
      loadQuestions,
      loadChanges,
      loadChangeSets,
      loadChangeSet,
    },
    clearTracking() {
      inspectionRequests.clear()
      changeSetListRequests.clear()
      changeSetRequests.clear()
      changeSetLoads.clear()
    },
  }
}
