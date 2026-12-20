/** AgentService 与项目级 Agent 加载器之间的桥接（M13-05；保持 agent-service.ts 在 800 行内）。 */
import type { AgentDefinition } from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import {
  createProjectAgentLoader,
  isProjectAgentId,
  parseProjectAgentId,
  syncProjectAgentSnapshot,
  type ProjectAgentEntry,
  type ProjectAgentLoader,
} from './agent-project-loader.js'
import type { WorkspaceTrustCommands } from './workspace-trust-service.js'

export interface AgentProjectBridgeOptions {
  readonly storage: Pick<Storage, 'agents' | 'sessions'> & {
    readonly projects?: Pick<Storage, 'projects'>['projects'] | undefined
  }
  readonly workspaceTrust: WorkspaceTrustCommands
  readonly now: () => number
  readonly isBuiltin: (agentId: string) => boolean
}

export interface AgentProjectBridge {
  readonly loader: ProjectAgentLoader
  readonly sync: (entry: ProjectAgentEntry) => AgentDefinition
  readonly entriesFor: (input: {
    readonly sessionId?: string | undefined
    readonly projectId?: string | undefined
  }) => ProjectAgentEntry[]
  readonly meta: (
    agentId: string,
  ) => { projectId: string; filePath: string; shadowed: boolean } | Record<string, never>
  readonly readonlyAgent: (agentId: string) => boolean
  readonly ensure: (agentId: string) => void
}

export function createAgentProjectBridge(options: AgentProjectBridgeOptions): AgentProjectBridge {
  const loader = createProjectAgentLoader({
    storage: options.storage,
    workspaceTrust: options.workspaceTrust,
  })
  const sync = (entry: ProjectAgentEntry): AgentDefinition =>
    syncProjectAgentSnapshot(options.storage, entry, options.now())
  const entriesFor = (input: {
    readonly sessionId?: string | undefined
    readonly projectId?: string | undefined
  }): ProjectAgentEntry[] =>
    input.sessionId !== undefined
      ? loader.listForSession(input.sessionId)
      : input.projectId !== undefined
        ? loader.listForProject(input.projectId)
        : []
  const meta = (
    agentId: string,
  ): { projectId: string; filePath: string; shadowed: boolean } | Record<string, never> => {
    const parsed = parseProjectAgentId(agentId)
    if (!parsed) return {}
    const entry = loader.listForProject(parsed.projectId).find((item) => item.agentId === agentId)
    return {
      projectId: parsed.projectId,
      filePath: entry?.filePath ?? `.cairn/agents/${parsed.slug}.md`,
      shadowed: false,
    }
  }
  const readonlyAgent = (agentId: string): boolean =>
    options.isBuiltin(agentId) || isProjectAgentId(agentId)
  const ensure = (agentId: string): void => {
    if (!isProjectAgentId(agentId) || options.storage.agents.get(agentId)) return
    const parsed = parseProjectAgentId(agentId)
    if (!parsed) return
    const entry = loader.findForProject(parsed.projectId, agentId)
    if (entry) sync(entry)
  }
  return { loader, sync, entriesFor, meta, readonlyAgent, ensure }
}
