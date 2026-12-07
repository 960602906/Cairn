/**
 * 主对话里 `delegate` 工具行的展示与导航：Agent 身份、显示名与子运行 id。
 */
import { BUILTIN_EXPLORER, BUILTIN_REVIEWER, BUILTIN_TESTER, DELEGATE_TOOL_NAME } from '@cairn/core'
import type { DelegationView, SessionView, ToolCallView } from '@cairn/core'
import type { AgentSummary } from '@cairn/protocol'
import { resolveAgentName } from './agents/model.js'
import type { DelegationStatus } from './DelegationCard.js'

const BUILTIN_APPEARANCE: Readonly<
  Record<string, { readonly icon: string; readonly color: string }>
> = {
  [BUILTIN_EXPLORER.id]: { icon: BUILTIN_EXPLORER.icon!, color: BUILTIN_EXPLORER.color! },
  [BUILTIN_REVIEWER.id]: { icon: BUILTIN_REVIEWER.icon!, color: BUILTIN_REVIEWER.color! },
  [BUILTIN_TESTER.id]: { icon: BUILTIN_TESTER.icon!, color: BUILTIN_TESTER.color! },
}

export function delegateAgentId(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const agent = (input as Record<string, unknown>)['agent']
  return typeof agent === 'string' && agent !== '' ? agent : undefined
}

export function delegateTaskLine(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const task = (input as Record<string, unknown>)['task']
  return typeof task === 'string' && task.trim() !== '' ? task.trim() : undefined
}

export function delegateAgentAppearance(
  agentId: string,
  agents: readonly AgentSummary[],
): { readonly icon?: string | undefined; readonly color?: string | undefined } {
  const summary = agents.find((item) => item.agentId === agentId)
  if (summary !== undefined) {
    return {
      ...(summary.icon !== undefined ? { icon: summary.icon } : {}),
      ...(summary.color !== undefined ? { color: summary.color } : {}),
    }
  }
  return BUILTIN_APPEARANCE[agentId] ?? {}
}

export function delegateAgentDisplayName(
  agentId: string,
  agents: readonly AgentSummary[],
  language: string,
  fallbackForId: (id: string) => string,
): string {
  return resolveAgentName(agents, agentId, language, fallbackForId(agentId))
}

export function childRunIdFromDelegateOutput(output: string): string | undefined {
  try {
    const parsed = JSON.parse(output) as Record<string, unknown>
    const id = parsed['childRunId']
    return typeof id === 'string' && id !== '' ? id : undefined
  } catch {
    return undefined
  }
}

/** 工具输出尚无 childRunId 时，按 agent + task 在活跃委派里找子运行。 */
export function matchDelegationRunId(
  view: SessionView | undefined,
  input: unknown,
): string | undefined {
  if (view === undefined) return undefined
  const agentId = delegateAgentId(input)
  const task = delegateTaskLine(input)
  if (agentId === undefined) return undefined
  const matches = view.delegations.filter((item) => item.agent.id === agentId)
  const narrowed =
    task === undefined
      ? matches
      : matches.filter((item) => item.task === task || item.task.trim() === task)
  if (narrowed.length === 0) return undefined
  const running = [...narrowed].reverse().find((item) => item.completed === undefined)
  if (running) return running.childRunId
  let latest = narrowed[0]!
  for (const item of narrowed) {
    if (item.createdAt >= latest.createdAt) latest = item
  }
  return latest.childRunId
}

export function resolveDelegateOpenRunId(
  view: SessionView | undefined,
  input: unknown,
  output: string | undefined,
): string | undefined {
  if (output !== undefined && output !== '') {
    const fromOutput = childRunIdFromDelegateOutput(output)
    if (fromOutput !== undefined) return fromOutput
  }
  return matchDelegationRunId(view, input)
}

export function delegationForRun(
  delegations: readonly DelegationView[] | undefined,
  runId: string,
): DelegationView | undefined {
  return delegations?.find((item) => item.childRunId === runId)
}

export const isDelegateTool = (name: string): boolean => name === DELEGATE_TOOL_NAME

const DELEGATE_RESULT_STATUSES = new Set<DelegationStatus>([
  'completed',
  'failed',
  'aborted',
  'needs_input',
  'limit_reached',
])

function statusFromDelegateOutput(output: string | undefined): DelegationStatus | undefined {
  if (output === undefined || output === '') return undefined
  try {
    const parsed = JSON.parse(output) as Record<string, unknown>
    const status = parsed['status']
    return typeof status === 'string' && DELEGATE_RESULT_STATUSES.has(status as DelegationStatus)
      ? (status as DelegationStatus)
      : undefined
  } catch {
    return undefined
  }
}

/** 紧凑委派卡的状态：委派视图优先，其次工具结果 JSON，最后看工具步骤状态。 */
export function delegationStatusForToolCall(
  view: SessionView,
  childRunId: string | undefined,
  tool: ToolCallView | undefined,
): DelegationStatus {
  if (childRunId !== undefined) {
    const delegation = delegationForRun(view.delegations, childRunId)
    if (delegation?.completed !== undefined) return delegation.completed.status
  }
  const fromOutput = statusFromDelegateOutput(
    tool?.output?.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'),
  )
  if (fromOutput !== undefined) return fromOutput
  if (tool?.status === 'failed') return 'failed'
  if (tool?.status === 'cancelled') return 'aborted'
  return 'running'
}
