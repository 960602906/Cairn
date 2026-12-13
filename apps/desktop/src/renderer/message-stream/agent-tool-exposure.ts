import { builtinAgent, canonicalAgentId, type SessionView } from '@cairn/core'
import type { ModelRef } from '@cairn/protocol'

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
 * Agent 与运行所用模型是否都能走工具调用链（能力信号，不是用户轮形态或 provider 快捷分类）。
 * Fake 宿主解析的模型 `profile.supportsTools` 为 false（见 `agent-host/fake-model.ts`）。
 */
export function modelMayInvokeTools(view: SessionView, runId: string): boolean {
  return modelMayInvokeToolsForRun(view.runs[runId])
}

export function modelMayInvokeToolsForRun(run: SessionView['runs'][string] | undefined): boolean {
  if (!agentExposesModelToolsForRun(run)) return false
  return modelRefSupportsToolCalls(run?.model)
}

function modelRefSupportsToolCalls(ref: ModelRef | undefined): boolean {
  if (ref === undefined) return true
  // Matches agent-host/fake-model.ts ResolvedModel.profile.supportsTools.
  if (ref.providerId === 'fake') return false
  return true
}
