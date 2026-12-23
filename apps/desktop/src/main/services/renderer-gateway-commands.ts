export const DEFAULT_FRAME_MS = 33

/** 网关的服务命令接口（M11-06 从 renderer-gateway.ts 拆出）。 */
import type { z } from 'zod'
import {
  RpcError,
  EventTypes,
  type CommandOutputPush,
  type EventEnvelope,
  type MainForRenderer,
  type RendererForMain,
  type RpcEndpoint,
  type UpdateStatus,
} from '@cairn/protocol'
import type { McpCommands } from './mcp-service.js'
import type { AgentCommands } from './agent-service.js'
import type { TeamCommands } from './team-service.js'
import type { SessionMessageService } from './session-message-service.js'
import type { Handler, Requests, SessionCommands } from './renderer-gateway-session-commands.js'

/** 由改动服务实现的改动命令（M1-08b）。 */
export interface ChangeCommands {
  readonly list: Handler<'changes.list'>
  readonly revert: Handler<'changes.revert'>
  readonly revertHunk: Handler<'changes.revertHunk'>
  readonly content: Handler<'changes.content'>
}

/** 由检查点服务实现的检查点命令（M1-12c）。 */
export interface CheckpointCommands {
  readonly list: Handler<'checkpoint.list'>
  readonly preview: Handler<'checkpoint.preview'>
  readonly restore: Handler<'checkpoint.restore'>
}

/** 由改动集服务实现的审阅与合并命令（M4-09）。 */
export interface ChangeSetCommands {
  readonly create?: Handler<'changeset.create'>
  readonly list: Handler<'changeset.list'>
  readonly get: Handler<'changeset.get'>
  readonly apply: Handler<'changeset.apply'>
  readonly reject: Handler<'changeset.reject'>
  readonly resolveConflict: Handler<'changeset.resolveConflict'>
}

type ChangeSetRequests = Pick<
  Requests,
  | 'changeset.create'
  | 'changeset.list'
  | 'changeset.get'
  | 'changeset.apply'
  | 'changeset.reject'
  | 'changeset.resolveConflict'
>

export function registerChangeSetHandlers(
  endpoint: {
    handle: <M extends keyof ChangeSetRequests>(method: M, handler: Handler<M>) => void
  },
  changeSets: ChangeSetCommands,
): void {
  endpoint.handle('changeset.create', (params) => {
    if (!changeSets.create) throw new RpcError('run.unsupported')
    return changeSets.create(params)
  })
  endpoint.handle('changeset.list', (params) => changeSets.list(params))
  endpoint.handle('changeset.get', (params) => changeSets.get(params))
  endpoint.handle('changeset.apply', (params) => changeSets.apply(params))
  endpoint.handle('changeset.reject', (params) => changeSets.reject(params))
  endpoint.handle('changeset.resolveConflict', (params) => changeSets.resolveConflict(params))
}

/** 由审批服务实现的审批命令（M1-11b）。 */
export interface ApprovalCommands {
  readonly pending: Handler<'approval.pending'>
  readonly resolve: Handler<'approval.resolve'>
  /** 未决审批有变化时调用（推送 `approval.changed`）；返回取消函数。 */
  readonly subscribe: (listener: (sessionId: string) => void) => () => void
}

/** 由提问服务实现的提问命令（`ask_user`）。 */
export interface QuestionCommands {
  readonly pending: Handler<'question.pending'>
  readonly resolve: Handler<'question.resolve'>
  /** 未决提问有变化时调用（推送 `question.changed`）；返回取消函数。 */
  readonly subscribe: (listener: (sessionId: string) => void) => () => void
}

/** 记忆（M7-03 / M7-04，M10-01 扩展）：确认或忽略提议，管理条目、创建与钉选。 */
export interface MemoryCommands {
  readonly respond: Handler<'memory.respond'>
  readonly list: Handler<'memory.list'>
  readonly update: Handler<'memory.update'>
  readonly create: Handler<'memory.create'>
  readonly pin: Handler<'memory.pin'>
  readonly remove: Handler<'memory.delete'>
  readonly embeddingStatus?: Handler<'memory.embeddingStatus'>
  readonly testEmbedding?: Handler<'memory.testEmbedding'>
}

/** 运行检查器（M4-04）。 */
export interface InspectCommands {
  readonly inspect: Handler<'run.inspect'>
}

/** 跨会话消息（ADR-0067）：发送、列出收件箱/发件箱与已读。 */
export interface MessageCommands {
  readonly send: SessionMessageService['send']
  readonly list: SessionMessageService['list']
  readonly markRead: SessionMessageService['markRead']
}

export function registerMessageHandlers(
  endpoint: Pick<RpcEndpoint<typeof MainForRenderer, typeof RendererForMain>, 'handle'>,
  messages: MessageCommands,
  sessionMisc: Pick<SessionCommands, 'setAutoHandleInbox'>,
): void {
  endpoint.handle('session.message.send', (params) => messages.send(params))
  endpoint.handle('session.message.list', (params) => messages.list(params))
  endpoint.handle(EventTypes.SESSION_MESSAGE_READ, (params) => messages.markRead(params))
  endpoint.handle('session.setAutoHandleInbox', (params) => sessionMisc.setAutoHandleInbox(params))
}

export interface GithubCommands {
  readonly status: Handler<'github.status'>
  readonly prCurrent: Handler<'github.pr.current'>
  readonly prDraft: Handler<'github.pr.draft'>
  readonly prCreate: Handler<'github.pr.create'>
  readonly getItem: Handler<'github.item.get'>
}

export function registerGithubHandlers(
  endpoint: Pick<RpcEndpoint<typeof MainForRenderer, typeof RendererForMain>, 'handle'>,
  github: GithubCommands | undefined,
): void {
  const unavailable = (): never => {
    throw new RpcError('github.gh_unavailable')
  }
  endpoint.handle('github.status', (params) => (github ? github.status(params) : unavailable()))
  endpoint.handle('github.pr.current', (params) =>
    github ? github.prCurrent(params) : unavailable(),
  )
  endpoint.handle('github.pr.draft', (params) => (github ? github.prDraft(params) : unavailable()))
  endpoint.handle('github.pr.create', (params) =>
    github ? github.prCreate(params) : unavailable(),
  )
  endpoint.handle('github.item.get', (params) => (github ? github.getItem(params) : unavailable()))
}

/** 活动中心（M4-06）：跨会话快照与就地审批。 */
export interface ActivityCommands {
  readonly list: Handler<'activity.list'>
  readonly resolve: Handler<'activity.resolve'>
  readonly subscribe: (listener: () => void) => () => void
}

export interface CommandCommands {
  readonly list: Handler<'command.list'>
  readonly output: Handler<'command.output'>
  readonly stop: Handler<'command.stop'>
  readonly subscribe: (listener: (commandId: string) => void) => () => void
  /** 输出推送（M11-03）：可选，便于只关心生命周期通知的测试替身。 */
  readonly subscribeOutput?: (listener: (event: CommandOutputPush) => void) => () => void
}

/** 由供应商服务实现的连接测试与模型列表（M2-10）。 */
export interface ProviderCommands {
  readonly test: Handler<'provider.test'>
  readonly models: Handler<'provider.models'>
  /** 供应商图标（ADR-0050）。 */
  readonly resolveIcon: Handler<'providerIcon.resolve'>
}

/** 用户 Hooks 设置与管理（M13 Hooks 设置页）。 */
export interface HookCommands {
  readonly list: Handler<'hooks.list'>
  readonly setEnabled: Handler<'hooks.setEnabled'>
  readonly revealFile: Handler<'hooks.revealFile'>
}

/** 由权限服务实现的规则管理（M2-11）。增删之后由调用方通知运行中的宿主。 */
export interface PermissionCommands {
  readonly list: Handler<'permissions.list'>
  readonly add: Handler<'permissions.add'>
  readonly delete: Handler<'permissions.delete'>
  readonly test?: Handler<'permissions.test'>
}

/** 命令沙箱状态（M5-05）：设置页显示当前配置与能力探测。 */
export interface SandboxCommands {
  readonly status: Handler<'sandbox.status'>
}

/** 自动更新（M5-06）：状态、检查、下载、安装、取消与状态推送。 */
export interface UpdateCommands {
  readonly status: Handler<'update.status'>
  readonly check: Handler<'update.check'>
  readonly download: Handler<'update.download'>
  readonly install: Handler<'update.install'>
  readonly cancel: Handler<'update.cancel'>
  readonly subscribe: (listener: (status: UpdateStatus) => void) => () => void
}

/** 由设置服务实现的设置命令。 */
export interface SettingsCommands {
  readonly get: () => z.input<Requests['settings.get']['result']>
  readonly update: (
    patch: z.output<Requests['settings.update']['params']>,
  ) => z.input<Requests['settings.update']['result']>
  /** 可选的 shell（M2-09）。 */
  readonly shell: Handler<'settings.shell'>
}

/** 每个会话的补发/推送游标（M11-06 从 renderer-gateway.ts 拆出）。 */
export interface Subscription {
  /** 已发给界面（或已排队）的最大 seq。 */
  cursor: number
  /** 订阅响应发出前不推送。 */
  acked: boolean
  queue: EventEnvelope[]
}

export function registerAppHandlers(
  endpoint: {
    handle<M extends keyof Requests>(
      method: M,
      handler: (
        params: z.output<Requests[M]['params']>,
      ) => z.input<Requests[M]['result']> | Promise<z.input<Requests[M]['result']>>,
    ): void
  },
  deps: {
    readonly appInfo: {
      readonly info: () => z.input<Requests['app.info']['result']>
      readonly licenses: () => z.input<Requests['app.licenses']['result']>
    }
    readonly diagnostics: {
      readonly exportDiagnostics: (
        p: z.output<Requests['app.exportDiagnostics']['params']>,
      ) => Promise<z.input<Requests['app.exportDiagnostics']['result']>>
      readonly revealDiagnostics: () =>
        | z.input<Requests['app.revealDiagnostics']['result']>
        | Promise<z.input<Requests['app.revealDiagnostics']['result']>>
    }
    readonly onFallbackAction?: ((action: 'retry' | 'openLogs' | 'openData') => void) | undefined
    readonly getSafeMode?: (() => z.input<Requests['app.safeMode']['result']>) | undefined
    readonly onExitSafeMode?: (() => void) | undefined
  },
): void {
  endpoint.handle('app.info', () => deps.appInfo.info())
  endpoint.handle('app.licenses', () => deps.appInfo.licenses())
  endpoint.handle('app.exportDiagnostics', (p) => deps.diagnostics.exportDiagnostics(p))
  endpoint.handle('app.revealDiagnostics', () => deps.diagnostics.revealDiagnostics())
  endpoint.handle('app.fallbackAction', (p) => {
    deps.onFallbackAction?.(p.action)
    return {}
  })
  endpoint.handle(
    'app.safeMode',
    () => deps.getSafeMode?.() ?? { enabled: false, recentCrashCount: 0, disabledServices: [] },
  )
  endpoint.handle('app.exitSafeMode', () => {
    deps.onExitSafeMode?.()
    return {}
  })
}

export function registerMcpHandlers(
  endpoint: Pick<RpcEndpoint<typeof MainForRenderer, typeof RendererForMain>, 'handle'>,
  mcp: McpCommands,
): void {
  endpoint.handle('mcp.list', (params) => mcp.list(params))
  endpoint.handle('mcp.get', (params) => mcp.get(params))
  endpoint.handle('mcp.add', (params) => mcp.add(params))
  endpoint.handle('mcp.update', (params) => mcp.update(params))
  endpoint.handle('mcp.remove', (params) => mcp.remove(params))
  endpoint.handle('mcp.reconnect', (params) => mcp.reconnect(params))
  endpoint.handle('mcp.setEnabled', (params) => mcp.setEnabled(params))
  endpoint.handle('mcp.tools', (params) => mcp.tools(params))
  endpoint.handle('mcp.setTool', (params) => mcp.setTool(params))
  endpoint.handle('mcp.logs', (params) => mcp.logs(params))
}

export interface WorktreeLifecycleCommands {
  readonly getStatus: (
    params: z.output<Requests['worktree.script.status']['params']>,
  ) => z.input<Requests['worktree.script.status']['result']>
  readonly trust: (
    params: z.output<Requests['worktree.script.trust']['params']>,
  ) => z.input<Requests['worktree.script.trust']['result']>
  readonly revoke: (
    params: z.output<Requests['worktree.script.revoke']['params']>,
  ) => z.input<Requests['worktree.script.revoke']['result']>
  readonly retry: (
    sessionId: string,
  ) => Promise<z.input<Requests['worktree.script.retry']['result']>>
}

export function registerWorktreeHandlers(
  endpoint: Pick<RpcEndpoint<typeof MainForRenderer, typeof RendererForMain>, 'handle'>,
  worktreeLifecycle?: WorktreeLifecycleCommands,
): void {
  const requireService = () => {
    if (!worktreeLifecycle) throw new RpcError('worktree.unavailable')
    return worktreeLifecycle
  }
  endpoint.handle('worktree.script.status', (params) => requireService().getStatus(params))
  endpoint.handle('worktree.script.trust', (params) => requireService().trust(params))
  endpoint.handle('worktree.script.revoke', (params) => requireService().revoke(params))
  endpoint.handle('worktree.script.retry', (params) => requireService().retry(params.sessionId))
}

export interface PluginBundleCommands {
  readonly list: (
    params: z.output<Requests['plugins.list']['params']>,
  ) => z.input<Requests['plugins.list']['result']>
  readonly install: (
    params: z.output<Requests['plugins.install']['params']>,
  ) => z.input<Requests['plugins.install']['result']>
  readonly setEnabled: (
    params: z.output<Requests['plugins.setEnabled']['params']>,
  ) => z.input<Requests['plugins.setEnabled']['result']>
  readonly trust: (
    params: z.output<Requests['plugins.trust']['params']>,
  ) => z.input<Requests['plugins.trust']['result']>
  readonly revokeTrust: (
    params: z.output<Requests['plugins.revokeTrust']['params']>,
  ) => z.input<Requests['plugins.revokeTrust']['result']>
  readonly remove: (
    params: z.output<Requests['plugins.remove']['params']>,
  ) => z.input<Requests['plugins.remove']['result']>
  readonly getCatalogUrl: () => z.input<Requests['plugins.getCatalogUrl']['result']>
  readonly setCatalogUrl: (
    params: z.output<Requests['plugins.setCatalogUrl']['params']>,
  ) => z.input<Requests['plugins.setCatalogUrl']['result']>
  readonly fetchCatalog: (
    params: z.output<Requests['plugins.fetchCatalog']['params']>,
  ) => Promise<z.input<Requests['plugins.fetchCatalog']['result']>>
  readonly installCatalogEntry: (
    params: z.output<Requests['plugins.installCatalogEntry']['params']>,
  ) => Promise<z.input<Requests['plugins.installCatalogEntry']['result']>>
}

export function registerPluginHandlers(
  endpoint: Pick<RpcEndpoint<typeof MainForRenderer, typeof RendererForMain>, 'handle'>,
  pluginBundles?: PluginBundleCommands,
  onPluginsChanged?: () => void | Promise<void>,
): void {
  const requireService = () => {
    if (!pluginBundles) throw new RpcError('plugins.unavailable')
    return pluginBundles
  }
  const afterChange = async <T>(work: () => T | Promise<T>): Promise<T> => {
    const result = await work()
    await onPluginsChanged?.()
    return result
  }
  endpoint.handle('plugins.list', (params) => requireService().list(params))
  endpoint.handle('plugins.install', (params) =>
    afterChange(() => requireService().install(params)),
  )
  endpoint.handle('plugins.setEnabled', (params) =>
    afterChange(() => requireService().setEnabled(params)),
  )
  endpoint.handle('plugins.trust', (params) => afterChange(() => requireService().trust(params)))
  endpoint.handle('plugins.revokeTrust', (params) =>
    afterChange(() => requireService().revokeTrust(params)),
  )
  endpoint.handle('plugins.remove', (params) => afterChange(() => requireService().remove(params)))
  endpoint.handle('plugins.getCatalogUrl', () => requireService().getCatalogUrl())
  endpoint.handle('plugins.setCatalogUrl', (params) => requireService().setCatalogUrl(params))
  endpoint.handle('plugins.fetchCatalog', (params) => requireService().fetchCatalog(params))
  endpoint.handle('plugins.installCatalogEntry', (params) =>
    afterChange(() => requireService().installCatalogEntry(params)),
  )
}

export function registerAgentTeamHandlers(
  endpoint: Pick<RpcEndpoint<typeof MainForRenderer, typeof RendererForMain>, 'handle'>,
  agents: AgentCommands,
  teams: TeamCommands,
): void {
  endpoint.handle('agent.list', (params) => agents.list(params))
  endpoint.handle('agent.get', (params) => agents.get(params))
  endpoint.handle('agent.saveDraft', (params) => agents.saveDraft(params))
  endpoint.handle('agent.publish', (params) => agents.publish(params))
  endpoint.handle('agent.duplicate', (params) => agents.duplicate(params))
  endpoint.handle('agent.archive', (params) => agents.archive(params))
  endpoint.handle('agent.unarchive', (params) => agents.unarchive(params))
  endpoint.handle('agent.delete', (params) => agents.delete(params))
  endpoint.handle('agent.versions', (params) => agents.versions(params))
  endpoint.handle('agent.diff', (params) => agents.diff(params))
  endpoint.handle('agent.export', (params) => agents.export(params))
  endpoint.handle('agent.import', (params) => agents.import(params))
  endpoint.handle('agent.effectiveConfig', (params) => agents.effectiveConfig(params))
  endpoint.handle('team.list', (params) => teams.list(params))
  endpoint.handle('team.get', (params) => teams.get(params))
  endpoint.handle('team.versions', (params) => teams.versions(params))
  endpoint.handle('team.saveDraft', (params) => teams.saveDraft(params))
  endpoint.handle('team.publish', (params) => teams.publish(params))
  endpoint.handle('team.archive', (params) => teams.archive(params))
  endpoint.handle('team.unarchive', (params) => teams.unarchive(params))
  endpoint.handle('team.export', (params) => teams.export(params))
}

export interface ChannelCommands {
  readonly list: () => z.input<Requests['channels.list']['result']>
  readonly upsert: (
    params: z.output<Requests['channels.upsert']['params']>,
  ) => z.input<Requests['channels.upsert']['result']>
  readonly remove: (channelId: string) => z.input<Requests['channels.remove']['result']>
  readonly test: (channelId: string) => Promise<z.input<Requests['channels.test']['result']>>
  readonly remoteStatus?: () => z.input<Requests['channels.remoteStatus']['result']>
  readonly setRemotePaused?: (
    paused: boolean,
  ) => z.input<Requests['channels.setRemotePaused']['result']>
}

export function registerChannelHandlers(
  endpoint: Pick<RpcEndpoint<typeof MainForRenderer, typeof RendererForMain>, 'handle'>,
  channels?: ChannelCommands,
): void {
  const requireService = () => {
    if (!channels) throw new RpcError('channels.unavailable')
    return channels
  }
  endpoint.handle('channels.list', () => requireService().list())
  endpoint.handle('channels.upsert', (params) => requireService().upsert(params))
  endpoint.handle('channels.remove', (params) => requireService().remove(params.channelId))
  endpoint.handle('channels.test', (params) => requireService().test(params.channelId))
  endpoint.handle('channels.remoteStatus', () => {
    const svc = requireService()
    return svc.remoteStatus ? svc.remoteStatus() : { paused: false, activeTokens: 0 }
  })
  endpoint.handle('channels.setRemotePaused', (params) => {
    const svc = requireService()
    return svc.setRemotePaused
      ? svc.setRemotePaused(params.paused)
      : { paused: params.paused, activeTokens: 0 }
  })
}

export type Timer = ReturnType<typeof setTimeout>
