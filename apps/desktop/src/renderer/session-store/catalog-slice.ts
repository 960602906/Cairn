import type { SkillSummary, SlashCommandSummary } from '@cairn/protocol'
import type { SessionActions, SliceContext } from './types.js'

export type CatalogActionKeys =
  | 'resolveMemory'
  | 'respondMemory'
  | 'listMemories'
  | 'updateMemory'
  | 'createMemory'
  | 'pinMemory'
  | 'deleteMemory'
  | 'getGithubStatus'
  | 'getCurrentGithubPr'
  | 'draftGithubPr'
  | 'createGithubPr'
  | 'fetchGithubItem'
  | 'getMemoryEmbeddingStatus'
  | 'testMemoryEmbedding'
  | 'listSkills'
  | 'listSlashCommands'
  | 'getSkill'
  | 'pickSkillSource'
  | 'installSkill'
  | 'installSkillFromUrl'
  | 'searchHubSkills'
  | 'searchHubMcp'
  | 'uninstallSkill'
  | 'setSkillEnabled'
  | 'listMcpServers'
  | 'getMcpServer'
  | 'addMcpServer'
  | 'updateMcpServer'
  | 'removeMcpServer'
  | 'reconnectMcpServer'
  | 'setMcpServerEnabled'
  | 'setMcpTool'
  | 'mcpLogs'
  | 'onMcpStatus'
  | 'refreshAgents'
  | 'refreshTeams'
  | 'getAgent'
  | 'delegationTargets'
  | 'saveAgentDraft'
  | 'publishAgent'
  | 'duplicateAgent'
  | 'archiveAgent'
  | 'unarchiveAgent'
  | 'deleteAgent'
  | 'agentVersions'
  | 'agentDiff'
  | 'exportAgent'
  | 'importAgent'
  | 'agentEffectiveConfig'
  | 'listTeams'
  | 'getTeam'
  | 'teamVersions'
  | 'saveTeamDraft'
  | 'publishTeam'
  | 'archiveTeam'
  | 'unarchiveTeam'
  | 'exportTeam'

export function createCatalogSlice({
  api,
  set,
  get,
  run,
}: SliceContext): Pick<SessionActions, CatalogActionKeys> {
  /** 技能列表按项目复用进行中的请求（`''` 表示不带项目）。 */
  const skillLoads = new Map<string, Promise<SkillSummary[] | undefined>>()
  /** 自定义命令列表按项目 / 工作区复用进行中的请求。 */
  const slashCommandLoads = new Map<string, Promise<SlashCommandSummary[] | undefined>>()

  return {
    async resolveMemory(memoryId, action) {
      const sessionId = get().activeSessionId
      if (sessionId === undefined) return false
      const result = await run(() => api.request('memory.respond', { sessionId, memoryId, action }))
      return result !== undefined
    },

    async respondMemory(memoryId, action, sessionId) {
      const target = sessionId ?? get().activeSessionId
      const result = await run(() =>
        api.request('memory.respond', {
          ...(target === undefined ? {} : { sessionId: target }),
          memoryId,
          action,
        }),
      )
      return result !== undefined
    },

    async listMemories(params) {
      const result = await run(() =>
        api.request('memory.list', {
          ...(params?.scope === undefined ? {} : { scope: params.scope }),
          ...(params?.status === undefined ? {} : { status: params.status }),
        }),
      )
      return result?.entries
    },

    async updateMemory(memoryId, content) {
      const result = await run(() => api.request('memory.update', { memoryId, content }))
      return result !== undefined
    },

    async createMemory(input) {
      const result = await run(() =>
        api.request('memory.create', {
          scope: input.scope,
          content: input.content,
          ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
          ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
          ...(input.importance === undefined ? {} : { importance: input.importance }),
        }),
      )
      return result?.entry
    },

    async pinMemory(memoryId, pinned) {
      const result = await run(() => api.request('memory.pin', { memoryId, pinned }))
      return result !== undefined
    },

    async deleteMemory(memoryId, sessionId) {
      const result = await run(() =>
        api.request('memory.delete', {
          memoryId,
          ...(sessionId === undefined ? {} : { sessionId }),
        }),
      )
      return result !== undefined
    },

    async getGithubStatus(sessionId) {
      return api.request('github.status', { sessionId })
    },

    async getCurrentGithubPr(sessionId) {
      return api.request('github.pr.current', { sessionId })
    },

    async draftGithubPr(sessionId, baseRef) {
      return api.request('github.pr.draft', {
        sessionId,
        ...(baseRef === undefined ? {} : { baseRef }),
      })
    },

    async createGithubPr(params) {
      return api.request('github.pr.create', params)
    },

    async fetchGithubItem(sessionId, ref) {
      return api.request('github.item.get', { sessionId, ref })
    },

    async getMemoryEmbeddingStatus() {
      return run(() => api.request('memory.embeddingStatus', {}))
    },

    async testMemoryEmbedding(model) {
      return run(() => api.request('memory.testEmbedding', { model }))
    },

    listSkills: async (projectId) => {
      const key = projectId ?? ''
      const inflight = skillLoads.get(key)
      if (inflight !== undefined) return inflight
      const request = run(() =>
        api.request('skill.list', projectId === undefined ? {} : { projectId }),
      )
        .then((result) => result?.skills)
        .finally(() => {
          skillLoads.delete(key)
        })
      skillLoads.set(key, request)
      return request
    },

    listSlashCommands: async (input = {}) => {
      const key = JSON.stringify(input)
      const inflight = slashCommandLoads.get(key)
      if (inflight !== undefined) return inflight
      const request = run(() => api.request('slashCommand.list', input))
        .then((result) => result?.commands)
        .finally(() => {
          slashCommandLoads.delete(key)
        })
      slashCommandLoads.set(key, request)
      return request
    },

    getSkill: (input) => run(() => api.request('skill.get', input)),

    pickSkillSource: async (kind) =>
      (await run(() => api.request('skill.pickSource', { kind })))?.source,

    installSkill: (source, confirm) =>
      run(() =>
        api.request('skill.install', confirm === undefined ? { source } : { source, confirm }),
      ),

    installSkillFromUrl: (url) => run(() => api.request('skill.installUrl', { url })),

    searchHubSkills: async (query) =>
      (
        await run(() =>
          api.request('hub.skills', query === undefined || query === '' ? {} : { query }),
        )
      )?.items,

    searchHubMcp: async (query) =>
      (
        await run(() =>
          api.request('hub.mcp', query === undefined || query === '' ? {} : { query }),
        )
      )?.items,

    uninstallSkill: async (name) =>
      (await run(() => api.request('skill.uninstall', { name }))) !== undefined,

    setSkillEnabled: (input) => run(() => api.request('skill.setEnabled', input)),

    listMcpServers: async () => (await run(() => api.request('mcp.list', {})))?.servers,

    getMcpServer: (serverId) => run(() => api.request('mcp.get', { serverId })),

    addMcpServer: (input) => run(() => api.request('mcp.add', input)),

    updateMcpServer: (serverId, server) =>
      run(() => api.request('mcp.update', { serverId, server })),

    removeMcpServer: async (serverId) =>
      (await run(() => api.request('mcp.remove', { serverId }))) !== undefined,

    reconnectMcpServer: (serverId) => run(() => api.request('mcp.reconnect', { serverId })),

    setMcpServerEnabled: (serverId, enabled) =>
      run(() => api.request('mcp.setEnabled', { serverId, enabled })),

    setMcpTool: (input) => run(() => api.request('mcp.setTool', input)),

    mcpLogs: async (serverId) => (await run(() => api.request('mcp.logs', { serverId })))?.logs,

    onMcpStatus: (listener) => api.on('mcp.status', listener),

    async refreshAgents(input) {
      const result = await run(() => api.request('agent.list', input ?? {}))
      if (!result) return undefined
      set({ agents: result.agents })
      return result.agents
    },

    async refreshTeams(includeArchived = false) {
      const result = await run(() =>
        api.request('team.list', includeArchived ? { includeArchived: true } : {}),
      )
      if (!result) return undefined
      set({ teams: result.teams })
      return result.teams
    },

    getAgent: (agentId, version) =>
      run(() =>
        api.request('agent.get', version === undefined ? { agentId } : { agentId, version }),
      ),

    delegationTargets: async (sessionId, selection) => {
      const params = {
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(selection?.agent === undefined ? {} : { agent: selection.agent }),
        ...(selection?.teamId === undefined ? {} : { teamId: selection.teamId }),
      }
      const result = await run(() => api.request('agent.delegationTargets', params))
      // 旧主进程或测试替身没有这个接口时返回 undefined，调用方不做过滤。
      if (!result || !Array.isArray(result.agentIds)) return undefined
      return { enabled: result.enabled === true, agentIds: result.agentIds }
    },

    saveAgentDraft: (definition) => run(() => api.request('agent.saveDraft', { definition })),

    publishAgent: (agentId) => run(() => api.request('agent.publish', { agentId })),

    duplicateAgent: (agentId) => run(() => api.request('agent.duplicate', { agentId })),

    archiveAgent: (agentId) => run(() => api.request('agent.archive', { agentId })),

    unarchiveAgent: (agentId) => run(() => api.request('agent.unarchive', { agentId })),

    deleteAgent: async (agentId) =>
      (await run(() => api.request('agent.delete', { agentId }))) !== undefined,

    agentVersions: async (agentId) =>
      (await run(() => api.request('agent.versions', { agentId })))?.versions,

    agentDiff: (agentId, from, to) => run(() => api.request('agent.diff', { agentId, from, to })),

    exportAgent: async (agentId, version) =>
      (
        await run(() =>
          api.request('agent.export', version === undefined ? { agentId } : { agentId, version }),
        )
      )?.markdown,

    importAgent: (markdown) => run(() => api.request('agent.import', { markdown })),

    agentEffectiveConfig: (agentId, sessionId) =>
      run(() =>
        api.request(
          'agent.effectiveConfig',
          sessionId === undefined ? { agentId } : { agentId, sessionId },
        ),
      ),

    listTeams: async (includeArchived) =>
      (
        await run(() =>
          api.request('team.list', includeArchived === true ? { includeArchived: true } : {}),
        )
      )?.teams,

    getTeam: (teamId, version) =>
      run(() => api.request('team.get', version === undefined ? { teamId } : { teamId, version })),

    teamVersions: async (teamId) =>
      (await run(() => api.request('team.versions', { teamId })))?.versions,

    saveTeamDraft: (definition) => run(() => api.request('team.saveDraft', { definition })),

    publishTeam: (teamId) => run(() => api.request('team.publish', { teamId })),

    archiveTeam: (teamId) => run(() => api.request('team.archive', { teamId })),

    unarchiveTeam: (teamId) => run(() => api.request('team.unarchive', { teamId })),

    exportTeam: async (teamId) => (await run(() => api.request('team.export', { teamId })))?.json,
  }
}
