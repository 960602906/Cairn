/** 内存存储：Agent/团队、权限、记忆与变更集/命令仓储（M11-06 从 memory.ts 拆出）。 */
import { MEMORY_IMPORTANCE_DEFAULT } from '@cairn/protocol'
import {
  checkMemoryContent,
  checkMemoryImportance,
  checkMemoryOwner,
  MEMORY_SCOPE_ORDER,
  memoryQueryClauses,
  memoryRejectionStorageKey,
  rankMemorySearchResults,
  memoryVisibleTo,
} from './memory-entries.js'
import { checkPermissionRuleOwner, SCOPE_ORDER } from './permission-rules.js'
import type {
  AddChangeSetFileInput,
  AgentRecord,
  AgentTeamRecord,
  AgentTeamVersionRecord,
  AgentVersionRecord,
  ChangeSetFileRecord,
  ChangeSetRecord,
  CreateChangeSetInput,
  CreateMemoryInput,
  CreateSessionMessageInput,
  MemoryEntryRecord,
  MemoryStatus,
  PermissionRuleRecord,
  ProposeMemoryInput,
  ScheduledTaskRecord,
  ScheduledTaskRunRecord,
  CreateScheduledTaskInput,
  CreateScheduledTaskRunInput,
  SessionMessageRecord,
  UpdateScheduledTaskInput,
  UpdateScheduledTaskRunInput,
} from './types.js'
import type { MemoryDeps } from './memory-state.js'
import { createMemoryVectorsStore } from './memory-vectors.js'
import { StorageError, StorageErrorCode, type Storage } from './types.js'

/** 组装一条记忆记录并填入 M10-01 的默认元数据。 */
function memoryRecord(
  input: ProposeMemoryInput | CreateMemoryInput,
  status: MemoryStatus,
  at: number,
): MemoryEntryRecord {
  const importance = input.importance ?? MEMORY_IMPORTANCE_DEFAULT
  checkMemoryImportance(importance)
  return {
    memoryId: input.memoryId,
    scope: input.scope,
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    content: input.content,
    status,
    ...('sourceRunId' in input && input.sourceRunId !== undefined
      ? { sourceRunId: input.sourceRunId }
      : {}),
    ...('sourceAgentId' in input && input.sourceAgentId !== undefined
      ? { sourceAgentId: input.sourceAgentId }
      : {}),
    importance,
    pinned: false,
    useCount: 0,
    source: input.source ?? 'remember',
    ...('correctsMemoryId' in input && input.correctsMemoryId !== undefined
      ? { correctsMemoryId: input.correctsMemoryId }
      : {}),
    ...('proposalKind' in input && input.proposalKind !== undefined
      ? { proposalKind: input.proposalKind }
      : {}),
    createdAt: at,
    updatedAt: at,
  }
}

export function createAgentsStore(deps: MemoryDeps): Storage['agents'] {
  return {
    list: () => [...deps.live().agents.values()].map(deps.copy),
    get(agentId) {
      const record = deps.live().agents.get(agentId)
      return record && deps.copy(record)
    },
    create(input) {
      const s = deps.live()
      if (s.agents.has(input.agentId)) {
        throw new StorageError(StorageErrorCode.Conflict, { agentId: input.agentId })
      }
      const at = deps.now()
      const record: AgentRecord = {
        agentId: input.agentId,
        source: input.source,
        archived: false,
        ...(input.draft === undefined ? {} : { draft: deps.copy(input.draft) }),
        createdAt: at,
        updatedAt: at,
      }
      s.agents.set(record.agentId, record)
      s.agentVersions.set(record.agentId, [])
      return deps.copy(record)
    },
    saveDraft(agentId, draft) {
      const s = deps.live()
      const current = s.agents.get(agentId)
      if (!current) throw new StorageError(StorageErrorCode.NotFound, { agentId })
      const next: AgentRecord = { ...current, draft: deps.copy(draft), updatedAt: deps.now() }
      s.agents.set(agentId, next)
      return deps.copy(next)
    },
    clearDraft(agentId) {
      const s = deps.live()
      const current = s.agents.get(agentId)
      if (!current) throw new StorageError(StorageErrorCode.NotFound, { agentId })
      const { draft: _draft, ...rest } = current
      const next: AgentRecord = { ...rest, updatedAt: deps.now() }
      s.agents.set(agentId, next)
      return deps.copy(next)
    },
    setArchived(agentId, archived) {
      const s = deps.live()
      const current = s.agents.get(agentId)
      if (!current) throw new StorageError(StorageErrorCode.NotFound, { agentId })
      const next: AgentRecord = { ...current, archived, updatedAt: deps.now() }
      s.agents.set(agentId, next)
      return deps.copy(next)
    },
    remove(agentId) {
      const s = deps.live()
      if (!s.agents.delete(agentId)) {
        throw new StorageError(StorageErrorCode.NotFound, { agentId })
      }
      s.agentVersions.delete(agentId)
    },
    versions(agentId) {
      const list = deps.live().agentVersions.get(agentId) ?? []
      return list.map(deps.copy)
    },
    version(agentId, version) {
      const found = (deps.live().agentVersions.get(agentId) ?? []).find(
        (item) => item.version === version,
      )
      return found && deps.copy(found)
    },
    addVersion(input) {
      const s = deps.live()
      if (!s.agents.has(input.agentId)) {
        throw new StorageError(StorageErrorCode.NotFound, { agentId: input.agentId })
      }
      /* v8 ignore next -- create() 总会初始化版本列表，agent 存在时缺失只可能是内部状态损坏 */
      const list = s.agentVersions.get(input.agentId) ?? []
      if (list.some((item) => item.version === input.version)) {
        throw new StorageError(StorageErrorCode.Conflict, {
          agentId: input.agentId,
          version: input.version,
        })
      }
      const record: AgentVersionRecord = {
        agentId: input.agentId,
        version: input.version,
        definition: deps.copy(input.definition),
        publishedAt: deps.now(),
      }
      const next = [...list, record].sort((a, b) => a.version - b.version)
      s.agentVersions.set(input.agentId, next)
      return deps.copy(record)
    },
  }
}

export function createTeamsStore(deps: MemoryDeps): Storage['teams'] {
  return {
    list: () => [...deps.live().teams.values()].map(deps.copy),
    get(teamId) {
      const record = deps.live().teams.get(teamId)
      return record && deps.copy(record)
    },
    create(input) {
      const s = deps.live()
      if (s.teams.has(input.teamId)) {
        throw new StorageError(StorageErrorCode.Conflict, { teamId: input.teamId })
      }
      const at = deps.now()
      const record: AgentTeamRecord = {
        teamId: input.teamId,
        archived: false,
        ...(input.draft === undefined ? {} : { draft: deps.copy(input.draft) }),
        createdAt: at,
        updatedAt: at,
      }
      s.teams.set(record.teamId, record)
      s.teamVersions.set(record.teamId, [])
      return deps.copy(record)
    },
    saveDraft(teamId, draft) {
      const s = deps.live()
      const current = s.teams.get(teamId)
      if (!current) throw new StorageError(StorageErrorCode.NotFound, { teamId })
      const next: AgentTeamRecord = { ...current, draft: deps.copy(draft), updatedAt: deps.now() }
      s.teams.set(teamId, next)
      return deps.copy(next)
    },
    clearDraft(teamId) {
      const s = deps.live()
      const current = s.teams.get(teamId)
      if (!current) throw new StorageError(StorageErrorCode.NotFound, { teamId })
      const { draft: _draft, ...rest } = current
      const next: AgentTeamRecord = { ...rest, updatedAt: deps.now() }
      s.teams.set(teamId, next)
      return deps.copy(next)
    },
    setArchived(teamId, archived) {
      const s = deps.live()
      const current = s.teams.get(teamId)
      if (!current) throw new StorageError(StorageErrorCode.NotFound, { teamId })
      const next: AgentTeamRecord = { ...current, archived, updatedAt: deps.now() }
      s.teams.set(teamId, next)
      return deps.copy(next)
    },
    remove(teamId) {
      const s = deps.live()
      if (!s.teams.delete(teamId)) {
        throw new StorageError(StorageErrorCode.NotFound, { teamId })
      }
      s.teamVersions.delete(teamId)
    },
    versions(teamId) {
      return (deps.live().teamVersions.get(teamId) ?? []).map(deps.copy)
    },
    version(teamId, version) {
      const found = (deps.live().teamVersions.get(teamId) ?? []).find(
        (item) => item.version === version,
      )
      return found && deps.copy(found)
    },
    addVersion(input) {
      const s = deps.live()
      if (!s.teams.has(input.teamId)) {
        throw new StorageError(StorageErrorCode.NotFound, { teamId: input.teamId })
      }
      /* v8 ignore next -- create() 总会初始化版本列表，team 存在时缺失只可能是内部状态损坏 */
      const list = s.teamVersions.get(input.teamId) ?? []
      if (list.some((item) => item.version === input.version)) {
        throw new StorageError(StorageErrorCode.Conflict, {
          teamId: input.teamId,
          version: input.version,
        })
      }
      const record: AgentTeamVersionRecord = {
        teamId: input.teamId,
        version: input.version,
        definition: deps.copy(input.definition),
        publishedAt: deps.now(),
      }
      const next = [...list, record].sort((a, b) => a.version - b.version)
      s.teamVersions.set(input.teamId, next)
      return deps.copy(record)
    },
  }
}

export function createPermissionRulesStore(deps: MemoryDeps): Storage['permissionRules'] {
  return {
    add(input) {
      checkPermissionRuleOwner(input)
      const s = deps.live()
      if (input.projectId !== undefined && !s.projects.has(input.projectId)) {
        throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
      }
      if (input.sessionId !== undefined) deps.requireSession(input.sessionId)
      if (s.rules.has(input.rule.id)) {
        throw new StorageError(StorageErrorCode.Conflict, { ruleId: input.rule.id })
      }
      const record: PermissionRuleRecord = { ...deps.copy(input), createdAt: deps.now() }
      s.rules.set(input.rule.id, record)
      return deps.copy(record)
    },
    get(ruleId) {
      const record = deps.live().rules.get(ruleId)
      return record && deps.copy(record)
    },
    list(listOptions = {}) {
      return [...deps.live().rules.values()]
        .filter(
          (r) =>
            r.rule.scope === 'global' ||
            (r.rule.scope === 'project' && r.projectId === listOptions.projectId) ||
            (r.rule.scope === 'session' && r.sessionId === listOptions.sessionId),
        )
        .sort((a, b) => SCOPE_ORDER[a.rule.scope] - SCOPE_ORDER[b.rule.scope])
        .map(deps.copy)
    },
    delete(ruleId) {
      if (!deps.live().rules.delete(ruleId)) {
        throw new StorageError(StorageErrorCode.NotFound, { ruleId })
      }
    },
  }
}

export function createMemoriesStore(deps: MemoryDeps): Storage['memories'] {
  return {
    propose(input) {
      checkMemoryOwner(input)
      const s = deps.live()
      if (input.sessionId !== undefined) deps.requireSession(input.sessionId)
      if (input.projectId !== undefined && !s.projects.has(input.projectId)) {
        throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
      }
      if (s.memories.has(input.memoryId)) {
        throw new StorageError(StorageErrorCode.Conflict, { memoryId: input.memoryId })
      }
      const record = memoryRecord(input, 'proposed', deps.now())
      s.memories.set(record.memoryId, record)
      return deps.copy(record)
    },
    create(input) {
      checkMemoryOwner(input)
      const s = deps.live()
      if (input.sessionId !== undefined) deps.requireSession(input.sessionId)
      if (input.projectId !== undefined && !s.projects.has(input.projectId)) {
        throw new StorageError(StorageErrorCode.NotFound, { projectId: input.projectId })
      }
      if (s.memories.has(input.memoryId)) {
        throw new StorageError(StorageErrorCode.Conflict, { memoryId: input.memoryId })
      }
      const record = memoryRecord(
        { ...input, source: input.source ?? 'user' },
        'active',
        deps.now(),
      )
      s.memories.set(record.memoryId, record)
      return deps.copy(record)
    },
    get(memoryId) {
      const record = deps.live().memories.get(memoryId)
      return record && deps.copy(record)
    },
    list(listOptions = {}) {
      return [...deps.live().memories.values()]
        .filter((entry) => entry.supersededBy === undefined)
        .filter(
          (entry) =>
            entry.scope === 'global' ||
            (entry.scope === 'project' && entry.projectId === listOptions.projectId) ||
            (entry.scope === 'session' && entry.sessionId === listOptions.sessionId),
        )
        .filter((entry) => listOptions.status === undefined || entry.status === listOptions.status)
        .sort(
          (a, b) =>
            MEMORY_SCOPE_ORDER[a.scope] - MEMORY_SCOPE_ORDER[b.scope] || a.createdAt - b.createdAt,
        )
        .map(deps.copy)
    },
    listAll(allOptions = {}) {
      return [...deps.live().memories.values()]
        .filter((entry) => entry.supersededBy === undefined)
        .filter((entry) => allOptions.scope === undefined || entry.scope === allOptions.scope)
        .filter((entry) => allOptions.status === undefined || entry.status === allOptions.status)
        .sort(
          (a, b) =>
            MEMORY_SCOPE_ORDER[a.scope] - MEMORY_SCOPE_ORDER[b.scope] || a.createdAt - b.createdAt,
        )
        .map(deps.copy)
    },
    search(searchOptions) {
      const clauses = memoryQueryClauses(searchOptions.query)
      if (clauses.length === 0) return []
      if (searchOptions.scopes !== undefined && searchOptions.scopes.length === 0) return []
      const scopes = searchOptions.scopes
      const limit = Math.min(50, Math.max(0, searchOptions.limit ?? 5))
      if (limit === 0) return []
      const candidates = [...deps.live().memories.values()]
        .filter((entry) => entry.status === 'active' && entry.supersededBy === undefined)
        .filter((entry) => memoryVisibleTo(entry, searchOptions.sessionId, searchOptions.projectId))
        .filter((entry) => scopes === undefined || scopes.includes(entry.scope))
      return rankMemorySearchResults(candidates, clauses, limit).map(deps.copy)
    },
    touchUsage(memoryIds, at) {
      const s = deps.live()
      for (const memoryId of memoryIds) {
        const record = s.memories.get(memoryId)
        if (!record) continue
        s.memories.set(memoryId, {
          ...record,
          useCount: record.useCount + 1,
          lastUsedAt: at,
        })
      }
    },
    confirm(memoryId) {
      const s = deps.live()
      const record = s.memories.get(memoryId)
      if (!record) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
      if (record.status === 'active') return deps.copy(record)
      const next: MemoryEntryRecord = { ...record, status: 'active', updatedAt: deps.now() }
      s.memories.set(memoryId, next)
      return deps.copy(next)
    },
    update(memoryId, content) {
      const s = deps.live()
      const record = s.memories.get(memoryId)
      if (!record) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
      checkMemoryContent(content)
      const next: MemoryEntryRecord = { ...record, content, updatedAt: deps.now() }
      s.memories.set(memoryId, next)
      return deps.copy(next)
    },
    pin(memoryId, pinned) {
      const s = deps.live()
      const record = s.memories.get(memoryId)
      if (!record) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
      const next: MemoryEntryRecord = { ...record, pinned }
      s.memories.set(memoryId, next)
      return deps.copy(next)
    },
    setImportance(memoryId, importance) {
      const s = deps.live()
      const record = s.memories.get(memoryId)
      if (!record) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
      checkMemoryImportance(importance)
      const next: MemoryEntryRecord = { ...record, importance }
      s.memories.set(memoryId, next)
      return deps.copy(next)
    },
    supersede(memoryId, supersededBy) {
      const s = deps.live()
      const record = s.memories.get(memoryId)
      if (!record) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
      if (!s.memories.has(supersededBy)) {
        throw new StorageError(StorageErrorCode.NotFound, { memoryId: supersededBy })
      }
      if (record.supersededBy !== undefined) return deps.copy(record)
      const next: MemoryEntryRecord = { ...record, supersededBy }
      s.memories.set(memoryId, next)
      return deps.copy(next)
    },
    clearSupersessionBy(supersededByMemoryId) {
      const s = deps.live()
      for (const [id, record] of s.memories) {
        if (record.supersededBy === supersededByMemoryId) {
          const { supersededBy: _drop, ...rest } = record
          s.memories.set(id, rest)
        }
      }
    },
    recordRejection(key, at) {
      const s = deps.live()
      s.memoryRejections.add(memoryRejectionStorageKey({ ...key, contentHash: key.contentHash }))
      void at
    },
    isRejected(key) {
      return deps.live().memoryRejections.has(memoryRejectionStorageKey(key))
    },
    delete(memoryId) {
      const s = deps.live()
      const record = s.memories.get(memoryId)
      if (!record) throw new StorageError(StorageErrorCode.NotFound, { memoryId })
      s.memories.delete(memoryId)
      s.memoryVectors.delete(memoryId)
      return deps.copy(record)
    },
    ...createMemoryVectorsStore(deps),
  }
}

export function createChangeSetsStore(deps: MemoryDeps): Storage['changeSets'] {
  return {
    create(input: CreateChangeSetInput) {
      const s = deps.live()
      deps.requireSession(input.sessionId)
      if (s.changeSets.has(input.changeSetId)) {
        throw new StorageError(StorageErrorCode.Conflict, { changeSetId: input.changeSetId })
      }
      const record: ChangeSetRecord = {
        changeSetId: input.changeSetId,
        sessionId: input.sessionId,
        runId: input.runId,
        ...(input.parentRunId === undefined ? {} : { parentRunId: input.parentRunId }),
        baseCommit: input.baseCommit,
        ...(input.baseCreatedAt === undefined ? {} : { baseCreatedAt: input.baseCreatedAt }),
        gitDir: input.gitDir,
        workspacePath: input.workspacePath,
        status: 'pending',
        createdAt: deps.now(),
      }
      s.changeSets.set(record.changeSetId, record)
      s.changeSetFiles.set(record.changeSetId, new Map())
      return deps.copy(record)
    },
    get(changeSetId) {
      const record = deps.live().changeSets.get(changeSetId)
      return record && deps.copy(record)
    },
    listBySession(sessionId) {
      return [...deps.live().changeSets.values()]
        .filter((item) => item.sessionId === sessionId)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map(deps.copy)
    },
    setStatus(changeSetId, status) {
      const s = deps.live()
      const record = s.changeSets.get(changeSetId)
      if (!record) throw new StorageError(StorageErrorCode.NotFound, { changeSetId })
      const next: ChangeSetRecord = {
        ...record,
        status,
        ...(status === 'applied' ? { mergedAt: deps.now() } : {}),
      }
      s.changeSets.set(changeSetId, next)
      return deps.copy(next)
    },
    setCheckpointCommit(changeSetId, commit) {
      const s = deps.live()
      const record = s.changeSets.get(changeSetId)
      if (!record) throw new StorageError(StorageErrorCode.NotFound, { changeSetId })
      const next: ChangeSetRecord = { ...record, checkpointCommit: commit }
      s.changeSets.set(changeSetId, next)
      return deps.copy(next)
    },
    addFile(input: AddChangeSetFileInput) {
      const s = deps.live()
      if (!s.changeSets.has(input.changeSetId)) {
        throw new StorageError(StorageErrorCode.NotFound, { changeSetId: input.changeSetId })
      }
      const files = s.changeSetFiles.get(input.changeSetId)!
      if (files.has(input.path)) {
        throw new StorageError(StorageErrorCode.Conflict, {
          changeSetId: input.changeSetId,
          path: input.path,
        })
      }
      const record: ChangeSetFileRecord = {
        changeSetId: input.changeSetId,
        path: input.path,
        status: 'pending',
        kind: input.kind,
        added: input.added,
        removed: input.removed,
        ...(input.patch === undefined ? {} : { patch: input.patch }),
        binary: input.binary,
        large: input.large,
        ...(input.baseHash === undefined ? {} : { baseHash: input.baseHash }),
        ...(input.contentHash === undefined ? {} : { contentHash: input.contentHash }),
      }
      files.set(record.path, record)
      return deps.copy(record)
    },
    listFiles(changeSetId) {
      const files = deps.live().changeSetFiles.get(changeSetId)
      if (!files) return []
      return [...files.values()]
        .sort((a, b) => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')))
        .map(deps.copy)
    },
    setFileStatus(changeSetId, path, status) {
      const s = deps.live()
      const files = s.changeSetFiles.get(changeSetId)
      if (!files) throw new StorageError(StorageErrorCode.NotFound, { changeSetId })
      const record = files.get(path)
      if (!record) throw new StorageError(StorageErrorCode.NotFound, { changeSetId, path })
      const next: ChangeSetFileRecord = { ...record, status }
      files.set(path, next)
      return deps.copy(next)
    },
  }
}

const MAX_MESSAGES_PER_QUERY = 200

/** 跨会话消息信箱（ADR-0067）：与 SQLite 仓储同契约，按 messageId 存储。 */
export function createMessagesStore(deps: MemoryDeps): Storage['messages'] {
  const record = (input: CreateSessionMessageInput, at: number): SessionMessageRecord => ({
    messageId: input.messageId,
    fromSessionId: input.fromSessionId,
    toSessionId: input.toSessionId,
    ...(input.replyToMessageId === undefined ? {} : { replyToMessageId: input.replyToMessageId }),
    kind: input.kind,
    ...(input.title === undefined ? {} : { title: input.title }),
    content: input.content,
    status: 'unread',
    createdAt: at,
  })
  const limitOf = (limit: number | undefined): number =>
    Math.min(MAX_MESSAGES_PER_QUERY, Math.max(0, limit ?? 100))

  return {
    create(input) {
      const s = deps.live()
      deps.requireSession(input.fromSessionId)
      deps.requireSession(input.toSessionId)
      if (s.messages.has(input.messageId)) {
        throw new StorageError(StorageErrorCode.Conflict, { messageId: input.messageId })
      }
      const next = record(input, deps.now())
      s.messages.set(next.messageId, next)
      return deps.copy(next)
    },
    get(messageId) {
      const found = deps.live().messages.get(messageId)
      return found && deps.copy(found)
    },
    listInbox(sessionId, options = {}) {
      const limit = limitOf(options.limit)
      if (limit === 0) return []
      return [...deps.live().messages.values()]
        .filter((message) => message.toSessionId === sessionId)
        .filter((message) => options.status === undefined || message.status === options.status)
        .sort((a, b) => a.createdAt - b.createdAt || a.messageId.localeCompare(b.messageId))
        .slice(0, limit)
        .map(deps.copy)
    },
    listSent(sessionId, options = {}) {
      const limit = limitOf(options.limit)
      if (limit === 0) return []
      return [...deps.live().messages.values()]
        .filter((message) => message.fromSessionId === sessionId)
        .filter((message) => options.status === undefined || message.status === options.status)
        .sort((a, b) => b.createdAt - a.createdAt || b.messageId.localeCompare(a.messageId))
        .slice(0, limit)
        .map(deps.copy)
    },
    markRead(messageId) {
      const s = deps.live()
      const found = s.messages.get(messageId)
      if (!found) throw new StorageError(StorageErrorCode.NotFound, { messageId })
      if (found.status === 'read') return deps.copy(found)
      const next: SessionMessageRecord = { ...found, status: 'read', readAt: deps.now() }
      s.messages.set(messageId, next)
      return deps.copy(next)
    },
  }
}

export function createCommandsStore(deps: MemoryDeps): Storage['commands'] {
  return {
    create(record) {
      deps.requireSession(record.sessionId)
      if (deps.live().commands.has(record.commandId)) {
        throw new StorageError(StorageErrorCode.Conflict, { commandId: record.commandId })
      }
      deps.live().commands.set(record.commandId, deps.copy(record))
      return deps.copy(record)
    },
    get(commandId) {
      const record = deps.live().commands.get(commandId)
      return record && deps.copy(record)
    },
    list() {
      return [...deps.live().commands.values()]
        .sort((a, b) => b.startedAt - a.startedAt)
        .map(deps.copy)
    },
    finish(commandId, status, exitCode, endedAt) {
      const record = deps.live().commands.get(commandId)
      if (!record) throw new StorageError(StorageErrorCode.NotFound, { commandId })
      const next = { ...record, status, exitCode, endedAt }
      deps.live().commands.set(commandId, next)
      return deps.copy(next)
    },
    saveOutput(commandId, output) {
      if (!deps.live().commands.has(commandId))
        throw new StorageError(StorageErrorCode.NotFound, { commandId })
      deps.live().commandOutputs.set(commandId, deps.copy(output))
    },
    output(commandId) {
      const result = deps.live().commandOutputs.get(commandId)
      return result && deps.copy(result)
    },
  }
}

export function createScheduledTasksStore(deps: MemoryDeps): Storage['scheduledTasks'] {
  return {
    list() {
      return [...deps.live().scheduledTasks.values()]
        .sort((a, b) => b.createdAt - a.createdAt || b.taskId.localeCompare(a.taskId))
        .map(deps.copy)
    },
    get(taskId) {
      const record = deps.live().scheduledTasks.get(taskId)
      return record && deps.copy(record)
    },
    nextDue() {
      const record = [...deps.live().scheduledTasks.values()]
        .filter((task) => task.enabled && task.nextRunAt !== undefined)
        .sort(
          (a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0) || a.taskId.localeCompare(b.taskId),
        )[0]
      return record && deps.copy(record)
    },
    create(input: CreateScheduledTaskInput) {
      const s = deps.live()
      if (s.scheduledTasks.has(input.taskId)) {
        throw new StorageError(StorageErrorCode.Conflict, { taskId: input.taskId })
      }
      const at = deps.now()
      const record: ScheduledTaskRecord = {
        taskId: input.taskId,
        title: input.title,
        projectPath: input.projectPath,
        prompt: input.prompt,
        ...(input.agent === undefined ? {} : { agent: input.agent }),
        ...(input.model === undefined ? {} : { model: input.model }),
        permissionMode: input.permissionMode,
        spec: input.spec,
        enabled: input.enabled,
        ...(input.worktree ? { worktree: true } : {}),
        ...(input.nextRunAt === undefined ? {} : { nextRunAt: input.nextRunAt }),
        runCount: 0,
        createdAt: at,
        updatedAt: at,
      }
      s.scheduledTasks.set(record.taskId, record)
      return deps.copy(record)
    },
    update(taskId: string, patch: UpdateScheduledTaskInput) {
      const s = deps.live()
      const current = s.scheduledTasks.get(taskId)
      if (!current) throw new StorageError(StorageErrorCode.NotFound, { taskId })
      const agent =
        patch.agent === undefined ? current.agent : patch.agent === null ? undefined : patch.agent
      const model =
        patch.model === undefined ? current.model : patch.model === null ? undefined : patch.model
      const nextRunAt =
        patch.nextRunAt === undefined
          ? current.nextRunAt
          : patch.nextRunAt === null
            ? undefined
            : patch.nextRunAt
      const lastRunAt = patch.lastRunAt ?? current.lastRunAt
      const lastStatus = patch.lastStatus ?? current.lastStatus
      const lastSessionId = patch.lastSessionId ?? current.lastSessionId
      const worktree = patch.worktree ?? current.worktree
      const next: ScheduledTaskRecord = {
        taskId: current.taskId,
        title: patch.title ?? current.title,
        projectPath: patch.projectPath ?? current.projectPath,
        prompt: patch.prompt ?? current.prompt,
        ...(agent === undefined ? {} : { agent }),
        ...(model === undefined ? {} : { model }),
        permissionMode: patch.permissionMode ?? current.permissionMode,
        spec: patch.spec ?? current.spec,
        enabled: patch.enabled ?? current.enabled,
        ...(worktree ? { worktree: true } : {}),
        ...(nextRunAt === undefined ? {} : { nextRunAt }),
        ...(lastRunAt === undefined ? {} : { lastRunAt }),
        ...(lastStatus === undefined ? {} : { lastStatus }),
        ...(lastSessionId === undefined ? {} : { lastSessionId }),
        runCount: patch.runCount ?? current.runCount,
        createdAt: current.createdAt,
        updatedAt: deps.now(),
      }
      s.scheduledTasks.set(taskId, next)
      return deps.copy(next)
    },
    remove(taskId) {
      const s = deps.live()
      if (!s.scheduledTasks.has(taskId)) {
        throw new StorageError(StorageErrorCode.NotFound, { taskId })
      }
      s.scheduledTasks.delete(taskId)
      for (const [runId, run] of s.scheduledTaskRuns) {
        if (run.taskId === taskId) s.scheduledTaskRuns.delete(runId)
      }
    },
    runs: {
      create(input: CreateScheduledTaskRunInput) {
        const s = deps.live()
        if (!s.scheduledTasks.has(input.taskId)) {
          throw new StorageError(StorageErrorCode.NotFound, { taskId: input.taskId })
        }
        if (s.scheduledTaskRuns.has(input.runId)) {
          throw new StorageError(StorageErrorCode.Conflict, { runId: input.runId })
        }
        const record: ScheduledTaskRunRecord = {
          runId: input.runId,
          taskId: input.taskId,
          scheduledFor: input.scheduledFor,
          ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
          status: input.status,
          ...(input.detail === undefined ? {} : { detail: input.detail }),
          startedAt: deps.now(),
          ...(input.finishedAt === undefined ? {} : { finishedAt: input.finishedAt }),
        }
        s.scheduledTaskRuns.set(record.runId, record)
        return deps.copy(record)
      },
      update(runId: string, patch: UpdateScheduledTaskRunInput) {
        const s = deps.live()
        const current = s.scheduledTaskRuns.get(runId)
        if (!current) throw new StorageError(StorageErrorCode.NotFound, { runId })
        const sessionId = patch.sessionId === undefined ? current.sessionId : patch.sessionId
        const detail =
          patch.detail === undefined
            ? current.detail
            : patch.detail === null
              ? undefined
              : patch.detail
        const finishedAt = patch.finishedAt ?? current.finishedAt
        const next: ScheduledTaskRunRecord = {
          runId: current.runId,
          taskId: current.taskId,
          scheduledFor: current.scheduledFor,
          ...(sessionId === undefined ? {} : { sessionId }),
          status: patch.status ?? current.status,
          ...(detail === undefined ? {} : { detail }),
          startedAt: current.startedAt,
          ...(finishedAt === undefined ? {} : { finishedAt }),
        }
        s.scheduledTaskRuns.set(runId, next)
        return deps.copy(next)
      },
      get(runId) {
        const record = deps.live().scheduledTaskRuns.get(runId)
        return record && deps.copy(record)
      },
      list(taskId, limit = 20) {
        return [...deps.live().scheduledTaskRuns.values()]
          .filter((run) => run.taskId === taskId)
          .sort((a, b) => b.startedAt - a.startedAt || b.runId.localeCompare(a.runId))
          .slice(0, Math.max(0, limit))
          .map(deps.copy)
      },
      activeForTask(taskId) {
        const record = [...deps.live().scheduledTaskRuns.values()]
          .filter((run) => run.taskId === taskId && run.status === 'running')
          .sort((a, b) => b.startedAt - a.startedAt)[0]
        return record && deps.copy(record)
      },
      countRunning() {
        return [...deps.live().scheduledTaskRuns.values()].filter((run) => run.status === 'running')
          .length
      },
      interruptRunning() {
        const s = deps.live()
        let count = 0
        for (const [runId, run] of s.scheduledTaskRuns) {
          if (run.status !== 'running') continue
          s.scheduledTaskRuns.set(runId, {
            ...run,
            status: 'error',
            detail: run.detail ?? 'interrupted',
            finishedAt: deps.now(),
          })
          count += 1
        }
        return count
      },
    },
  }
}
