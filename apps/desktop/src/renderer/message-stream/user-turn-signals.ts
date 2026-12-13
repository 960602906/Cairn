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

export function userTurnStreamsBodyByUserConstraint(
  messages: readonly MessageView[],
  turnId: string | undefined,
): boolean {
  return (
    userTurnRequestsReplyOnly(messages, turnId) ||
    userTurnRequestsVerbatimEcho(messages, turnId) ||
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

/**
 * 用户轮是否带有会继续走工具链的结构线索（@、路径、接下去的编码/验证用语等）。
 * 不读问号或「如何/为什么」等问句形态，也不读助手语言。
 */
export function userTurnHasCodingWorkCue(
  messages: readonly MessageView[],
  turnId: string | undefined,
  run: SessionView['runs'][string] | undefined,
): boolean {
  if (userTurnHasExplicitInvokeToolCue(messages, turnId, run)) return true
  if (userTextReferencesWorkspace(messages, turnId)) return true
  const user = latestUserMessageInTurn(messages, turnId)
  if (user === undefined) return false
  const raw = textOf(user.content)
  if (
    /继续|接着|再改|改下|精简|修一下|帮我修|fix(?:ing)?|debug|failing|报错|lint|build|\bci\b/i.test(
      raw,
    )
  ) {
    return true
  }
  return /\b(tests?|spec|测试|失败|error|bug)\b/i.test(raw)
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
