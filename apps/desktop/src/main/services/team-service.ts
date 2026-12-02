/**
 * 团队模板（M7-09，多 Agent 协作 §15）：草稿、发布与在普通会话中选用。
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  agentForTeamValidation,
  applyTeamToAgentDefinition,
  isBuiltinAgentId,
  OFFICIAL_DELEGATION_AGENT_IDS,
  teamPluginAgentTeam,
  teamSourceFromOrigin,
  validateAgentTeam,
  type TeamValidationContext,
} from '@cairn/core'
import {
  AgentTeam,
  RpcError,
  TEAM_PLUGIN_SCHEMA_VERSION,
  TEAM_PLUGIN_TYPE,
  TeamDraft,
  type AgentDefinition,
  type AgentTeamDetail,
  type AgentTeamSummary,
  type AgentTeamVersionSummary,
  type SessionTeamBinding,
  type TeamDraftFields,
  type TeamDraftInput,
  type TeamPluginBundledAgent,
  type TeamPluginManifest,
  type TeamSource,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import { pickAgentDraftFields, type AgentService } from './agent-service.js'
import type { SessionEventService } from './event-service.js'
import type { SessionManager, SessionTeamResolution } from './session-manager.js'
import type { TeamPluginService } from './team-plugins/team-plugin-service.js'

export const TeamErrorCode = {
  NotFound: 'team.not_found',
  NoDraft: 'team.no_draft',
  Invalid: 'team.invalid',
  Readonly: 'team.readonly',
} as const

export interface TeamServiceOptions {
  readonly storage: Pick<Storage, 'teams' | 'sessions' | 'projects'>
  readonly events: Pick<SessionEventService, 'publish' | 'readAfter'>
  readonly agents: Pick<AgentService, 'get'>
  readonly plugins: Pick<TeamPluginService, 'list' | 'get'>
  readonly sessions: Pick<SessionManager, 'refreshTeam'>
  readonly createId?: () => string
  readonly now?: () => number
}

/** 界面可调用的团队模板命令。 */
export interface TeamCommands {
  list(input: { includeArchived?: boolean | undefined }): { teams: AgentTeamSummary[] }
  get(input: { teamId: string; version?: number | undefined }): AgentTeamDetail
  versions(input: { teamId: string }): { versions: AgentTeamVersionSummary[] }
  saveDraft(input: { definition: TeamDraftInput }): AgentTeamDetail
  publish(input: { teamId: string }): AgentTeamDetail
  archive(input: { teamId: string }): AgentTeamDetail
  unarchive(input: { teamId: string }): AgentTeamDetail
  export(input: { teamId: string }): { json: string }
}

export interface TeamService extends TeamCommands {
  resolveTeam(teamId: string): SessionTeamResolution | undefined
  definitionForTeam(teamId: string): AgentDefinition | undefined
  applySessionTeam(sessionId: string, definition: AgentDefinition): AgentDefinition
}

const canonicalJson = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalJson)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalJson(item)]),
    )
  }
  return value
}

export const teamDraftHash = (fields: TeamDraftFields): string =>
  createHash('sha256')
    .update(JSON.stringify(canonicalJson(fields)))
    .digest('hex')

const referencedAgentIds = (team: TeamDraftFields): string[] => {
  const ids = new Set([team.coordinator, ...team.members])
  if (team.reviewLoop) {
    ids.add(team.reviewLoop.maker)
    ids.add(team.reviewLoop.checker)
  }
  for (const stage of team.pipeline ?? []) ids.add(stage.agent)
  return [...ids]
}

export function createTeamService(options: TeamServiceOptions): TeamService {
  const { storage, events, agents, sessions, plugins } = options
  const createId = options.createId ?? randomUUID
  const now = options.now ?? Date.now

  const pluginOf = (teamId: string) => {
    const manifest = plugins.get(teamId)
    return manifest === undefined
      ? undefined
      : { manifest, team: teamPluginAgentTeam(manifest), source: pluginSourceOf(teamId) }
  }

  const pluginListed = () => plugins.list().plugins

  const pluginSourceOf = (teamId: string): TeamSource | undefined => {
    const listed = pluginListed().find((item) => item.id === teamId)
    return listed === undefined ? undefined : teamSourceFromOrigin(listed.origin)
  }

  const isReadonly = (teamId: string): boolean => pluginOf(teamId) !== undefined

  const requireRecord = (teamId: string) => {
    const record = storage.teams.get(teamId)
    if (!record) throw new RpcError(TeamErrorCode.NotFound, { teamId })
    return record
  }

  const publishedOf = (teamId: string, version?: number): AgentTeam | undefined => {
    const plugin = pluginOf(teamId)
    if (plugin) {
      return version === undefined || version === plugin.team.version ? plugin.team : undefined
    }
    const versions = storage.teams.versions(teamId)
    const wanted =
      version === undefined ? versions.at(-1) : versions.find((v) => v.version === version)
    return wanted ? AgentTeam.parse(wanted.definition) : undefined
  }

  const draftOf = (teamId: string): TeamDraft | undefined => {
    const record = storage.teams.get(teamId)
    if (!record || record.draft === undefined) return undefined
    return TeamDraft.parse(record.draft)
  }

  const latestTeamBinding = (sessionId: string): SessionTeamBinding | undefined => {
    let binding: SessionTeamBinding | undefined
    for (const event of events.readAfter(sessionId, 0)) {
      if (event.type === 'session.team.changed') binding = event.payload.team
    }
    return binding
  }

  const installedDelegationAgentIds = (): string[] =>
    OFFICIAL_DELEGATION_AGENT_IDS.filter((agentId) => {
      try {
        agents.get({ agentId })
        return true
      } catch {
        return false
      }
    })

  const validationContextFor = (fields: TeamDraftFields): TeamValidationContext => {
    const delegationContextAgentIds = [
      ...new Set([...referencedAgentIds(fields), ...installedDelegationAgentIds()]),
    ]
    const resolve = (agentId: string): AgentDefinition | undefined => {
      try {
        return agents.get({ agentId }).published
      } catch {
        return undefined
      }
    }
    return {
      agent: (agentId) => agentForTeamValidation(agentId, resolve, delegationContextAgentIds),
    }
  }

  const publishedTeamWithCoordinator = (
    teamId: string,
  ): { team: AgentTeam; coordinator: AgentDefinition } | undefined => {
    const plugin = pluginOf(teamId)
    const record = plugin ? undefined : storage.teams.get(teamId)
    if (!plugin && (!record || record.archived)) return undefined
    const team = publishedOf(teamId)
    if (!team) return undefined
    const coordinator = validationContextFor(team).agent(team.coordinator)
    if (!coordinator) return undefined
    return { team, coordinator }
  }

  const validate = (fields: TeamDraftFields) =>
    validateAgentTeam(fields, validationContextFor(fields))

  const sourceOf = (teamId: string): TeamSource => {
    const pluginSource = pluginSourceOf(teamId)
    if (pluginSource) return pluginSource
    return 'user'
  }

  const summaryOf = (
    teamId: string,
    fields: TeamDraftFields,
    draft: TeamDraft | undefined,
    published: AgentTeam | undefined,
  ): AgentTeamSummary => {
    const plugin = pluginOf(teamId)
    const record = plugin ? undefined : storage.teams.get(teamId)
    return {
      teamId,
      source: sourceOf(teamId),
      name: fields.name,
      description: fields.description,
      pattern: fields.pattern,
      coordinator: fields.coordinator,
      memberCount: fields.members.length,
      archived: record?.archived ?? false,
      status: published ? 'published' : 'draft',
      version: published?.version ?? 0,
      hasDraft: draft !== undefined,
      updatedAt: record?.updatedAt ?? 0,
    }
  }

  const detailOf = (teamId: string, version?: number): AgentTeamDetail => {
    const plugin = pluginOf(teamId)
    const record = plugin ? undefined : requireRecord(teamId)
    const draft = plugin ? undefined : draftOf(teamId)
    const published = publishedOf(teamId, version)
    if (version !== undefined && !published) {
      throw new RpcError(TeamErrorCode.NotFound, { teamId, version })
    }
    const fields = draft ?? published
    if (!fields) throw new RpcError(TeamErrorCode.NotFound, { teamId })
    return {
      teamId,
      source: sourceOf(teamId),
      archived: record?.archived ?? false,
      ...(draft ? { draft } : {}),
      ...(published ? { published } : {}),
      validation: validate(fields),
    }
  }

  return {
    list({ includeArchived = false }) {
      const fromPlugins = pluginListed().map((plugin) => {
        const manifest = plugins.get(plugin.id)
        if (!manifest) return summaryOf(plugin.id, plugin.team, undefined, undefined)
        const team = teamPluginAgentTeam(manifest)
        return summaryOf(plugin.id, plugin.team, undefined, team)
      })
      const teams = storage.teams.list().flatMap((record) => {
        if (!includeArchived && record.archived) return []
        const draft = draftOf(record.teamId)
        const published = publishedOf(record.teamId)
        const fields = draft ?? published
        return fields ? [summaryOf(record.teamId, fields, draft, published)] : []
      })
      return { teams: [...fromPlugins, ...teams] }
    },

    get({ teamId, version }) {
      return detailOf(teamId, version)
    },

    versions({ teamId }) {
      const id = teamId
      const plugin = plugins.get(id)
      if (plugin) {
        const team = teamPluginAgentTeam(plugin)
        return {
          versions: [
            {
              version: team.version,
              publishedAt: 0,
              name: team.name,
              description: team.description,
              pattern: team.pattern,
              memberCount: team.members.length,
            },
          ],
        }
      }
      requireRecord(id)
      const versions = storage.teams.versions(id).map((entry) => {
        const team = AgentTeam.parse(entry.definition)
        return {
          version: team.version,
          publishedAt: team.createdAt,
          name: team.name,
          description: team.description,
          pattern: team.pattern,
          memberCount: team.members.length,
        }
      })
      return { versions }
    },

    saveDraft({ definition }) {
      const { id, ...fields } = definition
      const teamId =
        id ??
        `user.team-${
          (fields.name['en-US'] ?? fields.name['zh-CN'] ?? 'team')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 40) || 'team'
        }-${createId()}`
      const draft: TeamDraft = { id: teamId, ...fields }
      if (isReadonly(teamId)) throw new RpcError(TeamErrorCode.Readonly, { teamId })
      if (!storage.teams.get(teamId)) {
        storage.teams.create({ teamId, draft })
      } else {
        storage.teams.saveDraft(teamId, draft)
      }
      return detailOf(teamId)
    },

    publish({ teamId }) {
      if (isReadonly(teamId)) throw new RpcError(TeamErrorCode.Readonly, { teamId })
      const record = requireRecord(teamId)
      const fields = draftOf(teamId)
      if (!fields) throw new RpcError(TeamErrorCode.NoDraft, { teamId })
      const validation = validate(fields)
      if (!validation.ok) {
        throw new RpcError(TeamErrorCode.Invalid, {
          teamId,
          issues: validation.errors.map((entry) => entry.code).join(','),
        })
      }
      const version = (storage.teams.versions(teamId).at(-1)?.version ?? 0) + 1
      storage.teams.addVersion({
        teamId,
        version,
        definition: {
          ...fields,
          id: teamId,
          version,
          createdAt: record.createdAt,
          updatedAt: now(),
          schemaVersion: 1,
        },
      })
      storage.teams.clearDraft(teamId)
      sessions.refreshTeam(teamId)
      return detailOf(teamId)
    },

    archive({ teamId }) {
      if (isReadonly(teamId)) throw new RpcError(TeamErrorCode.Readonly, { teamId })
      requireRecord(teamId)
      storage.teams.setArchived(teamId, true)
      return detailOf(teamId)
    },

    unarchive({ teamId }) {
      if (isReadonly(teamId)) throw new RpcError(TeamErrorCode.Readonly, { teamId })
      requireRecord(teamId)
      storage.teams.setArchived(teamId, false)
      return detailOf(teamId)
    },

    export({ teamId }) {
      const id = teamId
      if (pluginOf(id) !== undefined) {
        throw new RpcError(TeamErrorCode.Readonly, { teamId: id })
      }
      const published = publishedOf(id)
      if (!published) throw new RpcError(TeamErrorCode.NotFound, { teamId: id })
      const {
        id: _id,
        version,
        createdAt: _c,
        updatedAt: _u,
        schemaVersion: _s,
        ...team
      } = published
      const bundled: TeamPluginBundledAgent[] = []
      for (const agentId of referencedAgentIds(team)) {
        if (isBuiltinAgentId(agentId)) continue
        try {
          const detail = agents.get({ agentId })
          if (!detail.published) continue
          bundled.push({ id: agentId, ...pickAgentDraftFields(detail.published) })
        } catch {
          continue
        }
      }
      const manifest: TeamPluginManifest = {
        schemaVersion: TEAM_PLUGIN_SCHEMA_VERSION,
        type: TEAM_PLUGIN_TYPE,
        id: id.startsWith('user.') ? id.slice('user.'.length) : id,
        name: team.name['en-US'] ?? team.name['zh-CN'] ?? id,
        version: String(version),
        team,
        ...(bundled.length > 0 ? { agents: bundled } : {}),
      }
      return { json: `${JSON.stringify(manifest, null, 2)}\n` }
    },

    resolveTeam(teamId) {
      const resolved = publishedTeamWithCoordinator(teamId)
      if (!resolved) return undefined
      const id = teamId
      return {
        team: {
          teamId: id,
          name: resolved.team.name,
          version: resolved.team.version,
          pattern: resolved.team.pattern,
        },
        coordinator: { id: resolved.coordinator.id, version: resolved.coordinator.version },
      }
    },

    definitionForTeam(teamId) {
      const resolved = publishedTeamWithCoordinator(teamId)
      return resolved && applyTeamToAgentDefinition(resolved.coordinator, resolved.team)
    },

    applySessionTeam(sessionId, definition) {
      const session = storage.sessions.get(sessionId)
      if (!session) return definition
      if (session.kind !== 'normal') return definition
      const binding = latestTeamBinding(sessionId)
      if (binding === undefined) return definition
      const team = publishedOf(binding.teamId)
      return team ? applyTeamToAgentDefinition(definition, team) : definition
    },
  }
}
