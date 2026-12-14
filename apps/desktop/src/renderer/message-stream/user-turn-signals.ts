import type { MessageView, SessionView, UserMessageView } from '@cairn/core'
import { agentExposesModelToolsForRun } from './agent-tool-exposure.js'
import { textOf } from './model.js'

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

/** 用户指定回复语言（读指令约束形态，不是分类助手语言）。 */
export function userTurnRequestsResponseLanguage(
  messages: readonly MessageView[],
  turnId: string | undefined,
): boolean {
  const user = latestUserMessageInTurn(messages, turnId)
  if (user === undefined) return false
  const raw = textOf(user.content)
  return (
    /请用(?:中文|汉语|简体|繁体|英文|英语)/u.test(raw) ||
    /(?:reply|answer|respond) in (?:english|chinese|mandarin)/i.test(raw)
  )
}

export function userTurnStreamsBodyByUserConstraint(
  messages: readonly MessageView[],
  turnId: string | undefined,
): boolean {
  return (
    userTurnRequestsReplyOnly(messages, turnId) ||
    userTurnRequestsVerbatimEcho(messages, turnId) ||
    userTurnRequestsResponseLanguage(messages, turnId) ||
    userTurnIsCasualOpener(messages, turnId)
  )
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

/** @、路径等工作区线索，表示本轮可能继续走工具链（不读问句形态或助手语言）。 */
export function userTurnSignalsOngoingToolChain(
  messages: readonly MessageView[],
  turnId: string | undefined,
  run: SessionView['runs'][string] | undefined,
): boolean {
  return (
    userTurnHasExplicitInvokeToolCue(messages, turnId, run) ||
    userTextReferencesWorkspace(messages, turnId)
  )
}

/** 同 run 上、当前轮之前的助手步是否出现过工具调用（续问/接活结构信号）。 */
export function runHadAssistantToolCallsBeforeTurn(
  messages: readonly MessageView[],
  turnId: string | undefined,
  runId: string,
): boolean {
  return messages.some((message) => {
    if (message.role !== 'assistant' || message.runId !== runId) return false
    if (message.toolCalls.length === 0) return false
    if (turnId === undefined) return true
    return message.turnId !== turnId
  })
}

function userPlainChineseLooksLikeWorkspaceMutation(raw: string): boolean {
  return /^把/u.test(raw.trim())
}

function userPlainEnglishMentionsWorkspaceFailureWork(raw: string): boolean {
  return /\b(?:test|tests|fail|failing|fix|debug|error|bug|implement|refactor|parser)\b/i.test(raw)
}

/**
 * 首条 content prose 是否应归入思考区：本轮用户侧是否有 @ / 路径 / 显式委派等会启动工具链的结构线索，
 * 或同 run 更早的轮次已经调用过工具（续接编码）。不含 Agent 是否暴露工具，也不读用户自然语言措辞。
 */
export function userTurnMayLeadToToolSteps(
  messages: readonly MessageView[],
  turnId: string | undefined,
  run: SessionView['runs'][string] | undefined,
  allMessages: readonly MessageView[],
  runId: string,
): boolean {
  if (userTurnSignalsOngoingToolChain(messages, turnId, run)) return true
  if (runHadAssistantToolCallsBeforeTurn(allMessages, turnId, runId)) return true
  if (userTurnOrdinaryBodyReplyTurn(messages, turnId, run, allMessages, runId)) {
    return false
  }
  return agentExposesModelToolsForRun(run)
}

/**
 * 工具可用 Agent 在 step.started 之后的首条 content prose 是否应先归思考区（相对普通说明类键入）。
 */
export function userTurnFirstStreamProsePrefersThinking(
  messages: readonly MessageView[],
  turnId: string | undefined,
  run: SessionView['runs'][string] | undefined,
  allMessages: readonly MessageView[],
  runId: string,
): boolean {
  if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return false
  if (!agentExposesModelToolsForRun(run)) return false
  return userTurnMayLeadToToolSteps(messages, turnId, run, allMessages, runId)
}

/**
 * 普通说明/介绍类键入：无 @ / 路径 / 续接工具链，且不属于 fresh tool-capable 步骤上的编码接活。
 * 读用户消息形态（问句收束、说明/改写句式、失败排查英文词），不用长度或 this 词表。
 */
export function userTurnOrdinaryBodyReplyTurn(
  messages: readonly MessageView[],
  turnId: string | undefined,
  run: SessionView['runs'][string] | undefined,
  allMessages: readonly MessageView[],
  runId: string,
): boolean {
  if (userTurnStreamsBodyByUserConstraint(messages, turnId)) return true
  if (runHadAssistantToolCallsBeforeTurn(allMessages, turnId, runId)) return false
  if (userTurnSignalsOngoingToolChain(messages, turnId, run)) return false
  if (!agentExposesModelToolsForRun(run)) return true
  const user = latestUserMessageInTurn(messages, turnId)
  if (user === undefined) return false
  const raw = textOf(user.content).trim()
  if (raw === '') return false
  if (userPlainChineseLooksLikeWorkspaceMutation(raw)) return false
  if (/是什么|做什么/u.test(raw) || /[吗呢？?]\s*$/u.test(raw)) return true
  if (/[A-Za-z]/.test(raw) && !userTextReferencesWorkspace(messages, turnId)) {
    if (userPlainEnglishMentionsWorkspaceFailureWork(raw)) return false
    return true
  }
  if (!/[A-Za-z]/.test(raw) && !userTextReferencesWorkspace(messages, turnId)) {
    if (/解释|总结|说明|介绍|看看/u.test(raw)) return true
  }
  return false
}

/**
 * @deprecated 分类逻辑不再使用编码动词列表；保留供历史测试对比迁移。
 */
export function userTurnHasCodingWorkCue(
  messages: readonly MessageView[],
  turnId: string | undefined,
  run: SessionView['runs'][string] | undefined,
): boolean {
  return userTurnSignalsOngoingToolChain(messages, turnId, run)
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
