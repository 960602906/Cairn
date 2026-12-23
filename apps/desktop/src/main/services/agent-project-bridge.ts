/** AgentService 与项目级 Agent 加载器之间的桥接（M13-05；保持 agent-service.ts 在 800 行内）。 */
import type { AgentDefinition } from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import {
  createProjectAgentLoader,
  isProjectAgentId,
  parseProjectAgentId,
  syncPluginAgentSnapshot,
  syncProjectAgentSnapshot,
  type ProjectAgentEntry,
  type ProjectAgentLoader,
} from './agent-project-loader.js'
import type { PluginBundleService } from './plugin-bundle-service.js'
import {
  activeBundlesOf,
  isPluginAgentId,
  loadPluginAgents,
  parsePluginAgentId,
  type PluginAgentEntry,
} from './plugin-bundle-contributions.js'
import type { WorkspaceTrustCommands } from './workspace-trust-service.js'

export interface AgentProjectBridgeOptions {
  readonly storage: Pick<Storage, 'agents' | 'sessions'> & {
    readonly projects?: Pick<Storage, 'projects'>['projects'] | undefined
  }
  readonly workspaceTrust: WorkspaceTrustCommands
  readonly now: () => number
  readonly isBuiltin: (agentId: string) => boolean
  readonly pluginBundles?: Pick<PluginBundleService, 'activeBundles'> | undefined
}

export interface AgentProjectBridge {
  readonly loader: ProjectAgentLoader
  readonly sync: (entry: ProjectAgentEntry) => AgentDefinition
  readonly syncPlugin: (entry: PluginAgentEntry) => AgentDefinition
  readonly entriesFor: (input: {
    readonly sessionId?: string | undefined
    readonly projectId?: string | undefined
  }) => ProjectAgentEntry[]
  readonly pluginEntriesFor: (input: {
    readonly sessionId?: string | undefined
    readonly projectId?: string | undefined
  }) => PluginAgentEntry[]
  readonly meta: (
    agentId: string,
  ) => { projectId: string; filePath: string; shadowed: boolean } | Record<string, never>
  readonly pluginMeta: (
    agentId: string,
    projectId?: string,
  ) => { filePath: string; shadowed: boolean } | Record<string, never>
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
  const syncPlugin = (entry: PluginAgentEntry): AgentDefinition =>
    syncPluginAgentSnapshot(options.storage, entry, options.now())
  const pluginEntriesFor = (input: {
    readonly sessionId?: string | undefined
    readonly projectId?: string | undefined
  }): PluginAgentEntry[] => {
    const projectId =
      input.projectId ??
      (input.sessionId === undefined
        ? undefined
        : options.storage.sessions.get(input.sessionId)?.projectId)
    return loadPluginAgents(activeBundlesOf(options.pluginBundles, projectId))
  }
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
  const pluginMeta = (
    agentId: string,
    projectId?: string,
  ): { filePath: string; shadowed: boolean } | Record<string, never> => {
    const parsed = parsePluginAgentId(agentId)
    if (!parsed) return {}
    const entry = pluginEntriesFor({ projectId }).find((item) => item.agentId === agentId)
    return {
      filePath: entry?.filePath ?? `plugin:${parsed.pluginId}:agents/${parsed.slug}.md`,
      shadowed: false,
    }
  }
  const readonlyAgent = (agentId: string): boolean =>
    options.isBuiltin(agentId) || isProjectAgentId(agentId) || isPluginAgentId(agentId)
  const ensure = (agentId: string): void => {
    if (isPluginAgentId(agentId)) {
      const parsed = parsePluginAgentId(agentId)
      if (!parsed) return
      const entry = pluginEntriesFor({ projectId: parsed.pluginId }).find(
        (item) => item.agentId === agentId,
      )
      if (entry) syncPlugin(entry)
      return
    }
    if (!isProjectAgentId(agentId) || options.storage.agents.get(agentId)) return
    const parsed = parseProjectAgentId(agentId)
    if (!parsed) return
    const entry = loader.findForProject(parsed.projectId, agentId)
    if (entry) sync(entry)
  }
  return {
    loader,
    sync,
    syncPlugin,
    entriesFor,
    pluginEntriesFor,
    meta,
    pluginMeta,
    readonlyAgent,
    ensure,
  }
}
