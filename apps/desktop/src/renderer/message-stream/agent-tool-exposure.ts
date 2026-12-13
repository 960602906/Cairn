import { builtinAgent, canonicalAgentId, type SessionView } from '@cairn/core'

/** 内置 Agent 定义里是否向模型暴露至少一个工具；自定义 Agent 在会话投影里无法同步解析，保守视为有工具。 */
export function agentExposesModelTools(view: SessionView, runId: string): boolean {
  return agentExposesModelToolsForRun(view.runs[runId])
}

export function agentExposesModelToolsForRun(
  run: SessionView['runs'][string] | undefined,
): boolean {
  if (run?.agent === undefined) return true
  const definition = builtinAgent(canonicalAgentId(run.agent.id))
  if (definition === undefined) return true
  return definition.tools.allow.length > 0
}

/**
 * Agent 与运行所用模型是否都能走工具调用链。Fake 提供方与宿主 `fakeModel()` 一致（supportsTools: false），
 * 仅表示模型无法发起工具，不是用来猜测用户是否在闲聊。
 */
export function modelMayInvokeTools(view: SessionView, runId: string): boolean {
  return modelMayInvokeToolsForRun(view.runs[runId])
}

export function modelMayInvokeToolsForRun(run: SessionView['runs'][string] | undefined): boolean {
  if (!agentExposesModelToolsForRun(run)) return false
  if (run?.model?.providerId === 'fake') return false
  return true
}
