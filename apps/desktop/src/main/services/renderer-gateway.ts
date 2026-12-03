/**
 * IPC 网关（M0-13b，ADR-0009，架构 §7.3、§15.2、§22）：主进程面向界面的 `MainForRenderer` 端点。
 *
 * - **请求校验**：参数与结果都由 `createEndpoint` 按协议校验；会话命令交给注入的 `SessionCommands`
 *   （会话管理器，M0-13c/d），设置交给 `SettingsCommands`（设置服务，M0-15d），凭据交给
 *   `CredentialCommands`（凭据存储，M1-03b；没有读出明文的接口），改动记录交给 `ChangeCommands`
 *   （改动服务，M1-08b），审批交给 `ApprovalCommands`（审批服务，M1-11b）。IPC 发送方的校验见 `renderer-transport.ts`。
 * - **补发与实时衔接**：`session.subscribe(afterSeq)` 同步读取数据库中 `afterSeq` 之后的持久化事件并
 *   记下游标；之后到达的事件只转发 seq 大于游标的部分。读取与登记之间没有异步间隙，因此无重复、
 *   无遗漏。订阅响应发出之前到达的实时事件先缓存，响应发出后再推送，保证界面先拿到补发的事件。
 * - **按帧推送**：持久化事件立即推送（连同之前缓存的增量）；增量事件缓存到下一帧（默认约 30 次/秒），
 *   相邻且属于同一消息的增量合并为一条。
 *
 * 不依赖 Electron：每个窗口用一个 `RpcChannel` 调用 `connect`。
 */
import {
  createEndpoint,
  isPersistedEvent,
  MainForRenderer,
  type McpStatusEvent,
  RendererForMain,
  type UpdateStatus,
  type EventEnvelope,
  type RpcChannel,
  type ResolvedMention,
  RpcError,
  type SkillCatalogEntry,
  type ContentPart,
} from '@cairn/protocol'
import type { z } from 'zod'
import type { CredentialCommands } from './credential-store.js'
import type { SessionEventService } from './event-service.js'
import type { ScheduleService } from './schedule-service.js'
import type { ProjectCommands } from './project-service.js'
import type { FileCommands } from './file-service.js'
import type { ArtifactCommands } from './artifact-service.js'
import { GitLogErrorCode, type GitLogCommands } from './git-log-service.js'
import type { MentionCommands } from './mention-service.js'
import type { AttachmentService } from './attachment-service.js'
import type { SkillCommands } from './skill-service.js'
import type { McpCommands } from './mcp-service.js'
import type { HubCommands } from './hub-service.js'
import type { AgentCommands } from './agent-service.js'
import type { AutoFixCommands } from './auto-fix-service.js'
import type { TeamCommands } from './team-service.js'
import type { AppInfoCommands } from './app-info-service.js'
import { expandPromptAgents, expandPromptSkills } from './prompt-context.js'

type Requests = (typeof MainForRenderer)['requests']
type Handler<M extends keyof Requests> = (
  params: z.output<Requests[M]['params']>,
) => z.input<Requests[M]['result']> | Promise<z.input<Requests[M]['result']>>

/** 由会话管理器实现的会话命令。 */
export interface SessionCommands {
  readonly create: Handler<'session.create'>
  readonly list: Handler<'session.list'>
  /** 引用已在网关里展开（ADR-0037）：`mentions` 是能读到的那些，`context` 只给模型看。 */
  readonly prompt: (
    params: Omit<z.output<Requests['session.prompt']['params']>, 'mentions'> & {
      mentions?: ResolvedMention[] | undefined
      context?: string | undefined
    },
  ) => z.input<Requests['session.prompt']['result']>
  /** 编辑重发：引用已在网关里展开，与 `prompt` 相同。 */
  readonly editMessage: (
    params: Omit<z.output<Requests['session.editMessage']['params']>, 'mentions'> & {
      mentions?: ResolvedMention[] | undefined
      context?: string | undefined
    },
  ) => z.input<Requests['session.editMessage']['result']>
  readonly regenerate: Handler<'session.regenerate'>
  readonly deleteTurn: Handler<'session.deleteTurn'>
  readonly abort: Handler<'session.abort'>
  readonly rename: Handler<'session.rename'>
  readonly setPinned: Handler<'session.setPinned'>
  readonly transcript: Handler<'session.transcript'>
  readonly exportTranscript: Handler<'session.exportTranscript'>
  /** ⌘K 的全文模式：在消息正文里搜索。 */
  readonly searchText: Handler<'session.searchText'>
  readonly archive: Handler<'session.archive'>
  readonly unarchive: Handler<'session.unarchive'>
  /** 彻底删除已归档的会话（不可恢复）。 */
  readonly delete: Handler<'session.delete'>
  readonly setModel: Handler<'session.setModel'>
  readonly setThinkingLevel: Handler<'session.setThinkingLevel'>
  readonly setAgent: Handler<'session.setAgent'>
  /** 在会话里选用团队模板，或传 null 改回普通 Agent（M7-09）。 */
  readonly setTeam: Handler<'session.setTeam'>
  /** 当前 Agent 允许委派的目标（M4-02）：`@Agent` 候选与发送时展开共用。 */
  readonly delegationTargets: Handler<'agent.delegationTargets'>
  readonly compact: Handler<'session.compact'>
  readonly updateBrief: Handler<'session.brief.update'>
  readonly approvePlan: Handler<'plan.approve'>
  readonly replan: Handler<'plan.replan'>
  readonly abandonPlan: Handler<'plan.abandon'>
  /** 目标模式（ADR-0047）。 */
  readonly setGoal: Handler<'goal.set'>
  readonly pauseGoal: Handler<'goal.pause'>
  readonly resumeGoal: Handler<'goal.resume'>
  readonly clearGoal: Handler<'goal.clear'>
  readonly updateGoalCondition: Handler<'goal.updateCondition'>
}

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
  readonly list: Handler<'changeset.list'>
  readonly get: Handler<'changeset.get'>
  readonly apply: Handler<'changeset.apply'>
  readonly reject: Handler<'changeset.reject'>
  readonly resolveConflict: Handler<'changeset.resolveConflict'>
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

/** 记忆（M7-03 / M7-04）：确认或忽略提议，以及在设置页与会话面板里管理条目。 */
export interface MemoryCommands {
  readonly respond: Handler<'memory.respond'>
  readonly list: Handler<'memory.list'>
  readonly update: Handler<'memory.update'>
  readonly remove: Handler<'memory.delete'>
}

/** 运行检查器（M4-04）。 */
export interface InspectCommands {
  readonly inspect: Handler<'run.inspect'>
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
}

/** Agent 模板插件（ADR-0057）。 */
export interface AgentPluginCommands {
  readonly listPlugins: Handler<'agentPlugin.list'>
  readonly pickPlugin: Handler<'agentPlugin.pick'>
  readonly installPlugin: Handler<'agentPlugin.install'>
  readonly removePlugin: Handler<'agentPlugin.remove'>
  readonly listCatalog: Handler<'agentCatalog.list'>
  readonly previewCatalog: Handler<'agentCatalog.preview'>
  readonly installCatalog: Handler<'agentCatalog.install'>
  readonly syncCatalog: Handler<'agentCatalog.sync'>
}

/** 团队模板插件（ADR-0056）。 */
export interface TeamPluginCommands {
  readonly listPlugins: Handler<'teamPlugin.list'>
  readonly pickPlugin: Handler<'teamPlugin.pick'>
  readonly installPlugin: Handler<'teamPlugin.install'>
  readonly removePlugin: Handler<'teamPlugin.remove'>
  readonly listCatalog: Handler<'teamCatalog.list'>
  readonly previewCatalog: Handler<'teamCatalog.preview'>
  readonly installCatalog: Handler<'teamCatalog.install'>
  readonly syncCatalog: Handler<'teamCatalog.sync'>
}

/** 由供应商服务实现的连接测试与模型列表（M2-10）。 */
export interface ProviderCommands {
  readonly test: Handler<'provider.test'>
  readonly models: Handler<'provider.models'>
  /** 供应商插件（ADR-0050）。 */
  readonly listPlugins: Handler<'providerPlugin.list'>
  readonly pickPlugin: Handler<'providerPlugin.pick'>
  readonly installPlugin: Handler<'providerPlugin.install'>
  readonly removePlugin: Handler<'providerPlugin.remove'>
  /** 官方插件目录与供应商图标（ADR-0050）。 */
  readonly listCatalog: Handler<'providerCatalog.list'>
  readonly previewCatalog: Handler<'providerCatalog.preview'>
  readonly installCatalog: Handler<'providerCatalog.install'>
  readonly resolveIcon: Handler<'providerIcon.resolve'>
}

/** 主题插件与官方主题目录。 */
export interface ThemeCommands {
  readonly listPlugins: Handler<'themePlugin.list'>
  readonly pickPlugin: Handler<'themePlugin.pick'>
  readonly installPlugin: Handler<'themePlugin.install'>
  readonly removePlugin: Handler<'themePlugin.remove'>
  readonly listCatalog: Handler<'themeCatalog.list'>
  readonly previewCatalog: Handler<'themeCatalog.preview'>
  readonly installCatalog: Handler<'themeCatalog.install'>
}

/** 由权限服务实现的规则管理（M2-11）。增删之后由调用方通知运行中的宿主。 */
export interface PermissionCommands {
  readonly list: Handler<'permissions.list'>
  readonly add: Handler<'permissions.add'>
  readonly delete: Handler<'permissions.delete'>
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
  /** 可选的外部终端（ADR-0058）。 */
  readonly terminal: Handler<'settings.terminal'>
}

export const DEFAULT_FRAME_MS = 33

export interface RendererGatewayOptions {
  /** 应用版本与构建信息（M5-01）。 */
  readonly appInfo: AppInfoCommands
  readonly events: Pick<SessionEventService, 'readAfter' | 'subscribe'>
  readonly commands: SessionCommands
  /** 项目（M1-16a）：列表与用系统对话框打开。 */
  readonly projects: ProjectCommands
  /** 只读 Git 提交图与单提交文件 Diff（ADR-0060）。省略时报 `git_log.unavailable`。 */
  readonly gitLog?: GitLogCommands | undefined
  /**
   * 提交作者头像（ADR-0060）：按 Gravatar 哈希下载并以 `data:` 返回（CSP 不允许远程图片）。
   * 省略时 `gitAvatar.resolve` 返回空结果。
   */
  readonly resolveGitAvatar?: ((hash: string) => Promise<{ dataUrl?: string }>) | undefined
  /** 文件树：列出、新建、重命名、删除与在系统文件管理器中定位。 */
  readonly files: FileCommands
  /** 输入框的 `@` 引用（ADR-0037）：候选搜索与发送时展开。省略时 `fs.search` 返回空。 */
  readonly mentions?: MentionCommands | undefined
  /** 图片附件（ADR-0052）：保存粘贴的截图与读取缩略图。省略时相关请求报 `attachment.unavailable`。 */
  readonly attachments?: AttachmentService | undefined
  /** 会话产物（ADR-0059）：列出、读取、重命名、删除、定位与另存到项目。 */
  readonly artifacts?:
    | (ArtifactCommands & { subscribe?: (listener: (sessionId: string) => void) => () => void })
    | undefined
  readonly settings: SettingsCommands
  /** 凭据命令（M1-03b）：界面只能写入、删除与查询是否已配置。 */
  readonly credentials: CredentialCommands
  /** 供应商（M2-10）：测试连接与拉取模型列表。 */
  readonly providers: ProviderCommands
  /** 主题插件与官方主题目录。 */
  readonly themes?: ThemeCommands | undefined
  /** 权限规则（M2-11）：列出、手动添加与删除。 */
  readonly permissions: PermissionCommands
  /** 改动记录（M1-08b）：列出与整文件撤销。 */
  readonly changes: ChangeCommands
  /** 检查点（M1-12c）：列出、预览与恢复。 */
  readonly checkpoints: CheckpointCommands
  /** 改动集（M4-09）：列出、读取、合并、拒绝与冲突处理。 */
  readonly changeSets: ChangeSetCommands
  /** 审批（M1-11b）：读取未决审批与作出决定。 */
  readonly approvals: ApprovalCommands
  /** 用户提问（`ask_user`）：读取未决提问与回答。 */
  readonly questions: QuestionCommands
  /** 记忆提议（M7-03）：确认或忽略 Agent 提议的记忆。 */
  readonly memories: MemoryCommands
  /**
   * 技能（M3-07）：列表、安装、卸载与启用；选择来源（M3-08）。
   * `catalog` 供 `/技能名` 展开这一轮的正文，可由实现省略（省略时技能指令不生效）。
   */
  readonly skills: SkillCommands & {
    readonly catalog?: ((sessionId: string) => readonly SkillCatalogEntry[]) | undefined
  }
  /** 资源市场目录（M5）：ClawHub 技能与 MCP Registry。 */
  readonly hub: HubCommands
  /** MCP 服务（M3-09）：配置、连接、工具与日志。 */
  readonly mcp: McpCommands
  /** Agent 定义（M3-11）：草稿、发布、版本、导入导出与生效配置。 */
  readonly agents: AgentCommands
  /** 团队模板（M7-09）：草稿、发布与在会话中选用。 */
  readonly teams: TeamCommands
  /** Agent 模板插件与官方目录（ADR-0057）。 */
  readonly agentPlugins: AgentPluginCommands
  /** 团队模板插件与官方目录（ADR-0056）。 */
  readonly teamPlugins: TeamPluginCommands
  /** 命令沙箱（M5-05）：当前配置与能力探测。 */
  readonly sandbox: SandboxCommands
  /** 自动更新（M5-06）。 */
  readonly update: UpdateCommands
  /** 自动修复监视（M8-02）：监视列表、暂停与状态推送。 */
  readonly autofix: AutoFixCommands & {
    readonly subscribe: (listener: () => void) => () => void
  }
  /** 定时任务（ADR-0053）：任务管理、计划预览与状态推送。 */
  readonly schedule: Pick<
    ScheduleService,
    'list' | 'create' | 'update' | 'remove' | 'setEnabled' | 'runNow' | 'preview'
  > & {
    readonly subscribe: (listener: () => void) => () => void
  }
  /** 运行检查器（M4-04）：运行树、上下文快照与生效设置。 */
  readonly inspect: InspectCommands
  /** 活动中心（M4-06）：跨会话快照与就地审批。 */
  readonly activity: ActivityCommands
  /** 后台命令（M4-14）：列表、输出与停止。 */
  readonly backgroundCommands: CommandCommands
  /** MCP 状态变化的订阅（M3-09）。 */
  readonly mcpStatus: (listener: (event: z.output<typeof McpStatusEvent>) => void) => () => void
  /** 增量事件的推送间隔，默认 33 ms（约 30 次/秒）。 */
  readonly frameMs?: number
  readonly onProtocolError?: (error: RpcError, message: unknown) => void
}

export interface RendererConnection {
  /** 与界面握手完成。 */
  readonly ready: Promise<void>
  /** 当前订阅的会话。 */
  subscriptions(): string[]
  /** 窗口关闭时调用：取消全部订阅并关闭端点。 */
  close(): void
}

export interface RendererGateway {
  connect(channel: RpcChannel): RendererConnection
  /** 点击系统通知后让所有窗口打开对应会话（M4-06）。 */
  openActivitySession(sessionId: string): void
  /** 关闭所有连接并停止接收事件。 */
  close(): void
}

/** 合并相邻、属于同一消息（或同一工具输出流）的增量事件，seq 与时间取最后一条。 */
export function coalesceDeltas(events: readonly EventEnvelope[]): EventEnvelope[] {
  const out: EventEnvelope[] = []
  for (const event of events) {
    const prev = out.at(-1)
    if (prev && canMerge(prev, event)) {
      out[out.length - 1] = {
        ...event,
        payload: { ...event.payload, text: prev.payload.text + (event as TextDelta).payload.text },
      } as EventEnvelope
    } else {
      out.push(event)
    }
  }
  return out
}

type TextDelta = EventEnvelope<
  | 'message.assistant.delta'
  | 'message.reasoning.delta'
  | 'tool.output.delta'
  | 'command.output.delta'
>

function canMerge(prev: EventEnvelope, next: EventEnvelope): prev is TextDelta {
  if (prev.type !== next.type || prev.runId !== next.runId) return false
  if (prev.type === 'message.assistant.delta' || prev.type === 'message.reasoning.delta') {
    return prev.payload.messageId === (next as typeof prev).payload.messageId
  }
  if (prev.type === 'tool.output.delta') {
    const n = next as typeof prev
    return (
      prev.payload.toolCallId === n.payload.toolCallId && prev.payload.stream === n.payload.stream
    )
  }
  if (prev.type === 'command.output.delta') {
    const n = next as typeof prev
    return (
      prev.payload.commandId === n.payload.commandId && prev.payload.stream === n.payload.stream
    )
  }
  return false
}

interface Subscription {
  /** 已发给界面（或已排队）的最大 seq。 */
  cursor: number
  /** 订阅响应发出前不推送。 */
  acked: boolean
  queue: EventEnvelope[]
}

type Timer = ReturnType<typeof setTimeout>

export function createRendererGateway(options: RendererGatewayOptions): RendererGateway {
  const { appInfo, events, commands, projects, files, settings, credentials, providers } = options
  const { changes, checkpoints, approvals, questions, memories, permissions, skills, mcp } = options
  const { hub, mentions, attachments } = options
  const { agents, teams, agentPlugins, teamPlugins, activity, changeSets, themes } = options
  const { sandbox } = options
  const { update, autofix, schedule } = options
  const backgroundCommands = options.backgroundCommands
  const frameMs = options.frameMs ?? DEFAULT_FRAME_MS
  const connections = new Set<{
    deliver: (sessionId: string, events: readonly EventEnvelope[]) => void
    approvalsChanged: (sessionId: string) => void
    questionsChanged: (sessionId: string) => void
    activityChanged: () => void
    commandChanged: (commandId: string) => void
    openActivitySession: (sessionId: string) => void
    mcpStatus: (event: z.output<typeof McpStatusEvent>) => void
    updateStatus: (status: UpdateStatus) => void
    autoFixChanged: () => void
    scheduleChanged: () => void
    artifactChanged: (sessionId: string) => void
    close: () => void
  }>()

  const unsubscribeEvents = events.subscribe((sessionId, batch) => {
    for (const connection of connections) connection.deliver(sessionId, batch)
  })
  const unsubscribeApprovals = approvals.subscribe((sessionId) => {
    for (const connection of connections) connection.approvalsChanged(sessionId)
  })
  const unsubscribeQuestions = questions.subscribe((sessionId) => {
    for (const connection of connections) connection.questionsChanged(sessionId)
  })
  const unsubscribeActivity = activity.subscribe(() => {
    for (const connection of connections) connection.activityChanged()
  })
  const unsubscribeMcp = options.mcpStatus((event) => {
    for (const connection of connections) connection.mcpStatus(event)
  })
  const unsubscribeCommands = backgroundCommands.subscribe((commandId) => {
    for (const connection of connections) connection.commandChanged(commandId)
  })
  const unsubscribeUpdate = update.subscribe((status) => {
    for (const connection of connections) connection.updateStatus(status)
  })
  const unsubscribeAutoFix = autofix.subscribe(() => {
    for (const connection of connections) connection.autoFixChanged()
  })
  const unsubscribeSchedule = schedule.subscribe(() => {
    for (const connection of connections) connection.scheduleChanged()
  })
  const unsubscribeArtifacts =
    options.artifacts?.subscribe?.((sessionId) => {
      for (const connection of connections) connection.artifactChanged(sessionId)
    }) ?? (() => undefined)

  return {
    connect(channel) {
      const endpoint = createEndpoint(channel, {
        local: MainForRenderer,
        remote: RendererForMain,
        ...(options.onProtocolError ? { onProtocolError: options.onProtocolError } : {}),
      })
      const subs = new Map<string, Subscription>()
      const timers = new Set<Timer>()
      let frame: Timer | undefined
      let closed = false

      const later = (fn: () => void, ms: number): Timer => {
        const timer = setTimeout(() => {
          timers.delete(timer)
          fn()
        }, ms)
        timers.add(timer)
        return timer
      }

      const flush = () => {
        if (frame !== undefined) {
          clearTimeout(frame)
          timers.delete(frame)
          frame = undefined
        }
        for (const [sessionId, sub] of subs) {
          if (!sub.acked || sub.queue.length === 0) continue
          const batch = coalesceDeltas(sub.queue)
          sub.queue = []
          endpoint.emit('session.events', { sessionId, events: batch })
        }
      }

      const scheduleFrame = () => {
        if (frame === undefined) frame = later(flush, frameMs)
      }

      endpoint.handle('app.info', () => appInfo.info())
      endpoint.handle('app.licenses', () => appInfo.licenses())
      endpoint.handle('session.create', (params) => commands.create(params))
      endpoint.handle('session.list', (params) => commands.list(params))
      endpoint.handle('project.list', () => projects.list())
      endpoint.handle('project.open', () => projects.open())
      endpoint.handle('project.gitInfo', (params) => projects.gitInfo(params))
      endpoint.handle('project.gitCheckout', (params) => projects.gitCheckout(params))
      endpoint.handle('project.gitCreateBranch', (params) => projects.gitCreateBranch(params))
      endpoint.handle('project.gitPull', (params) => projects.gitPull(params))
      endpoint.handle('project.gitPush', (params) => projects.gitPush(params))
      endpoint.handle('project.pickDirectory', () => projects.pickDirectory())
      endpoint.handle('project.clone', (params) => projects.clone(params))
      endpoint.handle('project.update', (params) => projects.update(params))
      endpoint.handle('project.remove', (params) => projects.remove(params))
      const requireGitLog = () => {
        if (!options.gitLog) throw new RpcError(GitLogErrorCode.Unavailable)
        return options.gitLog
      }
      endpoint.handle('project.gitLog', (params) => requireGitLog().log(params))
      endpoint.handle('project.gitCommitDetail', (params) => requireGitLog().commitDetail(params))
      endpoint.handle('project.gitFileDiff', (params) => requireGitLog().fileDiff(params))
      endpoint.handle('gitAvatar.resolve', async (params) =>
        options.resolveGitAvatar ? options.resolveGitAvatar(params.hash) : {},
      )
      endpoint.handle('fs.list', (params) => files.list(params))
      endpoint.handle('fs.read', (params) => files.read(params))
      endpoint.handle('fs.create', (params) => files.create(params))
      endpoint.handle('fs.rename', (params) => files.rename(params))
      endpoint.handle('fs.delete', (params) => files.delete(params))
      endpoint.handle('fs.reveal', (params) => files.reveal(params))
      endpoint.handle('fs.openTerminal', (params) => files.openTerminal(params))
      endpoint.handle('fs.search', async (params) =>
        mentions ? mentions.search(params) : { entries: [], truncated: false },
      )
      endpoint.handle('fs.exists', (params) => files.exists(params))
      endpoint.handle('attachment.save', (params) => {
        if (!attachments) throw new RpcError('attachment.unavailable')
        return attachments.save(params)
      })
      endpoint.handle('attachment.read', (params) => {
        if (!attachments) throw new RpcError('attachment.unavailable')
        return attachments.read(params)
      })
      const requireArtifacts = () => {
        if (!options.artifacts) throw new RpcError('artifact.unavailable')
        return options.artifacts
      }
      endpoint.handle('artifact.list', (params) => requireArtifacts().list(params))
      endpoint.handle('artifact.read', (params) => requireArtifacts().read(params))
      endpoint.handle('artifact.rename', (params) => requireArtifacts().rename(params))
      endpoint.handle('artifact.delete', (params) => requireArtifacts().delete(params))
      endpoint.handle('artifact.reveal', (params) => requireArtifacts().reveal(params))
      endpoint.handle('artifact.openExternal', (params) => requireArtifacts().openExternal(params))
      endpoint.handle('artifact.saveToProject', (params) =>
        requireArtifacts().saveToProject(params),
      )
      /**
       * 展开一次输入里的引用（ADR-0037）：`@` 文件、`/技能名` 与 `@Agent名`。
       * 附件（ADR-0052）的文字也在这里抽取，和引用一样只给模型看、随消息落库。
       * 普通发送与编辑重发共用，保证两条路径给模型的上下文一致。
       */
      async function expandPromptInput(
        sessionId: string,
        requested: Pick<
          z.output<Requests['session.prompt']['params']>,
          'mentions' | 'skills' | 'agents'
        >,
        content: readonly ContentPart[] = [],
      ) {
        const contexts: string[] = []
        let resolvedMentions: ResolvedMention[] | undefined
        if (requested.mentions && requested.mentions.length > 0 && mentions) {
          const expanded = await mentions.expand({ sessionId, mentions: requested.mentions })
          resolvedMentions = expanded.mentions
          if (expanded.context !== undefined) contexts.push(expanded.context)
        }

        const skillExpansion =
          requested.skills === undefined || requested.skills.length === 0
            ? { skills: [], context: undefined }
            : expandPromptSkills(skills.catalog?.(sessionId) ?? [], requested.skills)
        if (skillExpansion.context !== undefined) contexts.push(skillExpansion.context)

        // 只能点名当前 Agent 的委派白名单里的目标：名单外的名字照旧只是文字，
        // 不再让模型去调用一个会被拒绝的 delegate。
        const agentExpansion = expandPromptAgents(
          requested.agents === undefined || requested.agents.length === 0
            ? []
            : agents.list({}).agents,
          requested.agents ?? [],
          requested.agents === undefined || requested.agents.length === 0
            ? undefined
            : await commands.delegationTargets({ sessionId }),
        )
        if (agentExpansion.context !== undefined) contexts.push(agentExpansion.context)

        // 文件附件（ADR-0052）：发送时抽取文字，作为这一轮输入的快照落库。
        const files = content.filter((part) => part.type === 'file')
        if (attachments !== undefined && files.length > 0) {
          const attachmentContext = await attachments.expand(files)
          if (attachmentContext !== undefined) contexts.push(attachmentContext)
        }

        return {
          ...(resolvedMentions !== undefined && resolvedMentions.length > 0
            ? { mentions: resolvedMentions }
            : {}),
          ...(skillExpansion.skills.length > 0 ? { skills: skillExpansion.skills } : {}),
          ...(agentExpansion.agents.length > 0 ? { agents: agentExpansion.agents } : {}),
          ...(contexts.length > 0 ? { context: contexts.join('\n\n') } : {}),
        }
      }

      endpoint.handle(
        'session.prompt',
        async ({
          mentions: requested,
          skills: requestedSkills,
          agents: requestedAgents,
          ...params
        }) =>
          commands.prompt({
            ...params,
            ...(await expandPromptInput(
              params.sessionId,
              {
                mentions: requested,
                skills: requestedSkills,
                agents: requestedAgents,
              },
              params.content,
            )),
          }),
      )
      endpoint.handle(
        'session.editMessage',
        async ({
          mentions: requested,
          skills: requestedSkills,
          agents: requestedAgents,
          ...params
        }) =>
          commands.editMessage({
            ...params,
            ...(await expandPromptInput(
              params.sessionId,
              {
                mentions: requested,
                skills: requestedSkills,
                agents: requestedAgents,
              },
              params.content,
            )),
          }),
      )
      endpoint.handle('session.regenerate', (params) => commands.regenerate(params))
      endpoint.handle('session.deleteTurn', (params) => commands.deleteTurn(params))
      endpoint.handle('plan.approve', (params) => commands.approvePlan(params))
      endpoint.handle('plan.replan', (params) => commands.replan(params))
      endpoint.handle('plan.abandon', (params) => commands.abandonPlan(params))
      endpoint.handle('goal.set', (params) => commands.setGoal(params))
      endpoint.handle('goal.pause', (params) => commands.pauseGoal(params))
      endpoint.handle('goal.resume', (params) => commands.resumeGoal(params))
      endpoint.handle('goal.clear', (params) => commands.clearGoal(params))
      endpoint.handle('goal.updateCondition', (params) => commands.updateGoalCondition(params))
      endpoint.handle('session.compact', (params) => commands.compact(params))
      endpoint.handle('session.brief.update', (params) => commands.updateBrief(params))
      endpoint.handle('session.abort', (params) => commands.abort(params))
      endpoint.handle('session.rename', (params) => commands.rename(params))
      endpoint.handle('session.setPinned', (params) => commands.setPinned(params))
      endpoint.handle('session.transcript', (params) => commands.transcript(params))
      endpoint.handle('session.exportTranscript', (params) => commands.exportTranscript(params))
      endpoint.handle('session.searchText', (params) => commands.searchText(params))
      endpoint.handle('session.archive', (params) => commands.archive(params))
      endpoint.handle('session.unarchive', (params) => commands.unarchive(params))
      endpoint.handle('session.delete', (params) => commands.delete(params))
      endpoint.handle('session.setModel', (params) => commands.setModel(params))
      endpoint.handle('session.setThinkingLevel', (params) => commands.setThinkingLevel(params))
      endpoint.handle('session.setAgent', (params) => commands.setAgent(params))
      endpoint.handle('session.setTeam', (params) => commands.setTeam(params))
      endpoint.handle('agent.delegationTargets', (params) => commands.delegationTargets(params))
      endpoint.handle('settings.get', () => settings.get())
      endpoint.handle('settings.update', (patch) => settings.update(patch))
      endpoint.handle('settings.shell', (params) => settings.shell(params))
      endpoint.handle('settings.terminal', (params) => settings.terminal(params))
      endpoint.handle('credentials.set', (params) => credentials.set(params))
      endpoint.handle('credentials.delete', (params) => credentials.delete(params))
      endpoint.handle('credentials.status', (params) => credentials.status(params))
      endpoint.handle('provider.test', (params) => providers.test(params))
      endpoint.handle('provider.models', (params) => providers.models(params))
      endpoint.handle('providerPlugin.list', (params) => providers.listPlugins(params))
      endpoint.handle('providerPlugin.pick', (params) => providers.pickPlugin(params))
      endpoint.handle('providerPlugin.install', (params) => providers.installPlugin(params))
      endpoint.handle('providerPlugin.remove', (params) => providers.removePlugin(params))
      endpoint.handle('providerCatalog.list', (params) => providers.listCatalog(params))
      endpoint.handle('providerCatalog.preview', (params) => providers.previewCatalog(params))
      endpoint.handle('providerCatalog.install', (params) => providers.installCatalog(params))
      endpoint.handle('providerIcon.resolve', (params) => providers.resolveIcon(params))
      if (themes) {
        endpoint.handle('themePlugin.list', (params) => themes.listPlugins(params))
        endpoint.handle('themePlugin.pick', (params) => themes.pickPlugin(params))
        endpoint.handle('themePlugin.install', (params) => themes.installPlugin(params))
        endpoint.handle('themePlugin.remove', (params) => themes.removePlugin(params))
        endpoint.handle('themeCatalog.list', (params) => themes.listCatalog(params))
        endpoint.handle('themeCatalog.preview', (params) => themes.previewCatalog(params))
        endpoint.handle('themeCatalog.install', (params) => themes.installCatalog(params))
      }
      endpoint.handle('permissions.list', (params) => permissions.list(params))
      endpoint.handle('permissions.add', (params) => permissions.add(params))
      endpoint.handle('permissions.delete', (params) => permissions.delete(params))
      endpoint.handle('changes.list', (params) => changes.list(params))
      endpoint.handle('changes.revert', (params) => changes.revert(params))
      endpoint.handle('changes.revertHunk', (params) => changes.revertHunk(params))
      endpoint.handle('changes.content', (params) => changes.content(params))
      endpoint.handle('checkpoint.list', (params) => checkpoints.list(params))
      endpoint.handle('checkpoint.preview', (params) => checkpoints.preview(params))
      endpoint.handle('checkpoint.restore', (params) => checkpoints.restore(params))
      endpoint.handle('changeset.list', (params) => changeSets.list(params))
      endpoint.handle('changeset.get', (params) => changeSets.get(params))
      endpoint.handle('changeset.apply', (params) => changeSets.apply(params))
      endpoint.handle('changeset.reject', (params) => changeSets.reject(params))
      endpoint.handle('changeset.resolveConflict', (params) => changeSets.resolveConflict(params))
      endpoint.handle('approval.pending', (params) => approvals.pending(params))
      endpoint.handle('approval.resolve', (params) => approvals.resolve(params))
      endpoint.handle('question.pending', (params) => questions.pending(params))
      endpoint.handle('question.resolve', (params) => questions.resolve(params))
      endpoint.handle('memory.respond', (params) => memories.respond(params))
      endpoint.handle('memory.list', (params) => memories.list(params))
      endpoint.handle('memory.update', (params) => memories.update(params))
      endpoint.handle('memory.delete', (params) => memories.remove(params))
      endpoint.handle('activity.list', (params) => activity.list(params))
      endpoint.handle('activity.resolve', (params) => activity.resolve(params))
      endpoint.handle('command.list', (params) => backgroundCommands.list(params))
      endpoint.handle('command.output', (params) => backgroundCommands.output(params))
      endpoint.handle('command.stop', (params) => backgroundCommands.stop(params))
      endpoint.handle('skill.list', (params) => skills.list(params))
      endpoint.handle('skill.get', (params) => skills.get(params))
      endpoint.handle('skill.pickSource', (params) => skills.pickSource(params))
      endpoint.handle('skill.install', (params) => skills.install(params))
      endpoint.handle('skill.installUrl', (params) => skills.installFromUrl(params))
      endpoint.handle('skill.uninstall', (params) => skills.uninstall(params))
      endpoint.handle('skill.setEnabled', (params) => skills.setEnabled(params))
      endpoint.handle('hub.skills', (params) => hub.skills(params))
      endpoint.handle('hub.mcp', (params) => hub.mcp(params))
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
      endpoint.handle('agentPlugin.list', (params) => agentPlugins.listPlugins(params))
      endpoint.handle('agentPlugin.pick', (params) => agentPlugins.pickPlugin(params))
      endpoint.handle('agentPlugin.install', (params) => agentPlugins.installPlugin(params))
      endpoint.handle('agentPlugin.remove', (params) => agentPlugins.removePlugin(params))
      endpoint.handle('agentCatalog.list', (params) => agentPlugins.listCatalog(params))
      endpoint.handle('agentCatalog.preview', (params) => agentPlugins.previewCatalog(params))
      endpoint.handle('agentCatalog.install', (params) => agentPlugins.installCatalog(params))
      endpoint.handle('agentCatalog.sync', (params) => agentPlugins.syncCatalog(params))
      endpoint.handle('team.list', (params) => teams.list(params))
      endpoint.handle('team.get', (params) => teams.get(params))
      endpoint.handle('team.versions', (params) => teams.versions(params))
      endpoint.handle('team.saveDraft', (params) => teams.saveDraft(params))
      endpoint.handle('team.publish', (params) => teams.publish(params))
      endpoint.handle('team.archive', (params) => teams.archive(params))
      endpoint.handle('team.unarchive', (params) => teams.unarchive(params))
      endpoint.handle('team.export', (params) => teams.export(params))
      endpoint.handle('teamPlugin.list', (params) => teamPlugins.listPlugins(params))
      endpoint.handle('teamPlugin.pick', (params) => teamPlugins.pickPlugin(params))
      endpoint.handle('teamPlugin.install', (params) => teamPlugins.installPlugin(params))
      endpoint.handle('teamPlugin.remove', (params) => teamPlugins.removePlugin(params))
      endpoint.handle('teamCatalog.list', (params) => teamPlugins.listCatalog(params))
      endpoint.handle('teamCatalog.preview', (params) => teamPlugins.previewCatalog(params))
      endpoint.handle('teamCatalog.install', (params) => teamPlugins.installCatalog(params))
      endpoint.handle('teamCatalog.sync', (params) => teamPlugins.syncCatalog(params))
      endpoint.handle('sandbox.status', (params) => sandbox.status(params))
      endpoint.handle('update.status', (params) => update.status(params))
      endpoint.handle('update.check', (params) => update.check(params))
      endpoint.handle('update.download', (params) => update.download(params))
      endpoint.handle('update.install', (params) => update.install(params))
      endpoint.handle('update.cancel', (params) => update.cancel(params))

      endpoint.handle('autofix.status', () => autofix.status())
      endpoint.handle('autofix.watch.add', (params) => autofix.addWatch(params))
      endpoint.handle('autofix.watch.update', (params) => autofix.updateWatch(params))
      endpoint.handle('autofix.watch.remove', (params) => autofix.removeWatch(params))
      endpoint.handle('autofix.pause', (params) => autofix.setPaused(params))

      endpoint.handle('schedule.list', () => ({ tasks: schedule.list() }))
      endpoint.handle('schedule.create', (params) => schedule.create(params))
      endpoint.handle('schedule.update', (params) => schedule.update(params))
      endpoint.handle('schedule.remove', (params) => schedule.remove(params.taskId))
      endpoint.handle('schedule.setEnabled', (params) =>
        schedule.setEnabled(params.taskId, params.enabled),
      )
      endpoint.handle('schedule.runNow', (params) => schedule.runNow(params.taskId))
      endpoint.handle('schedule.preview', (params) => schedule.preview(params.spec))

      endpoint.handle('session.subscribe', ({ sessionId, afterSeq }) => {
        // 读取与登记在同一个同步步骤中完成，期间不会有新事件发布
        const backfill = events.readAfter(sessionId, afterSeq)
        const cursor = backfill.at(-1)?.seq ?? afterSeq
        const sub: Subscription = { cursor, acked: false, queue: [] }
        subs.set(sessionId, sub)
        // 响应在本轮微任务中发出；之后再放行缓存的实时事件
        later(() => {
          if (subs.get(sessionId) !== sub) return
          sub.acked = true
          flush()
        }, 0)
        return { events: backfill, lastSeq: cursor }
      })

      endpoint.handle('session.unsubscribe', ({ sessionId }) => {
        subs.delete(sessionId)
        return {}
      })

      endpoint.handle('run.inspect', (params) => options.inspect.inspect(params))

      const connection = {
        deliver(sessionId: string, batch: readonly EventEnvelope[]) {
          const sub = subs.get(sessionId)
          if (!sub) return
          let persisted = false
          for (const event of batch) {
            if (event.seq <= sub.cursor) continue
            sub.cursor = event.seq
            sub.queue.push(event)
            if (isPersistedEvent(event)) persisted = true
          }
          if (sub.queue.length === 0 || !sub.acked) return
          if (persisted) flush()
          else scheduleFrame()
        },
        approvalsChanged(sessionId: string) {
          // 先推送已排队的事件，界面看到的状态与审批一致
          if (!subs.has(sessionId)) return
          flush()
          endpoint.emit('approval.changed', { sessionId })
        },
        questionsChanged(sessionId: string) {
          if (!subs.has(sessionId)) return
          flush()
          endpoint.emit('question.changed', { sessionId })
        },
        activityChanged() {
          if (closed) return
          endpoint.emit('activity.changed', {})
        },
        commandChanged(commandId: string) {
          if (closed) return
          endpoint.emit('command.changed', { commandId })
        },
        openActivitySession(sessionId: string) {
          if (closed) return
          endpoint.emit('activity.open', { sessionId })
        },
        mcpStatus(event: z.output<typeof McpStatusEvent>) {
          if (closed) return
          endpoint.emit('mcp.status', event)
        },
        updateStatus(status: UpdateStatus) {
          if (closed) return
          endpoint.emit('update.status', status)
        },
        autoFixChanged() {
          if (closed) return
          endpoint.emit('autofix.changed', {})
        },
        scheduleChanged() {
          if (closed) return
          endpoint.emit('schedule.changed', {})
        },
        artifactChanged(sessionId: string) {
          if (closed || !subs.has(sessionId)) return
          endpoint.emit('artifact.changed', { sessionId })
        },
        close() {
          if (closed) return
          closed = true
          for (const timer of timers) clearTimeout(timer)
          timers.clear()
          subs.clear()
          endpoint.close()
          connections.delete(connection)
        },
      }
      connections.add(connection)

      return {
        ready: endpoint.ready,
        subscriptions: () => [...subs.keys()],
        close: connection.close,
      }
    },

    openActivitySession(sessionId) {
      for (const connection of connections) connection.openActivitySession(sessionId)
    },

    close() {
      unsubscribeEvents()
      unsubscribeApprovals()
      unsubscribeQuestions()
      unsubscribeActivity()
      unsubscribeMcp()
      unsubscribeCommands()
      unsubscribeUpdate()
      unsubscribeAutoFix()
      unsubscribeSchedule()
      unsubscribeArtifacts()
      for (const connection of [...connections]) connection.close()
    },
  }
}
