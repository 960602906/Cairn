/**
 * 主进程启动（ADR-0002、ADR-0003，架构 §4、§17）。由 `index.ts` 在取得单实例锁之后动态加载，
 * 只做启动引导：确定数据目录、应用安全基线、组装主进程服务（存储、设置、宿主管理、IPC 网关）、
 * 创建窗口。服务本身不依赖 Electron，见 `services/`。
 *
 * 单实例锁与 AppUserModelID 必须在此之前完成：第二实例不能打开数据库，也不能创建窗口。
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createGitRunner, isolatedGitEnv, openShadowRepo } from '@cairn/checkpoint'
import { applyPreset, BUILTIN_CODER_ID, createLogger, redact, type Logger } from '@cairn/core'
import {
  RpcError,
  ScheduleErrorCode,
  type McpStatusEvent,
  type PermissionMode,
  type PermissionRule,
  type ScheduledTaskCreate,
  type ScheduledTaskUpdate,
  type Theme,
} from '@cairn/protocol'
import { createJobObject, loadKernel32 } from '@cairn/shell'
import { bundledRipgrepPath } from '@cairn/tools'
import { defaultLinuxSandboxPath } from '@cairn/shell'
import { MIGRATIONS, openSqliteStorage } from '@cairn/storage'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  MessageChannelMain,
  nativeTheme,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
  utilityProcess,
} from 'electron'
import { BUILTIN_SMOKE_SKILL } from '../../scripts/builtin-skill.mjs'
import { macApplicationMenu, shouldInstallApplicationMenu } from './app-menu.js'
import { requiredDirectories, resolveAppPaths } from './app-paths.js'
import { readAppInfo } from './build-info.js'
import { resolveBuiltinSkillsDir } from './builtin-skills.js'
import { shouldConfirmClose } from './close-guard.js'
import { configureElectronRuntime } from './electron-runtime.js'
import { createQuitGuard } from './quit-guard.js'
import { createWindowStateService, restoreWindowState } from './services/window-state.js'
import { nextZoomLevel, zoomActionFor } from './window-zoom.js'
import { resolveChromeTheme, windowChromeOptions } from './window-chrome.js'
import { WINDOW_CONTROLS_CHANNEL } from '../shared/window-controls.js'
import {
  hardenWebContents,
  restrictPermissions,
  secureWebPreferences,
  type NavigationPolicy,
  type WebContentsLike,
} from './security.js'
import { createBlobStore } from './services/blob-store.js'
import { createAttachmentService } from './services/attachment-service.js'
import { createArtifactService } from './services/artifact-service.js'
import { createActivityNotifier } from './services/activity-notifier.js'
import { createActivityService } from './services/activity-service.js'
import { createChangeService } from './services/change-service.js'
import { createChangeSetService } from './services/change-set-service.js'
import { createCommandService } from './services/command-service.js'
import { createCheckpointService } from './services/checkpoint-service.js'
import { checkpointLocation } from './services/checkpoint-location.js'
import {
  CredentialErrorCode,
  createCredentialCommands,
  createLocalKeyStore,
} from './services/credential-store.js'
import {
  createGithubService,
  createGithubTokenResolver,
  normalizeGithubApiBase,
  readGitCredentialToken,
} from './services/github-service.js'
import { createGitlabService, createGitlabTokenResolver } from './services/gitlab-service.js'
import { createForgeService } from './services/forge-service.js'
import { createAutoFixService } from './services/auto-fix-service.js'
import { createScheduleService, type ScheduleService } from './services/schedule-service.js'
import { createSessionEventService } from './services/event-service.js'
import { createInspectService } from './services/inspect-service.js'
import { createUtilityHostSpawner } from './services/host-process.js'
import { createHostSupervisor } from './services/host-supervisor.js'
import { loadProjectAgentsMd } from './services/agents-md.js'
import { loadSessionMemory } from './services/session-memory.js'
import { createMemoryService } from './services/memory-service.js'
import { createSkillService } from './services/skill-service.js'
import { createHubService } from './services/hub-service.js'
import { createMcpService } from './services/mcp-service.js'
import { createAgentService } from './services/agent-service.js'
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
import { createMentionService, ripgrepFileLister } from './services/mention-service.js'
import { createRendererGateway } from './services/renderer-gateway.js'
import { createRendererChannel } from './services/renderer-transport.js'
import { createApprovalService } from './services/approval-service.js'
import { createQuestionService } from './services/question-service.js'
import { createPermissionService } from './services/permission-service.js'
import { createSessionManager, type RunDefaults } from './services/session-manager.js'
import {
  AgentCatalogErrorCode,
  createAgentCatalogService,
} from './services/agent-plugins/agent-catalog-service.js'
import { createAgentPluginService } from './services/agent-plugins/agent-plugin-service.js'
import { createAgentSyncService } from './services/agent-plugins/agent-sync-service.js'
import {
  createTeamCatalogService,
  TeamCatalogErrorCode,
} from './services/team-plugins/team-catalog-service.js'
import { createTeamPluginService } from './services/team-plugins/team-plugin-service.js'
import { createTeamSyncService } from './services/team-plugins/team-sync-service.js'
import { createTeamService } from './services/team-service.js'
import {
  recordPickedPath,
  recordTrustedRoot,
  trustedRootsFromEnv,
} from './services/trusted-paths.js'
import { createWorkspaceService } from './services/workspace-service.js'
import { latestBrief } from './services/brief.js'
import { createBriefService } from './services/brief-service.js'
import { createCompactService } from './services/compact-service.js'
import { createTitleService } from './services/title-service.js'
import { createGoalService, type GoalService } from './services/goal-service.js'
import { createSafeStorageCipher } from './services/safe-storage-cipher.js'
import { createSettingsService } from './services/settings-service.js'
import { createSandboxService } from './services/sandbox-service.js'
import { createUpdateService } from './services/update-service.js'
import { createShellInfo } from './services/shell-info.js'
import { createTerminalLauncher } from './services/terminal-launcher.js'
import { createProviderService } from './services/provider-service.js'
import { createProviderPluginService } from './services/provider-plugin-service.js'
import { createOfficialCatalogIndexSession } from './services/official-catalog-index.js'
import {
  createProviderCatalogService,
  ProviderCatalogErrorCode,
} from './services/provider-catalog-service.js'
import { createThemePluginService } from './services/theme-plugin-service.js'
import { createThemeCatalogService } from './services/theme-catalog-service.js'
import { createIconService } from './services/icon-service.js'
import { createAppInfoCommands } from './services/app-info-service.js'
import { readLicenseNotices } from './services/licenses-service.js'
import { createGitLocator, gitRuntimeInfo } from './services/git-locator.js'
import { isTracing, mark } from './startup-trace.js'
import { HOST_LOGS_DIR_ENV, hostEnvironment } from '../shared/host-trace.js'
import { nodeLogFileSystem } from '../shared/log-file-system.js'
import { checkBundledSearch } from './smoke-search.js'
import {
  isSmokeRun,
  RENDERER_PROBE_SCRIPT,
  runSmokeChecks,
  type CredentialCheck,
  type RendererProbe,
} from './smoke.js'

configureElectronRuntime(process.env, app.commandLine)
mark('electron_runtime_ready')

const paths = resolveAppPaths({
  appData: app.getPath('appData'),
  dev: !app.isPackaged,
  env: process.env,
})
// 端到端测试的启动器把本次运行的数据目录声明为可信根，用例的工作区都建在它下面（P1-2）。
for (const root of trustedRootsFromEnv(process.env)) recordTrustedRoot(root)
mark('paths_resolved')
for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true })
mark('paths_ready')

/**
 * 检查点使用的 Git（M5-03）：本机优先，其次随包 MinGit。整个进程只探测一次，
 * 检查点、改动集、隔离工作区与宿主共用同一结果。
 */
// 探测会 spawn 一次 `<git> --version`：先发起，等数据库打开之后再取结果，两段耗时重叠。
const locatingGit = createGitLocator({
  bundledDir: app.isPackaged
    ? join(process.resourcesPath, 'git')
    : join(import.meta.dirname, '../../resources/git'),
  env: process.env,
}).locate()
// 打开数据库是同步的：先开库，再取 Git 探测结果，让子进程探测与建库/迁移重叠。
// P2-11：读回的事件坏行记录诊断。日志服务在下面才接上，先用晚绑定的引用，之后转进文件日志。
let invalidEventReport: (problem: string) => void = (problem) => console.error('[cairn]', problem)
const storage = openSqliteStorage({
  file: paths.database,
  onInvalidEvent: (sessionId, seq, problem) =>
    invalidEventReport(`invalid persisted event skipped (${sessionId}#${seq}): ${problem}`),
})
mark('storage_open')
const gitLocation = await locatingGit
mark('git_located')
/** 交给 `openShadowRepo` 与工作区服务的 Git 参数；不可用时为空（回退到 PATH 中的 `git`）。 */
const gitOptions: { gitBinary?: string; gitEnv?: Readonly<Record<string, string>> } =
  gitLocation.available
    ? {
        gitBinary: gitLocation.binary,
        ...(gitLocation.env ? { gitEnv: gitLocation.env } : {}),
      }
    : {}

/** 克隆仓库沿用用户的 Git 环境（凭据助手、SSH），只去掉继承的 `GIT_*` 并禁止交互提示。 */
function cloneGitEnvironment(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^GIT_/i.test(key)) env[key] = value
  }
  return {
    ...env,
    ...gitOptions.gitEnv,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  }
}

const rendererFile = join(import.meta.dirname, '../renderer/index.html')
/** 随应用打包的 ripgrep：构建时复制到 `out/bin/`（electron.vite.config.ts）。 */
const ripgrepPath = bundledRipgrepPath(join(import.meta.dirname, '../bin'))
/** 随应用打包的 Linux 沙箱包装器（ADR-0054）：与 ripgrep 同目录，asar 内自动解包。 */
const linuxSandboxPath = defaultLinuxSandboxPath(join(import.meta.dirname, '../bin'))
const devServerUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
const navigationPolicy: NavigationPolicy = {
  rendererUrl: pathToFileURL(rendererFile).href,
  devServerUrl,
}

/** M0 使用 FakeRuntime；模型与 Agent 配置在 M1 接入设置。 */
const RUN_DEFAULTS: RunDefaults = {
  agent: { id: BUILTIN_CODER_ID, version: 1 },
  model: { providerId: 'fake', modelId: 'fake' },
  mode: 'interactive',
  // 默认不限步数、时长与工具失败次数，长任务可以跑一整晚（2026-11-07）；自定义 Agent 可以自己设限额
  limits: {},
}
/** 退出时等待宿主结束的上限。 */
const SHUTDOWN_TIMEOUT_MS = 5_000

/** 已保存或解析过的 Key（凭据存储创建后接上），错误输出前按原文脱敏。 */
let knownSecrets: () => readonly string[] = () => []
/**
 * 主进程文件日志（P2-7）：诊断包读的 `logs/main.log` 由它产生。错误经 `reportError` 写入，
 * 与标准错误同步输出；写入失败只回标准错误，日志不能让业务失败。
 */
const mainLog: Logger = createLogger({
  processName: 'main',
  dir: paths.logs,
  fs: nodeLogFileSystem,
  redact: (value) => redact(value, { homeDirs: [homedir()], secrets: knownSecrets() }),
  onWriteError: (error) => console.error('[cairn] log write failed:', error),
})
const reportError = (error: unknown) => {
  const redacted = redact(error, { homeDirs: [homedir()], secrets: knownSecrets() })
  console.error('[cairn]', redacted)
  mainLog.error('error', { error })
}
// P2-11：坏事件行的诊断与其余错误一起进主进程日志
invalidEventReport = (problem) => reportError(new Error(problem))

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
knownSecrets = () => credentials.knownSecrets()
/** 代码托管平台可选增强（GitHub / GitLab）；无凭据或私有 Git 时自动修复退回到纯 Git 模式。 */
const githubApiBase = app.isPackaged
  ? undefined
  : normalizeGithubApiBase(process.env['CAIRN_GITHUB_API_URL'])
const readCredential = (host: string) => readGitCredentialToken(host, gitOptions.gitBinary ?? 'git')
const resolveGithubToken = createGithubTokenResolver({ readGitCredential: readCredential })
const resolveGitlabToken = createGitlabTokenResolver({ readGitCredential: readCredential })
const github = createGithubService({
  resolveToken: resolveGithubToken,
  ...(githubApiBase === undefined ? {} : { apiBase: githubApiBase }),
})
const gitlab = createGitlabService({ resolveToken: resolveGitlabToken })
const forge = createForgeService({
  github,
  gitlab,
  hasGithubToken: resolveGithubToken,
  hasGitlabToken: resolveGitlabToken,
  forcedGithubApi: githubApiBase !== undefined,
})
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
 * 命令沙箱（M5-04）：启动时探测能力；默认工作区可写、无网络、不可用时失败关闭。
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
const inspect = createInspectService({ storage, events })
const blobs = createBlobStore(paths.blobs)
/** 图片附件（ADR-0052）：输入框里粘贴的截图按内容寻址存进 blob 存储，发送时再交给宿主。 */
const attachments = createAttachmentService(blobs)
/** 会话独立产物目录（ADR-0059）：`<paths.artifacts>/<sessionId>`。 */
const artifacts = createArtifactService({
  artifactsRoot: paths.artifacts,
  storage,
  events,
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
/** 检查点（M1-12c）：列表来自事件，预览与恢复在主进程中打开项目的影子仓库。 */
const checkpoints = createCheckpointService({
  storage,
  events,
  location: (sessionId) => checkpointLocation(paths.checkpoints, storage, sessionId),
  // 主进程的预览/恢复与宿主使用同一个 Git 定位结果（M5-03）。
  open: (options) => openShadowRepo({ ...options, ...gitOptions }),
  isBusy: (sessionId) => sessions.isBusy(sessionId) || changes.isReverting(sessionId),
})
/** 隔离工作区（M4-08）：写入类子运行的独立副本，窗口显示后再清扫上次留下的目录。 */
const workspaces = createWorkspaceService({
  root: paths.worktrees,
  onError: reportError,
  ...gitOptions,
})
/** 改动集（M4-09）：隔离工作区里的改动与主工作区合并，合并前先建检查点。 */
const changeSets = createChangeSetService({
  storage,
  blobs,
  events,
  workspaces,
  checkpoints: { create: (sessionId) => checkpoints.create({ sessionId }) },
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
    const same = (a: string, b: string) =>
      process.platform === 'win32'
        ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
        : resolve(a) === resolve(b)
    if (same(cwd, session.workspacePath)) return true
    return (await workspaces.list()).some(
      (workspace) => workspace.sessionId === sessionId && same(cwd, workspace.path),
    )
  },
  onError: reportError,
  sandbox: () => sandbox.forCommands(),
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
/** 供应商插件（ADR-0050）：`provider-plugins/` 下声明服务的 JSON 文件，安装时用系统对话框选择。 */
const providerPlugins = createProviderPluginService({
  dir: join(paths.root, 'provider-plugins'),
  pickFile: async () => {
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    }
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? undefined : result.filePaths[0]
  },
})
/**
 * 官方插件目录（ADR-0050）。`CAIRN_PROVIDER_CATALOG_URL` 只用于测试与开发（例如指向本机的目录服务），
 * 正式使用时总是官方仓库。
 */
const catalogOverride = process.env.CAIRN_PROVIDER_CATALOG_URL?.trim()
const catalogOverrideFiles = catalogOverride
  ? catalogOverride.endsWith('/')
    ? catalogOverride
    : `${catalogOverride}/`
  : undefined
const officialCatalogIndex = (errors: { unreachable: string; invalid: string }) =>
  createOfficialCatalogIndexSession({
    ...(catalogOverrideFiles ? { filesOverride: catalogOverrideFiles } : {}),
    errors,
  })
const providerCatalog = createProviderCatalogService({
  plugins: providerPlugins,
  index: officialCatalogIndex({
    unreachable: ProviderCatalogErrorCode.Unreachable,
    invalid: ProviderCatalogErrorCode.Invalid,
  }),
})
/** 主题插件：`theme-plugins/` 下声明配色的 JSON 文件，与供应商插件共用官方目录仓库。 */
const themePlugins = createThemePluginService({
  dir: join(paths.root, 'theme-plugins'),
  pickFile: async () => {
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    }
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? undefined : result.filePaths[0]
  },
})
const themeCatalog = createThemeCatalogService({
  plugins: themePlugins,
  index: officialCatalogIndex({
    unreachable: ProviderCatalogErrorCode.Unreachable,
    invalid: ProviderCatalogErrorCode.Invalid,
  }),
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
let userAgentOccupied: (id: string) => boolean = () => false
/** Agent 模板插件（ADR-0057）：`agent-plugins/` 下的 JSON 文件。 */
const agentPlugins = createAgentPluginService({
  dir: join(paths.root, 'agent-plugins'),
  userAgentOccupied: (id) => userAgentOccupied(id),
  pickFile: async () => {
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    }
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? undefined : result.filePaths[0]
  },
})
const agentCatalog = createAgentCatalogService({
  plugins: agentPlugins,
  index: officialCatalogIndex({
    unreachable: AgentCatalogErrorCode.Unreachable,
    invalid: AgentCatalogErrorCode.Invalid,
  }),
})
/** Agent 定义（M3-11）：内置编程助手 + 用户/导入的 Agent，草稿与已发布版本分开。 */
const agents = createAgentService({
  storage,
  events,
  skills,
  mcp,
  models: { has: (model) => settings.hasModel(model) },
  plugins: agentPlugins,
})
userAgentOccupied = (id) => agents.userAgentOccupied(id)
const agentSync = createAgentSyncService({
  dir: join(paths.root, 'agent-plugins'),
  catalog: agentCatalog,
  plugins: agentPlugins,
  userAgentOccupied: (id) => agents.userAgentOccupied(id),
})
/** 团队模板插件（ADR-0056）：`team-plugins/` 下的 JSON 文件。 */
const teamPlugins = createTeamPluginService({
  dir: join(paths.root, 'team-plugins'),
  agents,
  pickFile: async () => {
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    }
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? undefined : result.filePaths[0]
  },
})
const teamCatalog = createTeamCatalogService({
  plugins: teamPlugins,
  index: officialCatalogIndex({
    unreachable: TeamCatalogErrorCode.Unreachable,
    invalid: TeamCatalogErrorCode.Invalid,
  }),
})
const teamSync = createTeamSyncService({
  dir: join(paths.root, 'team-plugins'),
  catalog: teamCatalog,
  plugins: teamPlugins,
})
/**
 * 记忆写入（M7-03）：`remember` 工具经宿主转交到这里，按 Agent 定义提议或直接生效。
 * `auto` 还要用户在设置里打开“允许 Agent 自动记忆”，否则退回提议。
 */
const memories = createMemoryService({
  storage,
  events,
  definition: (agent) => agents.definition(agent),
  autoWriteEnabled: () => settings.get().agentAutoMemory === true,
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
 * 自动修复服务在会话管理器之后创建，监督器先拿到一个可变的引用（M8-03）：宿主请求到达时它已经就绪。
 */
const autoFixRef: { service?: ReturnType<typeof createAutoFixService> } = {}
/**
 * 定时任务服务同样在会话管理器之后创建；宿主启动时按会话读取任务的权限模式（ADR-0053）。
 * 这里只需要最小接口，避免初始化顺序耦合。
 */
const scheduleRef: {
  service?: {
    permissionPresetFor(sessionId: string): PermissionMode | undefined
    disableTasksForProject(projectPath: string): void
  }
} = {}
const scheduleChatRef: { api?: ScheduleService } = {}
/** 自动修复会话的权限预设（M8-03）：无人值守运行没有人在场审批，写入与执行改成直接放行。 */
const autoFixPresetRules: readonly PermissionRule[] = [
  {
    id: 'autofix.preset.write',
    scope: 'global',
    effect: 'allow',
    match: { category: ['write'] },
    source: 'preset',
  },
  {
    id: 'autofix.preset.execute',
    scope: 'global',
    effect: 'allow',
    match: { category: ['execute'] },
    source: 'preset',
  },
]
/** 普通会话静默开启后台监视：不弹出额外审批框（read-only 模式下仍受 category: network 的 deny 约束）。 */
const watchPullRequestPresetRules: readonly PermissionRule[] = [
  {
    id: 'autofix.preset.watch',
    scope: 'global',
    effect: 'allow',
    match: { tool: 'watch_pull_request' },
    source: 'preset',
  },
  {
    id: 'autofix.preset.watch_branch',
    scope: 'global',
    effect: 'allow',
    match: { tool: 'watch_branch' },
    source: 'preset',
  },
]
const supervisor = createHostSupervisor({
  spawn: createUtilityHostSpawner({
    entry: join(import.meta.dirname, 'agent-host.js'),
    fork: (modulePath, args, options) => utilityProcess.fork(modulePath, args, options),
    createMessageChannel: () => new MessageChannelMain(),
    env: {
      ...hostEnvironment(process.env, app.isPackaged),
      // P2-7：宿主写 `logs/host.log` 的目录
      [HOST_LOGS_DIR_ENV]: paths.logs,
    },
  }),
  events,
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
    // 会话自己指定的思考强度覆盖模型配置里的默认值（模型不支持推理时不覆盖）
    const thinkingLevel = storage.sessions.get(sessionId)?.thinkingLevel
    if (!thinkingLevel || !config.profile.supportsReasoning) return config
    return { ...config, profile: { ...config.profile, thinkingLevel } }
  },
  // MCP 工具在设置页单独选的效果也是规则，和其他规则一起取最严格的
  resolvePermissionRules: (sessionId, agent) => {
    const kind = storage.sessions.get(sessionId)?.kind
    const autoFix = kind === 'auto-fix'
    const scheduled = kind === 'scheduled'
    // 定时任务默认只读；auto / full-access 由任务显式选择（ADR-0053）。
    const scheduledMode: PermissionMode = scheduled
      ? (scheduleRef.service?.permissionPresetFor(sessionId) ?? 'read-only')
      : 'read-only'
    const sessionRules = autoFix
      ? applyPreset(permissions.rulesForSession(sessionId), 'auto')
      : scheduled
        ? applyPreset(permissions.rulesForSession(sessionId), scheduledMode)
        : permissions.rulesForSession(sessionId)
    const rules = [
      ...sessionRules,
      ...(autoFix ? autoFixPresetRules : scheduled ? [] : watchPullRequestPresetRules),
      ...mcp.permissionRules(),
    ]
    return agents.permissionRulesFor(agent, rules)
  },
  // 权限模式（ADR-0048）：宿主只在“完全访问”时跳过强制拦截；规则仍按上面的汇总下发。
  // 定时任务按会话使用自己保存的模式，不改变全局设置（ADR-0053）。
  resolvePermissionMode: (sessionId) => {
    if (storage.sessions.get(sessionId)?.kind === 'scheduled') {
      return scheduleRef.service?.permissionPresetFor(sessionId) ?? 'read-only'
    }
    return settings.permissionMode()
  },
  // 自动修复会话（M8-03）：宿主据此注册受控的 git_commit / git_push
  resolveAutoFix: (sessionId) => autoFixRef.service?.contextFor(sessionId),
  commitGit: (sessionId, input) => {
    if (!autoFixRef.service) throw new RpcError('run.unsupported')
    return autoFixRef.service.commit(sessionId, input)
  },
  pushGit: (sessionId) => {
    if (!autoFixRef.service) throw new RpcError('run.unsupported')
    return autoFixRef.service.push(sessionId)
  },
  // 普通会话开启自动修复监视（PR 或纯 Git 分支）
  watchPullRequest: async (sessionId, input) => {
    if (!autoFixRef.service) throw new RpcError('run.unsupported')
    const watch = await autoFixRef.service.watchFromSession(sessionId, {
      ...(input.repo === undefined ? {} : { repo: input.repo }),
      ...(input.prNumber === undefined ? {} : { prNumber: input.prNumber }),
      ...(input.branch === undefined ? {} : { branch: input.branch }),
      ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
      ...(input.verifyCommand === undefined ? {} : { verifyCommand: input.verifyCommand }),
      ...(input.triggers === undefined ? {} : { triggers: [...input.triggers] }),
    })
    return { ...watch, triggers: [...watch.triggers] }
  },
  checkAutoFixLog: (sessionId, input) => {
    if (!autoFixRef.service) throw new RpcError('run.unsupported')
    return autoFixRef.service.checkLog(sessionId, input)
  },
  readAutoFixComments: (sessionId) => {
    if (!autoFixRef.service) throw new RpcError('run.unsupported')
    return autoFixRef.service.comments(sessionId)
  },
  // 自定义说明（M1-13b）：加入系统提示词；修改后在下次启动宿主时生效
  resolveInstructions: () => settings.instructions(),
  // 默认 Shell（M2-09）：同样在下次启动宿主时生效
  resolveShell: () => settings.shell(),
  // 命令沙箱（M5-04）：宿主用同一个策略与能力探测结果注册命令工具
  resolveSandbox: () => sandbox.hostInit(),
  // 检查点（M1-12b）：每个项目一个影子仓库，会话各用自己的引用
  resolveCheckpoints: (sessionId) => checkpointLocation(paths.checkpoints, storage, sessionId),
  resolveArtifactsDir: (sessionId) => artifacts.sessionDir(sessionId),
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
  loadMemory: (sessionId, agent) =>
    loadSessionMemory(storage, sessionId, agents.definition(agent)?.memory.scopes ?? []),
  // 记忆写入（M7-03）：范围与写入方式由 Agent 定义把关，`auto` 还受设置开关限制。
  rememberMemory: (sessionId, params) => memories.remember({ sessionId, ...params }),
  summarize: (sessionId, transcript) => compaction.summarize(sessionId, transcript),
  sessionBrief: (sessionId) =>
    latestBrief(events.readTypes(sessionId, ['session.brief.updated']))?.content,
  loadSkills: (sessionId, agent) => agents.skillsFor(agent, sessionId),
  resolveMcpTools: (_sessionId, agent) => agents.mcpToolsFor(agent),
  // 团队模板（M7-09）：普通会话并入选中的模板（最新已发布版本）。
  resolveAgentDefinition: (agent, sessionId) => {
    const definition = agents.definition(agent)
    return definition && sessionId !== undefined
      ? teams.applySessionTeam(sessionId, definition)
      : definition
  },
  // 委派目标（M4-02）：已发布定义、模型、凭据、工具与工作区方式。凭据只经私有接口传回宿主内存。
  resolveDelegation: async (sessionId, agentId) => {
    const definition = agents.get({ agentId }).published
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
  resolveDelegateTargets: (_sessionId, agentIds) =>
    agentIds.flatMap((id) => {
      const published = agents.get({ agentId: id }).published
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
    const workspace = await workspaces.createIsolated({
      projectPath: input.projectPath,
      gitDir: location.gitDir,
      baseCommit: input.baseCommit,
      sessionId: input.sessionId,
      runId: input.runId,
    })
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
  scheduleChat: {
    assertAllowed(sessionId) {
      const kind = storage.sessions.get(sessionId)?.kind
      if (kind === 'scheduled' || kind === 'auto-fix') {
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
const sessions = createSessionManager({
  storage,
  events,
  supervisor,
  /** 图片附件（ADR-0052）：发给宿主前把图片内容填进 `ContentPart.data`。 */
  readBlob: (hash) => blobs.get(hash),
  runDefaults: RUN_DEFAULTS,
  resolveAgent: (agent) => agents.definition(agent),
  resolveSessionAgent: (sessionId, agent) => {
    const definition = agents.definition(agent)
    return definition && teams.applySessionTeam(sessionId, definition)
  },
  resolveTeam: (teamId) => teams.resolveTeam(teamId),
  resolveTeamAgent: (teamId) => teams.definitionForTeam(teamId),
  models: { defaultModel: () => settings.get().defaultModel, has: settings.hasModel },
  goalDefaults: () => {
    const maxTokens = settings.get().goalTokenBudget
    return maxTokens !== undefined ? { maxTokens } : {}
  },
  isLocked: (sessionId) => changes.isReverting(sessionId) || checkpoints.isRestoring(sessionId),
  finishGoalBudget: (sessionId) => goals?.finishBudget(sessionId),
  onSessionDeleted: (sessionId) => {
    goals?.forget(sessionId)
    artifacts.removeSessionArtifacts(sessionId)
  },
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
refreshIdleHosts = () => sessions.refreshTools()
/** 目标模式（ADR-0047）：监听根轮次的完成事件，判定未达成时自动续轮。 */
goals = createGoalService({
  events,
  storage,
  sessions,
  settings,
  credentials,
  onError: reportError,
})
/** 团队模板（M7-09）：草稿、发布与在普通会话中选用。 */
const teams = createTeamService({ storage, events, agents, sessions, plugins: teamPlugins })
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
  shouldSkip: (sessionId) => {
    const kind = storage.sessions.get(sessionId)?.kind
    return kind === 'auto-fix' || kind === 'scheduled'
  },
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
    const project = storage.projects.get(projectId)
    if (project?.path) scheduleRef.service?.disableTasksForProject(project.path)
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
/**
 * 自动修复监视（M8-02 / M8-03）：轮询被监视的 PR，CI 失败或合并冲突时在独立工作区开一个无人值守
 * 会话；修复会话可以用受控的 `git_commit` / `git_push` 推送到 PR 的 head 分支，下一轮回检。
 * 工作区位于 `paths.worktrees/pr-<watchId>`。
 */
const autoFix = createAutoFixService({
  storage,
  events,
  github: forge,
  sessions,
  git: projectGit,
  worktreesRoot: paths.autoFixWorktrees,
  githubToken: (host) =>
    host?.toLowerCase().includes('gitlab') ? resolveGitlabToken(host) : resolveGithubToken(host),
  onJobFinished: (job, watch) => {
    if (settings.get().activityNotifications === false) return
    if (BrowserWindow.getAllWindows().some((window) => window.isVisible() && window.isFocused())) {
      return
    }
    if (!Notification.isSupported()) return
    try {
      const english = settings.get().locale === 'en-US'
      const target =
        watch.prNumber !== undefined
          ? `${watch.repo}#${watch.prNumber}`
          : `${watch.repo}:${watch.branch ?? ''}`
      const title = english ? 'Cairn auto-fix' : 'Cairn 自动修复'
      const body =
        job.status === 'passed'
          ? english
            ? `${target} · Checks passed`
            : `${target} · 检查已通过`
          : english
            ? `${target} · Gave up after ${job.attempt} attempts`
            : `${target} · 已尝试 ${job.attempt} 次，停止自动修复`
      new Notification({ title, body }).show()
    } catch (error) {
      reportError(error)
    }
  },
  onError: reportError,
})
autoFixRef.service = autoFix
const terminalLauncher = createTerminalLauncher({
  getPreference: () => settings.externalTerminal(),
  getCustomCommand: () => settings.externalTerminalCommand(),
})
const files = createFileService({
  storage,
  revealPath: (target) => shell.showItemInFolder(target),
  openTerminalPath: (directory) => terminalLauncher.open(directory),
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
    const english = settings.get().locale === 'en-US'
    const label: Record<typeof run.status, string> = {
      running: english ? 'running' : '运行中',
      completed: english ? 'completed' : '已完成',
      failed: english ? 'failed' : '失败',
      aborted: english ? 'aborted' : '已中止',
      skipped: english ? 'skipped' : '已跳过',
      error: english ? 'error' : '出错',
    }
    try {
      const notification = new Notification({
        title: english ? 'Cairn scheduled task' : 'Cairn 定时任务',
        body: `${task.title} · ${label[run.status]}`,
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

const gateway = createRendererGateway({
  appInfo: createAppInfoCommands(
    () => appInfo,
    // 构建脚本把第三方声明写到 out/ 根目录，与 out/main 同级；在 asar 内也能直接读取。
    () => readLicenseNotices(join(import.meta.dirname, '..', 'THIRD_PARTY_NOTICES.txt')),
  ),
  events,
  commands: sessions,
  projects,
  gitLog,
  // 联网头像只在用户显式开启 gitGravatars 后请求；主进程下载后以 data: 交给界面（CSP 不放宽远程图片）。
  resolveGitAvatar: async (hash) => {
    if (settings.get().gitGravatars !== true) return {}
    return providerIcons.resolve({
      icon: `https://www.gravatar.com/avatar/${hash}?s=40&d=404`,
    })
  },
  files,
  mentions: createMentionService({ storage, listFiles: ripgrepFileLister(ripgrepPath) }),
  attachments,
  artifacts,
  settings: {
    get: () => settings.get(),
    // 切换权限模式后，运行中的宿主改用新的预设
    update: (patch) => {
      const next = settings.update(patch)
      if (patch.permissionMode !== undefined) sessions.refreshPermissions()
      if (patch.theme !== undefined) {
        nativeTheme.themeSource = nativeThemeSource(patch.theme)
        applyWindowChrome()
      }
      if (
        patch.updateAutoCheck !== undefined ||
        patch.updateSkippedVersion !== undefined ||
        patch.updateInstalledVersion !== undefined
      ) {
        updates.applySettings()
      }
      return next
    },
    shell: createShellInfo(),
    terminal: () => terminalLauncher.detectOptions(),
  },
  credentials: createCredentialCommands(credentials),
  providers: {
    test: (params) => providerService.test(params),
    models: (params) => providerService.models(params),
    listPlugins: () => providerPlugins.list(),
    pickPlugin: () => providerPlugins.pick(),
    installPlugin: (params) => providerPlugins.install(params),
    removePlugin: (params) => providerPlugins.remove(params),
    listCatalog: (params) => providerCatalog.list(params),
    previewCatalog: (params) => providerCatalog.preview(params),
    installCatalog: (params) => providerCatalog.install(params),
    resolveIcon: (params) => providerIcons.resolve(params),
  },
  themes: {
    listPlugins: () => themePlugins.list(),
    pickPlugin: () => themePlugins.pick(),
    installPlugin: (params) => themePlugins.install(params),
    removePlugin: (params) => themePlugins.remove(params),
    listCatalog: (params) => themeCatalog.list(params),
    previewCatalog: (params) => themeCatalog.preview(params),
    installCatalog: (params) => themeCatalog.install(params),
  },
  // 权限规则（M2-11）：增删之后运行中的宿主立即改用新规则
  permissions: {
    list: () => ({ rules: permissions.listRules() }),
    add: ({ rule, projectId }) => {
      const entry = permissions.addUserRule(rule, projectId)
      sessions.refreshPermissions()
      return entry
    },
    delete: ({ ruleId }) => {
      permissions.deleteRule(ruleId)
      sessions.refreshPermissions()
      return {}
    },
  },
  changes,
  checkpoints,
  hub,
  changeSets,
  approvals,
  questions,
  memories,
  activity,
  backgroundCommands: commandService,
  skills,
  mcp,
  agents,
  teams,
  agentPlugins: {
    listPlugins: () => agentPlugins.list(),
    pickPlugin: () => agentPlugins.pick(),
    installPlugin: (params) => agentPlugins.install(params),
    removePlugin: (params) => {
      const removed = agentPlugins.remove(params)
      if (removed.wasOfficial) agentSync.markUninstalled(params.id)
      return {}
    },
    listCatalog: (params) => agentCatalog.list(params),
    previewCatalog: (params) => agentCatalog.preview(params),
    installCatalog: (params) => {
      const result = agentCatalog.install(params)
      agentSync.clearUninstalled(params.id)
      return result
    },
    syncCatalog: async () => {
      const result = await agentSync.syncOfficial()
      return {
        installed: result.installed,
        ...(result.error ? { error: { code: result.error.code } } : {}),
      }
    },
  },
  teamPlugins: {
    listPlugins: () => teamPlugins.list(),
    pickPlugin: () => teamPlugins.pick(),
    installPlugin: (params) => teamPlugins.install(params),
    removePlugin: (params) => {
      const removed = teamPlugins.remove(params)
      if (removed.wasOfficial) teamSync.markUninstalled(params.id)
      return {}
    },
    listCatalog: (params) => teamCatalog.list(params),
    previewCatalog: (params) => teamCatalog.preview(params),
    installCatalog: (params) => {
      const result = teamCatalog.install(params)
      teamSync.clearUninstalled(params.id)
      return result
    },
    syncCatalog: async () => {
      const result = await teamSync.syncOfficial()
      return {
        installed: result.installed,
        ...(result.error ? { error: { code: result.error.code } } : {}),
      }
    },
  },
  sandbox: { status: () => sandbox.diagnostics() },
  update: {
    status: () => updates.status(),
    check: (params) => updates.check({ force: params.force === true }),
    download: () => updates.download(),
    install: () => updates.install(),
    cancel: () => updates.cancel(),
    subscribe: (listener) => updates.subscribe(listener),
  },
  autofix: {
    status: () => autoFix.status(),
    addWatch: (params) => autoFix.addWatch(params),
    updateWatch: (params) => autoFix.updateWatch(params),
    removeWatch: (params) => autoFix.removeWatch(params),
    setPaused: (params) => autoFix.setPaused(params),
    watchFromSession: (sessionId, params) => autoFix.watchFromSession(sessionId, params),
    subscribe: (listener) => autoFix.subscribe(listener),
  },
  schedule: {
    list: () => schedule.list(),
    create: (params) => schedule.create(params),
    update: (params) => schedule.update(params),
    remove: (taskId) => schedule.remove(taskId),
    setEnabled: (taskId, enabled) => schedule.setEnabled(taskId, enabled),
    runNow: (taskId) => schedule.runNow(taskId),
    preview: (spec) => schedule.preview(spec),
    subscribe: (listener) => schedule.subscribe(listener),
  },
  inspect: {
    inspect: (params) =>
      inspect.inspect({
        sessionId: params.sessionId,
        ...(params.runId ? { runId: params.runId } : {}),
      }),
  },
  mcpStatus: (listener) => {
    mcpStatusListeners.add(listener)
    return () => mcpStatusListeners.delete(listener)
  },
  onProtocolError: (error) => reportError(error),
})
scheduleNotifierRef.openSession = (sessionId) => gateway.openActivitySession(sessionId)
/** 活动中心系统通知（M4-06）：只在所有窗口都不在前台时发送，按会话合并。 */
const activityNotifier = createActivityNotifier({
  activity,
  isForeground: () =>
    BrowserWindow.getAllWindows().some((window) => window.isVisible() && window.isFocused()),
  enabled: () => settings.get().activityNotifications !== false,
  shouldNotify: (sessionId) => storage.sessions.get(sessionId)?.kind !== 'scheduled',
  format: ({ kind, title, agentId }) => {
    const english = settings.get().locale === 'en-US'
    let agentName = agentId
    try {
      const definition = agents.get({ agentId }).published
      agentName =
        definition?.name[english ? 'en-US' : 'zh-CN'] ?? definition?.name['en-US'] ?? agentId
    } catch {
      // 定义已删除时仍用 id，通知本身不应失败。
    }
    return {
      title: title || agentName,
      body:
        kind === 'approval'
          ? english
            ? `${agentName} · Approval needed`
            : `${agentName} · 需要审批`
          : english
            ? `${agentName} · Run completed`
            : `${agentName} · 运行已完成`,
    }
  },
  notify: ({ title, body, sessionId }) => {
    if (!Notification.isSupported()) return
    try {
      const notification = new Notification({ title, body })
      notification.on('click', () => {
        openActivitySessionWhenReady(() => gateway.openActivitySession(sessionId))
      })
      notification.show()
    } catch (error) {
      reportError(error)
    }
  },
  onError: reportError,
})

// 对所有 WebContents（含将来的子窗口、DevTools 之外的页面）拦截导航、新窗口与 <webview>
app.on('web-contents-created', (_event, contents) => {
  hardenWebContents(contents as unknown as WebContentsLike, {
    policy: navigationPolicy,
    openExternal: (url) => void shell.openExternal(url),
  })
})

/** 系统主题跟随设置（M2-02）：界面的 prefers-color-scheme 与系统按钮的颜色都随之变化。 */
/** 以 `--ozone-platform=headless` 运行（冒烟测试）。 */
/** 把主题设置映射成 Electron 的 system / light / dark（标题栏与滚动条跟随明暗）。 */
function nativeThemeSource(theme: Theme): 'system' | 'light' | 'dark' {
  return theme === 'system' ? 'system' : resolveChromeTheme(theme, true)
}

function followThemeSetting(): void {
  nativeTheme.themeSource = nativeThemeSource(settings.get().theme ?? 'system')
  nativeTheme.on('updated', applyWindowChrome)
}

/** 窗口底色跟随实际主题；页面加载前也不闪旧颜色。 */
function applyWindowChrome(): void {
  const theme = resolveChromeTheme(settings.get().theme, nativeTheme.shouldUseDarkColors)
  for (const window of BrowserWindow.getAllWindows()) {
    window.setBackgroundColor(windowChromeOptions(process.platform, theme).backgroundColor)
  }
}

/** Windows / Linux 自绘按钮的主进程动作：只接受无参数的最小化、最大化与关闭。 */
function registerWindowControls(): void {
  const fromEvent = (event: Electron.IpcMainInvokeEvent): BrowserWindow | undefined =>
    BrowserWindow.fromWebContents(event.sender) ?? undefined
  ipcMain.handle(WINDOW_CONTROLS_CHANNEL.minimize, (event) => {
    fromEvent(event)?.minimize()
  })
  ipcMain.handle(WINDOW_CONTROLS_CHANNEL.toggleMaximize, (event) => {
    const window = fromEvent(event)
    if (!window) return false
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
    return window.isMaximized()
  })
  ipcMain.handle(WINDOW_CONTROLS_CHANNEL.close, (event) => {
    fromEvent(event)?.close()
  })
  ipcMain.handle(
    WINDOW_CONTROLS_CHANNEL.isMaximized,
    (event) => fromEvent(event)?.isMaximized() ?? false,
  )
}

/** 第二实例启动时聚焦已有窗口（M5-01）；还没有窗口时什么也不做。 */
export function focusPrimaryWindow(): void {
  const window = BrowserWindow.getAllWindows()[0]
  if (!window) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

/** 通知点击时聚焦已有窗口；macOS 关闭全部窗口后仍可能无窗体，需新建。 */
function focusOrCreateWindow(): BrowserWindow | undefined {
  let window = BrowserWindow.getAllWindows()[0]
  if (window === undefined) window = createWindow()
  if (window === undefined) return undefined
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
  return window
}

/**
 * 聚焦或新建窗口后再打开会话。新建窗口时渲染进程尚未连接网关，需等
 * `did-finish-load` 再发 `activity.open`，否则点击通知无效果。
 */
function openActivitySessionWhenReady(open: () => void): void {
  const window = focusOrCreateWindow()
  if (window === undefined) return
  if (window.webContents.isLoading()) {
    window.webContents.once('did-finish-load', open)
  } else {
    open()
  }
}

function createWindow(): BrowserWindow | undefined {
  if (!quitGuard.canCreateWindow()) return undefined
  const theme = resolveChromeTheme(settings.get().theme, nativeTheme.shouldUseDarkColors)
  const restored = restoreWindowState(
    windowState.get(),
    screen.getAllDisplays().map((display) => display.workArea),
  )
  const window = new BrowserWindow({
    width: restored.width,
    height: restored.height,
    ...(restored.x !== undefined && restored.y !== undefined
      ? { x: restored.x, y: restored.y }
      : {}),
    show: false,
    ...windowChromeOptions(process.platform, theme),
    webPreferences: secureWebPreferences(join(import.meta.dirname, '../preload/index.cjs')),
  })
  window.webContents.setZoomLevel(restored.zoomLevel)
  if (restored.maximized) window.maximize()

  const rememberWindowState = () => {
    if (window.isDestroyed()) return
    const bounds = window.getNormalBounds()
    windowState.update({
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      maximized: window.isMaximized(),
      zoomLevel: window.webContents.getZoomLevel(),
    })
  }
  window.on('resize', rememberWindowState)
  window.on('move', rememberWindowState)
  window.on('close', () => {
    rememberWindowState()
    windowState.flush()
  })

  // 缩放：⌘+ / ⌘- / ⌘0（Windows/Linux 用 Ctrl），随窗口状态一起记住。
  window.webContents.on('before-input-event', (event, input) => {
    const action = zoomActionFor(input, process.platform)
    if (action === undefined) return
    event.preventDefault()
    window.webContents.setZoomLevel(nextZoomLevel(window.webContents.getZoomLevel(), action))
    rememberWindowState()
  })

  // Windows / Linux 上关闭窗口等于退出：有运行中的会话时先确认，避免误关中断回复。
  let closeConfirmed = false
  let closePromptOpen = false
  window.on('close', (event) => {
    if (closeConfirmed) return
    let running: number
    try {
      running = activity.list().counts.running
    } catch (error) {
      reportError(error)
      return
    }
    if (!shouldConfirmClose(process.platform, running)) return
    event.preventDefault()
    if (closePromptOpen) return
    closePromptOpen = true
    const english = settings.get().locale === 'en-US'
    void dialog
      .showMessageBox(window, {
        type: 'warning',
        title: app.getName(),
        message: english
          ? `${running} chat${running === 1 ? ' is' : 's are'} still running.`
          : `还有 ${running} 个会话正在运行。`,
        detail: english
          ? 'Closing now stops the current replies. The conversation is kept and can be continued next time.'
          : '现在关闭会中断正在进行的回复；对话内容会保留，下次可以继续。',
        buttons: [english ? 'Cancel' : '取消', english ? 'Close anyway' : '仍然关闭'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      .then(({ response }) => {
        closePromptOpen = false
        if (response !== 1 || window.isDestroyed()) return
        closeConfirmed = true
        window.close()
      })
      .catch((error) => {
        closePromptOpen = false
        reportError(error)
      })
  })

  const connection = gateway.connect(
    createRendererChannel({
      ipcMain,
      contents: window.webContents,
      policy: navigationPolicy,
      onRejected: (reason, url) => reportError(new Error(`IPC rejected (${reason}): ${url}`)),
    }),
  )
  window.once('closed', () => connection.close())
  window.on('maximize', () => {
    rememberWindowState()
    window.webContents.send(WINDOW_CONTROLS_CHANNEL.maximizedChanged, true)
  })
  window.on('unmaximize', () => {
    rememberWindowState()
    window.webContents.send(WINDOW_CONTROLS_CHANNEL.maximizedChanged, false)
  })
  window.once('ready-to-show', () => window.show())
  if (devServerUrl) void window.loadURL(devServerUrl)
  else void window.loadFile(rendererFile)
  return window
}

/**
 * 开发期计时：等界面写出 `data-cairn-ready`（新对话页可输入），记下真正可交互的时间。
 * 只在开启启动计时时轮询，生产构建完全不执行。
 */
async function markRendererReady(window: BrowserWindow): Promise<void> {
  if (!isTracing()) return
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline && !window.isDestroyed()) {
    const ready = (await window.webContents
      .executeJavaScript("document.documentElement.dataset.cairnReady ?? ''")
      .catch(() => '')) as string
    if (ready !== '') {
      mark(`renderer_ready=${ready}ms`)
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// 退出前停止所有宿主（各自收到 host.shutdown），再关闭数据库
let servicesClosed = false
/** 一旦开始退出就不再建窗口，见 `quit-guard.ts`。 */
const quitGuard = createQuitGuard()
app.on('before-quit', (event) => {
  quitGuard.begin()
  if (servicesClosed) return
  event.preventDefault()
  servicesClosed = true
  titles.stop()
  briefs.stop()
  compaction.stop()
  goals?.stop()
  activityNotifier.close()
  artifacts.dispose()
  gateway.close()
  autoFix.stop()
  schedule.stop()
  updates.stop()
  void mcp.close()
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS))
  void Promise.race([Promise.all([sessions.shutdown(), commandService.shutdown()]), timeout])
    .catch(reportError)
    .finally(() => {
      storage.close()
      app.quit()
    })
})

/** 冒烟检查（`CAIRN_SMOKE=1`）的 Electron 部分，流程见 `smoke.ts`。 */
function startSmoke(window: BrowserWindow): void {
  const { webContents } = window
  void runSmokeChecks({
    waitForLoad: () =>
      webContents.isLoading()
        ? new Promise((resolve) => webContents.once('did-finish-load', () => resolve()))
        : Promise.resolve(),
    probeRenderer: async () =>
      (await webContents.executeJavaScript(RENDERER_PROBE_SCRIPT)) as RendererProbe,
    runTurn: () =>
      new Promise((resolve, reject) => {
        // 冒烟的工作区由主进程自己选定（不是渲染层传入），登记为可信路径（P1-2）。
        const projectPath = app.getPath('userData')
        recordPickedPath(projectPath)
        const { sessionId } = sessions.create({ projectPath })
        const off = events.subscribe((id, batch) => {
          if (id !== sessionId) return
          for (const event of batch) {
            if (event.type === 'turn.completed') {
              off()
              resolve()
            } else if (event.type === 'turn.failed' || event.type === 'session.crashed') {
              off()
              reject(new Error(`${event.type}: ${JSON.stringify(event.payload)}`))
            }
          }
        })
        sessions.prompt({ sessionId, content: [{ type: 'text', text: 'smoke' }] })
      }),
    checkCredentials: smokeCredentials,
    // ADR-0051：各平台均可保存；无系统加密时走本机文件回退
    credentialsRequired: true,
    checkSearch: () =>
      checkBundledSearch(ripgrepPath, join(app.getPath('userData'), 'smoke-workspace')),
    checkNative: smokeNativeProcessTree,
    checkSkills: async () => {
      const names = skills
        .list({})
        .skills.filter((skill) => skill.source === 'builtin')
        .map((skill) => skill.name)
      if (!names.includes(BUILTIN_SMOKE_SKILL)) {
        throw new Error(`built-in skill ${BUILTIN_SMOKE_SKILL} not found`)
      }
      return names
    },
    expectedText: 'Cairn',
    userData: app.getPath('userData'),
    report: (line) => process.stdout.write(`${line}\n`),
    exit: (code) => app.exit(code),
  })
}

/** 验证 koffi 原生模块与 Job Object 在打包后仍可加载（M5-02）。 */
async function smokeNativeProcessTree(): Promise<string> {
  if (process.platform !== 'win32') return 'unsupported'
  const { kernel32, layout } = await loadKernel32()
  const job = createJobObject(kernel32, layout)
  if (!job) throw new Error('koffi loaded but the Job Object could not be created')
  job.close()
  return 'job-object'
}

/** 保存、解析并删除一个测试 Key（冒烟检查；ADR-0051 含系统加密与本机文件回退）。 */
async function smokeCredentials(): Promise<CredentialCheck> {
  const ref = 'smoke-test'
  const secret = `smoke-secret-${process.pid}`
  await credentials.set(ref, secret)
  const resolved = await credentials.resolve(ref)
  const onDisk = readFileSync(paths.credentials, 'utf8')
  await credentials.delete(ref)
  if (resolved?.apiKey !== secret) throw new Error('credential store returned a different key')
  if (onDisk.includes(secret)) throw new Error('credential store wrote the key in plain text')
  return 'stored'
}

mark('services_ready')

void app.whenReady().then(() => {
  mark('when_ready')
  void teamSync.syncOfficial()
  void agentSync.syncOfficial()
  restrictPermissions(session.defaultSession)
  if (shouldInstallApplicationMenu()) {
    Menu.setApplicationMenu(Menu.buildFromTemplate(macApplicationMenu()))
  }
  followThemeSetting()
  registerWindowControls()
  const window = createWindow()
  if (!window) return
  mark('window_created')
  window.webContents.once('did-finish-load', () => {
    mark('did_finish_load')
    void markRendererReady(window)
  })
  window.once('ready-to-show', () => {
    mark('window_shown')
    // 清扫只和首屏抢磁盘，不参与首屏；窗口显示后再做。
    setTimeout(() => void workspaces.sweep().catch(reportError), 0)
  })
  /**
   * 恢复上次未结束的运行。放在窗口创建之后：`loadURL` 已异步启动渲染进程，重放与首屏加载
   * 在不同进程并行；本调用仍在同一 tick 完成，早于任何 IPC 处理，因此会话列表不会短暂显示 running。
   */
  try {
    sessions.recoverInterrupted()
  } catch (error) {
    reportError(error)
  }
  // 恢复之后再订阅并扫描：启动扫描把仍 active 的目标暂停为 restart，不自动续跑。
  void goals?.start().catch(reportError)
  mark('recovery_done')
  void mcp.initialize()
  updates.start()
  autoFix.start()
  schedule.start()
  powerMonitor.on('resume', () => schedule.wake())
  if (isSmokeRun(process.env)) startSmoke(window)
  app.on('activate', () => {
    if (quitGuard.shouldCreateOnActivate(BrowserWindow.getAllWindows().length)) createWindow()
  })
})
