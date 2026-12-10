/**
 * 设置类仓储（M11-06）：供应商、技能偏好、MCP 服务器与工具偏好。
 *
 * 从 `storage.ts` 原样搬出；预编译语句仍在创建时准备，事务与错误语义不变。
 */
import type Database from 'better-sqlite3'
import type { ProviderConfig } from '@cairn/protocol'
import { StorageError, StorageErrorCode, type SkillPref, type Storage } from '../../types.js'
import {
  toMcpServer,
  toMcpToolPref,
  toProvider,
  type McpServerRow,
  type McpToolPrefRow,
  type ProviderRow,
  type SkillPrefRow,
} from './row-mappers.js'

export interface SettingsStoresContext {
  readonly db: Database.Database
  readonly now: () => number
}

/** 供应商、技能偏好、MCP 服务器与工具偏好（公开签名见 `Storage`）。 */
export function createSettingsStores({
  db,
  now,
}: SettingsStoresContext): Pick<
  Storage,
  'providers' | 'skillPrefs' | 'mcpServers' | 'mcpToolPrefs'
> {
  const q = {
    providers: db.prepare<[], ProviderRow>('SELECT * FROM provider_configs ORDER BY position'),
    providerById: db.prepare<[string], ProviderRow>(
      'SELECT * FROM provider_configs WHERE provider_id = ?',
    ),
    deleteProviders: db.prepare('DELETE FROM provider_configs'),
    insertProvider: db.prepare(
      `INSERT INTO provider_configs
         (provider_id, position, kind, display_name, base_url, credential_ref, template, compat,
          models, catalog, updated_at)
       VALUES (@id, @position, @kind, @displayName, @baseUrl, @credentialRef, @template, @compat,
          @models, @catalog, @at)`,
    ),
    skillPref: db.prepare<[string, string, string], SkillPrefRow>(
      'SELECT * FROM skill_prefs WHERE scope = ? AND source = ? AND name = ?',
    ),
    skillPrefsByScope: db.prepare<[string], SkillPrefRow>(
      'SELECT * FROM skill_prefs WHERE scope = ? ORDER BY source, name',
    ),
    upsertSkillPref: db.prepare(
      `INSERT INTO skill_prefs (scope, source, name, enabled, pinned)
       VALUES (@scope, @source, @name, @enabled, @pinned)
       ON CONFLICT (scope, source, name) DO UPDATE SET
         enabled = excluded.enabled,
         pinned = excluded.pinned`,
    ),
    deleteSkillPref: db.prepare(
      'DELETE FROM skill_prefs WHERE scope = ? AND source = ? AND name = ?',
    ),
    mcpServers: db.prepare<[], McpServerRow>('SELECT * FROM mcp_servers ORDER BY created_at'),
    mcpServerById: db.prepare<[string], McpServerRow>(
      'SELECT * FROM mcp_servers WHERE server_id = ?',
    ),
    insertMcpServer: db.prepare(
      `INSERT INTO mcp_servers
         (server_id, name, kind, command, args, cwd, url, auth, header_name, credential_ref,
          env, enabled, created_at, updated_at)
       VALUES (@serverId, @name, @kind, @command, @args, @cwd, @url, @auth, @headerName,
          @credentialRef, @env, @enabled, @at, @at)`,
    ),
    updateMcpServer: db.prepare(
      `UPDATE mcp_servers SET
         name = @name, kind = @kind, command = @command, args = @args, cwd = @cwd,
         url = @url, auth = @auth, header_name = @headerName, credential_ref = @credentialRef,
         env = @env, enabled = @enabled, updated_at = @at
       WHERE server_id = @serverId`,
    ),
    deleteMcpServer: db.prepare('DELETE FROM mcp_servers WHERE server_id = ?'),
    mcpToolPrefs: db.prepare<[string], McpToolPrefRow>(
      'SELECT * FROM mcp_tool_prefs WHERE server_id = ? ORDER BY name',
    ),
    mcpToolPref: db.prepare<[string, string], McpToolPrefRow>(
      'SELECT * FROM mcp_tool_prefs WHERE server_id = ? AND name = ?',
    ),
    upsertMcpToolPref: db.prepare(
      `INSERT INTO mcp_tool_prefs (server_id, name, category, effect)
       VALUES (@serverId, @name, @category, @effect)
       ON CONFLICT (server_id, name) DO UPDATE SET
         category = excluded.category,
         effect = excluded.effect`,
    ),
    deleteMcpToolPrefs: db.prepare('DELETE FROM mcp_tool_prefs WHERE server_id = ?'),
  }

  const toSkillPref = (row: SkillPrefRow): SkillPref => ({
    scope: row.scope,
    source: row.source,
    name: row.name,
    enabled: row.enabled === 1,
    pinned: row.pinned === 1,
  })

  const replaceProviders = db.transaction((configs: readonly ProviderConfig[]) => {
    q.deleteProviders.run()
    const at = now()
    configs.forEach((config, position) => {
      if (q.providerById.get(config.id)) {
        throw new StorageError(StorageErrorCode.Conflict, { providerId: config.id })
      }
      q.insertProvider.run({
        id: config.id,
        position,
        kind: config.kind,
        displayName: config.displayName,
        baseUrl: config.baseUrl,
        credentialRef: config.credentialRef ?? null,
        template: config.template ?? null,
        compat: config.compat ? JSON.stringify(config.compat) : null,
        models: JSON.stringify(config.models),
        catalog: config.catalog ? JSON.stringify(config.catalog) : null,
        at,
      })
    })
  })

  return {
    providers: {
      list: () => q.providers.all().map(toProvider),
      get(providerId) {
        const row = q.providerById.get(providerId)
        return row && toProvider(row)
      },
      replaceAll: (configs) => replaceProviders(configs),
    },

    skillPrefs: {
      get(scope, source, name) {
        const row = q.skillPref.get(scope, source, name)
        return row && toSkillPref(row)
      },
      list: (scope) => q.skillPrefsByScope.all(scope).map(toSkillPref),
      set(pref) {
        q.upsertSkillPref.run({
          scope: pref.scope,
          source: pref.source,
          name: pref.name,
          enabled: pref.enabled ? 1 : 0,
          pinned: pref.pinned ? 1 : 0,
        })
        return toSkillPref(q.skillPref.get(pref.scope, pref.source, pref.name)!)
      },
      delete(scope, source, name) {
        q.deleteSkillPref.run(scope, source, name)
      },
    },

    mcpServers: {
      list: () => q.mcpServers.all().map(toMcpServer),
      get(serverId) {
        const row = q.mcpServerById.get(serverId)
        return row && toMcpServer(row)
      },
      create(input) {
        if (q.mcpServerById.get(input.serverId)) {
          throw new StorageError(StorageErrorCode.Conflict, { serverId: input.serverId })
        }
        q.insertMcpServer.run({
          serverId: input.serverId,
          name: input.name,
          kind: input.kind,
          command: input.command ?? null,
          args: JSON.stringify(input.args ?? []),
          cwd: input.cwd ?? null,
          url: input.url ?? null,
          auth: input.auth ?? 'none',
          headerName: input.headerName ?? null,
          credentialRef: input.credentialRef ?? null,
          env: JSON.stringify(input.env ?? []),
          enabled: input.enabled === false ? 0 : 1,
          at: now(),
        })
        return toMcpServer(q.mcpServerById.get(input.serverId)!)
      },
      update(serverId, patch) {
        const current = q.mcpServerById.get(serverId)
        if (!current) throw new StorageError(StorageErrorCode.NotFound, { serverId })
        const next = toMcpServer(current)
        q.updateMcpServer.run({
          serverId,
          name: patch.name ?? next.name,
          kind: patch.kind ?? next.kind,
          command: patch.command === undefined ? (next.command ?? null) : patch.command,
          args: JSON.stringify(patch.args ?? next.args),
          cwd: patch.cwd === undefined ? (next.cwd ?? null) : patch.cwd,
          url: patch.url === undefined ? (next.url ?? null) : patch.url,
          auth: patch.auth ?? next.auth,
          headerName: patch.headerName === undefined ? (next.headerName ?? null) : patch.headerName,
          credentialRef:
            patch.credentialRef === undefined ? (next.credentialRef ?? null) : patch.credentialRef,
          env: JSON.stringify(patch.env ?? next.env),
          enabled: (patch.enabled ?? next.enabled) ? 1 : 0,
          at: now(),
        })
        return toMcpServer(q.mcpServerById.get(serverId)!)
      },
      remove(serverId) {
        const { changes } = q.deleteMcpServer.run(serverId)
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { serverId })
        q.deleteMcpToolPrefs.run(serverId)
      },
    },

    mcpToolPrefs: {
      get(serverId, name) {
        const row = q.mcpToolPref.get(serverId, name)
        return row && toMcpToolPref(row)
      },
      list: (serverId) => q.mcpToolPrefs.all(serverId).map(toMcpToolPref),
      set(pref) {
        if (!q.mcpServerById.get(pref.serverId)) {
          throw new StorageError(StorageErrorCode.NotFound, { serverId: pref.serverId })
        }
        q.upsertMcpToolPref.run(pref)
        return toMcpToolPref(q.mcpToolPref.get(pref.serverId, pref.name)!)
      },
      deleteForServer(serverId) {
        q.deleteMcpToolPrefs.run(serverId)
      },
    },
  }
}
