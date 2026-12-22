/**
 * SQLite 存储实现（ADR-0006，引擎 better-sqlite3，S4）。与内存实现通过同一套契约测试。
 *
 * 打开时先执行迁移（`migrateDatabase`），再以 WAL 模式打开连接。各表读写由
 * `./repositories/` 下的仓储提供，本文件只负责迁移、连接、组合与 `transaction`/`backup`/`close`。
 * 只有主进程使用。
 */
import Database from 'better-sqlite3'
import { StorageError, StorageErrorCode, type Storage, type StorageOptions } from '../types.js'
import { checkSqliteIntegrity } from './integrity.js'
import { migrateDatabase, type MigrateResult, type Migration } from './migrate.js'
import { MIGRATIONS } from './migrations/index.js'
import { createAgentsStores } from './repositories/agents.js'
import { createChangesStores } from './repositories/changes.js'
import { createSqliteContext } from './repositories/context.js'
import { createEventsStore } from './repositories/events.js'
import { createMemoriesStore } from './repositories/memories.js'
import { createMessagesStore } from './repositories/messages.js'
import { createOperationsStores } from './repositories/operations.js'
import { createPermissionRulesStore } from './repositories/permission-rules.js'
import { createProjectFoldersStore } from './repositories/project-folders.js'
import { createProjectHookTrustStore } from './repositories/project-hook-trust.js'
import { createProjectWorktreeScriptTrustStore } from './repositories/project-worktree-script-trust.js'
import { createPluginBundlesStore } from './repositories/plugin-bundles.js'
import { createNotificationChannelsStore } from './repositories/notification-channels.js'
import { createProjectsStore } from './repositories/projects.js'
import { createRunSnapshotsStore } from './repositories/run-snapshots.js'
import { createSessionsStore } from './repositories/sessions.js'
import { createSessionListHeadsStore } from './repositories/session-list-heads.js'
import { createSessionViewSnapshotsStore } from './repositories/session-view-snapshots.js'
import { createSettingsStores } from './repositories/settings.js'

export interface SqliteStorageOptions extends StorageOptions {
  /** 数据库文件路径（架构 §14.1）。 */
  readonly file: string
  /** 默认为应用的全部迁移；测试可替换。 */
  readonly migrations?: readonly Migration[]
  /**
   * 读回的事件没通过 schema 校验时调用（P2-11）：旧 schema、半写入或迁移遗漏的坏行
   * 会被跳过并在这里记录诊断，而不是以「类型正确」的样子进入投影。
   */
  readonly onInvalidEvent?: (sessionId: string, seq: number, problem: string) => void
}

export interface SqliteStorage extends Storage {
  /** 打开时执行迁移的结果。 */
  readonly migration: MigrateResult
}

export function openSqliteStorage(options: SqliteStorageOptions): SqliteStorage {
  const now = options.now ?? Date.now
  const integrity = checkSqliteIntegrity(options.file)
  if (!integrity.ok) {
    throw new StorageError(StorageErrorCode.DatabaseCorrupt, {
      file: options.file,
      reason: integrity.reason,
      detail: integrity.detail,
    })
  }
  const migration = migrateDatabase({
    file: options.file,
    migrations: options.migrations ?? MIGRATIONS,
    now,
  })

  const db = new Database(options.file)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')

  const context = createSqliteContext(db, now, options.onInvalidEvent)
  const settings = createSettingsStores(context)
  const agentStores = createAgentsStores(context)
  const changeStores = createChangesStores(context)
  const sessionListHeadsStore = createSessionListHeadsStore(context)
  const eventStore = createEventsStore(context, sessionListHeadsStore.hooks)
  eventStore.backfillSearch()
  const sessionStore = createSessionsStore(context, sessionListHeadsStore.hooks)
  const messagesStore = createMessagesStore(context)
  const operationStores = createOperationsStores(context)
  const projectStore = createProjectsStore(context)
  const projectFoldersStore = createProjectFoldersStore(context)
  const projectHookTrustStore = createProjectHookTrustStore(context)
  const projectWorktreeScriptTrustStore = createProjectWorktreeScriptTrustStore(context)
  const pluginBundlesStore = createPluginBundlesStore(context)
  const notificationChannelsStore = createNotificationChannelsStore(context)
  const permissionRuleStore = createPermissionRulesStore(context)
  const runSnapshotStore = createRunSnapshotsStore(context)
  const sessionViewSnapshotStore = createSessionViewSnapshotsStore(context)
  const memoryStore = createMemoriesStore(context)

  return {
    migration,

    projects: projectStore.projects,

    projectFolders: projectFoldersStore.projectFolders,

    projectHookTrust: projectHookTrustStore.projectHookTrust,

    projectWorktreeScriptTrust: projectWorktreeScriptTrustStore.projectWorktreeScriptTrust,

    pluginBundles: pluginBundlesStore.pluginBundles,

    notificationChannels: notificationChannelsStore.notificationChannels,

    sessions: sessionStore.sessions,

    messages: messagesStore.messages,

    providers: settings.providers,

    events: eventStore.events,

    sessionListHeads: sessionListHeadsStore.sessionListHeads,

    changes: changeStores.changes,

    skillPrefs: settings.skillPrefs,

    mcpServers: settings.mcpServers,

    mcpToolPrefs: settings.mcpToolPrefs,

    agents: agentStores.agents,

    teams: agentStores.teams,

    permissionRules: permissionRuleStore.permissionRules,

    memories: memoryStore.memories,

    runSnapshots: runSnapshotStore.runSnapshots,

    sessionViewSnapshots: sessionViewSnapshotStore.sessionViewSnapshots,

    changeSets: changeStores.changeSets,

    commands: operationStores.commands,

    scheduledTasks: operationStores.scheduledTasks,

    schemaMigrations: () =>
      db
        .prepare<[], { version: number; name: string }>(
          'SELECT version, name FROM schema_migrations ORDER BY version',
        )
        .all(),

    transaction: <T>(fn: () => T): T => db.transaction(fn)(),

    backup(file) {
      // VACUUM INTO 只接受字面量文件名；转义单引号，避免路径里的引号改变 SQL。
      db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`)
    },

    close() {
      db.close()
    },
  }
}
