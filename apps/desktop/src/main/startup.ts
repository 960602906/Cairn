/**
 * 主进程启动（ADR-0002、ADR-0003，架构 §4、§17）。由 `index.ts` 在取得单实例锁之后动态加载，
 * 只做启动引导：确定数据目录、应用安全基线、组装主进程服务（存储、设置、宿主管理、IPC 网关）、
 * 创建窗口。服务本身不依赖 Electron，见 `services/`。
 *
 * 单实例锁与 AppUserModelID 必须在此之前完成：第二实例不能打开数据库，也不能创建窗口。
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createGitRunner, isolatedGitEnv, openShadowRepo } from '@cairn/checkpoint'
import { type McpStatusEvent, type PermissionMode } from '@cairn/protocol'
import { MIGRATIONS } from '@cairn/storage'
import {
  app,
  BrowserWindow,
  dialog,
  Notification,
  powerMonitor,
  safeStorage,
  session,
  shell,
} from 'electron'
import { readAppInfo } from './build-info.js'
import { resolveBuiltinSkillsDir } from './builtin-skills.js'
import { configureElectronRuntime } from './electron-runtime.js'
import { mainT } from './main-i18n.js'
import { createQuitGuard } from './quit-guard.js'
import { createStartupWindow } from './startup-window.js'
import { createStartupGateway } from './startup-gateway.js'
import { createStartupPaths } from './startup-paths.js'
import { createStartupLogging } from './startup-logging.js'
import {
  completeStartup,
  exitSafeModeAndRelaunch,
  installAppMenu,
  registerBeforeQuit,
} from './startup-lifecycle.js'
import { createStartupNotifications } from './startup-notifications.js'
import { createStartupSmoke } from './startup-smoke.js'
import { createStartupSupervisor } from './startup-supervisor.js'
import { createHookAdminService } from './services/hook-admin-service.js'
import { createWorkspaceTrustService } from './services/workspace-trust-service.js'
import { createWindowStateService } from './services/window-state.js'
import { followThemeSetting, registerWindowControls } from './window-chrome-main.js'
import { hardenWebContents, restrictPermissions, type WebContentsLike } from './security.js'
import { createBlobStore } from './services/blob-store.js'
import { createAttachmentService } from './services/attachment-service.js'
import { createArtifactService } from './services/artifact-service.js'
import { createActivityService } from './services/activity-service.js'
import { createChangeService } from './services/change-service.js'
import { createChangeSetService } from './services/change-set-service.js'
import { createCommandService } from './services/command-service.js'
import { isFolderCwd, sameCommandCwd } from './services/command-cwd.js'
import { createCheckpointService } from './services/checkpoint-service.js'
import { checkpointLocation } from './services/checkpoint-location.js'
import { createLocalKeyStore } from './services/credential-store.js'
import { createScheduleService, type ScheduleService } from './services/schedule-service.js'
import { createSessionEventService } from './services/event-service.js'
import { createStartupMessages } from './startup-messages.js'
import { createInspectService } from './services/inspect-service.js'
import { createStartupMemory } from './startup-memory.js'
import { createMemoryMaintenanceService } from './services/memory-maintenance-service.js'
import { createMemoryExtractService } from './services/memory-extract-service.js'
import { createSkillService } from './services/skill-service.js'
import { createHubService } from './services/hub-service.js'
import { createMcpService } from './services/mcp-service.js'
import { createStartupAgents, resolveSessionAgentWithProject } from './startup-agents.js'
import { createProjectService } from './services/project-service.js'
import { cloneGitRepository } from './services/git-clone.js'
import {
  checkoutGitBranch,
  createGitBranch,
  pullGitBranch,
  pushGitBranch,
  readGitInfo,
} from './services/git-info.js'
import { createGitLogService } from './services/git-log-service.js'
import { createFileService } from './services/file-service.js'
import { ripgrepFileLister } from './services/mention-service.js'
import { createApprovalService } from './services/approval-service.js'
import { createQuestionService } from './services/question-service.js'
import { createPermissionService } from './services/permission-service.js'
import { createSessionManager } from './services/session-manager.js'
import { createSessionWorktreeWiring } from './services/session-worktree.js'
import { createTeamService } from './services/team-service.js'
import { createBriefService } from './services/brief-service.js'
import { createCompactService } from './services/compact-service.js'
import { createTitleService } from './services/title-service.js'
import { createGoalService, type GoalService } from './services/goal-service.js'
import { createSafeStorageCipher } from './services/safe-storage-cipher.js'
import { createSettingsService } from './services/settings-service.js'
import { createSandboxService } from './services/sandbox-service.js'
import { createUpdateService } from './services/update-service.js'
import { createTerminalService } from './services/terminal-service.js'
import { createProviderService } from './services/provider-service.js'
import { createIconService } from './services/icon-service.js'
import { gitRuntimeInfo } from './services/git-locator.js'
import { isTracing, mark } from './startup-trace.js'
import { logRuntimeSnapshot } from './runtime-metrics.js'
import { collectDiagnosticsStorageStats, createAppDiagnostics } from './app-diagnostics.js'
import { getActiveSafeMode } from './safe-mode.js'
import {} from './smoke.js'

configureElectronRuntime(process.env, app.commandLine)
mark('electron_runtime_ready')

const startupPaths = await createStartupPaths()
const {
  paths,
  storage,
  gitLocation,
  gitOptions,
  cloneGitEnvironment,
  rendererFile,
  fallbackFile,
  ripgrepPath,
  linuxSandboxPath,
  devServerUrl,
  navigationPolicy,
  setInvalidEventReport,
} = startupPaths
const { runDefaults: RUN_DEFAULTS, shutdownTimeoutMs: SHUTDOWN_TIMEOUT_MS } = startupPaths

const startupLogging = createStartupLogging(paths, setInvalidEventReport)
const { knownSecrets, setKnownSecrets, mainLog, reportError } = startupLogging

const safeMode = getActiveSafeMode()
const safeModeStatus = safeMode.status()
if (safeModeStatus.enabled) mainLog.warn('safe_mode.active', safeModeStatus)

/** 窗口大小 / 位置 / 最大化 / 缩放级别（桌面手感）：跨启动恢复。 */
const windowState = createWindowStateService({ file: paths.windowState, onError: reportError })

/**
 * 版本与构建信息（M5-01）：构建时写入 `out/build-info.json`，读取失败时安全降级；
 * 数据库 schema 版本以当前迁移列表为准，不信任构建产物里的值。
 */
const appInfo = readAppInfo({
  file: join(import.meta.dirname, '../build-info.json'),
  env: process.env,
  runtime: {
    version: app.getVersion(),
    electronVersion: process.versions.electron ?? '',
    nodeVersion: process.versions.node,
    databaseSchemaVersion: MIGRATIONS.at(-1)?.version ?? 0,
    packaged: app.isPackaged,
    git: gitRuntimeInfo(gitLocation),
  },
  onError: reportError,
})

/** 凭据（ADR-0010）：界面经 IPC 写入，启动宿主时按提供方配置的凭据引用解析后经 `host.init` 传入。 */
const credentials = createLocalKeyStore({
  file: paths.credentials,
  cipher: createSafeStorageCipher(safeStorage),
  onError: reportError,
})
setKnownSecrets(() => credentials.knownSecrets())
const settings = createSettingsService({
  file: paths.settings,
  storage,
  systemLocales: () => {
    const preferred = app.getPreferredSystemLanguages()
    return preferred.length > 0 ? preferred : [app.getLocale()]
  },
  onError: reportError,
})
/**
 * 命令沙箱（M5-04）：启动时探测能力；默认不使用 OS 沙箱、授予网络、不可用时逐次询问。
 * 沙箱只覆盖 `run_command` / `start_command` 启动的进程树。Linux 使用随包的
 * `cairn-linux-sandbox` 包装器（ADR-0054）。
 */
const sandbox = createSandboxService({
  settings: () => settings.get(),
  identity: `${app.getName()}|${app.getPath('userData')}`,
  linuxSandboxPath,
  onError: reportError,
})
void sandbox.capability().catch(reportError)
const events = createSessionEventService({ storage, onListenerError: reportError })
const sessionMessages = createStartupMessages({ storage, events })
const inspect = createInspectService({
  storage,
  events,
  secrets: () => credentials.knownSecrets(),
})
const blobs = createBlobStore(paths.blobs)
/** 图片附件（ADR-0052）：输入框里粘贴的截图按内容寻址存进 blob 存储，发送时再交给宿主。 */
const attachments = createAttachmentService(blobs)
/** 会话独立产物目录（ADR-0059）：`<paths.artifacts>/<sessionId>`。 */
const artifacts = createArtifactService({
  artifactsRoot: paths.artifacts,
  storage,
  events,
  viewSnapshots: storage.sessionViewSnapshots,
  blobs,
  revealPath: (target) => shell.showItemInFolder(target),
  openExternalPath: async (target) => {
    await shell.openPath(target)
  },
})
/** 改动记录（M1-08b）：宿主报告的改动写入 blob 存储与数据库；界面列出与撤销。 */
const changes = createChangeService({
  storage,
  blobs,
  events,
  isBusy: (sessionId) => sessions.isBusy(sessionId) || checkpoints.isRestoring(sessionId),
})
const ensureWorkspaceRef: { current?: (sessionId: string) => Promise<void> | undefined } = {}
/** 检查点（M1-12c）：列表来自事件，预览与恢复在主进程中打开项目的影子仓库。 */
const checkpoints = createCheckpointService({
  storage,
  events,
  location: (sessionId) => checkpointLocation(paths.checkpoints, storage, sessionId),
  // 主进程的预览/恢复与宿主使用同一个 Git 定位结果（M5-03）。
  open: (options) => openShadowRepo({ ...options, ...gitOptions }),
  ensureWorkspace: (sessionId) => ensureWorkspaceRef.current?.(sessionId) ?? Promise.resolve(),
  isBusy: (sessionId) => sessions.isBusy(sessionId) || changes.isReverting(sessionId),
})
/** 隔离工作区（M4-08）：写入类子运行的独立副本，窗口显示后再清扫上次留下的目录。 */
const worktreeWiring = createSessionWorktreeWiring({
  worktreesRoot: paths.worktrees,
  checkpointsRoot: paths.checkpoints,
  storage,
  checkpoints,
  gitOptions,
  isBusy: (sessionId) => sessions.isBusy(sessionId),
  isLocked: (sessionId) => changes.isReverting(sessionId) || checkpoints.isRestoring(sessionId),
  onError: reportError,
})
ensureWorkspaceRef.current = worktreeWiring.ensureSessionWorkspace
const workspaces = worktreeWiring.workspaces
const changeSets = createChangeSetService({
  storage,
  blobs,
  events,
  messages: sessionMessages.service,
  workspaces,
  checkpoints: { create: worktreeWiring.createCheckpoint },
  git: createGitRunner({
    ...(gitLocation.available ? { binary: gitLocation.binary } : {}),
    env: isolatedGitEnv(
      process.env,
      join(paths.worktrees, 'no-global-config'),
      gitLocation.available ? gitLocation.env : undefined,
    ),
  }),
  isBusy: (sessionId) =>
    sessions.isBusy(sessionId) ||
    changes.isReverting(sessionId) ||
    checkpoints.isRestoring(sessionId),
  onError: reportError,
})
/** 后台命令（M4-14）：生命周期跨工具调用，应用退出时结束整个进程树。 */
const commandService = createCommandService({
  storage,
  events,
  shell: () => settings.shell() ?? 'auto',
  isAllowedCwd: async (sessionId, cwd) => {
    const session = storage.sessions.get(sessionId)
    if (!session) return false
    const same = sameCommandCwd
    if (same(cwd, session.workspacePath)) return true
    if (isFolderCwd(storage.projectFolders.list(session.projectId), cwd)) return true
    return (await workspaces.list()).some(
      (workspace) => workspace.sessionId === sessionId && same(cwd, workspace.path),
    )
  },
  onError: reportError,
  sandbox: () => sandbox.forCommands(),
})
/** 内嵌终端（ADR-0063）：用户自有 PTY，不经过沙箱，退出时结束全部终端。 */
const terminalService = createTerminalService({
  getSession: (sessionId) => {
    const session = storage.sessions.get(sessionId)
    return session === undefined
      ? undefined
      : { workspacePath: session.workspacePath, projectId: session.projectId }
  },
  ensureWorkspace: worktreeWiring.ensureSessionWorkspace,
  onError: reportError,
})
/** 权限规则（M1-10c）：权限模式的预设与保存的规则，启动宿主时经 `host.init` 下发。 */
const permissions = createPermissionService({ storage, mode: () => settings.permissionMode() })
/** 审批（M1-11b）：宿主的审批请求等待界面决定；“始终允许”生成的规则通知所有运行中的宿主。 */
const approvals = createApprovalService({
  permissions,
  onRuleAdded: () => sessions.refreshPermissions(),
})
/** 用户提问（`ask_user`）：宿主的提问等待界面回答；同一会话按请求顺序。 */
const questions = createQuestionService()
/** 活动中心（M4-06）：跨会话审批、运行与最近完成；只读投影，不保存第二份状态。 */
const activity = createActivityService({
  storage,
  events,
  lastSeq: (sessionId) => events.lastSeq(sessionId),
  approvals,
  homeDirs: [homedir()],
  secrets: () => credentials.knownSecrets(),
  onError: reportError,
})
/** 技能（M3-07）：内置示例、用户安装目录，以及项目开关打开后的项目内技能。 */
const skills = createSkillService({
  storage,
  builtinDir: resolveBuiltinSkillsDir({
    packaged: app.isPackaged,
    moduleDir: import.meta.dirname,
    resourcesPath: process.resourcesPath,
  }),
  /** 本机 `.agents/skills`；e2e 用环境变量指向空目录，避免受开发机影响。 */
  agentsDir: process.env.CAIRN_AGENTS_SKILLS_DIR ?? join(homedir(), '.agents', 'skills'),
  userDir: join(paths.root, 'skills'),
  /** 选择安装来源（M3-08）：文件夹或 zip（e2e 中替换 `dialog.showOpenDialog`）。 */
  pickSource: async (kind) => {
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options: Electron.OpenDialogOptions =
      kind === 'zip'
        ? { properties: ['openFile'], filters: [{ name: 'Zip', extensions: ['zip'] }] }
        : { properties: ['openDirectory'] }
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? undefined : result.filePaths[0]
  },
})
/** 供应商图标与网站图标的缓存（ADR-0050）。 */
const providerIcons = createIconService({ cacheDir: join(paths.root, 'icon-cache') })
const providerService = createProviderService({ credentials })
/** 资源市场（M5）：只读目录，安装复用上面的技能与 MCP 服务。 */
const hub = createHubService()
/** MCP 服务（M3-09）：配置、连接与工具调用都在主进程。 */
const mcpStatusListeners = new Set<(event: McpStatusEvent) => void>()
/** MCP 工具清单或工具权限变了：让空闲的宿主重启（会话管理器创建后接上）。 */
let refreshIdleHosts: () => void = () => undefined
/** 目标服务（ADR-0047）：在 sessions 之后装配，会话管理器通过闭包回调使用。 */
let goals: GoalService | undefined = undefined
const mcp = createMcpService({
  storage,
  credentials,
  onStatus: (event) => {
    for (const listener of [...mcpStatusListeners]) listener(event)
  },
  onToolsChanged: () => refreshIdleHosts(),
  onError: reportError,
})
/** Agent 定义（M3-11）：内置编程助手 + 用户/导入的 Agent，草稿与已发布版本分开。 */
const { agents } = createStartupAgents({
  storage,
  events,
  skills,
  mcp,
  models: { has: (model) => settings.hasModel(model) },
  safeMode: safeModeStatus.enabled,
})
/**
 * 记忆写入（M7-03）：`remember` 工具经宿主转交到这里，按 Agent 定义提议或直接生效。
 * `auto` 还要用户在设置里打开“允许 Agent 自动记忆”，否则退回提议。
 */
const startupMemory = createStartupMemory({ storage, events, agents, settings, credentials })
const { memories, gatewayMemories } = startupMemory
/** 空闲维护（M10-04）：安全模式下跳过。 */
const memoryMaintenance = safeModeStatus.enabled
  ? undefined
  : createMemoryMaintenanceService({
      consolidate: () => memories.consolidate(),
      onError: reportError,
    })
/** 自动记忆提取（M10-02）：关闭设置、无人值守、定时任务与安全模式下不提取。 */
const memoryExtract = createMemoryExtractService({
  events,
  storage,
  settings,
  credentials,
  memories,
  definition: (agent) => agents.definition(agent),
  shouldSkip: (sessionId) =>
    safeModeStatus.enabled ||
    storage.sessions.get(sessionId)?.kind === 'scheduled' ||
    scheduleRef.service?.isTaskSession(sessionId) === true,
  secrets: () => credentials.knownSecrets(),
  onError: reportError,
})
/** 自动更新服务在会话管理器之后创建；诊断服务只持有闭包，不会在赋值前调用。 */
const updateRef: { current?: ReturnType<typeof createUpdateService> } = {}
/** 上下文压缩的摘要（M3-03）：宿主经 `host.summarize` 调用，用量记在主进程。 */
const compaction = createCompactService({
  events,
  settings,
  credentials,
  onError: reportError,
})
/**
 * 定时任务服务同样在会话管理器之后创建；宿主启动时按会话读取任务的权限模式（ADR-0053）。
 * 这里只需要最小接口，避免初始化顺序耦合。
 */
const scheduleRef: {
  service?: {
    permissionPresetFor(sessionId: string): PermissionMode | undefined
    isTaskSession(sessionId: string): boolean
    disableTasksForProject(projectPath: string): void
  }
} = {}
const scheduleChatRef: { api?: ScheduleService } = {}
/** 宿主里的 Agent 管理工具完成后通知界面刷新；网关在宿主之后创建。 */
const agentsChangedRef: { notify?: () => void } = {}
const workspaceTrustForHooks = createWorkspaceTrustService({
  storage,
  safeMode: () => safeModeStatus.enabled,
})
const refreshHooksRef: { refresh?: (sessionIds?: readonly string[]) => void } = {}
const hookAdmin = createHookAdminService({
  globalFile: join(paths.root, 'hooks.json'),
  storage,
  workspaceTrust: workspaceTrustForHooks,
  revealPath: (target) => shell.showItemInFolder(target),
  safeMode: () => safeModeStatus.enabled,
  onHooksChanged: (sessionId) => refreshHooksRef.refresh?.(sessionId ? [sessionId] : undefined),
})
const { supervisor, warmHost, disposeHost } = createStartupSupervisor({
  hookAdmin,
  agents,
  agentsChangedRef,
  approvals,
  artifacts,
  changeSets,
  changes,
  checkpoints,
  commandService,
  compaction,
  credentials,
  events,
  gitLocation,
  inspect,
  safeMode: safeModeStatus.enabled,
  mcp,
  memories,
  paths,
  permissions,
  questions,
  reportError,
  sandbox,
  scheduleChatRef,
  scheduleRef,
  getTeams: () => teams,
  sessionMessages: sessionMessages.service,
  settings,
  skills,
  storage,
  workspaces,
  ensureSessionWorkspace: worktreeWiring.ensureSessionWorkspace,
})

const sessions = createSessionManager({
  storage,
  events,
  supervisor,
  /** 图片附件（ADR-0052）：发给宿主前把图片内容填进 `ContentPart.data`。 */
  readBlob: (hash) => blobs.get(hash),
  runDefaults: RUN_DEFAULTS,
  resolveAgent: (agent) => agents.definition(agent),
  resolveSessionAgent: (sessionId, agent) =>
    resolveSessionAgentWithProject(sessionId, agent, agents, teams),
  resolveTeam: (teamId) => teams.resolveTeam(teamId),
  resolveTeamAgent: (teamId) => teams.definitionForTeam(teamId),
  models: { defaultModel: () => settings.get().defaultModel, has: settings.hasModel },
  isLocked: (sessionId) => changes.isReverting(sessionId) || checkpoints.isRestoring(sessionId),
  onSessionDeleted: (sessionId) => {
    goals?.forget(sessionId)
    artifacts.removeSessionArtifacts(sessionId)
    terminalService.disposeSession(sessionId)
    void worktreeWiring.deleteSessionWorkspace(sessionId).catch(reportError)
  },
  createIsolatedWorkspace: worktreeWiring.createIsolatedWorkspace,
  exportPlanSnapshot: (sessionId, content) => artifacts.exportPlanSnapshot(sessionId, content),
  summarize: (sessionId, transcript) => compaction.summarize(sessionId, transcript),
  contextBudget: (sessionId) => {
    const session = storage.sessions.get(sessionId)
    const model = session?.model ?? settings.get().defaultModel
    const config = model ? settings.hostModelConfig(model) : undefined
    return {
      contextWindow: config?.profile.contextWindow ?? 128_000,
      maxOutputTokens: config?.profile.maxOutputTokens ?? 4_096,
      overheadTokens: 0,
    }
  },
  onError: reportError,
  // 会话导出（回顾能力）：标题按界面语言选择，文件由主进程弹保存对话框写入。
  transcriptLocale: () => (settings.get().locale === 'en-US' ? 'en-US' : 'zh-CN'),
  showSaveDialog: async (defaultName) => {
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options: Electron.SaveDialogOptions = {
      defaultPath: join(app.getPath('downloads'), defaultName),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    }
    const result = parent
      ? await dialog.showSaveDialog(parent, options)
      : await dialog.showSaveDialog(options)
    return result.canceled ? undefined : result.filePath
  },
})
refreshHooksRef.refresh = (sessionIds) => sessions.refreshHooks(sessionIds)
sessionMessages.attachAutoHandle(sessions, reportError)
refreshIdleHosts = () => sessions.refreshTools()
/** 团队模板（M7-09）：草稿、发布与在普通会话中选用。 */
const teams = createTeamService({ storage, events, agents, sessions })
/** 目标模式（ADR-0047）：监听根轮次的完成事件，判定未达成时自动续轮。 */
goals = createGoalService({
  events,
  storage,
  sessions,
  settings,
  credentials,
  onError: reportError,
})
/**
 * 自动更新（M5-06，ADR-0036）：公开只读 HTTPS 静态源；开发模式默认关闭。
 * `CAIRN_UPDATE_*` 由构建/测试注入；安装前要求没有运行中任务并备份数据。
 */
const updates = (updateRef.current = createUpdateService({
  currentVersion: appInfo.version,
  buildChannel: appInfo.channel,
  // 发布构建由 `scripts/build-info.mjs` 注入；开发/测试可用 `CAIRN_UPDATE_*` 覆盖。
  sourceUrl: appInfo.update?.source,
  publisherName: appInfo.update?.publisher,
  packaged: app.isPackaged,
  settings: {
    get: () => settings.get(),
    update: (patch) => settings.update(patch),
  },
  backup: {
    root: paths.updateBackups,
    databaseFile: paths.database,
    settingsFile: paths.settings,
    credentialsFile: paths.credentials,
    backupDatabase: (destination) => storage.backup(destination),
  },
  dataDir: paths.root,
  isBusy: () => ({
    runningSessions: sessions.activeSessions().length + sessions.queuedSessions().length,
    pendingApprovals: approvals.list().length,
    restoringCheckpoints: checkpoints.activeRestores(),
  }),
  // 仅用于本地打包/端到端验证；正式安装版不需要也不应设置。
  allowDevelopment: process.env['CAIRN_UPDATE_ALLOW_DEV'] === '1',
  onError: reportError,
}))
/** 会话要点（M3-04）：每轮结束后用会话模型增量更新，失败只写日志。 */
const briefs = createBriefService({
  events,
  settings,
  credentials,
  shouldSkip: (sessionId) =>
    storage.sessions.get(sessionId)?.kind === 'scheduled' ||
    scheduleRef.service?.isTaskSession(sessionId) === true,
  onError: reportError,
})
/** 自动标题（M3-01）：第一轮结束后用会话模型生成，失败只写日志。 */
const titles = createTitleService({
  events,
  storage,
  settings,
  credentials,
  onError: reportError,
})
/** 项目（M1-16a）：系统的选择文件夹对话框（e2e 中替换 `dialog.showOpenDialog`）。 */
const projectGit = createGitRunner({
  ...(gitOptions.gitBinary === undefined ? {} : { binary: gitOptions.gitBinary }),
  env: cloneGitEnvironment(),
})
const projects = createProjectService({
  storage,
  defaultProjectPath: paths.defaultProject,
  onError: reportError,
  // 项目从列表移除后不再可见：暂停其目标并停止运行中的会话，避免后台继续续轮（ADR-0047）。
  onProjectRemoved: (projectId) => {
    sessions.stopProjectSessions(projectId)
    terminalService.disposeProject(projectId)
    const project = storage.projects.get(projectId)
    if (project?.path) {
      scheduleRef.service?.disableTasksForProject(project.path)
    }
  },
  pickDirectory: async () => {
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? undefined : result.filePaths[0]
  },
  cloneRepository: (input) => cloneGitRepository(projectGit, input),
  readGitInfo: (path) => readGitInfo(projectGit, path),
  checkoutGitBranch: (path, branch) => checkoutGitBranch(projectGit, path, branch),
  createGitBranch: (path, branch) => createGitBranch(projectGit, path, branch),
  pullGitBranch: (path) => pullGitBranch(projectGit, path),
  pushGitBranch: (path) => pushGitBranch(projectGit, path),
})
projects.ensureDefault()
const gitLog = createGitLogService({
  git: gitLocation.available ? projectGit : undefined,
  storage,
  events,
})
const files = createFileService({
  storage,
  revealPath: (target) => shell.showItemInFolder(target),
  listFiles: ripgrepFileLister(ripgrepPath),
})
/** 定时任务通知点击后打开生成的会话；网关创建后再填入（ADR-0053）。 */
const scheduleNotifierRef: { openSession?: (sessionId: string) => void } = {}

/** 定时任务（ADR-0053）：只在应用运行期间调度；网关订阅变化推送界面。 */
const schedule = createScheduleService({
  storage,
  sessions,
  events,
  onError: reportError,
  onRunFinished: (run, task) => {
    if (settings.get().activityNotifications === false) return
    if (BrowserWindow.getAllWindows().some((window) => window.isVisible() && window.isFocused())) {
      return
    }
    if (!Notification.isSupported()) return
    const locale = settings.get().locale
    try {
      const notification = new Notification({
        title: mainT(locale, 'notification.schedule.title'),
        body: `${task.title} · ${mainT(locale, `notification.schedule.${run.status}`)}`,
      })
      const sessionId = run.sessionId
      if (sessionId !== undefined) {
        notification.on('click', () => {
          openActivitySessionWhenReady(() => scheduleNotifierRef.openSession?.(sessionId))
        })
      }
      notification.show()
    } catch (error) {
      reportError(error)
    }
  },
})
scheduleRef.service = schedule
scheduleChatRef.api = schedule

const diagnostics = createAppDiagnostics({
  appInfo,
  getSettings: () => settings.get(),
  getSandboxStatus: () => sandbox.diagnostics(),
  listMcpServers: () => mcp.list({}),
  storageStats: () => collectDiagnosticsStorageStats(storage, paths),
  logsDir: paths.logs,
  knownSecrets: () => knownSecrets(),
  hardwareAcceleration:
    app.isHardwareAccelerationEnabled() && settings.get().hardwareAcceleration !== false,
  safeMode: () => safeMode.status(),
  getUpdateStatus: () => updates.status(),
})

const gateway = createStartupGateway({
  onFallbackAction: (action: 'retry' | 'openLogs' | 'openData') =>
    action === 'retry'
      ? startupWindow.reloadPrimaryWindow()
      : void shell.openPath(action === 'openLogs' ? paths.logs : paths.root),
  getSafeMode: () => safeMode.status(),
  onExitSafeMode: () => exitSafeModeAndRelaunch(safeMode),
  activity,
  agents,
  appInfo,
  approvals,
  artifacts,
  attachments,
  changeSets,
  changes,
  checkpoints,
  commandService,
  credentials,
  diagnostics,
  events,
  ensureSessionWorkspace: worktreeWiring.ensureSessionWorkspace,
  files,
  gitLog,
  hub,
  inspect,
  mcp,
  mcpStatusListeners,
  memories: gatewayMemories,
  messages: sessionMessages.service,
  permissions,
  hooks: {
    list: (params: { sessionId?: string }) => hookAdmin.listSettings(params),
    setEnabled: (params: {
      sessionId?: string
      hookId: string
      fingerprint: string
      enabled: boolean
    }) => hookAdmin.setEnabled(params),
    revealFile: (params: { sessionId?: string; source: 'global' | 'project' }) => {
      hookAdmin.revealFile(params)
      return {}
    },
  },
  projects,
  providerIcons,
  providerService,
  questions,
  reportError,
  ripgrepPath,
  sandbox,
  schedule,
  sessions,
  settings,
  skills,
  storage,
  teams,
  terminalService,
  updates,
})
scheduleNotifierRef.openSession = (sessionId) => gateway.openActivitySession(sessionId)
agentsChangedRef.notify = () => gateway.agentsChanged()
// 对所有 WebContents（含将来的子窗口、DevTools 之外的页面）拦截导航、新窗口与 <webview>
app.on('web-contents-created', (_event, contents) => {
  hardenWebContents(contents as unknown as WebContentsLike, {
    policy: navigationPolicy,
    openExternal: (url) => void shell.openExternal(url),
  })
})
// 退出前停止所有宿主（各自收到 host.shutdown），再关闭数据库
/** 一旦开始退出就不再建窗口，见 `quit-guard.ts`。 */
const quitGuard = createQuitGuard()
const startupWindow = createStartupWindow({
  quitGuard,
  settings,
  windowState,
  activity,
  gateway,
  reportError,
  navigationPolicy,
  rendererFile,
  fallbackFile,
  logsDir: paths.logs,
  dataDir: paths.root,
  devServerUrl,
})
const { focusPrimaryWindow, createWindow, markRendererReady, openActivitySessionWhenReady } =
  startupWindow
export { focusPrimaryWindow }
const notifiers = createStartupNotifications({
  activity,
  agents,
  events,
  gateway,
  openActivitySessionWhenReady,
  reportError,
  scheduleRef,
  settings,
  storage,
})
registerBeforeQuit({
  activityNotifier: notifiers,
  artifacts,
  briefs,
  commandService,
  compaction,
  disposeHost,
  gateway,
  goals,
  mcp,
  memoryExtract,
  memoryMaintenance,
  quitGuard,
  reportError,
  safeMode,
  schedule,
  sessions,
  shutdownTimeoutMs: SHUTDOWN_TIMEOUT_MS,
  storage,
  terminalService,
  titles,
  updates,
})
/** 冒烟检查（`CAIRN_SMOKE=1`）的 Electron 部分，流程见 `smoke.ts`。 */
const { startSmoke } = createStartupSmoke({
  credentials,
  events,
  paths,
  ripgrepPath,
  sessions,
  skills,
})
void app.whenReady().then(() => {
  mark('when_ready')
  restrictPermissions(session.defaultSession)
  installAppMenu(settings.get().locale, () => gateway.requestDiagnosticsExport())
  followThemeSetting(() => settings.get().theme)
  registerWindowControls()
  const window = createWindow()
  if (!window) return
  mark('window_created')
  window.webContents.once('did-finish-load', () => {
    mark('did_finish_load')
    if (isTracing()) logRuntimeSnapshot('renderer_loaded')
    void markRendererReady(window)
  })
  window.once('ready-to-show', () => {
    mark('window_shown')
    if (isTracing()) logRuntimeSnapshot('window_shown')
    // 清扫只和首屏抢磁盘，不参与首屏；窗口显示后再做。
    setTimeout(() => void workspaces.sweep().catch(reportError), 0)
    // 首屏展示后再预热 1 个空置 agent-host，避免与窗口首帧竞争，同时消除首次发消息的冷启动。
    setTimeout(() => warmHost(), 200)
  })
  completeStartup({
    createWindow,
    goals,
    mcp,
    onStableRun: () => safeMode.clearHistory(),
    powerMonitor,
    quitGuard,
    reportError,
    safeModeEnabled: safeModeStatus.enabled,
    schedule,
    sessions,
    startSmoke,
    updates,
    window,
    workspaces,
  })
})
