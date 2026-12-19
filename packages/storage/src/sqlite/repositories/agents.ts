/**
 * Agent 与团队仓储（M11-06）：定义、草稿、归档与版本。
 *
 * 从 `storage.ts` 原样搬出；预编译语句在创建时准备，错误语义不变。
 */
import type Database from 'better-sqlite3'
import { StorageError, StorageErrorCode, type Storage } from '../../types.js'
import {
  toAgent,
  toAgentTeam,
  toAgentTeamVersion,
  toAgentVersion,
  type AgentRow,
  type AgentTeamRow,
  type AgentTeamVersionRow,
  type AgentVersionRow,
} from './row-mappers.js'

export interface AgentsStoresContext {
  readonly db: Database.Database
  readonly now: () => number
}

/** Agent 定义与团队模板（公开签名见 `Storage`）。 */
export function createAgentsStores({
  db,
  now,
}: AgentsStoresContext): Pick<Storage, 'agents' | 'teams'> {
  const q = {
    agents: db.prepare<[], AgentRow>('SELECT * FROM agents ORDER BY created_at'),
    agentById: db.prepare<[string], AgentRow>('SELECT * FROM agents WHERE agent_id = ?'),
    insertAgent: db.prepare(
      `INSERT INTO agents (agent_id, source, archived, draft, created_at, updated_at)
       VALUES (@agentId, @source, 0, @draft, @at, @at)`,
    ),
    setAgentDraft: db.prepare(
      'UPDATE agents SET draft = @draft, updated_at = @at WHERE agent_id = @agentId',
    ),
    setAgentArchived: db.prepare(
      'UPDATE agents SET archived = @archived, updated_at = @at WHERE agent_id = @agentId',
    ),
    deleteAgent: db.prepare('DELETE FROM agents WHERE agent_id = ?'),
    deleteAgentVersions: db.prepare('DELETE FROM agent_versions WHERE agent_id = ?'),
    agentVersions: db.prepare<[string], AgentVersionRow>(
      'SELECT * FROM agent_versions WHERE agent_id = ? ORDER BY version',
    ),
    agentVersion: db.prepare<[string, number], AgentVersionRow>(
      'SELECT * FROM agent_versions WHERE agent_id = ? AND version = ?',
    ),
    insertAgentVersion: db.prepare(
      `INSERT INTO agent_versions (agent_id, version, definition, published_at)
       VALUES (@agentId, @version, @definition, @at)`,
    ),
    teams: db.prepare<[], AgentTeamRow>('SELECT * FROM agent_teams ORDER BY created_at'),
    teamById: db.prepare<[string], AgentTeamRow>('SELECT * FROM agent_teams WHERE team_id = ?'),
    insertTeam: db.prepare(
      `INSERT INTO agent_teams (team_id, archived, draft, created_at, updated_at)
       VALUES (@teamId, 0, @draft, @at, @at)`,
    ),
    setTeamDraft: db.prepare(
      'UPDATE agent_teams SET draft = @draft, updated_at = @at WHERE team_id = @teamId',
    ),
    setTeamArchived: db.prepare(
      'UPDATE agent_teams SET archived = @archived, updated_at = @at WHERE team_id = @teamId',
    ),
    deleteTeam: db.prepare('DELETE FROM agent_teams WHERE team_id = ?'),
    deleteTeamVersions: db.prepare('DELETE FROM agent_team_versions WHERE team_id = ?'),
    teamVersions: db.prepare<[string], AgentTeamVersionRow>(
      'SELECT * FROM agent_team_versions WHERE team_id = ? ORDER BY version',
    ),
    teamVersion: db.prepare<[string, number], AgentTeamVersionRow>(
      'SELECT * FROM agent_team_versions WHERE team_id = ? AND version = ?',
    ),
    insertTeamVersion: db.prepare(
      `INSERT INTO agent_team_versions (team_id, version, definition, published_at)
       VALUES (@teamId, @version, @definition, @at)`,
    ),
  }

  return {
    agents: {
      list: () => q.agents.all().map(toAgent),
      get(agentId) {
        const row = q.agentById.get(agentId)
        return row && toAgent(row)
      },
      create(input) {
        if (q.agentById.get(input.agentId)) {
          throw new StorageError(StorageErrorCode.Conflict, { agentId: input.agentId })
        }
        q.insertAgent.run({
          agentId: input.agentId,
          source: input.source,
          draft: input.draft === undefined ? null : JSON.stringify(input.draft),
          at: now(),
        })
        return toAgent(q.agentById.get(input.agentId)!)
      },
      saveDraft(agentId, draft) {
        if (!q.agentById.get(agentId)) {
          throw new StorageError(StorageErrorCode.NotFound, { agentId })
        }
        q.setAgentDraft.run({ agentId, draft: JSON.stringify(draft), at: now() })
        return toAgent(q.agentById.get(agentId)!)
      },
      clearDraft(agentId) {
        if (!q.agentById.get(agentId)) {
          throw new StorageError(StorageErrorCode.NotFound, { agentId })
        }
        q.setAgentDraft.run({ agentId, draft: null, at: now() })
        return toAgent(q.agentById.get(agentId)!)
      },
      setArchived(agentId, archived) {
        if (!q.agentById.get(agentId)) {
          throw new StorageError(StorageErrorCode.NotFound, { agentId })
        }
        q.setAgentArchived.run({ agentId, archived: archived ? 1 : 0, at: now() })
        return toAgent(q.agentById.get(agentId)!)
      },
      remove(agentId) {
        q.deleteAgentVersions.run(agentId)
        if (q.deleteAgent.run(agentId).changes === 0) {
          throw new StorageError(StorageErrorCode.NotFound, { agentId })
        }
      },
      versions: (agentId) => q.agentVersions.all(agentId).map(toAgentVersion),
      version(agentId, version) {
        const row = q.agentVersion.get(agentId, version)
        return row && toAgentVersion(row)
      },
      addVersion(input) {
        if (!q.agentById.get(input.agentId)) {
          throw new StorageError(StorageErrorCode.NotFound, { agentId: input.agentId })
        }
        if (q.agentVersion.get(input.agentId, input.version)) {
          throw new StorageError(StorageErrorCode.Conflict, {
            agentId: input.agentId,
            version: input.version,
          })
        }
        q.insertAgentVersion.run({
          agentId: input.agentId,
          version: input.version,
          definition: JSON.stringify(input.definition),
          at: now(),
        })
        return toAgentVersion(q.agentVersion.get(input.agentId, input.version)!)
      },
    },

    teams: {
      list: () => q.teams.all().map(toAgentTeam),
      get(teamId) {
        const row = q.teamById.get(teamId)
        return row && toAgentTeam(row)
      },
      create(input) {
        if (q.teamById.get(input.teamId)) {
          throw new StorageError(StorageErrorCode.Conflict, { teamId: input.teamId })
        }
        q.insertTeam.run({
          teamId: input.teamId,
          draft: input.draft === undefined ? null : JSON.stringify(input.draft),
          at: now(),
        })
        return toAgentTeam(q.teamById.get(input.teamId)!)
      },
      saveDraft(teamId, draft) {
        if (!q.teamById.get(teamId)) {
          throw new StorageError(StorageErrorCode.NotFound, { teamId })
        }
        q.setTeamDraft.run({ teamId, draft: JSON.stringify(draft), at: now() })
        return toAgentTeam(q.teamById.get(teamId)!)
      },
      clearDraft(teamId) {
        if (!q.teamById.get(teamId)) {
          throw new StorageError(StorageErrorCode.NotFound, { teamId })
        }
        q.setTeamDraft.run({ teamId, draft: null, at: now() })
        return toAgentTeam(q.teamById.get(teamId)!)
      },
      setArchived(teamId, archived) {
        if (!q.teamById.get(teamId)) {
          throw new StorageError(StorageErrorCode.NotFound, { teamId })
        }
        q.setTeamArchived.run({ teamId, archived: archived ? 1 : 0, at: now() })
        return toAgentTeam(q.teamById.get(teamId)!)
      },
      remove(teamId) {
        q.deleteTeamVersions.run(teamId)
        if (q.deleteTeam.run(teamId).changes === 0) {
          throw new StorageError(StorageErrorCode.NotFound, { teamId })
        }
      },
      versions: (teamId) => q.teamVersions.all(teamId).map(toAgentTeamVersion),
      version(teamId, version) {
        const row = q.teamVersion.get(teamId, version)
        return row && toAgentTeamVersion(row)
      },
      addVersion(input) {
        if (!q.teamById.get(input.teamId)) {
          throw new StorageError(StorageErrorCode.NotFound, { teamId: input.teamId })
        }
        if (q.teamVersion.get(input.teamId, input.version)) {
          throw new StorageError(StorageErrorCode.Conflict, {
            teamId: input.teamId,
            version: input.version,
          })
        }
        q.insertTeamVersion.run({
          teamId: input.teamId,
          version: input.version,
          definition: JSON.stringify(input.definition),
          at: now(),
        })
        return toAgentTeamVersion(q.teamVersion.get(input.teamId, input.version)!)
      },
    },
  }
}
