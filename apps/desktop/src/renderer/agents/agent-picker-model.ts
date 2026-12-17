/**
 * Agent / 团队选择器的纯数据逻辑：可用性过滤、搜索、排序与条目类型。
 * 选择器主列表只展示内置工作模式与二级入口；自定义 Agent 与全部团队模板收进二级列表。
 */
import { BUILTIN_HIDDEN_AGENT_IDS, isExpertTeam } from '@cairn/core'
import type { AgentSummary, AgentTeamSummary, LocalizedText } from '@cairn/protocol'
import { matchesLocalizedQuery } from './model.js'

const HIDDEN_AGENT_ID_SET = new Set<string>(BUILTIN_HIDDEN_AGENT_IDS)

/** 可选的 Agent：已发布、未归档且有可运行的版本（隐藏内置子代理与专家）。 */
export function availableAgents(agents: readonly AgentSummary[]): AgentSummary[] {
  return agents.filter(
    (agent) =>
      !HIDDEN_AGENT_ID_SET.has(agent.agentId) &&
      !agent.archived &&
      agent.status === 'published' &&
      agent.version > 0,
  )
}

/** 可选的团队模板：已发布、未归档且有已发布版本。 */
export function availableTeams(teams: readonly AgentTeamSummary[]): AgentTeamSummary[] {
  return teams.filter((team) => !team.archived && team.status === 'published' && team.version > 0)
}

/**
 * 候选：内置的排在前面，自定义的随后；同一组里先按“最近使用”的先后，再保持列表顺序。
 * `query` 同时匹配两种语言的名称与描述和 id。
 */
export function pickerAgents(
  agents: readonly AgentSummary[],
  recent: readonly string[],
  query: string,
): AgentSummary[] {
  const rank = (agent: AgentSummary) => {
    const index = recent.indexOf(agent.agentId)
    return index === -1 ? recent.length : index
  }
  return availableAgents(agents)
    .filter((agent) => matchesLocalizedQuery(agent, agent.agentId, query))
    .map((agent, index) => ({
      agent,
      index,
      group: agent.source === 'builtin' ? 0 : 1,
      rank: rank(agent),
    }))
    .sort((a, b) => a.group - b.group || a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.agent)
}

/** 团队模板按列表顺序；`query` 匹配两种语言的名称、描述和 id。 */
export function pickerTeams(teams: readonly AgentTeamSummary[], query: string): AgentTeamSummary[] {
  return availableTeams(teams).filter((team) => matchesLocalizedQuery(team, team.teamId, query))
}

export type ComposerWorkMode = 'agent' | 'plan' | 'goal'
export type PickerView = 'main' | 'agents' | 'teams'
export type TeamGroup = 'common' | 'expert'

/** 选择器里的一条可操作项。二级入口不是最终选择，只负责切换列表。 */
export type PickerEntry =
  | {
      readonly kind: 'mode'
      readonly key: string
      readonly mode: ComposerWorkMode
      readonly group: 'agent'
    }
  | {
      readonly kind: 'agent'
      readonly key: string
      readonly agent: AgentSummary
      readonly group: 'agent'
    }
  | { readonly kind: 'agents-entry'; readonly key: string; readonly group: 'agent' }
  | { readonly kind: 'teams-entry'; readonly key: string; readonly group: 'teams' }
  | {
      readonly kind: 'team'
      readonly key: string
      readonly team: AgentTeamSummary
      readonly group: TeamGroup
    }

/** 当前绑定的团队；展示名称即可，不必等团队列表读回来。 */
export interface CurrentTeam {
  readonly teamId: string
  readonly name: LocalizedText
}

/** 把模板分成普通模板与专家团（成员全是内置专家且至少两位，与核心规则一致）。 */
export function groupTeams(teams: readonly AgentTeamSummary[]): {
  readonly common: AgentTeamSummary[]
  readonly expert: AgentTeamSummary[]
} {
  const common: AgentTeamSummary[] = []
  const expert: AgentTeamSummary[] = []
  for (const team of teams) {
    if (isExpertTeam({ pattern: team.pattern, members: team.members })) expert.push(team)
    else common.push(team)
  }
  return { common, expert }
}
