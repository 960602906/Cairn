/**
 * 宿主监督器的装配（从 `startup.ts` 拆出）。这里只做启动接线，服务实例由调用方注入。
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- 启动接线的依赖种类多，类型在 startup.ts 处已确定 */
import { join } from 'node:path'
import { app, MessageChannelMain, net, utilityProcess } from 'electron'
import { applyPreset, INBOX_CONTEXT_MAX_MESSAGES, resolveDelegationPolicy } from '@cairn/core'
import {
  RpcError,
  ScheduleErrorCode,
  SessionMessageErrorCode,
  SessionMessageStatuses,
  WEB_SEARCH_CREDENTIAL_REFS,
  type PermissionMode,
  type ScheduledTaskCreate,
  type ScheduledTaskUpdate,
  EventTypes,
} from '@cairn/protocol'
import { createPrewarmedHostSpawner, createUtilityHostSpawner } from './services/host-process.js'
import { createHostSupervisor } from './services/host-supervisor.js'
import { createLspService } from './services/lsp-service.js'
import { createBlobStore } from './services/blob-store.js'
import { createBrowserPreviewService } from './services/browser-preview-service.js'
import { CredentialErrorCode } from './services/credential-store.js'
import { loadProjectAgentsMd } from './services/agents-md.js'
import { latestBrief } from './services/brief.js'
import { checkpointLocation } from './services/checkpoint-location.js'
import { workspaceErrorToRpcError } from './services/session-worktree.js'
import { loadSessionMemory } from './services/session-memory.js'
import { createMainWorkspaceFileReader } from './services/main-workspace-file.js'
import { WebServiceError, createWebService } from './services/web-service.js'
import { applySessionThinkingLevel } from './session-model-config.js'
import type { HookAdminService } from './services/hook-admin-service.js'
import { createHookService } from './services/hook-service.js'
import { createWorkspaceTrustService } from './services/workspace-trust-service.js'
import { HOST_LOGS_DIR_ENV, hostEnvironment } from '../shared/host-trace.js'
import { resolveSessionAgentWithProject } from './startup-agents.js'

export interface StartupSupervisorDeps {
  readonly [key: string]: any
}

export function createStartupSupervisor(deps: StartupSupervisorDeps) {
  const {
    agents,
    agentsChangedRef,
    approvals,
    artifacts,
    changeSets,
    changes,
    commandService,
    compaction,
    credentials,
    events,
    gitLocation,
    inspect,
    safeMode,
    mcp,
    memories,
    paths,
    permissions,
    questions,
    reportError,
    sandbox,
    scheduleChatRef,
    scheduleRef,
    getTeams,
    sessionMessages,
    settings,
    storage,
    workspaces,
    ensureSessionWorkspace,
  } = deps

  const spawner = createPrewarmedHostSpawner(
    createUtilityHostSpawner({
      entry: join(import.meta.dirname, 'agent-host.js'),
      fork: (modulePath, args, options) => utilityProcess.fork(modulePath, args, options),
      createMessageChannel: () => new MessageChannelMain(),
      env: {
        ...hostEnvironment(process.env, app.isPackaged),
        // P2-7：宿主写 `logs/host.log` 的目录
        [HOST_LOGS_DIR_ENV]: paths.logs,
      },
    }),
  )

  const lsp = createLspService({
    safeMode: () => Boolean(safeMode),
    autoStartOnEdit: () => settings.get().lspAutoStartOnEdit === true,
  })
  const browserPreview = createBrowserPreviewService({
    blobs: createBlobStore(paths.blobs),
    safeMode: () => Boolean(safeMode),
  })
  const workspaceTrust = createWorkspaceTrustService({ storage, safeMode: () => Boolean(safeMode) })
  const hooks = createHookService({
    globalFile: join(paths.root, 'hooks.json'),
    storage,
    workspaceTrust,
    safeMode: () => Boolean(safeMode),
    secrets: () => credentials.knownSecrets(),
  })
  const hookAdmin = deps.hookAdmin as HookAdminService | undefined
  const webService = createWebService({
    fetcher: (input, init) =>
      net.fetch(input, {
        ...(init.method === undefined ? {} : { method: init.method }),
        ...(init.headers === undefined ? {} : { headers: init.headers }),
        ...(init.body === undefined ? {} : { body: init.body }),
        redirect: init.redirect,
        signal: init.signal,
      }),
    secrets: () => credentials.knownSecrets(),
    searchConfig: async () => {
      for (const provider of ['brave', 'tavily'] as const) {
        const ref = WEB_SEARCH_CREDENTIAL_REFS[provider]
        if (!credentials.has(ref)) continue
        const resolved = await credentials.resolve(ref).catch(() => undefined)
        if (resolved !== undefined) return { provider, apiKey: resolved.apiKey }
      }
      return undefined
    },
  })
  const toWebRpcError = (error: unknown): RpcError => {
    if (!(error instanceof WebServiceError)) {
      const message = error instanceof Error ? error.message : String(error)
      return new RpcError('web.fetch_failed', { detail: message.slice(0, 500) })
    }
    return new RpcError(error.code, {
      detail: error.message.slice(0, 500),
      ...(error.status === undefined ? {} : { status: error.status }),
    })
  }
  const supervisor = createHostSupervisor({
    spawn: spawner.spawn,
    events,
    ...(ensureSessionWorkspace === undefined ? {} : { ensureWorkspace: ensureSessionWorkspace }),
    // 凭据引用由提供方配置给出；没有引用时不传凭据。引用存在但未保存 Key 时明确报错，
    // 避免宿主用占位 Key 请求后被误报成“模型服务拒绝了 Key”（ADR-0051）。
    resolveCredential: async (model) => {
      const ref = settings.credentialRef(model)
      if (ref === undefined) return undefined
      const resolved = await credentials.resolve(ref)
      if (resolved === undefined) throw new RpcError(CredentialErrorCode.Missing)
      return resolved
    },
    resolveModelConfig: (model, sessionId) => {
      const config = settings.hostModelConfig(model)
      if (!config) return undefined
      const sessionThinkingLevel = storage.sessions.get(sessionId)?.thinkingLevel
      return applySessionThinkingLevel(config, sessionThinkingLevel)
    },
    // MCP 工具在设置页单独选的效果也是规则，和其他规则一起取最严格的
    resolvePermissionRules: (sessionId, agent) => {
      // 定时任务运行期间按任务保存的权限模式应用预设；旧版 scheduled 会话没有映射时只读。
      // 新会话是普通会话，轮次结束后映射释放，用户追问时回到全局规则。
      const preset = scheduleRef.service?.permissionPresetFor(sessionId)
      const legacyScheduled = storage.sessions.get(sessionId)?.kind === 'scheduled'
      const scheduledMode: PermissionMode | undefined =
        preset ?? (legacyScheduled ? 'read-only' : undefined)
      const sessionRules =
        scheduledMode === undefined
          ? permissions.rulesForSession(sessionId)
          : applyPreset(permissions.rulesForSession(sessionId), scheduledMode)
      const rules = [...sessionRules, ...mcp.permissionRules()]
      return agents.permissionRulesFor(agent, rules)
    },
    // 权限模式（ADR-0048）：宿主只在“完全访问”时跳过强制拦截；规则仍按上面的汇总下发。
    // 定时任务运行期间使用任务保存的模式，不改变全局设置（ADR-0053）。
    resolvePermissionMode: (sessionId) => {
      const preset = scheduleRef.service?.permissionPresetFor(sessionId)
      if (preset !== undefined) return preset
      if (storage.sessions.get(sessionId)?.kind === 'scheduled') return 'read-only'
      return settings.permissionMode()
    },
    // 自定义说明（M1-13b）：加入系统提示词；修改后在下次启动宿主时生效
    resolveInstructions: () => settings.instructions(),
    // 用户生命周期 Hooks（M13-04）：项目配置按有效信任过滤，随 host.init 下发
    resolveHooks: (sessionId) =>
      hookAdmin ? hookAdmin.configsForSession(sessionId) : hooks.forSession(sessionId),
    // 默认 Shell（M2-09）：同样在下次启动宿主时生效
    resolveShell: () => settings.shell(),
    // 命令沙箱（M5-04）：宿主用同一个策略与能力探测结果注册命令工具
    resolveSandbox: () => sandbox.hostInit(),
    prepareSandboxNetworkAudit: (sessionId, runId) => sandbox.forCommands({ sessionId, runId }),
    // 检查点（M1-12b）：每个项目一个影子仓库，会话各用自己的引用
    resolveCheckpoints: (sessionId) => checkpointLocation(paths.checkpoints, storage, sessionId),
    resolveArtifactsDir: (sessionId) => artifacts.sessionDir(sessionId),
    // 项目副目录：会话 worktree 只替换主目录，副目录保持原来的挂载路径
    resolveSecondaryRoots: (sessionId) => {
      const session = storage.sessions.get(sessionId)
      if (!session) return []
      return storage.projectFolders
        .list(session.projectId)
        .map((folder: { path: string }) => folder.path)
    },
    // 检查点使用的 Git（M5-03）：宿主按同一个定位结果打开影子仓库
    resolveGit: () =>
      gitLocation.available
        ? {
            binary: gitLocation.binary,
            ...(gitLocation.env ? { env: gitLocation.env } : {}),
          }
        : undefined,
    requestApproval: (sessionId, runId, request) => approvals.request(sessionId, runId, request),
    cancelApproval: (sessionId, approvalId) => approvals.cancel(sessionId, approvalId),
    requestQuestion: (sessionId, request) => questions.request(sessionId, request),
    cancelQuestion: (sessionId, questionId) => questions.cancel(sessionId, questionId),
    recordChange: (sessionId, runId, input) => changes.record(sessionId, runId, input),
    recordSnapshot: (sessionId, snapshot) => {
      inspect.record(sessionId, snapshot)
    },
    // Hooks 管理（AI 工具 / 设置页开关之后刷新运行中宿主）。
    ...(hookAdmin
      ? {
          hookAdmin: {
            list: (sessionId: string) => hookAdmin.listForAgent(sessionId),
            create: (sessionId: string, input: Parameters<HookAdminService['createForAgent']>[1]) =>
              hookAdmin.createForAgent(sessionId, input),
            update: (sessionId: string, input: Parameters<HookAdminService['updateForAgent']>[1]) =>
              hookAdmin.updateForAgent(sessionId, input),
            delete: (sessionId: string, input: Parameters<HookAdminService['deleteForAgent']>[1]) =>
              hookAdmin.deleteForAgent(sessionId, input),
          },
        }
      : {}),
    // Agent 管理（AI 工具）：create/update/delete 成功后通知界面刷新 Agent 列表。
    agentAdmin: {
      list: (input) => agents.list(input),
      get: (input) => agents.get(input),
      create: (input) => {
        const detail = agents.createFromInput(input)
        agentsChangedRef.notify?.()
        return detail
      },
      update: (input) => {
        const detail = agents.updateFromInput(input)
        agentsChangedRef.notify?.()
        return detail
      },
      delete: (input) => {
        const result = agents.delete(input)
        agentsChangedRef.notify?.()
        return result
      },
    },
    mcpAdmin: {
      list: () => mcp.list({}),
      get: (input) => mcp.get(input),
      create: (input) => mcp.add(input),
      update: (input) => mcp.update(input),
      delete: (input) => mcp.remove(input),
    },
    // 项目说明（M3-02）：每轮按项目开关读一次 AGENTS.md。关了就不读。
    loadAgentsMd: (sessionId) => {
      const session = storage.sessions.get(sessionId)
      const project = session && storage.projects.get(session.projectId)
      if (!project) return undefined
      try {
        return loadProjectAgentsMd(project)
      } catch (error) {
        reportError(error)
        return undefined
      }
    },
    // 记忆（M7-02）：只取该 Agent 声明的范围里已确认的条目；查询层就带项目与会话，跨项目读不到。
    loadMemory: (sessionId, agent, query) =>
      loadSessionMemory(storage, sessionId, agents.definition(agent)?.memory.scopes ?? [], query),
    // 记忆写入（M7-03）：范围与写入方式由 Agent 定义把关，`auto` 还受设置开关限制。
    rememberMemory: (sessionId, params) => memories.remember({ sessionId, ...params }),
    // 遗忘与更正（M10-01）：同样按最新 Agent 定义校验范围与归属，旧条目标记被取代。
    forgetMemory: (sessionId, params) => memories.forget({ sessionId, ...params }),
    correctMemory: (sessionId, params) => memories.correct({ sessionId, ...params }),
    recallMemory: (sessionId, params) => memories.recallHybrid({ sessionId, ...params }),
    // 跨会话消息（ADR-0067）：只列出同项目、未归档的其他会话；发送与已读走消息服务。
    listMessageTargets: (sessionId: string) => {
      const session = storage.sessions.get(sessionId)
      if (!session) return []
      const sessions = storage.sessions.list({ projectId: session.projectId }) as readonly {
        readonly sessionId: string
        readonly title: string
      }[]
      return sessions
        .filter((item) => item.sessionId !== sessionId)
        .map((item) => ({ sessionId: item.sessionId, title: item.title }))
    },
    sendSessionMessage: (sessionId, params) => {
      const { message } = sessionMessages.send({ fromSessionId: sessionId, ...params })
      return { messageId: message.messageId }
    },
    loadUnreadMessages: (sessionId) => {
      const batch = storage.messages.listInbox(sessionId, {
        status: SessionMessageStatuses.UNREAD,
        limit: INBOX_CONTEXT_MAX_MESSAGES + 1,
      })
      return {
        messages: batch.slice(0, INBOX_CONTEXT_MAX_MESSAGES),
        hasMore: batch.length > INBOX_CONTEXT_MAX_MESSAGES,
      }
    },
    loadMessage: (sessionId, messageId) => {
      const record = storage.messages.get(messageId)
      if (!record || record.toSessionId !== sessionId) {
        throw new RpcError(SessionMessageErrorCode.NotFound, { messageId })
      }
      return record
    },
    markMessagesRead: (sessionId, messageIds) => {
      for (const messageId of messageIds) {
        const record = storage.messages.get(messageId)
        if (
          !record ||
          record.toSessionId !== sessionId ||
          record.status === SessionMessageStatuses.READ
        )
          continue
        sessionMessages.markRead({ sessionId, messageId })
      }
    },
    // 冲突重做（ADR-0067 §6）：只读读取主工作区文件，路径经 createPathResolver(projectPath) 校验。
    readMainFile: createMainWorkspaceFileReader({ storage }),
    webFetch: async (url, maxOutputTokens) => {
      try {
        return await webService.fetchPage(url, maxOutputTokens)
      } catch (error) {
        throw toWebRpcError(error)
      }
    },
    webSearch: async (query, maxResults) => {
      try {
        return await webService.search(query, maxResults)
      } catch (error) {
        throw toWebRpcError(error)
      }
    },
    summarize: (sessionId, transcript) => compaction.summarize(sessionId, transcript),
    sessionBrief: (sessionId) =>
      latestBrief(events.readTypes(sessionId, [EventTypes.SESSION_BRIEF_UPDATED]))?.content,
    loadSkills: (sessionId, agent) => agents.skillsFor(agent, sessionId),
    loadScopedRules: (sessionId) => {
      const session = storage.sessions.get(sessionId)
      return deps.pluginScopedRules?.(session?.projectId)
    },
    resolveMcpTools: (_sessionId, agent) => agents.mcpToolsFor(agent),
    resolveMcpToolLoading: () => {
      const current = settings.get()
      if (current.mcpToolLoadingMode === undefined && current.mcpLazyLoadThreshold === undefined) {
        return undefined
      }
      return {
        ...(current.mcpToolLoadingMode ? { mode: current.mcpToolLoadingMode } : {}),
        ...(current.mcpLazyLoadThreshold !== undefined
          ? { threshold: current.mcpLazyLoadThreshold }
          : {}),
      }
    },
    // 团队模板（M7-09）：普通会话并入选中的模板（最新已发布版本）。
    resolveAgentDefinition: (agent, sessionId) => {
      if (sessionId === undefined) return agents.definition(agent)
      return resolveSessionAgentWithProject(sessionId, agent, agents, getTeams())
    },
    resolveDelegationPolicy: (sessionId, agent) => {
      const definition = resolveSessionAgentWithProject(sessionId, agent, agents, getTeams())
      return resolveDelegationPolicy(definition?.delegation)
    },
    // 委派目标（M4-02）：已发布定义、模型、凭据、工具与工作区方式。凭据只经私有接口传回宿主内存。
    resolveDelegation: async (sessionId, agentId) => {
      const definition = agents.definitionForSession(agentId, sessionId)
      if (!definition) return undefined
      const session = storage.sessions.get(sessionId)
      const sessionModel = session?.model ?? settings.get().defaultModel
      const model =
        (definition.model.mode === 'fixed' ? definition.model.primary : undefined) ?? sessionModel
      if (!model) return undefined
      const ref = { id: definition.id, version: definition.version }
      const credentialRef = settings.credentialRef(model)
      let credential: { readonly apiKey: string } | undefined
      if (credentialRef !== undefined) {
        credential = await credentials.resolve(credentialRef)
        if (credential === undefined) throw new RpcError(CredentialErrorCode.Missing)
      }
      const modelConfig = settings.hostModelConfig(model)
      return {
        definition,
        model,
        ...(credential ? { credential: { apiKey: credential.apiKey } } : {}),
        ...(modelConfig ? { modelConfig } : {}),
        permissionRules: agents.permissionRulesFor(ref, permissions.rulesForSession(sessionId)),
        skills: agents.skillsFor(ref, sessionId),
        mcpTools: agents.mcpToolsFor(ref),
        // 写入类目标可以在隔离工作区中运行（M4-08）；宿主按委派策略决定是否真的隔离。
        workspace: definition.permissions === 'read-only' ? 'shared' : 'isolated',
      }
    },
    resolveDelegateTargets: (sessionId, agentIds) =>
      agentIds.flatMap((id) => {
        const published = agents.definitionForSession(id, sessionId)
        if (!published) return []
        const name = published.name['zh-CN'] ?? published.name['en-US'] ?? id
        const description = published.description['zh-CN'] ?? published.description['en-US'] ?? ''
        return [{ id, name, description, permissions: published.permissions }]
      }),
    createIsolatedWorkspace: async (input) => {
      const location =
        input.gitDir !== undefined
          ? { gitDir: input.gitDir }
          : checkpointLocation(paths.checkpoints, storage, input.sessionId)
      if (!location) throw new Error('no checkpoint location for the session')
      let workspace
      try {
        workspace = await workspaces.createIsolated({
          projectPath: input.projectPath,
          gitDir: location.gitDir,
          baseCommit: input.baseCommit,
          sessionId: input.sessionId,
          runId: input.runId,
        })
      } catch (error) {
        throw workspaceErrorToRpcError(error)
      }
      return {
        path: workspace.path,
        mode: workspace.mode,
        sharedDirs: [...workspace.sharedDirs],
        checkpoint: workspace.checkpoint,
      }
    },
    cleanupWorkspace: async (runId) => {
      await commandService.stopRun(runId)
      return workspaces.cleanup(runId)
    },
    startCommand: (sessionId, input) => commandService.start({ sessionId, ...input }),
    createChangeSet: (sessionId, input) =>
      changeSets.create({
        sessionId,
        runId: input.runId,
        ...(input.parentRunId === undefined ? {} : { parentRunId: input.parentRunId }),
      }),
    callMcpTool: (_sessionId, serverId, toolName, input, maxOutputTokens) =>
      mcp.call(serverId, toolName, input, maxOutputTokens),
    lspQuery: (params) => lsp.query(params),
    lspNotifyFileChanged: (params) => lsp.notifyFileChanged(params),
    browserPreview: (params) => browserPreview.preview(params),
    resolveSafeMode: () => Boolean(safeMode),
    scheduleChat: {
      assertAllowed(sessionId) {
        const kind = storage.sessions.get(sessionId)?.kind
        if (kind === 'scheduled') {
          throw new RpcError(ScheduleErrorCode.ChatForbidden)
        }
      },
      list: () => scheduleChatRef.api?.list() ?? [],
      preview: (spec) => {
        const preview = scheduleChatRef.api?.preview(spec)
        return preview ? { runs: [...preview.runs] } : { runs: [] }
      },
      create: (input) => {
        const api = scheduleChatRef.api
        if (!api) throw new RpcError(ScheduleErrorCode.Closed)
        if (input.permissionMode === 'full-access' && input.confirmFullAccess !== true) {
          throw new RpcError(ScheduleErrorCode.FullAccessConfirmRequired)
        }
        const { confirmFullAccess: _confirm, ...rest } = input
        return api.create(rest as ScheduledTaskCreate)
      },
      update: (input) => {
        const api = scheduleChatRef.api
        if (!api) throw new RpcError(ScheduleErrorCode.Closed)
        if (input.permissionMode === 'full-access' && input.confirmFullAccess !== true) {
          throw new RpcError(ScheduleErrorCode.FullAccessConfirmRequired)
        }
        const { confirmFullAccess: _confirm, ...rest } = input
        return api.update(rest as ScheduledTaskUpdate)
      },
      remove: (taskId) => {
        scheduleChatRef.api?.remove(taskId)
      },
      setEnabled: (taskId, enabled) => {
        const api = scheduleChatRef.api
        if (!api) throw new RpcError(ScheduleErrorCode.Closed)
        return api.setEnabled(taskId, enabled)
      },
    },
    onError: reportError,
  })

  return {
    supervisor,
    hooks,
    warmHost: () => spawner.warm(),
    disposeHost: async () => {
      await Promise.all([spawner.dispose(), lsp.disposeAll()])
    },
  }
}
