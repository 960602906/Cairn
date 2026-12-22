/**
 * 内存存储实现，用于测试与开发。与 SQLite 实现通过同一套契约测试（`testing/store-contract.ts`）。
 */
import { createMemorySnapshotStores } from './memory-snapshots.js'
import { cloneMemoryState, type MemoryDeps, type MemoryState } from './memory-state.js'
import {
  createChangesStore,
  createEventsStore,
  createMcpServersStore,
  createMcpToolPrefsStore,
  createProvidersStore,
  createSkillPrefsStore,
} from './memory-stores-read.js'
import {
  createAgentsStore,
  createChangeSetsStore,
  createCommandsStore,
  createMemoriesStore,
  createPermissionRulesStore,
  createScheduledTasksStore,
  createTeamsStore,
} from './memory-stores-write.js'
import { createMessagesStore } from './memory-stores-messages.js'
import { matchesQuery, normalizeQuery, searchableText, searchSnippet } from './search.js'
import {
  StorageError,
  StorageErrorCode,
  type CreateProjectInput,
  type CreateSessionInput,
  type ListSessionsOptions,
  type ProjectRecord,
  type SessionSearchHit,
  type SessionSearchOptions,
  type SessionRecord,
  type Storage,
  type StorageOptions,
} from './types.js'

/** 记录与事件在存入和读出时都复制，调用方修改返回值不会影响存储内容。 */
function copy<T>(value: T): T {
  return structuredClone(value)
}

export function createMemoryStorage(options: StorageOptions = {}): Storage {
  const now = options.now ?? Date.now
  let state: MemoryState = {
    projects: new Map(),
    projectFolders: new Map(),
    projectHookTrust: new Map(),
    projectWorktreeScriptTrust: new Map(),
    pluginBundles: new Map(),
    projectPluginOverrides: new Map(),
    notificationChannels: new Map(),
    sessions: new Map(),
    sessionListHeads: new Map(),
    providers: [],
    events: new Map(),
    changes: new Map(),
    rules: new Map(),
    memories: new Map(),
    memoryRejections: new Set(),
    memoryVectors: new Map(),
    messages: new Map(),
    skillPrefs: new Map(),
    mcpServers: new Map(),
    mcpToolPrefs: new Map(),
    agents: new Map(),
    agentVersions: new Map(),
    teams: new Map(),
    teamVersions: new Map(),
    runSnapshots: new Map(),
    sessionViewSnapshots: new Map(),
    changeSets: new Map(),
    changeSetFiles: new Map(),
    commands: new Map(),
    commandOutputs: new Map(),
    scheduledTasks: new Map(),
    scheduledTaskRuns: new Map(),
  }
  let closed = false

  const live = (): MemoryState => {
    if (closed) throw new Error('storage is closed')
    return state
  }

  const requireSession = (sessionId: string): SessionRecord => {
    const session = live().sessions.get(sessionId)
    if (!session) throw new StorageError(StorageErrorCode.NotFound, { sessionId })
    return session
  }

  const updateSession = (sessionId: string, patch: Partial<SessionRecord>): SessionRecord => {
    const next = { ...requireSession(sessionId), ...patch, updatedAt: now() }
    live().sessions.set(sessionId, next)
    return copy(next)
  }

  const transaction = <T>(fn: () => T): T => {
    const snapshot = cloneMemoryState(live())
    try {
      return fn()
    } catch (error) {
      state = snapshot
      throw error
    }
  }

  const deps: MemoryDeps = {
    live,
    copy,
    now,
    options,
    requireSession,
    updateSession,
    transaction,
  }

  return {
    projects: {
      create(input: CreateProjectInput) {
        const s = live()
        if (s.projects.has(input.projectId)) {
          throw new StorageError(StorageErrorCode.Conflict, { projectId: input.projectId })
        }
        if ([...s.projects.values()].some((p) => p.path === input.path)) {
          throw new StorageError(StorageErrorCode.Conflict, { path: input.path })
        }
        const record: ProjectRecord = {
          ...input,
          createdAt: now(),
          readAgentsMd: true,
          enableProjectSkills: true,
          trustState: 'unknown',
        }
        s.projects.set(record.projectId, record)
        return copy(record)
      },
      get(projectId) {
        const record = live().projects.get(projectId)
        return record && { ...record }
      },
      getByPath(path) {
        const record = [...live().projects.values()].find((p) => p.path === path)
        return record && { ...record }
      },
      list() {
        return [...live().projects.values()]
          .filter((p) => p.removedAt === undefined)
          .sort((a, b) => b.createdAt - a.createdAt || a.projectId.localeCompare(b.projectId))
          .map((p) => copy(p))
      },
      update(projectId, patch) {
        const current = live().projects.get(projectId)
        if (!current || current.removedAt !== undefined) {
          throw new StorageError(StorageErrorCode.NotFound, { projectId })
        }
        const { pinnedAt: currentPinnedAt, archivedAt: currentArchivedAt, ...base } = current
        const pinnedAt =
          patch.pinned === undefined ? currentPinnedAt : patch.pinned ? now() : undefined
        const archivedAt =
          patch.archived === undefined ? currentArchivedAt : patch.archived ? now() : undefined
        const next: ProjectRecord = {
          ...base,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.readAgentsMd !== undefined ? { readAgentsMd: patch.readAgentsMd } : {}),
          ...(patch.enableProjectSkills !== undefined
            ? { enableProjectSkills: patch.enableProjectSkills }
            : {}),
          ...(patch.trustState !== undefined ? { trustState: patch.trustState } : {}),
          ...(pinnedAt === undefined ? {} : { pinnedAt }),
          ...(archivedAt === undefined ? {} : { archivedAt }),
        }
        live().projects.set(projectId, next)
        return copy(next)
      },
      remove(projectId) {
        const current = live().projects.get(projectId)
        if (!current || current.removedAt !== undefined) {
          throw new StorageError(StorageErrorCode.NotFound, { projectId })
        }
        const next: ProjectRecord = { ...current, removedAt: now() }
        live().projects.set(projectId, next)
        return copy(next)
      },
      restore(projectId) {
        const current = live().projects.get(projectId)
        if (!current) throw new StorageError(StorageErrorCode.NotFound, { projectId })
        const { removedAt: _removed, ...rest } = current
        const next: ProjectRecord = rest
        live().projects.set(projectId, next)
        return copy(next)
      },
    },

    projectFolders: {
      list(projectId) {
        return [...live().projectFolders.entries()]
          .filter(([key]) => key.startsWith(`${projectId}\0`))
          .map(([key, createdAt]) => ({
            projectId,
            path: key.slice(projectId.length + 1),
            createdAt,
          }))
          .sort((a, b) => a.createdAt - b.createdAt || a.path.localeCompare(b.path))
      },
      add(projectId, path) {
        if (!live().projects.has(projectId)) {
          throw new StorageError(StorageErrorCode.NotFound, { projectId })
        }
        const key = `${projectId}\0${path}`
        if (live().projectFolders.has(key)) {
          throw new StorageError(StorageErrorCode.Conflict, { projectId, path })
        }
        const createdAt = now()
        live().projectFolders.set(key, createdAt)
        return { projectId, path, createdAt }
      },
      remove(projectId, path) {
        live().projectFolders.delete(`${projectId}\0${path}`)
      },
      removeForProject(projectId) {
        for (const key of [...live().projectFolders.keys()]) {
          if (key.startsWith(`${projectId}\0`)) live().projectFolders.delete(key)
        }
      },
    },

    projectHookTrust: {
      get(projectId, configRelPath) {
        const record = live().projectHookTrust.get(`${projectId}\0${configRelPath}`)
        return record === undefined ? undefined : copy(record)
      },
      set(input) {
        if (!live().projects.has(input.projectId)) {
          throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
        }
        const record = {
          projectId: input.projectId,
          configRelPath: input.configRelPath,
          sha256: input.sha256,
          status: input.status,
          decidedAt: now(),
        }
        live().projectHookTrust.set(`${input.projectId}\0${input.configRelPath}`, record)
        return copy(record)
      },
      revoke(projectId, configRelPath) {
        live().projectHookTrust.delete(`${projectId}\0${configRelPath}`)
      },
      list(projectId) {
        return [...live().projectHookTrust.values()]
          .filter((record) => record.projectId === projectId)
          .sort((a, b) => a.configRelPath.localeCompare(b.configRelPath))
          .map(copy)
      },
    },

    projectWorktreeScriptTrust: {
      get(projectId, configRelPath) {
        const record = live().projectWorktreeScriptTrust.get(`${projectId}\0${configRelPath}`)
        return record === undefined ? undefined : copy(record)
      },
      set(input) {
        if (!live().projects.has(input.projectId)) {
          throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
        }
        const record = {
          projectId: input.projectId,
          configRelPath: input.configRelPath,
          sha256: input.sha256,
          status: input.status,
          decidedAt: now(),
        }
        live().projectWorktreeScriptTrust.set(`${input.projectId}\0${input.configRelPath}`, record)
        return copy(record)
      },
      revoke(projectId, configRelPath) {
        live().projectWorktreeScriptTrust.delete(`${projectId}\0${configRelPath}`)
      },
      list(projectId) {
        return [...live().projectWorktreeScriptTrust.values()]
          .filter((record) => record.projectId === projectId)
          .sort((a, b) => a.configRelPath.localeCompare(b.configRelPath))
          .map(copy)
      },
    },

    pluginBundles: {
      get(pluginId) {
        const record = live().pluginBundles.get(pluginId)
        return record === undefined ? undefined : copy(record)
      },
      list() {
        return [...live().pluginBundles.values()]
          .sort((a, b) => a.installedAt - b.installedAt)
          .map(copy)
      },
      upsert(input) {
        const existing = live().pluginBundles.get(input.pluginId)
        const at = now()
        const record = {
          pluginId: input.pluginId,
          version: input.version,
          name: input.name,
          description: input.description,
          ...(input.license === undefined ? {} : { license: input.license }),
          sourceType: input.sourceType,
          sourceRef: input.sourceRef,
          installPath: input.installPath,
          contentSha256: input.contentSha256,
          ...(input.trustedSha256 === undefined ? {} : { trustedSha256: input.trustedSha256 }),
          trustState: input.trustState,
          enabledGlobal: input.enabledGlobal,
          installedAt: existing?.installedAt ?? at,
          updatedAt: at,
        }
        live().pluginBundles.set(input.pluginId, record)
        return copy(record)
      },
      setEnabledGlobal(pluginId, enabled) {
        const existing = live().pluginBundles.get(pluginId)
        if (!existing) throw new StorageError(StorageErrorCode.NotFound, { pluginId })
        live().pluginBundles.set(pluginId, {
          ...existing,
          enabledGlobal: enabled,
          updatedAt: now(),
        })
      },
      setProjectOverride(projectId, pluginId, enabled) {
        if (!live().projects.has(projectId)) {
          throw new StorageError(StorageErrorCode.NotFound, { projectId })
        }
        if (!live().pluginBundles.has(pluginId)) {
          throw new StorageError(StorageErrorCode.NotFound, { pluginId })
        }
        live().projectPluginOverrides.set(`${projectId}\0${pluginId}`, enabled)
      },
      getProjectOverrides(projectId) {
        const map = new Map<string, boolean>()
        const prefix = `${projectId}\0`
        for (const [key, value] of live().projectPluginOverrides) {
          if (key.startsWith(prefix)) map.set(key.slice(prefix.length), value)
        }
        return map
      },
      setTrust(pluginId, trustState, trustedSha256) {
        const existing = live().pluginBundles.get(pluginId)
        if (!existing) throw new StorageError(StorageErrorCode.NotFound, { pluginId })
        const { trustedSha256: _old, ...rest } = existing
        live().pluginBundles.set(pluginId, {
          ...rest,
          trustState,
          ...(trustedSha256 === undefined ? {} : { trustedSha256 }),
          updatedAt: now(),
        })
      },
      remove(pluginId) {
        live().pluginBundles.delete(pluginId)
        for (const key of [...live().projectPluginOverrides.keys()]) {
          if (key.endsWith(`\0${pluginId}`)) live().projectPluginOverrides.delete(key)
        }
      },
    },

    notificationChannels: {
      get(channelId) {
        const record = live().notificationChannels.get(channelId)
        return record === undefined ? undefined : copy(record)
      },
      list() {
        return [...live().notificationChannels.values()]
          .sort((a, b) => a.createdAt - b.createdAt)
          .map(copy)
      },
      upsert(input) {
        const existing = live().notificationChannels.get(input.channelId)
        const at = now()
        const record = {
          channelId: input.channelId,
          type: input.type,
          name: input.name,
          enabled: input.enabled,
          events: [...input.events],
          ...(input.projectIds === undefined ? {} : { projectIds: [...input.projectIds] }),
          ...(input.endpointUrl === undefined ? {} : { endpointUrl: input.endpointUrl }),
          ...(input.secretRef === undefined ? {} : { secretRef: input.secretRef }),
          ...(input.allowedSenderIds === undefined
            ? {}
            : { allowedSenderIds: [...input.allowedSenderIds] }),
          createdAt: existing?.createdAt ?? at,
          updatedAt: at,
        }
        live().notificationChannels.set(input.channelId, record)
        return copy(record)
      },
      remove(channelId) {
        live().notificationChannels.delete(channelId)
      },
    },

    sessions: {
      create(input: CreateSessionInput) {
        const s = live()
        const project = s.projects.get(input.projectId)
        if (!project)
          throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
        if (s.sessions.has(input.sessionId)) {
          throw new StorageError(StorageErrorCode.Conflict, { sessionId: input.sessionId })
        }
        const at = now()
        const {
          model,
          kind,
          trialAgentId,
          trialDraftHash,
          trialTeamId,
          trialTeamDraftHash,
          forkedFromSessionId,
          forkedFromSeq,
          forkedFromTurnId,
          ...rest
        } = input
        const record: SessionRecord = {
          ...rest,
          ...(model ? { model: { ...model } } : {}),
          kind: kind ?? 'normal',
          ...(trialAgentId === undefined ? {} : { trialAgentId }),
          ...(trialDraftHash === undefined ? {} : { trialDraftHash }),
          ...(forkedFromSessionId === undefined ? {} : { forkedFromSessionId }),
          ...(forkedFromSeq === undefined ? {} : { forkedFromSeq }),
          ...(forkedFromTurnId === undefined ? {} : { forkedFromTurnId }),
          ...(trialTeamId === undefined ? {} : { trialTeamId }),
          ...(trialTeamDraftHash === undefined ? {} : { trialTeamDraftHash }),
          projectPath: project.path,
          archived: false,
          pinned: false,
          autoHandleInbox: false,
          createdAt: at,
          updatedAt: at,
        }
        s.sessions.set(record.sessionId, record)
        // 新会话没有事件：列表头是干净的空状态（M12-07）。
        s.sessionListHeads.set(record.sessionId, {
          sessionId: record.sessionId,
          dirty: false,
          crash: false,
        })
        return copy(record)
      },
      get(sessionId) {
        const record = live().sessions.get(sessionId)
        return record && copy(record)
      },
      list(listOptions: ListSessionsOptions = {}) {
        return [...live().sessions.values()]
          .filter((r) => listOptions.includeArchived || !r.archived)
          .filter((r) => listOptions.includeTrial || r.kind !== 'trial')
          .filter((r) => listOptions.includeAutoFix || r.kind !== 'auto-fix')
          .filter(
            (r) => listOptions.projectId === undefined || r.projectId === listOptions.projectId,
          )
          .sort(
            (a, b) =>
              Number(b.pinned) - Number(a.pinned) ||
              b.updatedAt - a.updatedAt ||
              a.sessionId.localeCompare(b.sessionId),
          )
          .map(copy)
      },
      searchText(query: string, searchOptions: SessionSearchOptions = {}) {
        const normalized = normalizeQuery(query)
        if (normalized === undefined) return []
        const limit = Math.max(0, searchOptions.limit ?? 100)
        const s = live()
        const ordered = [...s.sessions.values()]
          .filter((r) => searchOptions.includeArchived || !r.archived)
          .filter((r) => r.kind === 'normal')
          .sort(
            (a, b) =>
              Number(b.pinned) - Number(a.pinned) ||
              b.updatedAt - a.updatedAt ||
              a.sessionId.localeCompare(b.sessionId),
          )
        const hits: SessionSearchHit[] = []
        for (const session of ordered) {
          if (hits.length >= limit) break
          const text = (s.events.get(session.sessionId) ?? [])
            .map(searchableText)
            .filter((value): value is string => value !== undefined)
            .join('\n')
          if (text === '' || !matchesQuery(text, normalized)) continue
          hits.push({ sessionId: session.sessionId, snippet: searchSnippet(text, normalized) })
        }
        return hits
      },
      remove(sessionId) {
        const s = live()
        if (!s.sessions.has(sessionId)) {
          throw new StorageError(StorageErrorCode.NotFound, { sessionId })
        }
        s.sessions.delete(sessionId)
        for (const [childId, child] of s.sessions) {
          if (child.forkedFromSessionId === sessionId) {
            const { forkedFromSessionId: _cleared, ...restChild } = child
            s.sessions.set(childId, restChild)
          }
        }
        s.sessionListHeads.delete(sessionId)
        s.events.delete(sessionId)
        for (const [changeId, change] of s.changes) {
          if (change.sessionId === sessionId) s.changes.delete(changeId)
        }
        for (const [ruleId, record] of s.rules) {
          if (record.sessionId === sessionId) s.rules.delete(ruleId)
        }
        for (const [memoryId, entry] of s.memories) {
          if (entry.sessionId === sessionId) s.memories.delete(memoryId)
        }
        for (const [messageId, message] of s.messages) {
          if (message.fromSessionId === sessionId || message.toSessionId === sessionId) {
            s.messages.delete(messageId)
          }
        }
        for (const [snapshotId, snapshot] of s.runSnapshots) {
          if (snapshot.sessionId === sessionId) s.runSnapshots.delete(snapshotId)
        }
        s.sessionViewSnapshots.delete(sessionId)
        for (const [changeSetId, changeSet] of s.changeSets) {
          if (changeSet.sessionId === sessionId) {
            s.changeSets.delete(changeSetId)
            s.changeSetFiles.delete(changeSetId)
          }
        }
      },
      rename: (sessionId, title) => updateSession(sessionId, { title }),
      setPinned(sessionId, pinned) {
        // 置顶不更新 updatedAt：列表顺序按置顶优先、其余按最近使用。
        const next = { ...requireSession(sessionId), pinned }
        live().sessions.set(sessionId, next)
        return copy(next)
      },
      setWorkspaceReclaimed(sessionId, reclaimed) {
        // 与置顶一样不改 updatedAt，也不碰标题、归档与置顶状态。
        const current = requireSession(sessionId)
        const { workspaceReclaimed: _previous, ...rest } = current
        const next: SessionRecord = reclaimed ? { ...rest, workspaceReclaimed: true } : rest
        live().sessions.set(sessionId, next)
        return copy(next)
      },
      setAutoHandleInbox(sessionId, enabled) {
        // 与置顶一样不改 updatedAt：这是会话级配置，不代表“刚用过”。
        const next = { ...requireSession(sessionId), autoHandleInbox: enabled }
        live().sessions.set(sessionId, next)
        return copy(next)
      },
      archive: (sessionId) => updateSession(sessionId, { archived: true }),
      unarchive: (sessionId) => updateSession(sessionId, { archived: false }),
      setModel: (sessionId, model) => updateSession(sessionId, { model: { ...model } }),
      setThinkingLevel: (sessionId, thinkingLevel) => updateSession(sessionId, { thinkingLevel }),
      setKind: (sessionId, kind) => updateSession(sessionId, { kind }),
      touch: (sessionId) => updateSession(sessionId, {}),
    },

    providers: createProvidersStore(deps),

    messages: createMessagesStore(deps),

    sessionListHeads: {
      read(sessionIds) {
        const s = live()
        return sessionIds.map((sessionId) => {
          const record = s.sessionListHeads.get(sessionId)
          return record === undefined ? { sessionId, dirty: true, crash: false } : copy(record)
        })
      },
      writeClean(heads) {
        transaction(() => {
          const s = live()
          for (const head of heads) {
            s.sessionListHeads.set(head.sessionId, {
              sessionId: head.sessionId,
              dirty: false,
              crash: head.crash,
              ...(head.team === undefined ? {} : { team: copy(head.team) }),
              ...(head.rootState === undefined ? {} : { rootState: head.rootState }),
            })
          }
        })
      },
    },

    events: createEventsStore(deps),

    changes: createChangesStore(deps),

    skillPrefs: createSkillPrefsStore(deps),

    mcpServers: createMcpServersStore(deps),

    mcpToolPrefs: createMcpToolPrefsStore(deps),

    agents: createAgentsStore(deps),

    teams: createTeamsStore(deps),

    permissionRules: createPermissionRulesStore(deps),

    memories: createMemoriesStore(deps),

    ...createMemorySnapshotStores({ live, copy, now, requireSession }),

    changeSets: createChangeSetsStore(deps),

    commands: createCommandsStore(deps),

    scheduledTasks: createScheduledTasksStore(deps),

    transaction,

    schemaMigrations() {
      return []
    },

    backup() {
      throw new Error('memory storage does not support backup')
    },

    close() {
      closed = true
    },
  }
}
