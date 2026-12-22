/**
 * 渲染进程 IPC 网关装配（从 `startup.ts` 拆出）。
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- 启动接线的依赖种类多，类型在 startup.ts 处已确定 */
import { join } from 'node:path'
import { nativeTheme } from 'electron'
import { createPromptSuggestionService } from './services/prompt-suggestion-service.js'
import { createSideQuestionService } from './services/side-question-service.js'
import { createRendererGateway } from './services/renderer-gateway.js'
import type { SessionManager } from './services/session-manager-types.js'
import { createAppInfoCommands } from './services/app-info-service.js'
import { readLicenseNotices } from './services/licenses-service.js'
import { createMentionService, ripgrepFileLister } from './services/mention-service.js'
import { createCredentialCommands } from './services/credential-store.js'
import { createGithubService } from './services/github-service.js'
import { createShellInfo } from './services/shell-info.js'
import { createSlashCommandService } from './services/slash-command-service.js'
import { createWorkspaceTrustService } from './services/workspace-trust-service.js'
import { createWorktreeLifecycleService } from './services/worktree-lifecycle-service.js'
import { createSessionForkService } from './services/session-fork-service.js'
import { createApprovalClassifierService } from './services/approval-classifier-service.js'
import { createPluginBundleService } from './services/plugin-bundle-service.js'
import { createChannelService } from './services/channel-service.js'
import { createRemoteApprovalBroker } from './services/remote-approval-broker.js'
import { sendTelegramNotification } from './services/telegram-channel.js'
import { sendSlackNotification } from './services/slack-channel.js'
import { sendFeishuNotification } from './services/feishu-channel.js'
import { applyWindowChrome, nativeThemeSource } from './window-chrome-main.js'

export interface StartupGatewayDeps {
  readonly [key: string]: any
}

export function createStartupGateway(deps: StartupGatewayDeps) {
  const {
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
    worktreeWiring,
    files,
    gitLog,
    hookSettings,
    hub,
    inspect,
    mcp,
    mcpStatusListeners,
    memories,
    messages,
    permissions,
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
  } = deps
  const slashCommands = createSlashCommandService({ storage })
  const workspaceTrust = createWorkspaceTrustService({
    storage,
    safeMode: () => Boolean(deps['getSafeMode']?.()?.enabled),
  })
  const gatewayRef: { current: ReturnType<typeof createRendererGateway> | undefined } = {
    current: undefined,
  }
  const worktreeLifecycle = createWorktreeLifecycleService({
    storage,
    isSafeMode: () => Boolean(deps['getSafeMode']?.()?.enabled),
    isProjectTrusted: (projectId) => workspaceTrust.isTrusted({ projectId }),
    shellPreference: () => settings.shell?.() ?? 'auto',
    onStateChange: (state) => gatewayRef.current?.worktreeLifecycleChanged(state),
    onError: reportError,
  })
  worktreeWiring?.setLifecycle?.(worktreeLifecycle)
  const sessionFork = createSessionForkService({
    storage,
    ...(worktreeWiring?.createIsolatedWorkspace
      ? { createIsolatedWorkspace: worktreeWiring.createIsolatedWorkspace }
      : {}),
  })
  const approvalClassifier = createApprovalClassifierService({
    settings,
    credentials,
    events,
    sessionModel: (sessionId) => storage.sessions.get(sessionId)?.model,
    isSafeMode: () => Boolean(deps['getSafeMode']?.()?.enabled),
    isUnattended: (sessionId) => storage.sessions.get(sessionId)?.kind === 'scheduled',
  })
  approvals?.setClassifier?.(approvalClassifier)
  const pluginBundles = createPluginBundleService({
    storage,
    isSafeMode: () => Boolean(deps['getSafeMode']?.()?.enabled),
  })
  const channels = createChannelService({
    storage,
    credentials,
    isSafeMode: () => Boolean(deps['getSafeMode']?.()?.enabled),
    adapters: {
      telegram: ({ channel, secret, payload }) =>
        sendTelegramNotification({ channel, botToken: secret, payload }),
      slack: ({ channel, secret, payload }) =>
        sendSlackNotification({ channel, botToken: secret, payload }),
      feishu: ({ channel, secret, payload }) =>
        sendFeishuNotification({ channel, accessToken: secret, payload }),
    },
  })
  const remoteBroker = createRemoteApprovalBroker({
    storage,
    approvals,
    isSafeMode: () => Boolean(deps['getSafeMode']?.()?.enabled),
    onAbortRun: (sessionId) => sessions.abort({ sessionId }),
    onPauseGoal: (sessionId) => sessions.pauseGoal({ sessionId }),
  })

  const githubService = createGithubService({ storage, settings, credentials })
  // 输入框提示建议：由界面在轮次结束后按需请求；网关关闭时停止。
  const promptSuggestions = createPromptSuggestionService({
    events,
    settings,
    credentials,
    onError: reportError,
  })
  const sideQuestions = createSideQuestionService({
    events,
    settings,
    credentials,
    sessionModel: (sessionId) => storage.sessions.get(sessionId)?.model,
    onError: reportError,
  })
  const gateway = createRendererGateway({
    appInfo: createAppInfoCommands(
      () => appInfo,
      // 构建脚本把第三方声明写到 out/ 根目录，与 out/main 同级；在 asar 内也能直接读取。
      () => readLicenseNotices(join(import.meta.dirname, '..', 'THIRD_PARTY_NOTICES.txt')),
    ),
    events,
    ensureSessionWorkspace: worktreeWiring?.ensureSessionWorkspace,
    worktreeLifecycle,
    pluginBundles,
    channels: {
      list: () => channels.list(),
      upsert: (params) => channels.upsert(params),
      remove: (channelId) => channels.remove(channelId),
      test: (channelId) => channels.test(channelId),
      remoteStatus: () => remoteBroker.status(),
      setRemotePaused: (paused) => remoteBroker.setPaused(paused),
    },
    sessionFork,
    promptSuggestions,
    sideQuestions,
    viewSnapshots: storage.sessionViewSnapshots,
    diagnostics,
    onFallbackAction: deps['onFallbackAction'],
    getSafeMode: deps['getSafeMode'],
    onExitSafeMode: deps['onExitSafeMode'],
    commands: {
      ...sessions,
      create: (params: Parameters<SessionManager['createIsolated']>[0]) =>
        params.worktree ? sessions.createIsolated(params) : sessions.create(params),
    },
    projects,
    workspaceTrust,
    hooks: deps.hooks,
    hookSettings,
    gitLog,
    github: githubService,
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
          applyWindowChrome(() => settings.get().theme)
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
    },
    credentials: createCredentialCommands(credentials),
    providers: {
      test: (params) => providerService.test(params),
      models: (params) => providerService.models(params),
      resolveIcon: (params) => providerIcons.resolve(params),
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
      test: (params) => permissions.testRule(params),
    },
    changes,
    checkpoints,
    hub,
    changeSets: {
      ...changeSets,
      create: ({ sessionId }: { sessionId: string }) =>
        changeSets.create({ sessionId, runId: sessionId }),
    },
    approvals,
    questions,
    memories,
    messages,
    activity,
    backgroundCommands: commandService,
    terminals: terminalService,
    skills,
    slashCommands,
    mcp,
    agents,
    teams,
    sandbox: { status: () => sandbox.diagnostics() },
    update: {
      status: () => updates.status(),
      check: (params) => updates.check({ force: params.force === true }),
      download: () => updates.download(),
      install: () => updates.install(),
      cancel: () => updates.cancel(),
      subscribe: (listener) => updates.subscribe(listener),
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

  gatewayRef.current = gateway
  return gateway
}
