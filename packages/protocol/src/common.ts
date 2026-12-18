/**
 * 跨事件与 IPC 共用的数据结构。
 *
 * 这些是持久化格式和线上格式（与 pi 无关，ADR-0004、ADR-0005），因此放在最底层的 protocol 包，
 * core 中的领域类型（如 CanonicalMessage）直接复用它们。
 * 只能向后兼容地追加字段（架构 §7.3）。
 */
import { z } from 'zod'
import { RUN_STATES } from './run-states.js'

export { RUN_STATES } from './run-states.js'

export const Id = z.string().min(1)

/** 毫秒时间戳。 */
export const Timestamp = z.number().int().nonnegative()

export const DurationMs = z.number().int().nonnegative()

/** 错误以错误码加参数传递，由界面按当前语言翻译（ADR-0009、ADR-0013）。 */
export const ErrorInfo = z.object({
  code: z.string().min(1),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
})
export type ErrorInfo = z.infer<typeof ErrorInfo>

/** 模型引用（Runtime §3.1）。 */
export const ModelRef = z.object({
  providerId: Id,
  modelId: Id,
})
export type ModelRef = z.infer<typeof ModelRef>

/** Agent 定义的某个版本（ADR-0016）。 */
export const AgentDefinitionRef = z.object({
  id: Id,
  version: z.number().int().positive(),
})
export type AgentDefinitionRef = z.infer<typeof AgentDefinitionRef>

/** 未发布草稿的引用（M4-12 遗留）：哈希标识历史草稿运行内容；新运行只使用已发布版本。 */
export const AgentDraftRef = z.object({
  id: Id,
  draftHash: Id,
})
export type AgentDraftRef = z.infer<typeof AgentDraftRef>

/** 运行可以引用已发布版本；草稿引用仅用于反序列化历史事件。 */
export const RunAgentRef = z.union([AgentDefinitionRef, AgentDraftRef])
export type RunAgentRef = z.infer<typeof RunAgentRef>

export { isAgentDraftRef } from './agent-ref.js'

/**
 * 消息内容片段（Runtime §17）。
 *
 * 图片的 `blobRef` 指向主进程的内容寻址 blob 存储（`attachment.save` 写入）。`data` 是 base64，
 * 只在主进程 → 宿主的传输里填充（ADR-0052）：事件日志与会话视图里的图片片段只有 blob 引用，
 * 宿主重启后由主进程从 blob 存储重新填入，避免把图片内容写进数据库。
 */
export const ContentPart = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('image'),
    blobRef: Id,
    mimeType: z.string().min(1),
    /** base64；仅主进程 → 宿主的传输使用，不落库、不出现在视图里。 */
    data: z.string().min(1).optional(),
  }),
  /**
   * 文件附件（ADR-0052）：PDF、表格、文档等。内容同样在 blob 存储里，发给模型前由主进程
   * 抽取成文字附在 `message.user.context`（与 `@` 引用一致，是发送那一刻的快照）；
   * 这里保留名称、类型与大小，供界面显示附件卡片。
   */
  z.object({
    type: z.literal('file'),
    blobRef: Id,
    name: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(255),
    size: z.number().int().nonnegative(),
  }),
])
export type ContentPart = z.infer<typeof ContentPart>

/** 引用的行范围（从 1 开始，包含两端）。 */
export const MentionLines = z
  .object({ start: z.number().int().min(1), end: z.number().int().min(1) })
  .refine((lines) => lines.end >= lines.start, { message: 'end must not be before start' })
export type MentionLines = z.infer<typeof MentionLines>

/**
 * 输入框里的 `@` 引用（ADR-0037）：相对工作区的路径，可以带行范围。
 * 发送时由主进程展开成给模型看的上下文；不存在或越界的路径被忽略。
 */
export const PromptMention = z.object({
  path: z.string().min(1).max(4096),
  lines: MentionLines.optional(),
})
export type PromptMention = z.infer<typeof PromptMention>

/** 展开后的引用：主进程确认存在并读到的文件或目录，写进 `message.user` 供界面显示。 */
export const ResolvedMention = PromptMention.extend({ kind: z.enum(['file', 'dir']) })
export type ResolvedMention = z.infer<typeof ResolvedMention>

/**
 * 用户用 `/技能名` 指定这一轮使用的技能。名称由主进程对照当前会话可用的技能校验，
 * 正文作为只给模型看的上下文附在这一轮输入之后，并在 `message.user` 里留下标记。
 */
export const PromptSkill = z.object({ name: z.string().min(1).max(200) })
export type PromptSkill = z.infer<typeof PromptSkill>

/**
 * 用户用 `@Agent名` 指定要把这部分工作委派给的 Agent。`agentId` 由渲染进程按当前列表填入，
 * 主进程确认它仍然可用后，把一条委派提示附给模型（`name` 用于显示与提示文字）。
 */
export const PromptAgent = z.object({ agentId: Id, name: z.string().min(1).max(200) })
export type PromptAgent = z.infer<typeof PromptAgent>

/**
 * 用户用 `@会话名` 点名的目标会话：当前会话的 agent 用 `send_message` 给它们写完整交接消息。
 * 渲染进程只提供 `sessionId`，主进程校验同项目、未归档与标题后展开成上下文。
 */
export const PromptSession = z.object({
  sessionId: Id,
  title: z.string().min(1).max(200),
})
export type PromptSession = z.infer<typeof PromptSession>

/**
 * 推理内容的一段原始块。签名等字段对应用不透明，只用于把推理原样带回给产生它的模型：
 * Anthropic 的 thinking 签名与 redacted_thinking 数据、Gemini 的 thought signature、
 * DeepSeek（openai 格式）回传推理时使用的字段名等（M1-01b）。
 */
export const ReasoningBlock = z.object({
  text: z.string(),
  signature: z.string().optional(),
  /** 被提供方的安全过滤隐去，内容只在 `signature` 中（加密）。 */
  redacted: z.boolean().optional(),
})
export type ReasoningBlock = z.infer<typeof ReasoningBlock>

/**
 * 推理内容（思考过程）。记录提供方，切换到其他提供方时不再发送给模型（Runtime §14）。
 * `text` 用于显示；`blocks` 只在需要原样回传时出现（有签名、被隐去或不止一块），此时以它为准。
 */
export const ReasoningPart = z.object({
  text: z.string(),
  providerId: Id,
  blocks: z.array(ReasoningBlock).optional(),
})
export type ReasoningPart = z.infer<typeof ReasoningPart>

/** 模型发出的工具调用。`input` 在工具流水线中按工具的参数 schema 校验。 */
export const ToolCall = z.object({
  id: Id,
  name: Id,
  input: z.unknown(),
  /** 提供方附在调用上的不透明签名（如 Gemini 的 thought signature），原样带回给同一模型。 */
  signature: z.string().optional(),
})
export type ToolCall = z.infer<typeof ToolCall>

/**
 * 一次模型调用的用量。`inputTokens` 含命中缓存的部分（`cacheReadTokens` 是其中的一部分），
 * `outputTokens` 含推理部分（`reasoningTokens` 是其中的一部分）。
 */
export const TokenUsage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
})
export type TokenUsage = z.infer<typeof TokenUsage>

/** 运行状态（Runtime §5.1）。取值在 `run-states.ts`，界面与状态机从轻量入口读取。 */
export const RunState = z.enum(RUN_STATES)
export type RunState = z.infer<typeof RunState>

/** 运行模式（ADR-0018）。 */
export const RunMode = z.enum(['interactive', 'unattended'])
export type RunMode = z.infer<typeof RunMode>

/**
 * 运行限额（Runtime §3.1、§10.3）。省略的项不限制：长任务（例如跑一整晚）不应被步数、时长或工具失败打断，
 * 默认全部不限，失败的工具结果照常交给模型自行处理（2026-11-07）。
 */
export const RunLimits = z.object({
  maxStepsPerTurn: z.number().int().positive().optional(),
  maxTurnDurationMs: DurationMs.optional(),
  maxTokensPerTurn: z.number().int().positive().optional(),
  maxCostPerTurn: z.number().positive().optional(),
  maxConsecutiveToolErrors: z.number().int().positive().optional(),
})
export type RunLimits = z.infer<typeof RunLimits>

/**
 * 规范化消息：持久化的对话历史格式，与 pi 无关（Runtime §17）。
 * 由事件推导，也用于 `host.init` 传递历史与 `run_snapshots` 快照。
 */
export const CanonicalMessage = z.discriminatedUnion('role', [
  z.object({
    role: z.literal('user'),
    content: z.array(ContentPart),
    ts: Timestamp,
    /** 这一轮的 id（M3-03）。压缩按轮次切开时用；旧历史没有。 */
    turnId: Id.optional(),
  }),
  z.object({
    role: z.literal('assistant'),
    content: z.array(ContentPart),
    reasoning: ReasoningPart.optional(),
    toolCalls: z.array(ToolCall).optional(),
    model: ModelRef,
    ts: Timestamp,
  }),
  z.object({
    role: z.literal('tool'),
    toolCallId: Id,
    content: z.array(ContentPart),
    /** unknown：执行过程中被中断，结果未知（Runtime §13.2）。 */
    status: z.enum(['ok', 'error', 'denied', 'cancelled', 'unknown']),
    ts: Timestamp,
  }),
  z.object({
    role: z.literal('summary'),
    content: z.string(),
    coversTurns: z.tuple([Id, Id]),
    ts: Timestamp,
  }),
])
export type CanonicalMessage = z.infer<typeof CanonicalMessage>
