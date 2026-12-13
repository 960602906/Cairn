/**
 * 消息流的纯归组、轮次尾注、memo 比较与辅助逻辑。
 */
import {
  extractThinkContent,
  hasThinkTag,
  type AssistantMessageView,
  type LiveMessageView,
  type MessageView,
  type SessionView,
  type UserMessageView,
} from '@cairn/core'
import { agentExposesModelTools, agentExposesModelToolsForRun } from './agent-tool-exposure.js'

export { agentExposesModelTools } from './agent-tool-exposure.js'
import type { TFunction } from '@cairn/i18n'
import type { AgentSummary, ContentPart, ToolCall } from '@cairn/protocol'
import { resolveAgentName } from '../agents/model.js'
import { looksLikeStructuredJson } from '../StructuredReviewResult.js'
import { isRootStreamRun } from './delegation-stream.js'

export const noopPlan = () => undefined

export const NO_MESSAGES: readonly MessageView[] = []
export const NONE: readonly never[] = []
export const NO_FOOTERS: ReadonlyMap<string, TurnFooter> = new Map()

export const textOf = (parts: readonly ContentPart[]) =>
  parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n\n')

/**
 * 兜底剥离历史消息正文里残留的 `<think>` / `<thought>` / `<thinking>` / `<reasoning>` 标签到 `reasoning`，
 * 让升级前已落盘或未提前分离的思考内容也能在聊天区默认折叠。
 */
export function normalizeAssistantThinkTags(message: MessageView): MessageView {
  if (message.role !== 'assistant') return message
  if (!message.content.some((part) => part.type === 'text' && hasThinkTag(part.text))) {
    return message
  }
  const extractedReasoning: string[] = []
  const nextContent: ContentPart[] = []
  let changed = false
  for (const part of message.content) {
    if (part.type !== 'text' || !hasThinkTag(part.text)) {
      nextContent.push(part)
      continue
    }
    const parsed = extractThinkContent(part.text)
    if (parsed.reasoning !== '') {
      extractedReasoning.push(parsed.reasoning)
      changed = true
    } else if (parsed.text !== part.text) {
      changed = true
    }
    if (parsed.text !== '') {
      nextContent.push({ type: 'text', text: parsed.text })
    }
  }
  if (!changed) return message
  const existing = message.reasoning?.text ?? ''
  const mergedReasoning = [existing, ...extractedReasoning]
    .filter((s) => s.trim() !== '')
    .join('\n\n')
  return {
    ...message,
    content: nextContent,
    ...(mergedReasoning !== ''
      ? {
          reasoning: {
            ...(message.reasoning ?? { providerId: message.model?.providerId ?? '' }),
            text: mergedReasoning,
          },
        }
      : {}),
  }
}

/** 流里要展示的消息：默认只保留根运行；子运行消息在右侧子 Agent 面板单独展示。 */
export function isStreamMessage(
  message: MessageView,
  runs: SessionView['runs'] | undefined,
  scopedRunId?: string,
  delegations?: SessionView['delegations'],
): boolean {
  if (scopedRunId !== undefined) return message.runId === scopedRunId
  return isRootStreamRun(message.runId, runs, delegations)
}

/** 解析运行对应的 Agent 头像与本地化名称；目录没有时退回内置编码 Agent 或 id。 */
export function resolveAgentDisplay(
  run: SessionView['runs'][string] | undefined,
  agents: readonly AgentSummary[],
  language: string,
  t: TFunction,
): { readonly summary: AgentSummary | undefined; readonly displayName: string | undefined } {
  const agent = run?.agent
  if (agent === undefined) return { summary: undefined, displayName: undefined }
  const summary = agents.find((item) => item.agentId === agent.id)
  const fallback = agent.id === 'builtin.coder' ? t('composer.agent.default') : agent.id
  const displayName = resolveAgentName(agents, agent.id, language, fallback)
  return { summary, displayName }
}

/**
 * 两个会话投影除进行中的消息（`live`）外是否相同。流式增量只改 `live`，`reduceSession` 让其余字段保持
 * 引用不变，因此已完成的消息可以据此跳过重渲染。
 */
export function sameViewExceptLive(a: SessionView, b: SessionView): boolean {
  if (a === b) return true
  const keys = Object.keys(b) as (keyof SessionView)[]
  if (Object.keys(a).length !== keys.length) return false
  return keys.every((key) => key === 'live' || a[key] === b[key])
}

/** `memo` 的比较：`view` 按 {@link sameViewExceptLive}，其余属性按引用。组件及其子组件不能读取 `view.live`。 */
export function propsEqualExceptLive<P extends { readonly view: SessionView }>(
  prev: Readonly<P>,
  next: Readonly<P>,
): boolean {
  const keys = Object.keys(next) as (keyof P)[]
  if (Object.keys(prev).length !== keys.length) return false
  return keys.every((key) =>
    key === 'view' ? sameViewExceptLive(prev.view, next.view) : Object.is(prev[key], next[key]),
  )
}

/** 按轮次分组（保持原顺序）；没有轮次的条目不收。 */
export function byTurn<T extends { readonly turnId?: string | undefined }>(
  items: readonly T[] | undefined,
): ReadonlyMap<string, readonly T[]> {
  const map = new Map<string, T[]>()
  for (const item of items ?? []) {
    if (item.turnId === undefined) continue
    const list = map.get(item.turnId)
    if (list) list.push(item)
    else map.set(item.turnId, [item])
  }
  return map
}

/** 挂在一轮最后一条消息后面的卡片（计划、审查循环、流水线）；其余位置为空。 */
export function turnItems<T>(
  map: ReadonlyMap<string, readonly T[]>,
  lastOfTurn: boolean,
  turnId: string | undefined,
): readonly T[] {
  return lastOfTurn && turnId !== undefined ? (map.get(turnId) ?? NONE) : NONE
}

/** 子 Agent 面板只展示该运行的计划 / 审查 / 流水线，不带入主会话的卡片。 */
export function scopeItemsByRun<T extends { readonly runId: string }>(
  items: readonly T[] | undefined,
  scopedRunId: string | undefined,
): readonly T[] {
  if (items === undefined) return NONE
  return scopedRunId === undefined ? items : items.filter((item) => item.runId === scopedRunId)
}

export function markBetween(
  previous: number,
  seq: number,
  mark: { readonly seq: number } | undefined,
): boolean {
  return mark !== undefined && previous < mark.seq && seq >= mark.seq
}

export function afterLast(last: number, mark: { readonly seq: number } | undefined): boolean {
  return mark !== undefined && mark.seq > last
}

/** 活动组里的一步：一条助手消息的思考、折叠正文与工具调用。 */
export interface TurnActivityStep {
  readonly key: string
  readonly reasoning?: string | undefined
  /** 同一轮中途、已折叠进活动组的助手正文。 */
  readonly text?: string | undefined
  readonly toolCalls?: readonly ToolCall[] | undefined
}

export interface TurnFooter {
  readonly text: string
}

/**
 * 每轮最后一条助手消息的轮次操作：本轮已结束（不是进行中的那一轮）时才有。
 * 返回 messageId → 本轮所有助手回复的文本。
 * 调用方已按 {@link isStreamMessage} 过滤并归一化思考标签时直接复用该数组，避免重复扫描。
 */
export function turnFootersFor(
  messages: readonly MessageView[],
  runs: SessionView['runs'],
  hasLive: boolean,
): ReadonlyMap<string, TurnFooter> {
  const runningTurnIds = new Set(
    Object.values(runs)
      .filter((run) => run.turn?.status === 'running')
      .map((run) => run.turn!.turnId),
  )
  const footers = new Map<string, TurnFooter>()
  const texts: string[] = []
  messages.forEach((message, index) => {
    if (message.role === 'user') {
      texts.length = 0
      return
    }
    const text = textOf(message.content)
    if (text !== '') texts.push(text)
    const next = messages[index + 1]
    const lastOfTurn =
      next === undefined ||
      next.role === 'user' ||
      next.turnId !== message.turnId ||
      next.runId !== message.runId
    if (!lastOfTurn || (message.turnId !== undefined && runningTurnIds.has(message.turnId))) return
    if (next === undefined && hasLive) return
    footers.set(message.messageId, { text: texts.join('\n\n') })
    texts.length = 0
  })
  return footers
}

/**
 * 每轮最后一条助手消息的轮次操作：本轮已结束（不是进行中的那一轮）时才有。
 * 返回 messageId → 本轮所有助手回复的文本。
 */
export function turnFooters(view: SessionView): ReadonlyMap<string, TurnFooter> {
  const messages = view.messages
    .filter((message) => isStreamMessage(message, view.runs, undefined, view.delegations))
    .map(normalizeAssistantThinkTags)
  return turnFootersFor(messages, view.runs, Object.keys(view.live).length > 0)
}

/** 同一轮同一运行中紧跟在助手消息之后的助手块（换人说话时重新显示分组头）。 */
export const continues = (
  previous: MessageView | undefined,
  next: { readonly role?: string; readonly turnId: string | undefined; readonly runId?: string },
) =>
  previous?.role === 'assistant' &&
  next.role !== 'user' &&
  previous.turnId !== undefined &&
  previous.turnId === next.turnId &&
  (next.runId === undefined || previous.runId === next.runId)

/**
 * 是否为本运行本轮的最后一条：子 Agent 消息穿插其间时，不能只看下一条的 turnId。
 */
export function isLastOfRunTurn(messages: readonly MessageView[], index: number): boolean {
  const message = messages[index]
  if (message === undefined || message.turnId === undefined) return true
  for (let i = index + 1; i < messages.length; i++) {
    const next = messages[i]!
    if (next.role === 'user') return true
    if (next.turnId === message.turnId && next.runId === message.runId) return false
  }
  return true
}

export type RenderItem =
  | {
      readonly kind: 'message'
      readonly message: MessageView
      readonly index: number
      /** 这条助手消息的工具调用在紧跟着的活动组里（本条只显示正文）。 */
      readonly toolsFollow?: boolean
      /** 本轮最终正文之前的思考：显示在正文上方，不再单独成一个尾部活动组。 */
      readonly leadingReasoning?: string | undefined
    }
  | {
      readonly kind: 'activity_group'
      /** React key：第一步所在的消息，后面追加步骤时不变（展开状态得以保留）。 */
      readonly key: string
      readonly turnId: string | undefined
      readonly messages: readonly AssistantMessageView[]
      readonly indices: readonly number[]
      readonly steps: readonly TurnActivityStep[]
      /** 第一步来自上一条已经显示了正文的消息：标记、Agent 名与切换分隔线已经随正文显示过。 */
      readonly afterProse: boolean
    }

interface OpenGroup {
  readonly key: string
  readonly turnId: string | undefined
  readonly runId: string
  readonly messages: AssistantMessageView[]
  readonly indices: number[]
  readonly steps: TurnActivityStep[]
  readonly afterProse: boolean
}

function runTurnBounds(
  messages: readonly MessageView[],
  index: number,
): { readonly start: number; readonly end: number } {
  const message = messages[index]!
  let start = index
  while (start > 0) {
    const previous = messages[start - 1]!
    if (previous.role === 'user') break
    if (previous.turnId !== message.turnId || previous.runId !== message.runId) break
    start--
  }
  let end = index
  while (end + 1 < messages.length) {
    const next = messages[end + 1]!
    if (next.role === 'user') break
    if (next.turnId !== message.turnId || next.runId !== message.runId) break
    end++
  }
  return { start, end }
}

function messageHasActivity(message: MessageView): boolean {
  if (message.role !== 'assistant') return false
  if (message.toolCalls.length > 0) return true
  return (message.reasoning?.text ?? '').trim() !== ''
}

/** 同轮同运行里，这条助手消息的正文是否留在折叠外（本轮最终结论）。 */
export function shouldShowProseOutside(messages: readonly MessageView[], index: number): boolean {
  const message = messages[index]
  if (message === undefined || message.role !== 'assistant') return false
  const prose = textOf(message.content)
  if (prose === '') return false
  const { start, end } = runTurnBounds(messages, index)
  let lastProseIndex = -1
  for (let i = start; i <= end; i++) {
    const entry = messages[i]!
    if (textOf(entry.content) !== '') lastProseIndex = i
  }
  if (index !== lastProseIndex) return false
  for (let i = index + 1; i <= end; i++) {
    if (messageHasActivity(messages[i]!)) return false
  }
  return true
}

function activityGroupShouldRender(steps: readonly TurnActivityStep[]): boolean {
  return steps.some(
    (step) =>
      (step.toolCalls?.length ?? 0) > 0 ||
      (step.text?.trim() ?? '') !== '' ||
      (step.reasoning?.trim() ?? '') !== '',
  )
}

function appendGroupStep(
  group: OpenGroup | undefined,
  message: AssistantMessageView,
  index: number,
  step: TurnActivityStep,
): OpenGroup {
  if (group === undefined) {
    return {
      key: message.messageId,
      turnId: message.turnId,
      runId: message.runId,
      messages: [message],
      indices: [index],
      steps: [step],
      afterProse: false,
    }
  }
  group.messages.push(message)
  group.indices.push(index)
  group.steps.push(step)
  return group
}

/**
 * 消息流的条目，单遍扫描、只看已经出现的消息。
 */
export function groupMessages(messages: readonly MessageView[]): RenderItem[] {
  const items: RenderItem[] = []
  let group: OpenGroup | undefined
  const close = () => {
    const current = group
    group = undefined
    if (current === undefined) return
    if (activityGroupShouldRender(current.steps)) {
      items.push({
        kind: 'activity_group',
        key: current.key,
        turnId: current.turnId,
        messages: current.messages,
        indices: current.indices,
        steps: current.steps,
        afterProse: current.afterProse,
      })
      return
    }
    current.messages.forEach((message, k) =>
      items.push({ kind: 'message', message, index: current.indices[k]! }),
    )
  }

  messages.forEach((message, index) => {
    if (message.role !== 'assistant') {
      close()
      items.push({ kind: 'message', message, index })
      return
    }
    const joinable =
      group !== undefined &&
      message.turnId !== undefined &&
      group.turnId === message.turnId &&
      group.runId === message.runId
    if (!joinable) close()

    const hasTools = message.toolCalls.length > 0
    const reasoning = message.reasoning?.text ?? ''
    const hasReasoning = reasoning.trim() !== ''
    const prose = textOf(message.content)
    const hasProse = prose !== ''
    const showProse = hasProse && shouldShowProseOutside(messages, index)

    if (showProse) {
      close()
      // 最终正文之前只有思考时，把思考放回正文上方（时间顺序），不生成尾部活动组；
      // 工具调用发生在正文之后，仍由紧跟的活动组承载（含这条消息的思考）。
      const leadingReasoning = hasReasoning && !hasTools ? reasoning : undefined
      items.push({
        kind: 'message',
        message,
        index,
        ...(leadingReasoning === undefined ? {} : { leadingReasoning }),
        ...(hasTools ? { toolsFollow: true } : {}),
      })
      if (hasTools) {
        group = {
          key: `${message.messageId}:tools`,
          turnId: message.turnId,
          runId: message.runId,
          messages: [message],
          indices: [index],
          steps: [
            {
              key: message.messageId,
              ...(hasReasoning ? { reasoning } : {}),
              toolCalls: message.toolCalls,
            },
          ],
          afterProse: true,
        }
      }
      return
    }

    if (hasProse || hasTools || hasReasoning) {
      const step: TurnActivityStep = {
        key: message.messageId,
        ...(hasProse ? { text: prose } : {}),
        ...(hasReasoning ? { reasoning } : {}),
        ...(hasTools ? { toolCalls: message.toolCalls } : {}),
      }
      group = appendGroupStep(group, message, index, step)
      return
    }

    close()
    items.push({ kind: 'message', message, index })
  })
  close()
  return items
}

/** 活动组里还有没跑完的工具：已请求（含等待审批）、执行中，或者运行还在这一轮且工具事件尚未到达。 */
export function groupHasActiveTools(
  view: SessionView,
  item: {
    readonly steps: readonly TurnActivityStep[]
    readonly messages: readonly AssistantMessageView[]
  },
): boolean {
  return item.messages.some((message, k) =>
    (item.steps[k]?.toolCalls ?? []).some((call) => {
      const status = view.tools[call.id]?.status
      return (
        status === 'requested' ||
        status === 'running' ||
        (status === undefined && view.runs[message.runId]?.turn?.status === 'running')
      )
    }),
  )
}

const assistantsInTurnRun = (
  messages: readonly MessageView[],
  turnId: string | undefined,
  runId: string,
): readonly AssistantMessageView[] =>
  messages.filter(
    (message): message is AssistantMessageView =>
      message.role === 'assistant' && message.turnId === turnId && message.runId === runId,
  )

function turnHasCompletedToolRound(
  view: SessionView,
  turnId: string | undefined,
  runId: string,
): boolean {
  return Object.values(view.tools).some(
    (tool) =>
      tool.runId === runId &&
      tool.turnId === turnId &&
      (tool.status === 'completed' || tool.status === 'failed' || tool.status === 'cancelled'),
  )
}

function turnHasOpenToolWork(
  view: SessionView,
  turnId: string | undefined,
  runId: string,
): boolean {
  return Object.values(view.tools).some(
    (tool) =>
      tool.runId === runId &&
      tool.turnId === turnId &&
      (tool.status === 'requested' || tool.status === 'running'),
  )
}

function turnHasToolRequestOnTurn(
  view: SessionView,
  turnId: string | undefined,
  runId: string,
): boolean {
  return Object.values(view.tools).some((tool) => tool.runId === runId && tool.turnId === turnId)
}

/** 本轮在本条进行中消息开始之前是否已有工具请求（结构上表示已进入工具链）。 */
function turnHadToolRequestBeforeLive(view: SessionView, live: LiveMessageView): boolean {
  return Object.values(view.tools).some(
    (tool) =>
      tool.runId === live.runId && tool.turnId === live.turnId && tool.requestedAt < live.startedAt,
  )
}

function latestUserMessageInTurn(
  messages: readonly MessageView[],
  turnId: string | undefined,
): UserMessageView | undefined {
  let found: UserMessageView | undefined
  for (const message of messages) {
    if (message.role !== 'user') continue
    if (turnId !== undefined && message.turnId !== turnId) continue
    found = message
  }
  return found
}

/** 用户明确要求本轮不要用工具、只做文字回复（读用户消息里的约束，不是猜助手语言）。 */
export function userTurnRequestsReplyOnly(
  messages: readonly MessageView[],
  turnId: string | undefined,
): boolean {
  const user = latestUserMessageInTurn(messages, turnId)
  if (user === undefined) return false
  const raw = textOf(user.content)
  return (
    /不要调用|不要[^\n]{0,8}工具|do not use tools|without using tools|reply only/i.test(raw) ||
    /只回答|只需回答|only answer|answer in (?:one )?sentence/i.test(raw)
  )
}

/** 用户要求原样复述（FakeRuntime 端到端回声场景）；读用户指令形态，不是分类助手语言。 */
export function userTurnRequestsVerbatimEcho(
  messages: readonly MessageView[],
  turnId: string | undefined,
): boolean {
  const user = latestUserMessageInTurn(messages, turnId)
  if (user === undefined) return false
  const raw = textOf(user.content)
  return /请原样回复|原样回复这句话|repeat (?:it )?verbatim|echo back/i.test(raw)
}

/** 用户消息读起来像在索要说明或回答（读用户输入形态，不是分类助手语言）。 */
export function userTurnReadsLikeQuestion(
  messages: readonly MessageView[],
  turnId: string | undefined,
): boolean {
  const user = latestUserMessageInTurn(messages, turnId)
  if (user === undefined) return false
  const raw = textOf(user.content).trim()
  if (/[?？]\s*$/.test(raw)) return true
  if (/^(what|how|why|when|where|who|which|can|could|does|do|is|are)\b/i.test(raw)) return true
  return /(什么是|是什么|如何|怎么|为什么|为何|是否|能不能|可以吗|介绍一下|解释)/u.test(raw)
}

/** 用户消息里出现工作区路径 / 文件后缀，通常表示编码类请求而非闲聊招呼。 */
export function userTextReferencesWorkspace(
  messages: readonly MessageView[],
  turnId: string | undefined,
): boolean {
  const user = latestUserMessageInTurn(messages, turnId)
  if (user === undefined) return false
  const raw = textOf(user.content)
  if (/(?:^|\s)(?:[\w.@~-]+\/)+[\w.@~-]+/.test(raw)) return true
  return /\.(tsx?|jsx?|json|md|ya?ml|css|toml)\b/i.test(raw)
}

/** 常见的开场寒暄（读用户输入形态，不是分类助手回复语言）。 */
export function userTurnIsCasualOpener(
  messages: readonly MessageView[],
  turnId: string | undefined,
): boolean {
  const user = latestUserMessageInTurn(messages, turnId)
  if (user === undefined) return false
  const raw = textOf(user.content).trim()
  return /^(你好|您好|嗨|哈喽|hi|hello|hey|morning|afternoon|evening|下午好|晚上好|早)[!！。?.~\s]*$/iu.test(
    raw,
  )
}

/** 用户轮次上的 @、技能、委派等显式工具线索（不含 Agent 目录是否暴露工具）。 */
export function userTurnHasExplicitInvokeToolCue(
  messages: readonly MessageView[],
  turnId: string | undefined,
  run: SessionView['runs'][string] | undefined,
): boolean {
  if (run?.mode === 'unattended') return true
  const user = latestUserMessageInTurn(messages, turnId)
  if (user === undefined) return true
  if (user.origin === 'goal' || user.origin === 'plan') return true
  if (user.mentions.length > 0 || user.skills.length > 0 || user.agents.length > 0) return true
  return false
}

/**
 * 本轮是否可能进入工具链（结构信号）。除 @ / 技能 / 委派外，向模型暴露了工具的 Agent 在
 * 普通键入的编码请求里仍可能调用工具，不能只因缺少引用就当作纯对话。
 */
export function userTurnSuggestsToolWork(
  messages: readonly MessageView[],
  turnId: string | undefined,
  run: SessionView['runs'][string] | undefined,
): boolean {
  if (userTurnHasExplicitInvokeToolCue(messages, turnId, run)) return true
  if (agentExposesModelToolsForRun(run)) return true
  return false
}

/**
 * 流式助手正文应进思考区还是主正文。与 {@link shouldShowProseOutside} 一致，并在轮次进行中
 * 把会随后续工具/助手步骤收拢的中途 prose 提前归入思考区（不依赖文案语言）。
 *
 * RunEngine 在 `message.assistant.completed` 之后才发出 `tool.requested`。因此同一步首条仅靠
 * content 通道流下来的正文，在 Agent 仍可能调工具时无法与「整轮不调工具的最终回复」在流式阶段
 * 完全区分：带有 @ / 路径等结构线索的编码请求归入思考区；读起来是寒暄、提问或明确要求只回复的
 * 用户轮次则流式进正文，避免最终答案只在思考区出现再跳进正文。
 */
export function classifyStreamingAssistantProse(
  messages: readonly MessageView[],
  live: LiveMessageView,
  view: SessionView,
  prose: string,
): 'answer' | 'thinking' {
  const trimmed = prose.trim()
  if (trimmed === '') return 'thinking'

  const turnId = live.turnId
  const runId = live.runId
  const run = view.runs[runId]
  const turnRunning = run?.turn?.status === 'running' && run.turn.turnId === turnId
  const agentTools = agentExposesModelTools(view, runId)

  const hypothetical: AssistantMessageView = {
    role: 'assistant',
    messageId: live.messageId,
    runId,
    turnId,
    seq: Number.MAX_SAFE_INTEGER,
    ts: 0,
    content: [{ type: 'text', text: prose }],
    toolCalls: [],
    model: run?.model ?? { providerId: '', modelId: '' },
    incomplete: false,
    reasoning: undefined,
  }
  const all = [...messages, hypothetical]
  const index = all.length - 1
  const showOutside = shouldShowProseOutside(all, index)
  if (!showOutside) return 'thinking'
  if (!turnRunning) return 'answer'

  const priorAssistants = assistantsInTurnRun(messages, turnId, runId).filter(
    (message) => message.messageId !== live.messageId,
  )
  if (priorAssistants.length > 0) {
    const lastPrior = priorAssistants[priorAssistants.length - 1]!
    const priorProse = textOf(lastPrior.content).trim()
    const priorTools = lastPrior.toolCalls.length > 0
    if (
      agentTools &&
      turnHasCompletedToolRound(view, turnId, runId) &&
      !turnHasOpenToolWork(view, turnId, runId) &&
      priorTools &&
      priorProse !== ''
    ) {
      return 'answer'
    }
    return 'thinking'
  }

  if (!agentTools) return 'answer'
  if (turnHadToolRequestBeforeLive(view, live)) return 'thinking'
  if (turnHasToolRequestOnTurn(view, turnId, runId)) return 'thinking'
  if (userTurnHasExplicitInvokeToolCue(messages, turnId, run)) return 'thinking'
  if (userTextReferencesWorkspace(messages, turnId)) return 'thinking'
  if (
    userTurnRequestsReplyOnly(messages, turnId) ||
    userTurnRequestsVerbatimEcho(messages, turnId) ||
    userTurnIsCasualOpener(messages, turnId) ||
    userTurnReadsLikeQuestion(messages, turnId)
  ) {
    return 'answer'
  }
  return 'thinking'
}

/** 流式助手消息拆成外露正文与应收进活动组的思考内容。 */
function stripContentOverlappingReasoning(
  reasoning: string,
  content: string,
): { readonly answerText: string; readonly reasoningText: string } {
  const reasoningText = reasoning.trim()
  const trimmed = content.trim()
  if (reasoningText === '') return { answerText: content, reasoningText: '' }
  if (trimmed === '') return { answerText: '', reasoningText }
  if (trimmed === reasoningText) return { answerText: '', reasoningText }
  if (trimmed.startsWith(reasoningText)) {
    const tail = trimmed.slice(reasoningText.length).trimStart()
    return { answerText: tail, reasoningText }
  }
  return { answerText: content, reasoningText }
}

export function liveAssistantParts(
  live: LiveMessageView,
  messages: readonly MessageView[] = [],
  view?: SessionView,
): {
  readonly answerText: string
  readonly reasoningText: string
} {
  const parsed =
    live.text !== '' && hasThinkTag(live.text) ? extractThinkContent(live.text) : undefined
  let answerText = parsed ? parsed.text : live.text
  const reasoningParts = [live.reasoning, parsed?.reasoning ?? ''].filter(
    (part) => part.trim() !== '',
  )
  let parallelAnswerChannel = false
  if (live.reasoning.trim() !== '' && answerText.trim() !== '') {
    const stripped = stripContentOverlappingReasoning(live.reasoning, answerText)
    if (stripped.answerText === '') {
      answerText = ''
    } else if (stripped.answerText !== answerText.trim()) {
      answerText = stripped.answerText
    } else {
      parallelAnswerChannel = true
    }
  }
  if (
    view !== undefined &&
    answerText.trim() !== '' &&
    !looksLikeStructuredJson(answerText) &&
    !parallelAnswerChannel
  ) {
    const role = classifyStreamingAssistantProse(messages, live, view, answerText)
    if (role === 'thinking') {
      reasoningParts.push(answerText)
      answerText = ''
    }
  }
  const reasoningText = reasoningParts.join('\n\n')
  return { answerText, reasoningText }
}

/** 委派子运行的实时消息不并进主会话的活动组。 */
export function isRootStreamLive(
  live: LiveMessageView,
  runs: SessionView['runs'] | undefined,
  delegations?: SessionView['delegations'],
): boolean {
  return isRootStreamRun(live.runId, runs, delegations)
}
