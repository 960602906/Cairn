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
