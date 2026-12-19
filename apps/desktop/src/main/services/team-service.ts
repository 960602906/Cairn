/**
 * 团队模板（M7-09，多 Agent 协作 §15）：草稿、发布与在普通会话中选用。
 */
import { randomUUID } from 'node:crypto'
import {
  applyTeamToAgentDefinition,
  BUILTIN_TEAMS,
  validateAgentTeam,
  type TeamValidationContext,
} from '@cairn/core'
import {
  AgentTeam,
  RpcError,
  TeamDraft,
  type AgentDefinition,
  type AgentTeamDetail,
  type AgentTeamSummary,
  type AgentTeamVersionSummary,
  type SessionTeamBinding,
  type TeamDraftFields,
  type TeamDraftInput,
  type TeamSource,
  EventTypes,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import type { AgentService } from './agent-service.js'
import type { SessionEventService } from './event-service.js'
import type { SessionManager, SessionTeamResolution } from './session-manager.js'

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

export function createTeamService(options: TeamServiceOptions): TeamService {
  const { storage, events, agents, sessions } = options
  const createId = options.createId ?? randomUUID
  const now = options.now ?? Date.now

  /** 内置模板由代码提供，只读、版本随应用。 */
  const builtinOf = (teamId: string): AgentTeam | undefined =>
    BUILTIN_TEAMS.find((team) => team.id === teamId)

  const isReadonly = (teamId: string): boolean => builtinOf(teamId) !== undefined

  const requireRecord = (teamId: string) => {
    const record = storage.teams.get(teamId)
    if (!record) throw new RpcError(TeamErrorCode.NotFound, { teamId })
    return record
  }

  const publishedOf = (teamId: string, version?: number): AgentTeam | undefined => {
    const builtin = builtinOf(teamId)
    if (builtin) return version === undefined || version === builtin.version ? builtin : undefined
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
      if (event.type === EventTypes.SESSION_TEAM_CHANGED) binding = event.payload.team
    }
    return binding
  }

  const validationContextFor = (): TeamValidationContext => ({
    agent: (agentId) => {
      try {
        return agents.get({ agentId }).published
      } catch {
        return undefined
      }
    },
  })

  const publishedTeamWithCoordinator = (
    teamId: string,
  ): { team: AgentTeam; coordinator: AgentDefinition } | undefined => {
    const builtin = builtinOf(teamId) !== undefined
    const record = builtin ? undefined : storage.teams.get(teamId)
    if (!builtin && (!record || record.archived)) return undefined
    const team = publishedOf(teamId)
    if (!team) return undefined
    const coordinator = validationContextFor().agent(team.coordinator)
    if (!coordinator) return undefined
    return { team, coordinator }
  }

  const validate = (fields: TeamDraftFields) => validateAgentTeam(fields, validationContextFor())

  const sourceOf = (teamId: string): TeamSource =>
    builtinOf(teamId) !== undefined ? 'builtin' : 'user'

  const summaryOf = (
    teamId: string,
    fields: TeamDraftFields,
    draft: TeamDraft | undefined,
    published: AgentTeam | undefined,
  ): AgentTeamSummary => {
    const builtin = builtinOf(teamId) !== undefined
    const record = builtin ? undefined : storage.teams.get(teamId)
    return {
      teamId,
      source: sourceOf(teamId),
      name: fields.name,
      description: fields.description,
      pattern: fields.pattern,
      coordinator: fields.coordinator,
      members: [...fields.members],
      memberCount: fields.members.length,
      archived: record?.archived ?? false,
      status: published ? 'published' : 'draft',
      version: published?.version ?? 0,
      hasDraft: draft !== undefined,
      updatedAt: record?.updatedAt ?? 0,
    }
  }

  const detailOf = (teamId: string, version?: number): AgentTeamDetail => {
    const builtin = builtinOf(teamId) !== undefined
    const record = builtin ? undefined : requireRecord(teamId)
    const draft = builtin ? undefined : draftOf(teamId)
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
      const builtins = BUILTIN_TEAMS.map((team) => summaryOf(team.id, team, undefined, team))
      const teams = storage.teams.list().flatMap((record) => {
        if (!includeArchived && record.archived) return []
        const draft = draftOf(record.teamId)
        const published = publishedOf(record.teamId)
        const fields = draft ?? published
        return fields ? [summaryOf(record.teamId, fields, draft, published)] : []
      })
      return { teams: [...builtins, ...teams] }
    },

    get({ teamId, version }) {
      return detailOf(teamId, version)
    },

    versions({ teamId }) {
      const id = teamId
      const builtin = builtinOf(id)
      if (builtin) {
        return {
          versions: [
            {
              version: builtin.version,
              publishedAt: 0,
              name: builtin.name,
              description: builtin.description,
              pattern: builtin.pattern,
              memberCount: builtin.members.length,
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
      if (builtinOf(id) !== undefined) {
        throw new RpcError(TeamErrorCode.Readonly, { teamId: id })
      }
      const published = publishedOf(id)
      if (!published) throw new RpcError(TeamErrorCode.NotFound, { teamId: id })
      return { json: `${JSON.stringify(published, null, 2)}\n` }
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
