import { z } from 'zod'
import {
  AgentDefinitionRef,
  Id,
  ModelRef,
  PromptAgent,
  PromptMention,
  PromptSession,
  PromptSkill,
  Timestamp,
} from '../../common.js'
import { EventEnvelopeSchema } from '../../events.js'
import {
  MAX_PROMPT_AGENTS,
  MAX_PROMPT_MENTIONS,
  MAX_PROMPT_SESSIONS,
  MAX_PROMPT_SKILLS,
  SESSION_TITLE_MAX_LENGTH,
} from '../../limits.js'
import { PromptMode } from '../../plan.js'
import { ReasoningEffort } from '../../providers.js'
import { MAX_PROMPT_COMMANDS, PromptCommand } from '../../slash-commands.js'
import { SessionTeamBinding } from '../../teams.js'
import { PromptContent } from './prompt.js'

/** 会话在列表中显示的状态（由运行状态汇总得出）。 */
export const SessionStatus = z.enum([
  'idle',
  'running',
  'waiting_approval',
  'waiting_input',
  'failed',
  'interrupted',
  'crashed',
  'archived',
])
export type SessionStatus = z.infer<typeof SessionStatus>

/**
 * 会话需要用户手动操作的原因：等待审批、等待回答询问卡片、计划待批准执行。
 * 会话列表用它显示行尾标记；当前选中的会话不显示。
 */
export const SessionAttention = z.enum(['approval', 'question', 'plan'])
export type SessionAttention = z.infer<typeof SessionAttention>

/** 会话派生血缘（M15-05）：父会话删除后 `sessionId` 为空，仅保留序号与回退展示。 */
export const SessionForkLineage = z.object({
  sessionId: Id.optional(),
  title: z.string().optional(),
  seq: z.number().int().nonnegative(),
  turnId: z.string().optional(),
})
export type SessionForkLineage = z.infer<typeof SessionForkLineage>

export const SessionSummary = z.object({
  sessionId: Id,
  title: z.string(),
  projectPath: z.string(),
  status: SessionStatus,
  /** 需要用户手动操作的原因；没有时省略。 */
  attention: SessionAttention.optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  /** 会话使用的模型（M1-04a）；之前创建的会话没有，使用默认模型。 */
  model: ModelRef.optional(),
  /** 是否置顶（桌面手感）；省略表示未置顶。 */
  pinned: z.boolean().optional(),
  /** 当前绑定的团队模板（M7-09）；省略表示普通 Agent 会话。 */
  team: SessionTeamBinding.optional(),
  /** 会话种类；`scheduled` 表示定时任务发起的会话（ADR-0053）。 */
  kind: z.enum(['normal', 'trial', 'auto-fix', 'scheduled']).optional(),
  /** 是否运行在独立 worktree 中；省略表示直接在主项目目录运行。 */
  worktree: z.boolean().optional(),
  /** 空闲时自动处理跨会话请求（ADR-0067）；省略表示关闭。 */
  autoHandleInbox: z.boolean().optional(),
  /** 会话分支血缘（M15-05）；省略表示非派生会话。 */
  forkedFrom: SessionForkLineage.optional(),
})
export type SessionSummary = z.infer<typeof SessionSummary>

/** seq 从 1 开始；afterSeq 为 0 表示从头读取。 */
const Seq = z.number().int().nonnegative()

/**
 * 会话投影快照（ADR-0064）。
 *
 * - `payload`：优先使用，与存储中 `session_view_snapshots.payload` 一致，避免 IPC 结构克隆大树。
 * - `view`：保留给单测与旧路径；由 `@cairn/core` 在渲染层校验。
 */
export const SessionViewPayloadEncoding = z.enum(['gzip-base64'])
export type SessionViewPayloadEncoding = z.infer<typeof SessionViewPayloadEncoding>

export const SessionViewSnapshot = z.object({
  seq: Seq,
  version: z.number().int().positive(),
  view: z.unknown().optional(),
  payload: z.string().min(1).optional(),
  payloadEncoding: SessionViewPayloadEncoding.optional(),
})
export type SessionViewSnapshot = z.infer<typeof SessionViewSnapshot>

export const sessionCreateRequests = {
  'session.create': {
    /** `model` 省略时使用设置中的默认模型；给出时必须是已配置的模型。`worktree` 为 true 时在隔离 worktree 中创建。 */
    params: z.object({
      projectPath: z.string().min(1),
      title: z.string().optional(),
      model: ModelRef.optional(),
      worktree: z.boolean().optional(),
    }),
    result: z.object({ sessionId: Id }),
  },
}

export const sessionRequests = {
  'session.list': {
    params: z.object({ includeArchived: z.boolean().optional() }),
    result: z.object({ sessions: z.array(SessionSummary) }),
  },
  /**
   * 发送用户输入。`mode: 'plan'`（M3-05）时这一轮只读并提出计划；省略为正常执行。
   * `content` 是文字与粘贴的图片（`attachment.save` 保存后的 blob 引用）。
   * `mentions` 是输入框里的 `@` 引用（ADR-0037），主进程读取后作为上下文附在这一轮输入之后。
   * `skills` 是 `/技能名` 指定的技能，`agents` 是 `@Agent名` 要求委派的 Agent，`sessions` 是
   * `@会话名` 点名的同项目目标会话；同样由主进程校验后展开成只给模型看的上下文，展开成功的那些
   * 随 `message.user` 落库，供界面显示标记。
   */
  'session.prompt': {
    params: z.object({
      sessionId: Id,
      content: PromptContent,
      mode: PromptMode.optional(),
      mentions: z.array(PromptMention).max(MAX_PROMPT_MENTIONS).optional(),
      skills: z.array(PromptSkill).max(MAX_PROMPT_SKILLS).optional(),
      agents: z.array(PromptAgent).max(MAX_PROMPT_AGENTS).optional(),
      sessions: z.array(PromptSession).max(MAX_PROMPT_SESSIONS).optional(),
      /** 自定义 `/` 命令（M13-02）：主进程按项目 / 全局模板展开进 context，原始输入留在 content。 */
      commands: z.array(PromptCommand).max(MAX_PROMPT_COMMANDS).optional(),
      /**
       * 运行中发送方式：`interrupt` 先中止当前轮，再把这条输入作为新一轮发送；
       * 省略时运行中引导注入当前轮（steer），空闲时开始新一轮。
       */
      send: z.enum(['steer', 'interrupt']).optional(),
    }),
    result: z.object({ messageId: Id }),
  },
  /**
   * 编辑一条用户消息并重发（ADR-0046）：从这条消息开始回退对话（它之后的轮次一并丢弃），
   * 再用新的内容开始一轮。工作区文件不自动撤销。只能在该轮的会话空闲时调用。
   * `mentions` / `skills` / `agents` / `sessions` 与 `session.prompt` 相同，由主进程展开后附给模型。
   */
  'session.editMessage': {
    params: z.object({
      sessionId: Id,
      messageId: Id,
      content: PromptContent,
      mentions: z.array(PromptMention).max(MAX_PROMPT_MENTIONS).optional(),
      skills: z.array(PromptSkill).max(MAX_PROMPT_SKILLS).optional(),
      agents: z.array(PromptAgent).max(MAX_PROMPT_AGENTS).optional(),
      sessions: z.array(PromptSession).max(MAX_PROMPT_SESSIONS).optional(),
      commands: z.array(PromptCommand).max(MAX_PROMPT_COMMANDS).optional(),
    }),
    result: z.object({ messageId: Id }),
  },
  /**
   * 重新生成：回退到这一轮开始之前，再用用户原来的输入重新开始一轮（ADR-0046）。
   * `messageId` 是这一轮的任意一条消息（通常是最后一条助手回复）；之后的轮次一并丢弃。
   * 工作区文件不自动撤销，模型看到的历史与上次相同（含 `@` 引用展开的内容）。
   */
  'session.regenerate': {
    params: z.object({ sessionId: Id, messageId: Id }),
    result: z.object({ messageId: Id }),
  },
  /**
   * 删除这一轮对话：从这一轮的第一条用户消息开始回退，移除该轮的用户消息与助手回复，
   * 不自动恢复工作区文件，也不重新开始一轮（与编辑重发、重新生成不同）。
   */
  'session.deleteTurn': {
    params: z.object({ sessionId: Id, messageId: Id }),
    result: z.object({}),
  },
}

export const sessionMiscRequests = {
  /** 立刻压缩这个会话的上下文（M3-03）。不是一轮对话，不写用户消息。 */
  'session.compact': {
    params: z.object({ sessionId: Id }),
    result: z.object({ compacted: z.boolean() }),
  },
  /**
   * 用户编辑会话要点（M3-04），写入 `session.brief.updated`（`editedBy: user`）。
   * 与当前要点相同时不写事件。空字符串清空。不是一轮对话。
   */
  'session.brief.update': {
    params: z.object({ sessionId: Id, content: z.string().max(16_000) }),
    result: z.object({}),
  },
  /**
   * 输入框提示建议：用会话当前模型预测用户下一条可能输入的话（参考 Claude Code 的提示建议）。
   * 不写入对话记录；只按辅助补全记 `usage.reported`（`auxiliary: true`），不改上下文用量圆环。
   * `turnId` 是界面观察到刚结束的轮次，主进程只在该轮仍是最新完成轮次时生成；不合格或失败返回 null。
   * `requestId` 用于 `session.suggestPrompt.cancel` 取消尚未完成的请求。
   */
  'session.suggestPrompt': {
    params: z.object({ sessionId: Id, requestId: Id, turnId: Id }),
    result: z.object({ suggestion: z.string().min(1).max(200).nullable() }),
  },
  /** 取消尚未完成的提示建议请求（用户发送、开始新一轮、停止或切换会话时调用）。 */
  'session.suggestPrompt.cancel': {
    params: z.object({ requestId: Id }),
    result: z.object({}),
  },
  /**
   * 无污染旁路提问（M15-01 `/btw`）：基于当前会话只读快照用辅助模型回答一次性问题。
   * 不写入 `message.user` / `message.assistant.*`，只记 `usage.reported`（`auxiliary: true`），
   * 不改变上下文圆环，也不会中断正在进行的主运行。
   */
  'session.sideQuestion': {
    params: z.object({
      sessionId: Id,
      requestId: Id,
      question: z.string().trim().min(1).max(4_000),
    }),
    result: z.discriminatedUnion('status', [
      z.object({ status: z.literal('ok'), answer: z.string() }),
      z.object({ status: z.literal('cancelled') }),
      z.object({
        status: z.literal('error'),
        code: z.enum(['no_model', 'failed']),
        detail: z.string().optional(),
      }),
    ]),
  },
  /** 取消尚未完成的旁路提问请求（用户关闭弹层、按 Esc、切换会话或发起新提问时调用）。 */
  'session.sideQuestion.cancel': {
    params: z.object({ requestId: Id }),
    result: z.object({}),
  },
  'session.abort': {
    params: z.object({ sessionId: Id }),
    result: z.object({}),
  },
  /** 重命名会话（M2-02），写入 `session.renamed`。标题去掉首尾空白，可以为空（显示为“未命名会话”）。 */
  'session.rename': {
    params: z.object({ sessionId: Id, title: z.string().max(SESSION_TITLE_MAX_LENGTH) }),
    result: z.object({}),
  },
  /** 置顶 / 取消置顶会话（桌面手感）：只影响列表顺序，不改 `updatedAt`，也不写对话事件。 */
  'session.setPinned': {
    params: z.object({ sessionId: Id, pinned: z.boolean() }),
    result: z.object({}),
  },
  /**
   * 开启 / 关闭自动处理跨会话请求（ADR-0067）：开启后收到同项目的 `request` 消息且本会话空闲时，
   * 主进程把该消息标为已读并以无人值守方式自动发起一轮；关闭时只在下一轮注入上下文。
   */
  'session.setAutoHandleInbox': {
    params: z.object({ sessionId: Id, enabled: z.boolean() }),
    result: z.object({}),
  },
  /** 在消息正文里搜索（⌘K 的全文模式）：每个会话最多一条，带命中附近的片段。 */
  'session.searchText': {
    params: z.object({
      query: z.string().trim().min(1).max(200),
      includeArchived: z.boolean().optional(),
    }),
    result: z.object({
      hits: z.array(z.object({ sessionId: Id, snippet: z.string() })),
    }),
  },
  /** 会话导出为 Markdown（桌面手感）：返回正文，界面复制到剪贴板。 */
  'session.transcript': {
    params: z.object({ sessionId: Id }),
    result: z.object({ markdown: z.string() }),
  },
  /** 会话导出为 Markdown 文件：主进程弹保存对话框并写入；`cancelled` 表示用户取消。 */
  'session.exportTranscript': {
    params: z.object({ sessionId: Id }),
    result: z.object({ cancelled: z.boolean(), path: z.string().optional() }),
  },
  /**
   * 更换会话的模型（M2-04），写入 `session.model.changed`，从下一轮起生效（正在进行的一轮不受影响）。
   * 模型必须已配置，否则报 `session.unknown_model`。
   */
  'session.setModel': {
    params: z.object({ sessionId: Id, model: ModelRef }),
    result: z.object({}),
  },
  /**
   * 在会话中切换 Agent（M3-11）：新建一个运行（`run.created` 带新的 Agent 引用），之前的对话作为
   * 历史。运行中不能切换。草稿状态的 Agent 不能选用。
   */
  'session.setAgent': {
    params: z.object({ sessionId: Id, agent: AgentDefinitionRef }),
    result: z.object({}),
  },
  /**
   * 给会话绑定团队模板（M7-09）：写入 `session.team.changed`，以模板主控为根，
   * 之后每一轮并入模板的委派覆盖与协作说明。传 `null` 改回普通 Agent。
   * 运行中不能切换；草稿、未发布或已归档的模板不能选用。
   */
  'session.setTeam': {
    params: z.object({ sessionId: Id, teamId: Id.nullable() }),
    result: z.object({}),
  },
}

export const sessionLifecycleRequests = {
  /** 从任意历史序号分叉创建新会话（M15-05），可选在独立 Worktree 中基于检查点派生。 */
  'session.fork': {
    params: z.object({
      sessionId: Id,
      upToSeq: z.number().int().positive(),
      createWorktree: z.boolean().optional(),
      title: z.string().max(SESSION_TITLE_MAX_LENGTH).optional(),
    }),
    result: z.object({
      sessionId: Id,
      title: z.string(),
      worktree: z.boolean(),
      forkedFrom: SessionForkLineage,
    }),
  },
  /**
   * 把定时任务生成的只读会话转为普通会话（ADR-0053）：之后可以继续追问与切换模型。
   * 会话正在运行或不属于 `scheduled` 时报错。
   */
  'session.convertScheduled': {
    params: z.object({ sessionId: Id }),
    result: z.object({}),
  },
  /**
   * 删除（归档）会话（M2-02），写入 `session.archived`：不再出现在列表中，事件与改动记录保留。
   * 会话正在运行时报 `run.busy`。
   */
  'session.archive': {
    params: z.object({ sessionId: Id }),
    result: z.object({}),
  },
  /**
   * 取消归档（M2-02 的补充）：写入 `session.unarchived`，会话重新出现在默认列表里。
   * 归档会话本来就不在运行，不需要再判运行状态。
   */
  'session.unarchive': {
    params: z.object({ sessionId: Id }),
    result: z.object({}),
  },
  /**
   * 设定本会话的思考强度：写入 `session.thinkingLevel.changed`，下一轮生效。
   * 模型不支持推理时忽略这个设置。
   */
  'session.setThinkingLevel': {
    params: z.object({ sessionId: Id, thinkingLevel: ReasoningEffort }),
    result: z.object({}),
  },
  /**
   * 彻底删除会话：连同事件一起删掉，不可恢复。只对已归档的会话用；
   * 运行中的会话报 `run.busy`，未归档的会话报 `session.not_archived`。
   */
  'session.delete': {
    params: z.object({ sessionId: Id }),
    result: z.object({}),
  },
  /**
   * 订阅会话事件：先返回 afterSeq 之后的持久化事件（补发），
   * 之后的事件通过 session.events 推送，二者之间无重复、无遗漏（架构 §7.3）。
   */
  'session.subscribe': {
    params: z.object({
      sessionId: Id,
      afterSeq: Seq,
      /** 后台预取传 false，避免为未打开会话恢复已回收的独立工作区。 */
      restoreWorkspace: z.boolean().optional(),
    }),
    result: z.object({
      events: z.array(EventEnvelopeSchema),
      lastSeq: Seq,
      /** 有可用快照时先返回投影，`events` 只包含快照之后的事件。 */
      snapshot: SessionViewSnapshot.optional(),
    }),
  },
  'session.unsubscribe': {
    params: z.object({ sessionId: Id }),
    result: z.object({}),
  },
}

export const sessionEvents = {
  /** 实时事件推送；增量事件在主进程合并后按帧率批量推送（架构 §22）。 */
  'session.events': z.object({ sessionId: Id, events: z.array(EventEnvelopeSchema) }),
}
