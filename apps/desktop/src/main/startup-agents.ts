/** 启动时创建 Agent 服务与项目信任模型（M13-05；从 startup.ts 拆出以保持单文件规模）。 */
import type { Storage } from '@cairn/storage'
import type { AgentDefinition, RunAgentRef } from '@cairn/protocol'
import { createAgentService, type AgentService } from './services/agent-service.js'
import { createWorkspaceTrustService } from './services/workspace-trust-service.js'

type AgentOptions = Parameters<typeof createAgentService>[0]

export interface StartupAgentsDeps {
  readonly storage: AgentOptions['storage']
  readonly events: AgentOptions['events']
  readonly skills: AgentOptions['skills']
  readonly mcp: AgentOptions['mcp']
  readonly models: AgentOptions['models']
  readonly safeMode: boolean
  readonly pluginBundles?: AgentOptions['pluginBundles']
}

export function createStartupAgents(deps: StartupAgentsDeps): { agents: AgentService } {
  const workspaceTrust = createWorkspaceTrustService({
    storage: deps.storage as Pick<Storage, 'projects' | 'sessions'>,
    safeMode: () => deps.safeMode,
  })
  const agents = createAgentService({
    storage: deps.storage,
    events: deps.events,
    skills: deps.skills,
    mcp: deps.mcp,
    models: deps.models,
    workspaceTrust,
    pluginBundles: deps.pluginBundles,
  })
  return { agents }
}

/** 把当前会话所属项目的受信任项目 Agent 并入当前 Agent 的委派名单（M13-05）。 */
export function withProjectAgents(
  definition: AgentDefinition,
  agents: Pick<AgentService, 'projectAgentIdsForSession'>,
  sessionId: string,
): AgentDefinition {
  const projectIds = agents.projectAgentIdsForSession(sessionId)
  if (projectIds.length === 0 || definition.delegation?.enabled !== true) return definition
  return {
    ...definition,
    delegation: {
      ...definition.delegation,
      allowedAgents: [...new Set([...definition.delegation.allowedAgents, ...projectIds])],
    },
  }
}

/** 会话当前 Agent 的定义：合并团队模板与受信任项目 Agent 的委派名单。 */
export function resolveSessionAgentWithProject(
  sessionId: string,
  ref: RunAgentRef,
  agents: Pick<AgentService, 'definition' | 'projectAgentIdsForSession'>,
  teams: {
    applySessionTeam(sessionId: string, definition: AgentDefinition): AgentDefinition
  },
): AgentDefinition | undefined {
  const definition = agents.definition(ref)
  return definition
    ? withProjectAgents(teams.applySessionTeam(sessionId, definition), agents, sessionId)
    : undefined
}
