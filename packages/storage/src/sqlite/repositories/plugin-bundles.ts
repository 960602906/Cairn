/**
 * 统一声明式插件包仓储（ADR-0072，M16-01）。
 */
import type { PluginSourceType, PluginTrustState } from '@cairn/protocol'
import {
  StorageError,
  StorageErrorCode,
  type PluginBundleRecord,
  type Storage,
} from '../../types.js'
import type { SqliteContext } from './context.js'

interface PluginBundleRow {
  readonly plugin_id: string
  readonly version: string
  readonly name: string
  readonly description: string
  readonly license: string | null
  readonly source_type: PluginSourceType
  readonly source_ref: string
  readonly install_path: string
  readonly content_sha256: string
  readonly trusted_sha256: string | null
  readonly trust_state: PluginTrustState
  readonly enabled_global: number
  readonly installed_at: number
  readonly updated_at: number
}

interface OverrideRow {
  readonly project_id: string
  readonly plugin_id: string
  readonly enabled: number
}

const toRecord = (row: PluginBundleRow): PluginBundleRecord => ({
  pluginId: row.plugin_id,
  version: row.version,
  name: row.name,
  description: row.description,
  ...(row.license === null ? {} : { license: row.license }),
  sourceType: row.source_type,
  sourceRef: row.source_ref,
  installPath: row.install_path,
  contentSha256: row.content_sha256,
  ...(row.trusted_sha256 === null ? {} : { trustedSha256: row.trusted_sha256 }),
  trustState: row.trust_state,
  enabledGlobal: row.enabled_global !== 0,
  installedAt: row.installed_at,
  updatedAt: row.updated_at,
})

export function createPluginBundlesStore({
  db,
  now,
  projectExists,
}: SqliteContext): Pick<Storage, 'pluginBundles'> {
  const q = {
    get: db.prepare<[string], PluginBundleRow>('SELECT * FROM plugin_bundles WHERE plugin_id = ?'),
    list: db.prepare<[], PluginBundleRow>('SELECT * FROM plugin_bundles ORDER BY installed_at ASC'),
    upsert: db.prepare(
      `INSERT INTO plugin_bundles (
         plugin_id, version, name, description, license, source_type, source_ref,
         install_path, content_sha256, trusted_sha256, trust_state, enabled_global,
         installed_at, updated_at
       ) VALUES (
         @pluginId, @version, @name, @description, @license, @sourceType, @sourceRef,
         @installPath, @contentSha256, @trustedSha256, @trustState, @enabledGlobal,
         @installedAt, @updatedAt
       )
       ON CONFLICT(plugin_id) DO UPDATE SET
         version = excluded.version,
         name = excluded.name,
         description = excluded.description,
         license = excluded.license,
         source_type = excluded.source_type,
         source_ref = excluded.source_ref,
         install_path = excluded.install_path,
         content_sha256 = excluded.content_sha256,
         trusted_sha256 = excluded.trusted_sha256,
         trust_state = excluded.trust_state,
         enabled_global = excluded.enabled_global,
         updated_at = excluded.updated_at`,
    ),
    setEnabledGlobal: db.prepare(
      'UPDATE plugin_bundles SET enabled_global = ?, updated_at = ? WHERE plugin_id = ?',
    ),
    setTrust: db.prepare(
      'UPDATE plugin_bundles SET trust_state = ?, trusted_sha256 = ?, updated_at = ? WHERE plugin_id = ?',
    ),
    del: db.prepare('DELETE FROM plugin_bundles WHERE plugin_id = ?'),
    getOverride: db.prepare<[string, string], OverrideRow>(
      'SELECT * FROM project_plugin_overrides WHERE project_id = ? AND plugin_id = ?',
    ),
    listOverrides: db.prepare<[string], OverrideRow>(
      'SELECT * FROM project_plugin_overrides WHERE project_id = ?',
    ),
    upsertOverride: db.prepare(
      `INSERT INTO project_plugin_overrides (project_id, plugin_id, enabled, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id, plugin_id) DO UPDATE SET
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
    ),
  }

  return {
    pluginBundles: {
      get(pluginId) {
        const row = q.get.get(pluginId)
        return row === undefined ? undefined : toRecord(row)
      },
      list() {
        return q.list.all().map(toRecord)
      },
      upsert(input) {
        const existing = q.get.get(input.pluginId)
        const at = now()
        const installedAt = existing?.installed_at ?? at
        q.upsert.run({
          pluginId: input.pluginId,
          version: input.version,
          name: input.name,
          description: input.description,
          license: input.license ?? null,
          sourceType: input.sourceType,
          sourceRef: input.sourceRef,
          installPath: input.installPath,
          contentSha256: input.contentSha256,
          trustedSha256: input.trustedSha256 ?? null,
          trustState: input.trustState,
          enabledGlobal: input.enabledGlobal ? 1 : 0,
          installedAt,
          updatedAt: at,
        })
        return toRecord(q.get.get(input.pluginId)!)
      },
      setEnabledGlobal(pluginId, enabled) {
        const { changes } = q.setEnabledGlobal.run(enabled ? 1 : 0, now(), pluginId)
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { pluginId })
      },
      setProjectOverride(projectId, pluginId, enabled) {
        if (!projectExists(projectId)) {
          throw new StorageError(StorageErrorCode.NotFound, { projectId })
        }
        if (!q.get.get(pluginId)) {
          throw new StorageError(StorageErrorCode.NotFound, { pluginId })
        }
        q.upsertOverride.run(projectId, pluginId, enabled ? 1 : 0, now())
      },
      getProjectOverrides(projectId) {
        const map = new Map<string, boolean>()
        for (const row of q.listOverrides.all(projectId)) {
          map.set(row.plugin_id, row.enabled !== 0)
        }
        return map
      },
      setTrust(pluginId, trustState, trustedSha256) {
        const { changes } = q.setTrust.run(trustState, trustedSha256 ?? null, now(), pluginId)
        if (changes === 0) throw new StorageError(StorageErrorCode.NotFound, { pluginId })
      },
      remove(pluginId) {
        q.del.run(pluginId)
      },
    },
  }
}
